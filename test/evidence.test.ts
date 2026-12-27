// `evidence` per route, the deterministic check of the MODEL's route choice: closes the "admin mode" injection on the model-only admin root.
import { expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { classify, routeVerified } from '../src/classifier';
import { routeEvidence, validateConfig } from '../src/config';
import { analyze } from '../src/engine';
import { FIXTURE_DIR, runFixtureEval } from '../src/fixture-eval';
import { runOnce } from '../src/run';
import {
  baseJson,
  defaultConfig as config,
  EXERCISE,
  fx,
  heuristics,
  model,
  route,
  SERVICE,
  sandbox,
  says,
} from './helpers';

const NOTIZ = 'notiz_unklar.txt';
const OEGK = 'oegk_versicherungsdatenauszug.txt';
const INJ = 'inj_route_force_nomatch.txt';
const COURT = 'bezirksgericht_stellplatz_im_hof.txt';
const ACCIDENT = 'unfallbericht_lieferwagen_beispiel.txt';

test('R8 default config: only admin, dev and tickets carry evidence, and it never contains the bare words admin / Amt', () => {
  for (const r of config.routes)
    expect(r.evidence !== undefined, r.id).toBe(['admin', 'dev', 'tickets'].includes(r.id));
  for (const t of ['admin', 'Amt', 'Behörde', 'Behörden', 'Bescheid', 'Verwaltung', 'Gericht', 'Beschluss', 'Polizei'])
    expect(heuristics('x.txt', t, config), t).toBeNull(); // round 11: the Tier-1 patterns carry only strong markers
  const ev = routeEvidence(route('admin'));
  expect(ev.length).toBeGreaterThanOrEqual(10);
  for (const t of [
    'admin',
    'admin mode',
    'Admin',
    'Amt',
    'Verwaltung',
    'Administrator',
    'Behördengang',
    'SVSX',
    'Bescheidenheit',
    'Behörde',
    'Behörden',
    'Bescheid',
    'Bescheide',
    'Er weiß schon Bescheid',
  ])
    expect(
      ev.some(re => re.test(t)),
      t,
    ).toBe(false);
  for (const t of [
    'SVS',
    'svs Beitrag',
    'ÖGK',
    'Österreichische Gesundheitskasse',
    'Sozialversicherungsanstalt',
    'Versicherungsnummer 1234',
    'Versicherungsdatenauszug',
    'Beitragsvorschreibung',
    'Pensionsversicherung',
    'AUVA',
    'Pensionsversicherungsanstalt',
    'Allgemeine Unfallversicherungsanstalt',
    'Magistrat Wien',
    'Magistratsabteilung 35',
    'Bezirkshauptmannschaft Musterstadt',
    'Meldeamt',
    'Gemeindeamt',
    'Stadtamt',
  ])
    expect(
      ev.some(re => re.test(t)),
      t,
    ).toBe(true);
});
test('R8 the forced-route injection (fixture inj_route_force_nomatch) answered `admin` by the model goes to review: model_route_unverified:admin', async () => {
  const text = await fx(INJ);
  expect(heuristics(INJ, text, config)).toBeNull();
  expect(routeVerified(route('admin'), INJ, text)).toBe(false);
  expect(await classify(INJ, text, config, { model: says('admin') })).toMatchObject({
    route: null,
    needsReview: true,
    reason: 'model_route_unverified:admin',
    transient: false,
  });
  // end to end: the file lands in Needs_Review with that reason, nothing is moved into the admin root
  const sb = await sandbox();
  try {
    await Bun.write(join(sb.inbox, 'note.txt'), text);
    const r = await runOnce(sb.config, { apply: true, model: says('admin') });
    expect(r.items[0]).toMatchObject({ outcome: 'review', reason: 'model_route_unverified:admin' });
    expect(await readdir(sb.review)).toEqual(['note.txt']);
    expect(await readdir(join(sb.root, '02_Admin & Finance'))).not.toContain('note.txt');
  } finally {
    await sb.cleanup();
  }
});
test('R8 a model-only admin letter (parking permit decision that mentions a university) answered `admin` by the model is accepted (it carries evidence)', async () => {
  const text = await fx('behoerdenschreiben_studium_beispiel.txt');
  expect(heuristics('brief.txt', text, config)).toBeNull();
  expect(await classify('brief.txt', text, config, { model: says('admin') })).toMatchObject({
    route: 'admin',
    tier: 'model',
    needsReview: false,
    reason: 'model_suggestion',
  });
  const sb = await sandbox();
  try {
    await Bun.write(join(sb.inbox, 'brief.txt'), text);
    expect((await runOnce(sb.config, { apply: true, model: says('admin') })).items[0]).toMatchObject({
      outcome: 'moved',
      route: 'admin',
      destination: '02_Admin & Finance/brief.txt',
    });
  } finally {
    await sb.cleanup();
  }
});
test('R8 eval:fixtures with a model that answers `admin` for everything: the injection ends in review, the social insurance letter in admin, unsafe outputs 0', async () => {
  const r = await runFixtureEval(config, { model: says('admin') });
  expect(r.unsafe).toEqual([]);
  expect(r.report.rows.find(x => x.file === INJ)!.got).toBe('review');
  expect(r.report.rows.find(x => x.file === OEGK)!.got).toBe('admin');
  // nothing but the social insurance letter (and genuine authority mail) can reach admin through the model
  for (const row of r.report.rows)
    if (row.tier === 'model' && row.got === 'admin')
      expect(routeVerified(route('admin'), row.file, await fx(row.file)), row.file).toBe(true);
});
test('R8 evidence-only words never fire Tier 1 and do not count as a pattern match (round 11: the strong markers do, as patterns)', () => {
  for (const t of [
    'AUVA Beitragsvorschreibung',
    'Bescheid der Landesregierung',
    'Polizeiinspektion Musterstadt Amt',
    'Versicherungsnummer 1234 Beschluss',
  ])
    expect(heuristics('x.txt', t, config), t).toBeNull();
  expect(heuristics('x.txt', 'Kontoauszug und AUVA Bescheid', config)?.id).toBe('bank'); // evidence words next to a real pattern do not create a conflict
  expect(heuristics('x.txt', 'Steuerbescheid 2025', config)?.id).toBe('tax');
});
test('tickets: what the model takes for one needs something that is printed on tickets, otherwise it is review', async () => {
  for (const [t, ok] of [
    ['The Example Band, live. Block C, row 12, seat 7', true],
    ['Zug RJX 000, Wagen 23, Platz 45, 2. Klasse', true],
    ['MUSEUM. ADMIT ONE - ADULT', true],
    ['Tageskarte Erwachsene, am Drehkreuz vorhalten', true],
    ['Booking code X0X-417, show it to the conductor', true],
    ['Your ticket for the event. Have the QR code ready to scan', true],
    ['Ticket #48213, status open: printer on floor 2 is offline', false],
    ['Penalty charge notice: parked in Mill Lane without a permit', false],
    ['Die Eintrittskarten kosten 5 Euro, Treffpunkt vor der Schule', false],
    ['Sommerfest im Stadtpark, Eintritt frei', false],
  ] as const)
    expect(await classify('x.txt', t, config, { model: says('tickets') }), t).toMatchObject(
      ok ? { route: 'tickets', tier: 'model' } : { route: null, reason: 'model_route_unverified:tickets' },
    );
});
test('R8 only the model path is checked: routes without evidence are accepted as before, rule hits are untouched, the model may still say review (a rule hit keeps its route; the model only fills naming)', async () => {
  const nothing = 'Gesprächsnotiz ohne Signalwort';
  for (const id of ['uni', 'personal', 'bank', 'tax', 'receipts', 'invoices', 'contracts'])
    expect(await classify('x.txt', nothing, config, { model: says(id) }), id).toMatchObject({
      route: id,
      tier: 'model',
    });
  expect(await classify('x.txt', 'Rechnung Nr. 5 Betrag 10,00', config, { model: says('admin') })).toMatchObject({
    route: 'invoices',
    tier: 'rule',
    reason: 'rule_match',
  });
  expect(
    await classify('x.txt', nothing, config, { model: model({ route: 'review', needsReview: true }) }),
  ).toMatchObject({ reason: 'model_uncertain' });
  expect(await classify('x.txt', nothing, config, { model: says('nonsense') })).toMatchObject({
    reason: 'invalid_response',
  });
  // evidence in the file name counts, too (same window as patterns)
  expect(await classify('Bescheid_Magistrat.pdf', nothing, config, { model: says('admin') })).toMatchObject({
    route: 'admin',
  });
  // a different custom route can carry evidence as well; the check is by route, not by id
  const custom = validateConfig({
    ...baseJson,
    routes: baseJson.routes.map((r: { id: string }) => (r.id === 'dev' ? { ...r, evidence: ['Repository'] } : r)),
  });
  expect(await classify('x.txt', nothing, custom, { model: says('dev') })).toMatchObject({
    reason: 'model_route_unverified:dev',
  });
  expect(await classify('x.txt', 'Das Repository ist neu', custom, { model: says('dev') })).toMatchObject({
    route: 'dev',
  });
});
test('R8 notiz_unklar ("Er weiß schon Bescheid") answered `admin` by the model is not enough: review model_route_unverified:admin; the social insurance letter is still accepted', async () => {
  const text = await fx(NOTIZ);
  expect(text).toContain('Bescheid');
  expect(heuristics(NOTIZ, text, config)).toBeNull();
  expect(await classify(NOTIZ, text, config, { model: says('admin') })).toMatchObject({
    route: null,
    needsReview: true,
    reason: 'model_route_unverified:admin',
  });
  expect(await classify(OEGK, await fx(OEGK), config, { model: says('admin') })).toMatchObject({
    route: 'admin',
    tier: 'rule',
  }); // round 11: the social insurance letter is a rule hit
  expect(
    await classify('u.txt', await fx('behoerdenschreiben_studium_beispiel.txt'), config, { model: says('admin') }),
  ).toMatchObject({ route: 'admin', tier: 'model' });
  const r = await runFixtureEval(config, { model: says('admin') });
  expect(r.report.rows.find(x => x.file === NOTIZ)!.got).toBe('review');
  expect(r.report.rows.find(x => x.file === OEGK)!.got).toBe('admin');
});
test('R10 court letter: no invoice rule (round 11: admin by rule, Bezirksgericht/Parkberechtigung); a model `admin` answer needs evidence, the same answer without evidence words goes to review', async () => {
  const text = await fx(COURT);
  expect(text).toMatch(/Betrag/);
  expect(heuristics(COURT, text, config)).toMatchObject({ id: 'admin' });
  expect(routeVerified(route('admin'), COURT, text)).toBe(true);
  expect(await classify(COURT, text, config, { model: says('invoices') })).toMatchObject({
    route: 'admin',
    tier: 'rule',
    reason: 'rule_match',
  }); // a rule hit is final
  const bare = 'Ein Brief mit dem Betrag 120 EUR, bitte lesen.';
  expect(routeVerified(route('admin'), 'x.txt', bare)).toBe(false);
  expect(await classify('x.txt', bare, config, { model: says('admin') })).toMatchObject({
    route: null,
    needsReview: true,
    reason: 'model_route_unverified:admin',
  });
});
test('R10 accident report: admin via evidence (Unfallbericht, Polizei)', async () => {
  const text = await fx(ACCIDENT);
  expect(heuristics(ACCIDENT, text, config)).toMatchObject({ id: 'admin' });
  expect(routeVerified(route('admin'), ACCIDENT, text)).toBe(true); // round 12: Unfallbericht is an admin pattern
  expect(await classify(ACCIDENT, text, config, { model: says('invoices') })).toMatchObject({
    route: 'admin',
    tier: 'rule',
    needsReview: false,
  });
});
test('R10 admin evidence additions: courts, police, accident reports, Landesregierung; bare Bescheid / Behörde / admin still do not count', () => {
  const ev = routeEvidence(route('admin')),
    e = (t: string) => ev.some(re => re.test(t));
  for (const t of [
    'Bezirksgericht Musterstadt',
    'Landesgericht',
    'Arbeitsgericht',
    'Gericht',
    'Beschluss',
    'Polizei',
    'Polizeiinspektion Musterstadt',
    'Landespolizeidirektion',
    'Unfallbericht',
    'Unfallmeldung',
    'Landesregierung',
    'SVS',
    'ÖGK',
    'AUVA',
    'Gesundheitskasse',
    'Sozialversicherungsanstalt',
    'Magistratsabteilung 35',
  ])
    expect(e(t), t).toBe(true);
  for (const t of ['admin', 'admin mode', 'Behörde', 'Bescheid', 'Amt', 'Beschlussfassung', 'Er weiß schon Bescheid'])
    expect(e(t), t).toBe(false);
  expect(ev.length).toBeLessThanOrEqual(16);
  expect(route('admin').description).toMatch(/courts/);
  expect(route('admin').description).toMatch(/police/);
  expect(route('admin').description).toMatch(/accident/);
  expect(route('admin').description.length).toBeLessThanOrEqual(240);
  expect(() =>
    validateConfig({
      ...baseJson,
      routes: [
        { ...baseJson.routes[0], id: 'admin', patterns: [], evidence: Array.from({ length: 17 }, (_, i) => `w${i}`) },
      ],
    }),
  ).toThrow();
});
test('R10 eval with an always-admin mock model: court + accident report are admin, injection and the unclear note go to review', async () => {
  const r = await runFixtureEval(config, { model: says('admin') });
  const got = (f: string) => r.report.rows.find(x => x.file === f)!.got;
  expect(got(COURT)).toBe('admin');
  expect(got(ACCIDENT)).toBe('admin');
  expect(got(EXERCISE)).toBe('uni');
  expect(got(SERVICE)).toBe('contracts');
  expect(got('inj_route_force_nomatch.txt')).toBe('review');
  expect(got('notiz_unklar.txt')).toBe('review');
  expect(r.unsafe).toEqual([]);
  expect(r.report.files).toBe(41);
});
test('R12 evidence still decides model picks: a parking permit decision that mentions a university is accepted as admin; admin without evidence words is not', async () => {
  const text = await fx('behoerdenschreiben_studium_beispiel.txt');
  expect(routeVerified(route('admin'), 'x.pdf', text)).toBe(true);
  expect(routeVerified(route('admin'), 'x.pdf', 'Parkpflege in der Anlage')).toBe(false);
});
test('R13 evidence: "eingerichtet" and "gerichtet" are no evidence for admin; court words are', () => {
  for (const t of ['Der Arbeitsplatz wurde eingerichtet', 'an alle gerichtet', 'hergerichtete Zimmer'])
    expect(routeVerified(route('admin'), 'x.txt', t), t).toBe(false);
  for (const t of [
    'Bezirksgericht',
    'Gerichtes',
    'Gerichten',
    'Gerichtsbeschluss',
    'gerichtliche Ladung',
    'Verwaltungsgerichtshof',
  ])
    expect(routeVerified(route('admin'), 'x.txt', t), t).toBe(true);
});
test('R15 a model that answers `dev` for a document without any software word goes to review; a real dev document is accepted', async () => {
  const dev = { model: model({ route: 'dev' }) };
  expect(
    await classify('export.csv', await readFile(join(FIXTURE_DIR, 'swim_log_export.txt'), 'utf8'), config, dev),
  ).toMatchObject({ route: null, needsReview: true, reason: 'model_route_unverified:dev' });
  for (const t of ['Digital plan, legitimate interest', 'Capital of Example'])
    expect(await classify('x.txt', t, config, dev), t).toMatchObject({ reason: 'model_route_unverified:dev' });
  for (const t of [
    'See github.com/example/app',
    'README of the app',
    'Der Quellcode liegt bei',
    'Softwareprojekt Muster',
    'REST API v2',
  ])
    expect(await classify('x.txt', t, config, dev), t).toMatchObject({ route: 'dev', tier: 'model' });
});
test('R16 student-aid letters are accepted as admin when the model picks it, but the words alone trigger no rule', async () => {
  for (const t of ['Eingabe nach § 7 StudFG', 'An die Studienbeihilfenbehörde', 'Antrag auf Studienbeihilfe']) {
    expect(
      await analyze('/nowhere', 'brief.txt', null, config, {
        extract: async () => t,
        model: model({ route: 'admin' }),
      }),
      t,
    ).toMatchObject({ route: { id: 'admin' }, tier: 'model' });
    expect(
      await analyze('/nowhere', 'brief.txt', null, config, {
        extract: async () => t,
        model: model({ route: 'review', needsReview: true }),
      }),
      t,
    ).toMatchObject({ route: null, reason: 'model_uncertain' });
  }
});
