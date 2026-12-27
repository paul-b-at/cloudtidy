// `cloudtidy demo`: a practice folder that can never reach the user's own files.

import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import defaults from '../config/default.config.json';
import expected from '../demo/expected.json';
import { prepareDemo, resetDemo } from '../src/demo';
import { exists } from '../src/fsx';
import { loadSettings } from '../src/settings';
import { runCli } from './helpers';

const files = join(import.meta.dir, '../demo/files');
const temp = (f: (dir: string, outside: string) => Promise<void>) => async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'cloudtidy-demo-')));
  try {
    await mkdir(join(base, 'outside'));
    await f(join(base, 'demo'), join(base, 'outside'));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
};
const inbox = async (dir: string) => (await readdir(join(dir, 'Files/_Inbox'))).filter(n => n !== 'Needs_Review');

test('every demo document has an expected folder, and every one from the internet a source', async () => {
  const names = (await readdir(files)).map(n => n.normalize('NFC')).sort();
  expect(Object.keys(expected).sort()).toEqual(names);
  const ids = [...defaults.routes.map(r => r.id), 'review', 'stays'];
  for (const [name, id] of Object.entries(expected)) expect(ids, name).toContain(id);
  const sources = await readFile(join(files, '../SOURCES.md'), 'utf8'),
    made = await readFile(join(files, '../make.ts'), 'utf8');
  for (const n of names) expect(sources.includes(`\`${n}\``) || made.includes(n), n).toBe(true);
});
test(
  'the demo is created once, and is not refilled while its documents are sorted',
  temp(async dir => {
    const a = await prepareDemo(dir);
    expect(a).toMatchObject({ fresh: true, inbox: join(dir, 'Files/_Inbox') });
    expect((await inbox(dir)).length).toBe(Object.keys(expected).length);
    await rename(join(dir, 'Files/_Inbox/fw9.pdf'), join(dir, 'Files/04_Personal/fw9.pdf'));
    expect((await prepareDemo(dir)).fresh).toBe(false);
    expect(await inbox(dir)).not.toContain('fw9.pdf');
    const { config } = await loadSettings({ file: a.file, env: {} });
    for (const p of [config.root, config.stateDir, config.logDir]) expect(p.startsWith(`${dir}/`), p).toBe(true);
    expect((await lstat(dir)).mode & 0o077).toBe(0);
  }),
);
test(
  'reset removes copies of demo documents wherever they are, and nothing else',
  temp(async (dir, outside) => {
    await prepareDemo(dir);
    const at = (...p: string[]) => join(dir, 'Files', ...p),
      mine = [at('01_Studies/mine.txt'), at('_Inbox/my folder/a.pdf'), at('_Inbox/fw9 changed.pdf')];
    await rename(at('_Inbox/fw9.pdf'), at('02_Admin & Finance/Taxes/renamed.pdf'));
    await mkdir(at('_Inbox/my folder'));
    for (const f of mine) await writeFile(f, 'mine');
    await writeFile(join(outside, 'fw9.pdf'), await readFile(join(files, 'fw9.pdf')));
    await symlink(outside, at('_Inbox/link'));
    // a config that points to other places must not lead the reset there
    await writeFile(join(outside, 'history.jsonl'), 'mine');
    const cfg = join(dir, 'config.json'),
      own = JSON.parse(await readFile(cfg, 'utf8'));
    await writeFile(cfg, JSON.stringify({ ...own, root: outside, stateDir: outside, logDir: outside }));
    expect((await resetDemo(dir)).sort()).toEqual([...mine, at('_Inbox/link')].sort());
    for (const f of mine) expect(await readFile(f, 'utf8')).toBe('mine');
    expect((await readdir(outside)).sort()).toEqual(['fw9.pdf', 'history.jsonl']);
    expect(await exists(at('02_Admin & Finance/Taxes/renamed.pdf'))).toBe(false);
    expect((await prepareDemo(dir)).fresh).toBe(true);
    expect((await inbox(dir)).length).toBe(Object.keys(expected).length + 3);
  }),
);
test(
  'a broken demo config does not stop a reset, a link in place of the demo does',
  temp(async (dir, outside) => {
    await prepareDemo(dir);
    await writeFile(join(dir, 'config.json'), '{');
    expect(await resetDemo(dir)).toEqual([]);
    expect((await prepareDemo(dir)).fresh).toBe(true);
    await rm(join(dir, 'Files'), { recursive: true });
    await symlink(outside, join(dir, 'Files'));
    await expect(prepareDemo(dir)).rejects.toThrow('not a file or a link');
    await expect(resetDemo(dir)).rejects.toThrow('not a file or a link');
    expect(await readdir(outside)).toEqual([]);
  }),
);
test(
  'CLI: --demo ignores the variables of the terminal, and has no background sorting',
  temp(async (dir, outside) => {
    const env = {
      CLOUDTIDY_DEMO_DIR: dir,
      CLOUDTIDY_ROOT: outside,
      CLOUDTIDY_STATE_DIR: outside,
      CLOUDTIDY_INBOX: 'Other',
    };
    const made = await runCli(['demo'], env);
    expect(made.code, made.err).toBe(0);
    const rows = JSON.parse((await runCli(['folders', '--json', '--demo'], env)).out);
    expect(rows.find((r: { id: string }) => r.id === 'inbox')).toMatchObject({
      folder: '_Inbox',
      files: Object.keys(expected).length,
    });
    expect((await runCli(['folders', 'use', 'german', '--yes', '--demo'], env)).code).toBe(0);
    expect(await readdir(join(dir, 'Files'))).toContain('01_Uni');
    expect((await runCli(['demo', '--reset'], env)).out).toContain('The demo is ready');
    expect((await readdir(join(dir, 'Files'))).sort()[0]).toBe('01_Studies');
    for (const args of [
      ['auto', 'on'],
      ['auto', 'off'],
      ['run', '--daemon'],
      ['status', '--config', 'x.json'],
    ])
      expect((await runCli([...args, '--demo'], env)).code, args[0]).toBe(2);
    expect(await readdir(outside)).toEqual([]);
  }),
);
