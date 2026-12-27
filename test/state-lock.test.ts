// The run lock and the state files, which are untrusted input.
import { expect, test } from 'bun:test';
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../src/fsx';
import { acquireLock, lockIsStale } from '../src/lock';
import { PendingStore } from '../src/pending';
import { runOnce } from '../src/run';
import {
  configFingerprint,
  DecisionCache,
  ensureStateDir,
  HeldStore,
  readStatus,
  stateFiles,
  writeJsonAtomic,
} from '../src/state';
import {
  apply,
  applyHere,
  healthy,
  here,
  inboxFiles,
  inSandbox,
  look,
  model,
  personal,
  put,
  sandbox,
  UNI,
  UNI_SHORT,
  withFiles,
} from './helpers';

test('lock contention: second acquirer times out while the first holds it, then succeeds after release', async () => {
  const sb = await sandbox();
  try {
    const file = join(sb.state, 'run.lock');
    const a = await acquireLock(file, { waitMs: 0 });
    expect(a).not.toBeNull();
    expect(await acquireLock(file, { waitMs: 60, pollMs: 10 })).toBeNull();
    await a!.release();
    const b = await acquireLock(file, { waitMs: 0 });
    expect(b).not.toBeNull();
    await b!.release();
  } finally {
    await sb.cleanup();
  }
});
test('stale lock (dead PID) is taken over; live PID and young unparsable locks are respected', async () => {
  const sb = await sandbox();
  try {
    const file = join(sb.state, 'run.lock');
    await mkdir(sb.state, { recursive: true });
    await writeFile(file, JSON.stringify({ pid: 2 ** 22 + 1, token: 'dead', startedAt: new Date().toISOString() }));
    expect(await lockIsStale(file)).toBe(true);
    const l = await acquireLock(file, { waitMs: 0 });
    expect(l).not.toBeNull();
    expect(JSON.parse(await readFile(file, 'utf8')).pid).toBe(process.pid);
    await l!.release();
    await writeFile(file, JSON.stringify({ pid: process.ppid, token: 'live', startedAt: new Date().toISOString() }));
    expect(await lockIsStale(file)).toBe(false);
    expect(await acquireLock(file, { waitMs: 30, pollMs: 10 })).toBeNull();
    await writeFile(file, 'garbage');
    expect(await lockIsStale(file)).toBe(false);
    await utimes(file, 1, 1);
    expect(await lockIsStale(file)).toBe(true);
    expect(await lockIsStale(file, { isAlive: () => true })).toBe(true);
  } finally {
    await sb.cleanup();
  }
});
test('idempotent rescans: unchanged files are served from the content-hash cache; changes and --no-cache re-classify', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', 'unclear');
    let calls = 0;
    const m = async () => {
      calls++;
      return { version: 2, route: 'review', documentDate: '', sender: '', needsReview: true };
    };
    await runOnce(sb.config, { apply: false, model: m });
    expect(calls).toBe(1);
    const again = await runOnce(sb.config, { apply: false, model: m });
    expect(calls).toBe(1);
    expect(again.items[0]!.cached).toBe(true);
    await runOnce(sb.config, { apply: false, model: m, useCache: false });
    expect(calls).toBe(2);
    await put(sb, 'a.txt', 'unclear but different');
    await runOnce(sb.config, { apply: false, model: m });
    expect(calls).toBe(3);
    await runOnce({ ...sb.config, naming: { datePrefix: true } }, { apply: false, model: m });
    expect(calls).toBe(4); // config change invalidates
  } finally {
    await sb.cleanup();
  }
});
test('lock contention: a second run does nothing while the first holds the lock', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet.txt', UNI);
    const held = await acquireLock(stateFiles(sb.config).lock, { waitMs: 0 });
    const r = await apply(sb);
    expect(r.locked).toBe(true);
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    await held!.release();
    expect((await apply(sb)).counts.moved).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test('N-05 pending.json with non-numeric timestamps must not wedge a file in _Inbox forever', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    const sha = await sha256File(join(sb.inbox, 'note.txt'));
    await mkdir(sb.state, { recursive: true });
    await writeFile(
      stateFiles(sb.config).pending,
      JSON.stringify({
        v: 1,
        entries: {
          'note.txt': {
            kind: 'model',
            reason: 'model_timeout',
            sha256: sha,
            since: 'x',
            lastSeen: 0,
            attempts: 1,
            next: 'x',
          },
        },
      }),
    );
    let t = 1_000_000_000_000;
    let outcome = 'pending',
      runs = 0;
    while (outcome === 'pending' && runs < 3) {
      runs++;
      t += 1000 * 3_600_000;
      const r = await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: personal });
      outcome = r.items[0]?.outcome ?? 'gone';
    }
    console.log('N-05 outcome after', runs, 'runs, 1000 h apart:', outcome);
    expect(outcome).not.toBe('pending');
  } finally {
    await sb.cleanup();
  }
});

// F-19 held store
test('undo holds live in their own store: they survive a config fingerprint change and cache eviction', async () => {
  const sb = await sandbox();
  const H1 = 'ab'.repeat(32);
  try {
    const files = stateFiles(sb.config);
    await ensureStateDir(sb.config);
    let held = await HeldStore.load(files.held);
    held.add(H1, 'a.txt');
    await held.save();
    held = await HeldStore.load(files.held);
    expect(held.has(H1, 'a.txt')).toBe(true);
    const fp1 = await configFingerprint(sb.config),
      fp2 = await configFingerprint({ ...sb.config, routes: [...sb.config.routes].reverse() });
    expect(fp1).not.toBe(fp2);
    const c1 = await DecisionCache.load(files.cache, fp1);
    for (let i = 0; i < 5200; i++)
      c1.set(`h${i}`, 'f.txt', {
        route: null,
        name: 'f.txt',
        tier: 'none',
        reason: 'x',
        needsReview: true,
        renamed: false,
      });
    await c1.save();
    const c2 = await DecisionCache.load(files.cache, fp2);
    expect(c2.get('h5000', 'f.txt')).toBeNull();
    held = await HeldStore.load(files.held);
    expect(held.has(H1, 'a.txt')).toBe(true);
    held.release(H1, 'a.txt');
    await held.save();
    expect((await HeldStore.load(files.held)).has(H1, 'a.txt')).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('pending.json: invalid entries are dropped (warning), never wedge a file or flush it; __proto__ is an ordinary file name', async () => {
  const sb = await sandbox();
  try {
    const f = stateFiles(sb.config).pending;
    await mkdir(sb.state, { recursive: true });
    const sha = 'ab'.repeat(32),
      good = { kind: 'model', reason: 'model_busy', sha256: sha, since: 1, lastSeen: 2, attempts: 1, next: 3 };
    const entries =
      JSON.parse(`{"good.txt":${JSON.stringify(good)},"str.txt":{"kind":"model","reason":"x","since":"x","lastSeen":2,"attempts":1,"next":3},"null.txt":{"kind":"model","reason":"x","since":null,"lastSeen":2,"attempts":1,"next":3},
   "kind.txt":{"kind":"evil","reason":"x","since":1,"lastSeen":2,"attempts":1,"next":3},"neg.txt":{"kind":"model","reason":"x","since":1,"lastSeen":2,"attempts":-4,"next":3},"huge.txt":{"kind":"model","reason":"x","since":1,"lastSeen":2,"attempts":1,"next":1e300},
   "sha.txt":{"kind":"model","reason":"x","sha256":"zz","since":1,"lastSeen":2,"attempts":1,"next":3},"arr.txt":[1],"num.txt":5,"__proto__":{"kind":"model","reason":"model_busy","since":1,"lastSeen":2,"attempts":1,"next":3}}`);
    await writeFile(f, JSON.stringify({ v: 1, entries: 'x' }));
    expect((await PendingStore.load(f)).list()).toEqual([]);
    await writeFile(f, JSON.stringify({ v: 1, entries }));
    const store = await PendingStore.load(f);
    expect(
      store
        .list()
        .map(e => e.name)
        .sort(),
    ).toEqual(['__proto__', 'good.txt']);
    expect(store.get('__proto__')).toMatchObject({ reason: 'model_busy' });
    expect(store.get('constructor')).toBeUndefined();
    expect(store.get('toString')).toBeUndefined();
    store.touch('other.txt', 'empty', 'empty_file');
    await store.save();
    const saved = JSON.parse(await readFile(f, 'utf8')).entries;
    expect(Object.keys(saved).sort()).toEqual(['__proto__', 'good.txt', 'other.txt']);
    // end to end: a corrupt entry for a real file is dropped, the file is processed normally (not wedged, not flushed to review)
    await writeFile(
      f,
      JSON.stringify({
        v: 1,
        entries: {
          'note.txt': {
            kind: 'model',
            reason: 'model_busy',
            sha256: null,
            since: 'x',
            lastSeen: 0,
            attempts: 9,
            next: 'x',
          },
        },
      }),
    );
    await put(sb, 'note.txt', 'a short unclear note');
    const r = await runOnce(sb.config, { apply: true, model: healthy, sleep: async () => {} });
    expect(r.items[0]).toMatchObject({ outcome: 'moved', route: 'personal' });
  } finally {
    await sb.cleanup();
  }
});
test('held.json: entries are validated; bad keys/values are dropped, null-prototype map, valid holds survive', async () => {
  const sb = await sandbox();
  try {
    const f = stateFiles(sb.config).held;
    await mkdir(sb.state, { recursive: true });
    const sha = 'cd'.repeat(32);
    await writeFile(
      f,
      JSON.stringify({
        v: 1,
        entries: {
          [`${sha}:a.txt`]: { at: 5 },
          'abc:b.txt': { at: 5 },
          [`${sha}:c.txt`]: { at: 'x' },
          [`${sha}:d.txt`]: 7,
          [`${sha}:e.txt`]: null,
          __proto__: { at: 1 },
          [`${sha}:`]: { at: 1 },
        },
      }),
    );
    const held = await HeldStore.load(f);
    expect(held.size).toBe(1);
    expect(held.has(sha, 'a.txt')).toBe(true);
    expect(held.has(sha, 'c.txt')).toBe(false);
    expect(held.has('abc', 'b.txt')).toBe(false);
    await held.save();
    expect(Object.keys(JSON.parse(await readFile(f, 'utf8')).entries)).toEqual([`${sha}:a.txt`]); // rewritten without the bad entries
    await writeFile(f, '[1,2]');
    expect((await HeldStore.load(f)).size).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('mover 9: a decision cache that cannot be saved does not stop the run', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', UNI_SHORT);
    await mkdir(join(stateFiles(sb.config).cache, 'x'), { recursive: true });
    expect((await runOnce(sb.config, { apply: true, model: model() })).items[0]).toMatchObject({ outcome: 'moved' });
  } finally {
    await sb.cleanup();
  }
});
test(
  'R13 held.json: a damaged file is reported and set aside, never silently replaced',
  withFiles([], async () => {
    const f = stateFiles(here.config).held,
      sha = 'ab'.repeat(32),
      seen: string[] = [],
      real = console.error,
      quiet = process.env.CLOUDTIDY_QUIET;
    await mkdir(here.state, { recursive: true });
    await writeFile(f, '{"v":1,"entries":{"tru');
    delete process.env.CLOUDTIDY_QUIET;
    console.error = (...a: unknown[]) => {
      seen.push(a.join(' '));
    };
    let h: HeldStore;
    try {
      h = await HeldStore.load(f);
      expect((await HeldStore.load(join(here.state, 'none.json'))).size).toBe(0);
    } finally {
      console.error = real;
      process.env.CLOUDTIDY_QUIET = quiet;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('held.json is damaged');
    expect(await readdir(here.state)).toEqual(['held.json']); // loading alone writes nothing (scan --dry-run)
    h.add(sha, 'a.txt');
    await h.save();
    expect(await readFile(`${f}.damaged`, 'utf8')).toContain('"tru');
    expect((await HeldStore.load(f)).has(sha, 'a.txt')).toBe(true);
  }),
);
test(
  'R13 held.json: at the cap the oldest hold goes, never the newest',
  withFiles([], async () => {
    const f = stateFiles(here.config).held,
      sha = (i: number) => i.toString(16).padStart(64, '0');
    await mkdir(here.state, { recursive: true });
    await writeFile(
      f,
      JSON.stringify({
        v: 1,
        entries: Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`${sha(i)}:f`, { at: i + 1 }])),
      }),
    );
    const h = await HeldStore.load(f);
    expect(h.size).toBe(20000);
    h.add('f'.repeat(64), 'new.txt');
    await h.save();
    const after = await HeldStore.load(f);
    expect(after.size).toBe(20000);
    expect(after.has('f'.repeat(64), 'new.txt')).toBe(true);
    expect(after.has(sha(0), 'f')).toBe(false);
  }),
);
test(
  'R13 state files: a failed atomic write leaves no temporary file',
  withFiles([], async () => {
    await mkdir(join(here.state, 'x.json', 'full'), { recursive: true });
    await expect(writeJsonAtomic(join(here.state, 'x.json'), {})).rejects.toThrow();
    expect(await readdir(here.state)).toEqual(['x.json']);
  }),
);
test(
  'R13 status.json: a malformed file reads as "no run recorded", a real one still loads',
  withFiles(['a.txt'], async () => {
    const f = stateFiles(here.config).status;
    await applyHere();
    expect((await readStatus(here.config))?.counts.moved).toBe(1);
    const good = JSON.parse(await readFile(f, 'utf8'));
    for (const bad of [
      {},
      [],
      5,
      null,
      { ...good, counts: 'x' },
      { ...good, model: 1 },
      { ...good, budget: {} },
      { ...good, time: 1 },
    ]) {
      await writeFile(f, JSON.stringify(bad));
      expect(await readStatus(here.config)).toBeNull();
    }
  }),
);
test.skipIf(process.platform !== 'darwin')(
  'R13 lock: a stale lock that cannot be removed ends in a refusal at the deadline, not an endless loop',
  withFiles([], async () => {
    const f = stateFiles(here.config).lock;
    await mkdir(here.state, { recursive: true });
    await writeFile(f, 'garbage');
    await utimes(f, 1, 1); // unparsable and old: stale
    const flag = (x: string) => Bun.spawnSync(['/usr/bin/chflags', x, f]);
    flag('uchg');
    try {
      expect(
        await Promise.race([acquireLock(f, { waitMs: 100, pollMs: 20 }), Bun.sleep(1500).then(() => 'spinning')]),
      ).toBeNull();
    } finally {
      flag('nouchg');
    }
    const l = await acquireLock(f, { waitMs: 100, pollMs: 20 });
    expect(l).not.toBeNull();
    await l!.release();
  }),
);
test(
  'R19 a cache entry without a folder that claims to be sorted is review, and does not stop the run',
  inSandbox(async sb => {
    await writeFile(join(sb.inbox, 'a.txt'), 'Sommerfest');
    await look(sb);
    const file = stateFiles(sb.config).cache,
      s = await readFile(file, 'utf8'),
      bad = s.replace(/"needsReview":\s*true/, '"needsReview": false');
    expect(bad).not.toBe(s);
    await writeFile(file, bad);
    expect((await look(sb)).items[0]).toMatchObject({ action: 'review', cached: true });
  }),
);
