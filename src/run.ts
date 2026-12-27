import { constants } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import { checkModel, type ModelCall, type ModelStatus } from './classifier';
import type { Config } from './config';
import {
  type AnalyzeDeps,
  type Item,
  type Planned,
  pendingItem,
  place,
  plan,
  plannedItem,
  type RunEvent,
  type Shown,
} from './engine';
import { folderLearner } from './examples';
import type { RenameOptions } from './fsx';
import { HistoryWriteError, newRunId, type Reconciled, reconcileIntents } from './history';
import { listCandidates, type Skipped, type Stable, waitForStable } from './ingest';
import { acquireLock } from './lock';
import { log, rotateLogs } from './log';
import { notify } from './notify';
import { assertApplyAllowed, type Layout, resolveLayout, type SourceKind } from './paths';
import { PendingStore } from './pending';
import {
  configFingerprint,
  DecisionCache,
  ensureStateDir,
  HeldStore,
  readStatus,
  type Status,
  stateFiles,
  writeStatus,
} from './state';

/** The files a preview would move, for `RunOptions.only`. */
export const shown = (items: Item[]): Map<string, Shown> =>
  new Map(
    items
      .filter(i => i.outcome === 'planned')
      .map(i => [nfc(i.file), { sha256: i.sha256, destination: i.destination }]),
  );
const nfc = (s: string) => s.normalize('NFC');
export interface RunOptions {
  apply: boolean;
  /**
   * Exactly these files, as a preview showed them. Every other file is left alone, and one whose content or destination is another one by now is
   * skipped (`changed_since_preview`): nothing moves that nobody has seen.
   */
  only?: ReadonlyMap<string, Shown>;
  /** Also files that were put back with undo. With `apply` they are not held any more. */
  again?: boolean;
  /** Decide every file anew instead of using the cached decisions; the new ones are kept. */
  fresh?: boolean;
  onEvent?: (e: RunEvent) => void;
  /** Aborted: no further file is read or moved. */
  signal?: AbortSignal;
  /** Invoked by launchd (`run --daemon`): moves happen only when `config.daemon.apply` is true. */
  daemon?: boolean;
  /** false: no cache at all, and as if `again` was set. */
  useCache?: boolean;
  kind?: SourceKind;
  mode?: 'run' | 'sweep';
  sleep?: (ms: number) => Promise<unknown>;
  model?: ModelCall;
  extract?: AnalyzeDeps['extract'];
  /** The second pass (see AnalyzeDeps). */
  thorough?: AnalyzeDeps['thorough'];
  title?: AnalyzeDeps['title'];
  photo?: AnalyzeDeps['photo'];
  rename?: RenameOptions;
  deviceOf?: (dir: string) => Promise<number>;
  /** false: no notification. A function replaces the real one (tests). */
  notify?: boolean | ((items: Item[]) => Promise<unknown>);
  /** Clock for the pending/backoff/grace logic (tests). */
  now?: () => number;
  /** Monotonic clock in ms for the run time budget (tests). */
  clock?: () => number;
}
export interface RunReport {
  runId: string;
  mode: 'dry-run' | 'apply';
  context: 'launchd' | 'interactive';
  items: Item[];
  skipped: Skipped[];
  counts: Record<string, number>;
  model: ModelStatus | null;
  locked: boolean;
  aborted: boolean;
  inboxReadable: boolean;
  /** Journal entries recovered/aborted after a crash between intent and commit (apply runs only). */
  recovered: Reconciled;
  /** Set only when the time budget (`maxRunSeconds`) ran out: files not started are left untouched for the next run. */
  budget: { seconds: number; elapsedSeconds: number; left: number } | null;
}
/** Only `--daemon` makes a run a background run. The variable CLOUDTIDY_CONTEXT is a label for the report and must never turn a preview into moves. */
export const isDaemonContext = (o?: { daemon?: boolean }) => !!o?.daemon;
export const resolveApply = (o: Pick<RunOptions, 'apply' | 'daemon'>, config: Config) =>
  o.apply || (isDaemonContext(o) && config.daemon.apply);
function tally(items: Item[], skipped: Skipped[]): Record<string, number> {
  const c: Record<string, number> = {
    planned: 0,
    moved: 0,
    review: 0,
    duplicate: 0,
    pending: 0,
    skipped: skipped.length,
    errors: 0,
  };
  for (const i of items) {
    if (i.outcome === 'error') c.errors!++;
    else if (i.outcome === 'skipped') c.skipped!++;
    else c[i.outcome] = (c[i.outcome] ?? 0) + 1;
  }
  return c;
}
/** A file from a preview that is not there any more. */
const gone = (config: Config, name: string): Item => ({
  ...pendingItem(config, name, { reason: 'source_missing' }),
  outcome: 'skipped',
});
/** What the files behind an aborted run (history not writable) are reported as: nothing was done with them. */
const notDone = (config: Config, p: Planned): Item => {
  const i = plannedItem(config, p);
  return i.outcome === 'planned'
    ? {
        ...i,
        action: 'defer',
        outcome: 'skipped',
        destination: `${config.inbox}/${p.name}`,
        renamed: false,
        detail: 'run_aborted',
      }
    : i;
};
/** The files whose turn it is, and those that wait: still changing, or empty (probably still being written or synced; pending until the file has stayed empty for the grace period, then review). */
async function collect(
  layout: Layout,
  config: Config,
  kind: SourceKind,
  pending: PendingStore,
  sleep?: (ms: number) => Promise<unknown>,
) {
  const { files, skipped } = await listCandidates(layout, config, kind),
    { stable, unstable } = await waitForStable(files, config, sleep),
    ready: Stable[] = [];
  pending.retainOnly(files.map(f => f.name));
  const waiting = unstable.map(u =>
    pendingItem(
      config,
      u.name,
      pending.touch(u.name, 'unstable', 'unstable', { detail: 'still changing; checked again on the next run' }),
    ),
  );
  for (const f of stable) {
    const old = pending.get(f.name);
    if (f.snapshot.size > 0) {
      if (old && old.kind !== 'model') pending.clear(f.name);
      ready.push(f);
      continue;
    }
    const e =
      old?.kind === 'empty'
        ? old
        : pending.touch(f.name, 'empty', 'empty_file', {
            detail: `empty; goes to review if still empty after ${config.emptyGraceMinutes} min`,
          });
    if (pending.graceElapsed(e, config)) ready.push(f);
    else waiting.push(pendingItem(config, f.name, e));
  }
  return { ready, waiting, skipped };
}
/** One pass over `_Inbox` (or, for sweep, loose files in the iCloud root). */
export async function runOnce(config: Config, o: RunOptions): Promise<RunReport> {
  const kind = o.kind ?? 'inbox',
    apply = resolveApply(o, config);
  const report: RunReport = {
    runId: newRunId(),
    mode: apply ? 'apply' : 'dry-run',
    context: process.env.CLOUDTIDY_CONTEXT === 'launchd' || o.daemon ? 'launchd' : 'interactive',
    items: [],
    skipped: [],
    counts: {},
    model: null,
    locked: false,
    aborted: false,
    inboxReadable: true,
    recovered: { recovered: 0, aborted: 0 },
    budget: null,
  };
  const files = stateFiles(config),
    layout = await resolveLayout(config);
  if (apply) await assertApplyAllowed(layout, config); // never move files outside iCloud Drive unless the config says so explicitly
  await rotateLogs(config.logDir); // launchd stdout/stderr files: 5 MB x 3
  await ensureStateDir(config);
  const lock = await acquireLock(files.lock, { waitMs: config.lockWaitMs });
  if (!lock) {
    report.locked = true;
    log('another cloudtidy process holds the lock; skipping this trigger');
    return report;
  }
  let pending: PendingStore | null = null,
    held: HeldStore | null = null;
  const clock = o.clock ?? (() => performance.now()),
    t0 = clock(); // the run time budget starts once the lock is held
  try {
    try {
      await access(layout.inbox, constants.R_OK);
      await readdir(layout.inbox);
    } catch {
      report.inboxReadable = false;
    }
    report.model = await checkModel(config); // also for a preview: whether a deferred file is due depends on it
    if (!report.inboxReadable) {
      report.counts = tally([], []);
      return report;
    }
    if (apply) {
      // crash recovery: dangling write-ahead intents become commits or aborts. An unreadable history is not fatal here: the first move's intent write fails and stops the run.
      report.recovered = await reconcileIntents(files.history).catch(e => {
        log(`history not readable: ${(e as Error).message}`);
        return { recovered: 0, aborted: 0 };
      });
      if (report.recovered.recovered || report.recovered.aborted)
        log(`history reconciled: ${report.recovered.recovered} recovered, ${report.recovered.aborted} aborted`);
    }
    // Sweep sees the root, not _Inbox: its pending bookkeeping is in memory only, so it can never clobber the inbox's pending state.
    pending = await PendingStore.load(kind === 'inbox' ? files.pending : null, o.now);
    // Files from a preview are compared by content below, so there is no need to watch them for changes a second time.
    const found = await collect(layout, o.only ? { ...config, debounceMs: 0 } : config, kind, pending, o.sleep),
      wanted = (name: string) => !o.only || o.only.has(nfc(name)),
      ready = found.ready.filter(f => wanted(f.name)),
      waiting = found.waiting.filter(i => wanted(i.file)),
      again = o.again || o.useCache === false;
    report.skipped.push(...found.skipped);
    const cache = o.useCache === false ? null : await DecisionCache.load(files.cache, await configFingerprint(config));
    if (o.fresh) cache?.fresh();
    held = await HeldStore.load(files.held);
    await held.save().catch(() => {}); // persists the cleanup when invalid entries were dropped (no-op otherwise)
    const plans = await plan(ready, config, {
      cache,
      held: again ? null : held,
      learner: config.learnFromFolders
        ? folderLearner({
            layout,
            config,
            file: files.examples,
            history: files.history,
            save: true,
            extract: o.extract,
            now: o.now,
          })
        : null,
      extract: o.extract,
      thorough: o.thorough,
      title: o.title,
      photo: o.photo,
      model: o.model,
      sleep: o.sleep,
      pending,
      modelAvailable: !!report.model?.available,
      apply,
      budget: { ms: config.maxRunSeconds * 1000, elapsed: () => clock() - t0 },
      onEvent: o.onEvent,
      signal: o.signal,
    });
    const { planned, stuck, left } = plans;
    if (left.length && !o.signal?.aborted)
      report.budget = {
        seconds: config.maxRunSeconds,
        elapsedSeconds: Math.round((clock() - t0) / 1000),
        left: left.length,
      };
    await cache?.save().catch(e => log(`decision cache not saved, continuing: ${(e as Error).message}`)); // only an optimization: a full disk must not stop the run here
    if (apply) for (const i of stuck) if (i.outcome === 'error') log(`error: ${i.file}: ${i.reason}`);
    waiting.push(...stuck);
    if (o.only) {
      const here = new Set([...planned.map(p => p.name), ...waiting.map(i => i.file)].map(nfc)),
        later = new Set(left.map(nfc));
      for (const name of o.only.keys())
        if (!here.has(name))
          waiting.push({ ...gone(config, name), detail: later.has(name) ? 'run_aborted' : 'source_missing' });
    }
    // Sweep sources are loose files in the iCloud root, not in _Inbox: a file that stays put must not claim an _Inbox destination.
    // Its retry schedule is not kept either: only another sweep looks at the file again.
    const stays = (i: Item): Item =>
      kind !== 'root'
        ? i
        : {
            ...i,
            ...(i.destination === `${config.inbox}/${i.file}` ? { destination: i.file } : {}),
            ...(i.outcome === 'pending' ? { detail: 'stays where it is; run "sort --root" again later' } : {}),
          };
    const ctx = {
      layout,
      config,
      kind,
      runId: report.runId,
      mode: o.mode ?? ('run' as const),
      historyFile: files.history,
      rename: o.rename,
      deviceOf: o.deviceOf,
      promised: new Map<string, string>(),
    };
    /** One pass over the plan. The preview is the same pass without the renames, so it shows what `--apply` would do, except for a rename that the system refuses. */
    const placeAll = async (really: boolean): Promise<Item[]> => {
      const items: Item[] = [];
      for (const [n, p] of planned.entries()) {
        if (o.signal?.aborted && really) {
          items.push(...planned.slice(n).map(x => notDone(config, x)));
          break;
        }
        try {
          const item = await place(ctx, p, really, o.only?.get(nfc(p.name)));
          items.push(item);
          if (!really) continue;
          o.onEvent?.({ type: 'placed', item: stays(item), done: n + 1, total: planned.length });
          if (item.outcome === 'moved' || item.outcome === 'review' || item.outcome === 'duplicate')
            pending!.clear(p.name); // the file left _Inbox: its pending entry goes in the same run
          if (item.outcome === 'error') log(`error: ${item.file}: ${item.detail ?? item.reason}`);
        } catch (e) {
          items.push({ ...plannedItem(config, p), outcome: 'error', detail: 'history_or_io_error' });
          if (e instanceof HistoryWriteError) {
            log(`aborting run: ${e.message}`);
            items.push(...planned.slice(n + 1).map(x => notDone(config, x)));
            break;
          } // history not writable: stop moving
          log(`error on one file, continuing: ${(e as Error).message}`); // one poisoned file must not starve every later file on every run
        }
      }
      return [...items, ...waiting].map(stays);
    };
    // No longer held, before anything moves. One that stays because it changed since the preview is held again.
    const released = apply && again && !o.signal?.aborted ? planned.filter(p => held!.has(p.sha256, p.name)) : [];
    for (const p of released) held.release(p.sha256, p.name);
    if (released.length) await held.save();
    report.items = await placeAll(apply);
    const stayed = new Set(report.items.filter(i => i.detail === 'changed_since_preview').map(i => nfc(i.file)));
    for (const p of released) if (stayed.has(nfc(p.name))) held.add(p.sha256, p.name);
    if (released.length) await held.save();
    if (o.signal?.aborted) report.aborted = true;
    report.counts = tally(report.items, report.skipped);
    return report;
  } finally {
    await pending?.save().catch(() => {});
    const s: Status = {
      v: 1,
      time: new Date().toISOString(),
      context: report.context,
      mode: report.mode,
      runId: report.runId,
      model: report.model,
      inboxReadable: report.inboxReadable,
      counts: report.counts,
      budget: {
        hit: !!report.budget,
        left: report.budget?.left ?? 0,
        streak: report.budget ? ((await readStatus(config).catch(() => null))?.budget?.streak ?? 0) + 1 : 0,
      },
    };
    if (o.mode !== 'sweep') await writeStatus(config, s).catch(() => {});
    await lock.release();
    if (apply && o.notify !== false && config.daemon.notify)
      await (typeof o.notify === 'function' ? o.notify : notify)(report.items); // after the release: a slow notification must not block the next run
  }
}
