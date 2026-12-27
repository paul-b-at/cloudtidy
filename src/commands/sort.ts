import { INBOX_UNREADABLE } from '../report';
import { type RunOptions, type RunReport, runOnce, shown } from '../run';
import { BusyError, count, json, out, type Parsed, print, progress, say, UsageError, yesNo } from '../ui';
import { movable, viewRun } from '../view';
import type { Command, Context } from './command';

/** One run with a progress line. */
async function work(c: Context, a: Parsed, o: Partial<RunOptions>): Promise<RunReport> {
  const line = progress(!!process.stderr.isTTY && !a.flags.has('--json')),
    root = a.flags.has('--root');
  try {
    const r = await runOnce(c.config, {
      apply: false,
      notify: false,
      ...(root ? { kind: 'root' as const, mode: 'sweep' as const } : {}),
      again: a.flags.has('--again'),
      onEvent: line.onEvent,
      ...o,
    });
    if (r.locked) throw new BusyError();
    if (!r.inboxReadable) throw Error(INBOX_UNREADABLE);
    return r;
  } finally {
    line.end();
  }
}
const background = () => {
  if (process.env.CLOUDTIDY_CONTEXT === 'launchd') throw Error('only "run --daemon" works in the background');
};
const OPTIONS = `  --root      loose files in the root folder (iCloud Drive) instead of the inbox
  --again     decide every file anew, also files you put back with undo
  --verbose   also say why, and list what was left out
  --json      for scripts`;

export const preview: Command = {
  name: 'preview',
  summary: 'Show where the files in the inbox would go',
  help: `Moves nothing. Decisions are remembered, so "sort" afterwards is quick.

${OPTIONS}`,
  flags: ['--root', '--again', '--verbose', '--json'],
  async run(c, a) {
    background();
    const r = await work(c, a, { fresh: a.flags.has('--again') });
    if (r.counts.errors) process.exitCode = 1;
    if (a.flags.has('--json')) return json(r);
    print(
      viewRun(r, c.config, {
        applied: false,
        verbose: a.flags.has('--verbose'),
        root: a.flags.has('--root'),
        demo: c.demo,
        file: c.file,
      }),
    );
    const same = ['--root', '--again'].filter(f => a.flags.has(f)).map(f => ` ${f}`);
    if (movable(r.items)) out(`\nMove them: ${say(c, `sort${same.join('')}`)}`);
  },
};

export const sort: Command = {
  name: 'sort',
  summary: 'Show it, ask, then move them',
  help: `Moves exactly the files it has shown. A file that changed in the meantime stays.
Nothing is ever deleted or overwritten, and "undo" puts everything back.

  --yes       do not ask
${OPTIONS} (needs --yes)`,
  flags: ['--root', '--again', '--yes', '--verbose', '--json'],
  async run(c, a) {
    background();
    const yes = a.flags.has('--yes'),
      view = { verbose: a.flags.has('--verbose'), root: a.flags.has('--root'), demo: c.demo, file: c.file };
    if (a.flags.has('--json') && !yes) throw new UsageError('sort --json cannot ask: add --yes');
    let only: RunOptions['only'];
    if (!yes) {
      const seen = await work(c, a, { fresh: a.flags.has('--again') });
      print(viewRun(seen, c.config, { applied: false, ...view }));
      if (seen.counts.errors) process.exitCode = 1; // the second pass only looks at what can move
      only = shown(seen.items);
      if (!only.size) return;
      out();
      if (!(await yesNo(`Move ${count(only.size, 'file')}?`))) return out('Nothing was moved.');
    }
    const r = await work(c, a, { apply: true, only, fresh: yes && a.flags.has('--again') });
    if (r.counts.errors) process.exitCode = 1;
    if (a.flags.has('--json')) return json(r);
    const lines = viewRun(r, c.config, { applied: true, ...view });
    // everything went as shown a moment ago: one line is enough
    const quiet = only && !r.items.some(i => i.outcome === 'error' || i.outcome === 'skipped');
    print(quiet ? lines.slice(-1) : lines);
    if (r.items.some(i => ['moved', 'review', 'duplicate'].includes(i.outcome)))
      out(`Put them back: ${say(c, 'undo')}`);
  },
};
