import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { Config } from '../config';
import { type HistoryRecord, type MoveRecord, readHistory } from '../history';
import { key, resolveLayout } from '../paths';
import { describePending, PendingStore } from '../pending';
import { sureness, why } from '../reasons';
import { stateFiles } from '../state';
import { modelStats, statsLines } from '../stats';
import { count, err, json, local, out, type Parsed, say, UsageError } from '../ui';
import type { Command, Context } from './command';

export interface InReview {
  file: string;
  size: number;
  changed: string;
  /** Null: somebody else put it there. */
  reason: string | null;
  why: string;
  fits: string | null;
  runId: string | null;
}
/** What lies in Needs_Review, and why. */
export async function inReview(config: Config): Promise<InReview[]> {
  const dir = (await resolveLayout(config)).review,
    moves = (await readHistory(stateFiles(config).history)).filter((r): r is MoveRecord => r.type === 'move').reverse(),
    list: InReview[] = [];
  const names = await readdir(dir).catch(e => {
    const code = (e as NodeJS.ErrnoException).code ?? 'error';
    throw Error(
      code === 'ENOENT'
        ? `The folder ${config.inbox}/${config.review} does not exist. The command "setup" creates it.`
        : `${config.inbox}/${config.review} cannot be read (${code})`,
    );
  });
  for (const file of names.sort()) {
    if (file.startsWith('.')) continue;
    const s = await lstat(join(dir, file)).catch(e => (e as NodeJS.ErrnoException).code ?? 'error');
    if (s === 'ENOENT') continue; // gone since the listing: somebody is tidying up right now
    if (typeof s === 'string') {
      process.exitCode = 1;
      list.push({ file, size: 0, changed: '', reason: null, why: `cannot be read (${s})`, fits: null, runId: null });
      continue;
    }
    if (!s.isFile()) continue;
    const m = moves.find(r => key(r.destination) === key(join(dir, file))),
      id = m && /:fits:([\w-]+)$/.exec(m.reason)?.[1],
      fits = config.routes.find(r => r.id === id)?.folder ?? null,
      sure = m && sureness(m);
    list.push({
      file,
      size: s.size,
      changed: s.mtime.toISOString(),
      reason: m?.reason ?? null,
      why: m
        ? `${why({ ...m, reason: m.reason.replace(/:fits:[\w-]+$/, '') }, config)}${sure ? ` (model ${sure})` : ''}`
        : 'not put there by cloudtidy',
      fits,
      runId: m?.runId ?? null,
    });
  }
  return list;
}
/** Files that stay in the inbox for now, with what they wait for. */
export async function inWaiting(
  config: Config,
): Promise<{ file: string; reason: string; why: string; more: string }[]> {
  const store = await PendingStore.load(stateFiles(config).pending),
    here = new Set((await readdir((await resolveLayout(config)).inbox).catch(() => [] as string[])).map(key));
  return store
    .list()
    .filter(e => here.has(key(e.name)))
    .map(e => ({ file: e.name, reason: e.reason, why: why(e, config), more: describePending(e) }));
}
/** Run by run, the latest first. */
function historyLines(c: Context, records: HistoryRecord[], undone: Set<string>, root: string, verbose: boolean) {
  const runs = new Map<string, HistoryRecord[]>();
  for (const r of records) (runs.get(r.runId) ?? runs.set(r.runId, []).get(r.runId)!).push(r);
  const rel = (p: string) => relative(root, p) || p;
  for (const [id, list] of [...runs].reverse()) {
    const moves = list.filter((r): r is MoveRecord => r.type === 'move'),
      back = moves.filter(m => undone.has(m.id)).length;
    out(
      `${local(list[0]!.time)}  ${id}  ${moves.length ? `${count(moves.length, 'file')} sorted${back ? `, ${back === moves.length ? 'all' : back} put back` : ''}` : `${count(list.length, 'file')} put back`}`,
      'bold',
    );
    for (const r of list) {
      const same = basename(r.source) === basename(r.destination);
      out(
        `  ${basename(r.source)}  →  ${same ? dirname(rel(r.destination)) : rel(r.destination)}${verbose && r.type === 'move' ? `   ${why(r, c.config)} [${r.reason}, sha256 ${r.sha256.slice(0, 12)}]` : ''}`,
      );
    }
  }
}
const WHAT = ['review', 'waiting', 'history', 'stats'] as const;
export const list: Command = {
  name: 'list',
  args: '[review | waiting | history | stats]',
  summary: 'What needs you: review, waiting, history, stats',
  help: `  review      files in Needs_Review, with the reason and a folder that may fit
  waiting     files that stay in the inbox for now
  history     what was moved, run by run
  stats       how sure the model says it was, and what made it doubt. Only a
              statistic: the model is also sure of some wrong answers

Without a word it shows review and waiting.

  --verbose   more about each file
  --limit N   history: the last N files (default 50)
  --run ID    history: only this run
  --json      for scripts`,
  flags: ['--json', '--verbose'],
  values: ['--limit', '--run'],
  positionals: 1,
  async run(c, a: Parsed) {
    const what = a.pos[0] as (typeof WHAT)[number] | undefined,
      asJson = a.flags.has('--json'),
      verbose = a.flags.has('--verbose');
    if (what && !WHAT.includes(what)) throw new UsageError(`list ${WHAT.join(' | ')}`);
    if (what !== 'history' && Object.keys(a.values).length)
      throw new UsageError('--limit and --run belong to "list history"');
    if (what === 'stats') {
      const s = await modelStats(c.config);
      if (asJson) return json(s);
      for (const l of statsLines(s, verbose)) out(l);
      return;
    }
    if (what === 'history') {
      const all = await readHistory(stateFiles(c.config).history),
        run = a.values['--run'],
        n = Number(a.values['--limit'] ?? (run ? all.length || 1 : 50));
      if (!Number.isInteger(n) || n < 1) throw new UsageError('--limit needs a whole number above 0');
      const some = (run ? all.filter(r => r.runId === run) : all).slice(-n);
      if (asJson) return json(some);
      if (!some.length) return out(run && all.length ? `There is no run ${run}.` : 'Nothing was sorted yet.');
      const { root } = await resolveLayout(c.config);
      return historyLines(c, some, new Set(all.flatMap(r => (r.type === 'undo' ? [r.of] : []))), root, verbose);
    }
    const review =
        what === 'waiting'
          ? []
          : await inReview(c.config).catch((e: Error) => {
              if (what || asJson) throw e;
              err(e.message); // the files that wait are still worth showing
              process.exitCode = 1;
              return null;
            }),
      waiting = what === 'review' ? [] : await inWaiting(c.config);
    if (asJson) return json(what ? (what === 'review' ? review : waiting) : { review, waiting });
    if (review && what !== 'waiting') {
      out(`${c.config.inbox}/${c.config.review}`, 'bold');
      if (!review.length) out('  Empty. Nothing needs you.');
      for (const r of review) {
        out(`  ${r.file}`);
        out(`      ${r.why}${r.fits ? `. It looks like the files in ${r.fits}` : ''}`, 'dim');
        if (verbose && r.runId) out(`      [${r.reason}, run ${r.runId}]`, 'dim');
      }
      if (review.length) out('\nMove them where they belong in Finder. cloudtidy learns from the folders.');
    }
    if (what === 'waiting' || waiting.length) {
      if (!what) out();
      out(`Waiting in ${c.config.inbox}`, 'bold');
      if (!waiting.length) out('  Nothing.');
      for (const w of waiting) {
        out(`  ${w.file}`);
        out(`      ${w.why}${verbose ? ` (${w.more})` : ''}`, 'dim');
      }
      if (waiting.length) out(`\nThey are tried again on every run, also: ${say(c, 'sort')}`);
    }
  },
};
