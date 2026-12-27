import { createHash } from 'node:crypto';
import type { Dirent, Stats } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ruleMatch } from './classifier';
import type { Config } from './config';
import { ExtractError, isDocument, extract as realExtract } from './extract';
import { deriveHistory, pendingIntents, readRawHistory, undoable } from './history';
import { type Example, FEATURES_VERSION, type Features, features, type Learned, LIMITS, learnedRoute } from './learn';
import { log } from './log';
import { assertDestDir, key, type Layout } from './paths';
import { HelperError } from './process';
import { readJson, writeJsonAtomic } from './state';

/** At most this many files per folder (the newest ones) are looked at, with its subfolders down to this depth. Beyond that, words are not compared: the files left out could not object. */
const PER_FOLDER = 1000,
  DEPTH = 5;
/** One run reads new examples for about this long, then goes on with what it has; the rest follows in later runs. `learn` reads everything. */
const READ_SECONDS = 20,
  READ_TIMEOUT_MS = 10_000;
/** So many files are read at the same time: nearly four times as fast as one by one, with cores to spare. */
const AT_ONCE = 4;
/** A file that could not be read in time is left alone for a day, or it would use up the reading time of every run. */
const RETRY_MS = 86_400_000;
/** A file that cloudtidy filed itself (rule, model or this very step) teaches only after it has stayed where it is for this long: it must not learn its own mistakes. */
const CONFIRMED_AFTER_DAYS = 14;
/** More unread files than this share in any folder: they could not object to a match, so words are not compared yet. */
const MAX_UNREAD = 0.1;
/** The self-test asks about this many files, spread over all folders (its cost grows with the square). */
const SELF_TEST = 300;

interface Entry {
  route: string;
  size: number;
  mtimeMs: number;
  ino: number /** Word statistics as `hash:count` in base 36; empty: no readable text. */;
  f: string /** The route a rule gives for the text alone, and the rules that were asked. */;
  rule?: string;
  rules: string /** Not read in time: try again after this. `f` is then what was known before, if anything. */;
  retry?: number;
}
interface Saved {
  v: typeof FEATURES_VERSION /** OCR helper build: files without text are read again when it changes. */;
  ocr: string;
  entries: Record<string, Entry>;
}
export interface Learner {
  digest: string;
  examples: Example[];
  unread: number /** Why words are not compared: files that could object are not known. */;
  gap:
    | 'unread_files'
    | 'too_many_files'
    | null /** Files were skipped because the OCR helper is not built or cannot be started. */;
  noOcr: boolean /** `self`: a file that is itself among the examples (`classify` on a sorted file). */;
  find(filename: string, text: string, self?: string): Learned | null;
}
export interface LearnerOptions {
  layout: Layout;
  config: Config;
  file: string;
  history: string;
  save: boolean;
  extract?: (file: string, config: Config) => Promise<string>;
  now?: () => number /** `learn`: read every file now, also those iCloud has to download first. */;
  all?: boolean;
}

const pack = (f: Features) => [...f].map(([k, n]) => `${k.toString(36)}:${n.toString(36)}`).join(' ');
const unpack = (s: string): Features =>
  new Map(
    s
      ? s.split(' ').map(p => {
          const [k, n] = p.split(':');
          return [parseInt(k!, 36), parseInt(n!, 36)];
        })
      : [],
  );
const valid = (e: unknown): e is Entry => {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const x = e as Record<string, unknown>,
    num = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  return (
    typeof x.route === 'string' &&
    [x.size, x.mtimeMs, x.ino].every(num) &&
    (x.rule === undefined || typeof x.rule === 'string') &&
    typeof x.rules === 'string' &&
    (x.retry === undefined || num(x.retry)) &&
    typeof x.f === 'string' &&
    x.f.length <= 40_000 &&
    /^(?:[0-9a-z]{1,7}:[0-9a-z]{1,3}(?: (?!$)|$))*$/.test(x.f)
  );
};
async function load(o: LearnerOptions, ocr: string): Promise<Record<string, Entry>> {
  const raw = await readJson<Partial<Saved>>(o.file),
    ok: Record<string, Entry> = Object.create(null);
  if (raw?.v === FEATURES_VERSION && raw.entries && typeof raw.entries === 'object')
    for (const [k, e] of Object.entries(raw.entries)) {
      if (
        !valid(e) ||
        (!e.f && raw.ocr !== ocr) ||
        !o.config.routes.some(r => r.id === e.route) ||
        (e.rule !== undefined && !o.config.routes.some(r => r.id === e.rule))
      )
        continue;
      ok[k] = e;
    }
  return ok;
}
/** Files that cloudtidy filed recently and that are still there (also moves a crash left unsettled): not confirmed by anyone yet. */
async function unconfirmed(history: string, now: number): Promise<Set<string>> {
  const raw = await readRawHistory(history);
  const recent = [...undoable(deriveHistory(raw)), ...pendingIntents(raw)].filter(
    m => m.outcome === 'moved' && !(now - Date.parse(m.time) >= CONFIRMED_AFTER_DAYS * 86_400_000),
  );
  return new Set(recent.map(m => key(m.destination)));
}
const sameVersion = (a: Entry, b: Entry) =>
  a.route === b.route && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
async function build(o: LearnerOptions): Promise<Learner> {
  const now = (o.now ?? Date.now)(),
    t0 = performance.now(),
    config = o.all ? o.config : { ...o.config, timeoutMs: Math.min(o.config.timeoutMs, READ_TIMEOUT_MS) };
  const ocr = await stat(config.ocr).then(
      s => `${s.size}:${s.mtimeMs}`,
      () => 'none',
    ),
    rules = createHash('sha256')
      .update(JSON.stringify(config.routes.filter(r => !r.pictures).map(r => [r.id, r.patterns])))
      .digest('hex')
      .slice(0, 16);
  const old = await load(o, ocr),
    changed = new Map<string, Entry>(),
    skip = await unconfirmed(o.history, now),
    examples: Example[] = [],
    sums: string[] = [];
  const gone = new Set<string>();
  let reading = true,
    gap: Learner['gap'] = null,
    noOcr = false,
    unread = 0;
  const folders = new Set(o.config.routes.map(r => r.folder.normalize('NFC')));
  let saving: Promise<void> = Promise.resolve();
  const save = () => (saving = saving.then(write)); // one after the other: several files are read at the same time
  const write = async () => {
    if (!o.save || !(changed.size || gone.size)) return;
    const news = [...changed],
      away = [...gone];
    changed.clear();
    gone.clear();
    // What is on disk stays unless this run has just read the file: a folder may be missing right now, and `learn` (no lock) may have read files in the meantime.
    const entries = await load(o, ocr);
    for (const [k, e] of news) {
      const t = entries[k];
      if (!(e.retry !== undefined && t && t.retry === undefined && sameVersion(t, e))) entries[k] = e;
    }
    for (const k of away) delete entries[k];
    await writeJsonAtomic(o.file, { v: FEATURES_VERSION, ocr, entries } satisfies Saved).catch(e =>
      log(`examples not saved, continuing: ${(e as NodeJS.ErrnoException).code ?? 'error'}`),
    );
  };
  for (const r of o.config.routes) {
    if (r.pictures) continue; // photos teach nothing about documents, and there can be thousands
    const dir = join(o.layout.root, ...r.folder.split('/'));
    let names: Dirent[];
    try {
      await assertDestDir(o.layout, o.config, dir);
      names = await readdir(dir, { withFileTypes: true });
    } catch {
      if (Object.values(old).some(e => e.route === r.id)) gap ??= 'unread_files';
      continue;
    } // missing right now, a symlink, unreadable: nothing to learn from, nothing to forget, and its files cannot object
    const found: { name: string; id: string; path: string; sub: boolean; s: Stats }[] = [],
      here = new Set<string>();
    const walk = async (at: string, rel: string, entries: Dirent[], depth: number): Promise<void> => {
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const id = `${rel}/${e.name.normalize('NFC')}`, // by route, not by folder: a folder that gets a new name keeps its examples
          path = join(at, e.name);
        if (e.isDirectory()) {
          // another route's folder, code dependencies and packages (`Buch.pages`, but not `1. Semester`) are not subfolders of this one
          if (
            folders.has(r.folder.normalize('NFC') + id.slice(r.id.length)) ||
            e.name === 'node_modules' ||
            /^\.[a-z][a-z0-9]{1,11}$/i.test(extname(e.name))
          )
            continue;
          const inside = depth < DEPTH ? await readdir(path, { withFileTypes: true }).catch(() => null) : null;
          if (inside) await walk(path, id, inside, depth + 1);
          else gap ??= 'unread_files';
        } else if (e.isFile() && (!depth || isDocument(e.name))) {
          here.add(id);
          const s = await lstat(path).catch(() => null);
          if (s?.isFile() && s.size > 0) found.push({ name: e.name, id, path, sub: depth > 0, s });
        }
      }
    };
    await walk(dir, r.id, names, 0);
    if (found.length > PER_FOLDER) gap = 'too_many_files';
    for (const [k, e] of Object.entries(old)) if (e.route === r.id && !here.has(k)) gone.add(k);
    let missing = 0,
      readable = 0;
    const files = found.sort((a, b) => b.s.mtimeMs - a.s.mtimeMs).slice(0, PER_FOLDER);
    /** What is known about a file now: from before, or because it is read here. */
    const learn = async ({ id, path, s }: (typeof files)[number]): Promise<Entry | null> => {
      const was = old[id],
        base = { route: r.id, size: s.size, mtimeMs: s.mtimeMs, ino: s.ino, rules, f: '' },
        known = was && sameVersion(was, base) ? was : null;
      let mine: Entry | null = known;
      const away = process.platform === 'darwin' && s.blocks === 0; // iCloud has evicted it: reading would download it
      const due =
        (!known || known.rules !== rules || known.retry !== undefined) &&
        (o.all || !(known?.retry !== undefined && now < known.retry)); // new, not read in time, or the rules have changed; what is known counts until then
      if (due && reading && !o.all && performance.now() - t0 > READ_SECONDS * 1000) reading = false;
      if (due && reading && (o.all || !away))
        try {
          const text = await (o.extract ?? realExtract)(path, config),
            rule = ruleMatch('', text, config)?.route.id;
          mine = { ...base, f: pack(features(text)), ...(rule ? { rule } : {}) };
        } catch (e) {
          if (e instanceof HelperError && (e.message === 'helper_missing' || e.message === 'helper_unavailable'))
            noOcr = true; // files with a text of their own can still be read
          else if (e instanceof ExtractError || (o.all && !known?.f))
            mine = base; // unreadable for good, or not even in the full time that `learn` allows: its name still counts
          else mine = { ...(known ?? base), retry: now + RETRY_MS };
        }
      if (mine && mine !== known) {
        changed.set(id, mine);
        if (o.all && changed.size >= 25) await save();
      }
      return mine;
    };
    const entries: (Entry | null)[] = [],
      todo = files.entries();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (const [n, f] of todo) entries[n] = await learn(f);
      }),
    );
    for (const [n, { name, id, path, sub, s }] of files.entries()) {
      const mine = entries[n]!;
      const blank = !mine || (mine.retry !== undefined && !mine.f);
      if (blank) missing++;
      else if (mine!.f) readable++;
      const doubtful =
        mine?.rule && mine.rules === rules && mine.rule !== r.id && ruleMatch(name, '', config)?.route.id !== r.id
          ? mine.rule
          : undefined; // a name that fits the folder settles it
      const silent = sub ? ('subfolder' as const) : skip.has(key(path)) ? ('unconfirmed' as const) : undefined;
      examples.push({
        route: r.id,
        name,
        path,
        size: s.size,
        features: unpack(mine?.f ?? ''),
        ...(doubtful ? { doubtful } : {}),
        ...(silent ? { silent } : {}),
        ...(blank ? { unread: true } : {}),
      });
      sums.push(JSON.stringify([id, r.id, s.size, s.mtimeMs, mine?.f, blank, doubtful, silent]));
    }
    unread += missing;
    if (missing > (missing + readable) * MAX_UNREAD) gap ??= 'unread_files';
  }
  await save();
  return {
    digest: createHash('sha256')
      .update(`${gap}\n${sums.sort().join('\n')}`)
      .digest('hex')
      .slice(0, 16),
    examples,
    unread,
    gap,
    noOcr,
    find: (filename, text, self) =>
      learnedRoute(filename, text, self ? examples.filter(e => key(e.path!) !== key(self)) : examples, LIMITS, !gap),
  };
}
/** Looks at the sorted folders once, when the first file needs it. It can only ever help: any problem means "nothing learned", never a failed run. */
export function folderLearner(o: LearnerOptions): () => Promise<Learner | null> {
  let once: Promise<Learner | null> | null = null;
  return () =>
    (once ??= build(o).catch(e => {
      log(`could not learn from the sorted folders, continuing: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
      return null;
    }));
}
export interface LearnReport {
  /** Are words compared at all yet, and if not, why? */ comparing:
    | 'yes'
    | 'too_few_readable'
    | 'unread_files'
    | 'too_many_files';
  unread: number;
  folders: { folder: string; examples: number; readable: number }[];
  total: number;
  tested: number /** The right folder would be suggested, and a wrong one. */;
  right: number;
  wrong: number /** Files that a rule or the other files would put elsewhere. `like` null: a rule. */;
  misplaced: { file: string; folder: string; fits: string; like: string | null }[];
}
/** Hides the examples in turn and asks what the others say about them. */
export function selfTest(l: Learner, config: Config): LearnReport {
  const folder = (id: string) => config.routes.find(r => r.id === id)!.folder,
    misplaced: LearnReport['misplaced'] = [],
    mine = l.examples.filter(e => !e.silent),
    step = Math.ceil(mine.length / SELF_TEST) || 1,
    tested = mine.filter((_, i) => i % step === 0);
  let right = 0,
    wrong = 0;
  for (const e of mine)
    if (e.doubtful) misplaced.push({ file: e.name, folder: folder(e.route), fits: folder(e.doubtful), like: null });
  for (const e of tested) {
    const f = learnedRoute(
      e.name,
      e.features,
      l.examples.filter(x => x !== e),
      LIMITS,
      !l.gap,
    );
    if (!f) continue;
    if (f.route === e.route || f.route === e.doubtful) {
      right++;
      continue;
    }
    wrong++;
    if (!e.doubtful) misplaced.push({ file: e.name, folder: folder(e.route), fits: folder(f.route), like: f.like });
  }
  const comparing = l.gap
    ? l.gap
    : l.examples.filter(e => e.features.size >= LIMITS.minFeatures).length < LIMITS.minExamples
      ? 'too_few_readable'
      : 'yes';
  return {
    comparing,
    unread: l.unread,
    folders: config.routes
      .filter(r => !r.pictures)
      .map(r => {
        const m = mine.filter(e => e.route === r.id);
        return { folder: r.folder, examples: m.length, readable: m.filter(e => e.features.size > 0).length };
      }),
    total: mine.length,
    tested: tested.length,
    right,
    wrong,
    misplaced,
  };
}
