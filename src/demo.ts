// The practice folder of `cloudtidy demo`: sample documents, sorted for real, far away from the user's own files.
import { copyFile, lstat, mkdir, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { type Config, repoRoot, TESTING } from './config';
import { sha256File } from './fsx';
import { applyInit } from './init';
import { acquireLock } from './lock';
import { resolveLayout } from './paths';
import { loadSettings, parseJson, readOwn, replaceFile } from './settings';
import { stateFiles } from './state';
import { BusyError } from './ui';

/** Everything of the demo is in here: its config, documents, state and logs. */
export const demoDir = (TESTING && process.env.CLOUDTIDY_DEMO_DIR) || join(repoRoot, '.demo');
const documents = join(repoRoot, 'demo/files');
const at = (dir: string) => ({
  config: join(dir, 'config.json'),
  root: join(dir, 'Files'),
  state: join(dir, 'state'),
  logs: join(dir, 'logs'),
});
/** A real folder, or nothing. A link could lead somewhere else, so it is refused. */
async function ownFolder(path: string): Promise<boolean> {
  const s = await lstat(path).catch(() => null);
  if (s && !s.isDirectory()) throw Error(`the demo needs a folder here, not a file or a link: ${path}`);
  return !!s;
}
/** Creates the demo when it is missing. Never adds documents to one that exists: they may just be sorted. Returns its config file. */
export async function prepareDemo(dir = demoDir): Promise<{ file: string; inbox: string; fresh: boolean }> {
  const p = at(dir),
    fresh = !((await ownFolder(dir)) && (await ownFolder(p.root)) && (await readOwn(p.config)) !== null);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  // the names may have been changed with `folders`; the paths follow the checkout when it was moved
  const own = parseJson((await readOwn(p.config)) ?? '{}'),
    paths = { root: p.root, stateDir: p.state, logDir: p.logs },
    rest = { allowNonICloudRoot: true, debounceMs: 0, stabilityRetries: 0, daemon: { notify: false } },
    config = { ...rest, ...own, ...paths };
  if (JSON.stringify(config) !== JSON.stringify(own))
    await replaceFile(p.config, `${JSON.stringify(config, null, 2)}\n`);
  const { config: c } = await loadSettings({ file: p.config, env: {} }),
    layout = await resolveLayout(c);
  if (fresh) {
    await applyInit(layout, c);
    for (const name of await readdir(documents)) await copyFile(join(documents, name), join(layout.inbox, name));
  }
  return { file: p.config, inbox: layout.inbox, fresh };
}
/**
 * Back to the start. Removes the copies of the demo documents wherever they are now, and what cloudtidy remembers about them. A file with any
 * other content belongs to the user and stays; the paths of those files are returned.
 */
export async function resetDemo(dir = demoDir): Promise<string[]> {
  const p = at(dir),
    kept: string[] = [];
  if (!(await ownFolder(dir)) || !(await ownFolder(p.root))) return kept;
  // only the fixed places inside `dir`: the config could name others, or be broken
  const { dir: state, lock: lockFile, ...files } = stateFiles({ stateDir: p.state } as Config);
  await ownFolder(state);
  const lock = await acquireLock(lockFile, { waitMs: 1000 });
  if (!lock) throw new BusyError();
  try {
    const known = new Set<string>();
    for (const name of await readdir(documents)) known.add(await sha256File(join(documents, name)));
    const clear = async (folder: string) => {
      for (const e of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, e.name);
        if (e.isDirectory()) {
          await clear(path);
          await rmdir(path).catch(() => {}); // not empty: something of the user is in there
        } else if (e.isFile() && (e.name === '.DS_Store' || known.has(await sha256File(path)))) await unlink(path);
        else kept.push(path);
      }
    };
    await clear(p.root);
    for (const f of Object.values(files)) await rm(f, { force: true });
    await rm(p.config, { force: true });
  } finally {
    await lock.release();
  }
  return kept;
}
