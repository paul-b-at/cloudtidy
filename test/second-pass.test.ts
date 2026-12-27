// Before an uncertain file goes to Needs_Review it is read again more thoroughly, a name that says nothing is replaced, and the model is asked once more.

import { expect, test } from 'bun:test';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelCall } from '../src/classifier';
import { oneFileMaxSeconds } from '../src/config';
import { analyze } from '../src/engine';
import { undoMoves } from '../src/history';
import { saysNothing, titleName } from '../src/naming';
import { resolveLayout } from '../src/paths';
import { HelperError } from '../src/process';
import { type RunOptions, runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import { defaultConfig as config, inboxFiles, model, sandbox } from './helpers';

// Round 16: before an uncertain file goes to Needs_Review it is read again more thoroughly, a name that says nothing is replaced, and the model is asked once more.
const LONG = `Wegzettel Details\nVon Musterstadt nach Beispielhausen, Wagen 5, Platz 12\n${'Bitte bei der Kontrolle vorzeigen. '.repeat(4)}`;
const SHORT = 'Wagen 5 Platz 12';
/** Answers `review` until it sees what `when` waits for; records every file name and text it was shown. */
const asks = (when: (name: string, text: string) => boolean, route = 'personal') => {
  const seen: string[][] = [];
  const m: ModelCall = async (name, text, ...rest) => {
    seen.push([name, text]);
    return model({ route: when(name, text) ? route : 'review', needsReview: !when(name, text) })(name, text, ...rest);
  };
  return { m, seen };
};
const go = (name: string, o: { text: string; more?: string; title?: string | Error; m: ModelCall }) =>
  analyze('/nowhere', name, null, config, {
    extract: async () => o.text,
    model: o.m,
    thorough: async () => o.more ?? '',
    title: async () => {
      if (o.title instanceof Error) throw o.title;
      return o.title ?? '';
    },
  });
const setup = async (names: string[]) => {
  const sb = await sandbox();
  for (const n of names) await writeFile(join(sb.inbox, n), n);
  return sb;
};
const opts = (o: Partial<RunOptions>): RunOptions => ({
  apply: true,
  notify: false,
  extract: async () => LONG,
  thorough: async () => '',
  title: async () => 'Wegzettel Details',
  ...o,
});

test('R16 more text from the thorough OCR: asked again with it, and the file is sorted', async () => {
  const { m, seen } = asks((_, t) => t.includes('Wegzettel'));
  expect(await go('Ausflug Musterstadt.pdf', { text: SHORT, more: LONG, m })).toMatchObject({
    route: { id: 'personal' },
    needsReview: false,
    name: 'Ausflug Musterstadt.pdf',
    renamed: false,
    modelCalls: 2,
  });
  expect(seen).toEqual([
    ['Ausflug Musterstadt.pdf', SHORT],
    ['Ausflug Musterstadt.pdf', LONG],
  ]);
  expect(await go('Ausflug Musterstadt.pdf', { text: '', more: LONG, m })).toMatchObject({ route: { id: 'personal' } }); // empty_text gets the second pass, too
});
test('R16 a name that says nothing is replaced by one from the document, and the model is asked with it', async () => {
  const { m, seen } = asks(n => n.startsWith('Wegzettel'));
  expect(await go('IMG_1234.HEIC', { text: LONG, title: 'Wegzettel Details', m })).toMatchObject({
    route: { id: 'personal' },
    name: 'Wegzettel Details.HEIC',
    renamed: true,
    modelCalls: 3,
  });
  expect(seen.map(s => s[0])).toEqual(['IMG_1234.HEIC', 'Wegzettel Details.HEIC']);
  const still = asks(() => false);
  expect(await go('IMG_1234.HEIC', { text: LONG, title: 'Wegzettel Details', m: still.m })).toMatchObject({
    route: { id: 'images' },
    needsReview: false,
    reason: 'picture:model_uncertain',
    name: 'Wegzettel Details.HEIC',
    renamed: true,
  });
  expect(still.seen).toHaveLength(2); // a picture, but only after the second question
});
test('R16 nothing new to go on: no second question, no new name', async () => {
  for (const o of [
    { more: `${SHORT} x` },
    { title: 'Rechnung Muster' },
    { title: '' },
    { title: new HelperError('helper_failed', 1) },
  ]) {
    const { m, seen } = asks(() => false);
    expect(await go('scan.pdf', { text: SHORT, ...o, m })).toMatchObject({
      needsReview: true,
      reason: 'model_uncertain',
      name: 'scan.pdf',
      renamed: false,
    });
    expect(seen).toHaveLength(1);
  }
  let titled = 0;
  const named = asks(() => false); // a name a person chose is kept, and no title is asked for
  await analyze('/nowhere', 'Ausflug Musterstadt.pdf', null, config, {
    extract: async () => LONG,
    model: named.m,
    thorough: async () => '',
    title: async () => {
      titled++;
      return 'Wegzettel Details';
    },
  });
  expect(titled).toBe(0);
  expect(named.seen).toHaveLength(1);
});
test('R16 only "could not tell" gets a second pass; a sorted file and a definite refusal do not', async () => {
  for (const m of [
    model({ route: 'personal' }),
    (async () => {
      throw new HelperError('helper_failed', 1, 'refusal');
    }) as ModelCall,
  ]) {
    let extra = 0;
    const count = async () => {
      extra++;
      return LONG;
    };
    await analyze('/nowhere', 'scan.pdf', null, config, {
      extract: async () => SHORT,
      model: m,
      thorough: count,
      title: count,
    });
    expect(extra).toBe(0);
  }
});
test('R16 the suggested name never triggers a rule: rules see the original name, and evidence is still required', async () => {
  const text = `Lebenslauf und Rechnung ${LONG}`; // two routes match: a conflict that only a file name could settle
  const { m } = asks(() => false);
  expect(await go('scan.pdf', { text, title: 'Rechnung Wegzettel', m })).toMatchObject({
    route: null,
    reason: 'model_uncertain',
    name: 'Rechnung Wegzettel.pdf',
  });
  expect(
    await go('scan.pdf', {
      text: LONG,
      title: 'Wegzettel Details',
      m: asks(n => n.startsWith('Wegzettel'), 'admin').m,
    }),
  ).toMatchObject({ route: null, reason: 'model_route_unverified:admin' });
});
test('R16 titleName: only words from the text, no path, no extension, no misread capitals', () => {
  expect(titleName('../../Wegzettel/Details', LONG, 'scan.PDF')).toBe('Wegzettel Details.PDF');
  for (const t of [
    'Rechnung Details',
    'Wegzettel Details.exe',
    'Details',
    'Wagen 5',
    '',
    'Wegzettel '.repeat(9),
    'Wegzettel\u202eDetails\u0000',
  ])
    if (t !== 'Wegzettel\u202eDetails\u0000') expect(titleName(t, LONG, 'scan.pdf'), t).toBeNull();
    else expect(titleName(t, LONG, 'scan.pdf')).toBe('Wegzettel Details.pdf');
  expect(titleName('AP STEIN TAFEL', `AP STEIN TAFEL ${LONG}`, 'scan.pdf')).toBeNull();
  expect(titleName('Wegzettel Details', 'Wegzettel Details', 'scan.pdf')).toBeNull();
  for (const n of [
    '70514286K9.jpg',
    '8W35BNDFGH.jpg',
    'IMG_1234.HEIC',
    'Scanned Document 2.pdf',
    'scan.pdf',
    'Bild 12. März 2026.png',
    'WhatsApp Image 2026-03-01 at 12.30.11.jpeg',
    '550e8400-e29b-41d4-a716-446655440000.pdf',
  ])
    expect(saysNothing(n), n).toBe(true);
  for (const n of [
    'Blatt3.pdf',
    'Sheet2.pdf',
    'order-5c20e9d1.pdf',
    'RECHNUNG2026MAI.pdf',
    'CV.pdf',
    'Budget.pdf',
    'Überweisung.pdf',
  ])
    expect(saysNothing(n), n).toBe(false);
});
test('R16 still uncertain with --apply: Needs_Review gets the new name, history says so, undo restores the old one, and a preview promises the same', async () => {
  const sb = await setup(['IMG_1234.pdf', 'IMG_1235.pdf']);
  try {
    const want = ['_Inbox/Needs_Review/Wegzettel Details.pdf', '_Inbox/Needs_Review/Wegzettel Details (2).pdf'];
    const dry = await runOnce(sb.config, opts({ apply: false, model: asks(() => false).m }));
    expect(dry.items.map(i => [i.destination, i.renamed])).toEqual([
      [want[0]!, true],
      [want[1]!, true],
    ]);
    const r = await runOnce(sb.config, opts({ model: asks(() => false).m }));
    expect(r.items.map(i => [i.outcome, i.destination, i.renamed, i.cached])).toEqual([
      ['review', want[0]!, true, true],
      ['review', want[1]!, true, true],
    ]);
    expect((await readdir(sb.review)).sort()).toEqual(['Wegzettel Details (2).pdf', 'Wegzettel Details.pdf']);
    const undone = await undoMoves(
      sb.config,
      await resolveLayout(sb.config),
      stateFiles(sb.config).history,
      { runId: r.runId },
      { apply: true, undoRunId: 'u' },
    );
    expect(undone.map(u => u.status)).toEqual(['restored', 'restored']);
    expect(await inboxFiles(sb)).toEqual(['IMG_1234.pdf', 'IMG_1235.pdf']);
  } finally {
    await sb.cleanup();
  }
});
test('R16 the model goes away during the second pass: the file waits with its old name, and the rest of the run does not ask again', async () => {
  const sb = await setup(['IMG_1.pdf', 'IMG_2.pdf']);
  try {
    let titles = 0;
    const { m, seen } = asks(() => false);
    const r = await runOnce(
      sb.config,
      opts({
        model: m,
        title: async () => {
          titles++;
          throw new HelperError('helper_failed', 4);
        },
      }),
    );
    expect(r.items.map(i => [i.outcome, i.reason])).toEqual([
      ['pending', 'model_busy'],
      ['pending', 'model_busy'],
    ]);
    expect(titles).toBe(1);
    expect(seen).toHaveLength(1);
    expect(await inboxFiles(sb)).toEqual(['IMG_1.pdf', 'IMG_2.pdf']);
  } finally {
    await sb.cleanup();
  }
});
test('R16 the worst-case time for one file includes the second pass (and since round 17 the 30 s for reading examples)', () =>
  expect(oneFileMaxSeconds({ timeoutMs: 60000, classifierRetries: 1 })).toBe(451));
