// `folders`: the real folders and the settings get new names together.
import { expect, test } from 'bun:test';
import { appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import defaults from '../config/default.config.json';
import { folderLearner } from '../src/examples';
import { extract } from '../src/extract';
import { applyFolders, language, listFolders, namesOf, planFolders } from '../src/folders';
import { exclusiveRename } from '../src/fsx';
import {
  deriveHistory,
  newRunId,
  readHistory,
  readRawHistory,
  reconcileIntents,
  stamp,
  undoMoves,
} from '../src/history';
import { taxonomy } from '../src/init';
import { resolveLayout } from '../src/paths';
import { runOnce } from '../src/run';
import { folderVariable, loadSettings, type Settings } from '../src/settings';
import { configFingerprint, ensureStateDir, stateFiles } from '../src/state';
import { exists, failingModel, runCli, type Sandbox, sandbox, tree } from './helpers';

/** A sandbox whose settings are real files, with the German folders of old installations. */
async function german(
  run: (sb: Sandbox, load: () => Promise<Settings>, file: string) => Promise<void>,
  o: { env?: string; complete?: boolean } = {},
) {
  const sb = await sandbox({}, { taxonomy: false }),
    file = join(sb.dir, 'config', 'config.json'),
    load = () => loadSettings({ file, env: {} });
  try {
    await mkdir(dirname(file));
    const names = await language('german', sb.config),
      own = {
        root: sb.root,
        stateDir: sb.state,
        logDir: join(sb.dir, 'logs'),
        allowNonICloudRoot: true,
        debounceMs: 0,
        stabilityRetries: 0,
        classifier: sb.config.classifier,
        ocr: sb.config.ocr,
        daemon: { notify: false },
        note: undefined,
      };
    const routes = Object.fromEntries(Object.entries(names).map(([id, folder]) => [id, { folder }]));
    if (o.complete) {
      const base = JSON.parse(await readFile('config/default.config.json', 'utf8'));
      await writeFile(
        file,
        JSON.stringify({
          ...base,
          ...own,
          routes: base.routes.map((r: { id: string }) => ({ ...r, folder: names[r.id] })),
        }),
      );
    } else await writeFile(file, JSON.stringify(o.env === undefined ? { ...own, routes } : own));
    if (o.env !== undefined) await writeFile(join(dirname(file), '.env'), o.env);
    for (const f of taxonomy((await load()).config)) await mkdir(join(sb.root, f), { recursive: true });
    await run(sb, load, file);
  } finally {
    await sb.cleanup();
  }
}
const top = async (sb: Sandbox) => (await readdir(sb.root)).map(n => n.normalize('NFC')).sort();
const ENGLISH = ['01_Studies', '02_Admin & Finance', '03_Projects', '04_Personal', '05_Pictures', '_Inbox'];

for (const complete of [false, true])
  test(`German to English: folders, everything in them and the settings; undo still works (${complete ? 'complete' : 'short'} config)`, () =>
    german(
      async (sb, load, file) => {
        await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
        await writeFile(join(sb.inbox, 'tax.txt'), 'Steuerbescheid 2025');
        await writeFile(join(sb.root, '02_Admin & Finanzen', 'mine.txt'), 'of the user');
        await mkdir(join(sb.root, '02_Admin & Finanzen', 'Own folder'));
        const before = await load(),
          print = await configFingerprint(before.config);
        expect((await runOnce(before.config, { apply: true, model: failingModel })).counts.moved).toBe(2);
        const want = await language('english', before.config),
          steps = await planFolders(before.config, want);
        expect(steps.map(s => `${s.action} ${s.from} > ${s.to}`)).toEqual([
          'rename 01_Uni > 01_Studies',
          'rename 02_Admin & Finanzen > 02_Admin & Finance',
          'rename 03_Projekte & Dev > 03_Projects',
          'rename 04_Persönlich > 04_Personal',
          'rename 05_Bilder > 05_Pictures',
          'rename 02_Admin & Finance/Rechnungen > 02_Admin & Finance/Invoices',
          'rename 02_Admin & Finance/Verträge > 02_Admin & Finance/Contracts',
          'rename 02_Admin & Finance/Steuern > 02_Admin & Finance/Taxes',
          'rename 02_Admin & Finance/Belege > 02_Admin & Finance/Receipts',
        ]);
        expect(await exists(join(sb.root, '01_Uni', 'sheet.txt'))).toBe(true); // planning touches nothing
        expect(await applyFolders(before, want)).toMatchObject({ steps: expect.any(Array) });
        const after = await load();
        expect(namesOf(after.config)).toMatchObject(want);
        expect(await top(sb)).toEqual(ENGLISH);
        expect(await readFile(join(sb.root, '02_Admin & Finance', 'mine.txt'), 'utf8')).toBe('of the user');
        expect(await exists(join(sb.root, '02_Admin & Finance', 'Own folder'))).toBe(true);
        if (!complete) expect(JSON.parse(await readFile(file, 'utf8')).routes).toBeUndefined(); // the defaults again: nothing to say
        expect(await configFingerprint(after.config)).toBe(print); // no decision has to be made again
        // the old moves are known under their new place, and can be undone
        const h = stateFiles(after.config).history;
        expect((await readHistory(h)).map(r => r.destination.slice(sb.root.length + 1))).toEqual([
          '01_Studies/sheet.txt',
          '02_Admin & Finance/Taxes/tax.txt',
        ]);
        const undone = await undoMoves(
          after.config,
          await resolveLayout(after.config),
          h,
          { last: true },
          { apply: true, undoRunId: newRunId() },
        );
        expect(undone.map(u => u.status)).toEqual(['restored', 'restored']);
        expect((await readdir(sb.inbox)).sort()).toEqual(['Needs_Review', 'sheet.txt', 'tax.txt']);
        // and back again
        expect((await applyFolders(after, await language('german', after.config))).failed).toBeUndefined();
        expect(await top(sb)).toContain('02_Admin & Finanzen');
      },
      { complete },
    ));
test('names from the .env file are changed there; the rest of the file stays as it is', () =>
  german(
    async (sb, load, file) => {
      const s = await load();
      expect((await applyFolders(s, { uni: 'Study', bank: 'Money/Bank' })).failed).toBeUndefined();
      expect(await readFile(join(dirname(file), '.env'), 'utf8')).toBe(
        '# mine\nexport CLOUDTIDY_FOLDER_UNI="Study"\nCLOUDTIDY_REVIEW=Check\n',
      );
      expect(namesOf((await load()).config)).toMatchObject({ uni: 'Study', bank: 'Money/Bank', review: 'Check' });
      expect(await exists(join(sb.root, 'Money', 'Bank'))).toBe(true);
      const rows = await listFolders(await load());
      expect(rows.find(r => r.id === 'uni')).toMatchObject({
        folder: 'Study',
        files: 0,
        source: join(dirname(file), '.env'),
      });
      expect(rows.find(r => r.id === 'dev')).toMatchObject({ source: 'default' });
    },
    { env: '# mine\nexport CLOUDTIDY_FOLDER_UNI=Uni  # short\nCLOUDTIDY_REVIEW=Check\n' },
  ));
test('inbox and review get new names; files that wait and old moves are still known', () =>
  german(async (sb, load) => {
    await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
    await runOnce((await load()).config, { apply: true, model: failingModel });
    expect((await applyFolders(await load(), { inbox: 'Post', review: 'Check' })).failed).toBeUndefined();
    const s = await load();
    expect(await readdir(join(sb.root, 'Post'))).toEqual(['Check']);
    const layout = await resolveLayout(s.config);
    expect(
      (
        await undoMoves(
          s.config,
          layout,
          stateFiles(s.config).history,
          { last: true },
          { apply: true, undoRunId: newRunId() },
        )
      )[0]!.status,
    ).toBe('restored');
    expect((await readdir(join(sb.root, 'Post'))).sort()).toEqual(['Check', 'sheet.txt']);
  }));
test('never merges, never overwrites, never leaves the root: nothing is touched', () =>
  german(async (sb, load) => {
    await mkdir(join(sb.root, '01_Studies'));
    const before = await tree(sb.root),
      s = await load();
    expect((await planFolders(s.config, { uni: '01_Studies' })).at(-1)).toMatchObject({ action: 'problem' });
    expect((await applyFolders(s, await language('english', s.config))).failed).toContain('both exist');
    for (const bad of ['../x', '/x', '_Inbox/x', 'Pages', '02_Admin & Finanzen/Bank', ''])
      await expect(applyFolders(s, { uni: bad }), bad).rejects.toThrow('Invalid configuration');
    await expect(planFolders(s.config, { nix: 'x' })).rejects.toThrow('no folder "nix"');
    expect((await planFolders(s.config, { uni: '01_Uni/Sub' }))[0]).toMatchObject({ action: 'problem' });
    expect(await tree(sb.root)).toEqual(before);
    expect(namesOf((await load()).config).uni).toBe('01_Uni');
  }));
test('one folder of a shared parent moves alone; a parent that others still use stays', () =>
  german(async (sb, load) => {
    await writeFile(join(sb.root, '02_Admin & Finanzen', 'letter.txt'), 'x');
    const s = await load();
    expect((await planFolders(s.config, { invoices: 'Money/Bills' })).map(x => `${x.action} ${x.to}`)).toEqual([
      'create Money',
      'rename Money/Bills',
    ]);
    const admin = await planFolders(s.config, { admin: 'Letters' });
    expect(admin).toMatchObject([{ action: 'setting', detail: expect.stringContaining('also holds other folders') }]);
    expect((await applyFolders(s, { invoices: 'Money/Bills' })).failed).toBeUndefined();
    expect(await exists(join(sb.root, 'Money', 'Bills'))).toBe(true);
    expect(await exists(join(sb.root, '02_Admin & Finanzen', 'Verträge'))).toBe(true);
  }));
test('a folder that was renamed by hand, or does not exist yet: only the setting follows', () =>
  german(async (sb, load) => {
    await rename(join(sb.root, '01_Uni'), join(sb.root, 'Study'));
    await rm(join(sb.root, '03_Projekte & Dev'), { recursive: true });
    const s = await load();
    expect((await applyFolders(s, { uni: 'Study', dev: 'Code' })).steps.map(x => x.action)).toEqual([
      'setting',
      'setting',
    ]);
    expect(namesOf((await load()).config)).toMatchObject({ uni: 'Study', dev: 'Code' });
    expect(await exists(join(sb.root, 'Code'))).toBe(false);
  }));
test('a stop in the middle: what is done is saved, the rest can be done later, old moves stay undoable', () =>
  german(async (sb, load) => {
    await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
    await writeFile(join(sb.inbox, 'cv.txt'), 'Lebenslauf');
    const s = await load(),
      want = await language('english', s.config);
    await runOnce(s.config, { apply: true, model: failingModel });
    let n = 0;
    const onBackend = () => {
      if (++n === 3) throw Error('power cut');
    };
    await expect(applyFolders(s, want, { rename: { onBackend } })).rejects.toThrow('power cut');
    expect(await top(sb)).toEqual([
      '01_Studies',
      '02_Admin & Finance',
      '03_Projekte & Dev',
      '04_Persönlich',
      '05_Bilder',
      '_Inbox',
    ]);
    const half = await load();
    expect(namesOf(half.config)).toMatchObject({
      uni: '01_Studies',
      invoices: '02_Admin & Finance/Rechnungen',
      dev: '03_Projekte & Dev',
    });
    expect((await applyFolders(half, want)).failed).toBeUndefined();
    expect(await top(sb)).toEqual(ENGLISH);
    const { config } = await load(),
      done = await undoMoves(
        config,
        await resolveLayout(config),
        stateFiles(config).history,
        { last: true },
        { apply: true, undoRunId: newRunId() },
      );
    expect(done.map(u => u.status)).toEqual(['restored', 'restored']);
  }));
test('a crash between the rename and its record: the next run settles it, for a done and for a missing rename', () =>
  german(async (sb, load) => {
    const s = await load(),
      h = stateFiles(s.config).history,
      from = join(sb.root, '01_Uni'),
      to = join(sb.root, '01_Studies');
    await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
    await runOnce(s.config, { apply: true, model: failingModel });
    const rec = { type: 'folder' as const, ...stamp('r'), from, to, ino: (await lstat(from)).ino };
    await appendFile(h, `${JSON.stringify(rec)}\n`);
    expect(deriveHistory(await readRawHistory(h))[0]!.destination).toBe(join(from, 'sheet.txt')); // not settled: does not count
    expect(await reconcileIntents(h)).toEqual({ recovered: 0, aborted: 1 });
    await appendFile(h, `${JSON.stringify({ ...rec, id: 'second' })}\n`);
    expect(await exclusiveRename(from, to)).toBe('ok');
    expect(await reconcileIntents(h)).toEqual({ recovered: 1, aborted: 0 });
    expect(deriveHistory(await readRawHistory(h))[0]!.destination).toBe(join(to, 'sheet.txt'));
    expect(await reconcileIntents(h)).toEqual({ recovered: 0, aborted: 0 });
    expect((await applyFolders(s, { uni: '01_Studies' })).steps.map(x => x.action)).toEqual(['setting']); // the setting was still missing
  }));
test('CLI: list, preview without a terminal changes nothing, --yes does it', () =>
  german(async (sb, load, file) => {
    const cli = (...a: string[]) => runCli(['folders', ...a, '--config', file]);
    const l = await cli();
    expect(l.out).toContain('01_Uni');
    expect(JSON.parse((await cli('--json')).out).map((r: { id: string }) => r.id)).toContain('review');
    const p = await cli('use', 'english');
    expect(p.out).toContain('rename   01_Uni  →  01_Studies');
    expect(p.code).toBe(1);
    expect(await top(sb)).toContain('01_Uni');
    const y = await cli('use', 'english', '--yes');
    expect(y.code, y.err).toBe(0);
    expect(await top(sb)).toEqual(ENGLISH);
    expect((await cli('use', 'english', '--yes')).out).toContain('Nothing to change');
    for (const bad of [['use', 'french'], ['set', 'uni'], ['nix']])
      expect((await cli(...bad)).code, bad.join(' ')).not.toBe(0);
    const t = await runCli(['folders', 'set', 'uni', 'X', '--yes', '--config', file], {
      CLOUDTIDY_FOLDER_UNI: '01_Studies',
    });
    expect(t.err).toContain('Set in this terminal');
    expect(namesOf((await load()).config).uni).toBe('01_Studies');
  }));
test('learning after a rename: nothing is read again, and a file sorted just before still does not teach', () =>
  german(async (sb, load) => {
    await writeFile(
      join(sb.root, '04_Persönlich', 'old.txt'),
      'Chorprobe am Dienstag, Noten bitte mitbringen, Treffpunkt im Pfarrsaal',
    );
    await writeFile(join(sb.inbox, 'cv.txt'), 'Lebenslauf');
    const learn = async () => {
      const { config } = await load(),
        files = stateFiles(config),
        read: string[] = [];
      await ensureStateDir(config);
      const l = (await folderLearner({
        layout: await resolveLayout(config),
        config,
        file: files.examples,
        history: files.history,
        save: true,
        extract: async (f, c) => {
          read.push(f);
          return extract(f, c);
        },
      })())!;
      return {
        read: read.length,
        examples: l.examples.map(e => `${e.route} ${e.name} ${e.silent ?? 'teaches'}`).sort(),
      };
    };
    await runOnce((await load()).config, { apply: true, model: failingModel });
    const before = await learn();
    expect(before.examples).toEqual(['personal cv.txt unconfirmed', 'personal old.txt teaches']);
    const s = await load();
    expect((await applyFolders(s, await language('english', s.config))).failed).toBeUndefined();
    expect(await learn()).toEqual({ read: 0, examples: before.examples });
  }));
test('only variables, and every name is an own one: create the folders, preview, sort, undo', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cloudtidy-names-')),
    root = join(dir, 'Papers'),
    cfg = join(dir, 'config.json');
  try {
    await mkdir(root);
    await writeFile(
      cfg,
      JSON.stringify({ allowNonICloudRoot: true, debounceMs: 0, stabilityRetries: 0, daemon: { notify: false } }),
    );
    const env = {
      CLOUDTIDY_ROOT: root,
      CLOUDTIDY_STATE_DIR: join(dir, 'state'),
      CLOUDTIDY_LOG_DIR: join(dir, 'logs'),
      CLOUDTIDY_INBOX: 'New stuff',
      CLOUDTIDY_REVIEW: 'Look at me',
      ...Object.fromEntries(
        defaults.routes.map((r: { id: string }, i: number) => [
          folderVariable(r.id),
          i % 2 ? `Money/Box ${i}` : `Größe ${i}`,
        ]),
      ),
    };
    const cli = (...a: string[]) => runCli([...a, '--config', cfg], env),
      at = (id: string) => env[folderVariable(id) as keyof typeof env] as string;
    const init = await cli('setup', '--folders', '--yes');
    expect(init.code, init.err).toBe(0);
    expect((await readdir(root)).map(n => n.normalize('NFC'))).toContain('New stuff');
    await writeFile(join(root, 'New stuff', 'letter.txt'), 'Steuerbescheid 2025');
    await writeFile(join(root, 'New stuff', 'broken.pdf'), 'no pdf');
    const scan = JSON.parse((await cli('preview', '--json')).out).items;
    expect(scan.find((p: { file: string }) => p.file === 'letter.txt').destination).toBe(join(at('tax'), 'letter.txt'));
    await cli('sort', '--yes');
    expect(await exists(join(root, at('tax'), 'letter.txt'))).toBe(true);
    const undo = await cli('undo', '--yes');
    expect(undo.code, undo.err).toBe(0);
    expect(await exists(join(root, 'New stuff', 'letter.txt'))).toBe(true);
    expect((await tree(root)).filter(p => /_Inbox|Needs_Review|0\d_/.test(p))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('folders use and set work in a real start, not only in test mode', async () => {
  const sb = await sandbox();
  try {
    // like the config of a user: no "classifier", no "ocr", which only tests may name
    const file = join(sb.dir, 'config.json'),
      now = async () =>
        (await tree(sb.root)).filter(p => !p.includes('_Inbox')).map(p => p.normalize('NFC').replace(/\/$/, ''));
    await writeFile(
      file,
      JSON.stringify({ root: sb.root, stateDir: sb.state, logDir: sb.config.logDir, allowNonICloudRoot: true }),
    );
    const { NODE_ENV: _test, ...env } = process.env,
      go = async (...args: string[]) => {
        const p = Bun.spawn([process.execPath, join(import.meta.dir, '../src/cli.ts'), ...args, '--config', file], {
          env: { ...env, HOME: sb.dir },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const [out, err, code] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
          p.exited,
        ]);
        return { code, said: out + err };
      };
    const before = await now(),
      plan = await go('folders', 'use', 'german');
    expect(plan.said).toContain('rename   01_Studies  →  01_Uni');
    expect(plan.said).toContain('Not done');
    expect(await now()).toEqual(before); // nobody said yes
    expect(await go('folders', 'use', 'german', '--yes')).toMatchObject({ code: 0 });
    expect(await now()).toContain('02_Admin & Finanzen/Rechnungen');
    expect(await go('folders', 'set', 'invoices', 'Geld/Rechnungen', '--yes')).toMatchObject({ code: 0 });
    expect(await now()).toContain('Geld/Rechnungen');
    expect((await go('folders')).said).toContain('Geld/Rechnungen');
  } finally {
    await sb.cleanup();
  }
});
