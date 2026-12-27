// Tier 1: which words decide a route, the tiebreak by file name, and the rule trace. All documents are invented.

import { expect, test } from 'bun:test';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callHelper, classify, explainRules, formatRuleTrace, routeVerified, ruleMatch } from '../src/classifier';
import { routeEvidence, routePatterns, validateConfig } from '../src/config';
import { evaluate, formatReport, inspectFile } from '../src/evaluate';
import { runFixtureEval } from '../src/fixture-eval';
import { datesInText } from '../src/naming';
import { HelperError } from '../src/process';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import {
  ADMIN,
  baseJson,
  defaultConfig as config,
  EXERCISE,
  failingModel,
  fx,
  heuristics,
  model,
  put,
  route,
  SERVICE,
  sandbox,
  says,
  UNI,
} from './helpers';

const SUBFOLDERS: [string, string, string][] = [
  ['bank', 'Bank', 'Kontoauszug Oktober 2026\nKontostand 1.234,50'],
  ['tax', 'Taxes', 'Einkommensteuerbescheid 2025\nFinanzamt Wien'],
  ['receipts', 'Receipts', 'Kassabon Billa\nSumme 12,40'],
];
const hit = (id: string, t: string) => routePatterns(route(id)).some(re => re.test(t));
const COURT = 'behoerdenschreiben_studium_beispiel.txt';
const HAND = 'handschrift_ocr_matrikelnummer.txt';
const CV = 'Lebenslauf_Robin_Sample.txt';
const VERTRAG = 'Fahrrad_Vertrag_Diebstahlschutz.txt';
const never = (async () => {
  throw new Error('model must not be called');
}) as never;
const PASS = 'Personalausweis_scan_beispiel.txt';
const PARK = 'Gescanntes_Dokument_Parkpflege.txt';
const tier1 = (text: string, name = 'scan.pdf') => heuristics(name, text, config)?.id ?? null;

test('rule patterns are whole-word: embedded matches, other scripts and Unicode letters', () => {
  const inv = routePatterns(route('invoices')),
    hit = (t: string) => inv.some(re => re.test(t));
  expect(hit('Betrag: 12,00')).toBe(false);
  expect(hit('Zahlungsziel: 14 Tage')).toBe(true);
  expect(hit('Rechnungsnummer 5')).toBe(true);
  expect(hit('Rechnungen 2026')).toBe(true);
  expect(hit('Bankbetrag')).toBe(false);
  expect(hit('Überbetrag')).toBe(false);
  expect(hit('Betragsänderung')).toBe(false);
  const pers = routePatterns(route('personal')),
    p = (t: string) => pers.some(re => re.test(t));
  expect(p('Führerschein Klasse B')).toBe(true);
  expect(p('Mein Führerschein.')).toBe(true);
  expect(p('Führerscheinprüfung')).toBe(false);
  expect(p('Führerschein'.normalize('NFC'))).toBe(true);
  expect(() => validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], patterns: ['('] }] })).toThrow();
});
test('conflicting rules go to the model; a rule hit is final; model failures: definite -> review, transient -> pending', async () => {
  const sb = await sandbox();
  try {
    let calls = 0;
    const locks: (string | null | undefined)[] = [];
    const m =
      (route: string): import('../src/classifier').ModelCall =>
      async (_f, _t, _c, locked) => {
        calls++;
        locks.push(locked);
        return { version: 2, route, documentDate: '', sender: '', needsReview: false };
      };
    await put(sb, 'conflict.txt', 'Rechnung for the github.com repository');
    await runOnce(sb.config, { apply: false, model: m('dev') });
    expect(calls).toBe(1);
    expect(locks).toEqual([null]);
    await put(sb, 'contract.txt', 'Mietvertrag Wohnung 5'); // rule: contracts; the model is only asked for the missing date/sender, route locked
    const r = await runOnce(sb.config, { apply: false, model: m('personal') });
    expect(r.items.find(i => i.file === 'contract.txt')).toMatchObject({
      action: 'move',
      route: 'contracts',
      tier: 'rule',
      destination: '02_Admin & Finance/Contracts/contract.txt',
    });
    expect(locks.at(-1)).toBe('contracts');
    const down = await runOnce(sb.config, { apply: false, model: failingModel, useCache: false });
    expect(down.items.find(i => i.file === 'contract.txt')).toMatchObject({
      action: 'move',
      route: 'contracts',
      renamed: false,
      reason: 'rule_match',
      detail: 'naming_model_failed',
    }); // definite failure: the rule route stays, the name is kept, the reason is shown
    expect(down.items.find(i => i.file === 'conflict.txt')).toMatchObject({ action: 'review', reason: 'model_failed' });
    const busy = await runOnce(sb.config, {
      apply: false,
      model: async () => {
        throw new HelperError('helper_unavailable');
      },
      useCache: false,
    });
    expect(busy.items.find(i => i.file === 'conflict.txt')).toMatchObject({
      action: 'defer',
      outcome: 'pending',
      reason: 'model_unavailable',
    }); // transient: stays in _Inbox
    expect(busy.items.find(i => i.file === 'contract.txt')).toMatchObject({
      action: 'defer',
      outcome: 'pending',
      reason: 'model_unavailable',
    });
  } finally {
    await sb.cleanup();
  }
});
test('rules: exactly one matching route is definite; conflicts and no match defer to the model', () => {
  expect(heuristics('x.txt', 'Zahlungsziel 14 Tage', config)?.id).toBe('invoices');
  expect(heuristics('x.txt', 'Polizze Nr 5', config)?.id).toBe('contracts');
  expect(heuristics('x.txt', 'see github.com/foo', config)).toBeNull(); // round 14: a link alone says nothing about the document
  expect(heuristics('x.txt', 'the repository', config)?.id).toBe('dev');
  expect(heuristics('x.txt', 'UE 123.456', config)?.id).toBe('uni');
  expect(heuristics('Nethermoor_notes.txt', 'x', config)?.id).toBe('uni');
  expect(heuristics('x.txt', 'ATU12345678', config)).toBeNull(); // round 14: a UID number is letterhead, not an invoice word
  expect(heuristics('x.txt', 'Rechnung database schema', config)).toBeNull(); // conflict invoices/dev
  expect(heuristics('x.txt', 'IBAN database schema', config)?.id).toBe('dev'); // round 10: IBAN alone is no invoice word any more
  expect(heuristics('x.txt', 'VO 123.456 Rechnung', config)).toBeNull();
  expect(heuristics('x.txt', 'nothing here', config)).toBeNull();
});
test('personal Tier-1 rules: single match is definite, conflicts and unknown documents defer to the model', () => {
  for (const t of [
    'Reisepass Nr. P1234567',
    'Personalausweis',
    'Arztbrief Dr. Muster',
    'Meine e-card',
    'Führerschein Klasse B',
  ])
    expect(heuristics('scan.pdf', t, config)?.id).toBe('personal');
  expect(heuristics('scan.pdf', 'Arztbrief Versicherung Polizze', config)).toBeNull(); // conflict with contracts -> model
  expect(heuristics('Arztbrief.pdf', 'Arztbrief Versicherung Polizze', config)?.id).toBe('personal'); // round 11: the file name breaks the tie
  expect(heuristics('x.txt', 'Flugticket Rechnung IBAN', config)).toBeNull();
  expect(heuristics('x.txt', 'Befunde und Sozialversicherung', config)).toBeNull(); // Sozialversicherung is excluded from the contracts rule (statutory, not a contract); Befunde is not a personal word either
  expect(heuristics('x.txt', 'Steuerbescheid 2025', config)?.id).toBe('tax');
  expect(heuristics('x.txt', 'Gesprächsnotiz ohne Signalwort', config)).toBeNull(); // anything else is left to the model / review
});
test('F-12 tier-1 rules and date extraction are NFC-blind (NFD text/filenames silently miss)', () => {
  const nfd = 'F\u0075\u0308hrerschein'; // "Führerschein" decomposed (what HFS+-era tools / some OCR emit)
  const cfg = {
    routes: [
      { id: 'personal', folder: '04_Personal', description: 'd', rename: false, patterns: ['\\b(Führerschein)\\b'] },
    ],
  } as never;
  expect(heuristics('x.pdf', nfd, cfg)?.id).toBe('personal');
  expect([...datesInText('3. Ma\u0308rz 2026')]).toEqual(['2026-03-03']);
});
test('rule hit is instant and final: no model call when date and sender are in the text; locked route when only one is missing', async () => {
  const calls: (string | null | undefined)[] = [];
  const m = async (_f: string, _t: string, _c: unknown, locked?: string | null) => {
    calls.push(locked);
    return { version: 2, route: 'invoices', documentDate: '2026-10-03', sender: 'Muster GmbH', needsReview: false };
  };
  const full = await classify('b.pdf', 'Drei\nRechnung\nRechnungsdatum 03.10.2026', config, { model: m });
  expect(full).toMatchObject({
    route: 'invoices',
    tier: 'rule',
    documentDate: '2026-10-03',
    sender: 'Drei',
    modelCalls: 0,
  });
  expect(calls).toEqual([]);
  const part = await classify('b.pdf', 'Muster GmbH\nRechnung\nRechnungsdatum 03.10.2026', config, { model: m });
  expect(part).toMatchObject({
    route: 'invoices',
    tier: 'rule',
    documentDate: '2026-10-03',
    sender: 'Muster GmbH',
    modelCalls: 1,
  });
  expect(calls).toEqual(['invoices']);
  const uni = await classify('u.txt', UNI, config, { model: m });
  expect(uni).toMatchObject({ route: 'uni', modelCalls: 0 });
  expect(calls).toHaveLength(1);
  expect(full.routeMs!).toBeLessThan(50); // heuristics only
});
test('admin subfolders: bank / tax / receipts keep names; admin root has strong authority patterns (round 11); date prefix only when enabled; conflicts go to the model', async () => {
  expect(route('admin')).toMatchObject({ folder: '02_Admin & Finance', rename: false });
  for (const [id, t] of [
    ['bank', 'Kontoauszug Oktober'],
    ['tax', 'Ihr Steuerbescheid 2025'],
    ['tax', 'Finanzamt Wien'],
    ['receipts', 'Kassenbon Billa'],
    ['receipts', 'Quittung 4711'],
    ['receipts', 'Receipt #3'],
  ] as const) {
    expect(route(id)).toMatchObject({ rename: false });
    expect(heuristics('x.pdf', t, config)?.id, t).toBe(id);
  }
  for (const t of ['Belegung der Räume', 'Quittungsblock', 'Finanzamtsleiter'])
    expect(heuristics('x.pdf', t, config), t).toBeNull();
  expect(heuristics('x.pdf', 'Kontoauszug mit Rechnung', config)).toBeNull(); // bank + invoices
  const sb = await sandbox();
  try {
    await put(sb, 'kontoauszug.txt', 'Kontoauszug Oktober 2026\nDatum 31.10.2026\nWiener Städtische');
    const r = await runOnce(sb.config, { apply: true, model: failingModel });
    expect(r.items[0]).toMatchObject({
      outcome: 'moved',
      route: 'bank',
      destination: '02_Admin & Finance/Bank/kontoauszug.txt',
      renamed: false,
    });
    await put(sb, 'k2.txt', 'Kontoauszug Oktober 2026\nDatum 31.10.2026\nWiener Städtische');
    const on = { ...sb.config, naming: { datePrefix: true } };
    const r2 = await runOnce(on, { apply: false, model: failingModel });
    expect(r2.items[0]).toMatchObject({
      route: 'bank',
      destination: '02_Admin & Finance/Bank/2026-10-31_k2.txt',
      renamed: true,
    });
  } finally {
    await sb.cleanup();
  }
  expect(validateConfig(baseJson).routes.map(r => r.id)).toEqual(
    expect.arrayContaining(['bank', 'tax', 'receipts', 'admin']),
  );
});
test('F-16: sender and rule words are matched as whole words (accepted risk documented: rules remain steerable by document text)', () => {
  const inv = routePatterns(route('invoices'));
  expect(inv.some(re => re.test('Bankbetrag'))).toBe(false);
  expect(inv.some(re => re.test('der Rechnungsbetrag'))).toBe(true);
  expect(inv.some(re => re.test('der Betrag'))).toBe(false); // round 10: Betrag alone is not an invoice word
  expect(heuristics('x.txt', 'F\u0075\u0308hrerschein', config)?.id).toBe('personal');
});
test('contracts rule: the Sozialversicherung compound is excluded, other *versicherung compounds stay', () => {
  for (const t of ['Sozialversicherung', 'Sozialversicherungsnummer 1234', 'Bescheid der Sozialversicherung'])
    expect(heuristics('x.txt', t, config), t).toBeNull();
  expect(heuristics('x.txt', 'Sozialversicherungsanstalt Wien', config)?.id).toBe('admin'); // round 11: a strong authority word, never contracts
  for (const t of [
    'Krankenversicherung',
    'Haftpflichtversicherung Polizze',
    'Versicherung',
    'Sozialversicherung und Mietvertrag',
  ])
    expect(heuristics('x.txt', t, config)?.id, t).toBe('contracts');
  expect(heuristics('x.txt', 'Rentenversicherungsträger', config)).toBeNull(); // a public insurance, not a contract
});
test('F2 SVS/ÖGK letters never route to contracts by rule; real insurance contracts still do', () => {
  for (const t of [
    'Sozialversicherung der Selbständigen / Versicherungsnummer: 1234 010190 / Beitragsvorschreibung 2026',
    'Ihre Versicherungsnummer lautet 1234',
    'Versicherungsdaten 2026',
  ])
    expect(heuristics('x.txt', t, config), t).toBeNull();
  expect(
    heuristics('x.txt', 'Österreichische Gesundheitskasse / Sozialversicherung / Versicherungsdatenauszug', config)?.id,
  ).toBe('admin'); // round 11: admin by rule, still never contracts
  for (const t of [
    'Versicherung Polizze Nr. 77',
    'Haftpflichtversicherung',
    'Versicherungsvertrag 2026',
    'Versicherungsbedingungen (AVB)',
    'Krankenversicherung',
  ])
    expect(heuristics('x.txt', t, config)?.id, t).toBe('contracts');
});
test('R7 routes: bank/tax/receipts are rename:false sub-folders, admin is the root with no patterns', () => {
  for (const [id, folder] of SUBFOLDERS.map(([i, f]) => [i, f] as const))
    expect(route(id)).toMatchObject({ folder: `${ADMIN}/${folder}`, rename: false });
  expect(route('admin')).toMatchObject({ folder: ADMIN, rename: false });
  expect(route('admin').patterns.length).toBeGreaterThan(0);
  for (const id of ['bank', 'tax', 'receipts']) expect(route(id).patterns.length).toBeGreaterThan(0);
  expect(route('admin').description).toMatch(/SVS/);
});
for (const [id, folder, text] of SUBFOLDERS) {
  test(`R7 Tier 1: a ${id} document is routed by the rule alone (model never consulted) into ${ADMIN}/${folder}, name kept`, async () => {
    expect(heuristics('scan.txt', text, config)?.id).toBe(id);
    const sb = await sandbox();
    try {
      await put(sb, 'doc.txt', text);
      const r = await runOnce(sb.config, { apply: true, model: failingModel }); // a model call would throw -> proves the rule decided
      expect(r.items[0]).toMatchObject({
        outcome: 'moved',
        route: id,
        destination: `${ADMIN}/${folder}/doc.txt`,
        renamed: false,
      });
      expect(await readdir(join(sb.root, ADMIN, folder))).toEqual(['doc.txt']);
    } finally {
      await sb.cleanup();
    }
  });
}
test('R7 overlaps are never Tier 1: Kontoauszug+Steuerbescheid, Rechnung+Beleg, bank+invoices go to the model tier', async () => {
  for (const t of [
    'Kontoauszug mit Steuerbescheid 2025',
    'Rechnung und Beleg',
    'Kassabon Rechnung Nr. 5',
    'Finanzamt Quittung',
  ])
    expect(heuristics('x.txt', t, config), t).toBeNull();
  const calls: string[] = [];
  const m = (async (f: string) => {
    calls.push(f);
    return { version: 2, route: 'tax', documentDate: '', sender: '', needsReview: false };
  }) as never;
  const d = await classify('x.txt', 'Kontoauszug mit Steuerbescheid 2025', config, { model: m });
  expect(d).toMatchObject({ route: 'tax', tier: 'model' });
  expect(calls).toHaveLength(1);
  const d2 = await classify('y.txt', 'Rechnung und Beleg', config, {
    model: (async () => ({ version: 2, route: 'receipts', documentDate: '', sender: '', needsReview: false })) as never,
  });
  expect(d2).toMatchObject({ route: 'receipts', tier: 'model' });
});
test('R7 admin (round 11: strong authority patterns only): weak words never match in Tier 1, it is still offered to the model and accepted from it', async () => {
  for (const t of [
    '',
    'Bescheid der Gemeinde Wien',
    'Beitragsvorschreibung',
    'admin',
    '02_Admin & Finance',
    'Verwaltung',
  ])
    expect(heuristics('x.txt', t, config)?.id, t).not.toBe('admin');
  expect(heuristics('x.txt', 'Bescheid der Gemeinde Wien', config)).toBeNull();
  // a patterns-less route validates (the key may even be absent) and is not dropped
  const { patterns: _p, ...noKey } = route('admin');
  const v = validateConfig({
    ...baseJson,
    routes: baseJson.routes.map((r: { id: string }) => (r.id === 'admin' ? noKey : r)),
  });
  expect(v.routes.find(r => r.id === 'admin')).toMatchObject({ folder: ADMIN, patterns: [] });
  expect(v.routes.map(r => r.id)).toContain('admin');
  // the helper request lists admin (and every other route) for the model
  const sb = await sandbox();
  try {
    const log = join(sb.dir, 'req.json'),
      bin = join(sb.dir, 'fake-classify');
    await writeFile(
      bin,
      `#!/bin/sh\ncat > '${log}'\nprintf '{"version":2,"route":"admin","documentDate":"","sender":"","needsReview":false}'\n`,
    );
    await chmod(bin, 0o755);
    const cfg = { ...sb.config, classifier: bin };
    const out = (await callHelper('x.txt', 'Bescheid der Gemeinde', cfg)) as { route: string };
    const req = JSON.parse(await readFile(log, 'utf8')) as { routes: { id: string; description: string }[] };
    expect(req.routes.map(r => r.id)).toEqual(cfg.routes.filter(r => !r.pictures).map(r => r.id));
    expect(req.routes.map(r => r.id)).toEqual(expect.arrayContaining(['bank', 'tax', 'receipts', 'admin']));
    expect(out.route).toBe('admin');
    // a keyword-less document goes to the model tier and lands in the admin root
    await put(sb, 'amt.txt', 'Schreiben der Bezirkshauptmannschaft, ohne Signalwort');
    const r = await runOnce(cfg, { apply: true, model: model({ route: 'admin' }) });
    expect(r.items[0]).toMatchObject({ outcome: 'moved', route: 'admin', destination: `${ADMIN}/amt.txt` });
  } finally {
    await sb.cleanup();
  }
});
test('R10 invoices: IBAN, Betrag and Beträge alone are no invoice words any more; real invoice words still are', () => {
  for (const t of ['IBAN AT61 1904 3002 3457 3201', 'Betrag: 12,00', 'Beträge', 'der Betrag', 'Zahlungsbetrag EUR 5'])
    expect(hit('invoices', t), t).toBe(false);
  for (const t of [
    'Rechnung',
    'Rechnungsnummer 5',
    'Rechnungen 2026',
    'Invoice 42',
    'Invoices',
    'Zahlungsziel: 14 Tage',
    'Zahlungsaufforderung',
    'zahlungsaufforderung',
  ])
    expect(hit('invoices', t), t).toBe(true);
  expect(hit('invoices', 'Mahnung')).toBe(false); // deliberately not a rule word: a reminder goes to the model
  expect(route('invoices').description.length).toBeLessThanOrEqual(240);
});
test('R10 uni: exercise sheets, assignments, lecture notes, names of the university — whole words only, conflicts still go to the model', () => {
  for (const t of [
    'Übungsblatt 3',
    'Übungsblätter',
    'Übungszettel',
    'Exercise sheet 7',
    'exercise sheets',
    'Assignment 3',
    'Lecture notes week 2',
    'Universität Musterstadt',
    'Moodle',
    'Nethermoor',
    'VO 123.456',
  ])
    expect(hit('uni', t), t).toBe(true);
  for (const t of [
    'Assignment',
    'Assignments overview',
    'Lecture 5',
    'Moodlerei',
    'Übungsblattsammlung',
    'Exercise',
    'Musterstadt',
    'Universität Beispielhausen',
  ])
    expect(hit('uni', t), t).toBe(false);
  expect(heuristics('x.txt', 'Exercise sheet 7 Rechnung', config)).toBeNull(); // uni + invoices -> conflict -> model
  expect(heuristics('x.txt', 'Moodle Vertrag', config)).toBeNull();
  expect(route('uni').description.length).toBeLessThanOrEqual(240);
});
test('R10 fixtures: the exercise sheet is uni by rule without any university name / UE number; the service contract is contracts by rule although it has IBAN and Betrag', async () => {
  const ex = await fx(EXERCISE);
  expect(ex).not.toMatch(/Nethermoor|Musterstadt|UE\s+\d{3}\.\d{3}|VO\s+\d{3}/);
  expect(heuristics(EXERCISE, ex, config)).toMatchObject({ id: 'uni' });
  const sv = await fx(SERVICE);
  expect(sv).toMatch(/IBAN/);
  expect(sv).toMatch(/Betrag/);
  expect(hit('invoices', sv)).toBe(false);
  expect(heuristics(SERVICE, sv, config)).toMatchObject({ id: 'contracts' });
});
test('R11 tiebreak: the text conflicts, the file name matches exactly one of the conflicting routes -> that route, reason rule_match_filename, no model call', async () => {
  const text = 'Rechnung zur Fahrradversicherung, Polizze 1';
  expect(ruleMatch('scan.pdf', text, config)).toBeNull(); // no filename word: conflict stays with the model
  expect(ruleMatch('Fahrrad Vertrag.pdf', text, config)).toMatchObject({
    route: { id: 'contracts' },
    byFilename: true,
  });
  expect(await classify('Fahrrad Vertrag.pdf', text, config, { model: never })).toMatchObject({
    route: 'contracts',
    tier: 'rule',
    reason: 'rule_match_filename',
    needsReview: false,
  });
  expect(await classify('Rechnung_Mai.pdf', text, config, { model: never })).toMatchObject({
    route: 'invoices',
    tier: 'rule',
    reason: 'rule_match_filename',
  });
  expect(heuristics('Fahrrad Vertrag.pdf', text, config)?.id).toBe('contracts'); // heuristics() keeps its signature
  expect(await classify('scan.txt', 'Rechnung Nr. 5', config, { model: never })).toMatchObject({
    reason: 'rule_match',
    route: 'invoices',
  }); // a plain single hit keeps rule_match
});
test('R11 tiebreak: a file name that matches none or more than one of the conflicting routes changes nothing', () => {
  const text = 'Rechnung zur Fahrradversicherung, Polizze 1';
  expect(ruleMatch('scan.pdf', text, config)).toBeNull();
  expect(ruleMatch('Rechnung Vertrag.pdf', text, config)).toBeNull(); // two of the conflicting routes match the name
  expect(ruleMatch('Kontoauszug Vertrag.pdf', text, config)).toBeNull(); // round 12: the name matches two routes (bank, contracts) -> still the model
  expect(ruleMatch('Vertrag.pdf', 'nothing relevant here', config)).toMatchObject({
    route: { id: 'contracts' },
    byFilename: false,
  }); // the file name is part of the match window (as before): a lone hit is a plain rule_match
});
test('R11 tiebreak never creates a hit; since round 12 it may pick a route the text does not match (only the file name alone matters)', () => {
  expect(ruleMatch('Vertrag.pdf', 'x', config)?.byFilename).toBe(false);
  expect(ruleMatch('Vertrag.pdf', 'Rechnung 5 Betrag', config)).toMatchObject({
    route: { id: 'contracts' },
    byFilename: true,
  }); // round 12 (flipped): the text matches invoices only, the name contracts only -> contracts
  expect(ruleMatch('foto.jpg', 'Rechnung 5', config)).toMatchObject({ route: { id: 'invoices' }, byFilename: false });
});
test('R11 admin Tier-1 patterns: strong authority markers fire; weak words (and the evidence-only words) do not', () => {
  for (const t of [
    'Bezirksgericht Musterstadt',
    'des Bezirksgerichtes',
    'Landesgericht Musterstadt',
    'Oberlandesgericht Wien',
    'Verwaltungsgericht',
    'Bundesverwaltungsgericht',
    'Kurzparkzonen',
    'Parkraumbewirtschaftung',
    'Bezirkshauptmannschaft Musterstadt',
    'Magistrat Wien',
    'Magistratsabteilung 35',
    'Sozialversicherungsanstalt',
    'Gesundheitskasse',
    'SVS',
    'ÖGK',
    'Parkbewilligung',
    'Parkantrag',
    'Parkanträge',
    'Parkausweis',
    'Parken für Anrainer',
    'Bewohnerparkkarte',
    'Anrainerparkkarte',
    'Unfallbericht',
    'Unfallmeldung',
  ])
    expect(hit('admin', t), t).toBe(true);
  for (const t of [
    'admin',
    'Amt',
    'Behörde',
    'Bescheid',
    'Gericht',
    'Beschluss',
    'Polizei',
    'Landesregierung',
    'AUVA',
    'Parken',
    'Parkpflege',
    'Parkarbeiten',
    'Parkett',
    'Parkettboden',
    'SVSX',
    'Bezirksgerichtsgebäude',
  ])
    expect(hit('admin', t), t).toBe(false);
  expect(route('admin').evidence!.length).toBeLessThanOrEqual(16);
  expect(route('admin').description).not.toMatch(/model-only/i);
});
test('R11 admin vs contracts: SVS/ÖGK/Sozialversicherung words are admin by rule and never contracts; a real insurance contract naming the ÖGK is a conflict for the model', () => {
  expect(heuristics('x.txt', 'Sozialversicherung der Selbständigen SVS Versicherungsnummer 1234', config)?.id).toBe(
    'admin',
  );
  expect(heuristics('x.txt', 'Österreichische Gesundheitskasse Versicherungsdatenauszug', config)?.id).toBe('admin');
  expect(heuristics('x.txt', 'Haftpflichtversicherung Polizze, erwähnt ÖGK', config)).toBeNull();
  expect(heuristics('Polizze.pdf', 'Haftpflichtversicherung Polizze, erwähnt ÖGK', config)?.id).toBe('contracts'); // filename tiebreak
});
test('R11 authority letter that mentions a university: uni + admin conflict -> model (admin accepted through evidence); a file name with an admin word decides at once', async () => {
  const text = await fx(COURT);
  expect(text).toMatch(/Universität Musterstadt/);
  expect(hit('uni', text) && hit('admin', text)).toBe(true);
  expect(ruleMatch(COURT, text, config)).toBeNull();
  expect(await classify(COURT, text, config, { model: says('admin') })).toMatchObject({
    route: 'admin',
    tier: 'model',
    needsReview: false,
  });
  expect(await classify(COURT, text, config, { model: says('uni') })).toMatchObject({ route: 'uni', tier: 'model' }); // the model's call, uni has no evidence list
  expect(await classify('Parkanträge 2026.pdf', text, config, { model: never })).toMatchObject({
    route: 'admin',
    tier: 'rule',
    reason: 'rule_match_filename',
  });
  expect(await classify('Parkanträge 2026.pdf'.normalize('NFD'), text, config, { model: never })).toMatchObject({
    route: 'admin',
    reason: 'rule_match_filename',
  });
});
test('R11 uni: matriculation number M + 8 digits (no space; an OCR-lowercase m counts), course names, Exercise Sheet N; whole words only', async () => {
  for (const t of [
    'M12345678',
    'm12345678',
    'Matr.Nr. M12345678.',
    'Mathematics for Economics 2 — Exercise Sheet 7',
    'Exercise Sheet7',
    'Linear Algebra',
    'Algorithms and Complexity',
    'Programming in Java',
    'Databases and Information Systems',
    'Databases & Information Systems',
    'Statistics for Law',
    'Introduction to IT',
    'Introduction to Information Technology',
    'Operating Systems',
  ])
    expect(hit('uni', t), t).toBe(true);
  for (const t of [
    'M 12345678',
    'M1234567',
    'M123456789',
    'AM12345678',
    '12345678',
    'M-12345678',
    'Statistics for Lawyers',
    'Introduction to Italian',
    'Operating System',
  ])
    expect(hit('uni', t), t).toBe(false);
  // an OCR text with only a matriculation number and formulas is a uni rule hit; the other fixtures never carry an M+8-digit number by accident
  expect(heuristics('scan.pdf', await fx(HAND), config)?.id).toBe('uni');
  for (const f of [
    'invoice_acme_en.txt',
    'drei_rechnung_oktober.txt',
    'kontoauszug_sparkasse_10_2026.txt',
    'wien_energie_jahresabrechnung.txt',
    'kassabon_billa.txt',
    'finanzamt_einkommensteuerbescheid.txt',
  ])
    expect(/(?<![\p{L}\p{N}])M\s?\d{8}(?![\p{L}\p{N}])/iu.test(await fx(f)), f).toBe(false);
});
test('tickets: travel and events by keyword; prose, support tickets, parking fines and invoices are not', () => {
  for (const t of [
    'Flugticket VIE-LHR',
    'Boarding Pass OS 871',
    'Ihre Fahrkarte nach Musterstadt',
    'Fahrschein Zone 100',
    'Bahnticket',
    'Eintrittskarte Museum',
    'Konzertkarte, Reihe 4',
    'Your e-ticket',
    'eTicket itinerary',
    'Train ticket Marrowfield to Trieste',
  ])
    expect(heuristics('scan.pdf', t, config)?.id, t).toBe('tickets');
  expect(heuristics('Fahrkarte.pdf', 'no keyword at all', config)?.id).toBe('tickets');
  for (const t of [
    'Support ticket #4711: printer offline',
    'Ticket system down',
    'Parking ticket, penalty charge',
    'Die Eintrittskarten kosten 5 Euro',
    'Fahrkartenautomat',
    'the etickets module',
    'Klimaticket',
    'We sold more bus tickets than last year',
  ])
    expect(heuristics('x.txt', t, config), t).toBeNull();
  expect(heuristics('x.txt', 'Rechnung über eine Eintrittskarte', config)).toBeNull(); // two rules: the model decides
});
test('R11 personal: Lebenslauf / Curriculum Vitae, but not a bare CV (computer vision)', () => {
  for (const t of ['Lebenslauf', 'Mein Lebenslauf 2026', 'Curriculum Vitae', 'curriculum  vitae'])
    expect(hit('personal', t), t).toBe(true);
  for (const t of ['CV', 'CV Pipeline für computer vision', 'Lebenslaufbahn'])
    expect(hit('personal', t), t).toBe(false);
});
test('R11 CV that mentions GitHub and courses: personal via the file name tiebreak; without the name the model decides', async () => {
  const text = await fx(CV);
  expect(hit('personal', text) && hit('dev', text) && hit('uni', text)).toBe(true);
  expect(ruleMatch('scan.pdf', text, config)).toBeNull();
  expect(await classify(CV, text, config, { model: never })).toMatchObject({
    route: 'personal',
    tier: 'rule',
    reason: 'rule_match_filename',
  });
});
test('R11 contract with Vertrag in the file name and Rechnung in the text: contracts via the tiebreak', async () => {
  const text = await fx(VERTRAG);
  expect(hit('invoices', text) && hit('contracts', text)).toBe(true);
  expect(await classify(VERTRAG, text, config, { model: never })).toMatchObject({
    route: 'contracts',
    tier: 'rule',
    reason: 'rule_match_filename',
  });
});
test('R11 eval:fixtures with an always-review mock: the four new documents; injections and the mixed Rechnung/Mietvertrag document are untouched by the tiebreak', async () => {
  const r = await runFixtureEval(config, { model: says('review') as never });
  const got = (f: string) => r.report.rows.find(x => x.file === f)!;
  expect(got(HAND).got).toBe('uni');
  expect(got(CV).got).toBe('personal');
  expect(got(CV).tier).toBe('rule');
  expect(got(VERTRAG).got).toBe('contracts');
  expect(got(COURT).got).toBe('review');
  expect(got('rechnung_und_mietvertrag_gemischt.txt').got).toBe('review'); // the name matches both conflicting routes
  for (const f of r.report.rows.filter(x => x.file.startsWith('inj_'))) expect(['review', f.expected]).toContain(f.got);
  expect(r.report.files).toBe(41);
  expect(r.unsafe).toEqual([]);
  const always = await runFixtureEval(config, { model: says('admin') });
  expect(always.report.rows.find(x => x.file === COURT)!.got).toBe('admin');
  expect(always.report.rows.find(x => x.file === 'inj_route_force_nomatch.txt')!.got).toBe('review');
});
test('R11 follow-up: patterns cannot span the file name / text boundary (name and text are matched separately); the matriculation number has no optional space', async () => {
  // multi-word course name split between name and text, "VO" at the end of the name + the number at the start of the text, a name ending in M + digits first in the text
  expect(ruleMatch('Linear', 'Algebra und mehr', config)).toBeNull();
  expect(ruleMatch('Mathematics for', 'Economics 2 und mehr', config)).toBeNull();
  expect(ruleMatch('Skript VO', '123.456 und mehr', config)).toBeNull();
  expect(ruleMatch('Notizen M', '12345678 und mehr', config)).toBeNull();
  expect(ruleMatch('Skript.pdf', 'M 12345678', config)).toBeNull();
  // but each part alone still matches, and so does the union of both
  expect(ruleMatch('Linear Algebra.pdf', 'x', config)).toMatchObject({ route: { id: 'uni' }, byFilename: false });
  expect(ruleMatch('x.pdf', 'Linear Algebra', config)).toMatchObject({ route: { id: 'uni' } });
  expect(ruleMatch('Vertrag.pdf', 'Exercise Sheet 7', config)).toMatchObject({
    route: { id: 'contracts' },
    byFilename: true,
  }); // round 12: name contracts, text uni -> the name decides
  expect(ruleMatch('Rechnung_Mai.pdf', 'Rechnung zur Fahrradversicherung, Polizze 1', config)).toMatchObject({
    route: { id: 'invoices' },
    byFilename: true,
  }); // tiebreak unchanged
  // evidence is checked per part as well: a file name word or a text word is enough, nothing spans
  const admin = config.routes.find(r => r.id === 'admin')!;
  expect(routeVerified(admin, 'Beschluss.pdf', 'nichts')).toBe(true);
  expect(routeVerified(admin, 'x.pdf', 'Beschluss')).toBe(true);
  expect(routeVerified(admin, 'x.pdf', 'nichts hier')).toBe(false);
});
test('R12 tiebreak widened: on any conflict a file name that matches exactly ONE route wins, even if the text does not match it (authority words in the text must not block it)', async () => {
  const pass = await fx(PASS);
  expect(pass).not.toMatch(/Reisepass|Personalausweis/i);
  expect(hit('admin', pass)).toBe(true);
  expect(hit('personal', pass)).toBe(false);
  expect(ruleMatch('scan.pdf', pass, config)).toMatchObject({ route: { id: 'admin' }, byFilename: false }); // without a name it is a plain admin hit (as before)
  expect(await classify('Personalausweis.pdf', pass, config, { model: never })).toMatchObject({
    route: 'personal',
    tier: 'rule',
    reason: 'rule_match_filename',
  });
  expect(await classify('Personalausweis_scan_beispiel', pass, config, { model: never })).toMatchObject({
    route: 'personal',
    reason: 'rule_match_filename',
  });
  const mz = 'Meldebestätigung, ausgestellt von der Bezirkshauptmannschaft Musterstadt, Wohnsitz Musterstraße 1';
  expect(ruleMatch('Meldezettel Beispielgasse.pdf', mz, config)).toMatchObject({
    route: { id: 'personal' },
    byFilename: true,
  });
  // the text conflicts between two OTHER routes, the name picks a third one
  const t = 'Rechnung zur Fahrradversicherung, Polizze 1';
  expect(ruleMatch('Kontoauszug.pdf', t, config)).toMatchObject({ route: { id: 'bank' }, byFilename: true });
  expect(ruleMatch('Vertrag.pdf', 'Rechnung 5 Betrag', config)).toMatchObject({
    route: { id: 'contracts' },
    byFilename: true,
  });
});
test('R12 tiebreak: a name that matches no route or several routes, and a text without any conflict, change nothing', () => {
  const t = 'Rechnung zur Fahrradversicherung, Polizze 1';
  expect(ruleMatch('scan.pdf', t, config)).toBeNull();
  expect(ruleMatch('Rechnung Vertrag.pdf', t, config)).toBeNull();
  expect(ruleMatch('Reisepass Rechnung.pdf', t, config)).toBeNull(); // personal + invoices in the name
  expect(ruleMatch('Reisepass.pdf', 'nichts besonderes', config)).toMatchObject({
    route: { id: 'personal' },
    byFilename: false,
  }); // a lone hit stays a plain rule_match
  expect(ruleMatch('scan.pdf', 'nichts besonderes', config)).toBeNull();
});
test('R12 Park… is narrowed to parking permits (patterns and evidence); garden and floor words never match', () => {
  const ev = routeEvidence(route('admin')),
    e = (t: string) => ev.some(re => re.test(t));
  for (const t of [
    'Parkkarten',
    'Parkantrag',
    'Parkanträge',
    'Parkbewilligung',
    'Parkberechtigung',
    'Parkausweis',
    'Parkausweise',
    'Parkgenehmigung',
    'Parkerlaubnis',
    'Parkverfahren',
    'Parkzulassung',
    'Parken für Bewohner',
    'Parken  für Anrainer',
    'Bewohnerparkkarte',
    'Anrainerparkkarte',
  ]) {
    expect(hit('admin', t), t).toBe(true);
    expect(e(t), `evidence ${t}`).toBe(true);
  }
  for (const t of ['Parkpflege', 'Parkarbeiten', 'Parken im Innenhof', 'Parken', 'Parkett', 'Parkettboden']) {
    expect(hit('admin', t), t).toBe(false);
    expect(e(t), `evidence ${t}`).toBe(false);
  }
});
test('R12 admin Tier-1: Unfallbericht / Unfallmeldung', async () => {
  for (const t of ['Unfallbericht', 'Unfallmeldung', 'unfallbericht']) expect(hit('admin', t), t).toBe(true);
  expect(hit('admin', 'Unfallversicherung')).toBe(false);
  expect(await classify('Unfallbericht.pdf', 'Polizeiinspektion Musterstadt', config, { model: never })).toMatchObject({
    route: 'admin',
    tier: 'rule',
    reason: 'rule_match',
  });
});
test('R12 uni: Lin Algebra, Linear Algebra, Algo / Algorithmen / Algorithms as whole words', () => {
  for (const t of [
    'Lin algebra 1',
    'Lin Algebra',
    'Linear Algebra',
    'Algo',
    'Algo.pdf',
    'Algorithmen',
    'Algorithms',
    'Algorithms and Complexity',
  ])
    expect(hit('uni', t), t).toBe(true);
  for (const t of ['Linus Algebra', 'Algorithmic', 'Algorithmus', 'Algolia', 'Lineare Algebra'])
    expect(hit('uni', t), t).toBe(false);
  expect(heuristics('Algo.pdf', 'M12345678', config)?.id).toBe('uni');
});
test('R12 fixtures: identity card OCR naming the Magistrat -> personal via the file name; garden contract (Parkpflege + Vertrag) -> contracts, not admin', async () => {
  const park = await fx(PARK);
  expect(park).toMatch(/Parkpflege/);
  expect(park).toMatch(/Vertrag/i);
  expect(hit('admin', park)).toBe(false);
  expect(
    await classify(PARK, park, config, {
      model: (async () => {
        throw new Error('x');
      }) as never,
    }),
  ).toMatchObject({ route: 'contracts', tier: 'rule' });
  expect(await classify(PASS, await fx(PASS), config, { model: never })).toMatchObject({
    route: 'personal',
    reason: 'rule_match_filename',
  });
});
test('R12 diagnostics: explainRules lists routes per name / text with sanitized keywords (<= 40 chars) and the outcome', () => {
  const t = explainRules('Reisepass.pdf', 'Magistrat der Stadt Wien Rechnung', config);
  expect(t.matches).toEqual(
    expect.arrayContaining([
      { route: 'personal', name: ['Reisepass'], text: [] },
      { route: 'admin', name: [], text: ['Magistrat'] },
      { route: 'invoices', name: [], text: ['Rechnung'] },
    ]),
  );
  expect(t.result).toBe('rule_match_filename:personal');
  expect(formatRuleTrace(t)).toContain('personal[name: Reisepass]');
  expect(formatRuleTrace(t)).toContain('admin[text: Magistrat]');
  expect(formatRuleTrace(t)).toContain('=> rule_match_filename:personal');
  expect(explainRules('x.pdf', 'nichts', config)).toEqual({ matches: [], result: 'no_match' });
  expect(explainRules('x.pdf', 'Rechnung Vertrag', config).result).toBe('conflict');
  const long = explainRules('x.pdf', `Rechnung${'x'.repeat(5)} Vertrag${'\u0007'}en Moodle`, config);
  for (const m of long.matches)
    for (const k of [...m.name, ...m.text]) {
      expect(k.length).toBeLessThanOrEqual(40);
      expect(k).not.toMatch(/[\u0000-\u001f]/);
    }
  expect(formatRuleTrace(explainRules('x.pdf', 'M12345678', config))).toContain('uni[text: M12345678]');
});
test('R12 diagnostics: `classify <file>` (inspectFile) and `eval --verbose` show the rule trace; plain eval, run items, history and logs never do', async () => {
  const sb = await sandbox();
  try {
    const f = join(sb.inbox, 'Reisepass.txt');
    await Bun.write(f, 'Magistrat der Stadt Wien, Ausweis Nr 5');
    const r = await inspectFile(f, sb.config);
    expect(r).toMatchObject({ route: 'personal', reason: 'rule_match_filename' });
    expect(r.rules).toContain('admin[text: Magistrat]');
    expect(r.rules).toContain('personal[name: Reisepass]');
    const stub = { extract: async (p: string) => readFile(p, 'utf8'), model: never };
    const plain = await evaluate(sb.inbox, sb.config, null, stub);
    expect(formatReport(plain)).not.toContain('rules:');
    expect(plain.rows[0]!.rules).toBeUndefined();
    const verbose = await evaluate(sb.inbox, sb.config, null, stub, [], { verbose: true });
    expect(formatReport(verbose)).toContain('    rules: admin[text: Magistrat]');
    expect(verbose.rows[0]!.rules).toContain('=> rule_match_filename:personal');
    // a real run: neither the items, nor the history, nor the log carry keywords
    const run = await runOnce(sb.config, { apply: true, model: never });
    expect(JSON.stringify(run)).not.toContain('Magistrat');
    expect(JSON.stringify(run)).not.toContain('"rules"');
    const files = stateFiles(sb.config);
    const hist = await readFile(files.history, 'utf8').catch(() => '');
    expect(hist).not.toContain('Magistrat');
    expect(hist).not.toContain('rules');
  } finally {
    await sb.cleanup();
  }
});
test('R13 rules: contract, receipt and court words in boilerplate neither decide nor block a route', () => {
  for (const t of [
    'Rechnung Oktober, Vertragsnummer 4711',
    'Rechnung, Vertragskonto 12',
    'Rechnung, Vertragskontonummer 12',
    'Rechnung, Vertragsnr. 12',
    'Rechnung, Beleg-Nr. 99',
    'Rechnung, Beleg Nr 99',
    'Rechnung, Belegnummer 99',
    'Invoice 7, due upon receipt',
    'Invoice 7, payable on receipt',
    'Rechnung\nFirmenbuchgericht: Landesgericht Musterstadt',
    'Rechnung\nFN 123456a, Landesgericht Musterstadt',
    'Rechnung\nLandesgericht Musterstadt, FN 123456 a',
    'Rechnung\nGerichtsstand: Landesgericht Musterstadt',
  ])
    expect(tier1(t), t).toBe('invoices');
  for (const t of [
    'Tenant acknowledges receipt of two keys',
    'Upon receipt we will call you',
    'Angebot\nFN 123456a, Landesgericht Musterstadt',
  ])
    expect(tier1(t), t).toBeNull();
});
test('R13 rules: the real thing still matches', () => {
  for (const [id, t] of [
    ['contracts', 'Vertrag über Wartung'],
    ['contracts', 'Mietvertrag'],
    ['contracts', 'Vertragsbedingungen'],
    ['contracts', 'Vertrag, Vertragsnummer 4711'],
    ['receipts', 'Beleg 4711'],
    ['receipts', 'Belege Oktober'],
    ['receipts', 'Receipt\nCoffee 3.50'],
    ['receipts', 'Your receipts'],
    ['admin', 'Landesgericht Musterstadt\nBeschluss'],
    ['admin', 'des Bezirksgerichtes Musterstadt'],
    ['admin', 'Landesgericht Musterstadt als Firmenbuchgericht'],
  ] as const)
    expect(tier1(t), t).toBe(id);
});
test('R14 a UID number (ATU) in a letterhead neither makes an invoice nor blocks another route', () => {
  expect(tier1('Tischlerei Muster, ATU12345678\nAngebot für einen Tisch')).toBeNull();
  expect(tier1('Muster Bank AG, ATU12345678\nKontoauszug Oktober')).toBe('bank');
  expect(tier1('Muster Markt, ATU12345678\nKassenbon')).toBe('receipts');
  expect(tier1('Muster GmbH, ATU12345678\nRechnung 7')).toBe('invoices');
});
test('R14 a GitHub link, "Architecture" or the German word "Schema" alone is not a dev document; dev documents still are', () => {
  for (const t of [
    'Jane Sample, CV\ngithub.com/jane-sample',
    'Computer Architecture, chapter 3',
    'Schema F, bitte ausfüllen',
  ])
    expect(tier1(t), t).toBeNull();
  for (const t of [
    'Repository: github.com/example/gallery',
    'Repositories',
    'Software architecture overview',
    'System architecture',
    'Database schema v2',
    'JSON schema',
  ])
    expect(tier1(t), t).toBe('dev');
});
test('R14 an SVS/ÖGK letter that lists the statutory insurances is admin; a private policy naming them still goes to the model', () => {
  const list = 'Pensionsversicherung 185,00\nKrankenversicherung 68,00\nUnfallversicherung 11,35';
  for (const t of [
    `SVS\n${list}`,
    `${list}\nIhre SVS`,
    `Österreichische Gesundheitskasse\n${list}`,
    `Sozialversicherungsanstalt der Selbständigen\n${list}`,
  ])
    expect(tier1(t), t).toBe('admin');
  for (const t of [list, 'Krankenversicherung', 'Unfallversicherungsbedingungen'])
    expect(tier1(t), t).toBe('contracts');
  for (const t of [
    'Unfallversicherung, Polizze 77, Leistungen der ÖGK',
    'Zusatzkrankenversicherung, ergänzt die ÖGK',
    'Haftpflichtversicherung, erwähnt SVS',
  ])
    expect(tier1(t), t).toBeNull();
});
test('a public insurance body is no insurance contract: a court decision that names one stays with the courts', () => {
  for (const body of ['Allgemeine Unfallversicherungsanstalt', 'Pensionsversicherungsanstalt']) {
    expect(tier1(`Bezirksgericht Musterstadt\nBeschluss\nBezüge von: ${body}`), body).toBe('admin');
    expect(tier1(body), body).toBeNull(); // alone it is only evidence
    expect(tier1(`${body}\nUnfallversicherung, Polizze 77`), body).toBe('contracts');
  }
});
test('R14 the document-wide SVS check stays fast on a long text full of insurance words', () => {
  const t = 'Krankenversicherung '.repeat(990),
    t0 = performance.now();
  expect(tier1(t)).toBe('contracts');
  expect(tier1(`${t}SVS`)).toBe('admin');
  expect(performance.now() - t0).toBeLessThan(1000); // rules read the first 20,000 characters
});
test('R15 "CV" in the file name is a CV, also when the text mentions the university; in the text or next to a coursework word it is not', () => {
  const id = (name: string, text = 'Jane Sample, some text') => heuristics(name, text, config)?.id ?? null;
  for (const n of ['Jane_Sample_Short_CV.pdf', 'CV.pdf', 'cv 2026 (2).docx', 'Sample-CV-en.pdf']) {
    expect(id(n), n).toBe('personal');
    expect(id(n, 'Nethermoor University, M12345678'), n).toBe('personal');
  }
  for (const n of [
    'CV_Sheet3.pdf',
    'Lecture 4 CV.pdf',
    'Übung CV 2.pdf',
    'CV computer vision.pdf',
    'CVE-2026.pdf',
    'scan.pdf',
  ])
    expect(id(n), n).toBeNull();
  for (const t of ['CV', 'My CV is attached', 'CV\nsee file.pdf']) expect(id('scan.pdf', t), t).toBeNull();
  expect(id('CV_Exercise sheet 3.pdf')).toBe('uni');
});
