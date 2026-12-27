import { createHash } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from './classifier';
import type { Config } from './config';
import { log } from './log';

export const stateFiles = (c: Config) => ({
  dir: c.stateDir,
  lock: join(c.stateDir, 'run.lock'),
  history: join(c.stateDir, 'history.jsonl'),
  cache: join(c.stateDir, 'cache.json'),
  held: join(c.stateDir, 'held.json'),
  pending: join(c.stateDir, 'pending.json'),
  examples: join(c.stateDir, 'examples.json'),
  status: join(c.stateDir, 'status.json'),
});
/** Creates the state folder and makes it private. Journal, cache and holds decide what is moved where, so a folder that belongs to somebody else is refused. */
export async function ensureStateDir(c: Config): Promise<void> {
  await mkdir(c.stateDir, { recursive: true, mode: 0o700 });
  const s = await stat(c.stateDir),
    me = process.getuid?.();
  if (me !== undefined && s.uid !== me) throw Error(`the state folder ${c.stateDir} belongs to another user`);
  if (s.mode & 0o077) await chmod(c.stateDir, 0o700);
}
/** Log directory holds personal file names: owner-only, even if it already existed with looser permissions. */
export async function ensureLogDir(c: Config): Promise<void> {
  await mkdir(c.logDir, { recursive: true, mode: 0o700 });
  await chmod(c.logDir, 0o700).catch(() => {});
}
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const h = await open(tmp, 'w', 0o600);
    try {
      await h.writeFile(JSON.stringify(value, null, 1));
      await h.sync();
    } finally {
      await h.close();
    } // on disk before it replaces the old file
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Raise this when a code change can alter a decision (routing, naming, second pass): the cache cannot see the TypeScript source and would replay old answers. */
export const DECISION_VERSION = 27;
/** Anything that can change a classification result: routes, rules, naming flags, protocol, decision code version and helper build. */
export async function configFingerprint(c: Config): Promise<string> {
  const helper = await stat(c.classifier).then(
      s => `${s.size}:${s.mtimeMs}`,
      () => 'none',
    ),
    ocr = await stat(c.ocr).then(
      s => `${s.size}:${s.mtimeMs}`,
      () => 'none',
    );
  return createHash('sha256')
    .update(
      JSON.stringify([
        PROTOCOL_VERSION,
        DECISION_VERSION,
        c.routes.map(({ folder: _, ...r }) => r), // what a folder is called decides nothing
        c.naming,
        c.blocklist,
        c.knownSenders,
        helper,
        ocr,
      ]),
    )
    .digest('hex')
    .slice(0, 16);
}
/**
 * What the state files with one entry per file have in common. They are untrusted: every entry is checked on its own, and a bad one is dropped, so it can never wedge or release another file.
 * The map has no prototype, because file names are keys: a file called `__proto__` or `constructor` must be an ordinary key.
 */
export class EntryStore<T> {
  protected dirty = false;
  protected entries: Record<string, T>;
  constructor(
    protected file: string | null,
    entries: Record<string, T>,
  ) {
    this.entries = Object.assign(Object.create(null), entries);
  }
  /** `warnAs`: name the file in the log when entries were dropped. */
  protected static check<T>(
    raw: unknown,
    valid: (e: unknown, key: string) => e is T,
    max: number,
    warnAs?: string,
  ): { ok: Record<string, T>; dropped: number } {
    const ok: Record<string, T> = Object.create(null),
      entries = (raw as { entries?: unknown } | null)?.entries;
    let dropped = 0,
      n = 0;
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
      for (const [k, e] of Object.entries(entries))
        if (n < max && valid(e, k)) {
          ok[k] = e;
          n++;
        } else dropped++;
    } else if (raw) dropped = 1;
    if (dropped && warnAs) log(`warning: ignored ${dropped} invalid entr${dropped === 1 ? 'y' : 'ies'} in ${warnAs}`);
    return { ok, dropped };
  }
  protected put(k: string, e: T) {
    this.entries[k] = e;
    this.dirty = true;
  }
  protected drop(k: string) {
    if (k in this.entries) {
      delete this.entries[k];
      this.dirty = true;
    }
  }
  /** Rewrites the file, but only when something has changed. */
  protected async write(head: Record<string, unknown>, entries: Record<string, T> = this.entries) {
    if (this.file && this.dirty) {
      await writeJsonAtomic(this.file, { ...head, entries });
      this.dirty = false;
    }
  }
}
/** At most `max` entries, the latest first. */
const newest = <T extends { at: number }>(entries: Record<string, T>, max: number) =>
  Object.fromEntries(
    Object.entries(entries)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, max),
  );
/** What the sorted folders said about a file that would go to review; valid only while the examples (`digest`) are the same. route null: nothing. */
export interface LearnedMemo {
  digest: string;
  route: string | null;
  like?: string;
}
export interface CacheEntry {
  route: string | null;
  name: string;
  tier: 'rule' | 'model' | 'none';
  reason: string;
  needsReview: boolean;
  renamed: boolean;
  note?: string;
  confidence?: number;
  doubt?: string /** A review verdict for an image that shows no document as far as anyone can tell. */;
  picture?: true;
  learned?: LearnedMemo;
  at: number;
}
const validMemo = (m: unknown): m is LearnedMemo => {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  const x = m as Record<string, unknown>,
    s = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 255;
  return s(x.digest) && (x.route === null || (s(x.route) && s(x.like)));
};
const MAX_ENTRIES = 5000,
  MAX_HELD = 20000;
const validCacheEntry = (e: unknown): e is CacheEntry => {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const x = e as Record<string, unknown>;
  return (
    (x.route === null || typeof x.route === 'string') &&
    typeof x.name === 'string' &&
    x.name.length > 0 &&
    x.name.length <= 255 &&
    (x.tier === 'rule' || x.tier === 'model' || x.tier === 'none') &&
    typeof x.reason === 'string' &&
    x.reason.length <= 120 &&
    typeof x.needsReview === 'boolean' &&
    typeof x.renamed === 'boolean' &&
    (x.note === undefined || typeof x.note === 'string') &&
    (x.picture === undefined || x.picture === true) &&
    typeof x.at === 'number' &&
    Number.isFinite(x.at)
  );
};
const validHold = (e: unknown, k: string): e is { at: number } => {
  const at = (e as { at?: unknown } | null)?.at;
  return (
    /^[0-9a-f]{64}:.{1,1024}$/su.test(k) &&
    !Array.isArray(e) &&
    typeof at === 'number' &&
    Number.isFinite(at) &&
    at >= 0 &&
    at <= 4e12
  );
};
/**
 * Content-hash cache: unchanged files (same sha256 + name + config fingerprint) are not re-classified on every trigger.
 * Only definitive decisions are cached; transient failures are tracked by the pending store instead. Least-recently-written entries
 * are evicted beyond 5000; nothing that must survive (undo holds) lives here.
 */
export class DecisionCache extends EntryStore<CacheEntry> {
  constructor(
    file: string | null,
    private fp: string,
    entries: Record<string, CacheEntry>,
  ) {
    super(file, entries);
  }
  static async load(file: string | null, fp: string): Promise<DecisionCache> {
    const raw = file ? await readJson<{ fp: string }>(file) : null,
      { ok } = this.check(raw?.fp === fp ? raw : null, validCacheEntry, MAX_ENTRIES); // a damaged entry is simply re-classified
    for (const e of Object.values(ok)) if (e.learned !== undefined && !validMemo(e.learned)) delete e.learned;
    return new DecisionCache(file, fp, ok);
  }
  static key(sha256: string, name: string) {
    return `${sha256}:${name.normalize('NFC')}`;
  }
  get(sha256: string, name: string): CacheEntry | null {
    const e = this.entries[DecisionCache.key(sha256, name)];
    return e && e.at >= this.since ? e : null;
  }
  private since = Number.NEGATIVE_INFINITY;
  /** From now on only decisions of this run count. Older ones are replaced as their files come up. */
  fresh() {
    this.since = Date.now();
  }
  set(sha256: string, name: string, e: Omit<CacheEntry, 'at'>) {
    this.put(DecisionCache.key(sha256, name), { ...e, at: Date.now() });
  }
  /** Every decision since the last change to the config, the program or the helpers. */
  list(): (CacheEntry & { file: string })[] {
    return Object.entries(this.entries).map(([k, e]) => ({ ...e, file: k.slice(k.indexOf(':') + 1) }));
  }
  /** Remembers the answer of the sorted folders next to the review verdict it replaces. */
  learned(sha256: string, name: string, m: LearnedMemo) {
    const e = this.get(sha256, name);
    if (e) {
      e.learned = m;
      this.dirty = true;
    }
  }
  async save() {
    await this.write({ fp: this.fp }, newest(this.entries, MAX_ENTRIES));
  }
}
/**
 * Files the user just restored with `undo`: the daemon must not re-sort them. Stored separately from the decision cache so a config
 * change (new fingerprint) or cache eviction can never release them. Keyed by content hash + NFC name; released by `sort --again`.
 */
export class HeldStore extends EntryStore<{ at: number }> {
  /** The file exists but could not be read or parsed: save() sets it aside as `held.json.damaged` instead of overwriting it. */
  private damaged = false;
  static async load(file: string | null): Promise<HeldStore> {
    let raw: unknown = null,
      damaged = false;
    if (file)
      try {
        raw = JSON.parse(await readFile(file, 'utf8'));
      } catch (e) {
        damaged = (e as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    if (damaged)
      log(
        'warning: held.json is damaged or unreadable (set aside as held.json.damaged): files you restored with undo are no longer held and can be sorted again',
      );
    const { ok, dropped } = this.check(raw, validHold, MAX_HELD, 'held.json'),
      store = new HeldStore(file, ok);
    store.damaged = damaged;
    store.dirty = damaged || dropped > 0;
    return store;
  }
  has(sha256: string, name: string) {
    return DecisionCache.key(sha256, name) in this.entries;
  }
  add(sha256: string, name: string) {
    this.put(DecisionCache.key(sha256, name), { at: Date.now() });
  }
  release(sha256: string, name: string) {
    this.drop(DecisionCache.key(sha256, name));
  }
  get size() {
    return Object.keys(this.entries).length;
  }
  async save() {
    if (this.file && this.dirty && this.damaged) {
      await rename(this.file, `${this.file}.damaged`);
      this.damaged = false;
    }
    await this.write({ v: 1 }, newest(this.entries, MAX_HELD)); // beyond the cap the oldest holds go, never the one just added
  }
}
export interface Status {
  v: 1;
  time: string;
  context: 'launchd' | 'interactive';
  mode: 'dry-run' | 'apply';
  runId: string;
  model: { available: boolean; reason: string } | null;
  inboxReadable: boolean;
  counts: Record<string, number>;
  /** Did this run stop because of `maxRunSeconds`? `streak` = consecutive recorded runs that did (a daemon that always hits it is flagged by status/doctor). */
  budget?: { hit: boolean; left: number; streak: number };
}
export const writeStatus = async (c: Config, s: Status) => {
  await ensureStateDir(c);
  await writeJsonAtomic(stateFiles(c).status, s);
};
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
/** The last recorded run, or null when there is none or the file does not have the expected shape (state files are untrusted). */
export async function readStatus(c: Config): Promise<Status | null> {
  const s = await readJson<unknown>(stateFiles(c).status);
  if (
    !obj(s) ||
    typeof s.time !== 'string' ||
    typeof s.runId !== 'string' ||
    (s.context !== 'launchd' && s.context !== 'interactive') ||
    (s.mode !== 'dry-run' && s.mode !== 'apply') ||
    typeof s.inboxReadable !== 'boolean'
  )
    return null;
  if (!obj(s.counts) || !Object.values(s.counts).every(v => typeof v === 'number')) return null;
  if (
    s.model !== null &&
    !(obj(s.model) && typeof s.model.available === 'boolean' && typeof s.model.reason === 'string')
  )
    return null;
  if (
    s.budget !== undefined &&
    !(
      obj(s.budget) &&
      typeof s.budget.hit === 'boolean' &&
      typeof s.budget.left === 'number' &&
      typeof s.budget.streak === 'number'
    )
  )
    return null;
  return s as unknown as Status;
}
