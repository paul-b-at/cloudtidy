import { expect, test } from 'bun:test';
import { mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { version } from '../package.json';

const launcher = resolve(import.meta.dir, '../cloudtidy');
async function start(cwd: string, argv: string[], env: Record<string, string> = {}) {
  const p = Bun.spawn(argv, {
    cwd,
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: cwd, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
const tmp = async () => realpath(await mkdtemp(join(tmpdir(), 'cloudtidy-launcher-')));

test('launcher: starts from any folder and through a chain of links', async () => {
  const dir = await tmp();
  try {
    await symlink(launcher, join(dir, 'one'));
    await symlink('one', join(dir, 'cloudtidy')); // a relative link, as `ln -s` in the same folder makes it
    const r = await start(dir, [join(dir, 'cloudtidy'), '--version']);
    expect(r.err).toBe('');
    expect(r).toMatchObject({ code: 0, out: `cloudtidy ${version} (Bun ${Bun.version})\n` });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('launcher: a .env or bunfig.toml in the current folder neither runs code nor changes settings', async () => {
  const dir = await tmp();
  try {
    await writeFile(join(dir, 'evil.ts'), `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'ran'))}, '');`);
    await writeFile(join(dir, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
    await writeFile(join(dir, '.env'), 'BUN_OPTIONS=--preload=./evil.ts\nCLOUDTIDY_PLANTED=1\n');
    // The trap works: plain Bun runs the planted file and reads the planted variable ...
    const print = 'console.log(process.env.CLOUDTIDY_PLANTED ?? "clean")';
    await writeFile(join(dir, 'print.ts'), print);
    expect((await start(dir, [process.execPath, join(dir, 'print.ts')])).out).toBe('1\n');
    expect(await readdir(dir)).toContain('ran');
    await rm(join(dir, 'ran'));
    // ... and the launcher does not.
    expect((await start(dir, [launcher, '--version'])).code).toBe(0);
    expect(await readdir(dir)).not.toContain('ran');
    const flags = ['--no-env-file', `--config=${resolve(import.meta.dir, '../bunfig.toml')}`];
    expect((await start(dir, [process.execPath, ...flags, join(dir, 'print.ts')])).out).toBe('clean\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('launcher: without Bun it says what to install', async () => {
  const dir = await tmp();
  try {
    const r = await start(dir, ['/bin/sh', launcher, '--version'], { PATH: '/usr/bin:/bin' });
    // A machine-wide Bun in /opt/homebrew or /usr/local is found even without PATH; then the version is right too.
    if (r.code !== 0) expect(r.err).toContain('https://bun.sh');
    else expect(r.out).toStartWith('cloudtidy ');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
