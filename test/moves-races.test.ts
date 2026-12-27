// The exclusive rename, and files that change between the last check and the move.
import { expect, test } from 'bun:test';
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeExclusiveRename } from '../src/doctor';
import { exclusiveRename, exclusiveRenameSupported, fingerprint, sha256File } from '../src/fsx';
import { moveNoClobber } from '../src/mover';
import { resolveLayout } from '../src/paths';
import { runOnce } from '../src/run';
import {
  applyHere,
  exists,
  here,
  inboxFiles,
  inSandbox,
  model,
  prepared,
  put,
  req,
  sandbox,
  undoHere,
  uniHere,
  withFiles,
} from './helpers';

/** Runs `swap` once, right before the real rename: the window between the last check and the move. */
const inWindow = (swap: () => Promise<void> | void) => {
  let done = false;
  return {
    onBackend: () => {
      if (!done) {
        done = true;
        void swap();
      }
    },
  };
};

test('exclusiveRename never replaces an existing file', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.dir, 'a'), '1');
    await writeFile(join(sb.dir, 'b'), '2');
    for (const forceFallback of [false, true]) {
      expect(await exclusiveRename(join(sb.dir, 'a'), join(sb.dir, 'b'), { forceFallback })).toBe('exists');
      expect(await exclusiveRename(join(sb.dir, 'nope'), join(sb.dir, 'c'), { forceFallback })).toBe('missing');
    }
    expect(await readFile(join(sb.dir, 'b'), 'utf8')).toBe('2');
    expect(await exclusiveRename(join(sb.dir, 'a'), join(sb.dir, 'c'))).toBe('ok');
  } finally {
    await sb.cleanup();
  }
});
test('EXDEV is refused, never copy+delete (simulated device mismatch)', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb);
    const r = await moveNoClobber(
      req(sb, p, join(sb.root, '01_Studies'), 'a.txt', { deviceOf: async () => p.snapshot.dev + 1 }),
    );
    expect(r).toEqual({ kind: 'refused', reason: 'exdev' });
    expect(await readFile(p.src, 'utf8')).toBe('hello');
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('exclusiveRename reports a real cross-device rename as exdev (when /dev/shm is a different device)', async () => {
  const shm = '/dev/shm',
    here = tmpdir();
  const ok = await stat(shm).then(
    a => stat(here).then(b => a.dev !== b.dev),
    () => false,
  );
  if (!ok) return;
  const { mkdtemp, rm } = await import('node:fs/promises');
  const d = await mkdtemp(join(here, 'cloudtidy-x-')),
    e = await mkdtemp(join(shm, 'cloudtidy-x-'));
  try {
    await writeFile(join(d, 'a'), '1');
    expect(await exclusiveRename(join(d, 'a'), join(e, 'a'))).toBe('exdev');
    expect(await readFile(join(d, 'a'), 'utf8')).toBe('1');
  } finally {
    await rm(d, { recursive: true, force: true });
    await rm(e, { recursive: true, force: true });
  }
});
test('pre-move revalidation: file changed after classification is not moved', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb);
    await writeFile(p.src, 'hello!!'); // modified between classification and move
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'source_changed',
    });
    await writeFile(p.src, 'hello');
    await utimes(p.src, 1, 1); // same bytes, different mtime
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'source_changed',
    });
    const gone = { ...p, src: join(sb.inbox, 'gone.txt') };
    expect(await moveNoClobber(req(sb, gone, join(sb.root, '01_Studies'), 'gone.txt'))).toMatchObject({
      kind: 'refused',
    });
  } finally {
    await sb.cleanup();
  }
});
test('EXDEV in a run ends in review, never copy+delete', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet3.txt', 'UE 111.222 exercise');
    const ex = await runOnce(sb.config, {
      apply: true,
      model: model(),
      deviceOf: async d => (d.includes('Needs_Review') ? (await stat(d)).dev : -1),
    });
    expect(ex.items[0]).toMatchObject({ outcome: 'review', reason: 'exdev' });
    expect(await readdir(sb.review)).toEqual(['sheet3.txt']);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});

// F-08 (directory-component TOCTOU) is reproduced in dir-toctou.ts: it needs a hook between assertDestFile and rename.
test('F-05 a file swapped in after verification must not be left in the bucket unjournaled', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb);
    // deviceOf runs after hash verification and before the rename: simulate iCloud atomically replacing the file (new inode, new content).
    const deviceOf = async (d: string) => {
      await writeFile(join(sb.dir, 'swap'), 'NEWER CONTENT FROM ANOTHER DEVICE');
      const { rename } = await import('node:fs/promises');
      await rename(join(sb.dir, 'swap'), p.src);
      return (await stat(d)).dev;
    };
    const r = await moveNoClobber(req(sb, p, join(sb.root, '01_Studies'), 'a.txt', { deviceOf }));
    const inBucket = await exists(join(sb.root, '01_Studies', 'a.txt'));
    // today: r = refused/rename_failed AND the unverified file is already in 01_Studies (no history record is written for a refused result)
    expect(r.kind).toBe('refused');
    expect(inBucket).toBe(false); // strengthened: accepting `moved` let a reverted inode check go unnoticed
  } finally {
    await sb.cleanup();
  }
});
test('F-18 the non-atomic lstat+rename fallback is never used implicitly (apply refuses when no exclusive rename exists)', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'sheet.txt'), 'VO 123.456 exercise sheet');
    const backends: string[] = [];
    const r = await runOnce(sb.config, {
      apply: true,
      model: model(),
      rename: { disableNative: true, onBackend: b => backends.push(b) },
    });
    expect(r.counts.moved).toBe(0);
    expect(backends).toEqual([]); // neither backend ran: nothing moved
    expect(await inboxFiles(sb)).toContain('sheet.txt');
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
    // the doctor probe fails instead of reporting a green check
    const probe = await probeExclusiveRename(await resolveLayout(sb.config), { disableNative: true });
    expect(probe.ok).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('F-18b a test can tell the native exclusive rename from the fallback', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.dir, 'a'), '1');
    const seen: string[] = [];
    expect(await exclusiveRename(join(sb.dir, 'a'), join(sb.dir, 'b'), { onBackend: b => seen.push(b) })).toBe('ok');
    expect(
      await exclusiveRename(join(sb.dir, 'b'), join(sb.dir, 'c'), {
        forceFallback: true,
        onBackend: b => seen.push(b),
      }),
    ).toBe('ok');
    expect(seen).toEqual([exclusiveRenameSupported() ? 'native' : 'fallback', 'fallback']);
    if (process.platform === 'linux' || process.platform === 'darwin') expect(seen[0]).toBe('native');
  } finally {
    await sb.cleanup();
  }
});
test('gap: native exclusive rename is actually loaded on linux/darwin (otherwise every "no-clobber" test silently runs the fallback)', () => {
  if (process.platform === 'linux' || process.platform === 'darwin') expect(exclusiveRenameSupported()).toBe(true);
});
test('gap: same-size, same-mtime, same-inode content change after classification is caught by the sha256 re-check', async () => {
  const sb = await sandbox();
  try {
    const p0 = await prepared(sb, 'a.txt', 'hello');
    await utimes(p0.src, 1_700_000_000, 1_700_000_000); // whole-second mtime: restoring it later is exact (no float rounding flakiness)
    const p = { ...p0, snapshot: (await fingerprint(p0.src))! };
    await writeFile(p.src, 'HELLO');
    await utimes(p.src, 1_700_000_000, 1_700_000_000); // in-place edit + mtime restored
    expect(await fingerprint(p.src)).toEqual(p.snapshot); // fingerprint cannot see it
    expect(await moveNoClobber(req(sb, p, join(sb.root, '01_Studies')))).toEqual({
      kind: 'refused',
      reason: 'source_changed',
    });
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('R13 mover: a symlink or folder swapped in just before the rename is put back, not left in the bucket', async () => {
  const { renameSync, symlinkSync, mkdirSync } = await import('node:fs');
  for (const kind of ['symlink', 'folder'])
    await withFiles(['a.txt'], async () => {
      const src = join(here.inbox, 'a.txt');
      const r = await applyHere({
        rename: inWindow(() => {
          renameSync(src, join(here.dir, 'kept'));
          if (kind === 'symlink') symlinkSync('/etc/hosts', src);
          else mkdirSync(src);
        }),
      });
      expect(r.items.map(i => [i.outcome, i.detail])).toEqual([['skipped', 'source_changed']]);
      expect(await readdir(uniHere())).toEqual([]);
      expect(await inboxFiles(here)).toEqual(['a.txt']);
    })();
});
test(
  'R13 mover: a file written to just before the rename is put back (its recorded hash would be wrong) and sorted by the next run',
  withFiles(['a.txt'], async () => {
    const { appendFileSync } = await import('node:fs');
    const r = await applyHere({ rename: inWindow(() => appendFileSync(join(here.inbox, 'a.txt'), ' more')) });
    expect(r.items.map(i => [i.outcome, i.detail])).toEqual([['skipped', 'source_changed']]);
    expect(await readdir(uniHere())).toEqual([]);
    expect((await applyHere()).counts.moved).toBe(1);
    expect((await undoHere()).map(i => i.status)).toEqual(['restored']);
  }),
);
test(
  'R19 a file that appears under the free name at the last moment is looked at again: the same content is a duplicate, other content gets the next name',
  inSandbox(async sb => {
    const destDir = join(sb.root, '01_Studies'),
      layout = await resolveLayout(sb.config);
    for (const [name, rival, want] of [
      ['a.txt', 'mine', { kind: 'duplicate', existing: join(destDir, 'a.txt') }],
      ['b.txt', 'other', { kind: 'moved', to: join(destDir, 'b (2).txt') }],
    ] as const) {
      const src = join(sb.inbox, name),
        calls: string[] = [];
      await writeFile(src, 'mine');
      const r = await moveNoClobber({
        layout,
        config: sb.config,
        kind: 'inbox',
        src,
        snapshot: (await fingerprint(src))!,
        sha256: await sha256File(src),
        destDir,
        name,
        journal: {
          intent: async to => {
            if (!calls.length) await writeFile(to, rival);
            calls.push('intent');
            return 'x';
          },
          commit: async () => {
            calls.push('commit');
          },
          abort: async (_, why) => {
            calls.push(why);
          },
        },
      });
      expect(r).toEqual(want);
      expect(calls).toEqual(
        rival === 'mine' ? ['intent', 'rename:exists'] : ['intent', 'rename:exists', 'intent', 'commit'],
      );
      expect(await readFile(join(destDir, name), 'utf8')).toBe(rival);
    }
  }),
);
