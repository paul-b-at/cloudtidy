// What a command shows is what it does: nothing moves that was not on the screen, and every hint can be typed as it is.

import { expect, test } from 'bun:test';
import { appendFile, mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentSettings } from '../src/commands/auto';
import type { Shown } from '../src/engine';
import { installAgent, plistInput, plistPath, renderPlist } from '../src/install';
import { runOnce, shown } from '../src/run';
import { loadSettings } from '../src/settings';
import { HeldStore, stateFiles } from '../src/state';
import { typable } from '../src/ui';
import { viewRun } from '../src/view';
import {
  cliIn,
  exists,
  inboxFiles,
  inSandbox,
  inTerminal,
  model,
  put,
  type Sandbox,
  sandboxCfg,
  UNI_SHORT,
} from './helpers';

const BILL = 'Wien Energie GmbH\nRechnung\nRechnungsdatum: 12.03.2025\nRechnungsnummer 4711\nBetrag 50 EUR\n';
/** The CLI with the settings of the sandbox. */
const cli = async (sb: Sandbox) => {
  const cfg = await sandboxCfg(sb);
  return Object.assign((...a: string[]) => cliIn(sb, [...a, '--config', cfg]), { cfg });
};

test(
  'sort: copies shown for review stay when their original disappears during the question',
  inSandbox(async sb => {
    const go = await cli(sb);
    await put(sb, 'scan0.txt', BILL);
    await go('sort', '--yes');
    const original = JSON.parse((await go('list', 'history', '--json')).out)[0].destination as string;
    for (const n of ['scan1.txt', 'scan2.txt', 'scan3.txt']) await put(sb, n, BILL);
    const r = await inTerminal(sb, ['sort', '--config', go.cfg], 'y\n', { during: () => unlink(original) });
    expect(r.out).toContain('Move 3 files?');
    // the first would now be the original, the others its copies: none of them was shown like that
    expect(await inboxFiles(sb)).toContain('scan1.txt');
    expect(await exists(original)).toBe(false);
    expect(r.out).toContain('since the preview');
  }),
);
test(
  'sort: a file goes only to the folder it was shown for; only the number in its name may differ',
  inSandbox(async sb => {
    const o = { apply: true, model: model() },
      put2 = async (name: string, destination: (d: string) => string) => {
        await put(sb, name, `${UNI_SHORT} ${name}`);
        const seen = await runOnce(sb.config, { ...o, apply: false }),
          [key, was] = [...shown(seen.items)][0]!;
        const only = new Map<string, Shown>([[key, { ...was, destination: destination(was.destination) }]]);
        const [i] = (await runOnce(sb.config, { ...o, only })).items;
        await rm(join(sb.inbox, name), { force: true });
        return i!.detail ?? i!.outcome;
      };
    expect(await put2('a.txt', d => d)).toBe('moved');
    expect(await put2('b.txt', d => d.replace('.txt', ' (2).txt'))).toBe('moved');
    expect(await put2('c.txt', d => d.replace('01_Studies', '04_Personal'))).toBe('changed_since_preview');
    expect(await put2('d.txt', d => d.replace('d.txt', 'other.txt'))).toBe('changed_since_preview');
    expect(await put2('e.txt', d => d.replace('.txt', ' (x).txt'))).toBe('changed_since_preview');
  }),
);
test(
  'sort --again: a file that stays because it changed is still held after its undo',
  inSandbox(async sb => {
    await put(sb, 'a.txt', UNI_SHORT);
    const held = async () => {
        const h = await HeldStore.load(stateFiles(sb.config).held);
        return h.has((await runOnce(sb.config, { ...o, apply: false })).items[0]!.sha256, 'a.txt');
      },
      o = { model: model(), again: true };
    const [i] = (await runOnce(sb.config, { ...o, apply: false })).items,
      h = await HeldStore.load(stateFiles(sb.config).held);
    h.add(i!.sha256, 'a.txt');
    await h.save();
    const only = new Map([['a.txt', { sha256: i!.sha256, destination: 'elsewhere/a.txt' }]]);
    expect((await runOnce(sb.config, { ...o, apply: true, only })).items[0]!.detail).toBe('changed_since_preview');
    expect(await held()).toBe(true);
    await runOnce(sb.config, { ...o, apply: true, only: new Map([['a.txt', i!]]) });
    expect(await inboxFiles(sb)).toEqual([]);
  }),
);
test(
  'sort: a file that the time budget left out is not called gone',
  inSandbox(async sb => {
    for (const n of ['a.txt', 'b.txt']) await put(sb, n, `${UNI_SHORT} ${n}`);
    const seen = await runOnce(sb.config, { apply: false, model: model() });
    let t = 0;
    const r = await runOnce(
      { ...sb.config, maxRunSeconds: 60 },
      { apply: true, model: model(), only: shown(seen.items), clock: () => (t += 40_000) },
    );
    expect(r.items.filter(i => i.detail === 'source_missing')).toEqual([]);
    expect(r.items.some(i => i.detail === 'run_aborted')).toBe(true);
  }),
);
test(
  'undo: only what was shown goes back, also when more has happened meanwhile',
  inSandbox(async sb => {
    const go = await cli(sb),
      h = join(sb.state, 'history.jsonl');
    for (const n of ['a', 'b', 'c']) await put(sb, `${n}.txt`, `${UNI_SHORT} ${n}`);
    await go('sort', '--yes');
    const lines = (await readFile(h, 'utf8')).trim().split('\n'),
      own = lines.filter(l => l.includes('a.txt'));
    await writeFile(h, `${own.join('\n')}\n`); // the background has only got as far as the first file
    const during = () => appendFile(h, `${lines.filter(l => !own.includes(l)).join('\n')}\n`);
    expect((await inTerminal(sb, ['undo', '--config', go.cfg], 'y\n', { during })).out).toContain('1 file put back');
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  }),
);
test(
  'undo: a file that could not go back stays, even if its old place is free by now; then the run before is named',
  inSandbox(async sb => {
    const go = await cli(sb);
    await put(sb, 'first.txt', `${UNI_SHORT} 1`);
    await go('sort', '--yes');
    for (const n of ['a', 'b']) await put(sb, `${n}.txt`, `${UNI_SHORT} ${n}`);
    await go('sort', '--yes');
    const first = JSON.parse((await go('list', 'history', '--json')).out)[0].runId as string;
    await put(sb, 'a.txt', 'a new one');
    const r = await inTerminal(sb, ['undo', '--config', go.cfg], 'y\n', {
      during: () => unlink(join(sb.inbox, 'a.txt')),
    });
    expect(r.out).toContain('Cannot go back');
    expect(await inboxFiles(sb)).toEqual(['b.txt']);
    expect(r.out).toContain(`undo ${first}`);
    expect(r.out).not.toContain('Run it again');
    // now a.txt can go back, and then nothing of that run is left
    expect((await go('undo', '--yes')).out).toContain('Run it again for the run before');
    expect((await go('undo', '--yes')).out).not.toContain('run before');
    expect(await inboxFiles(sb)).toEqual(['a.txt', 'b.txt', 'first.txt']);
    expect((await go('list', 'history', '--run', first)).out).toContain('put back');
  }),
);
test(
  'a new name is shown for review too',
  inSandbox(async sb => {
    const T =
      'Protokoll der Sitzung vom Gartenverein Sonnenhang. Anwesend waren viele Mitglieder und besprochen wurde der neue Zaun am Weg hinter dem Haus.';
    await put(sb, 'IMG_1234.txt', T);
    const r = await runOnce(sb.config, {
        apply: false,
        extract: async () => T,
        model: model({ route: 'review', needsReview: true }),
        title: (async () => 'Protokoll Gartenverein Sonnenhang') as never,
      }),
      name = r.items[0]!.destination.split('/').at(-1)!;
    expect(name).not.toBe('IMG_1234.txt');
    const lines = viewRun(r, sb.config, { applied: false, demo: false, verbose: false }).map(l => l.text);
    expect(lines.find(l => l.includes('IMG_1234.txt'))).toContain(`→ ${name}`);
  }),
);
test(
  'an answer typed before the question does not count',
  inSandbox(async sb => {
    const go = await cli(sb);
    await put(sb, 'a.txt', UNI_SHORT);
    const r = await inTerminal(sb, ['sort', '--config', go.cfg], '\n', { early: 'y\n' });
    expect(r.out).toContain('Nothing was moved');
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  }),
);
test(
  'sort: a file that cannot be sorted means exit code 1, also after a yes or a no to the others',
  inSandbox(async sb => {
    const go = await cli(sb);
    await put(sb, 'a.txt', UNI_SHORT);
    await put(sb, 'b.xyz', 'b');
    await rm(sb.review, { recursive: true });
    const no = await inTerminal(sb, ['sort', '--config', go.cfg], 'n\n');
    expect(no).toMatchObject({ code: 1, out: expect.stringContaining('Nothing was moved.') });
    expect((await inTerminal(sb, ['sort', '--config', go.cfg], 'y\n')).code).toBe(1);
    expect(await inboxFiles(sb)).toEqual(['b.xyz']);
  }),
);
test(
  'a line break in a file name never makes a line of its own',
  inSandbox(async sb => {
    const go = await cli(sb),
      name = 'a.txt\nforged.txt';
    await writeFile(join(sb.review, name), 'x');
    await writeFile(join(sb.inbox, name), UNI_SHORT);
    await writeFile(join(sb.inbox, 'ok.txt'), UNI_SHORT);
    for (const args of [
      ['list'],
      ['list', 'review'],
      ['preview', '--verbose'],
      ['explain', join(sb.inbox, name)],
      ['run', '--daemon', '--verbose'],
      ['dev', 'eval', sb.inbox, '--verbose'],
    ]) {
      const { out } = await go(...args);
      expect(out, args.join(' ')).toContain('forged.txt');
      expect(out, args.join(' ')).not.toMatch(/^\s*forged/m);
    }
  }),
);
test(
  'hints can be typed as they are: with --config, --demo and --again',
  inSandbox(async sb => {
    const go = await cli(sb),
      file = await sandboxCfg(sb, {}, 'my config.json');
    await put(sb, 'a.txt', UNI_SHORT);
    expect((await go('preview', '--again')).out).toContain(` sort --again --config ${go.cfg}\n`);
    expect((await go()).out).toContain(` setup --config ${go.cfg}\n`);
    expect((await cliIn(sb, ['preview', '--config', file])).out).toContain(` sort --config '${file}'\n`);
    expect((await go('sort', '--yes')).out).toContain(` undo --config ${go.cfg}\n`);
    expect(typable({ demo: true }, 'Fix it with: cloudtidy setup')).toMatch(/cloudtidy setup --demo$/);
    expect(typable({ demo: false, file: '/x.json' }, 'run "cloudtidy auto restart" here')).toMatch(
      /cloudtidy auto restart --config \/x\.json" here$/,
    );
  }),
);
test(
  'files that can never be sorted are mentioned without --verbose',
  inSandbox(async sb => {
    const go = await cli(sb);
    await put(sb, `${'x'.repeat(170)}.txt`, 'x');
    await put(sb, '.hidden', 'x');
    expect((await go('preview')).out).toContain('1 file cannot be sorted (unsafe name). --verbose lists it.');
  }),
);
test(
  '--json is JSON or wrong usage, never a sentence',
  inSandbox(async sb => {
    const file = await sandboxCfg(sb, { learnFromFolders: false }, 'off.json');
    expect(JSON.parse((await cliIn(sb, ['dev', 'learn', '--json', '--config', file])).out)).toEqual({
      learnFromFolders: false,
    });
    const r = await cliIn(sb, ['folders', 'set', 'uni', 'Study', '--json', '--yes', '--config', file]);
    expect(r).toMatchObject({ code: 2, out: '' });
  }),
);
test(
  'demo --reset while the demo is in use: exit code 3',
  inSandbox(async sb => {
    const dir = join(sb.dir, 'demo'),
      env = { CLOUDTIDY_DEMO_DIR: dir };
    await cliIn(sb, ['demo'], env);
    await mkdir(join(dir, 'state'), { recursive: true });
    await writeFile(
      stateFiles({ stateDir: join(dir, 'state') } as never).lock,
      JSON.stringify({ pid: process.pid, token: 'x', startedAt: '' }),
    );
    expect((await cliIn(sb, ['demo', '--reset'], env)).code).toBe(3);
  }),
);
test(
  'auto restart goes on with the settings of the installed agent, unless --config names others',
  inSandbox(async sb => {
    const home = join(sb.dir, 'home'),
      mine = await loadSettings({ file: await sandboxCfg(sb, {}, 'mine.json') }),
      its = await sandboxCfg(sb, { daemon: { apply: true, intervalSec: 600, notify: false } }, 'its.json');
    await mkdir(join(home, 'Library/LaunchAgents'), { recursive: true });
    expect((await agentSettings({ settings: mine }, home)).file).toBe(mine.file); // none is installed
    const plist = (configPath: string) =>
      writeFile(plistPath(home), renderPlist(plistInput(sb.config, configPath, sb.inbox, '/usr/bin/true')));
    await plist(its);
    const s = await agentSettings({ settings: mine }, home);
    expect([s.file, s.config.daemon.apply]).toEqual([its, true]);
    expect((await agentSettings({ settings: mine, file: mine.file }, home)).file).toBe(mine.file);
    await plist(join(sb.dir, 'gone.json'));
    expect((await agentSettings({ settings: mine }, home)).file).toBe(mine.file);
  }),
);
test.skipIf(process.platform !== 'darwin')(
  'installing the agent does not say whether it sorts: only "auto" knows what is saved afterwards',
  inSandbox(async sb => {
    for (const p of [sb.config.classifier, sb.config.ocr]) await writeFile(p, '#!/bin/sh\n', { mode: 0o755 });
    const notes = await installAgent(sb.config, 'c.json', async () => ({ code: 0, output: '' }), join(sb.dir, 'home'), {
      bun: '/usr/bin/true',
    });
    expect(notes.join('\n')).not.toMatch(/apply|previews/);
    expect(await readdir(join(sb.dir, 'home/Library/LaunchAgents'))).toHaveLength(1);
  }),
);
