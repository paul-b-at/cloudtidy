import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Route {
  id: string;
  folder: string;
  description: string;
  /** Invoice/contract style `YYYY-MM-DD_Sender-DocType.ext` renaming (only after deterministic validation). */
  rename: boolean;
  /** Document type label used in standardized names (required when `rename` is true). */
  docType?: string;
  /** Tier-1 regular expressions (case-insensitive, unicode), matched as whole words (see routePatterns). Exactly one matching route is "definite" and final. */
  patterns: string[];
  /** Optional model-route evidence (same syntax and whole-word matching as `patterns`). When the MODEL picks this route, it is accepted only if at least one evidence pattern matches the file name or text; otherwise the file goes to review (`model_route_unverified:<id>`). Evidence never triggers Tier 1. */
  evidence?: string[];
  /** With `naming.datePrefix`: documents in this folder get their (checked) date in front of the name. */
  datePrefix?: boolean;
  /** The folder for pictures: images and scanned photos that neither a rule nor the model could place and that do not look like a document. At most one route; never offered to the model, and it has no keywords. */
  pictures?: boolean;
}
/** A sender recognised deterministically in invoice/contract text (no model call). `aliases` are other spellings of the same organisation. */
export interface KnownSender {
  name: string;
  aliases: string[] /** An ordinary word as well as a company (Drei, Magenta, Verbund, Allianz): only counts in the letterhead window or before a company suffix. */;
  commonWord?: boolean;
}
export interface Config {
  version: 1;
  root: string;
  /** The folder in `root` that is sorted, and the folder in it for files that need a person. Plain names. */
  inbox: string;
  review: string;
  classifier: string;
  ocr: string;
  timeoutMs: number;
  routes: Route[];
  /** Extra app-container names; added to the built-in blocklist, never replacing it. */
  blocklist: string[];
  stateDir: string;
  logDir: string;
  /** Stability debounce: size+mtime must be unchanged across this interval. */
  debounceMs: number;
  /** Extra debounce rounds for files still changing after the shared debounce (default 0: they are reported as pending and retried on the next trigger). */
  stabilityRetries: number;
  /** An empty file unchanged for this long is sent to review (until then it is pending). */
  emptyGraceMinutes: number;
  /** Extra model attempts after a transient helper failure (timeout/unavailable/crash). */
  classifierRetries: number;
  /** How long `run`/`sweep`/`undo` wait for another cloudtidy process before giving up. */
  lockWaitMs: number;
  /** Time budget of one run/sweep (seconds): no new file is started once it is spent; the rest waits, untouched, for the next run. */
  maxRunSeconds: number;
  naming: { datePrefix: boolean };
  /** Files that would go to review are compared with the ones already sorted (learn.ts). */
  learnFromFolders: boolean;
  daemon: { apply: boolean; notify: boolean; intervalSec: number };
  /** Files that need the model while it is unavailable/busy stay pending in `_Inbox` for this long, then go to review. */
  model: { maxDeferHours: number };
  knownSenders: KnownSender[];
  /** Everything that moves files or creates folders refuses when `root` is not iCloud Drive unless this is true (test fixtures, deliberate non-iCloud use). */
  allowNonICloudRoot: boolean;
}

/** Native app containers + archive. Config can add names; it cannot remove these. */
export const BUILTIN_BLOCKLIST = [
  '_Archiv',
  '_Archive',
  'Pages',
  'Keynote',
  'Numbers',
  'Obsidian',
  'Goodnotes',
  'Shortcuts',
  'Preview',
  'TextEdit',
  'Automator',
  'Script Editor',
  'QuickTime Player',
  'Scriptable',
];
const TOP_KEYS = new Set([
  'version',
  'root',
  'inbox',
  'review',
  'classifier',
  'ocr',
  'timeoutMs',
  'routes',
  'blocklist',
  'stateDir',
  'logDir',
  'debounceMs',
  'stabilityRetries',
  'classifierRetries',
  'lockWaitMs',
  'maxRunSeconds',
  'naming',
  'learnFromFolders',
  'daemon',
  'model',
  'knownSenders',
  'allowNonICloudRoot',
  'emptyGraceMinutes',
]);
const ROUTE_KEYS = new Set([
  'id',
  'folder',
  'description',
  'rename',
  'docType',
  'patterns',
  'evidence',
  'pictures',
  'datePrefix',
]);

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** `bun test` sets NODE_ENV. Only then may a config or a variable name other helper programs. */
export const TESTING = process.env.NODE_ENV === 'test';
/** The helpers belong to the checkout. They are not an option: a shared config could otherwise start any program with your documents. */
const HELPERS = { classifier: join(repoRoot, 'bin/classify'), ocr: join(repoRoot, 'bin/ocr') };
export function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
/** Longest file or folder name (UTF-16 units) cloudtidy reads or writes. */
export const MAX_NAME = 160;
/** Filename/segment safety: no separators, control/C1/bidi-override/zero-width-space/line-separator chars, leading dot, edge whitespace. ZWJ/ZWNJ/LRM/RLM stay legal (emoji, Persian). */
export function safeName(x: unknown): x is string {
  return (
    typeof x === 'string' &&
    x.length > 0 &&
    x.length <= MAX_NAME &&
    x === x.trim() &&
    !x.startsWith('.') &&
    x !== '..' &&
    !/[\\/:\x00-\x1f\x7f-\x9f\u200b\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(x)
  );
}
/** Names are the same folder on APFS when they differ only in case or in how an umlaut is stored. */
export const nameKey = (s: string) => s.normalize('NFC').toLowerCase();
function intIn(x: unknown, def: number, min: number, max: number, what: string): number {
  if (x === undefined) return def;
  if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max)
    throw Error(
      `Invalid configuration: "${what}" must be a whole number from ${min} to ${max} (found ${JSON.stringify(x)})`,
    );
  return x;
}
function bool(x: unknown, def: boolean, what: string): boolean {
  if (x === undefined) return def;
  if (typeof x !== 'boolean')
    throw Error(`Invalid configuration: "${what}" must be true or false (found ${JSON.stringify(x)})`);
  return x;
}
const SENDER_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} .&'-]{0,59}$/u;
function parseSenders(x: unknown): KnownSender[] {
  if (x === undefined) return [];
  if (!Array.isArray(x) || x.length > 200)
    throw Error('Invalid configuration: "knownSenders" must be a list of at most 200 entries');
  return x.map(v => {
    if (!record(v) || typeof v.name !== 'string' || !SENDER_LABEL.test(v.name) || v.name.length < 2)
      throw Error(
        'Invalid configuration: "knownSenders[].name" must be a 2-60 character name (letters, digits, space . & \' -) and an object with name/aliases only',
      );
    for (const k of Object.keys(v))
      if (k !== 'name' && k !== 'aliases' && k !== 'commonWord')
        throw Error(`Invalid configuration: unknown knownSenders key "${k}"`);
    const aliases = v.aliases ?? [];
    if (
      !Array.isArray(aliases) ||
      aliases.length > 8 ||
      !aliases.every(a => typeof a === 'string' && SENDER_LABEL.test(a) && a.length >= 2)
    )
      throw Error(
        'Invalid configuration: "knownSenders[].aliases" must be a list of at most 8 names of 2-60 characters (letters, digits, space . & \' -)',
      );
    if (v.commonWord !== undefined && typeof v.commonWord !== 'boolean')
      throw Error('Invalid configuration: "knownSenders[].commonWord" must be true or false');
    return { name: v.name, aliases: aliases as string[], ...(v.commonWord ? { commonWord: true } : {}) };
  });
}
/** Short texts that make a pattern explode if any do: every character and every word of the pattern itself, repeated. They grow in steps, so that the first slow one is not very slow. */
function hardTexts(pattern: string): string[] {
  const p = pattern.replace(/\\p\{[^}]*\}/giu, 'a'),
    chars = [...new Set([...p, ...'a1 -.'])],
    words = [...new Set(p.match(/\p{L}{2,}/gu))].flatMap(w => [w, `${w} `]);
  const repeated = (list: string[], times: number[]) => times.flatMap(n => list.map(s => `${s.repeat(n)}!\n`));
  return [...repeated(chars, [28, 45, 70, 100]), ...repeated(['a ', 'ab-', 'A.', 'ab1 ', ...words], [10, 18, 28])];
}
/**
 * A pattern like `(a+)+b` doubles its work with every character. Bun before 1.5 gives up after about 0.4 s and reports "no match", so such a rule would silently
 * do nothing. On such short texts every other pattern needs far less than a millisecond, also on a slow Mac.
 * Newer versions switch to a safe method and remember that for the pattern: `(?:)` makes the second try a new pattern.
 */
function tooSlow(first: RegExp, pattern: string): boolean {
  const slow = (re: RegExp, text: string) => {
    const start = performance.now();
    re.test(text);
    return performance.now() - start > 100;
  };
  return hardTexts(pattern).some(t => slow(first, t) && slow(new RegExp(`${first.source}(?:)`, 'iu'), t));
}
export function validateConfig(x: unknown): Config {
  if (!record(x)) throw Error('Invalid configuration: the file must contain a JSON object');
  if (x.version !== 1) throw Error(`Invalid configuration: "version" must be 1 (found ${JSON.stringify(x.version)})`);
  if (typeof x.root !== 'string' || !x.root)
    throw Error('Invalid configuration: "root" must be a non-empty path string');
  for (const k of ['classifier', 'ocr'] as const)
    if (x[k] !== undefined && !(TESTING && typeof x[k] === 'string' && x[k]))
      throw Error(
        `Invalid configuration: "${k}" is not an option any more; remove the line (cloudtidy only starts its own helpers)`,
      );
  if (!Number.isInteger(x.timeoutMs) || Number(x.timeoutMs) < 100 || Number(x.timeoutMs) > 120000)
    throw Error(
      `Invalid configuration: "timeoutMs" must be a whole number of milliseconds from 100 to 120000 (found ${JSON.stringify(x.timeoutMs)})`,
    );
  if (!Array.isArray(x.routes) || !x.routes.length || x.routes.length > 32)
    throw Error('Invalid configuration: "routes" must be a list of 1 to 32 routes');
  for (const k of Object.keys(x)) if (!TOP_KEYS.has(k)) throw Error(`Invalid configuration: unknown key "${k}"`);
  const plainName = (k: 'inbox' | 'review', def: string): string => {
    const v = x[k] ?? def;
    if (!safeName(v) || v.includes('~'))
      throw Error(`Invalid configuration: "${k}" must be a plain folder name (found ${JSON.stringify(v)})`);
    return v;
  };
  const inbox = plainName('inbox', '_Inbox'),
    review = plainName('review', 'Needs_Review');
  const ids = new Set<string>(),
    folders = new Set<string>(),
    routes: Route[] = [];
  for (const [n, v] of x.routes.entries()) {
    const at = `routes[${n}]${record(v) && typeof v.id === 'string' ? ` ("${v.id.slice(0, 40)}")` : ''}`,
      bad = (why: string): never => {
        throw Error(`Invalid configuration: ${at}: ${why}`);
      };
    if (!record(v)) bad('must be an object');
    for (const k of Object.keys(v))
      if (!ROUTE_KEYS.has(k))
        bad(`unknown key ${JSON.stringify(k.slice(0, 40))} (allowed: ${[...ROUTE_KEYS].join(', ')})`); // a typo ("evidance") must not silently switch a safeguard off
    if (typeof v.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(v.id))
      bad('"id" must be 1-32 lowercase letters, digits, "_" or "-", starting with a letter');
    if (v.id === 'review') bad('"id" must not be "review" (reserved)');
    if (ids.has(v.id as string)) bad('"id" is used twice');
    if (typeof v.folder !== 'string' || isAbsolute(v.folder)) bad('"folder" must be a relative path like "01_Studies"');
    const parts = (v.folder as string).split('/');
    if (!parts.every(seg => safeName(seg) && !seg.includes('~')))
      bad('"folder" has an unsafe segment (separator, control character, leading dot, "~" or surrounding space)');
    if (nameKey(parts[0]!) === nameKey(inbox)) bad(`"folder" must not be inside the inbox "${inbox}"`);
    if (folders.has(nameKey(v.folder as string))) bad('"folder" is used by another route');
    if (typeof v.description !== 'string' || !v.description.length || v.description.length > 240)
      bad('"description" must be 1-240 characters');
    if (typeof v.rename !== 'boolean') bad('"rename" must be true or false');
    if (v.rename && (typeof v.docType !== 'string' || !/^[\p{L}][\p{L}\p{N}-]{0,30}$/u.test(v.docType)))
      bad('"docType" (letters, digits, "-", up to 31 characters) is required when "rename" is true');
    if (!v.rename && v.docType !== undefined) bad('"docType" only applies to routes with "rename": true');
    const regexList = (key: 'patterns' | 'evidence'): string[] => {
      const list = v[key] ?? [];
      if (!Array.isArray(list) || list.length > 16) bad(`"${key}" must be a list of at most 16 regular expressions`);
      for (const [j, p] of (list as unknown[]).entries()) {
        if (typeof p !== 'string' || !p || p.length > 400)
          bad(`"${key}[${j}]" must be a non-empty string of at most 400 characters`);
        let re: RegExp;
        try {
          re = new RegExp(wholeWord(p as string), 'iu');
        } catch (e) {
          bad(
            `"${key}[${j}]" is not a valid regular expression (${(e as Error).message.replace(/^Invalid regular expression: /, '').slice(0, 120)})`,
          );
        }
        if (re!.test('')) bad(`"${key}[${j}]" matches the empty string (it would match every document)`);
        if (tooSlow(re!, p as string))
          bad(`"${key}[${j}]" takes too long on some texts (nested repeats such as "(a+)+"?)`);
      }
      return list as string[];
    };
    const patterns = regexList('patterns'),
      evidence = regexList('evidence');
    if (v.pictures !== undefined && typeof v.pictures !== 'boolean') bad('"pictures" must be true or false');
    if (v.pictures && (patterns.length || evidence.length || v.rename))
      bad('a route with "pictures": true takes no "patterns" or "evidence" and no "rename"');
    if (v.pictures && routes.some(r => r.pictures)) bad('only one route can have "pictures": true');
    if (v.datePrefix !== undefined && typeof v.datePrefix !== 'boolean') bad('"datePrefix" must be true or false');
    ids.add(v.id as string);
    folders.add(nameKey(v.folder as string));
    routes.push({
      id: v.id as string,
      folder: v.folder as string,
      description: v.description as string,
      rename: v.rename as boolean,
      ...(v.rename ? { docType: v.docType as string } : {}),
      patterns,
      ...(evidence.length ? { evidence } : {}),
      ...(v.pictures ? { pictures: true } : {}),
      ...(v.datePrefix ? { datePrefix: true } : {}),
    });
  }
  const blocklist = x.blocklist ?? [];
  if (!Array.isArray(blocklist) || blocklist.length > 64 || !blocklist.every(safeName))
    throw Error('Invalid configuration: "blocklist" must be a list of at most 64 plain folder names');
  const own = new Set([inbox, review, ...routes.flatMap(r => r.folder.split('/'))].map(nameKey));
  for (const b of blocklist as string[])
    if (own.has(nameKey(b)))
      throw Error(`Invalid configuration: "blocklist" must not contain "${b}": cloudtidy sorts into that folder`);
  for (const b of BUILTIN_BLOCKLIST)
    if (own.has(nameKey(b)))
      throw Error(
        `Invalid configuration: no folder can be called "${b}": cloudtidy never touches a folder of that name`,
      );
  const naming = x.naming ?? {},
    daemon = x.daemon ?? {},
    model = x.model ?? {};
  for (const [k, v] of [
    ['naming', naming],
    ['daemon', daemon],
    ['model', model],
  ] as const)
    if (!record(v)) throw Error(`Invalid configuration: "${k}" must be an object`);
  if (!record(naming) || !record(daemon) || !record(model)) throw Error('Invalid configuration');
  for (const k of Object.keys(model))
    if (k !== 'maxDeferHours') throw Error(`Invalid configuration: unknown model key "${k}"`);
  const knownSenders = parseSenders(x.knownSenders);
  for (const k of Object.keys(naming))
    if (k !== 'datePrefix') throw Error(`Invalid configuration: unknown naming key "${k}"`);
  for (const k of Object.keys(daemon))
    if (!['apply', 'notify', 'intervalSec'].includes(k))
      throw Error(`Invalid configuration: unknown daemon key "${k}"`);
  const stateDir = x.stateDir ?? '~/Library/Application Support/cloudtidy',
    logDir = x.logDir ?? '~/Library/Logs/cloudtidy';
  if (typeof stateDir !== 'string' || !stateDir || typeof logDir !== 'string' || !logDir)
    throw Error('Invalid configuration: "stateDir" and "logDir" must be non-empty path strings');
  // A relative path would point somewhere else for every folder the command is started in (the LaunchAgent has its own): two state dirs, two locks.
  for (const [k, p] of [
    ['root', x.root as string],
    ['stateDir', stateDir],
    ['logDir', logDir],
  ] as const)
    if (!isAbsolute(p) && p !== '~' && !p.startsWith('~/'))
      throw Error(
        `Invalid configuration: "${k}" must be an absolute path or start with "~/" (found ${JSON.stringify(p)})`,
      );
  const debounceMs = intIn(x.debounceMs, 3000, 0, 60000, 'debounceMs'),
    stabilityRetries = intIn(x.stabilityRetries, 2, 0, 3, 'stabilityRetries'),
    maxRunSeconds = intIn(x.maxRunSeconds, 300, 60, 3600, 'maxRunSeconds');
  if (debounceMs * (stabilityRetries + 1) >= maxRunSeconds * 1000)
    throw Error(
      `Invalid configuration: waiting for stable files can take ${(debounceMs * (stabilityRetries + 1)) / 1000}s ("debounceMs" ${debounceMs} x ("stabilityRetries" ${stabilityRetries} + 1)), which uses up "maxRunSeconds" (${maxRunSeconds}) before any file is sorted`,
    );
  return {
    version: 1,
    root: x.root as string,
    inbox,
    review,
    classifier: (x.classifier as string | undefined) ?? HELPERS.classifier,
    ocr: (x.ocr as string | undefined) ?? HELPERS.ocr,
    timeoutMs: x.timeoutMs as number,
    routes,
    blocklist: blocklist as string[],
    stateDir,
    logDir,
    debounceMs,
    stabilityRetries,
    maxRunSeconds,
    emptyGraceMinutes: intIn(x.emptyGraceMinutes, 10, 0, 1440, 'emptyGraceMinutes'),
    classifierRetries: intIn(x.classifierRetries, 1, 0, 3, 'classifierRetries'),
    lockWaitMs: intIn(x.lockWaitMs, 30000, 0, 300000, 'lockWaitMs'),
    naming: { datePrefix: bool(naming.datePrefix, false, 'naming.datePrefix') },
    learnFromFolders: bool(x.learnFromFolders, true, 'learnFromFolders'),
    daemon: {
      apply: bool(daemon.apply, false, 'daemon.apply'),
      notify: bool(daemon.notify, true, 'daemon.notify'),
      intervalSec: intIn(daemon.intervalSec, 120, 60, 86400, 'daemon.intervalSec'),
    },
    model: { maxDeferHours: intIn(model.maxDeferHours, 24, 1, 720, 'model.maxDeferHours') },
    knownSenders,
    allowNonICloudRoot: bool(x.allowNonICloudRoot, false, 'allowNonICloudRoot'),
  };
}
/**
 * Longest a single file can take once it has been started: its text (one timeout), then the model ((retries + 1) calls plus the
 * 0.5 s, 1 s, ... pauses between them), then for an uncertain file the second pass: thorough OCR, a title, and the model again.
 * Once per run, reading new examples from the sorted folders adds up to 20 s plus one file (10 s). The lock is held for at most `maxRunSeconds` + this, because the budget is only checked between files.
 */
export const oneFileMaxSeconds = (c: Pick<Config, 'timeoutMs' | 'classifierRetries'>) =>
  Math.ceil(
    (c.timeoutMs * (2 * c.classifierRetries + 5) + 500 * c.classifierRetries * (c.classifierRetries + 1)) / 1000,
  ) + 30;
export const worstCaseLockSeconds = (c: Pick<Config, 'timeoutMs' | 'classifierRetries' | 'maxRunSeconds'>) =>
  c.maxRunSeconds + oneFileMaxSeconds(c);
export const expandHome = (s: string, base = process.cwd()) =>
  s === '~' ? homedir() : s.startsWith('~/') ? resolve(homedir(), s.slice(2)) : resolve(base, s);
export function resolvePaths(c: Config): Config {
  return {
    ...c,
    root: expandHome(c.root),
    classifier: expandHome(c.classifier, repoRoot),
    ocr: expandHome(c.ocr, repoRoot),
    stateDir: expandHome(c.stateDir),
    logDir: expandHome(c.logDir),
  };
}
/**
 * Tier-1 patterns match whole words only: no letter or digit may touch either end of the match (Unicode-aware, so "ü" counts as a
 * letter, unlike \\b). `_`, `-`, `.` and spaces separate words, so `Nethermoor_notes.txt` still matches `Nethermoor`. German compounds that should match
 * are spelled out in the pattern (e.g. `Rechnung(?:s\\p{L}*)?`).
 */
export const wholeWord = (p: string) => `(?<![\\p{L}\\p{N}])(?:${p})(?![\\p{L}\\p{N}])`;
const compiled = new WeakMap<Route, RegExp[]>(),
  compiledEvidence = new WeakMap<Route, RegExp[]>();
export function routeEvidence(route: Route): RegExp[] {
  let r = compiledEvidence.get(route);
  if (!r) {
    r = (route.evidence ?? []).map(p => new RegExp(wholeWord(p), 'iu'));
    compiledEvidence.set(route, r);
  }
  return r;
}
export function routePatterns(route: Route): RegExp[] {
  let r = compiled.get(route);
  if (!r) {
    r = route.patterns.map(p => new RegExp(wholeWord(p), 'iu'));
    compiled.set(route, r);
  }
  return r;
}
