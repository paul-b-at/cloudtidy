import { MONTHS, saysNothing, splitName } from './naming';

/** Word statistics of a document: hashed word stems with their counts. No text and no word order, but common words can be guessed from the hashes, so the state file is as private as the log. */
export type Features = Map<number, number>;
/** `doubtful`: the route a rule gives for its text, when that is another folder. `silent`: filed by cloudtidy itself a short while ago, or in a subfolder. Such files teach nothing, but they can still object. `unread`: its text is not known yet. */
export interface Example {
  route: string;
  name: string;
  features: Features;
  size?: number;
  path?: string;
  doubtful?: string;
  silent?: 'unconfirmed' | 'subfolder';
  unread?: boolean;
}
export interface Learned {
  route: string;
  how: 'series' | 'similar' /** The already sorted file it was matched with. */;
  like: string;
}

const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/));
/** German and English words that every letter uses. Among mostly German files, `please` and `you` would otherwise look distinctive and make any two English letters alike. */
const LITTLE =
  set(`aber alle allem allen aller alles als also am an ander andere anderen auch auf aus bei beide beiden beim bereits bescheid besten bevor bin bis bist bitte bitten brauchen bringen dabei dadurch dafür daher damen damit danach dank danke dann darauf darf das dass davon davor dazu dein deine dem den denn der deren des deshalb dessen dich die dies diese diesem diesen dieser dieses dir doch dort durch ein eine einem einen einer eines einige einmal ende erst erste ersten etwa etwas euch euer eure falls finden frage fragen freundliche freundlichen für ganz ganze ganzen gegen geben geehrte geehrten geehrter gehen gerne gern gibt grüße grüßen gruß guten haben habe hallo hat hatte heute herr herren herrn hier hinter ich ihm ihn ihnen ihr ihre ihrem ihren ihrer ihres immer in innerhalb ins ist jede jedem jeden jeder jedes jetzt jahr jahre kann kein keine keinen kommen können könnte lassen lang liebe lieber mal man mehr mein meine meinem meinen meiner mich mir mit möchte möchten montag dienstag mittwoch donnerstag freitag samstag sonntag morgen muss müssen nach nachricht nächste nächsten neben nehmen nein nicht nichts noch nun nur nächster ob oben oder offen ohne rufen schon sehr sein seine seinem seinen seiner seit selbst sich sie sind so sobald sofort solche soll sollte sollten sondern sonst stehen tag tage tagen termin trotz über uhr um und uns unser unsere unserem unseren unserer unter viel viele vielen vom von vor vorbei wann war waren warum was weg weil weiter weitere weiteren welche welcher wenn wer werden wenig wie wieder wir wird wo woche wochen wollen worden wurde wurden während zeit zeiten zu zum zur zurück zusammen zwei drei vier zwischen
 about access after again all also always and any anyone appointment are arrive ask available back because been before being best between both bring but call can cannot change come contact could date day days dear did does done down during each early easy end ever every everyone everything few find first five four for friday from further get give good great had has have hear hearing hello help her here him his home hope hours how into its join just keep kind know last later let letter like little long longer look looking made mail make many may message might minutes monday month months more morning most much must name need new next not now number off office offer once one online only open order other our out over own part people place please possible post questions ready receive regards request saturday see send sent several shall she should show since sincerely small some someone soon start still stay such sunday support sure take team tell than thank thanks that the their them then there these they thing this those three through thursday time times today together told too tuesday two under until upon use used very via visit want was way wednesday week weekday weeks welcome well were what when where whether which while who whose why will wish wishes with within without work would year years yes yet you your yours yourself
 januar jänner februar märz april mai juni juli august september oktober november dezember january february march june july october december`);
/** Words of mail disclaimers, meeting invitations, company footers and forms: the same frame around documents that have nothing to do with each other. */
const FRAME =
  set(`vertraulich vertrauliche vertraulichen vertraulicher vertraulichkeit empfänger empfängers empfängerin adressat adressaten irrtümlich irrtum versehentlich löschen vernichten absender absenders kopieren kopie kopien weitergabe weiterleiten weiterleitung unbefugt unbefugte unbefugten inhalt inhalte inhalts enthält enthalten anhang anhänge anhängen anlage anlagen beilage beilagen mail mails email emails nachricht nachrichten informieren information informationen rechtlich geschützt geschützte geschützten gestattet unzulässig untersagt verboten vorgesehen bestimmt richtige richtiger verständigen offenlegung nutzung verwendung gesetz datenschutz datenschutzerklärung personenbezogene personenbezogenen daten verarbeiten verarbeitet verarbeitung ausdrucken drucken umwelt
 microsoft teams zoom webex google meeting meetings besprechung besprechungs besprechungsoptionen videokonferenz konferenz teilnehmen teilnahme beitreten kennung kennwort kenncode passcode passwort link links klicken klick computer app mobil mobile browser gerät einwählen einwahl telefonkonferenz lokale einladung einladen hilfe weitere optionen herunterladen
 firmenbuch firmenbuchnummer firmenbuchgericht handelsgericht landesgericht handelsregister amtsgericht uid ust umsatzsteuer steuernummer iban bic swift bank bankverbindung konto kontonummer telefon telefonnummer tel fax telefax handy mobiltelefon www http https com net org info gmbh geschäftsführer geschäftsführerin geschäftsführung sitz adresse anschrift straße strasse gasse platz postleitzahl plz ort österreich austria wien
 name vorname vornamen nachname familienname zuname geburtsdatum geburtsort geboren staatsbürgerschaft staatsangehörigkeit geschlecht familienstand unterschrift datum ankreuzen zutreffendes zutreffend ausfüllen ausgefüllt formular leserlich blockbuchstaben erforderlich angaben angabe antrag antragsteller antragstellerin unterzeichnet richtigkeit bestätige bestätigen vollständig wahrheitsgemäß beizulegen beilegen einreichen
 confidential confidentiality privileged private intended recipient recipients addressee error mistake notify immediately sender delete destroy copies copy copying disclosure disclose distribution distribute dissemination prohibited strictly unauthorised unauthorized contents contain contains attachment attachments legally protected virus viruses views opinions liability accept individual entity named solely addressed print environment privacy policy personal data processed
 join joining invite invited inviting invitation click password dial find local options learn topic audio video phone telephone device download desktop
 registered registration company limited ltd inc llc vat address street road avenue city country postcode zip england wales email
 first last surname forename birth born nationality gender signature signed fill filled complete completed tick box block capitals form applicant application declare true correct enclosed enclose submit required details below above
 mfg hochachtungsvoll beste herzliche herzlichen gesendet sent iphone ipad outlook ihrerseits`);
const FEATURE_TEXT = 6000,
  STEM = 7;
/** Below this share of little words, a text of more than a few lines is a table or in a language this list does not know: what is common in it cannot be told from what is distinctive. */
const MIN_LITTLE = 0.08,
  LONG_TEXT = 25;
/** FNV-1a: stable across Bun versions, unlike Bun.hash. */
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};
/** Empty for a text that cannot be compared. Raise FEATURES_VERSION when the result changes: the examples are read again. */
export const FEATURES_VERSION = 3;
export function features(text: string): Features {
  const f: Features = new Map(),
    words =
      text
        .slice(0, FEATURE_TEXT)
        .normalize('NFC')
        .toLowerCase()
        .match(/\p{L}{3,}/gu) ?? [],
    own = words.filter(w => !LITTLE.has(w));
  if (words.length >= LONG_TEXT && words.length - own.length < words.length * MIN_LITTLE) return f;
  for (const w of own)
    if (!FRAME.has(w)) {
      const k = fnv(w.slice(0, STEM));
      f.set(k, (f.get(k) ?? 0) + 1);
    }
  return f;
}

/** More words that scanners and apps put into names. Only for the series rule: a person may well call a file `Adobe 2026` or `Video 3`. */
const DEVICES = set(
  `adobe genius microsoft office lens swift swiftscan scannable scansnap turboscan epson canon brother brw xerox ricoh konica minolta kyocera skm hp mfp fax cleanshot snapshot capture clip mime wa vid video videos audio memo recording recordings aufnahme aufnahmen bildschirmaufnahme screen attachment attachments anhang anhänge export exports output print pdf jpg png heic unknown unbekannt temp tmp test final version entwurf draft`,
);
/** Names of kinds and parts of documents. `Brief 3` does not say what it is about, so the text has to. */
const KINDS = set(
  `brief briefe letter letters schreiben blatt blätter sheet sheets formular formulare form forms antrag anträge application rechnung rechnungen invoice invoices quittung beleg belege receipt receipts vertrag verträge contract contracts angebot offer bestätigung confirmation bescheid notiz notizen note notes liste listen list teil teile part parts kapitel chapter abschnitt section übung übungen übungsblatt exercise exercises aufgabe aufgaben assignment homework hausübung lösung lösungen solution solutions klausur prüfung exam quiz protokoll protokolle minutes report reports bericht berichte präsentation presentation slides folien info infos information informationen daten data tabelle table mappe ordner folder nummer number buch book artikel article paper papers muster beispiel example unit woche week monat month jahr year text texte kontoauszug auszug statement ticket tickets karte card mail email nachricht message plan pläne zettel post unterlagen unterlage beilage beilagen original privat private wichtig important sonstiges misc neue neuer unbenanntes unbenannter merkblatt handout nachweis nachweise projekt projekte project einladung invitation worksheet arbeitsblatt skript script vorlage template übersicht overview zusammenfassung summary anleitung manual zertifikat certificate urkunde mitschrift mitschriften kopien kurs course klasse gruppe group team vorlesung lecture einheit termin sitzung session meeting besprechung ergebnis ergebnisse result results dossier akte fall case thema topic titel title name export`,
);
const stemOf = (filename: string) =>
  splitName(filename.normalize('NFC'))
    .stem.replace(/\s*\(\d+\)$/, '')
    .toLowerCase();
/** `Lab sheet 8 (1).pdf` and `Lab Sheet 9.pdf` -> `lab sheet #`. null: the name says nothing or has no number to count on. */
export function seriesKey(filename: string): string | null {
  if (saysNothing(filename, DEVICES)) return null;
  const stem = stemOf(filename);
  return /\p{N}/u.test(stem)
    ? stem
        .replace(/\p{N}+/gu, '#')
        .replace(/[\s_.-]+/g, ' ')
        .trim()
    : null;
}
/** Does the name itself say what the series is about (`Chorprobe 3`), or only what kind of document it is (`Brief 3`)? */
export const tellsTopic = (key: string) =>
  (key.match(/\p{L}{4,}/gu) ?? []).some(
    w =>
      !w.includes('scan') &&
      !KINDS.has(w) &&
      !DEVICES.has(w) &&
      !LITTLE.has(w) &&
      !Object.hasOwn(MONTHS, w) &&
      !saysNothing(w),
  );
/** `Sheet_01` and `Sheet 1 (2)` carry the same number. */
const numbers = (filename: string) =>
  (stemOf(filename).match(/\p{N}+/gu) ?? []).map(n => n.replace(/^0+(?=.)/, '')).join('.');
/** The same document twice: the same words, or without any words the same size. */
const copies = (a: Example, b: Example) =>
  a.features.size === b.features.size &&
  (a.features.size
    ? [...a.features].every(([k, n]) => b.features.get(k) === n)
    : a.size !== undefined && a.size === b.size);

export interface Limits {
  /** Similar: this close to one sorted file and `margin` ahead of every other folder. */ minSimilarity: number;
  margin: number;
  /** Fewer distinct words than this (without the little ones) say nothing about a document. */ minFeatures: number /** Sorted files with that many words needed before words are compared at all. */;
  minExamples: number;
  minSeries: number /** What a numbered file must have in common with its series when both have text. */;
  seriesSimilarity: number;
}
/** Measured: unrelated German and English letters reach 0.06, unrelated sorted files in different folders 0.21. */
export const LIMITS: Limits = {
  minSimilarity: 0.4,
  margin: 0.2,
  minFeatures: 8,
  minExamples: 10,
  minSeries: 2,
  seriesSimilarity: 0.2,
};
/** How close `q` is to every example that has enough text. Words that many sorted files use count little; files without text must not count as "does not use this word". */
export function similarities(q: Features, examples: Example[], limits: Limits = LIMITS): Map<Example, number> {
  const out = new Map<Example, number>(),
    readable = examples.filter(e => e.features.size >= limits.minFeatures);
  if (q.size < limits.minFeatures) return out;
  const df = new Map<number, number>();
  for (const e of readable) for (const k of e.features.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  const weight = (k: number, n: number) =>
    (1 + Math.log(n)) * Math.log((readable.length + 1) / ((df.get(k) ?? 0) + 0.5));
  const norm = (f: Features) => {
      let s = 0;
      for (const [k, n] of f) s += weight(k, n) ** 2;
      return Math.sqrt(s) || 1;
    },
    qn = norm(q);
  for (const e of readable) {
    let dot = 0;
    for (const [k, n] of q) {
      const m = e.features.get(k);
      if (m) dot += weight(k, n) * weight(k, m);
    }
    out.set(e, dot / (qn * norm(e.features)));
  }
  return out;
}
const teaches = (e: Example) => !e.doubtful && !e.silent;
/**
 * The folder to suggest for a document according to the files a person has already sorted, or null. This must never move a file: two documents can share a frame (letterhead, disclaimer, form)
 * or a name pattern (`Anmeldung 3`) and nothing else, and neither word counts nor name lists can tell that from the same topic.
 * 1. Series: at least two differently numbered, different files with the same name pattern, all in one folder. The name must tell the topic and carry a plain counting number, and the text must fit where both sides have some.
 * 2. Similar: very close to one sorted file, and clearly closer than to any file in another folder. Off while the folders are not read well enough (`complete` false): their files could not object.
 * A doubtful or silent file never teaches, but when it is the closest one, or lies elsewhere under the same pattern, nothing is learned.
 */
export function learnedRoute(
  filename: string,
  text: string | Features,
  examples: Example[],
  limits: Limits = LIMITS,
  complete = true,
): Learned | null {
  const q = typeof text === 'string' ? features(text) : text,
    sims = similarities(q, examples, limits),
    ranked = [...sims].sort((a, b) => b[1] - a[1]);
  const other = (route: string) => ranked.find(([e]) => e.route !== route)?.[1] ?? 0,
    series = seriesOf(filename, examples, limits);
  if (series) {
    const readable = series.filter(e => e.features.size >= limits.minFeatures),
      top = Math.max(0, ...readable.map(e => sims.get(e) ?? 0)),
      { route, name } = series[0]!;
    if (!readable.length || !q.size || (top >= limits.seriesSimilarity && other(route) - top < limits.margin / 2))
      return { route, how: 'series', like: name };
  }
  const [first, s1 = 0] = ranked[0] ?? [];
  return first &&
    teaches(first) &&
    complete &&
    sims.size >= limits.minExamples &&
    s1 >= limits.minSimilarity &&
    s1 - other(first.route) >= limits.margin
    ? { route: first.route, how: 'similar', like: first.name }
    : null;
}
/** The sorted files that `filename` continues by its name, or null. */
function seriesOf(filename: string, examples: Example[], limits: Limits): Example[] | null {
  const key = seriesKey(filename);
  if (!key || !tellsTopic(key) || !/^\d{1,3}$/.test(numbers(filename))) return null;
  const same = examples.filter(e => seriesKey(e.name) === key),
    teachers = same.filter(teaches);
  if (same.some(e => e.route !== same[0]!.route || e.unread)) return null;
  const different = teachers.filter((e, i) => !teachers.slice(0, i).some(x => copies(x, e)));
  return new Set(different.map(e => numbers(e.name))).size >= limits.minSeries ? teachers : null;
}
