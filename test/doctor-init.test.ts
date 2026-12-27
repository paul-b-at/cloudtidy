// init as the only creator of folders, doctor and its probe of the exclusive rename.
import { expect, test } from 'bun:test';
import { mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { outdated } from '../src/commands/setup';
import { worstCaseLockSeconds } from '../src/config';
import { doctor, OCR_SMOKE_TEXT, ocrSmoke, probeExclusiveRename, smokePdf } from '../src/doctor';
import { makeJournal } from '../src/history';
import { applyInit, planInit, taxonomy } from '../src/init';
import { resolveLayout } from '../src/paths';
import { runOnce } from '../src/run';
import { stateFiles, writeStatus } from '../src/state';
import {
  ADMIN,
  cfgFor,
  checkLines,
  exists,
  failingModel,
  inboxFiles,
  model,
  put,
  runCli,
  type Sandbox,
  sandbox,
  script,
  tree,
} from './helpers';

const noAgent = async () => ({ code: 1, output: '' });

test('CLI: setup --folders shows what is missing, --yes creates only that, and refuses outside iCloud', async () => {
  const sb = await sandbox();
  try {
    const { rm } = await import('node:fs/promises');
    await rm(join(sb.root, '03_Projects'), { recursive: true });
    const cfg = await cfgFor(sb),
      before = await tree(sb.root);
    const prev = await runCli(['setup', '--folders', '--config', cfg]);
    expect(prev.code).toBe(1); // nobody can answer
    expect(prev.out).toContain('1 folder missing');
    expect(prev.out).toContain('  03_Projects\n');
    expect(await tree(sb.root)).toEqual(before);
    const done = await runCli(['setup', '--folders', '--yes', '--config', cfg]);
    expect(done.code).toBe(0);
    expect(done.out).toContain('1 folder created');
    expect(await readdir(join(sb.root, '03_Projects'))).toEqual([]);
    expect((await runCli(['setup', '--folders', '--config', cfg])).out).toMatch(/All \d+ folders are there/);
    const strict = await cfgFor(sb, { allowNonICloudRoot: false });
    await rm(join(sb.root, '03_Projects'), { recursive: true });
    const refused = await runCli(['setup', '--folders', '--yes', '--config', strict]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('not under');
    expect(await readdir(sb.root)).not.toContain('03_Projects');
  } finally {
    await sb.cleanup();
  }
});
test('setup: a helper that is missing or older than its source is built again', async () => {
  const sb = await sandbox();
  try {
    for (const d of ['bin', 'helpers']) await mkdir(join(sb.dir, d));
    const at = (f: string, minutes: number) =>
      writeFile(join(sb.dir, f), 'x').then(() => utimes(join(sb.dir, f), minutes * 60, minutes * 60));
    await at('helpers/classify.swift', 10);
    await at('helpers/ocr.swift', 10);
    expect(await outdated(sb.dir)).toEqual(['classify', 'ocr']);
    await at('bin/classify', 11);
    await at('bin/ocr', 9);
    expect(await outdated(sb.dir)).toEqual(['ocr']);
  } finally {
    await sb.cleanup();
  }
});
test('N-07 init creates exactly the taxonomy and nothing else; preview creates nothing; existing files untouched', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    await rm(join(sb.root, '02_Admin & Finance'), { recursive: true });
    await writeFile(join(sb.root, 'loose.txt'), 'x');
    await writeFile(join(sb.root, '03_Projects', 'keep.txt'), 'k');
    const before = await tree(sb.root);
    const plan0 = await planInit(layout, sb.config);
    expect(await tree(sb.root)).toEqual(before);
    await applyInit(layout, sb.config);
    const after = await tree(sb.root),
      added = after.filter(x => !before.includes(x));
    const tax = taxonomy(sb.config);
    expect(added.every(a => a.endsWith('/') && tax.some(t => `${t.toLowerCase()}/` === a.toLowerCase()))).toBe(true);
    expect(before.every(b => after.includes(b))).toBe(true);
    expect(plan0.problems).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('N-07b init refuses when a taxonomy folder is a symlink; creates nothing (not even siblings), nothing outside the root', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config),
      outside = join(sb.dir, 'outside');
    await mkdir(outside);
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    await symlink(outside, join(sb.root, '01_Studies'));
    await rm(join(sb.root, '02_Admin & Finance'), { recursive: true });
    await expect(applyInit(layout, sb.config)).rejects.toThrow(/cannot be created/);
    expect(await readdir(outside)).toEqual([]);
    expect(await exists(join(sb.root, '02_Admin & Finance'))).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('N-07c init refuses a non-iCloud root unless allowNonICloudRoot', async () => {
  const sb = await sandbox({ allowNonICloudRoot: false });
  try {
    const layout = await resolveLayout(sb.config);
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    await expect(applyInit(layout, sb.config)).rejects.toThrow(/not under/);
    expect(await exists(join(sb.root, '01_Studies'))).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('N-07d probe never deletes a user dir that already has the probe name, and doctor never writes through a symlinked _Inbox', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config),
      orig = Math.random,
      R = () => 0.123456789;
    const name = `.cloudtidy-probe-${process.pid}-${(0.123456789).toString(36).slice(2, 8)}`;
    const mine = join(sb.inbox, name);
    await mkdir(mine);
    for (const [n, b] of [
      ['a', 'USER'],
      ['b', 'USER-B'],
      ['c', 'USER-C'],
    ])
      await writeFile(join(mine, n!), b!);
    Math.random = R;
    const r = await probeExclusiveRename(layout);
    Math.random = orig;
    expect(r.ok).toBe(false);
    expect([
      await readFile(join(mine, 'a'), 'utf8'),
      await readFile(join(mine, 'b'), 'utf8'),
      await readFile(join(mine, 'c'), 'utf8'),
    ]).toEqual(['USER', 'USER-B', 'USER-C']);
    await rm(sb.inbox, { recursive: true });
    const outside = join(sb.dir, 'outside');
    await mkdir(outside);
    await symlink(outside, sb.inbox);
    await doctor(sb.config).catch(() => {});
    expect(await readdir(outside)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('N-07e probe leaves _Inbox exactly as it found it', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    await put(sb, 'keep.txt', 'k');
    const before = await tree(sb.inbox);
    const r = await probeExclusiveRename(layout);
    expect(r.ok).toBe(true);
    expect(await tree(sb.inbox)).toEqual(before);
  } finally {
    await sb.cleanup();
  }
});
test('init: preview creates nothing; --yes creates only missing taxonomy folders (buckets, sub-folders, _Inbox); problems are refused', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    await rm(join(sb.root, '02_Admin & Finance'), { recursive: true });
    const before = await tree(sb.root),
      plan = await planInit(layout, sb.config);
    expect(plan.steps.filter(s => s.action === 'create').map(s => s.path)).toEqual([
      '01_Studies',
      '02_Admin & Finance',
      '02_Admin & Finance/Invoices',
      '02_Admin & Finance/Contracts',
      '02_Admin & Finance/Bank',
      '02_Admin & Finance/Taxes',
      '02_Admin & Finance/Receipts',
    ]);
    expect(await tree(sb.root)).toEqual(before);
    const done = await applyInit(layout, sb.config);
    expect(done.create).toBe(7);
    expect((await readdir(join(sb.root, '02_Admin & Finance'))).sort()).toEqual([
      'Bank',
      'Contracts',
      'Invoices',
      'Receipts',
      'Taxes',
    ]);
    expect((await planInit(layout, sb.config)).create).toBe(0);
    expect(taxonomy(sb.config)[0]).toBe('_Inbox');
    await rm(join(sb.root, '04_Personal'), { recursive: true });
    await writeFile(join(sb.root, '04_Personal'), 'a file, not a folder');
    await expect(applyInit(layout, sb.config)).rejects.toThrow('cannot be created');
    await rm(join(sb.root, '03_Projects'), { recursive: true });
    await symlink(sb.dir, join(sb.root, '03_Projects'));
    expect((await planInit(layout, sb.config)).steps.find(s => s.path === '03_Projects')).toMatchObject({
      action: 'problem',
    });
  } finally {
    await sb.cleanup();
  }
});
test('doctor: probes RENAME_EXCL inside _Inbox, cleans up after itself, flags missing buckets, non-iCloud roots and a versioned bun path', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config),
      before = await tree(sb.root);
    const probe = await probeExclusiveRename(layout);
    expect(probe.ok).toBe(true);
    expect(await tree(sb.root)).toEqual(before); // dot-prefixed probe folder and its files are gone again
    await put(sb, 'mine.txt', 'x'); // user files in _Inbox are untouched by the probe
    await probeExclusiveRename(layout);
    expect(await inboxFiles(sb)).toEqual(['mine.txt']);
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    const checks = await doctor({ ...sb.config, allowNonICloudRoot: false }, async () => ({ code: 1, output: '' }));
    const by = (n: string) => checks.find(c => c.name.includes(n))!;
    expect(by('taxonomy folders')).toMatchObject({ ok: false, required: true });
    expect(by('taxonomy folders').detail).toContain('01_Studies');
    expect(by('root is iCloud Drive')).toMatchObject({ ok: false });
    expect(by('root is iCloud Drive').detail).toContain('refuse');
    expect(by('exclusive no-clobber')).toMatchObject({ ok: true, required: true });
    expect((await probeExclusiveRename(layout, { disableNative: true })).ok).toBe(false);
    await rm(sb.inbox, { recursive: true });
    expect(
      (await doctor(sb.config, async () => ({ code: 1, output: '' }))).find(c =>
        c.name.includes('exclusive no-clobber'),
      )!.ok,
    ).toBe(false); // cannot write to _Inbox
  } finally {
    await sb.cleanup();
  }
});
test('doctor: the opt-in non-atomic fallback is reported as such, never as OS-level verified; unresolved journal entries and file errors are listed', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    const fb = await probeExclusiveRename(layout, { forceFallback: true });
    expect(fb).toMatchObject({ ok: true, native: false });
    expect(fb.detail).toContain('NON-ATOMIC');
    expect(fb.detail).not.toContain('OS-level (renamex_np / renameat2) verified');
    expect(await probeExclusiveRename(layout)).toMatchObject({ ok: true, native: true });
    const checks = async () => doctor(sb.config, async () => ({ code: 1, output: '' }));
    expect((await checks()).find(c => c.name.startsWith('history journal'))).toMatchObject({ ok: true });
    expect((await checks()).find(c => c.name.startsWith('native Apple silicon'))).toMatchObject({ required: true });
    const src = join(sb.inbox, 'a.txt');
    await writeFile(src, 'x');
    await makeJournal(stateFiles(sb.config).history, {
      runId: 'r',
      mode: 'run',
      source: src,
      sha256: 'ab'.repeat(32),
      size: 1,
      route: 'uni',
      tier: 'rule',
      outcome: 'moved',
      reason: 'rule_match',
      renamed: false,
    }).intent(join(sb.root, '01_Studies', 'a.txt'));
    expect((await checks()).find(c => c.name.startsWith('history journal'))).toMatchObject({
      ok: false,
      required: false,
    });
  } finally {
    await sb.cleanup();
  }
});

// init is the only creator
test('N-08: on a bare iCloud folder nothing is created by a sort; `setup` creates the full taxonomy, then moves work and doctor is happy', async () => {
  const sb = await sandbox({}, { taxonomy: false });
  try {
    await put(sb, 'sheet.txt', 'VO 123.456 exercise sheet');
    await put(sb, 'mystery.txt', 'something unclear');
    const cfg = await cfgFor(sb, { classifier: join(sb.dir, 'none') });
    const r = await runCli(['sort', '--yes', '--config', cfg]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('sheet.txt  the folder _Inbox/Needs_Review does not exist'); // the file stays put
    expect(r.out).toContain('setup --folders');
    expect((await readdir(sb.root)).sort()).toEqual(['_Inbox']);
    expect((await readdir(sb.inbox)).sort()).toEqual(['mystery.txt', 'sheet.txt']);
    const checks = await doctor(sb.config, async () => ({ code: 1, output: '' }));
    expect(checks.find(c => c.name.startsWith('taxonomy'))).toMatchObject({ ok: false, required: true });
    await applyInit(await resolveLayout(sb.config), sb.config);
    expect((await readdir(sb.inbox)).sort()).toEqual(['Needs_Review', 'mystery.txt', 'sheet.txt']);
    const again = await runOnce(sb.config, { apply: true, model: model({ needsReview: true }) });
    expect(again.counts).toMatchObject({ moved: 1, review: 1, errors: 0 });
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual(['sheet.txt']);
    expect(await readdir(sb.review)).toEqual(['mystery.txt']);
    expect(
      (await doctor(sb.config, async () => ({ code: 1, output: '' }))).find(c => c.name.startsWith('taxonomy')),
    ).toMatchObject({ ok: true });
  } finally {
    await sb.cleanup();
  }
});
test('E doctor: a missing root says "root folder not found: <path>"; a last run with file errors is a clear warning, not a neutral dot', async () => {
  const sb = await sandbox();
  try {
    const missing = join(sb.dir, 'nope', 'iCloud');
    const checks = await doctor({ ...sb.config, root: missing });
    const inbox = checks.find(c => c.name === '_Inbox readable')!;
    expect(inbox.ok).toBe(false);
    expect(inbox.detail).toContain(`root folder not found: ${missing}`);
    await writeStatus(sb.config, {
      v: 1,
      time: new Date().toISOString(),
      context: 'interactive',
      mode: 'apply',
      runId: 'r',
      model: { available: true, reason: 'ok' },
      inboxReadable: true,
      counts: { errors: 1 },
    });
    const line = checkLines(await doctor(sb.config)).find(l => l.includes('last run: file errors'))!;
    expect(line.startsWith('! ')).toBe(true);
    expect(line).toContain('1 file(s) ended in an error');
    expect(line).not.toContain('no file errors');
    expect(checkLines(await doctor(sb.config)).join()).toContain('run time budget bounds the lock');
    expect(checkLines(await doctor(sb.config)).join()).toContain(`${worstCaseLockSeconds(sb.config)}s`);
  } finally {
    await sb.cleanup();
  }
});
test('R7 init creates all 13 folders (idempotent); only the three new ones for an existing setup', async () => {
  const sb = await sandbox({}, { taxonomy: false });
  try {
    await rm(sb.inbox, { recursive: true }); // nothing exists yet: a fresh iCloud root
    const layout = await resolveLayout(sb.config);
    expect(taxonomy(sb.config)).toEqual([
      '_Inbox',
      '_Inbox/Needs_Review',
      '01_Studies',
      ADMIN,
      `${ADMIN}/Invoices`,
      `${ADMIN}/Contracts`,
      `${ADMIN}/Bank`,
      `${ADMIN}/Taxes`,
      `${ADMIN}/Receipts`,
      '03_Projects',
      '04_Personal',
      '04_Personal/Tickets',
      '05_Pictures',
    ]);
    expect(taxonomy(sb.config)).toHaveLength(13);
    const done = await applyInit(layout, sb.config);
    expect(done.create).toBe(13);
    for (const rel of taxonomy(sb.config)) expect(await exists(join(sb.root, ...rel.split('/'))), rel).toBe(true);
    const after = await tree(sb.root);
    expect((await applyInit(layout, sb.config)).create).toBe(0);
    expect(await tree(sb.root)).toEqual(after); // idempotent
    for (const f of ['Bank', 'Taxes', 'Receipts']) await rm(join(sb.root, ADMIN, f), { recursive: true }); // an older setup
    const plan = await planInit(layout, sb.config);
    expect(plan.steps.filter(s => s.action === 'create').map(s => s.path)).toEqual([
      `${ADMIN}/Bank`,
      `${ADMIN}/Taxes`,
      `${ADMIN}/Receipts`,
    ]);
    expect((await applyInit(layout, sb.config)).create).toBe(3);
  } finally {
    await sb.cleanup();
  }
});
test('R7 doctor flags a missing sub-folder; the mover sends the file to review with folder_missing and never creates it', async () => {
  const sb = await sandbox();
  try {
    expect(
      (await doctor(sb.config, async () => ({ code: 1, output: '' }))).find(c => c.name.startsWith('taxonomy'))!.ok,
    ).toBe(true);
    await rm(join(sb.root, ADMIN, 'Taxes'), { recursive: true });
    const tx = (await doctor(sb.config, async () => ({ code: 1, output: '' }))).find(c =>
      c.name.startsWith('taxonomy'),
    )!;
    expect(tx.ok).toBe(false);
    expect(tx.detail).toContain(`${ADMIN}/Taxes`);
    expect(tx.detail).not.toContain(`${ADMIN}/Bank`);
    await put(sb, 'bescheid.txt', 'Steuerbescheid 2025');
    await put(sb, 'auszug.txt', 'Kontoauszug 10/2026');
    const r = await runOnce(sb.config, { apply: true, model: failingModel });
    expect(r.items.find(i => i.file === 'bescheid.txt')).toMatchObject({
      outcome: 'review',
      reason: `folder_missing:${ADMIN}/Taxes`,
    });
    expect(r.items.find(i => i.file === 'auszug.txt')).toMatchObject({
      outcome: 'moved',
      destination: `${ADMIN}/Bank/auszug.txt`,
    });
    expect(await exists(join(sb.root, ADMIN, 'Taxes'))).toBe(false);
    expect(await readdir(sb.review)).toEqual(['bescheid.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('R9 doctor runs a real OCR smoke test on a generated PDF: ok / fails with the diagnostic / wrong text; temp files are removed', async () => {
  const pdf = smokePdf().toString('latin1');
  expect(pdf.startsWith('%PDF-1.4')).toBe(true);
  expect(pdf).toContain(`(${OCR_SMOKE_TEXT})`);
  expect(OCR_SMOKE_TEXT.length).toBeGreaterThanOrEqual(30);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
  expect(pdf.slice(xref, xref + 4)).toBe('xref');
  for (const m of pdf.matchAll(/(\d{10}) 00000 n /g))
    expect(pdf.slice(Number(m[1]), Number(m[1]) + 7)).toMatch(/^\d 0 obj/);
  const sb = await sandbox();
  try {
    const seen = join(sb.dir, 'seen.txt'),
      paths = join(sb.dir, 'paths.txt'),
      note = `echo "$1" >> '${paths}'`;
    const good = await script(sb, 'good.sh', `${note}; head -c 8 "$1" >> '${seen}'; echo '${OCR_SMOKE_TEXT}'`);
    expect(await ocrSmoke({ ...sb.config, ocr: good })).toMatchObject({ ok: true });
    expect((await readFile(seen, 'latin1')).slice(0, 8)).toBe('%PDF-1.4');
    if (process.platform === 'darwin') expect((await readFile(seen, 'latin1')).slice(8)).toContain('ftyp'); // then the HEIC photo
    const bad = await ocrSmoke({
      ...sb.config,
      ocr: await script(sb, 'bad.sh', `${note}; echo 'ocr_failed:pdf_open' >&2; exit 1`),
    });
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain('ocr_failed:pdf_open');
    const gone = await ocrSmoke({ ...sb.config, ocr: '/nonexistent/ocr' });
    expect(gone.ok).toBe(false);
    expect(gone.detail).toContain('spawn:ENOENT');
    expect(gone.detail).toContain('cloudtidy setup');
    expect((await ocrSmoke({ ...sb.config, ocr: await script(sb, 'empty.sh', 'true') })).ok).toBe(false);
    // a photo without an error and without text: scans would silently be filed as pictures
    const blind = await script(sb, 'blind.sh', `case "$1" in *.pdf) echo '${OCR_SMOKE_TEXT}' ;; *) echo ;; esac`),
      photo = await ocrSmoke({ ...sb.config, ocr: blind }, async () => ({ code: 0, output: '' }));
    expect(photo.ok).toBe(false);
    expect(photo.detail).toContain('finds no text in a generated photo');
    const used = (await readFile(paths, 'utf8')).trim().split('\n');
    expect(used.length).toBeGreaterThanOrEqual(2);
    for (const p of used) expect(await exists(p)).toBe(false);
    // doctor: the smoke check only exists when the helper is built; a failing helper is a failed REQUIRED line
    const ex = async () => ({ code: 1, output: '' });
    expect(
      (await doctor({ ...sb.config, ocr: '/nonexistent/ocr' }, ex)).some(c => c.name.startsWith('OCR helper works')),
    ).toBe(false);
    const okChecks = await doctor({ ...sb.config, ocr: good }, ex);
    expect(okChecks.find(c => c.name.startsWith('OCR helper works'))).toMatchObject({ ok: true, required: true });
    const badChecks = await doctor({ ...sb.config, ocr: await script(sb, 'bad2.sh', 'exit 4') }, ex);
    expect(badChecks.find(c => c.name.startsWith('OCR helper works'))).toMatchObject({
      ok: false,
      required: true,
      detail: expect.stringContaining('exit:4'),
    });
  } finally {
    await sb.cleanup();
  }
});
test('19 doctor says that the last run was interactive instead of "no launchd run yet"', async () => {
  const sb = await sandbox();
  try {
    await runOnce(sb.config, { apply: false, model: model() });
    const c = (await doctor(sb.config, noAgent, { home: join(sb.dir, 'home') })).find(
      x => x.name === 'LaunchAgent context has reached the model',
    )!;
    expect(c.ok).toBe(false);
    expect(c.detail).toContain('the last run was interactive');
  } finally {
    await sb.cleanup();
  }
});

let sb: Sandbox;
test('R13 setup: a file where a folder should be is named as a problem, not a crash, and nothing is created', async () => {
  sb = await sandbox({}, { taxonomy: false });
  try {
    await writeFile(join(sb.root, '02_Admin & Finance'), 'a file');
    const p = await planInit(await resolveLayout(sb.config), sb.config);
    expect(p.steps.find(s => s.path === '02_Admin & Finance/Bank')).toMatchObject({ action: 'problem' });
    const r = await runCli(['setup', '--folders', '--yes', '--config', await cfgFor(sb)]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('02_Admin & Finance: exists but is not a folder');
    expect(r.err).toContain('nothing was created');
    expect((await readdir(sb.root)).sort()).toEqual(['02_Admin & Finance', '_Inbox']);
  } finally {
    await sb.cleanup();
  }
});
