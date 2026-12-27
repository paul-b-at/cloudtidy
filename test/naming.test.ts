// Dates, senders and target names from the text of a document.

import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { classify } from '../src/classifier';
import { safeName } from '../src/config';
import { runFixtureEval } from '../src/fixture-eval';
import { readHistory } from '../src/history';
import {
  datesInText,
  extractNaming,
  isDocWord,
  knownSenderMatches,
  labelledDate,
  sanitizeStem,
  senderCharsOk,
  targetName,
  validatedDate,
  validatedSender,
} from '../src/naming';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import { defaultConfig as config, fx, knownSenderIn, put, reviewModel, route, sandbox } from './helpers';

const inv = {
  filename: 'scan0042.pdf',
  text: 'Drei Rechnung vom 03.10.2026',
  route: route('invoices'),
  documentDate: '2026-10-03',
  sender: 'Drei',
};
const sender = (text: string, id = 'invoices') => extractNaming(text, route(id), config).sender;

for (const name of ['../evil.pdf', '.hidden.pdf', 'x/y.pdf', 'x\\y.pdf', 'x\u0000.pdf', 'x:evil.pdf', ' foo.pdf'])
  test(`reject unsafe filename ${JSON.stringify(name)}`, () => expect(safeName(name)).toBe(false));
test('allow Unicode filename', () => expect(safeName('ÖGK Rechnung.pdf')).toBe(true));
test('dates: DE/EN formats found in text', () => {
  const d = datesInText(
    'Rechnungsdatum: 03.10.2026, fällig 17. Oktober 2026, issued October 20, 2026, 5 Nov 2026, ISO 2026-12-01, 25/12/2026, 3.4.26',
  );
  for (const x of ['2026-10-03', '2026-10-17', '2026-10-20', '2026-11-05', '2026-12-01', '2026-12-25', '2026-04-03'])
    expect(d.has(x)).toBe(true);
});
test('dates: ambiguous slash dates and impossible dates are not accepted', () => {
  expect(datesInText('03/10/2026').size).toBe(0);
  expect(datesInText('31.02.2026 and 99.99.2026').size).toBe(0);
});
test('validatedDate requires the date to be in the text', () => {
  expect(validatedDate('2026-10-03', 'Datum 03.10.2026')).toBe('2026-10-03');
  expect(validatedDate('2026-10-04', 'Datum 03.10.2026')).toBeNull();
  expect(validatedDate('03.10.2026', 'Datum 03.10.2026')).toBeNull();
  expect(validatedDate(null, 'x')).toBeNull();
});
test('validatedSender requires verbatim presence and sanitizes', () => {
  expect(validatedSender('Drei', 'Hutchison Drei Austria\nRechnung')).toBe('Drei');
  expect(validatedSender('A1 Telekom Austria AG', 'A1  Telekom Austria AG, Lassallestraße')).toBe('A1-Telekom-Austria');
  expect(validatedSender('Magenta', 'Drei Rechnung')).toBeNull();
  expect(validatedSender('Dre', 'Drei Rechnung')).toBeNull(); // not word-bounded
  for (const bad of ['../../etc', 'a/b', 'x\u0000y', 'Drei; rm -rf', ''])
    expect(validatedSender(bad, `${bad} Drei`)).toBeNull();
});
test('naming: invoice with validated date + sender is standardized', () =>
  expect(targetName(inv, config)).toEqual({
    name: '2026-10-03_Drei-Invoice.pdf',
    renamed: true,
    reason: 'naming_validated',
  }));
test('naming: contract uses the Vertrag doctype', () =>
  expect(targetName({ ...inv, route: route('contracts'), filename: 'x.PDF' }, config).name).toBe(
    '2026-10-03_Drei-Contract.PDF',
  ));
test('naming fallback: invented date keeps the original name', () =>
  expect(targetName({ ...inv, documentDate: '2026-10-05' }, config)).toMatchObject({
    name: 'scan0042.pdf',
    renamed: false,
    reason: 'naming_date_unverified',
  }));
test('naming fallback: invented sender keeps the original name', () =>
  expect(targetName({ ...inv, sender: 'Magenta' }, config)).toMatchObject({
    name: 'scan0042.pdf',
    renamed: false,
    reason: 'naming_sender_unverified',
  }));
test('naming fallback: missing date/sender keeps the original name', () => {
  expect(targetName({ ...inv, documentDate: null }, config).renamed).toBe(false);
  expect(targetName({ ...inv, sender: null }, config).renamed).toBe(false);
});
for (const id of ['uni', 'dev', 'personal'])
  test(`naming: ${id} always keeps the original name`, () =>
    expect(targetName({ ...inv, route: route(id) }, config).name).toBe('scan0042.pdf'));
test('naming: date-prefix option is off by default and only affects 04_Personal and its tickets', () => {
  const on = { ...config, naming: { datePrefix: true } };
  expect(targetName({ ...inv, route: route('personal') }, config).renamed).toBe(false);
  expect(targetName({ ...inv, route: route('personal'), filename: 'Reisepass Scan.pdf' }, on).name).toBe(
    '2026-10-03_Reisepass Scan.pdf',
  );
  expect(targetName({ ...inv, route: route('personal'), filename: '2026-01-01_x.pdf' }, on).renamed).toBe(false);
  expect(targetName({ ...inv, route: route('tickets'), filename: 'e-ticket.pdf' }, on).name).toBe(
    '2026-10-03_e-ticket.pdf',
  );
  expect(targetName({ ...inv, route: route('uni') }, on).name).toBe('scan0042.pdf');
  expect(targetName({ ...inv, route: route('dev') }, on).name).toBe('scan0042.pdf');
});
test('naming: extension is always the original one; odd extensions are not renamed', () => {
  expect(targetName({ ...inv, filename: 'scan.pdf' }, config).name.endsWith('.pdf')).toBe(true);
  expect(targetName({ ...inv, filename: 'scan.p d f' }, config).renamed).toBe(false);
});
test('sanitizeStem: NFC, no separators/control chars, length cap', () => {
  expect(sanitizeStem('Cafe\u0301/\u0007x:y~')).toBe('Café-x-y-');
  expect(sanitizeStem('x'.repeat(500)).length).toBe(120);
  expect(sanitizeStem('...')).toBe('Dokument');
});
test('invoice: deterministic date+sender need no model; for missing fields only validated model values are used', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'scan1.txt', 'Hutchison Drei Austria\nRechnung Nr. 4711\nRechnungsdatum 03.10.2026\nIBAN AT12 3456');
    await put(sb, 'scan2.txt', 'Rechnung\nzahlbar innerhalb von 14 Tagen'); // no date, no sender in the text: model is asked, but its values are not in the text
    const calls: (string | null | undefined)[] = [];
    const m: import('../src/classifier').ModelCall = async (f, _t, _c, locked) => {
      calls.push(f);
      calls.push(locked);
      return { version: 2, route: 'invoices', needsReview: false, documentDate: '2026-11-11', sender: 'Drei' };
    };
    const r = await runOnce(sb.config, { apply: true, model: m });
    expect(r.counts.moved).toBe(2);
    expect(calls).toEqual(['scan2.txt', 'invoices']); // scan1 never reached the model; scan2's call had the route locked
    expect((await readdir(join(sb.root, '02_Admin & Finance', 'Invoices'))).sort()).toEqual([
      '2026-10-03_Drei-Invoice.txt',
      'scan2.txt',
    ]);
    const h = await readHistory(stateFiles(sb.config).history);
    expect(h.filter(x => x.type === 'move' && x.renamed)).toHaveLength(1);
  } finally {
    await sb.cleanup();
  }
});
test('F-13 sanitizeStem must not cut a surrogate pair in half', () => {
  const s = sanitizeStem(`a${'😀'.repeat(80)}`, 100);
  expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(s)).toBe(false); // today: ends with a lone high surrogate -> U+FFFD in the on-disk name
});
test('F-14 safeName rejects bidi overrides, zero-width and C1 control characters', () => {
  for (const bad of [
    'Rechnung\u202Efdp.exe',
    'a\u200Bb.pdf',
    'a\u0085b.pdf',
    'a\u2028b.pdf',
    'a\ufeffb.pdf',
    'a\u2066b.pdf',
  ])
    expect(safeName(bad), JSON.stringify(bad)).toBe(false);
});

// Deterministic naming, known senders, labelled dates (decision 12)
test('labelled dates: the labelled issue date wins; unlabelled or ambiguous dates are not guessed', () => {
  expect(labelledDate('Rechnungsdatum: 03.10.2026\nFällig am 17.10.2026')).toBe('2026-10-03');
  expect(labelledDate('Invoice date: 2026-10-03\nDue date: 2026-11-03')).toBe('2026-10-03');
  expect(labelledDate('Datum 03.10.2026')).toBe('2026-10-03');
  expect(labelledDate('Rechnungsdatum 03.10.2026 und Rechnungsdatum 04.10.2026')).toBeNull(); // two different dates under the best label
  expect(labelledDate('Am 03.10.2026 haben wir das besprochen')).toBeNull();
  expect(labelledDate('Rechnungsdatum 03.10.26')).toBeNull(); // 4-digit year required
});
test('known senders: whole word, exactly one, short names only in the letterhead', () => {
  expect(knownSenderIn('Hutchison Drei Austria GmbH\nRechnung', config)).toBe('Drei');
  expect(knownSenderIn('Wien Energie GmbH Rechnung', config)).toBe('Wien Energie');
  expect(knownSenderIn('Wiener Linien und Wien Energie', config)).toBeNull(); // two senders: ambiguous
  expect(knownSenderIn('Dreieck Rechnung', config)).toBeNull(); // "Drei" inside another word
  expect(knownSenderIn(`A1 Telekom Austria\n${'x '.repeat(1000)}`, config)).toBe('A1');
  expect(knownSenderIn(`${'x '.repeat(1000)}Format A1 plan`, config)).toBeNull(); // paper size far from the letterhead
});
test('validatedSender: whole word and (>= 3 characters or a known sender)', () => {
  const t = 'Rechnung der Muster GmbH, IBAN AT12. Kontakt: ab@ex.at. A1 Telekom Austria';
  expect(validatedSender('Muster GmbH', t, config)).toBe('Muster');
  expect(validatedSender('Must', t, config)).toBeNull(); // not a whole word
  expect(validatedSender('ab', t, config)).toBeNull(); // 2 chars, not a known sender
  expect(validatedSender('A1', t, config)).toBe('A1'); // known sender
  expect(validatedSender('Erfunden AG', t, config)).toBeNull();
});
test('model ran but its date/sender are not in the text: route stays, original name is kept', async () => {
  const m = async () => ({
    version: 2,
    route: 'invoices',
    documentDate: '2030-01-01',
    sender: 'Erfunden',
    needsReview: false,
  });
  const d = await classify('scan.txt', 'Rechnung zahlbar sofort', config, { model: m });
  expect(d).toMatchObject({ route: 'invoices', tier: 'rule', transient: false });
  const named = targetName(
    {
      filename: 'scan.txt',
      text: 'Rechnung zahlbar sofort',
      route: route('invoices'),
      documentDate: d.documentDate,
      sender: d.sender,
    },
    config,
  );
  expect(named).toMatchObject({ name: 'scan.txt', renamed: false });
});
test('re-review: a multi-word known sender (Wien Energie, Wiener Wohnen) renames deterministically, no model call', async () => {
  let calls = 0;
  for (const [file, text, expected] of [
    [
      'strom.txt',
      'Wien Energie GmbH\nRechnung\nRechnungsdatum: 15.03.2025\nBetrag 80 EUR\n',
      '2025-03-15_Wien-Energie-Invoice.txt',
    ],
    ['miete.txt', 'Mietvertrag\nVertragsdatum: 01.09.2026\nWiener Wohnen\n', '2026-09-01_Wiener-Wohnen-Contract.txt'],
    ['drei.txt', 'Hutchison Drei Austria GmbH\nRechnung\nRechnungsdatum: 07.10.2026\n', '2026-10-07_Drei-Invoice.txt'],
  ] as const) {
    const d = await classify(file, text, config, {
      model: async () => {
        calls++;
        throw Error('model must not be called');
      },
    });
    const route = config.routes.find(r => r.id === d.route)!;
    expect(
      targetName({ filename: file, text, route, documentDate: d.documentDate, sender: d.sender }, config),
    ).toMatchObject({ name: expected, renamed: true });
  }
  expect(calls).toBe(0);
});
test('stop-words are never accepted as a sender (articles, pronouns, greetings, mail headers); real names and known senders still are', () => {
  const text =
    'Die Rechnung. Der Kunde. Re: Anfrage. An Herr Müller. Sehr geehrte Damen. Dear Sir. Und Von The. Die Presse GmbH, Drei Austria, Billa';
  for (const w of [
    'Die',
    'der',
    'Und',
    'The',
    'Von',
    'Sehr',
    'Re',
    'An',
    'Dear',
    'Die Rechnung',
    'Sehr geehrte',
    'Herr',
    'Kunde',
  ])
    expect(validatedSender(w, text, config), w).toBeNull();
  expect(validatedSender('Die Presse', text, config)).toBe('Die-Presse');
  expect(validatedSender('Billa', text, config)).toBe('Billa');
  expect(validatedSender('Drei', text, config)).toBe('Drei');
});
test('the role in a contract is no sender, the name next to it is', () => {
  const text =
    'Hollis Placeholder (the "Landlord") and Robin Sample (the "Tenant"). Vermieter: Hausverwaltung Musterhof, Mieterin: Robin Sample. Seller Street Books';
  for (const w of ['Landlord', 'the Tenant', 'Vermieter', 'Mieterin', 'Seller'])
    expect(validatedSender(w, text, config), w).toBeNull();
  expect(validatedSender('Hausverwaltung Musterhof', text, config)).toBe('Hausverwaltung-Musterhof');
  expect(validatedSender('Seller Street Books', text, config)).toBe('Seller-Street-Books');
});
test('labelledDate is linear: 256 KiB of date-heavy text finishes quickly, and still finds the labelled date', () => {
  const cap = 256 * 1024;
  const inputs = [
    'Datum 01.02.2026\n'.repeat(Math.floor(cap / 17)), // a label before every date
    `${'01.02.2026 '.repeat(Math.floor(cap / 11))}\nRechnungsdatum 03.04.2026\n`, // dates only, one label at the end
    `${'Rechnungsdatum '.repeat(Math.floor(cap / 15))}03.04.2026`, // labels only
    `Datum 1.1.2026 ${'x'.repeat(20)}`.repeat(Math.floor(cap / 35)),
  ];
  for (const text of inputs) {
    const t0 = performance.now();
    labelledDate(text);
    expect(performance.now() - t0, `${text.slice(0, 20)}`).toBeLessThan(300);
  }
  expect(labelledDate(inputs[1]!)).toBe('2026-04-03'); // the only labelled date wins over 23 000 unlabelled ones
});
test('H1 "drei" / "magenta" / "verbund" in running text are not senders; the Mietvertrag fixture is not renamed to Drei-Vertrag', async () => {
  const inv = route('invoices'),
    con = route('contracts');
  for (const txt of [
    'Zahlbar innerhalb von drei Tagen',
    'Wandfarbe magenta, 2 Eimer',
    'Im Verbund mit der Gemeinde',
    'Kaution drei Monatsmieten',
    'Drei Tage nach Erhalt',
  ]) {
    const body = `Rechnung Maler Huber\n${'Leistung der Firma. '.repeat(80)}\n${txt}`; // the phrase is beyond the letterhead window
    expect(extractNaming(body, inv, config).sender, txt).toBeNull();
  }
  expect(extractNaming('Foo\nKaution drei Monatsmieten', con, config).sender).toBeNull();
  const text = await fx('mietvertrag_musterstrasse.txt');
  expect(extractNaming(text, con, config).sender).toBeNull();
  const r = await runFixtureEval(config, { model: reviewModel });
  expect(r.report.rows.find(x => x.file === 'mietvertrag_musterstrasse.txt')!.name).not.toContain('Drei');
  expect(validatedSender('Drei', `Rechnung\n${'x '.repeat(900)}drei Tagen`, config)).toBeNull(); // a model that suggests the ordinary word does not get it either
});
test('H1 an explicit Absender:/From: line beats a bare known-sender hit', () => {
  const inv = route('invoices');
  const t =
    'Foo Consulting GmbH\nRechnung\nRechnungsdatum: 03.11.2026\nZahlbar innerhalb von drei Tagen\nDrei Tagen nach Erhalt\nAbsender: Foo Consulting';
  expect(extractNaming(t, inv, config).sender).toBe('Foo Consulting');
  expect(validatedSender('Foo Consulting', t, config)).toBe('Foo-Consulting');
  // even a real known sender in the body does not beat the letterhead/Absender
  expect(extractNaming('Absender: Foo Consulting\nRechnung\nWien Energie Rechnung liegt bei', inv, config).sender).toBe(
    'Foo Consulting',
  );
  expect(extractNaming('Foo Consulting GmbH\nRechnung\nWien Energie hat uns beliefert', inv, config).sender).toBe(
    'Foo Consulting GmbH',
  );
});
test('H1 the real Drei / Magenta / Verbund / Wien Energie invoices still name correctly (letterhead, company suffix, capitals, aliases); matching is case-sensitive', () => {
  const inv = route('invoices'),
    s = (t: string) => extractNaming(t, inv, config).sender;
  expect(s('Drei\nRechnung 10/2026')).toBe('Drei');
  expect(s('Hutchison Drei Austria GmbH\nRechnung')).toBe('Drei');
  expect(s('DREI\nRechnung')).toBe('Drei');
  expect(s(`Rechnung\n${'x '.repeat(900)}Drei Austria GmbH`)).toBe('Drei'); // beyond the window but followed by a company suffix
  expect(s('Magenta Telekom\nRechnung')).toBe('Magenta');
  expect(s(`Rechnung\n${'x '.repeat(900)}VERBUND AG`)).toBe('Verbund');
  expect(s('VERBUND AG\nRechnung')).toBe('Verbund');
  expect(s('Wien Energie GmbH\nRechnung')).toBe('Wien Energie');
  expect(s('WIEN ENERGIE\nRechnung')).toBe('Wien Energie');
  expect(s('Rechnung\nvon wien energie')).toBeNull(); // wrong case: not the configured spelling
  expect([...knownSenderMatches('Allianz Versicherung AG', config)]).toEqual(['Allianz']);
});
test('F-a commonWord senders have no window: "Kaution: Drei Monatsmieten" and "Im Verbund mit der Gemeinde Musterstadt" give no sender, even in a short document', () => {
  const inv = route('invoices'),
    con = route('contracts');
  expect(
    extractNaming('Mietvertrag\nVertragsdatum: 20.10.2026\nKaution: Drei Monatsmieten.', con, config).sender,
  ).toBeNull();
  expect(
    extractNaming('Rechnung Nr 5\nRechnungsdatum: 03.11.2026\nIm Verbund mit der Gemeinde Musterstadt.', inv, config)
      .sender,
  ).toBeNull();
  expect(
    extractNaming('Mietvertrag\nDrei Monate Kündigungsfrist\nVerbund der Eigentümer', con, config).sender,
  ).toBeNull();
  expect(knownSenderMatches('Rechnung\nDrei Tage nach Erhalt fällig', config).size).toBe(0);
});
test('F-a realistic Drei / Magenta / Verbund / Wien Energie / A1 / UNIQA letterheads still name correctly', () => {
  const inv = route('invoices'),
    con = route('contracts'),
    s = (t: string, r = inv) => extractNaming(t, r, config).sender;
  for (const [t, want] of [
    ['Hutchison Drei Austria GmbH\nRechnung', 'Drei'],
    ['Drei GmbH\nRechnung', 'Drei'],
    ['Drei\nRechnung 10/2026', 'Drei'],
    ['DREI\nRechnung', 'Drei'],
    ['Drei Rechnung vom 03.10.2026', 'Drei'],
    ['Magenta Telekom\nRechnung', 'Magenta'],
    ['MAGENTA TELEKOM\nRechnung', 'Magenta'],
    ['Magenta\nRechnung', 'Magenta'],
    ['VERBUND AG\nRechnung', 'Verbund'],
    ['Verbund AG\nRechnung', 'Verbund'],
    ['VERBUND\nRechnung', 'Verbund'],
    ['Wien Energie GmbH\nRechnung', 'Wien Energie'],
    ['WIEN ENERGIE\nRechnung', 'Wien Energie'],
    ['A1 Telekom Austria AG\nRechnung', 'A1'],
    ['Allianz Versicherungs-AG\nRechnung', 'Allianz'],
    ['Allianz Versicherungs AG\nRechnung', 'Allianz'],
    ['Allianz SE\nRechnung', 'Allianz'],
  ] as const)
    expect(s(t), t).toBe(want);
  expect(s('UNIQA Österreich Versicherungen AG\nPolizze Nr. 1', con)).toBe('UNIQA');
});
test('F-b a title line with a document word is never a sender ("Rechnung Bau GmbH")', () => {
  const inv = route('invoices');
  for (const t of [
    'Rechnung Bau GmbH\nIm Verbund mit der Gemeinde',
    'Mietvertrag Huber GmbH\nKaution: Drei Monatsmieten',
    'Invoice Foo Ltd\nWien Energie GmbH',
    'Polizze Muster AG\nWien Energie GmbH',
    'Gutschrift Bau GmbH\nWien Energie GmbH',
  ]) {
    const sender = extractNaming(t, inv, config).sender;
    expect(sender === null || sender === 'Wien Energie', t).toBe(true);
    expect(sender ?? '', t).not.toMatch(/Rechnung|Mietvertrag|Invoice|Polizze|Gutschrift/);
  }
  expect(extractNaming('Rechnung Bau GmbH\nIm Verbund mit der Gemeinde', inv, config).sender).toBeNull();
  expect(extractNaming('Absender: Rechnung Bau GmbH\nZahlung folgt', inv, config).sender).toBeNull();
});
test('3a a rejected stated sender (a far-down "Absender: Drei") falls through to a valid letterhead sender', () => {
  const inv = route('invoices');
  const t = `A1 Telekom Austria AG\nRechnung Nr. 1\n${'Leistung. '.repeat(40)}\nAbsender: Drei`;
  expect(extractNaming(t, inv, config).sender).toBe('A1');
});
test('3b a stated value wins as a whole: "Absender: Evil Corp, Drei Austria" is Evil Corp, while "Absender: Drei Austria, Wien" is Drei', () => {
  const inv = route('invoices');
  const evil = 'Rechnung\nAbsender: Evil Corp, Drei Austria\nDrei Austria GmbH liegt bei';
  const sender = extractNaming(evil, inv, config).sender;
  expect(sender).toBe('Evil Corp');
  expect(validatedSender(sender, evil, config)).toBe('Evil');
  expect(extractNaming('Rechnung\nAbsender: Drei Austria, Wien', inv, config).sender).toBe('Drei');
});
test('3c the first Absender: line wins; Sender:/From: count only when there is no Absender: line (a quoted From: cannot win)', () => {
  const inv = route('invoices');
  expect(extractNaming('Rechnung\nFrom: Quoted Ltd\nAbsender: Real GmbH', inv, config).sender).toBe('Real GmbH');
  expect(extractNaming('Rechnung\nAbsender: First GmbH\nAbsender: Second GmbH', inv, config).sender).toBe('First GmbH');
  expect(extractNaming('Rechnung\nFrom: Acme Corp', inv, config).sender).toBe('Acme Corp'); // no Absender: line: From: is used
  expect(extractNaming('Rechnung\nAbsender: Die\nFrom: Acme Corp', inv, config).sender).toBeNull(); // a rejected Absender: is not replaced by a From: line
});
test('3d / 6d look-alike senders are refused by an allowlist (Latin letters only, NFKC-stable): mixed scripts, whole-word Cyrillic/Greek, Cherokee/Coptic/Lisu, math-bold, fullwidth, ligatures; umlauts, ß, é are fine', () => {
  const inv = route('invoices');
  const bad = [
    'Wien \u0415nergie',
    'Wien \u0395nergie',
    '\u0412\u0410\u041D\u041A',
    '\u042D\u043D\u0435\u0440\u0433\u0438\u044F AG',
    '\u0395\u03BD\u03B5\u03C1\u03B3\u03B5\u03B9\u03B1 AE',
    'Wien \u13AAnergie GmbH',
    'Wien \u2C88nergie',
    'Wien \uA4F0nergie',
    '\u{1D416}\u{1D422}\u{1D41E}\u{1D427} Energie',
    '\uFF25\uFF56\uFF49\uFF4C \uFF23\uFF4F\uFF52\uFF50',
    '\uFB01nance \uFB02ow AG',
    '\u0555' + '2 Telekom',
    'Foo\u200BBar',
    'Gre\u03B5k',
  ];
  for (const b of bad) {
    expect(senderCharsOk(b), JSON.stringify(b)).toBe(false);
    expect(extractNaming(`Rechnung\nAbsender: ${b}`, inv, config).sender, JSON.stringify(b)).toBeNull();
    expect(validatedSender(b, `Rechnung ${b}`, config), JSON.stringify(b)).toBeNull();
  }
  expect(senderCharsOk('Wien\u00A0Energie')).toBe(false); // (an NBSP-separated "Wien Energie" in the TEXT is still the real known sender: whitespace is collapsed before matching)
  for (const ok of [
    'Wien Energie',
    'Müller Straßenbau',
    'Café Löwe GmbH',
    "O'Brien & Söhne",
    'A1 Telekom',
    'Société Générale',
    'Łódź Bau',
    'Ångström AB',
    'ÖBB-Personenverkehr',
  ])
    expect(senderCharsOk(ok), ok).toBe(true);
  expect(validatedSender('Müller Straßenbau', 'Rechnung Müller Straßenbau', config)).toBe('Müller-Straßenbau');
  expect(senderCharsOk('e\u0301cole')).toBe(true); // decomposed é is normalized to NFC first
});
test('6d the stated-value cut also splits on fullwidth/ideographic/Arabic commas, a slash and a tab', () => {
  const inv = route('invoices');
  for (const sep of [',', ';', '|', '\uFF0C', '\u3001', '\u060C', '\u061B', '/', '\t', '  ']) {
    const t = `Rechnung\nAbsender: Evil Corp${sep} Drei Austria\nDrei Austria GmbH liegt bei`;
    expect(extractNaming(t, inv, config).sender, JSON.stringify(sep)).toBe('Evil Corp');
  }
});
test('6d the document-word rule applies to model suggestions too; "Credit Suisse AG" and "Order Systems GmbH" are accepted', () => {
  for (const t of [
    'Rechnung Bau GmbH',
    'Vertrag Müller GmbH',
    'Mietvertrag Müller',
    'Invoice Foo Ltd',
    'Polizze Muster AG',
  ])
    expect(validatedSender(t, `Beleg\n${t}`, config), t).toBeNull();
  for (const t of ['Credit Suisse AG', 'Order Systems GmbH']) {
    expect(validatedSender(t, `Rechnung\n${t}`, config), t).toBe(
      t.startsWith('Credit') ? 'Credit-Suisse' : 'Order-Systems',
    );
    expect(extractNaming(`${t}\nRechnung\nAbsender: ${t}`, route('invoices'), config).sender, t).toBe(t);
  }
});
test('F-e end to end: a model that echoes a rejected "Absender: Rechnung Bau GmbH" does not get it as the sender; the name is kept', async () => {
  const sb = await sandbox();
  try {
    await put(
      sb,
      'scan1.txt',
      'Rechnung Nr. 7\nRechnungsdatum: 01.12.2026\nAbsender: Rechnung Bau GmbH\nBetrag 10,00 EUR',
    );
    const echo = (async () => ({
      version: 2,
      route: 'invoices',
      documentDate: '2026-12-01',
      sender: 'Rechnung Bau GmbH',
      needsReview: false,
    })) as never;
    const r = await runOnce(sb.config, { apply: true, model: echo });
    expect(r.items[0]).toMatchObject({ outcome: 'moved', renamed: false });
    expect(await readdir(join(sb.root, '02_Admin & Finance', 'Invoices'))).toEqual(['scan1.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('R7 naming.datePrefix applies to the admin root and the three sub-folders only; names are otherwise kept', () => {
  const on = { ...config, naming: { datePrefix: true } };
  for (const id of ['bank', 'tax', 'receipts', 'admin']) {
    expect(
      targetName(
        {
          filename: 'a.pdf',
          text: 'Kontoauszug\nDatum 31.10.2026',
          route: route(id),
          documentDate: '2026-10-31',
          sender: null,
        },
        config,
      ),
      id,
    ).toMatchObject({ name: 'a.pdf', renamed: false });
    expect(
      targetName(
        {
          filename: 'a.pdf',
          text: 'Kontoauszug\nDatum 31.10.2026',
          route: route(id),
          documentDate: '2026-10-31',
          sender: null,
        },
        on,
      ),
      id,
    ).toMatchObject({ name: '2026-10-31_a.pdf', renamed: true });
  }
  expect(
    targetName(
      { filename: 'a.pdf', text: 'x 31.10.2026', route: route('uni'), documentDate: '2026-10-31', sender: null },
      on,
    ).renamed,
  ).toBe(false);
});
test('R13 dates: common German and English spellings are recognised', () => {
  for (const t of [
    '15. Jän. 2026',
    '15. Jaenner 2026',
    '15.Jänner 2026',
    '15-Jan-2026',
    'January 15 , 2026',
    '15. Januar 2026',
  ])
    expect([...datesInText(t)], t).toEqual(['2026-01-15']);
  expect([...datesInText('3. Feber 2026')]).toEqual(['2026-02-03']);
  expect([...datesInText('3. Mrz 2026')]).toEqual(['2026-03-03']);
  expect([...datesInText('99-Oct-2026 und 3-Foo-2026')]).toEqual([]);
});
test('R13 dates: a referenced contract, an order, delivery or end date is not the document date', () => {
  expect(labelledDate('Datum: 05.10.2026\nWartung laut Vertrag vom 12.03.2021')).toBe('2026-10-05');
  for (const l of [
    'End date',
    'Expiration date',
    'Order date',
    'Start date',
    'Liefer-Datum',
    'Bestell-Datum',
    'Lieferungs-Datum',
  ]) {
    expect(labelledDate(`${l}: 2027-12-31`), l).toBeNull();
    expect(labelledDate(`${l}: 2027-12-31\nDatum: 05.10.2026`), l).toBe('2026-10-05');
  }
  expect(labelledDate('Order date: 2026-09-01\nInvoice date: 03/10/2026')).toBeNull(); // ambiguous: ask the model, never fall back to the order date
});
test('R13 sender: a number, a month or a date is never an issuer, whoever suggests it', () => {
  const t =
    'Rechnung\nFrom: 2026-09-01\nTo: 2026-09-30\nSeptember 2026, 1 September 2026, 01.09.2026, Kunde 4711, Muster 24';
  expect(sender(t)).toBeNull();
  expect(sender('Rechnung\nFrom: September 2026')).toBeNull();
  for (const c of ['2026-09-01', '01.09.2026', '1 September 2026', 'September 2026', '4711'])
    expect(validatedSender(c, t, config), c).toBeNull();
  expect(validatedSender('Muster 24', t, config)).toBe('Muster-24');
});
test('R13 sender: a known company that is only mentioned is not the issuer; one that opens a letterhead line is', () => {
  expect(
    sender('Mietvertrag\nVermieter: Maria Muster\nDer Mieter meldet Strom bei Wien Energie an.', 'contracts'),
  ).toBeNull();
  expect(sender('Elektro Huber\nRechnung\nMeldung an Wiener Netze erledigt')).toBeNull();
  for (const [t, s] of [
    ['Wien Energie GmbH\nRechnung', 'Wien Energie'],
    ['WIEN ENERGIE\nRechnung', 'Wien Energie'],
    ['Rechnung\nA1 Telekom Austria AG', 'A1'],
    ['Rechnung\nAbsender: Wien Energie', 'Wien Energie'],
    ['Drei Austria GmbH\nRechnung', 'Drei'],
  ] as const)
    expect(sender(t), t).toBe(s);
  expect(sender(`${'Zeile\n'.repeat(9)}Wien Energie GmbH`)).toBeNull();
});
test('R13 sender: "Drei kg" is a weight, "Drei KG" a company; insurance titles are no issuers', () => {
  expect(sender('Obst\nRechnung über Drei kg Äpfel')).toBeNull();
  expect(sender('Obst\nRechnung von Drei GmbH')).toBe('Drei');
  expect(sender('Obst\nRechnung von Drei Gmbh')).toBe('Drei');
  for (const w of ['Fahrradversicherung', 'Haushaltspolizze']) {
    expect(isDocWord(w)).toBe(true);
    expect(validatedSender(w, `${w} 2026`, config)).toBeNull();
  }
  expect(validatedSender('Donau Versicherung', 'Donau Versicherung AG', config)).toBe('Donau-Versicherung');
});
test('R13 sender: a long run of blanks after "Absender:" takes no time, and a non-breaking space is still a blank', () => {
  const t0 = performance.now();
  sender(`Rechnung\nAbsender:${' '.repeat(16000)}${'x'.repeat(130)}\n`);
  expect(performance.now() - t0).toBeLessThan(500);
  expect(sender('Rechnung\nAbsender:\u00a0Muster Bau GmbH')).toBe('Muster Bau GmbH');
});
