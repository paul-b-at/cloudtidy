import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { evaluate, formatReport, readLabels } from '../evaluate';
import { folderLearner, selfTest } from '../examples';
import { resolveLayout } from '../paths';
import { ensureStateDir, stateFiles } from '../state';
import { json, out, type Parsed, text, UsageError } from '../ui';
import type { Command, Context } from './command';

async function evalFolder(c: Context, a: Parsed, dir: string | undefined) {
  if (!dir) throw new UsageError('dev eval <folder> [--expected labels.json] [--max-files N]');
  const max = a.values['--max-files'] === undefined ? undefined : Number(a.values['--max-files']),
    file = a.values['--expected'];
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 100000))
    throw new UsageError('--max-files needs a whole number from 1 to 100000');
  if (!(await stat(dir).catch(() => null))?.isDirectory()) throw Error(`This is not a folder that can be read: ${dir}`);
  const labels = file ? await readLabels(file, c.config) : null,
    r = await evaluate(dir, c.config, labels, {}, file ? [resolve(file)] : [], {
      maxFiles: max,
      verbose: a.flags.has('--verbose'),
    });
  if (a.flags.has('--json')) json(r);
  else text(formatReport(r));
}
async function learn({ config }: Context, a: Parsed) {
  const files = stateFiles(config),
    layout = await resolveLayout(config);
  if (!config.learnFromFolders && a.flags.has('--json')) return json({ learnFromFolders: false });
  if (!config.learnFromFolders) return out('Learning from the sorted folders is off ("learnFromFolders": false).');
  await ensureStateDir(config); // no lock: this can take minutes on a big folder, moves nothing, and the runs in the meantime must not wait
  const l = await folderLearner({
    layout,
    config,
    file: files.examples,
    history: files.history,
    save: true,
    all: true,
  })();
  if (!l) throw Error('the sorted folders could not be read (see the log)');
  const t = selfTest(l, config);
  if (a.flags.has('--json')) return json(t);
  for (const f of t.folders)
    out(
      `${String(f.examples).padStart(4)}  ${f.folder}${f.examples > f.readable ? `  (${f.examples - f.readable} without readable text: only their names can help)` : ''}`,
    );
  if (l.noOcr) out(`${t.unread} files could not be read: the text recognition is not built or cannot be started.`);
  if (t.comparing !== 'yes')
    out(
      `Words are not compared yet: ${t.comparing === 'unread_files' ? 'too many files in one folder are unread' : t.comparing === 'too_many_files' ? 'one folder has more files than are looked at' : 'too few sorted files have enough text'}. Until then only numbered series get a suggestion.`,
    );
  out(
    `Self-test, ${t.tested < t.total ? `${t.tested} of the ${t.total}` : `each of the ${t.total}`} files hidden in turn: ${t.right} would get the right folder suggested, ${t.wrong} a wrong one, ${t.tested - t.right - t.wrong} none.`,
  );
  if (t.misplaced.length) out('Possibly in the wrong folder (nothing was moved):');
  for (const m of t.misplaced)
    out(
      `  ${m.folder}/${m.file}  →  ${m.fits}?  (${m.like === null ? 'a rule matches its text; not used as an example' : `like ${m.like}`})`,
    );
}
export const dev: Command = {
  name: 'dev',
  args: 'eval <folder> | learn',
  summary: 'Reports for working on rules and learning',
  help: `Both only read.

  eval <folder>      route every file in a folder and report the result
    --expected FILE  compare with a list of right answers (labels.json)
    --max-files N    at most N files (default 500)
  learn              what the sorted folders teach, with a self-test. Reads all
                     of them, so iCloud may download files

  --verbose          eval: also the rules that matched, file by file
  --json             for scripts`,
  flags: ['--json', '--verbose'],
  values: ['--expected', '--max-files'],
  positionals: 2,
  async run(c, a) {
    const [what, dir] = a.pos;
    if (what === 'eval') return evalFolder(c, a, dir);
    if (what === 'learn' && !dir) return learn(c, a);
    throw new UsageError('dev eval <folder> | dev learn');
  },
};
