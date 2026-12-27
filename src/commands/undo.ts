import { basename, dirname, relative } from 'node:path';
import type { Config } from '../config';
import {
  newRunId,
  pendingIntents,
  readHistory,
  readRawHistory,
  reconcileIntents,
  type UndoItem,
  undoable,
  undoMoves,
} from '../history';
import { resolveLayout } from '../paths';
import { stateFiles } from '../state';
import { count, json, out, say, UsageError, yesNo } from '../ui';
import { type Command, locked } from './command';

/** Why a file cannot go back. */
export const STATUS: Record<UndoItem['status'], string> = {
  would_restore: '',
  restored: '',
  skipped_missing: 'it is not there any more',
  skipped_changed: 'it was changed since',
  skipped_original_occupied: 'another file has its old name',
  skipped_unsafe: 'the journal entry is not safe to follow',
  skipped_error: 'it could not be moved',
};
/** What would go back from `run` (the last one by default). With `only`, exactly these moves go back. */
export async function putBack(config: Config, run?: string, only?: ReadonlySet<string>): Promise<UndoItem[]> {
  const layout = await resolveLayout(config),
    { history } = stateFiles(config),
    go = () =>
      undoMoves(config, layout, history, { runId: run, last: !run, only }, { apply: !!only, undoRunId: newRunId() });
  if (only) return locked(config, go);
  // a move that was interrupted before its record is only known once it is settled, exactly as at the start of a sort
  if (pendingIntents(await readRawHistory(history)).length) await locked(config, () => reconcileIntents(history));
  return go();
}
export const undo: Command = {
  name: 'undo',
  args: '[run]',
  summary: 'Put the files of the last run back',
  help: `Without a run it takes the last one; "list history" shows the others. Files go
back only if they are unchanged and their old place is free. They stay there:
only "sort --again" sorts them once more.

  --yes       do not ask
  --json      for scripts (needs --yes to move anything)`,
  flags: ['--yes', '--json'],
  positionals: 1,
  async run(c, a) {
    const files = stateFiles(c.config),
      layout = await resolveLayout(c.config),
      runId = a.pos[0],
      asJson = a.flags.has('--json');
    if (runId !== undefined && !/^[\w-]+$/.test(runId)) throw new UsageError(`not a run: ${runId}`);
    const seen = await putBack(c.config, runId);
    if (!seen.length) {
      if (asJson) json([]);
      else if (runId) out(`There is nothing to undo for the run ${runId}. "${say(c, 'list history')}" shows the runs.`);
      else out('Nothing to undo.');
      if (runId) process.exitCode = 1;
      return;
    }
    const run = seen[0]!.runId;
    /** Without a run, `undo` always means the last one. It never gets past a file that cannot go back, so then name the run before. */
    const earlier = async () => {
      if (runId) return;
      const rest = undoable(await readHistory(files.history)),
        before = rest.find(m => m.runId !== run);
      if (before)
        out(
          rest[0]!.runId === run
            ? `The run before: ${say(c, `undo ${before.runId}`)}`
            : 'Run it again for the run before.',
        );
    };
    const place = (p: string) => relative(layout.root, p) || p,
      line = (i: UndoItem) =>
        `  ${basename(i.from)}  →  ${dirname(place(i.to))}${basename(i.to) === basename(i.from) ? '' : `/${basename(i.to)}`}`;
    const report = (items: UndoItem[], done: boolean) => {
      const good = items.filter(i => i.status === (done ? 'restored' : 'would_restore')),
        bad = items.filter(i => !good.includes(i));
      if (bad.length) out('Cannot go back', 'red');
      for (const i of bad) out(`  ${place(i.from)}: ${STATUS[i.status]}${i.detail ? ` (${i.detail})` : ''}`);
      if (bad.length || good.some(i => i.detail)) process.exitCode = 1;
      for (const i of good) if (i.detail) out(`  ${place(i.to)}: ${i.detail}`);
      return good;
    };
    let only = new Set(seen.map(i => i.id));
    if (!a.flags.has('--yes')) {
      if (asJson) return json(seen);
      const good = report(seen, false);
      if (!good.length) return earlier();
      only = new Set(good.map(i => i.id));
      out(`Back from the run ${run}`, 'bold');
      for (const i of good) out(line(i));
      if (!(await yesNo(`\nPut ${count(good.length, 'file')} back?`))) return out('Nothing was moved.');
    }
    // the files that were shown, even if the background has sorted something since
    const done = await putBack(c.config, run, only);
    if (asJson) {
      if (done.some(i => i.status !== 'restored' || i.detail)) process.exitCode = 1;
      return json(done);
    }
    const back = report(done, true);
    out(`${count(back.length, 'file')} put back.`);
    await earlier();
  },
};
