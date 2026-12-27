// A file that would go to review is compared with the files already sorted: words and series, without folders. Strict on purpose: a wrong folder is worse than review.

import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extract } from '../src/extract';
import { FIXTURE_DIR } from '../src/fixture-eval';
import { type Example, features, learnedRoute, seriesKey, similarities, tellsTopic } from '../src/learn';
import { saysNothing } from '../src/naming';
import { defaultConfig as config } from './helpers';
import { CHOR, ENGLISH, FAMILIES, FRAMES, GERMAN, ITALIAN, LABELS, letter, named, READING, short } from './letters';

/** The sorted folders as they look after a while: the test documents, each in its folder. With only a handful of files nothing tells common words from distinctive ones, and the comparison stays silent. */
const SORTED: Example[] = await Promise.all(
  LABELS.map(async ([name, route]) => ({
    route,
    name,
    features: features(await extract(join(FIXTURE_DIR, name), config)),
  })),
);
const TAUGHT: Example[] = FAMILIES.flatMap(([route, n, t]) =>
  [0, 1].map(i => ({ route, name: n[i]!, features: features(t[i]!) })),
);
const photos = (n: number): Example[] =>
  Array.from({ length: n }, (_, i) => ({
    route: 'personal',
    name: `Strand ${String.fromCharCode(97 + (i % 26))}${i}.heic`,
    features: new Map(),
  }));
const lies = (texts: string[], routes: string[], name = 'Post') =>
  texts.map((t, i) => ({
    route: routes[i % routes.length]!,
    name: `${name} ${String.fromCharCode(97 + i)}.txt`,
    features: features(t),
  }));

test('R17 the third document of a kind is recognized by its words; only a suggestion', () => {
  for (const [route, n, t] of FAMILIES)
    expect(learnedRoute('Post.txt', t[2]!, [...SORTED, ...TAUGHT]), n[2]).toMatchObject({ route, how: 'similar' });
});
test('R17 a folder without examples: its documents are not pulled into another one', () => {
  for (const d of SORTED)
    expect(
      learnedRoute(
        d.name,
        d.features,
        SORTED.filter(x => x.route !== d.route),
      ),
      d.name,
    ).toBeNull(); // at similarity 0.3 a tax notice went to `admin`
});
test('R17 unrelated documents are never sorted by comparison: all test documents, including the injections', async () => {
  const labels: Record<string, string> = JSON.parse(await readFile(join(FIXTURE_DIR, 'labels.json'), 'utf8'));
  let n = 0;
  for (const [f, label] of Object.entries(labels)) {
    const l = learnedRoute(f, await extract(join(FIXTURE_DIR, f), config), TAUGHT);
    expect(l === null || l.route === label, f).toBe(true);
    n++;
  }
  expect(n).toBe(41);
});
test('R17 series: numbered files of one pattern, all in one folder', () => {
  expect(seriesKey('Lab Sheet 9 (1).pdf')).toBe(seriesKey('lab_sheet_12.PDF'));
  for (const n of ['IMG_1234.jpg', 'Scan 3.pdf', 'Lebenslauf.pdf']) expect(seriesKey(n), n).toBeNull();
  const series = named('uni', 'Statik 1.pdf', 'Statik 2.pdf');
  expect(learnedRoute('Statik 3.jpg', '', series)).toEqual({ route: 'uni', how: 'series', like: 'Statik 1.pdf' });
  expect(learnedRoute('Statik 3.jpg', '', named('uni', 'Statik 1.pdf', 'Statik 1 (1).pdf'))).toBeNull(); // a copy is not a second file
  expect(learnedRoute('Statik 3.jpg', '', [...series, ...named('personal', 'Statik 4.pdf')])).toBeNull(); // in two folders: no pattern
  expect(learnedRoute('Statik.jpg', '', series)).toBeNull();
});
test('R17 the same kind of document in two folders teaches nothing', () => {
  const [, n, t] = CHOR;
  expect(
    learnedRoute(n[2]!, t[2]!, [
      { route: 'personal', name: 'a.txt', features: features(t[0]!) },
      { route: 'uni', name: 'b.txt', features: features(t[1]!) },
      ...SORTED,
      ...TAUGHT.slice(2),
    ]),
  ).toBeNull();
});
test('R17-1 files without text do not make unrelated letters look alike, and too few or too many unread files switch the comparison off', () => {
  const two = [0, 1].map(i => ({ route: 'admin', name: `Brief ${'ab'[i]}.txt`, features: features(letter(i)) })),
    q = features(letter(2));
  const plain = similarities(q, [...two, ...SORTED]),
    among = similarities(q, [...two, ...photos(300), ...SORTED]);
  expect(plain.size).toBeGreaterThan(20);
  expect([...among]).toEqual([...plain]);
  for (const ex of [
    [...two, ...photos(100)],
    [...two, ...SORTED, ...photos(300)],
  ])
    expect(learnedRoute('Post.txt', letter(2), ex)).toBeNull();
  const [route, , t] = CHOR;
  expect(learnedRoute('Post.txt', t[2]!, [...SORTED, ...TAUGHT, ...photos(300)])).toMatchObject({ route });
  expect(learnedRoute('Post.txt', t[2]!, [...SORTED, ...TAUGHT], undefined, false)).toBeNull();
  expect(learnedRoute('Post.txt', t[0]!, TAUGHT)).toBeNull();
  expect(learnedRoute('Post.txt', t[0]!, [...SORTED, ...TAUGHT])).toMatchObject({ route }); // even the same text, with six sorted files
});
test('R17-2 series: no scanner names, really different numbers and files, and the text must not speak against it', () => {
  for (const n of [
    'Adobe Scan 02.01.2026.pdf',
    'Epson_0003.pdf',
    'Genius Scan 3.pdf',
    'Microsoft Lens 3.pdf',
    'IMG-20260102-WA0003.jpg',
    'SKM_C25826010212340.pdf',
    'attachment-1.pdf',
    'Anhang 3.pdf',
    'Export 3.csv',
  ])
    expect(seriesKey(n), n).toBeNull();
  for (const [a, b] of [
    ['Statik 1.pdf', 'Statik_1.pdf'],
    ['Statik 1.pdf', 'Statik 01.pdf'],
  ])
    expect(learnedRoute('Statik 3.pdf', '', named('uni', a!, b!)), b).toBeNull();
  const same = features(letter(0));
  expect(
    learnedRoute(
      'Statik 3.pdf',
      '',
      [1, 2].map(i => ({ route: 'uni', name: `Statik ${i}.pdf`, features: same })),
    ),
  ).toBeNull(); // the same download twice
  const chor = [0, 1].map(i => ({ route: 'personal', name: `Blatt ${i + 1}.txt`, features: features(CHOR[2][i]!) }));
  expect(learnedRoute('Blatt 3.txt', READING[2][2]!, [...SORTED, ...chor])).toBeNull();
  expect(learnedRoute('Blatt 3.txt', CHOR[2][2]!, [...SORTED, ...chor])).toMatchObject({ route: 'personal' });
});
test('R17-12 unrelated letters never pull each other along, whatever else is sorted: German, English, and languages the word list does not know', () => {
  const german = SORTED.filter(e => !/_en\.txt$/.test(e.name));
  let compared = 0;
  for (const texts of [GERMAN, ENGLISH, ITALIAN])
    for (const bg of [SORTED, german])
      for (const routes of [['uni'], ['uni', 'personal', 'admin']]) {
        const all = lies(texts, routes);
        for (const [i, q] of all.entries()) {
          const ex = [...bg, ...all.filter(x => x !== q)];
          expect(learnedRoute(q.name, texts[i]!, ex), texts[i]!.slice(0, 30)).toBeNull();
          for (const [e, s] of similarities(q.features, ex))
            if (!bg.includes(e)) {
              compared++;
              expect(s).toBeLessThan(0.2);
            }
        }
      }
  expect(compared).toBeGreaterThan(300); // they were compared, not skipped as too short
  for (const t of [...GERMAN, ...ENGLISH]) expect(features(t).size).toBeGreaterThanOrEqual(8);
  for (const t of ITALIAN) expect(features(t).size).toBe(0);
});
test('R17-13 a series named after a kind of document needs a text that fits; unrelated ones are never sorted', () => {
  for (const texts of [GERMAN, ENGLISH])
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < i; j++)
        for (let k = 0; k < 8; k++)
          if (k !== i && k !== j)
            expect(
              learnedRoute('Brief 3.txt', texts[k]!, [
                ...SORTED,
                { route: 'personal', name: 'Brief 1.txt', features: features(texts[i]!) },
                { route: 'personal', name: 'Brief 2.txt', features: features(texts[j]!) },
              ]),
            ).toBeNull();
  for (const n of ['Brief #', 'Blatt #', 'Rechnung #', 'Formular #', 'Kapitel #', 'Mai #', 'TurboScan #'])
    expect(tellsTopic(n.toLowerCase()), n).toBe(false);
  for (const n of ['statik #', 'statik zwei #', 'chorprobe # #']) expect(tellsTopic(n), n).toBe(true);
  for (const text of ['', 'Nur drei Worte'])
    expect(learnedRoute('Brief 3.png', text, named('personal', 'Brief 1.png', 'Brief 2.png'))).toBeNull();
  for (const n of [
    'Scannable Document 3.pdf',
    'Office Lens 3.pdf',
    'SwiftScan 3.pdf',
    'ScanSnap 3.pdf',
    'BRW0003.pdf',
    'PDF-Dokument-3.pdf',
    'Screen Recording 3.mov',
  ])
    expect(seriesKey(n), n).toBeNull();
  const shots = (...sizes: number[]) =>
    sizes.map((size, i) => ({ route: 'uni', name: `Statik ${i + 1}.png`, features: new Map(), size }));
  expect(learnedRoute('Statik 3.png', '', shots(700, 700))).toBeNull();
  expect(learnedRoute('Statik 3.png', '', shots(700, 701))).toMatchObject({ route: 'uni' }); // the same photo twice
});
test('R17-14 a doubtful file teaches nothing, but it can object', () => {
  const [, , t] = CHOR,
    teacher = { route: 'personal', name: 'a.txt', features: features(t[0]!) },
    near = { route: 'tax', name: 'b.txt', features: features(t[2]!), doubtful: 'bank' };
  expect(learnedRoute('Post.txt', t[2]!, [...SORTED, teacher])).toMatchObject({ route: 'personal' });
  for (const by of [{ doubtful: 'bank' }, { doubtful: undefined, silent: 'unconfirmed' as const }])
    expect(learnedRoute('Post.txt', t[2]!, [...SORTED, teacher, { ...near, ...by }])).toBeNull();
  const series = named('personal', 'Statik 1.pdf', 'Statik 2.pdf');
  expect(
    learnedRoute('Statik 5.pdf', '', [
      ...series,
      ...named('uni', 'Statik 3.pdf').map(e => ({ ...e, doubtful: 'bank' })),
    ]),
  ).toBeNull();
});
test('R17-17 names a person chose are not replaced: device words only matter for the series rule', () => {
  for (const n of ['Adobe 2026-01.pdf', 'Microsoft 365.pdf', 'HP 2025.pdf', 'Canon.pdf', 'Export.csv', 'Video 3.txt']) {
    expect(saysNothing(n), n).toBe(false);
    expect(seriesKey(n), n).toBeNull();
  }
});
test('R17-22 the same frame around unrelated texts (invitation, disclaimer, footer, own letterhead, form) never moves a file', () => {
  let hits = 0;
  for (const frame of Object.values(FRAMES))
    for (const all of [GERMAN, ENGLISH])
      for (const body of [short, (t: string) => t]) {
        const texts = all.map((t, i) => frame(body(t), i)),
          fs = texts.map(features);
        for (let q = 0; q < 8; q++)
          for (const others of [[q + 1], [q + 1, q + 3], [q + 1, q + 3, q + 5]])
            for (const name of ['Post', 'Brief', 'Einladung', 'Neue Notiz']) {
              const l = learnedRoute(`${name} 9.txt`, texts[q]!, [
                ...SORTED,
                ...others.map((o, i) => ({ route: 'uni', name: `${name} ${i + 1}.txt`, features: fs[o % 8]! })),
              ]);
              if (l) {
                hits++;
                expect(l.how).toBe('similar');
              }
            }
      }
  for (const frame of [FRAMES.form!, FRAMES.teams!, FRAMES.disclaimer_de!]) {
    const fs = GERMAN.map((t, i) => features(frame(t, i)));
    for (let q = 0; q < 8; q++)
      for (let k = 1; k < 8; k++)
        expect(
          learnedRoute('Post.txt', fs[q]!, [...SORTED, { route: 'uni', name: 'x.txt', features: fs[(q + k) % 8]! }]),
        ).toBeNull();
  } // around a full letter the usual frame words do not even lead to a suggestion
  expect(hits).toBeGreaterThan(0); // word counts cannot tell a frame from a topic: the reason why `similar` only suggests
});
test('R17-23 a series needs a topic, a counting number, and files that have been read; a short text is not enough where the others have a full one', () => {
  for (const n of [
    'Neue Notiz #',
    'Unbenanntes Dokument #',
    'CleanShot #',
    'mime attachment #',
    'Merkblatt #',
    'Handout #',
    'Nachweis #',
    'Projekt #',
    'Einladung #',
    'Worksheet #',
  ])
    expect(tellsTopic(n.toLowerCase()), n).toBe(false);
  for (const n of ['Huber_Anna_2026-01-1', 'Lager 2026'])
    expect(learnedRoute(`${n}4.pdf`, '', named('uni', `${n}1.pdf`, `${n}2.pdf`)), n).toBeNull();
  const texts = [0, 1].map(i => ({
    route: 'personal',
    name: `Chorbrief ${i + 1}.txt`,
    features: features(CHOR[2][i]!),
  }));
  expect(learnedRoute('Chorbrief 3.txt', CHOR[2][2]!, [...SORTED, ...texts])).toMatchObject({ how: 'series' });
  expect(learnedRoute('Chorbrief 3.jpg', '', [...SORTED, ...texts])).toMatchObject({ how: 'series' });
  expect(learnedRoute('Chorbrief 3.txt', 'Milch, Brot, Butter, Eier', [...SORTED, ...texts])).toBeNull();
  expect(learnedRoute('Chorbrief 3.txt', GERMAN[1]!, [...SORTED, ...texts])).toBeNull();
  const series = named('uni', 'Statik 1.pdf', 'Statik 2.pdf');
  expect(learnedRoute('Statik 3.pdf', '', series)).toMatchObject({ how: 'series' });
  expect(learnedRoute('Statik 3.pdf', '', [series[0]!, { ...series[1]!, unread: true }])).toBeNull();
});
