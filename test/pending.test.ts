// Files that wait in _Inbox: transient failures, backoff, circuit breaker, expiry, unstable and empty files.

import { expect, test } from 'bun:test';
import { appendFileSync, rmSync } from 'node:fs';
import { appendFile, chmod, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BUSY_CAP, backoffMs, PendingStore } from '../src/pending';
import { HelperError } from '../src/process';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import {
  apply,
  exists,
  failingModel,
  HOUR,
  healthy,
  inboxFiles,
  model,
  personal,
  put,
  type Sandbox,
  sandbox,
  T0,
  UNI,
  UNI_SHORT,
  unavailable,
} from './helpers';

/** A fake helper that logs every call per file; `hang` files time out, `down` makes every call report the model unavailable. */
function fake(opts: { hang?: string[]; down?: boolean } = {}) {
  const calls: string[] = [];
  const m = async (filename: string, ...rest: unknown[]) => {
    calls.push(filename);
    if (opts.down) throw new HelperError('helper_unavailable');
    if (opts.hang?.includes(filename)) throw new HelperError('helper_timeout');
    return (healthy as (...a: unknown[]) => Promise<unknown>)(filename, ...rest);
  };
  return { calls, m: m as never };
}
const busy = async () => {
  throw new HelperError('helper_failed', 4);
};
// 3 apply attempts over 30 h: expired
async function expire(_sb: Sandbox, t: { v: number }, run: (m: never) => Promise<unknown>) {
  for (let i = 0; i < 3; i++) {
    await run(unavailable as never);
    t.v += 10 * HOUR;
  }
}
const MIN = 60_000;

test('unavailable model / empty text / unsupported type / unsafe name all end in review', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', 'unclear');
    await put(sb, 'empty.txt', ' \n');
    await put(sb, 'x.zip', 'PK');
    await put(sb, 'h~x.txt', 'x');
    const r = await runOnce(sb.config, { apply: true, model: failingModel });
    expect(Object.fromEntries(r.items.map(i => [i.file, i.reason]))).toEqual({
      'a.txt': 'model_failed',
      'empty.txt': 'empty_text',
      'x.zip': 'unsupported_type',
    });
    expect(r.skipped.map(s => s.name)).toContain('h~x.txt');
    expect((await readdir(sb.review)).sort()).toEqual(['a.txt', 'empty.txt', 'x.zip']);
  } finally {
    await sb.cleanup();
  }
});
test('transient helper failures are retried a bounded number of times; definite failures are not retried', async () => {
  const sb = await sandbox({ classifierRetries: 2 });
  try {
    await put(sb, 'a.txt', 'unclear');
    let n = 0;
    const flaky = async () => {
      if (++n < 3) throw new HelperError('helper_timeout');
      return { version: 2, route: 'personal', documentDate: '', sender: '', needsReview: false };
    };
    const r = await runOnce(sb.config, { apply: false, model: flaky, sleep: async () => {} });
    expect(n).toBe(3);
    expect(r.items[0]).toMatchObject({ route: 'personal' });
    n = -10;
    const r2 = await runOnce(sb.config, { apply: false, model: flaky, sleep: async () => {}, useCache: false });
    expect(n).toBe(-7);
    expect(r2.items[0]).toMatchObject({ outcome: 'pending', reason: 'model_timeout' });
    let k = 0;
    const r3 = await runOnce(sb.config, {
      apply: false,
      model: async () => {
        k++;
        throw new HelperError('helper_failed', 1);
      },
      sleep: async () => {},
      useCache: false,
      now: () => Date.now() + 2 * 3_600_000,
    }); // later: the backoff of r2 has elapsed
    expect(k).toBe(1);
    expect(r3.items[0]).toMatchObject({ action: 'review', reason: 'model_failed' });
  } finally {
    await sb.cleanup();
  }
});
test('unstable (still-changing) files are skipped by run and picked up later', async () => {
  const sb = await sandbox({ debounceMs: 5 });
  try {
    await put(sb, 'sheet.txt', UNI);
    const r = await apply(sb, {
      sleep: async () => {
        await appendFile(join(sb.inbox, 'sheet.txt'), '.');
      },
    });
    expect(r.items).toMatchObject([{ file: 'sheet.txt', outcome: 'pending', reason: 'unstable' }]);
    expect(r.counts.moved).toBe(0);
    expect((await apply(sb, { sleep: async () => {} })).counts.moved).toBe(1);
  } finally {
    await sb.cleanup();
  }
});

// N-01: the 24 h clock
test('N-01 a stale pending entry (dry-run clock / machine off for days) must not send a file to review before the model was asked again', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    let t = 1_000_000_000_000,
      calls = 0;
    await runOnce(sb.config, { apply: false, model: unavailable, now: () => t, sleep: async () => {} });
    expect(await exists(stateFiles(sb.config).pending)).toBe(true); // documents: a dry-run starts the clock
    t += 72 * 3_600_000;
    const r = await runOnce(sb.config, {
      apply: true,
      now: () => t,
      sleep: async () => {},
      model: async () => {
        calls++;
        return personal();
      },
    });
    expect(r.items[0]!.reason.startsWith('deferred_too_long')).toBe(false);
    expect(calls).toBeGreaterThan(0);
  } finally {
    await sb.cleanup();
  }
});

// N-04: circuit breaker
test('N-04 when the model hangs, one run must not pay (retries x timeout) for every single file', async () => {
  const sb = await sandbox({ classifierRetries: 1 });
  try {
    for (let i = 0; i < 6; i++) await put(sb, `note${i}.txt`, `unclear note number ${i}`);
    await put(sb, 'zz.txt', 'VO 123.456 exercise');
    let calls = 0;
    const t = 1_000_000_000_000;
    const r = await runOnce(sb.config, {
      apply: true,
      now: () => t,
      sleep: async () => {},
      model: async () => {
        calls++;
        throw new HelperError('helper_timeout');
      },
    });
    expect(r.counts.moved).toBe(1);
    expect(r.counts.pending).toBe(6);
    console.log(`N-04 model calls in one run for 6 deferred files: ${calls}`);
    expect(calls).toBeLessThanOrEqual(2);
  } finally {
    await sb.cleanup();
  }
});
test('N-04b guard: deferred files are not asked again inside the backoff window and rule hits are not starved', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a_note.txt', 'unclear');
    await put(sb, 'z_rule.txt', 'VO 123.456 exercise');
    let t = 1_000_000_000_000,
      calls = 0;
    const run = () =>
      runOnce(sb.config, {
        apply: true,
        now: () => t,
        sleep: async () => {},
        model: async () => {
          calls++;
          throw new HelperError('helper_failed', 4);
        },
      });
    const r1 = await run();
    expect(r1.counts.moved).toBe(1);
    const c1 = calls;
    for (let i = 0; i < 5; i++) {
      t += 30_000;
      await run();
    }
    expect(calls).toBe(c1);
  } finally {
    await sb.cleanup();
  }
});
test('N-05b empty files named like Object.prototype keys go through pending -> grace -> review like any other empty file', async () => {
  const sb = await sandbox();
  try {
    const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'kind', 'next', 'since'];
    for (const n of names) await writeFile(join(sb.inbox, n), '');
    let t = 1_000_000_000_000;
    const run = () => runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: personal });
    const r1 = await run();
    expect(r1.items.map(i => `${i.file}:${i.outcome}`).sort()).toEqual(names.map(n => `${n}:pending`).sort());
    t += 11 * 60_000;
    const r2 = await run();
    expect((await readdir(sb.review)).sort()).toEqual([...names].sort());
    expect(r2.counts.errors).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('N-05c guard: pending entries for files that left _Inbox are dropped (store cannot grow beyond the inbox)', async () => {
  const sb = await sandbox();
  try {
    for (let i = 0; i < 20; i++) await put(sb, `n${i}.txt`, `unclear ${i}`);
    const run = () =>
      runOnce(sb.config, { apply: false, now: () => 1_000_000_000_000, sleep: async () => {}, model: unavailable });
    await run();
    const size = async () =>
      Object.keys(JSON.parse(await readFile(stateFiles(sb.config).pending, 'utf8')).entries).length;
    expect(await size()).toBe(20);
    for (let i = 0; i < 20; i++) await rm(join(sb.inbox, `n${i}.txt`));
    await run();
    expect(await size()).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('transient model failure: the file stays in _Inbox as pending with backoff, is not re-asked early, then retried', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    let t = 1_000_000_000_000,
      calls = 0;
    const flaky = (ok: boolean) => async () => {
      calls++;
      if (!ok) throw new HelperError('helper_failed', 4);
      return { version: 2, route: 'personal', documentDate: '', sender: '', needsReview: false };
    };
    const run = (m: ReturnType<typeof flaky>, apply = true) =>
      runOnce(sb.config, { apply, model: m, now: () => t, sleep: async () => {} });
    const r1 = await run(flaky(false));
    expect(r1.items[0]).toMatchObject({ file: 'note.txt', outcome: 'pending', action: 'defer', reason: 'model_busy' });
    expect(r1.counts.pending).toBe(1);
    expect(await inboxFiles(sb)).toEqual(['note.txt']);
    expect(await readdir(sb.review)).toEqual([]);
    t += 60_000;
    const n = calls;
    const r2 = await run(flaky(true)); // 1 minute later: still backing off (5 min), no model call
    expect(calls).toBe(n);
    expect(r2.items[0]).toMatchObject({ outcome: 'pending', reason: 'model_busy' });
    t += 6 * 60_000;
    const r3 = await run(flaky(true)); // backoff over: retried and sorted
    expect(calls).toBe(n + 1);
    expect(r3.items[0]).toMatchObject({ outcome: 'moved', route: 'personal' });
    expect((await readdir(join(sb.root, '04_Personal'))).sort()).toEqual(['Tickets', 'note.txt']);
    expect(backoffMs(1)).toBe(5 * 60_000);
    expect(backoffMs(3)).toBe(20 * 60_000);
    expect(backoffMs(9)).toBe(60 * 60_000);
  } finally {
    await sb.cleanup();
  }
});
test('deferral gives up after model.maxDeferHours with a reason in Needs_Review; applies to rule hits that need the model too', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    await put(sb, 'contract.txt', 'Mietvertrag Wohnung 5');
    let t = 1_000_000_000_000;
    const run = () => runOnce(sb.config, { apply: true, model: unavailable, now: () => t, sleep: async () => {} });
    expect((await run()).counts.pending).toBe(2);
    t += 23 * 3_600_000;
    const mid = await run();
    expect(mid.counts.pending).toBe(2);
    expect((await inboxFiles(sb)).sort()).toEqual(['contract.txt', 'note.txt']);
    t += 2 * 3_600_000;
    const late = await run(); // 25 h, but only 2 attempts so far: still pending (give-up needs >= 3 apply-mode attempts)
    expect(late.counts.pending).toBe(2);
    t += 3_600_000;
    const end = await run(); // >= 24 h, 3 earlier attempts, and this final attempt (a real call) fails too. The model is down for the whole run, so only the first file is really asked:
    expect(end.items.map(i => `${i.file}:${i.outcome}:${i.reason}`).sort()).toEqual([
      'contract.txt:review:deferred_too_long:model_unavailable',
      'note.txt:pending:model_unavailable',
    ]); // note.txt was answered by the open breaker: never an attempt, so never reviewed unasked
    expect((await readdir(sb.review)).sort()).toEqual(['contract.txt']);
    expect(await inboxFiles(sb)).toEqual(['note.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('non-transient model failures (refusal, invalid answer) go to review immediately', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    const r = await runOnce(sb.config, {
      apply: true,
      model: async () => {
        throw new HelperError('helper_failed', 1);
      },
    });
    expect(r.items[0]).toMatchObject({ outcome: 'review', reason: 'model_failed' });
    expect(await readdir(sb.review)).toEqual(['note.txt']);
  } finally {
    await sb.cleanup();
  }
});

// Decision 14: one shared debounce, nothing skipped silently
test('unstable and empty files are reported as pending with a reason by preview, sort and list; empty past the grace goes to review', async () => {
  const sb = await sandbox({ debounceMs: 5 });
  try {
    await put(sb, 'grow.txt', 'VO 123.456');
    await put(sb, 'empty.txt', '');
    await put(sb, 'ok.txt', UNI);
    let t = 1_000_000_000_000;
    const grow = async () => {
      await appendFile(join(sb.inbox, 'grow.txt'), '.');
    };
    const scan = await runOnce(sb.config, { apply: false, model: model(), sleep: grow, now: () => t });
    const pend = (r: Awaited<ReturnType<typeof runOnce>>) =>
      Object.fromEntries(r.items.filter(i => i.outcome === 'pending').map(i => [i.file, i.reason]));
    expect(pend(scan)).toEqual({ 'grow.txt': 'unstable', 'empty.txt': 'empty_file' });
    expect(scan.skipped.map(s => s.name)).not.toContain('grow.txt');
    const run = await runOnce(sb.config, { apply: true, model: model(), sleep: grow, now: () => t });
    expect(pend(run)).toEqual({ 'grow.txt': 'unstable', 'empty.txt': 'empty_file' });
    expect(run.counts).toMatchObject({ moved: 1, pending: 2 });
    const store = await PendingStore.load(stateFiles(sb.config).pending, () => t);
    expect(store.list().map(e => `${e.name}:${e.kind}`)).toEqual(['empty.txt:empty', 'grow.txt:unstable']); // what list prints
    t += 11 * 60_000;
    const later = await runOnce(sb.config, { apply: true, model: model(), sleep: async () => {}, now: () => t });
    expect(later.items.map(i => `${i.file}:${i.outcome}:${i.reason}`).sort()).toEqual([
      'empty.txt:review:empty_file',
      'grow.txt:moved:rule_match',
    ]);
    expect((await PendingStore.load(stateFiles(sb.config).pending, () => t)).list()).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('a file that is deleted or moved away by the user is dropped from the pending list', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'e.txt', '');
    await runOnce(sb.config, { apply: true, model: model() });
    expect((await PendingStore.load(stateFiles(sb.config).pending)).list()).toHaveLength(1);
    await rm(join(sb.inbox, 'e.txt'));
    await runOnce(sb.config, { apply: true, model: model() });
    expect((await PendingStore.load(stateFiles(sb.config).pending)).list()).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('expiry 1: dry-run runs never start the give-up clock; the first apply run after days of dry-runs asks the model and sorts the file', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    let t = 1_000_000_000_000;
    const run = (apply: boolean, m = unavailable) =>
      runOnce(sb.config, { apply, model: m, now: () => t, sleep: async () => {} });
    for (let i = 0; i < 4; i++) {
      const r = await run(false);
      expect(r.items[0]).toMatchObject({ outcome: 'pending', reason: 'model_unavailable' });
      t += 30 * HOUR;
    }
    const e = (await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('note.txt')!;
    expect(e.attempts).toBeGreaterThanOrEqual(4);
    expect(e.applySince).toBeUndefined();
    expect(e.applyAttempts).toBeUndefined();
    const first = await run(true, healthy as never); // 120 h after the first dry-run: still asked once more, and sorted
    expect(first.items[0]).toMatchObject({ outcome: 'moved', route: 'personal' });
    expect(await inboxFiles(sb)).toEqual([]);
    expect(await readdir(sb.review)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('expiry 2: review only after maxDeferHours AND >= 3 apply-mode attempts AND a final failed attempt; a healthy final attempt sorts the file', async () => {
  for (const finalHealthy of [false, true]) {
    const sb = await sandbox({ model: { maxDeferHours: 24 } });
    try {
      await put(sb, 'note.txt', 'a short unclear note');
      let t = 1_000_000_000_000;
      const run = (m: typeof unavailable | typeof healthy) =>
        runOnce(sb.config, { apply: true, model: m as never, now: () => t, sleep: async () => {} });
      await run(unavailable);
      t += 30 * HOUR; // attempt 1; 30 h later: attempt 2 (only 2 apply attempts so far, no give-up)
      expect((await run(unavailable)).items[0]).toMatchObject({ outcome: 'pending' });
      t += 2 * HOUR;
      expect((await run(unavailable)).items[0]).toMatchObject({ outcome: 'pending' });
      t += 2 * HOUR; // attempt 3
      const last = await run(finalHealthy ? healthy : unavailable); // 3 attempts over > 24 h, now the final attempt
      if (finalHealthy) {
        expect(last.items[0]).toMatchObject({ outcome: 'moved', route: 'personal' });
        expect(await readdir(sb.review)).toEqual([]);
      } else {
        expect(last.items[0]).toMatchObject({ outcome: 'review', reason: 'deferred_too_long:model_unavailable' });
        expect(await readdir(sb.review)).toEqual(['note.txt']);
      }
    } finally {
      await sb.cleanup();
    }
  }
});

// F1: breaker vs. expiry
test('F1a one hanging file never gets healthy files reviewed without a real model call; they are classified once they reach the model', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    for (const n of ['aaa_poison', 'bbb_ok', 'ccc_ok']) await put(sb, `${n}.txt`, `an unclear note called ${n}`);
    let t = 1_000_000_000_000;
    const f = fake({ hang: ['aaa_poison.txt'] });
    const run = async () => {
      f.calls.length = 0;
      const r = await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: f.m });
      return r;
    };
    for (let i = 0; i < 3; i++) {
      // backoff reset between runs (> 60 min): aaa is due every time, bbb/ccc are skipped by the open breaker
      const r = await run();
      t += 2 * HOUR;
      expect(
        r.items.every(x => x.outcome === 'pending'),
        `run ${i + 1}`,
      ).toBe(true);
      expect(new Set(f.calls)).toEqual(new Set(['aaa_poison.txt'])); // the helper log: only the poison file was ever asked
    }
    const store = await PendingStore.load(stateFiles(sb.config).pending, () => t);
    expect(store.get('aaa_poison.txt')!.applyAttempts).toBe(3);
    for (const n of ['bbb_ok.txt', 'ccc_ok.txt']) {
      const e = store.get(n)!;
      expect(e.applyAttempts ?? 0, n).toBe(0);
      expect(e.applySince, n).toBeUndefined();
      expect(e.attempts, n).toBe(0);
    }
    t += 25 * HOUR; // everything is "old"
    const r4 = await run();
    expect(f.calls.filter(c => c === 'aaa_poison.txt').length).toBe(1); // the expired file bypasses the breaker: exactly ONE real call, no retries
    expect(f.calls).not.toContain('bbb_ok.txt');
    expect(f.calls).not.toContain('ccc_ok.txt');
    expect(r4.items.find(x => x.file === 'aaa_poison.txt')).toMatchObject({
      outcome: 'review',
      reason: 'deferred_too_long:model_timeout',
    });
    for (const n of ['bbb_ok.txt', 'ccc_ok.txt'])
      expect(
        r4.items.find(x => x.file === n),
        n,
      ).toMatchObject({ outcome: 'pending' }); // NOT reviewed without a call
    expect(await readdir(sb.review)).toEqual(['aaa_poison.txt']);
    t += 2 * HOUR;
    const r5 = await run(); // aaa is gone: bbb and ccc finally reach the model
    expect(f.calls.sort()).toEqual(['bbb_ok.txt', 'ccc_ok.txt']);
    expect(r5.items.map(x => `${x.file}:${x.outcome}:${x.route}`).sort()).toEqual([
      'bbb_ok.txt:moved:personal',
      'ccc_ok.txt:moved:personal',
    ]);
    expect(await inboxFiles(sb)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('F1b model down: a file is only ever reviewed as deferred_too_long if it was really asked in that very run', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'plain_a.txt', 'first unclear note');
    await put(sb, 'plain_b.txt', 'second unclear note');
    let t = 1_000_000_000_000;
    const f = fake({ down: true });
    const asked: Record<string, number> = {};
    for (let i = 0; i < 12; i++) {
      f.calls.length = 0;
      const r = await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: f.m });
      for (const c of f.calls) asked[c] = (asked[c] ?? 0) + 1;
      for (const it of r.items)
        if (it.reason.startsWith('deferred_too_long'))
          expect(f.calls, `run ${i + 1}: ${it.file} was reviewed without a call`).toContain(it.file);
      expect(f.calls.length).toBeLessThanOrEqual(2); // never more than the first (unavailable is global) + at most one expired file
      t += i < 6 ? 2 * HOUR : 5 * HOUR; // quickly past 24 h of age
    }
    expect(asked['plain_a.txt'] ?? 0).toBeGreaterThanOrEqual(3);
    expect(asked['plain_b.txt'] ?? 0).toBeGreaterThanOrEqual(1);
  } finally {
    await sb.cleanup();
  }
});
test('F1c a breaker-skipped new file is pending, not an attempt (no clock, no backoff growth); an expired file whose single real call succeeds is sorted normally', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'aaa.txt', 'unclear a');
    await put(sb, 'bbb.txt', 'unclear b');
    let t = 1_000_000_000_000;
    const down = fake({ hang: ['aaa.txt'] });
    const r1 = await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: down.m });
    expect(down.calls.filter(c => c === 'bbb.txt')).toEqual([]);
    expect(r1.items.find(x => x.file === 'bbb.txt')).toMatchObject({ outcome: 'pending' });
    const e = (await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('bbb.txt')!;
    expect(e.next).toBeLessThanOrEqual(t); // due again on the next run
    for (let i = 0; i < 2; i++) {
      t += 2 * HOUR;
      await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: down.m });
    }
    t += 25 * HOUR;
    const ok = fake(); // the helper has recovered: the expired aaa gets its one real call and is sorted
    const r = await runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: ok.m });
    expect(r.items.find(x => x.file === 'aaa.txt')).toMatchObject({ outcome: 'moved', route: 'personal' });
    expect(await readdir(sb.review)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});

// R4-1: an extraction (OCR / textutil) timeout is the file's OWN failure: it is an attempt, backs off and may expire
test('R4-1 a file whose OCR times out backs off and eventually expires (is not re-extracted on every run); breaker answers stay non-attempts', async () => {
  const MIN = 60_000,
    sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'scan.png', 'x');
    let t = 1_700_000_000_000,
      extractCalls = 0;
    const extract = async () => {
      extractCalls++;
      throw new HelperError('helper_timeout');
    };
    const run = () =>
      runOnce(sb.config, { apply: true, sleep: async () => {}, model: healthy, extract, now: () => t } as never);
    for (let i = 0; i < 90; i++) {
      await run();
      t += 2 * MIN;
    } // 3 h of 2-minute runs
    const after3h = extractCalls;
    for (let i = 0; i < 12 * 24; i++) {
      await run();
      t += 5 * MIN;
    } // + 24 h of 5-minute runs
    console.log(`R4-1 extract calls in the first 3 h: ${after3h}; total after 27 h: ${extractCalls}`);
    expect(after3h).toBeLessThanOrEqual(10); // 5/10/20/40/60-minute backoff
    expect(await readdir(sb.review)).toEqual(['scan.png']); // gave up after maxDeferHours and >= 3 attempts
  } finally {
    await sb.cleanup();
  }
});
test('R4-1b extraction timeouts never trip the model breaker: the next file is still asked, and the timeout is an attempt', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'aaa.png', 'x');
    await put(sb, 'bbb.txt', 'an unclear note');
    const t = 1_700_000_000_000;
    const asked: string[] = [];
    const extract = async (file: string) => {
      if (file.endsWith('.png')) throw new HelperError('helper_timeout');
      return 'an unclear note';
    };
    const m = (async (f: string) => {
      asked.push(f);
      return healthy(f as never, '' as never, {} as never, null as never);
    }) as never;
    const r = await runOnce(sb.config, {
      apply: true,
      sleep: async () => {},
      model: m,
      extract,
      now: () => t,
    } as never);
    expect(asked).toEqual(['bbb.txt']);
    expect(r.items.find(x => x.file === 'bbb.txt')).toMatchObject({ outcome: 'moved' });
    const e = (await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('aaa.png')!;
    expect(e.applyAttempts).toBe(1);
    expect(e.attempts).toBe(1);
    expect(e.next).toBeGreaterThan(t);
  } finally {
    await sb.cleanup();
  }
});
test('B the final pre-expiry call returning model_busy counts as an attempt but never sends the file to review; unavailable/timeout/crash still do', async () => {
  for (const [name, fail, review] of [
    ['busy', busy, false],
    ['unavailable', unavailable, true],
    [
      'timeout',
      async () => {
        throw new HelperError('helper_timeout');
      },
      true,
    ],
    [
      'crash',
      async () => {
        throw new HelperError('helper_failed', null);
      },
      true,
    ],
  ] as const) {
    const sb = await sandbox({ model: { maxDeferHours: 24 } });
    try {
      await put(sb, 'note.txt', 'a short unclear note');
      let t = T0;
      const run = (m: never) => runOnce(sb.config, { apply: true, model: m, now: () => t, sleep: async () => {} });
      for (let i = 0; i < 3; i++) {
        await run(unavailable as never);
        t += 10 * HOUR;
      } // 3 apply attempts over 30 h: expired
      const before = (await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('note.txt')!.applyAttempts;
      const last = await run(fail as never);
      if (review) {
        expect(last.items[0], name).toMatchObject({ outcome: 'review' });
        expect(last.items[0]!.reason, name).toMatch(/^deferred_too_long:/);
        expect(await readdir(sb.review)).toEqual(['note.txt']);
      } else {
        expect(last.items[0]).toMatchObject({ outcome: 'pending', reason: 'model_busy' });
        expect(await inboxFiles(sb)).toEqual(['note.txt']);
        expect(await readdir(sb.review)).toEqual([]);
        expect((await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('note.txt')!.applyAttempts).toBe(
          (before ?? 0) + 1,
        ); // counted as an attempt
        t += 2 * HOUR;
        const again = await run(unavailable as never); // the next due run is a final call again; this time it fails transiently: review
        expect(again.items[0]).toMatchObject({ outcome: 'review', reason: 'deferred_too_long:model_unavailable' });
      }
    } finally {
      await sb.cleanup();
    }
  }
});
test('E pending text: no "~0h" once the limit is over; it says how many attempts remain; a breaker-skipped file reads as not counted', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'a.txt', 'unclear a');
    await put(sb, 'b.txt', 'unclear b');
    let t = T0;
    const hang = (async (f: string) => {
      if (f === 'a.txt') throw new HelperError('helper_timeout');
      return healthy(f);
    }) as never;
    const run = () => runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: hang });
    const r1 = await run();
    t += 30 * HOUR; // the 24 h are over after one attempt only
    expect(r1.items.find(i => i.file === 'b.txt')!.detail).toContain(
      'model failed earlier in this run, not counted as an attempt',
    );
    expect(r1.items.find(i => i.file === 'b.txt')!.detail).not.toContain('attempt 0');
    const r2 = await run();
    const d = r2.items.find(i => i.file === 'a.txt')!.detail!;
    expect(d).not.toMatch(/~0\s*h/);
    expect(d).toMatch(/1 more attempt has been made/);
    expect(d).toContain('the 24 h are over');
  } finally {
    await sb.cleanup();
  }
});
test('E a file sent to review leaves pending.json in the same run', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    let t = T0;
    for (let i = 0; i < 3; i++) {
      await runOnce(sb.config, { apply: true, model: unavailable as never, now: () => t, sleep: async () => {} });
      t += 10 * HOUR;
    }
    const r = await runOnce(sb.config, {
      apply: true,
      model: unavailable as never,
      now: () => t,
      sleep: async () => {},
    });
    expect(r.items[0]).toMatchObject({ outcome: 'review' });
    expect((await PendingStore.load(stateFiles(sb.config).pending, () => t)).list()).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('HIGH-2b (the review scenario) one expired+busy file: 1 helper call in 6 runs 2 min apart', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    const t = { v: T0 };
    let calls = 0;
    const busyCount = (async () => {
      calls++;
      throw new HelperError('helper_failed', 4);
    }) as never;
    const run = (m: never) => runOnce(sb.config, { apply: true, now: () => t.v, sleep: async () => {}, model: m });
    await expire(sb, t, run as never);
    calls = 0;
    await run(busyCount);
    expect(calls).toBe(1); // the final call
    for (let i = 0; i < 5; i++) {
      t.v += 2 * 60_000;
      await run(busyCount);
    }
    expect(calls).toBe(1);
    const e = (await PendingStore.load(stateFiles(sb.config).pending, () => t.v)).get('note.txt')!;
    expect(e.reason).toBe('model_busy');
  } finally {
    await sb.cleanup();
  }
});
test('M1 a permanently busy file is not pending forever: after 4 x maxDeferHours a busy final call sends it to review (deferred_too_long:model_busy)', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    const t = { v: T0 };
    const run = (m: never) => runOnce(sb.config, { apply: true, now: () => t.v, sleep: async () => {}, model: m });
    await expire(sb, t, run as never);
    const r1 = await run(busy as never);
    expect(r1.items[0]).toMatchObject({ outcome: 'pending', reason: 'model_busy' });
    const since = (await PendingStore.load(stateFiles(sb.config).pending, () => t.v)).get('note.txt')!.applySince!;
    t.v = since + (BUSY_CAP * 24 - 1) * HOUR;
    expect((await run(busy as never)).items[0]).toMatchObject({ outcome: 'pending', reason: 'model_busy' }); // still inside the cap
    t.v = since + (BUSY_CAP * 24 + 1) * HOUR;
    const r3 = await run(busy as never);
    expect(r3.items[0]).toMatchObject({ outcome: 'review', reason: 'deferred_too_long:model_busy' });
    expect(await readdir(sb.review)).toEqual(['note.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('L6 the pending text after a busy final call says it stays pending (not "goes to Needs_Review at the next attempt")', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    await put(sb, 'note.txt', 'a short unclear note');
    const t = { v: T0 };
    const run = (m: never) => runOnce(sb.config, { apply: true, now: () => t.v, sleep: async () => {}, model: m });
    await expire(sb, t, run as never);
    const d = (await run(busy as never)).items[0]!.detail!;
    expect(d).toContain('busy');
    expect(d).toContain('stays pending');
    expect(d).not.toContain('at the next attempt');
    expect(d).toMatch(/after ~\d+ h/);
  } finally {
    await sb.cleanup();
  }
});
test('R10 README procedure: a file given up as deferred_too_long:classifier_helper_missing is not retried by itself; moved back to _Inbox with a working model it is sorted', async () => {
  const { sandbox } = await import('./helpers');
  const { runOnce } = await import('../src/run');
  const { rename, writeFile, readdir } = await import('node:fs/promises');
  const HOUR = 3_600_000,
    ok = (async () => ({ version: 2, route: 'personal', documentDate: '', sender: '', needsReview: false })) as never;
  const sb = await sandbox({ model: { maxDeferHours: 24 } });
  try {
    const cfg = { ...sb.config, classifier: '/nonexistent/classify' };
    await writeFile(join(sb.inbox, 'note.txt'), 'a short unclear note');
    let t = 1_000_000_000_000;
    const run = (c: typeof cfg, m?: never) =>
      runOnce(c, { apply: true, ...(m ? { model: m } : {}), now: () => t, sleep: async () => {} });
    await run(cfg);
    t += 30 * HOUR;
    await run(cfg);
    t += 2 * HOUR;
    await run(cfg);
    t += 2 * HOUR;
    expect((await run(cfg)).items[0]).toMatchObject({
      outcome: 'review',
      reason: 'deferred_too_long:classifier_helper_missing',
    });
    expect(await readdir(sb.review)).toEqual(['note.txt']);
    t += HOUR;
    await run(sb.config, ok);
    expect(await readdir(sb.review)).toEqual(['note.txt']); // not retried automatically
    await rename(join(sb.review, 'note.txt'), join(sb.inbox, 'note.txt'));
    t += HOUR;
    expect((await run(sb.config, ok)).items[0]).toMatchObject({ outcome: 'moved', route: 'personal' });
    expect(await readdir(sb.review)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});

// Nothing vanishes from the report
test('2 a file that changes after the debounce is reported as pending; a deleted one is not mentioned', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'k.txt', UNI_SHORT);
    await put(sb, 'z.txt', UNI_SHORT);
    let n = 0;
    const clock = () => {
      if (++n === 2) {
        appendFileSync(join(sb.inbox, 'k.txt'), ' more');
        rmSync(join(sb.inbox, 'z.txt'));
      }
      return 0;
    }; // called at the start, then before each file
    const r = await runOnce(sb.config, { apply: true, model: model(), clock });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      file: 'k.txt',
      outcome: 'pending',
      reason: 'unstable',
      destination: '_Inbox/k.txt',
    });
    expect(r.counts).toMatchObject({ pending: 1, errors: 0 });
    expect((await PendingStore.load(stateFiles(sb.config).pending)).list().map(e => `${e.name}:${e.kind}`)).toEqual([
      'k.txt:unstable',
    ]);
    expect((await runOnce(sb.config, { apply: true, model: model() })).items[0]).toMatchObject({ outcome: 'moved' });
  } finally {
    await sb.cleanup();
  }
});
test('9 a preview after the grace period does not restart the clock of an empty file', async () => {
  const sb = await sandbox({ emptyGraceMinutes: 10 });
  try {
    await put(sb, 'e.txt', '');
    let t = T0;
    const run = (apply: boolean) => runOnce(sb.config, { apply, model: model(), now: () => t });
    expect((await run(false)).items[0]).toMatchObject({ outcome: 'pending', reason: 'empty_file' });
    t += 11 * MIN;
    for (let i = 0; i < 2; i++) {
      expect((await run(false)).items[0], String(i)).toMatchObject({
        outcome: 'planned',
        action: 'review',
        reason: 'empty_file',
      });
      t += MIN;
    }
    expect((await run(true)).items[0]).toMatchObject({ outcome: 'review' });
    expect((await PendingStore.load(stateFiles(sb.config).pending)).list()).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('11 a preview checks the model like a sort does: a file deferred while it was unavailable is shown as sorted once it is back', async () => {
  const sb = await sandbox();
  try {
    await writeFile(sb.config.classifier, '#!/bin/sh\necho \'{"version":2,"available":true,"reason":"available"}\'\n');
    await chmod(sb.config.classifier, 0o755);
    await put(sb, 'a.txt', 'an unclear note');
    const down = async () => {
      throw new HelperError('helper_unavailable');
    };
    expect((await runOnce(sb.config, { apply: true, model: down, now: () => T0 })).items[0]).toMatchObject({
      outcome: 'pending',
      reason: 'model_unavailable',
    });
    const o = { model: model({ route: 'personal' }), now: () => T0 + MIN }; // the 5 minute backoff is not over: only "the model is back" makes it due
    const scan = await runOnce(sb.config, { apply: false, ...o }),
      run = await runOnce(sb.config, { apply: true, ...o });
    expect(scan.model).toMatchObject({ available: true });
    expect(scan.items[0]).toMatchObject({ outcome: 'planned' });
    expect(run.items[0]).toMatchObject({ outcome: 'moved', destination: scan.items[0]!.destination });
  } finally {
    await sb.cleanup();
  }
});
test('19 a classifier that is not executable opens the breaker: it is asked once per run, and every file gets the same reason', async () => {
  const sb = await sandbox();
  try {
    for (const n of ['a.txt', 'b.txt', 'c.txt']) await put(sb, n, `an unclear note ${n}`);
    let calls = 0;
    const r = await runOnce(sb.config, {
      apply: true,
      model: async () => {
        calls++;
        throw new HelperError('helper_unavailable', null, null, false, 'classifier_helper_missing:not_executable');
      },
    });
    expect(calls).toBe(1);
    expect(r.items.map(i => i.reason)).toEqual(Array(3).fill('classifier_helper_missing:not_executable'));
  } finally {
    await sb.cleanup();
  }
});
