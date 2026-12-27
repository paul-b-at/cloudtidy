// The write-ahead journal, recovery after a crash, and undo with its holds.

import { expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { appendFile, chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exclusiveRename, fingerprint, sha256File } from '../src/fsx';
import {
  appendHistory,
  deriveHistory,
  HistoryWriteError,
  type MoveRecord,
  makeJournal,
  newRunId,
  pendingIntents,
  readHistory,
  readRawHistory,
  reconcileIntents,
  selectForUndo,
  undoMoves,
} from '../src/history';
import { moveNoClobber } from '../src/mover';
import { resolveLayout, segmentsFromRoot, UnsafePathError } from '../src/paths';
import { HelperError } from '../src/process';
import { runOnce } from '../src/run';
import { ensureLogDir, ensureStateDir, HeldStore, stateFiles } from '../src/state';
import {
  apply,
  applyHere,
  asRoot,
  cliIn,
  exists,
  here,
  historyHere,
  inboxFiles,
  model,
  personal,
  prepared,
  put,
  reachable,
  sandbox,
  sandboxCfg,
  T0,
  tree,
  UNI,
  UNI_SHORT,
  undoHere,
  uniHere,
  withFiles,
} from './helpers';

function rec(over: Partial<MoveRecord>): MoveRecord {
  return {
    v: 1,
    type: 'move',
    id: 'x',
    runId: 'run-x',
    time: new Date().toISOString(),
    mode: 'run',
    source: '',
    destination: '',
    sha256: '',
    size: 0,
    route: null,
    tier: 'none',
    outcome: 'moved',
    reason: '',
    renamed: false,
    ...over,
  };
}
const jbase = (p: Awaited<ReturnType<typeof prepared>>, ino?: number) => ({
  runId: 'r1',
  mode: 'run' as const,
  source: p.src,
  sha256: p.sha256,
  size: p.snapshot.size,
  route: 'uni',
  tier: 'rule' as const,
  outcome: 'moved' as const,
  reason: 'rule_match',
  renamed: false,
  ...(ino === undefined ? {} : { ino }),
});
const mode = async (p: string) => (await stat(p)).mode & 0o777;
const jbaseFive = (p: Awaited<ReturnType<typeof prepared>>) => ({
  runId: 'r1',
  mode: 'run' as const,
  source: p.src,
  sha256: p.sha256,
  size: 5,
  route: 'uni',
  tier: 'rule' as const,
  outcome: 'moved' as const,
  reason: 'rule_match',
  renamed: false,
});
const byName = (items: { to: string; status: string }[]) =>
  Object.fromEntries(items.map(i => [i.to.split('/').pop(), i.status]));

test('undo: restores to the original path; refuses on hash mismatch, occupied original, missing file, tampered history', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', 'VO 111.111 a');
    await put(sb, 'b.txt', 'VO 222.222 b');
    await put(sb, 'c.txt', 'VO 333.333 c');
    await put(sb, 'd.txt', 'VO 444.444 d');
    const r = await apply(sb);
    const files = stateFiles(sb.config),
      layout = await resolveLayout(sb.config),
      uni = (n: string) => join(sb.root, '01_Studies', n);
    await writeFile(uni('a.txt'), 'edited after the move'); // hash mismatch
    await writeFile(join(sb.inbox, 'b.txt'), 'new file at the original path'); // occupied
    const { rm } = await import('node:fs/promises');
    await rm(uni('c.txt')); // missing
    const preview = await undoMoves(
      sb.config,
      layout,
      files.history,
      { runId: r.runId },
      { apply: false, undoRunId: newRunId() },
    );
    expect(Object.fromEntries(preview.map(i => [i.to.split('/').pop(), i.status]))).toEqual({
      'a.txt': 'skipped_changed',
      'b.txt': 'skipped_original_occupied',
      'c.txt': 'skipped_missing',
      'd.txt': 'would_restore',
    });
    expect(await reachable(uni('d.txt'))).toBe(true); // preview moved nothing
    const done = await undoMoves(
      sb.config,
      layout,
      files.history,
      { runId: r.runId },
      { apply: true, undoRunId: newRunId() },
    );
    expect(done.filter(i => i.status === 'restored').map(i => i.to.split('/').pop())).toEqual(['d.txt']);
    expect(await readFile(join(sb.inbox, 'd.txt'), 'utf8')).toBe('VO 444.444 d');
    expect(await readFile(uni('a.txt'), 'utf8')).toBe('edited after the move');
    expect(await readFile(join(sb.inbox, 'b.txt'), 'utf8')).toBe('new file at the original path');
    expect(await readFile(uni('b.txt'), 'utf8')).toBe('VO 222.222 b');
    // already-undone moves are not offered again
    expect(
      selectForUndo(await readHistory(files.history), { runId: r.runId })
        .map(m => m.source.split('/').pop())
        .sort(),
    ).toEqual(['a.txt', 'b.txt', 'c.txt']);
    // restored content is held, so the daemon does not immediately re-sort it
    const again = await apply(sb);
    expect(again.items.find(i => i.file === 'd.txt')).toMatchObject({ outcome: 'skipped', detail: 'held_after_undo' });
    expect(await reachable(join(sb.inbox, 'd.txt'))).toBe(true);
    const forced = await apply(sb, { useCache: false });
    expect(forced.items.find(i => i.file === 'd.txt')?.outcome).toBe('moved');
  } finally {
    await sb.cleanup();
  }
});
test('undo --last picks the most recent run; tampered history paths are refused', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', 'VO 111.111 a');
    await apply(sb);
    await put(sb, 'b.txt', 'VO 222.222 b');
    const second = await apply(sb);
    const files = stateFiles(sb.config),
      layout = await resolveLayout(sb.config);
    expect(selectForUndo(await readHistory(files.history), { last: true }).map(m => m.runId)).toEqual([second.runId]);
    await writeFile(join(sb.dir, 'victim.txt'), 'victim');
    const bad = {
      v: 1 as const,
      type: 'move' as const,
      id: 'evil',
      runId: 'evil-run',
      time: new Date().toISOString(),
      mode: 'run' as const,
      source: join(sb.dir, 'victim2.txt'),
      destination: join(sb.dir, 'victim.txt'),
      sha256: await (await import('../src/fsx')).sha256File(join(sb.dir, 'victim.txt')),
      size: 6,
      route: null,
      tier: 'none' as const,
      outcome: 'moved' as const,
      reason: 'x',
      renamed: false,
    };
    await appendHistory(files.history, bad);
    expect(
      (await undoMoves(sb.config, layout, files.history, { runId: 'evil-run' }, { apply: true, undoRunId: 'u' }))[0]!
        .status,
    ).toBe('skipped_unsafe');
    expect(await readFile(join(sb.dir, 'victim.txt'), 'utf8')).toBe('victim');
    expect(await reachable(join(sb.dir, 'victim2.txt'))).toBe(false);
    await appendFile(files.history, '{"torn":'); // a torn last line must not hide earlier records
    expect((await readHistory(files.history)).length).toBe(3);
  } finally {
    await sb.cleanup();
  }
});
test('F-03 a torn last history line must not swallow the next (real) move record', async () => {
  const sb = await sandbox();
  try {
    const f = stateFiles(sb.config).history;
    const rec = (id: string) => ({
      v: 1 as const,
      type: 'move' as const,
      id,
      runId: 'r',
      time: 't',
      mode: 'run' as const,
      source: '/x/a',
      destination: '/x/b',
      sha256: 'h',
      size: 1,
      route: null,
      tier: 'rule' as const,
      outcome: 'moved' as const,
      reason: '',
      renamed: false,
    });
    await appendHistory(f, rec('one'));
    await appendFile(f, '{"v":1,"type":"move","id":"torn'); // crash / ENOSPC mid-write: no trailing newline
    await appendHistory(f, rec('two'));
    expect((await readHistory(f)).map(r => r.id)).toEqual(['one', 'two']); // today: ['one'] -> move "two" is unjournaled and cannot be undone
  } finally {
    await sb.cleanup();
  }
});
test('F-04 a move whose history write fails must be rolled back (or never happen): no unjournaled moves', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'sheet.txt'), 'VO 123.456 exercise sheet');
    await mkdir(stateFiles(sb.config).history, { recursive: true }); // history.jsonl is a directory -> appendFile fails with EISDIR
    const r = await runOnce(sb.config, { apply: true, model: model() });
    expect(r.counts.errors).toBe(1);
    // safe outcomes: file still in _Inbox (rolled back / never moved). Today it sits in 01_Studies with no audit record.
    expect(await exists(join(sb.inbox, 'sheet.txt'))).toBe(true);
  } finally {
    await sb.cleanup();
  }
});
test('gap: tampered history - valid original path but destination OUTSIDE the root is refused (cannot pull arbitrary files into iCloud)', async () => {
  const sb = await sandbox();
  try {
    const victim = join(sb.dir, 'victim.txt');
    await writeFile(victim, 'victim');
    const layout = await resolveLayout(sb.config),
      f = stateFiles(sb.config).history;
    await appendHistory(
      f,
      rec({
        id: 'evil1',
        runId: 'evil1',
        source: join(sb.inbox, 'pulled.txt'),
        destination: victim,
        sha256: await sha256File(victim),
      }),
    );
    const r = await undoMoves(sb.config, layout, f, { runId: 'evil1' }, { apply: true, undoRunId: newRunId() });
    expect(r.map(i => i.status)).toEqual(['skipped_unsafe']);
    expect(await readFile(victim, 'utf8')).toBe('victim');
    expect(await inboxFiles(sb)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('gap: tampered history - valid destination but original path in an unexpected place (Needs_Review / nested bucket) is refused', async () => {
  const sb = await sandbox();
  try {
    await mkdir(join(sb.root, '01_Studies'), { recursive: true });
    const d = join(sb.root, '01_Studies', 'a.txt');
    await writeFile(d, 'hello');
    const layout = await resolveLayout(sb.config),
      f = stateFiles(sb.config).history,
      sha = await sha256File(d);
    for (const [i, source] of [
      join(sb.root, '_Inbox', 'Needs_Review', 'a.txt'),
      join(sb.root, '02_Admin & Finance', 'a.txt'),
      join(sb.root, '01_Studies', 'sub', 'a.txt'),
    ].entries())
      await appendHistory(f, rec({ id: `e${i}`, runId: `e${i}`, source, destination: d, sha256: sha }));
    for (const i of [0, 1, 2])
      expect(
        (await undoMoves(sb.config, layout, f, { runId: `e${i}` }, { apply: true, undoRunId: newRunId() })).map(
          x => x.status,
        ),
      ).toEqual(['skipped_unsafe']);
    expect(await readFile(d, 'utf8')).toBe('hello');
  } finally {
    await sb.cleanup();
  }
});

// N-02: journal recovery
test('N-02 recovery must not "recover" a user file that merely has the same bytes/size at the planned destination (inode differs)', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history,
      dest = join(sb.root, '01_Studies', 'a.txt');
    const j = makeJournal(f, jbase(p, p.snapshot.ino));
    await j.intent(dest);
    await writeFile(dest, 'hello'); // before the rm: ext4 gives a new file the inode of one that was just deleted
    await rm(p.src);
    const rec = await reconcileIntents(f);
    expect(rec.recovered).toBe(0);
    expect((await readHistory(f)).length).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('N-02b guard: genuinely landed move is recovered; dest replaced / missing / both present => abort; no user file is touched', async () => {
  const sb = await sandbox();
  try {
    const f = stateFiles(sb.config).history,
      uni = join(sb.root, '01_Studies');
    const mk = async (n: string, body: string) => {
      const p = await prepared(sb, n, body);
      const j = makeJournal(f, jbase(p, p.snapshot.ino));
      const dest = join(uni, n);
      await j.intent(dest);
      return { p, dest };
    };
    const a = await mk('landed.txt', 'one');
    await rename(a.p.src, a.dest);
    const b = await mk('replaced.txt', 'two');
    await rm(b.p.src);
    await writeFile(b.dest, 'TWO'); // same size, other bytes: only the sha check can tell
    const c = await mk('gone.txt', 'three');
    await rm(c.p.src);
    const d = await mk('both.txt', 'four');
    await writeFile(d.dest, 'four');
    const before = await tree(sb.root);
    const rec = await reconcileIntents(f);
    expect(rec).toEqual({ recovered: 1, aborted: 3 });
    expect(await tree(sb.root)).toEqual(before);
    expect((await readHistory(f)).map(m => (m as { destination?: string }).destination)).toEqual([a.dest]);
  } finally {
    await sb.cleanup();
  }
});
test('N-02c guard: tampered intent pointing outside the iCloud root can be committed in the journal but undo refuses it', async () => {
  const sb = await sandbox();
  try {
    const secret = join(sb.dir, 'outside.pdf');
    await writeFile(secret, 'secret');
    const sha = await sha256File(secret),
      f = stateFiles(sb.config).history;
    await mkdir(sb.state, { recursive: true });
    await appendHistory(f, {
      v: 1,
      type: 'intent',
      id: 'evil',
      runId: 'r',
      time: new Date().toISOString(),
      mode: 'run',
      source: join(sb.inbox, 'x.pdf'),
      destination: secret,
      sha256: sha,
      size: 6,
      route: null,
      tier: 'rule',
      outcome: 'moved',
      reason: 'x',
      renamed: false,
    });
    await reconcileIntents(f);
    const layout = await resolveLayout(sb.config);
    const items = await undoMoves(sb.config, layout, f, { last: true }, { apply: true, undoRunId: 'u' });
    expect(items.every(i => i.status.startsWith('skipped'))).toBe(true);
    expect(await readFile(secret, 'utf8')).toBe('secret');
    expect(await exists(join(sb.inbox, 'x.pdf'))).toBe(false);
  } finally {
    await sb.cleanup();
  }
});

// N-03: rollback that cannot roll back
test('N-03 if the post-rename rollback itself fails, the file that sits in the bucket must still be visible in history', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history;
    let calls = 0;
    const rn = {
      onBackend: () => {
        calls++;
        if (calls === 1) {
          rmSync(p.src);
          writeFileSync(p.src, 'hello');
        }
        if (calls === 2) writeFileSync(p.src, 'someone else');
      },
    };
    const r = await moveNoClobber({
      layout: p.layout,
      config: sb.config,
      kind: 'inbox',
      src: p.src,
      snapshot: p.snapshot,
      sha256: p.sha256,
      destDir: join(sb.root, '01_Studies'),
      name: 'a.txt',
      rename: rn,
      journal: makeJournal(f, jbase(p, p.snapshot.ino)),
    });
    const inBucket = await exists(join(sb.root, '01_Studies', 'a.txt'));
    const visible = (await readHistory(f)).length > 0;
    expect(r).toMatchObject({ kind: 'refused', reason: 'rollback_failed' });
    expect(inBucket && visible).toBe(true); // the file in the bucket is journaled (visible to history/undo), never silently left there
  } finally {
    await sb.cleanup();
  }
});
test('N-10 a PREVIEW (`run --no-cache` without --apply) must not release undo holds', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'back.txt', 'a short unclear note');
    const sha = await sha256File(join(sb.inbox, 'back.txt'));
    const h = await HeldStore.load(stateFiles(sb.config).held);
    await mkdir(sb.state, { recursive: true });
    h.add(sha, 'back.txt');
    await h.save();
    await runOnce(sb.config, {
      apply: false,
      useCache: false,
      now: () => 1_000_000_000_000,
      sleep: async () => {},
      model: personal,
    });
    const after = await HeldStore.load(stateFiles(sb.config).held);
    expect(after.has(sha, 'back.txt')).toBe(true); // today: released by a dry run; the daemon then re-sorts the file the user just undid
  } finally {
    await sb.cleanup();
  }
});

// Write-ahead journal (F-04 / F-25)
test('journal: a move writes intent before the rename and commit after; history shows it as a move', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history,
      seen: string[] = [];
    const j = makeJournal(f, jbaseFive(p)),
      wrapped = {
        intent: async (d: string) => {
          seen.push(`intent(src exists: ${await exists(p.src)})`);
          return j.intent(d);
        },
        commit: j.commit,
        abort: j.abort,
      };
    const r = await moveNoClobber({
      layout: p.layout,
      config: sb.config,
      kind: 'inbox',
      src: p.src,
      snapshot: p.snapshot,
      sha256: p.sha256,
      destDir: join(sb.root, '01_Studies'),
      name: 'a.txt',
      journal: wrapped,
    });
    expect(r.kind).toBe('moved');
    expect(seen).toEqual(['intent(src exists: true)']);
    expect((await readRawHistory(f)).map(x => x.type)).toEqual(['intent', 'commit']);
    expect((await readHistory(f)).map(x => x.type)).toEqual(['move']);
    expect(await mode(f)).toBe(0o600);
  } finally {
    await sb.cleanup();
  }
});
test('journal: no intent record, no move (history unwritable); non-ok rename leaves an abort', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history;
    await mkdir(f, { recursive: true });
    await expect(
      moveNoClobber({
        layout: p.layout,
        config: sb.config,
        kind: 'inbox',
        src: p.src,
        snapshot: p.snapshot,
        sha256: p.sha256,
        destDir: join(sb.root, '01_Studies'),
        name: 'a.txt',
        journal: makeJournal(f, jbaseFive(p)),
      }),
    ).rejects.toBeInstanceOf(HistoryWriteError);
    expect(await exists(p.src)).toBe(true);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
    await rm(f, { recursive: true });
    const r = await moveNoClobber({
      layout: p.layout,
      config: sb.config,
      kind: 'inbox',
      src: p.src,
      snapshot: p.snapshot,
      sha256: p.sha256,
      destDir: join(sb.root, '01_Studies'),
      name: 'a.txt',
      journal: makeJournal(f, jbaseFive(p)),
      rename: { disableNative: true },
    });
    expect(r.kind).toBe('refused');
    expect((await readRawHistory(f)).map(x => x.type)).toEqual(['intent', 'abort']);
    expect(await readHistory(f)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('journal: commit failure after the rename rolls the file back and reports a history error', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history,
      real = makeJournal(f, jbaseFive(p));
    const journal = {
      intent: real.intent,
      abort: real.abort,
      commit: async () => {
        throw new HistoryWriteError('disk full');
      },
    };
    await expect(
      moveNoClobber({
        layout: p.layout,
        config: sb.config,
        kind: 'inbox',
        src: p.src,
        snapshot: p.snapshot,
        sha256: p.sha256,
        destDir: join(sb.root, '01_Studies'),
        name: 'a.txt',
        journal,
      }),
    ).rejects.toBeInstanceOf(HistoryWriteError);
    expect(await readFile(p.src, 'utf8')).toBe('hello');
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('crash between rename and commit: the next apply run recovers the move (undo works); a crash before the rename is aborted', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb, 'a.txt', 'hello'),
      q = await prepared(sb, 'b.txt', 'second'),
      f = stateFiles(sb.config).history;
    const dest = join(sb.root, '01_Studies', 'a.txt');
    const ja = makeJournal(f, jbaseFive(p));
    await ja.intent(dest);
    expect(await exclusiveRename(p.src, dest)).toBe('ok'); // process "dies" here: no commit
    const jb = makeJournal(f, { ...jbaseFive(q), source: q.src, sha256: q.sha256 });
    await jb.intent(join(sb.root, '01_Studies', 'b.txt')); // dies before the rename
    expect(pendingIntents(await readRawHistory(f))).toHaveLength(2);
    expect(await readHistory(f)).toEqual([]);
    await put(sb, 'other.txt', 'VO 222.222 exercise');
    const r = await runOnce(sb.config, { apply: true, model: model() });
    expect(r.recovered).toEqual({ recovered: 1, aborted: 1 });
    const hist = await readHistory(f);
    expect(
      hist
        .filter(h => h.type === 'move')
        .map(h => (h as { destination: string }).destination)
        .sort(),
    ).toContain(dest);
    expect(pendingIntents(await readRawHistory(f))).toEqual([]);
    const undone = await undoMoves(
      sb.config,
      await resolveLayout(sb.config),
      f,
      { runId: 'r1' },
      { apply: true, undoRunId: newRunId() },
    );
    expect(undone.map(u => u.status)).toContain('restored');
    expect(await readFile(p.src, 'utf8')).toBe('hello');
    expect(await reconcileIntents(f)).toEqual({ recovered: 0, aborted: 0 }); // idempotent
  } finally {
    await sb.cleanup();
  }
});
test('reconcile: a destination with different content is never adopted as the recorded move', async () => {
  const sb = await sandbox();
  try {
    const p = await prepared(sb),
      f = stateFiles(sb.config).history,
      dest = join(sb.root, '01_Studies', 'a.txt');
    await makeJournal(f, jbaseFive(p)).intent(dest);
    await writeFile(dest, 'someone else wrote this');
    expect(await reconcileIntents(f)).toEqual({ recovered: 0, aborted: 1 });
    expect(await readHistory(f)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('history: torn lines are tolerated, only valid records count; files are 0600, log dir 0700', async () => {
  const sb = await sandbox();
  try {
    const f = stateFiles(sb.config).history;
    await appendHistory(f, { v: 1, type: 'abort', id: 'x', runId: 'r', time: 't', of: 'y', why: 'z' });
    await appendFile(f, '{"v":1,"type":"inte');
    await appendHistory(f, { v: 1, type: 'abort', id: 'x2', runId: 'r', time: 't', of: 'y2', why: 'z' });
    expect((await readRawHistory(f)).map(x => x.id)).toEqual(['x', 'x2']);
    expect(await mode(f)).toBe(0o600);
    await ensureLogDir(sb.config);
    expect(await mode(sb.config.logDir)).toBe(0o700);
    expect(deriveHistory([{ v: 1, type: 'commit', id: 'c', runId: 'r', time: 't', of: 'missing' }])).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('a restored (undone) file is not re-sorted by the next run, even after the cache is rebuilt', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet.txt', UNI);
    const r = await runOnce(sb.config, { apply: true, model: model() });
    await undoMoves(
      sb.config,
      await resolveLayout(sb.config),
      stateFiles(sb.config).history,
      { runId: r.runId },
      { apply: true, undoRunId: newRunId() },
    );
    await rm(stateFiles(sb.config).cache, { force: true });
    const again = await runOnce(sb.config, { apply: true, model: model() });
    expect(again.items[0]).toMatchObject({ outcome: 'skipped', detail: 'held_after_undo' });
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    const forced = await runOnce(sb.config, { apply: true, model: model(), useCache: false });
    expect(forced.counts.moved).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test('recovery: a different file re-created at the source name after a failed rollback does not hide that the destination is ours (inode match); a mismatching inode still aborts', async () => {
  for (const sameIno of [true, false]) {
    const sb = await sandbox();
    try {
      const f = stateFiles(sb.config).history,
        dst = join(sb.root, '01_Studies', 'a.txt'),
        src = join(sb.inbox, 'a.txt');
      await writeFile(dst, 'hello');
      const d = (await fingerprint(dst))!;
      await writeFile(src, 'someone else wrote this');
      const sha = new Bun.CryptoHasher('sha256').update('hello').digest('hex');
      await appendHistory(f, {
        v: 1,
        type: 'intent',
        id: 'i1',
        runId: 'r1',
        mode: 'run',
        time: new Date().toISOString(),
        source: src,
        destination: dst,
        sha256: sha,
        size: 5,
        ino: sameIno ? d.ino : d.ino + 12345,
        route: 'uni',
        tier: 'rule',
        outcome: 'moved',
        reason: 'rule_match',
        renamed: false,
      });
      expect(await reconcileIntents(f)).toEqual(sameIno ? { recovered: 1, aborted: 0 } : { recovered: 0, aborted: 1 });
      expect((await readRawHistory(f)).map(r => r.type)).toEqual(['intent', sameIno ? 'commit' : 'abort']);
      expect(await readFile(src, 'utf8')).toBe('someone else wrote this');
      expect(await readFile(dst, 'utf8')).toBe('hello'); // recovery only writes journal records
    } finally {
      await sb.cleanup();
    }
  }
});
test('17 after a history write error the files behind it are reported as skipped (run_aborted), pending ones stay pending', async () => {
  const sb = await sandbox();
  try {
    for (const n of ['a.txt', 'b.txt', 'c.txt']) await put(sb, n, `${UNI_SHORT} ${n}`);
    await put(sb, 'd.txt', 'an unclear note');
    await mkdir(stateFiles(sb.config).history, { recursive: true }); // a folder in its place: the history cannot be written
    const r = await runOnce(sb.config, {
      apply: true,
      model: async () => {
        throw new HelperError('helper_unavailable');
      },
    });
    expect(r.items.map(i => `${i.file}:${i.outcome}:${i.detail === 'run_aborted'}`)).toEqual([
      'a.txt:error:false',
      'b.txt:skipped:true',
      'c.txt:skipped:true',
      'd.txt:pending:false',
    ]);
    expect(r.items[1]).toMatchObject({ destination: '_Inbox/b.txt', renamed: false });
    expect(await inboxFiles(sb)).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
  } finally {
    await sb.cleanup();
  }
});

// Mover review 7
test('undo settles an interrupted move first, so that the preview shows it and --yes restores the file', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      src = join(sb.inbox, 'a.txt'),
      dst = join(sb.root, '01_Studies', 'a.txt');
    await put(sb, 'a.txt', UNI_SHORT);
    await ensureStateDir(sb.config);
    const s = await stat(src);
    await makeJournal(stateFiles(sb.config).history, {
      runId: 'r1',
      mode: 'run',
      source: src,
      sha256: await sha256File(src),
      size: s.size,
      ino: s.ino,
      route: 'uni',
      tier: 'rule',
      outcome: 'moved',
      reason: 'rule_match',
      renamed: false,
    }).intent(dst);
    await rename(src, dst); // the crash: moved, but never committed
    const p = await cliIn(sb, ['undo', '--config', cfg]);
    expect(p.out).toContain('a.txt  →  _Inbox');
    expect(await inboxFiles(sb)).toEqual([]);
    const a = await cliIn(sb, ['undo', '--yes', '--config', cfg]);
    expect(a.out).toContain('1 file put back');
    expect(a.code).toBe(0);
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
    expect(await readFile(src, 'utf8')).toBe(UNI_SHORT);
  } finally {
    await sb.cleanup();
  }
});
test('undo prints why a file was skipped', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      out = join(sb.dir, 'outside.txt');
    await writeFile(out, 'x');
    await ensureStateDir(sb.config);
    await appendHistory(stateFiles(sb.config).history, {
      v: 1,
      type: 'move',
      id: 'm1',
      runId: 'r1',
      mode: 'run',
      time: new Date(T0).toISOString(),
      source: join(sb.inbox, 'a.txt'),
      destination: out,
      sha256: await sha256File(out),
      size: 1,
      route: 'uni',
      tier: 'rule',
      outcome: 'moved',
      reason: 'rule_match',
      renamed: false,
    });
    const r = await cliIn(sb, ['undo', 'r1', '--config', cfg]);
    expect(r.out).toMatch(/Cannot go back\n .*outside\.txt: the journal entry is not safe to follow \(\w+\)/);
    expect(r.code).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test.skipIf(asRoot)(
  'R13 undo: one unreadable file is skipped with its error code, the others are restored (preview too)',
  withFiles(['a.txt', 'b.txt', 'c.txt'], async () => {
    await applyHere();
    await chmod(uniHere('b.txt'), 0o000);
    expect(byName(await undoHere(false))).toEqual({
      'a.txt': 'would_restore',
      'b.txt': 'skipped_error',
      'c.txt': 'would_restore',
    });
    const items = await undoHere();
    expect(byName(items)).toEqual({ 'a.txt': 'restored', 'b.txt': 'skipped_error', 'c.txt': 'restored' });
    expect(items.find(i => i.to.endsWith('b.txt'))!.detail).toBe('EACCES');
    expect(await inboxFiles(here)).toEqual(['a.txt', 'c.txt']);
  }),
);
test.skipIf(asRoot)(
  'R13 undo: when the history cannot be written the file is put back, nothing else is tried, and no hold is left behind',
  withFiles(['a.txt', 'b.txt'], async () => {
    await applyHere();
    await chmod(historyHere(), 0o400);
    const items = await undoHere();
    await chmod(historyHere(), 0o600);
    expect(items.map(i => i.status)).toEqual(['skipped_error', 'skipped_error']);
    expect(items[0]!.detail).toContain('put back');
    expect(items[1]!.detail).toContain('not tried');
    expect(await inboxFiles(here)).toEqual([]);
    expect((await readdir(uniHere())).sort()).toEqual(['a.txt', 'b.txt']);
    expect((await HeldStore.load(stateFiles(here.config).held)).size).toBe(0);
    expect(byName(await undoHere())).toEqual({ 'a.txt': 'restored', 'b.txt': 'restored' });
  }),
);
test.skipIf(asRoot)(
  'R13 undo: when the history cannot be written and the file cannot be put back either, it is reported as restored but not recorded, and stays held',
  withFiles(['a.txt'], async () => {
    await applyHere();
    await chmod(historyHere(), 0o400);
    const { writeFileSync } = await import('node:fs');
    let n = 0;
    const items = await undoMoves(
      here.config,
      await resolveLayout(here.config),
      historyHere(),
      { last: true },
      {
        apply: true,
        undoRunId: newRunId(),
        rename: {
          onBackend: () => {
            if (++n === 2) writeFileSync(uniHere('a.txt'), 'someone else took the name');
          },
        },
      },
    );
    await chmod(historyHere(), 0o600);
    expect(items.map(i => i.status)).toEqual(['restored']);
    expect(items[0]!.detail).toContain('not recorded');
    expect(await inboxFiles(here)).toEqual(['a.txt']);
    expect((await HeldStore.load(stateFiles(here.config).held)).size).toBe(1);
    expect(await readFile(uniHere('a.txt'), 'utf8')).toBe('someone else took the name');
  }),
);
test(
  'R13 undo: a file is held before it is restored; if the hold cannot be saved the file stays where it is',
  withFiles(['a.txt'], async () => {
    await applyHere();
    const held = stateFiles(here.config).held;
    await mkdir(join(held, 'x'), { recursive: true });
    await mkdir(join(`${held}.damaged`, 'x'), { recursive: true }); // neither writable nor movable aside
    expect((await undoHere()).map(i => i.status)).toEqual(['skipped_error']);
    expect(await inboxFiles(here)).toEqual([]);
    await rm(held, { recursive: true });
    expect((await undoHere()).map(i => i.status)).toEqual(['restored']);
    await applyHere();
    expect(await inboxFiles(here)).toEqual(['a.txt']);
  }),
);
test(
  'R13 undo: an evicted iCloud file (.name.icloud) occupies the original name',
  withFiles(['a.txt'], async () => {
    await applyHere();
    await writeFile(join(here.inbox, '.a.txt.icloud'), 'x');
    expect((await undoHere()).map(i => i.status)).toEqual(['skipped_original_occupied']);
    expect(await readdir(uniHere())).toEqual(['a.txt']);
  }),
);
test(
  'R13 undo: a tampered history path with `..` through a symlink is refused, nothing leaves the root',
  withFiles(['a.txt'], async () => {
    await applyHere();
    const m = (await readHistory(historyHere())).find(r => r.type === 'move')!;
    const outside = join(here.dir, 'outside', 'deep');
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(here.root, 'rootlink'));
    await writeFile(historyHere(), '');
    await appendHistory(historyHere(), { ...m, type: 'move', source: `${here.root}/rootlink/../a.txt` } as never);
    const items = await undoHere();
    expect(items.map(i => [i.status, i.detail])).toEqual([['skipped_unsafe', 'not_normalized']]);
    expect(await readdir(join(here.dir, 'outside'))).toEqual(['deep']);
    expect(await readdir(uniHere())).toEqual(['a.txt']);
    const layout = await resolveLayout(here.config);
    expect(() => segmentsFromRoot(layout, `${here.root}/x/../y`)).toThrow(UnsafePathError);
    expect(segmentsFromRoot(layout, `${here.root}/x/y`)).toEqual(['x', 'y']);
  }),
);
test.skipIf(asRoot)(
  'R13 recovery: a destination that cannot be read right now leaves the intent open; it is recovered once readable',
  withFiles(['a.txt'], async () => {
    await applyHere();
    const raw = (await readRawHistory(historyHere())).filter(r => r.type !== 'commit'); // crash between rename and commit
    for (const blocked of [uniHere('a.txt'), uniHere()]) {
      await writeFile(historyHere(), raw.map(r => `${JSON.stringify(r)}\n`).join(''));
      await chmod(blocked, 0o000);
      try {
        expect(await reconcileIntents(historyHere())).toEqual({ recovered: 0, aborted: 0 });
      } finally {
        await chmod(blocked, 0o700);
      }
      expect(pendingIntents(await readRawHistory(historyHere()))).toHaveLength(1);
      expect(await reconcileIntents(historyHere())).toEqual({ recovered: 1, aborted: 0 });
      expect((await undoHere(false)).map(i => i.status)).toEqual(['would_restore']);
    }
  }),
);
test(
  'R13 recovery: a destination that is really gone (also when its folder became a file) is still aborted',
  withFiles(['a.txt'], async () => {
    await applyHere();
    const raw = (await readRawHistory(historyHere())).filter(r => r.type !== 'commit');
    await writeFile(historyHere(), raw.map(r => `${JSON.stringify(r)}\n`).join(''));
    await rm(uniHere(), { recursive: true });
    await writeFile(uniHere().replace(/\/$/, ''), 'now a file');
    expect(await reconcileIntents(historyHere())).toEqual({ recovered: 0, aborted: 1 });
  }),
);
