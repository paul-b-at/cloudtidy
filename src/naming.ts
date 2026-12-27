import { extname } from 'node:path';
import { type Config, type KnownSender, type Route, safeName } from './config';
import { isDocument } from './extract';

export const MONTHS: Record<string, number> = {
  jan: 1,
  januar: 1,
  jän: 1,
  jänner: 1,
  jaenner: 1,
  january: 1,
  feb: 2,
  feber: 2,
  februar: 2,
  february: 2,
  mar: 3,
  mrz: 3,
  mär: 3,
  märz: 3,
  maerz: 3,
  march: 3,
  apr: 4,
  april: 4,
  mai: 5,
  may: 5,
  jun: 6,
  juni: 6,
  june: 6,
  jul: 7,
  juli: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oct: 10,
  oktober: 10,
  october: 10,
  nov: 11,
  november: 11,
  dez: 12,
  dec: 12,
  dezember: 12,
  december: 12,
};
const pad = (n: number) => String(n).padStart(2, '0');
function iso(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
const year = (s: string) => (s.length === 2 ? 2000 + Number(s) : Number(s));
export interface FoundDate {
  iso: string;
  index: number;
  raw: string;
}
/** Every unambiguous calendar date in the text with its position (see datesInText for the accepted formats). */
export function scanDates(text: string): FoundDate[] {
  text = text.normalize('NFC');
  const out: FoundDate[] = [],
    add = (d: string | null, m: RegExpMatchArray) => {
      if (d) out.push({ iso: d, index: m.index ?? 0, raw: m[0] });
    };
  for (const m of text.matchAll(/(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?![\d])/g))
    add(iso(year(m[3]!), Number(m[2]), Number(m[1])), m);
  for (const m of text.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g))
    add(iso(Number(m[1]), Number(m[2]), Number(m[3])), m);
  for (const m of text.matchAll(/(?<![\d])(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?!\d)/g)) {
    const a = Number(m[1]),
      b = Number(m[2]),
      y = Number(m[3]);
    if (a <= 12 && b <= 12 && a !== b) continue; // ambiguous DD/MM vs MM/DD
    add(a > 12 ? iso(y, b, a) : b > 12 ? iso(y, a, b) : iso(y, b, a), m);
  }
  const mon = '([A-Za-zÄÖÜäöüß]{3,9})\\.?';
  for (const m of text.matchAll(
    new RegExp(
      `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?(?:\\.?\\s+|\\.|-)(?:of\\s+)?${mon}(?:\\s?,?\\s+|-)(\\d{4})(?!\\d)`,
      'gi',
    ),
  ))
    add(iso(Number(m[3]), MONTHS[m[2]!.toLowerCase()] ?? 0, Number(m[1])), m);
  for (const m of text.matchAll(new RegExp(`${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s?,?\\s+(\\d{4})(?!\\d)`, 'gi')))
    add(iso(Number(m[3]), MONTHS[m[1]!.toLowerCase()] ?? 0, Number(m[2])), m);
  return out.sort((x, y) => x.index - y.index);
}
/**
 * Every calendar date the text states, as ISO strings. Handles DD.MM.YYYY / D.M.YY, YYYY-MM-DD, "3. Oktober 2026",
 * "3 Oct 2026", "3-Oct-2026", "October 3, 2026" and slash/dash numerics. Slash/dash dates whose day and month are both <= 12 and differ
 * (03/10/2026) are ambiguous between DE and US order and are therefore NOT accepted.
 */
export function datesInText(text: string): Set<string> {
  return new Set(scanDates(text).map(d => d.iso));
}
// Not `Vertrag vom`: in an invoice or an amendment it dates the contract that is referred to, not the document.
const LABELS_STRONG =
  /(?<![\p{L}\p{N}])(?:Rechnungs-?datum|Rechnung\s+vom|Invoice\s+date|Date\s+of\s+(?:invoice|issue)|Issue\s+date|Issued\s+on|Ausstellungsdatum|Ausgestellt\s+am|Datum\s+der\s+(?:Rechnung|Ausstellung)|Belegdatum|Vertragsdatum|Abschlussdatum)(?![\p{L}\p{N}])/giu;
const LABELS_GENERIC =
  /(?<![\p{L}\p{N}])(?<!(?:Fälligkeit|Zahlung|Liefer(?:ung)?|Bestell(?:ung)?|Order|Ship(?:ping|ment)?|Start|End|Expiration|Termination|Renewal|Service|Leistung|Geburt|Ablauf|Druck|Due|Delivery|Payment|Print|Birth|Expiry|Valid|Gültig)s?[\s-]*)(?:Datum|Date)(?![\p{L}\p{N}])/giu;
/**
 * The date a document labels as its own (Rechnungsdatum, Invoice date, Datum, ...), in an unambiguous format with a 4-digit year,
 * found without any model. Several different dates under the most specific label that matches => ambiguous => null.
 */
export function labelledDate(text: string): string | null {
  text = text.normalize('NFC');
  const dates = scanDates(text);
  for (const re of [LABELS_STRONG, LABELS_GENERIC]) {
    const found = new Set<string>();
    for (const m of text.matchAll(re)) {
      const end = (m.index ?? 0) + m[0].length;
      // `dates` is sorted by position: binary-search the first date after the label instead of scanning all of them (quadratic on date-heavy OCR text).
      let lo = 0,
        hi = dates.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (dates[mid]!.index < end) lo = mid + 1;
        else hi = mid;
      }
      let d: FoundDate | undefined;
      for (let k = lo; k < dates.length && dates[k]!.index - end <= 14; k++) {
        const x = dates[k]!;
        if (/^[\s:.\-–—]*$/.test(text.slice(end, x.index)) && /\d{4}/.test(x.raw)) {
          d = x;
          break;
        }
      }
      if (d) found.add(d.iso);
    }
    if (found.size === 1) return [...found][0]!;
    if (found.size > 1) return null;
  }
  return null;
}
/** The model-suggested date counts only if the extracted text itself states that date. */
export function validatedDate(candidate: string | null, text: string): string | null {
  if (!candidate || !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;
  return datesInText(text).has(candidate) ? candidate : null;
}
const collapse = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const LEGAL =
  /[\s,.-]+(?:gmbh(?:\s*&\s*co\.?\s*kg)?|gesmbh|ag|kg|og|e\.u\.|se|ltd\.?|llc|inc\.?|corp\.?|plc|sàrl|sarl|bv|nv)\.?$/i;
const esc = (s: string) => s.replace(/[.\\^$*+?()[\]{}|]/g, m => `\\${m}`);
const wordIn = (needle: string, hay: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${esc(collapse(needle))}(?![\\p{L}\\p{N}])`, 'u').test(hay);
/** Filename-safe sender label: legal forms removed, spaces to hyphens, at most 40 characters. */
export function senderLabel(raw: string): string | null {
  let label = raw.normalize('NFC').trim();
  for (let i = 0; i < 2; i++) {
    const shorter = label.replace(LEGAL, '');
    if (shorter.length >= 2) label = shorter;
  }
  label = label
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  return label.length >= 2 ? label : null;
}
const SHORT_SENDER_WINDOW = 1500,
  LETTERHEAD_LINES = 6;
/** A company form or country right after the name: "Drei Austria", "VERBUND AG", "Allianz SE". Case matters: "Drei kg Äpfel" is a weight. */
const COMPANY_SUFFIX =
  /^[\s,.-]*(?:Austria|AUSTRIA|Österreich|ÖSTERREICH|G[mM][bB]H|Gmbh|Ges\.?m\.?b\.?H|GESMBH|AG|KG|OG|SE|[eE]\.U\.|Ltd|LTD|LLC|Inc|INC|Corp|CORP|PLC|plc)(?![\p{L}\p{N}])/u;
const spellingRe = (v: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(v)}(?![\\p{L}\\p{N}])`, 'gu');
const spellings = (k: KnownSender) =>
  [k.name, ...k.aliases].map(sp => ({ sp: sp.normalize('NFC'), alias: sp !== k.name }));
/** The configured spelling or its ALL-CAPS form (invoices often print the letterhead in capitals): never any other case ("drei" in a sentence is a number). */
const variants = (sp: string) => new Set([sp, sp.toUpperCase()]);
/**
 * Canonical names of configured known senders (Drei, A1, Wien Energie, ...) that the text mentions as a whole word in the configured
 * spelling (or an alias, or the same in capitals). Case matters: "Kaution drei Monatsmieten" is not Drei.
 * - Names shorter than 3 characters (A1) only count in the first 1500 characters (letterhead), where "A1" is a company and not a paper size.
 * - Ordinary words (`commonWord`: Drei, Magenta, Verbund, Allianz, ...) have no window at all: they count only before a company suffix ("Drei GmbH", "Drei Austria", "VERBUND AG")
 *   or when the name stands ALONE on one of the first 6 non-empty lines (a letterhead), or opens such a line before a document word ("Drei Rechnung"). "Kaution: Drei Monatsmieten" and "Im Verbund mit der Gemeinde" are text. Aliases are specific names and always count.
 */
export function knownSenderMatches(text: string, config: Pick<Config, 'knownSenders'>): Set<string> {
  const hay = text.normalize('NFC').replace(/\s+/g, ' '),
    out = new Set<string>();
  const head = text
    .normalize('NFC')
    .split(/\r?\n/)
    .map(x => x.trim())
    .filter(Boolean)
    .slice(0, LETTERHEAD_LINES);
  for (const k of config.knownSenders) {
    found: for (const { sp, alias } of spellings(k)) {
      const common = !!k.commonWord && !alias;
      for (const v of variants(sp)) {
        if (
          common &&
          head.some(
            l =>
              l === v || (l.startsWith(`${v} `) && isDocWord(l.slice(v.length + 1).split(/[^\p{L}\p{N}]+/u)[0] ?? '')),
          )
        ) {
          out.add(k.name);
          break found;
        } // alone on a letterhead line, or a title line "Drei Rechnung"
        for (const m of hay.matchAll(spellingRe(v))) {
          if (
            common
              ? COMPANY_SUFFIX.test(hay.slice(m.index! + v.length, m.index! + v.length + 24))
              : sp.length < 3
                ? m.index! < SHORT_SENDER_WINDOW
                : true
          ) {
            out.add(k.name);
            break found;
          }
        }
      }
    }
  }
  return out;
}
// The value starts with `\S`, so the blanks before it can be split in one way only (a long run of blanks took seconds before).
const PRIMARY_SENDER = /^[ \t]*(?:Absender|Rechnungssteller)[ \t]*[:：][^\S\r\n]*(\S.{1,119}?)[ \t]*$/imu;
const SECONDARY_SENDER = /^[ \t]*(?:Sender|From)[ \t]*[:：][^\S\r\n]*(\S.{1,119}?)[ \t]*$/imu;
/** Document words that open a title line ("Rechnung Bau GmbH", "Mietvertrag Nr. 5"): never an issuer. */
const DOC_WORDS = new Set(
  `rechnung rechnungen vertrag verträge vertraege polizze polizzen gutschrift mahnung angebot beleg quittung kassabon kontoauszug abrechnung jahresabrechnung bescheid zahlungserinnerung invoice invoices contract contracts agreement receipt`.split(
    /\s+/,
  ),
);
export const isDocWord = (w: string) => {
  const l = w.toLowerCase();
  return DOC_WORDS.has(l) || /(?:vertrag|rechnung|polizze|versicherung)$/.test(l);
};
/**
 * Look-alike guard (allowlist): a sender may only contain Latin-script letters (Basic Latin, Latin-1 Supplement, Latin Extended-A/B: umlauts, ß, é, ...), digits, space and `& . , - '`,
 * and must not change under NFKC (ligatures, fullwidth letters, math-bold, ... are compatibility look-alikes). Cyrillic, Greek, Cherokee, Coptic, Lisu, Armenian, ... are all refused,
 * whether mixed into a Latin word or as a whole word.
 */
const SENDER_ALLOWED = /^[A-Za-z0-9\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F .,&'-]+$/u;
export const senderCharsOk = (s: string) => {
  const n = s.normalize('NFC');
  return n.normalize('NFKC') === n && SENDER_ALLOWED.test(n);
};
/** Does this line open with the sender's name (any configured spelling) as a whole word? */
const startsWithSender = (s: string, k: KnownSender) =>
  spellings(k).some(({ sp }) =>
    [...variants(sp)].some(v => s.startsWith(v) && !/^[\p{L}\p{N}]/u.test(s.slice(v.length))),
  );
/**
 * A sender the document states itself: the first `Absender:` line (only if there is none, a `Sender:`/`From:` line), else (only to settle a known-sender hit)
 * a letterhead line that ends in a company form. The stated value wins as a whole ("Absender: Evil Corp, Drei Austria" is Evil Corp): a known sender counts only
 * when the value STARTS with it. A rejected stated value falls through to the letterhead, never from `Absender:` to `Sender:`/`From:`. Validated like any model suggestion.
 */
function statedSender(text: string, config: Pick<Config, 'knownSenders'>, letterhead: boolean): string | null {
  const resolve = (value: string): string | null => {
    const c = value.split(/[,;|\uFF0C\u3001\u060C\u061B/\t]|\p{Zs}{2,}/u)[0]!.trim();
    if (c.length < 2 || isDocWord(c.split(/[^\p{L}\p{N}]+/u)[0] ?? '') || !senderCharsOk(c)) return null;
    const k = config.knownSenders.find(k => startsWithSender(c, k));
    if (k)
      return knownSenderMatches(c, { knownSenders: [k] }).size > 0 &&
        knownSenderMatches(text, { knownSenders: [k] }).size > 0
        ? k.name
        : null; // known: also in the whole text, under the same rules
    return validatedSender(c, text, config) ? c : null;
  };
  const labelled = (PRIMARY_SENDER.exec(text) ?? SECONDARY_SENDER.exec(text))?.[1];
  const l = labelled ? resolve(labelled) : null;
  if (l) return l;
  if (!letterhead) return null;
  for (const line of text
    .split(/\r?\n/)
    .map(x => x.trim())
    .filter(Boolean)
    .slice(0, 8)) {
    if (line.length <= 80 && LEGAL.test(line) && /^[\p{L}\p{N}][\p{L}\p{N} .,&'-]*$/u.test(line)) {
      const r = resolve(line);
      if (r) return r;
    }
  }
  return null;
}
/** Words that appear in almost every document but are never an issuing organisation (articles, pronouns, greetings, mail/letter headers, document words, the roles in a contract). A candidate made only of these is rejected unless it is a configured known sender. */
const SENDER_STOPWORDS = new Set(
  `der die das den dem des ein eine einen einem einer eines und oder aber von vom zu zum zur an am im in auf aus bei mit nach nur für fuer über ueber unter als auch wir sie ich du er es ihr ihre ihren ihrem ihrer ihres uns unser unsere sehr geehrte geehrter geehrten herr frau hallo guten tag liebe lieber grüße gruesse gruß mfg
re aw wg fw fwd betreff anrede absender empfänger empfaenger kunde kunden kundin firma seite datum rechnung rechnungen vertrag verträge vertraege betrag summe gesamt summen nummer nr anlage anhang kopie
vermieter vermieterin mieter mieterin verpächter pächter verkäufer verkäuferin käufer käuferin auftraggeber auftraggeberin auftragnehmer auftragnehmerin vertragspartner lieferant dienstleister versicherer versicherungsnehmer versicherungsnehmerin arbeitgeber arbeitnehmer dienstgeber dienstnehmer darlehensgeber darlehensnehmer
the a an and or of to from for with by on in at as is are this that these those you your we our they their he she it his her dear sir madam mr mrs ms hello hi regards sincerely subject re fw fwd cc bcc to sender recipient customer company page date invoice invoices contract contracts amount total number no attachment copy
landlord landlady tenant lessor lessee seller buyer vendor supplier contractor client provider party parties insurer insured policyholder employer employee lender borrower licensor licensee`.split(
    /\s+/,
  ),
);
const onlyStopwords = (s: string) => {
  const words = s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return words.length === 0 || words.every(w => SENDER_STOPWORDS.has(w));
};
const onlyDateWords = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every(w => /^\d+$/.test(w) || Object.hasOwn(MONTHS, w));
/**
 * A suggested sender counts only if (a) the text contains it as a whole word (case-insensitive), and (b) it has at least 3
 * characters or is a configured known sender; or it is the canonical name of a known sender whose spelling appears in the text.
 * Returns a filename-safe label.
 */
export function validatedSender(
  candidate: string | null,
  text: string,
  config: Pick<Config, 'knownSenders'> = { knownSenders: [] },
): string | null {
  if (!candidate) return null;
  const raw = candidate.normalize('NFC').trim();
  if (raw.length < 2 || raw.length > 80 || !/^[\p{L}\p{N}][\p{L}\p{N} .,&'-]*$/u.test(raw) || !senderCharsOk(raw))
    return null;
  const key = collapse(raw),
    known = config.knownSenders.find(k => [k.name, ...k.aliases].some(x => collapse(x) === key));
  if (known) return knownSenderMatches(text, config).has(known.name) ? senderLabel(known.name) : null; // a known name only counts where knownSenderMatches accepts it ("im Verbund" is not VERBUND): never via the generic whole-word check below
  if (isDocWord(raw.split(/[^\p{L}\p{N}]+/u)[0] ?? '')) return null; // a title ("Rechnung Bau GmbH") is never an issuer, whoever suggests it
  if (raw.length < 3 || onlyDateWords(raw) || datesInText(raw).size) return null; // a number, a month or a date (`From: 01.09.2026`) is never an issuer
  if (onlyStopwords(raw)) return null; // `Die`, `Der`, `Re`, `An`, `Sehr`, `Dear` ... would pass the whole-word check in any document: a prompt-injected or confused model must not pick them
  if (!wordIn(raw, collapse(text))) return null;
  return senderLabel(raw);
}
const EXT = /^\.[A-Za-z0-9]{1,10}$/;
export function splitName(filename: string): { stem: string; ext: string } {
  const ext = extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  return stem ? { stem, ext } : { stem: filename, ext: '' };
}
/** NFC, no separators/control chars, no leading dots, length-capped. */
export function sanitizeStem(input: string, max = 120): string {
  const s = [...input.normalize('NFC')]
    .filter(c => {
      const n = c.codePointAt(0)!;
      return n >= 0x20 && n !== 0x7f;
    })
    .join('')
    .replace(/[/\\:~]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '');
  const cps = [...s]; // cut on code points: slicing UTF-16 units can leave a lone surrogate (written to disk as U+FFFD)
  return (cps.length > max ? cps.slice(0, max).join('').trimEnd() : s) || 'Dokument';
}
export interface NameInput {
  filename: string;
  text: string;
  route: Route;
  documentDate: string | null;
  sender: string | null;
}
export interface NameResult {
  name: string;
  renamed: boolean;
  reason: string;
}
const datePrefixed = /^\d{4}-\d{2}-\d{2}[_ -]/;
/**
 * Locked policy: invoices/contracts become `YYYY-MM-DD_<Sender>-<Doctype>.<ext>` only when the model's date AND sender are
 * both found in the extracted text; otherwise the original name is kept. Uni, dev and other assets always keep their names.
 * Optional `naming.datePrefix` adds a validated date in front of the documents of routes with `datePrefix`. The extension is always the original one.
 */
export function targetName(input: NameInput, config: Config): NameResult {
  const keep = (reason: string): NameResult => ({ name: input.filename, renamed: false, reason });
  const { stem, ext } = splitName(input.filename);
  if (ext && !EXT.test(ext)) return keep('naming_unsafe_extension');
  if (input.route.rename && !isDocument(input.filename)) return keep('naming_not_a_document'); // `invoice.sh` must not get the look of a checked invoice
  const personal = config.naming.datePrefix && input.route.datePrefix;
  if (!input.route.rename && !personal) return keep('naming_not_applicable');
  const date = validatedDate(input.documentDate, input.text);
  if (!date) return keep('naming_date_unverified');
  let name: string;
  if (input.route.rename) {
    const sender = validatedSender(input.sender, input.text, config);
    if (!sender || !input.route.docType) return keep('naming_sender_unverified');
    name = `${date}_${sender}-${input.route.docType}${ext}`;
  } else {
    if (datePrefixed.test(stem)) return keep('naming_already_dated');
    name = `${date}_${sanitizeStem(stem, 100)}${ext}`;
  }
  name = name.normalize('NFC');
  if (!safeName(name) || Buffer.byteLength(name) > 200 || extname(name) !== ext) return keep('naming_unsafe_result');
  return { name, renamed: name !== input.filename, reason: 'naming_validated' };
}
/** Words that scanners, cameras, phones and apps put into file names. They say nothing about the document. */
const NOISE = new Set(
  `scan scans scanned scanner gescannt gescanntes img image images bild bilder foto photo pic picture dsc dscn dscf pxl mvimg screenshot bildschirmfoto document documents
 dokument dokumente doc docs file datei untitled unbenannt unnamed ohne titel new neu neues copy kopie download camscanner whatsapp signal telegram from vom at um uhr am pm page seite`.split(
    /\s+/,
  ),
);
/** `70514286K9`: letters and digits alternate, one case, and no letter run is long enough to be a word. */
const isCode = (w: string, runs: string[]) =>
  runs.length >= 3 &&
  w.length >= 6 &&
  (w === w.toUpperCase() || w === w.toLowerCase()) &&
  runs.every(r => /^\p{N}/u.test(r) || r.length <= 6);
/** Is this a name like `IMG_1234`, `Scanned Document 2` or `70514286K9`, which tells a person nothing? Only such a name may be replaced by titleName(). */
export function saysNothing(filename: string, more?: ReadonlySet<string>): boolean {
  const { stem } = splitName(filename.normalize('NFC'));
  if (/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{16,})$/i.test(stem)) return true;
  return (stem.match(/[\p{L}\p{N}]+/gu) ?? []).every(w => {
    const runs = w.match(/\p{L}+|\p{N}+/gu) ?? [];
    return (
      isCode(w, runs) ||
      runs.every(
        r =>
          /^\p{N}/u.test(r) ||
          r.length === 1 ||
          NOISE.has(r.toLowerCase()) ||
          more?.has(r.toLowerCase()) ||
          Object.hasOwn(MONTHS, r.toLowerCase()),
      )
    );
  });
}
/** Less text than this is usually a photo or a failed scan: no name is built from it. */
const MIN_TITLE_TEXT = 100;
/**
 * A file name from the title the model suggested, or null. The title is untrusted: only letters, digits, `&` and `-` survive, every word must occur in the document text,
 * and at least two words must look like words (four letters, a vowel, not all capitals: misread posters and stamps are). The extension is always the original one.
 */
export function titleName(title: string, text: string, filename: string): string | null {
  const { ext } = splitName(filename);
  if ((ext && !EXT.test(ext)) || text.trim().length < MIN_TITLE_TEXT) return null;
  const words = title
      .normalize('NFC')
      .split(/[^\p{L}\p{N}&-]+/u)
      .map(w => w.replace(/^-+|-+$/g, ''))
      .filter(Boolean),
    stem = words.join(' '),
    hay = collapse(text);
  if (words.length > 8 || [...stem].length > 80 || !senderCharsOk(stem) || !words.every(w => wordIn(w, hay)))
    return null;
  if ((stem.match(/\p{L}{4,}/gu) ?? []).filter(w => /\p{Ll}/u.test(w) && /[aeiouyäöü]/i.test(w)).length < 2)
    return null;
  const name = `${stem}${ext}`;
  return safeName(name) && Buffer.byteLength(name) <= 200 && extname(name) === ext && !saysNothing(name) ? name : null;
}
/**
 * Deterministic naming inputs found in the text itself (no model): the document's labelled date and its sender. A known sender that is merely mentioned is not
 * the issuer ("Der Mieter meldet Strom bei Wien Energie an"): a bare hit counts only when it opens one of the first lines; otherwise the model is asked.
 * `commonWord` senders already have stricter rules of their own (knownSenderMatches).
 */
export function extractNaming(
  text: string,
  route: Route,
  config: Config,
): { date: string | null; sender: string | null } {
  if (!route.rename) return { date: labelledDate(text), sender: null };
  // A sender the document states itself beats a bare known-sender hit (a letterhead line with a company form settles several hits too).
  const hits = knownSenderMatches(text, config),
    stated = statedSender(text, config, hits.size > 0);
  const only = hits.size === 1 ? config.knownSenders.find(k => hits.has(k.name)) : undefined;
  const issuer =
    only &&
    (only.commonWord ||
      text
        .normalize('NFC')
        .split(/\r?\n/)
        .map(x => x.trim())
        .filter(Boolean)
        .slice(0, 8)
        .some(l => startsWithSender(l, only)));
  return { date: labelledDate(text), sender: stated ?? (issuer ? only.name : null) };
}
