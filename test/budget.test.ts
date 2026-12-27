// The time budget of a run: what is left for the next one, and who warns about it.
import { expect, test } from 'bun:test';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { doctor } from '../src/doctor';
import { sha256File } from '../src/fsx';
import { PendingStore } from '../src/pending';
import { HelperError } from '../src/process';
import { budgetLine, renderReport } from '../src/report';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import { checkLines, HOUR, healthy, inboxFiles, put, sandbox, T0 } from './helpers';

test('A once the budget is spent no further file is started: the rest is untouched (no pending entry, no attempt, no review) and is processed on the next run', async () => {
  const sb = await sandbox({ maxRunSeconds: 250 });
  try {
    for (const n of 'abcde') await put(sb, `${n}.txt`, `unclear note ${n}`);
    let clk = 0;
    const asked: string[] = [];
    const slow = (async (f: string, ...rest: unknown[]) => {
      asked.push(f);
      clk += 100_000;
      return healthy(f, ...rest);
    }) as never; // every call "takes" 100 s
    const r1 = await runOnce(sb.config, {
      apply: true,
      now: () => T0,
      sleep: async () => {},
      model: slow,
      clock: () => clk,
    });
    expect(asked).toEqual(['a.txt', 'b.txt', 'c.txt']); // started at 0 s, 100 s, 200 s; at 300 s the budget (250 s) is spent
    expect(r1.budget).toEqual({ seconds: 250, elapsedSeconds: 300, left: 2 });
    expect(r1.items.map(i => i.file).sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect((await inboxFiles(sb)).sort()).toEqual(['d.txt', 'e.txt']);
    expect(await readdir(sb.review)).toEqual([]);
    expect((await PendingStore.load(stateFiles(sb.config).pending, () => T0)).list()).toEqual([]); // untouched: not even a pending entry
    expect(renderReport(r1, true).out.join('\n')).toContain(
      'time budget reached after 300s: 2 file(s) left for the next run',
    );
    expect(budgetLine(r1.budget!)).toBe('time budget reached after 300s: 2 file(s) left for the next run');
    asked.length = 0;
    clk = 0;
    const r2 = await runOnce(sb.config, {
      apply: true,
      now: () => T0,
      sleep: async () => {},
      model: slow,
      clock: () => clk,
    });
    expect(asked).toEqual(['d.txt', 'e.txt']);
    expect(r2.budget).toBeNull();
    expect(await inboxFiles(sb)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('A expired final calls draw on the same budget: with a hanging helper only as many expired files are called as fit in it', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 }, maxRunSeconds: 100 });
  try {
    for (const n of ['e1', 'e2', 'e3']) await put(sb, `${n}.txt`, `unclear ${n}`);
    let t = T0,
      clk = 0;
    const asked: string[] = [];
    const hang = (async (f: string) => {
      asked.push(f);
      clk += 60_000;
      throw new HelperError('helper_timeout');
    }) as never;
    const run = () =>
      runOnce(sb.config, { apply: true, now: () => t, sleep: async () => {}, model: hang, clock: () => clk });
    await mkdir(sb.state, { recursive: true });
    const store = await PendingStore.load(stateFiles(sb.config).pending, () => t);
    for (let i = 0; i < 3; i++) {
      for (const n of ['e1', 'e2', 'e3'])
        store.touch(`${n}.txt`, 'model', 'model_timeout', {
          sha256: await sha256File(join(sb.inbox, `${n}.txt`)),
          attempt: true,
          apply: true,
        });
      t += 2 * HOUR;
    } // 3 apply attempts each
    await store.save();
    t += 25 * HOUR;
    asked.length = 0;
    clk = 0;
    const r = await run(); // all three are expired now: 60 s per call, budget 100 s -> e1 (0 s), e2 (60 s), then 120 s >= 100 s: stop
    expect(asked).toEqual(['e1.txt', 'e2.txt']);
    expect(r.budget).toMatchObject({ left: 1 });
    expect((await readdir(sb.review)).sort()).toEqual(['e1.txt', 'e2.txt']);
    expect(await inboxFiles(sb)).toEqual(['e3.txt']);
    const e3 = (await PendingStore.load(stateFiles(sb.config).pending, () => t)).get('e3.txt')!;
    expect(e3.applyAttempts).toBe(3); // e3 got no extra attempt from the skipped run
  } finally {
    await sb.cleanup();
  }
});
test('HIGH-2 an expired file whose final call was model_busy keeps its backoff: 1 call in 6 runs, and the files behind it are not starved', async () => {
  const sb = await sandbox({ model: { maxDeferHours: 24 }, maxRunSeconds: 250 });
  try {
    await put(sb, 'a1.txt', 'unclear a1');
    await put(sb, 'a2.txt', 'unclear a2');
    await put(sb, 'a3.txt', 'unclear a3');
    await put(sb, 'zz_uni.txt', 'VO 123.456 Algorithmen');
    const t = { v: T0 };
    let clk = 0,
      calls = 0;
    const counting = (async () => {
      calls++;
      clk += 100_000;
      throw new HelperError('helper_failed', 4);
    }) as never;
    const run = (m: never) =>
      runOnce(sb.config, { apply: true, now: () => t.v, sleep: async () => {}, model: m, clock: () => clk });
    const quiet = (async () => {
      throw new HelperError('helper_unavailable');
    }) as never;
    await mkdir(sb.state, { recursive: true });
    const store = await PendingStore.load(stateFiles(sb.config).pending, () => t.v);
    for (let i = 0; i < 3; i++) {
      for (const n of ['a1', 'a2', 'a3'])
        store.touch(`${n}.txt`, 'model', 'model_unavailable', {
          sha256: await sha256File(join(sb.inbox, `${n}.txt`)),
          attempt: true,
          apply: true,
        });
      t.v += 10 * HOUR;
    }
    await store.save();
    void quiet;
    const first = await run(counting); // final calls (expired): busy for a1 and a2 (100 s each, 250 s budget -> a3 at 200 s too); zz_uni is behind them
    const afterFirst = calls;
    expect(afterFirst).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 6; i++) {
      t.v += 2 * 60_000;
      clk = 0;
      await run(counting);
    }
    expect(calls).toBe(afterFirst); // 6 more runs 2 min apart: no call at all (the backoff holds), not one per run
    expect(await inboxFiles(sb)).not.toContain('zz_uni.txt');
    expect(await readdir(join(sb.root, '01_Studies'))).toContain('zz_uni.txt'); // the rule-routable file moved (first run: left by budget; later runs: no model needed)
    void first;
  } finally {
    await sb.cleanup();
  }
});
test('L5 the budget outcome is recorded in status.json and doctor/status warn when the last runs hit it', async () => {
  const sb = await sandbox({ maxRunSeconds: 60 });
  try {
    for (const n of 'abc') await put(sb, `${n}.txt`, `unclear ${n}`);
    let clk = 0;
    const slow = (async (f: string, ...rest: unknown[]) => {
      clk += 100_000;
      return healthy(f, ...rest);
    }) as never;
    const status = async () => JSON.parse(await readFile(stateFiles(sb.config).status, 'utf8'));
    await runOnce(sb.config, { apply: false, now: () => T0, sleep: async () => {}, model: slow, clock: () => clk });
    clk = 0;
    expect((await status()).budget).toMatchObject({ hit: true, left: 2, streak: 1 }); // dry-run: nothing moved, so the budget is hit again
    clk = 0;
    await runOnce(sb.config, { apply: false, now: () => T0, sleep: async () => {}, model: slow, clock: () => clk });
    expect((await status()).budget).toMatchObject({ hit: true, streak: 2 });
    const line = checkLines(await doctor(sb.config)).find(l => l.includes('last run: time budget'))!;
    expect(line.startsWith('! ')).toBe(true);
    expect(line).toContain('2 run(s) in a row');
    await runOnce(sb.config, {
      apply: false,
      now: () => T0,
      sleep: async () => {},
      model: healthy as never,
      clock: () => 0,
    });
    expect((await status()).budget).toEqual({ hit: false, left: 0, streak: 0 });
    expect(checkLines(await doctor(sb.config)).join()).not.toContain('last run: time budget');
  } finally {
    await sb.cleanup();
  }
});
