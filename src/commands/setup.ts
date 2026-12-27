import { lstat, mkdir, readlink, stat, symlink } from 'node:fs/promises';
import { homedir, release } from 'node:os';
import { join } from 'node:path';
import { checkModel } from '../classifier';
import { repoRoot } from '../config';
import { ocrSmoke } from '../doctor';
import { applyInit, planInit } from '../init';
import { assertApplyAllowed, resolveLayout } from '../paths';
import { count, out, say, yesNo } from '../ui';
import { type Command, type Context, locked } from './command';

const time = (path: string) =>
  stat(path).then(
    s => s.mtimeMs,
    () => 0,
  );
/** Missing, or older than its source (after an update). */
export async function outdated(dir = repoRoot): Promise<string[]> {
  const list: string[] = [];
  for (const h of ['classify', 'ocr'])
    if ((await time(join(dir, 'bin', h))) < (await time(join(dir, 'helpers', `${h}.swift`)))) list.push(h);
  return list;
}
const line = (good: boolean, text: string) => out(`${good ? '✓' : '!'} ${text}`, good ? undefined : 'yellow');

/** The folders in the root. Only this and `folders` ever create one. */
async function makeFolders(c: Context, yes: boolean): Promise<void> {
  const layout = await resolveLayout(c.config),
    plan = await planInit(layout, c.config),
    missing = plan.steps.filter(s => s.action === 'create'),
    bad = plan.steps.filter(s => s.action === 'problem');
  if (bad.length) {
    for (const s of bad) out(`  ${s.path}: ${s.detail}`, 'red');
    throw Error('These folders cannot be used. Fix them first; nothing was created.');
  }
  if (!missing.length) return line(true, `All ${plan.steps.length} folders are there`);
  await assertApplyAllowed(layout, c.config);
  out(`\n${count(missing.length, 'folder')} missing in ${layout.root}`, 'bold');
  for (const s of missing) out(`  ${s.path}`);
  if (!c.config.allowNonICloudRoot)
    out('\nOn a new Mac wait until iCloud Drive has synced, or the folders appear twice.', 'dim');
  if (!yes && !(await yesNo(`\nCreate ${missing.length === 1 ? 'it' : 'them'}?`))) return;
  await locked(c.config, () => applyInit(layout, c.config));
  line(true, `${count(missing.length, 'folder')} created`);
}
/** `cloudtidy` in every folder: a link in ~/.local/bin. Never replaces anything. */
async function link(yes: boolean, home = homedir()): Promise<void> {
  const dir = join(home, '.local', 'bin'),
    path = join(dir, 'cloudtidy'),
    target = join(repoRoot, 'cloudtidy'),
    there = await lstat(path).catch(() => null);
  if (there) {
    const same = there.isSymbolicLink() && (await readlink(path)) === target;
    if (!same) return line(false, `${path} belongs to something else, left alone`);
    line(true, `Linked: ${path}`);
    return inPath(dir);
  }
  if (!yes && !(await yesNo(`\nMake the command "cloudtidy" work in every folder? (a link in ${dir})`))) return;
  await mkdir(dir, { recursive: true });
  await symlink(target, path);
  line(true, `Linked: ${path}`);
  inPath(dir);
}
function inPath(dir: string) {
  if ((process.env.PATH ?? '').split(':').includes(dir)) return;
  out('  Add this line to ~/.zshrc and open a new terminal:');
  out('  export PATH="$HOME/.local/bin:$PATH"');
}
export const setup: Command = {
  name: 'setup',
  summary: 'Get this Mac ready (also after an update)',
  help: `Checks the Mac, builds the two helpers, prepares the text recognition, creates
missing folders, and offers a link so that "cloudtidy" works in every folder.
It asks before it changes anything outside of its own folder. Safe to repeat.

  --yes       do not ask
  --folders   only the folders`,
  flags: ['--yes', '--folders'],
  async run(c, a) {
    const yes = a.flags.has('--yes');
    if (a.flags.has('--folders')) return makeFolders(c, yes);
    if (process.platform !== 'darwin' || Number.parseInt(release(), 10) < 25 || process.arch !== 'arm64')
      throw Error(
        `cloudtidy needs a Mac with Apple silicon and macOS 26 or newer (and Bun for arm64, not under Rosetta).`,
      );
    line(true, 'This Mac is supported');
    if ((await outdated()).length) {
      out('  Building the two helpers ...', 'dim');
      const p = Bun.spawn(['/bin/bash', join(repoRoot, 'scripts', 'build-helpers.sh')], {
          stdout: 'ignore',
          stderr: 'pipe',
        }),
        said = await new Response(p.stderr).text(); // the compiler also warns when all is well
      if (await p.exited) throw Error(`The helpers could not be built:\n${said.trim()}`);
    }
    line(true, 'The helpers are built');
    // macOS prepares its text recognition the first time a program uses it. That takes longer than any document may take later.
    const slow = setTimeout(() => out('  Preparing the text recognition, once, about half a minute ...', 'dim'), 2000),
      ocr = await ocrSmoke({ ...c.config, timeoutMs: 180_000 }).finally(() => clearTimeout(slow));
    line(ocr.ok, ocr.ok ? 'The text recognition works' : `The text recognition does not work: ${ocr.detail}`);
    const model = await checkModel(c.config);
    line(
      model.available,
      model.available
        ? "Apple's model is available"
        : `Apple's model is not available (${model.reason}). Turn on Apple Intelligence in System Settings and wait until it is downloaded. Until then only the rules sort; other files wait.`,
    );
    if (!ocr.ok) process.exitCode = 1;
    await makeFolders(c, yes);
    if (!c.demo) await link(yes);
    out(`\nTry it with sample documents:  ${say({ demo: false }, 'demo')}`);
    out(`See what would happen to yours:  ${say(c, 'preview')}`);
  },
};
