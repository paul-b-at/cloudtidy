// Settings: defaults, presets, config.json, .env and variables; English folder names.
import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { repoRoot } from '../src/config';
import { doctor } from '../src/doctor';
import { folderVariable, type LoadOptions, loadSettings, parseEnv, saveAutomatic, terminalOnly } from '../src/settings';
import { heuristics, runCli } from './helpers';

/** A home folder with `config.json` and `.env`; both are optional. */
async function home(
  f: { config?: unknown; env?: string },
  run: (load: (o?: LoadOptions) => ReturnType<typeof loadSettings>, dir: string, home: string) => Promise<void>,
) {
  const at = await realpath(await mkdtemp(join(tmpdir(), 'cloudtidy-home-'))),
    dir = join(at, '.config', 'cloudtidy');
  try {
    await mkdir(dir, { recursive: true });
    if (f.config !== undefined) await writeFile(join(dir, 'config.json'), JSON.stringify(f.config));
    if (f.env !== undefined) await writeFile(join(dir, '.env'), f.env);
    await run((o = {}) => loadSettings({ home: at, env: {}, ...o }), dir, at);
  } finally {
    await rm(at, { recursive: true, force: true });
  }
}
const folders = (s: Awaited<ReturnType<typeof loadSettings>>) =>
  Object.fromEntries(s.config.routes.map(r => [r.id, r.folder]));

describe('layers', () => {
  test('without any file of the user the defaults count: English folder names, nothing Austrian', () =>
    home({}, async (load, dir) => {
      const s = await load();
      expect(folders(s)).toEqual({
        uni: '01_Studies',
        invoices: '02_Admin & Finance/Invoices',
        contracts: '02_Admin & Finance/Contracts',
        bank: '02_Admin & Finance/Bank',
        tax: '02_Admin & Finance/Taxes',
        receipts: '02_Admin & Finance/Receipts',
        admin: '02_Admin & Finance',
        dev: '03_Projects',
        personal: '04_Personal',
        tickets: '04_Personal/Tickets',
        images: '05_Pictures',
      });
      expect(s.from).toEqual({});
      expect(s.file).toBe(join(dir, 'config.json'));
      expect(s.config.knownSenders).toEqual([]);
      expect(JSON.stringify(s.config.routes)).not.toMatch(/SVS|ÖGK|Nethermoor|Parkkarte|Austria/);
    }));
  test('terminal beats .env beats config.json beats preset beats default, and every value knows where it comes from', () =>
    home(
      {
        config: {
          presets: ['austria'],
          inbox: 'A',
          routes: { uni: { folder: 'FromConfig' }, dev: { folder: 'FromConfig2' }, bank: { folder: 'Money' } },
        },
        env: 'CLOUDTIDY_FOLDER_UNI="From File"\nCLOUDTIDY_FOLDER_DEV=File2 # note\n',
      },
      async (load, dir) => {
        const s = await load({ env: { CLOUDTIDY_FOLDER_UNI: 'Terminal/Uni', PATH: '/bin', CLOUDTIDY_INBOX: '' } });
        expect(folders(s)).toMatchObject({ uni: 'Terminal/Uni', dev: 'File2', bank: 'Money', images: '05_Pictures' });
        expect(s.config.inbox).toBe('A'); // an empty variable is as good as none
        expect(s.from['folder:uni']).toEqual({ kind: 'terminal', label: 'CLOUDTIDY_FOLDER_UNI in this terminal' });
        expect(s.from['folder:dev']).toEqual({ kind: 'env-file', label: join(dir, '.env') });
        expect(s.from['folder:bank']).toEqual({ kind: 'config', label: join(dir, 'config.json') });
        expect(s.from['folder:images']).toBeUndefined();
        expect(s.config.knownSenders.map(k => k.name)).toContain('Wien Energie'); // the preset
        expect(terminalOnly(s).join('\n')).toContain('CLOUDTIDY_FOLDER_UNI=');
      },
    ));
  test('all the other variables: root, inbox, review, state and log folder; ~ is the home folder', () =>
    home({}, async load => {
      const { config } = await load({
        env: {
          CLOUDTIDY_ROOT: '~/Docs',
          CLOUDTIDY_INBOX: 'In',
          CLOUDTIDY_REVIEW: 'Check',
          CLOUDTIDY_STATE_DIR: '/s',
          CLOUDTIDY_LOG_DIR: '/l',
        },
      });
      expect(config).toMatchObject({ inbox: 'In', review: 'Check', stateDir: '/s', logDir: '/l' });
      expect(config.root).toEndWith('/Docs');
      expect(config.root).toStartWith('/');
    }));
  test('own rules are added, names are replaced, a route can be new or go away', () =>
    home(
      {
        config: {
          routes: {
            uni: { patterns: ['Bio\\s+101'] },
            dev: false,
            music: { folder: 'Music', description: 'Sheet music', patterns: ['Sonata'] },
          },
          knownSenders: [{ name: 'Example Power', aliases: [] }],
          daemon: { notify: false },
        },
      },
      async load => {
        const { config } = await load(),
          route = (id: string) => config.routes.find(r => r.id === id);
        expect(heuristics('x.txt', 'Bio 101', config)?.id).toBe('uni');
        expect(heuristics('x.txt', 'Übungsblatt 3', config)?.id).toBe('uni'); // still there
        expect(route('dev')).toBeUndefined();
        expect(route('music')).toMatchObject({ folder: 'Music', rename: false });
        expect(config.knownSenders.map(k => k.name)).toEqual(['Example Power']);
        expect(config.daemon).toEqual({ apply: false, notify: false, intervalSec: 120 });
      },
    ));
  test('a config with a complete list of routes stays complete: nothing is added to it', () =>
    home(
      {
        config: {
          version: 1,
          root: '/r',
          timeoutMs: 5000,
          routes: [{ id: 'a', folder: 'A', description: 'a', rename: false, patterns: [] }],
        },
      },
      async load => {
        const s = await load({ env: { CLOUDTIDY_FOLDER_A: 'B' } });
        expect(folders(s)).toEqual({ a: 'B' });
      },
    ));
});

describe('mistakes are errors that say what to do', () => {
  const fails = (f: { config?: unknown; env?: string }, env: Record<string, string>, ...say: string[]) =>
    home(f, async load => {
      const e = await load({ env }).then(
        () => 'no error',
        e => (e as Error).message,
      );
      for (const s of say) expect(e).toContain(s);
    });
  test('unknown or misspelled variables, in the terminal and in the file', async () => {
    await fails({}, { CLOUDTIDY_FOLDER_INVOICE: 'x' }, 'CLOUDTIDY_FOLDER_INVOICE', 'CLOUDTIDY_FOLDER_INVOICES');
    await fails({}, { CLOUDTIDY_ROT: '/x' }, 'CLOUDTIDY_ROT is not a setting', 'CLOUDTIDY_ROOT');
    await fails({ env: 'CLOUDTIDY_APPLY=true' }, {}, '.env', 'CLOUDTIDY_APPLY is not a setting');
    await fails({ env: 'PATH=/evil' }, {}, 'PATH is not a setting of cloudtidy');
    await fails({ env: 'CLOUDTIDY_CONFIG=/x' }, {}, 'CLOUDTIDY_CONFIG is not a setting');
    await fails({ env: 'just words' }, {}, 'line 1 is not NAME="value"');
  });
  test('unsafe folders are refused wherever they come from', async () => {
    for (const bad of ['../x', '/etc', '_Inbox/x', 'a//b', '.x', 'Pages'])
      await fails({}, { CLOUDTIDY_FOLDER_UNI: bad }, 'Invalid configuration');
    await fails({ env: 'CLOUDTIDY_FOLDER_UNI="02_Admin & Finance/Bank"' }, {}, 'used by another route');
    await fails({ env: 'CLOUDTIDY_ROOT=relative' }, {}, '"root" must be an absolute path');
  });
  test('config.json: unknown preset, unknown key, broken JSON, a program, a file others may change', async () => {
    await fails({ config: { presets: ['nowhere'] } }, {}, 'no preset "nowhere"');
    await fails({ config: { presets: ['../x'] } }, {}, '"presets"');
    await fails({ config: { colour: 1 } }, {}, 'unknown key "colour"');
    await fails({ config: { routes: { nix: false } } }, {}, '"routes.nix" does not exist');
    await fails({ config: { routes: { uni: { id: 'x' } } } }, {}, 'remove "id"');
    await fails({ config: [] }, {}, 'JSON object');
    await home({ config: {} }, async (load, dir) => {
      await chmod(join(dir, 'config.json'), 0o666);
      await expect(load()).rejects.toThrow('everybody may change it');
    });
  });
  test('a config that was named must exist, the usual one does not have to', () =>
    home({}, async (load, dir) => {
      await expect(load({ file: join(dir, 'other.json') })).rejects.toThrow('not found');
      await expect(load({ env: { CLOUDTIDY_CONFIG: join(dir, 'other.json') } })).rejects.toThrow('not found');
      expect((await load({ file: join(dir, 'config.json') })).config.inbox).toBe('_Inbox');
    }));
});

test('.env: quotes, comments, export; nothing is expanded or run', () => {
  expect({
    ...parseEnv('# c\n\nA=1\nexport B="x # y"\nC=\'$(id) `id` $HOME\'\r\n D = two words  # note\nE=\n'),
  }).toEqual({ A: '1', B: 'x # y', C: '$(id) `id` $HOME', D: 'two words', E: '' });
  expect(() => parseEnv('A=1\nA=2')).toThrow('set twice');
  expect(() => parseEnv('A="1')).toThrow('line 1');
  expect({ ...parseEnv('__proto__=x') }).toEqual({ ['__proto__']: 'x' });
  expect(folderVariable('my-route')).toBe('CLOUDTIDY_FOLDER_MY_ROUTE');
});
test('every preset fits the defaults', async () => {
  const names = (await readdir(resolve(repoRoot, 'config/presets'))).map(f => f.replace('.json', ''));
  expect(names).toContain('austria');
  await home({ config: { presets: names } }, async load => {
    expect((await load()).config.routes.length).toBeGreaterThan(5);
  });
});
test('general rules: German and English, whole words, and register data on an invoice is no court letter', () =>
  home({}, async load => {
    const { config } = await load(),
      id = (t: string) => heuristics('x.txt', t, config)?.id ?? null;
    for (const [t, want] of [
      ['Problem set 4', 'uni'],
      ['Residential lease agreement', 'contracts'],
      ['Home insurance policy no. 7', 'contracts'],
      ['Tax return 2025', 'tax'],
      ['Lohnsteuerbescheinigung 2025', 'tax'],
      ['Bürgeramt Mitte', 'admin'],
      ['Birth certificate', 'personal'],
      ['Impfausweis', 'personal'],
      ['Eintrittskarte', 'tickets'],
      ['Your e-ticket', 'tickets'],
      ['Bank statement October', 'bank'],
      ['Amtsgericht Musterstadt HRB 12345', null],
      ['Krankenversicherung', null], // public or private: the model decides
      ['Gesamtbetrag', null],
    ] as const)
      expect(id(t), t).toBe(want);
  }));
test('doctor says which file and which variable a setting comes from', () =>
  home({ env: 'CLOUDTIDY_FOLDER_UNI=Study' }, async (load, dir) => {
    const settings = await load(),
      row = (await doctor(settings.config, async () => ({ code: 1, output: '' }), { home: dir, settings })).find(
        c => c.name === 'settings',
      );
    expect(row?.detail).toContain('(does not exist: defaults)');
    expect(row?.detail).toContain(`folder:uni from ${join(dir, '.env')}`);
  }));
test('the CLI reads ~/.config/cloudtidy without --config, and auto refuses values that only this terminal knows', () =>
  home({ env: 'CLOUDTIDY_ROOT=/nonexistent/from-file' }, async (_load, _dir, at) => {
    const r = await runCli(['setup', '--folders'], { HOME: at });
    expect(r.err).toContain('/nonexistent/from-file');
    const i = await runCli(['auto', 'on'], { HOME: at, CLOUDTIDY_FOLDER_UNI: 'Only Here' });
    expect(i.code).toBe(1);
    expect(i.err).toContain('CLOUDTIDY_FOLDER_UNI="Only Here"');
  }));
test('auto on and off: only daemon.apply changes in config.json, and nothing is written when it is right already', () =>
  home({ config: { routes: { uni: { folder: 'Study' } }, daemon: { intervalSec: 600 } } }, async (load, dir) => {
    const file = join(dir, 'config.json'),
      read = async () => JSON.parse(await readFile(file, 'utf8'));
    await saveAutomatic(await load(), true);
    expect(await read()).toEqual({ routes: { uni: { folder: 'Study' } }, daemon: { intervalSec: 600, apply: true } });
    expect((await load()).config.daemon).toMatchObject({ apply: true, intervalSec: 600 });
    await saveAutomatic(await load(), false);
    const before = await readFile(file, 'utf8');
    await saveAutomatic(await load(), false);
    expect(await readFile(file, 'utf8')).toBe(before);
    expect((await read()).daemon.apply).toBe(false);
  }));
test('.env.example names every setting with its default', () =>
  readFile(resolve(repoRoot, '.env.example'), 'utf8').then(text => {
    const vars = parseEnv(text.replace(/^#(?=CLOUDTIDY_)/gm, ''));
    return home({}, async load => {
      const plain = await load(),
        all = await load({ env: vars });
      expect(all.config).toEqual(plain.config);
      expect(Object.keys(vars).sort()).toEqual(
        [
          ...plain.config.routes.map(r => folderVariable(r.id)),
          'CLOUDTIDY_INBOX',
          'CLOUDTIDY_LOG_DIR',
          'CLOUDTIDY_REVIEW',
          'CLOUDTIDY_ROOT',
          'CLOUDTIDY_STATE_DIR',
        ].sort(),
      );
    });
  }));
