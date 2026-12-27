// Where a file may be moved, and what happens when the name is taken, the folder is missing or a link is in the way.
import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { doctor } from '../src/doctor';
import { readHistory } from '../src/history';
import { listCandidates } from '../src/ingest';
import { applyInit } from '../src/init';
import { moveNoClobber, withCounter } from '../src/mover';
import {
  assertApplyAllowed,
  assertDestDir,
  assertSource,
  NonICloudRootError,
  resolveLayout,
  UnsafePathError,
} from '../src/paths';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import {
  apply,
  applyHere,
  asRoot,
  exists,
  inboxFiles,
  LECTURE,
  model,
  prepared,
  put,
  req,
  sandbox,
  swapForSymlink,
  tree,
  UNI,
  uniHere,
  withFiles,
} from './helpers';

test('path traversal in destinations is refused', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb);
    for (const dir of [
      join(sb.root, '01_Studies', '..', '..', 'escape'),
      join(sb.root, '..', 'escape'),
      '/tmp',
      join(sb.root, '01_Studies', '..'),
      sb.root,
      sb.inbox,
      join(sb.root, 'Unconfigured'),
    ])
      await expect(assertDestDir(p.layout, sb.config, dir)).rejects.toBeInstanceOf(UnsafePathError);
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies', '..', '..', 'x')))).toEqual({
      kind: 'refused',
      reason: 'destination_unsafe',
    });
    expect(await readFile(p.src, 'utf8')).toBe('hello');
  } finally {
    await sb.cleanup();
  }
});
test('_Archiv, app containers and ~ names are never writable (relative to the iCloud root)', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    expect(layout.root).toContain('~'); // the root itself may contain ~, entries below it may not
    for (const rel of [
      '_Archiv/x',
      '_archiv',
      'Pages/x',
      'Keynote',
      'Numbers/a',
      'Obsidian',
      'Goodnotes',
      'Shortcuts',
      '01_Studies/Obsidian',
      '01_Studies/a~b',
      '01_Studies/_ARCHIV',
      '_Inbox/Pages',
      '01_Studies/com~apple~CloudDocs',
    ])
      await expect(assertDestDir(layout, sb.config, join(layout.root, rel)), rel).rejects.toBeInstanceOf(
        UnsafePathError,
      );
    await expect(
      assertDestDir(layout, sb.config, join(layout.root, '01_Studies', 'Semester 1')),
      'missing sub-folders are never created',
    ).rejects.toMatchObject({ reason: 'folder_missing:01_Studies/Semester 1' });
    await mkdir(join(layout.root, '01_Studies', 'Semester 1'));
    await expect(assertDestDir(layout, sb.config, join(layout.root, '01_Studies', 'Semester 1'))).resolves.toBeString();
    expect(await readdir(join(layout.root, '01_Studies'))).toEqual(['Semester 1']);
    await expect(assertDestDir(layout, sb.config, layout.review)).resolves.toBeString();
    const extra = { ...sb.config, blocklist: ['Secrets'] };
    await expect(assertDestDir(layout, extra, join(layout.root, '01_Studies', 'secrets'))).rejects.toBeInstanceOf(
      UnsafePathError,
    );
  } finally {
    await sb.cleanup();
  }
});
test('symlink source is refused (inbox scan skips it, mover refuses it)', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.dir, 'secret.txt'), 'secret');
    await symlink(join(sb.dir, 'secret.txt'), join(sb.inbox, 'link.txt'));
    const layout = await resolveLayout(sb.config);
    expect((await listCandidates(layout, sb.config, 'inbox')).skipped).toEqual([
      { name: 'Needs_Review', reason: 'directory' },
      { name: 'link.txt', reason: 'symlink' },
    ]);
    await expect(assertSource(layout, sb.config, join(sb.inbox, 'link.txt'), 'inbox')).rejects.toBeInstanceOf(
      UnsafePathError,
    );
    const p = await prepared(sb);
    await Bun.write(p.src, 'hello'); // keep real file
    const fake = { ...p, src: join(sb.inbox, 'link.txt') };
    expect(await moveNoClobber(req(sb, fake, join(sb.root, '01_Studies'), 'link.txt'))).toEqual({
      kind: 'refused',
      reason: 'source_unsafe',
    });
    expect(await readFile(join(sb.dir, 'secret.txt'), 'utf8')).toBe('secret');
  } finally {
    await sb.cleanup();
  }
});
test('symlinked _Inbox is rejected as a source parent', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config);
    await mkdir(join(sb.dir, 'elsewhere'));
    await writeFile(join(sb.dir, 'elsewhere', 'f.txt'), 'x');
    const { rm, rename } = await import('node:fs/promises');
    await rm(sb.inbox, { recursive: true });
    await symlink(join(sb.dir, 'elsewhere'), sb.inbox);
    await expect(assertSource(layout, sb.config, join(sb.inbox, 'f.txt'), 'inbox')).rejects.toBeInstanceOf(
      UnsafePathError,
    );
    void rename;
  } finally {
    await sb.cleanup();
  }
});
test('symlink in a destination component is refused (bucket and sub-folder)', async () => {
  const sb = await sandbox();
  try {
    const outside = join(sb.dir, 'outside');
    await mkdir(outside);
    await swapForSymlink(sb, '01_Studies', outside);
    await rm(join(sb.root, '02_Admin & Finance', 'Invoices'), { recursive: true });
    await symlink(outside, join(sb.root, '02_Admin & Finance', 'Invoices'));
    const p = await prepared(sb);
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'destination_unsafe',
    });
    expect(await moveNoClobber(req(sb, p, join(sb.root, '02_Admin & Finance', 'Invoices')))).toEqual({
      kind: 'refused',
      reason: 'destination_unsafe',
    });
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies', 'sub')))).toEqual({
      kind: 'refused',
      reason: 'destination_unsafe',
    });
    expect(await readdir(outside)).toEqual([]);
    expect(await readFile(p.src, 'utf8')).toBe('hello');
  } finally {
    await sb.cleanup();
  }
});
test('symlink as destination FILE is never followed or replaced', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.dir, 'target.txt'), 'orig');
    await symlink(join(sb.dir, 'target.txt'), join(sb.root, '01_Studies', 'a.txt'));
    const p = await prepared(sb);
    const r = await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')));
    expect(r).toMatchObject({ kind: 'refused', reason: 'destination_unsafe' });
    expect(await readFile(join(sb.dir, 'target.txt'), 'utf8')).toBe('orig');
  } finally {
    await sb.cleanup();
  }
});
for (const forceFallback of [false, true])
  test(`no-clobber collision gets a deterministic suffix (${forceFallback ? 'fallback' : 'exclusive rename'})`, async () => {
    const sb = await sandbox();
    try {
      await mkdir(join(sb.root, '01_Studies'), { recursive: true });
      await writeFile(join(sb.root, '01_Studies', 'a.txt'), 'existing');
      await writeFile(join(sb.root, '01_Studies', 'a (2).txt'), 'existing2');
      const p = await prepared(sb);
      const r = await moveNoClobber(req(sb, p, join(sb.root, '01_Studies'), 'a.txt', { rename: { forceFallback } }));
      expect(r).toEqual({ kind: 'moved', to: join(sb.root, '01_Studies', 'a (3).txt') });
      expect(await readFile(join(sb.root, '01_Studies', 'a.txt'), 'utf8')).toBe('existing');
      expect(await readFile(join(sb.root, '01_Studies', 'a (2).txt'), 'utf8')).toBe('existing2');
      expect(await readFile(join(sb.root, '01_Studies', 'a (3).txt'), 'utf8')).toBe('hello');
      expect(await inboxFiles(sb)).toEqual([]);
    } finally {
      await sb.cleanup();
    }
  });
test('withCounter keeps the extension', () => {
  expect(withCounter('Rechnung.pdf', 1)).toBe('Rechnung.pdf');
  expect(withCounter('Rechnung.pdf', 2)).toBe('Rechnung (2).pdf');
  expect(withCounter('README', 3)).toBe('README (3)');
});
test('identical content at the destination is a duplicate (reported, nothing deleted or moved)', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, '01_Studies', 'a.txt'), 'hello');
    const p = await prepared(sb);
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'duplicate',
      existing: join(sb.root, '01_Studies', 'a.txt'),
    });
    expect(await readFile(p.src, 'utf8')).toBe('hello');
    expect(await readFile(join(sb.root, '01_Studies', 'a.txt'), 'utf8')).toBe('hello');
  } finally {
    await sb.cleanup();
  }
});
test('apply: rule match moves into the bucket and journals it', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet.txt', UNI);
    const r = await apply(sb);
    expect(r.mode).toBe('apply');
    expect(r.counts.moved).toBe(1);
    expect(await readFile(join(sb.root, '01_Studies', 'sheet.txt'), 'utf8')).toBe(UNI);
    expect(await inboxFiles(sb)).toEqual([]);
    const h = await readHistory(stateFiles(sb.config).history);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({
      type: 'move',
      runId: r.runId,
      outcome: 'moved',
      route: 'uni',
      tier: 'rule',
      source: join(sb.inbox, 'sheet.txt'),
      destination: join(sb.root, '01_Studies', 'sheet.txt'),
      size: UNI.length,
      renamed: false,
    });
    expect((h[0] as { sha256: string }).sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(stateFiles(sb.config).status, 'utf8')).toContain('"mode": "apply"');
  } finally {
    await sb.cleanup();
  }
});
test('duplicate of an existing destination file goes to review; nothing is deleted or overwritten', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, '01_Studies', 'sheet.txt'), UNI);
    await put(sb, 'sheet.txt', UNI);
    const r = await apply(sb);
    expect(r.items[0]).toMatchObject({
      outcome: 'duplicate',
      reason: 'duplicate_of_existing:01_Studies/sheet.txt',
      detail: 'same content as 01_Studies/sheet.txt',
    });
    expect(await readFile(join(sb.review, 'sheet.txt'), 'utf8')).toBe(UNI);
    expect(await readFile(join(sb.root, '01_Studies', 'sheet.txt'), 'utf8')).toBe(UNI);
    expect((await readHistory(stateFiles(sb.config).history))[0]).toMatchObject({ outcome: 'duplicate' });
  } finally {
    await sb.cleanup();
  }
});
test('different content with the same name is suffixed, never overwritten', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, '01_Studies', 'sheet.txt'), `${UNI} v1`);
    await put(sb, 'sheet.txt', UNI);
    await apply(sb);
    expect(await readFile(join(sb.root, '01_Studies', 'sheet.txt'), 'utf8')).toBe(`${UNI} v1`);
    expect(await readFile(join(sb.root, '01_Studies', 'sheet (2).txt'), 'utf8')).toBe(UNI);
  } finally {
    await sb.cleanup();
  }
});
test('symlinked destination bucket ends in review inside _Inbox/Needs_Review', async () => {
  const sb = await sandbox();
  try {
    const outside = join(sb.dir, 'outside');
    await mkdir(outside);
    await swapForSymlink(sb, '01_Studies', outside);
    await put(sb, 'sheet.txt', UNI);
    const r = await apply(sb);
    expect(r.items[0]).toMatchObject({ outcome: 'review', reason: 'destination_unsafe' });
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(sb.review)).toEqual(['sheet.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('F-06 cloudtidy never creates a missing top-level bucket in the iCloud root (the file goes to review instead)', async () => {
  const sb = await sandbox();
  try {
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    const p = await prepared(sb);
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'folder_missing',
      detail: 'folder_missing:01_Studies',
    });
    expect(await exists(join(sb.root, '01_Studies'))).toBe(false);
    // end to end: the run reviews the file, and still does not create the bucket
    await writeFile(join(sb.inbox, 'sheet.txt'), 'VO 123.456 exercise sheet');
    const r = await runOnce(sb.config, { apply: true, model: model() });
    expect(r.items.find(i => i.file === 'sheet.txt')).toMatchObject({
      outcome: 'review',
      reason: 'folder_missing:01_Studies',
    });
    expect(await exists(join(sb.root, '01_Studies'))).toBe(false);
    expect(await readdir(sb.review)).toContain('sheet.txt');
  } finally {
    await sb.cleanup();
  }
});
test('F-07 an iCloud placeholder (.name.icloud) at the destination counts as an occupied name', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, '01_Studies', '.a.txt.icloud'), 'placeholder plist');
    const p = await prepared(sb);
    const r = await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')));
    expect(r).toMatchObject({ kind: 'moved', to: join(sb.root, '01_Studies', 'a (2).txt') }); // today: moved to a.txt next to the evicted a.txt -> iCloud name conflict on download
  } finally {
    await sb.cleanup();
  }
});
test('F-15 one file that makes moveNoClobber throw (here ENAMETOOLONG on the " (2)" candidate) must not starve every later file', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    const name = `${'ä'.repeat(124)}.txt`; // 252 bytes: fine as-is, 256 bytes once " (2)" is inserted -> lstat() throws ENAMETOOLONG
    await writeFile(join(sb.root, '01_Studies', name), 'other content');
    await writeFile(join(sb.inbox, name), 'VO 123.456 new content');
    await writeFile(join(sb.inbox, 'zzz.txt'), 'VO 222.222 innocent bystander');
    const r = await runOnce(sb.config, { apply: true, model: model() });
    expect(await exists(join(sb.root, '01_Studies', 'zzz.txt'))).toBe(true); // today: run aborts at the first throw ("history_or_io_error"), zzz.txt is never processed - on every run
    expect(r.items.some(i => i.detail === 'history_or_io_error')).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('gap: same-size but different-content file at the destination is NOT a duplicate; the move is suffixed', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, '01_Studies', 'a.txt'), 'world');
    const p = await prepared(sb, 'a.txt', 'hello');
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toMatchObject({
      kind: 'moved',
      to: join(sb.root, '01_Studies', 'a (2).txt'),
    });
    expect(await readFile(join(sb.root, '01_Studies', 'a.txt'), 'utf8')).toBe('world');
  } finally {
    await sb.cleanup();
  }
});
test('gap: sources below _Inbox (e.g. in Needs_Review) are refused by the mover', async () => {
  const sb = await sandbox();
  try {
    await mkdir(sb.review, { recursive: true });
    const p = await prepared(sb, 'a.txt', 'hello', sb.review);
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'source_unsafe',
    });
    expect(await readFile(p.src, 'utf8')).toBe('hello');
  } finally {
    await sb.cleanup();
  }
});

// F-06 bucket_missing
test('N-08: the mover never creates ANY folder: a missing bucket or sub-folder sends the file to review with folder_missing:<path>', async () => {
  const sb = await sandbox();
  try {
    await rm(join(sb.root, '02_Admin & Finance', 'Invoices'), { recursive: true });
    await rm(join(sb.root, '04_Personal'), { recursive: true });
    await put(sb, 'bill.txt', 'Rechnung\nRechnungsdatum 03.10.2026\nDrei');
    await put(sb, 'sheet.txt', UNI);
    await put(sb, 'trip.txt', 'Urlaub Familie Foto');
    const before = (await tree(sb.root)).filter(l => !l.startsWith('_Inbox/'));
    const r = await runOnce(sb.config, { apply: true, model: model({ route: 'personal' }) });
    expect(r.items.find(i => i.file === 'bill.txt')).toMatchObject({
      outcome: 'review',
      reason: 'folder_missing:02_Admin & Finance/Invoices',
    });
    expect(r.items.find(i => i.file === 'trip.txt')).toMatchObject({
      outcome: 'review',
      reason: 'folder_missing:04_Personal',
    });
    expect(await exists(join(sb.root, '02_Admin & Finance', 'Invoices'))).toBe(false);
    expect(await exists(join(sb.root, '04_Personal'))).toBe(false);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual(['sheet.txt']);
    expect((await readdir(sb.review)).sort()).toEqual(['bill.txt', 'trip.txt']);
    expect((await tree(sb.root)).filter(l => !l.startsWith('_Inbox/') && !l.startsWith('01_Studies/'))).toEqual(
      before.filter(l => !l.startsWith('01_Studies/')),
    );
    await applyInit(await resolveLayout(sb.config), sb.config); // iCloud has synced: init is the only creator
    await rm(join(sb.review, 'bill.txt'));
    await put(sb, 'bill2.txt', 'Rechnung\nRechnungsdatum 03.10.2026\nDrei');
    expect((await runOnce(sb.config, { apply: true, model: model() })).counts.moved).toBe(1);
    expect(await readdir(join(sb.root, '02_Admin & Finance', 'Invoices'))).toHaveLength(1);
  } finally {
    await sb.cleanup();
  }
});
test('N-08b: if Needs_Review itself is missing the file stays in _Inbox and the problem is reported; doctor lists every missing folder', async () => {
  const sb = await sandbox();
  try {
    await rm(sb.review, { recursive: true });
    await rm(join(sb.root, '02_Admin & Finance', 'Contracts'), { recursive: true });
    await put(sb, 'mystery.txt', 'something unclear');
    await put(sb, 'v.txt', 'Mietvertrag Wohnung 5');
    const r = await runOnce(sb.config, { apply: true, model: model({ needsReview: true }) });
    expect(r.items.find(i => i.file === 'mystery.txt')).toMatchObject({
      outcome: 'error',
      detail: 'folder_missing:_Inbox/Needs_Review',
    });
    expect(r.items.find(i => i.file === 'v.txt')).toMatchObject({
      outcome: 'error',
      detail: 'folder_missing:_Inbox/Needs_Review',
    }); // wanted review (Verträge missing), but review is missing too
    expect((await inboxFiles(sb)).sort()).toEqual(['mystery.txt', 'v.txt']);
    expect(await exists(sb.review)).toBe(false);
    const d = await doctor(sb.config, async () => ({ code: 1, output: '' }));
    const tx = d.find(c => c.name.startsWith('taxonomy'))!;
    expect(tx.ok).toBe(false);
    expect(tx.detail).toContain('_Inbox/Needs_Review');
    expect(tx.detail).toContain('02_Admin & Finance/Contracts');
  } finally {
    await sb.cleanup();
  }
});

// F-20 non-iCloud root
test('apply modes refuse a root outside iCloud Drive unless allowNonICloudRoot; previews still work', async () => {
  const sb = await sandbox({ allowNonICloudRoot: false });
  try {
    await put(sb, 'sheet.txt', UNI);
    const layout = await resolveLayout(sb.config);
    await expect(assertApplyAllowed(layout, sb.config)).rejects.toBeInstanceOf(NonICloudRootError);
    await expect(runOnce(sb.config, { apply: true, model: model() })).rejects.toThrow('not under');
    await expect(
      runOnce(
        { ...sb.config, daemon: { ...sb.config.daemon, apply: true } },
        { apply: false, daemon: true, model: model() },
      ),
    ).rejects.toThrow('not under');
    await expect(runOnce(sb.config, { apply: true, kind: 'root', mode: 'sweep', model: model() })).rejects.toThrow(
      'not under',
    );
    await expect(applyInit(layout, sb.config)).rejects.toBeInstanceOf(NonICloudRootError);
    expect((await runOnce(sb.config, { apply: false, model: model() })).items[0]).toMatchObject({ action: 'move' }); // dry-run is fine
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    // a root that really is iCloud Drive passes (HOME-relative)
    const home = join(sb.dir, 'home'),
      icloud = join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    await mkdir(join(icloud, '_Inbox'), { recursive: true });
    const l2 = await resolveLayout({ ...sb.config, root: icloud });
    await expect(assertApplyAllowed(l2, { ...sb.config, root: icloud }, home)).resolves.toBeUndefined();
  } finally {
    await sb.cleanup();
  }
});
test('HIGH-1 one unreadable destination folder (chmod 000) errors only its own file; the unrelated file still moves and previews do not throw', async () => {
  const sb = await sandbox();
  const bucket = join(sb.root, '02_Admin & Finance');
  try {
    await put(sb, 'a.txt', 'Rechnung Nr. 1\nBetrag 10,00 EUR');
    await put(sb, 'unrelated.txt', 'Reisepass Kopie');
    await chmod(bucket, 0o000);
    if (
      await readdir(bucket).then(
        () => true,
        () => false,
      )
    ) {
      console.warn('HIGH-1 test: permissions are not enforced for this user (root); run it as an unprivileged user');
      return;
    }
    const m = model({ route: 'personal' }) as never;
    {
      const r = await runOnce(sb.config, { apply: false, model: m });
      const a = r.items.find(i => i.file === 'a.txt')!; // must not throw
      expect(a.outcome).toBe('error');
      expect(a.reason).toContain('destination_unreadable:EACCES');
      expect(a.renamed).toBe(false);
      expect(r.items.find(i => i.file === 'unrelated.txt')!.outcome).toBe('planned');
    }
    const r = await runOnce(sb.config, { apply: true, model: m });
    const by = Object.fromEntries(r.items.map(i => [i.file, i.outcome]));
    expect(by['unrelated.txt']).toBe('moved');
    expect(by['a.txt']).toBe('error'); // like before round 6: only the affected file errors
    expect(await readdir(join(sb.root, '04_Personal'))).toContain('unrelated.txt');
  } finally {
    await chmod(bucket, 0o755).catch(() => {});
    await sb.cleanup();
  }
});
test.skipIf(asRoot)(
  'R13 mover: an unreadable file of the same name and size in the bucket only means the name is taken',
  withFiles(['a.txt'], async () => {
    await writeFile(uniHere('a.txt'), 'x'.repeat(`${LECTURE}a.txt`.length));
    await chmod(uniHere('a.txt'), 0o000);
    expect((await applyHere()).items.map(i => [i.outcome, i.destination])).toEqual([['moved', '01_Studies/a (2).txt']]);
  }),
);
test('R13 mover: a very long name that collides gets a shortened stem instead of an "unsafe destination"', async () => {
  const name = `${'n'.repeat(156)}.txt`;
  expect(name).toHaveLength(160);
  expect(withCounter(name, 2)).toHaveLength(160);
  expect(withCounter(name, 2)).toEndWith('n (2).txt');
  const emoji = withCounter(`${'😀'.repeat(78)}.txt`, 12);
  expect(emoji.length).toBeLessThanOrEqual(160);
  expect(emoji).not.toMatch(/\p{Cs}/u);
  await withFiles([name], async () => {
    await writeFile(uniHere(name), 'something else');
    const r = await applyHere();
    expect(r.counts.moved).toBe(1);
    expect((await readdir(uniHere())).sort()).toEqual([withCounter(name, 2), name].sort());
  })();
});
test('R19 only the mover renames files into folders, and the preview half of it has no rename', async () => {
  const src = await readFile(new URL('../src/mover.ts', import.meta.url), 'utf8'),
    half = src.slice(src.indexOf('async function findTarget'), src.indexOf('async function sourceProblem'));
  expect(half.length).toBeGreaterThan(500);
  expect(half).not.toMatch(/exclusiveRename|rename\(|journal|writeFile|mkdir|unlink/);
});
