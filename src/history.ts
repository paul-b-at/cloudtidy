import { randomBytes } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { type Config, safeName } from './config';
import { exclusiveRename, exists, type RenameOptions, sha256File } from './fsx';
import { assertDestFile, key, type Layout, protectedName, segmentsFromRoot, UnsafePathError } from './paths';
import { ensureStateDir, HeldStore, stateFiles } from './state';

export type Outcome = 'moved' | 'review' | 'duplicate';
export interface MoveRecord {
  v: 1;
  type: 'move';
  id: string;
  runId: string;
  time: string;
  mode: 'run' | 'sweep';
  source: string;
  destination: string;
  sha256: string;
  size: number;
  route: string | null;
  tier: 'rule' | 'model' | 'none';
  outcome: Outcome;
  reason: string;
  renamed: boolean;
  /** The model's rating, see `Rating`. */
  confidence?: number;
  doubt?: string;
}
export interface UndoRecord {
  v: 1;
  type: 'undo';
  id: string;
  runId: string;
  time: string;
  of: string;
  source: string;
  destination: string;
}
/** `ino`: inode of the source at planning time. A rename keeps it, so recovery can tell "our file landed" from "someone put an identical file there". */
export interface IntentRecord extends Omit<MoveRecord, 'type'> {
  type: 'intent';
  ino?: number;
}
export interface CommitRecord {
  v: 1;
  type: 'commit';
  id: string;
  runId: string;
  time: string;
  of: string;
  recovered?: boolean;
}
export interface AbortRecord {
  v: 1;
  type: 'abort';
  id: string;
  runId: string;
  time: string;
  of: string;
  why: string;
}
/** A folder of cloudtidy that got a new name (`folders`). An intent like the one of a move: it counts once there is a `commit`. */
export interface FolderRecord {
  v: 1;
  type: 'folder';
  id: string;
  runId: string;
  time: string;
  from: string;
  to: string;
  ino: number;
}
/** What is stored on disk. Moves are journaled write-ahead: `intent` (before the rename), then `commit` (after it) or `abort`. */
export type RawRecord = MoveRecord | UndoRecord | IntentRecord | CommitRecord | AbortRecord | FolderRecord;
/** The derived, user-facing view: every committed intent appears as a `move`; undo records as-is. */
export type HistoryRecord = MoveRecord | UndoRecord;
export const newRunId = (d = new Date()) =>
  `${d.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')}-${randomBytes(2).toString('hex')}`;
/** Thrown when a move could not be journaled. The caller must stop moving files (an unjournaled move cannot be undone). */
export class HistoryWriteError extends Error {}
const errCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? 'error';
/** The fields every new record carries. */
export const stamp = (runId: string) => ({
  v: 1 as const,
  id: randomBytes(6).toString('hex'),
  runId,
  time: new Date().toISOString(),
});
/** Append one JSON line and fsync it. A torn last line (crash / ENOSPC mid-write) gets a newline first so it cannot swallow the new record. */
export async function appendHistory(file: string, rec: RawRecord): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // never through a link: a state folder from somebody else could otherwise lead it into another file
  const h = await open(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    const { size } = await h.stat();
    let prefix = '';
    if (size > 0) {
      const b = Buffer.alloc(1);
      await h.read(b, 0, 1, size - 1);
      if (b[0] !== 0x0a) prefix = '\n';
    }
    const line = Buffer.from(`${prefix}${JSON.stringify(rec)}\n`),
      { bytesWritten } = await h.write(line);
    if (bytesWritten !== line.length) throw Error('short write'); // a cut-off record is no record
    await h.sync(); // the record must be on disk before (intent) or right after (commit) the rename it describes
    await h.chmod(0o600).catch(() => {}); // history holds personal file names
  } finally {
    await h.close();
  }
}
const str = (x: unknown) => typeof x === 'string';
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
const isMoveShape = (r: Record<string, unknown>) =>
  str(r.source) &&
  str(r.destination) &&
  str(r.sha256) &&
  str(r.outcome) &&
  str(r.reason) &&
  str(r.time) &&
  num(r.size) &&
  (r.route === null || str(r.route)) &&
  str(r.tier) &&
  (r.mode === 'run' || r.mode === 'sweep') &&
  typeof r.renamed === 'boolean';
const isRecord = (x: unknown): x is RawRecord => {
  if (!x || typeof x !== 'object') return false;
  const r = x as Record<string, unknown>;
  if (r.v !== 1 || !str(r.id) || !str(r.runId) || !str(r.time)) return false;
  if (r.type === 'move' || r.type === 'intent') return isMoveShape(r);
  if (r.type === 'undo') return str(r.of) && str(r.source) && str(r.destination);
  if (r.type === 'folder') return str(r.from) && str(r.to) && num(r.ino);
  if (r.type === 'commit') return str(r.of);
  if (r.type === 'abort') return str(r.of) && str(r.why);
  return false;
};
export async function readRawHistory(file: string): Promise<RawRecord[]> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const out: RawRecord[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (isRecord(j)) out.push(j);
    } catch {
      /* a torn last line must not hide the rest */
    }
  }
  return out;
}
/** Intents that were written but never committed or aborted: a crash happened between the journal write and the end of the move. */
export function pendingIntents(raw: RawRecord[]): IntentRecord[] {
  const done = new Set<string>();
  for (const r of raw) if (r.type === 'commit' || r.type === 'abort') done.add(r.of);
  return raw.filter((r): r is IntentRecord => r.type === 'intent' && !done.has(r.id));
}
/** Where a path is today: folders that were renamed later are followed. */
function follow(path: string, renames: FolderRecord[]): string {
  for (const { from, to } of renames) {
    const [p, f] = [path.split('/'), from.split('/')];
    if (p.length > f.length && f.every((s, i) => key(s) === key(p[i]!))) path = [to, ...p.slice(f.length)].join('/');
  }
  return path;
}
/** What happened, with the paths of today. */
export function deriveHistory(raw: RawRecord[]): HistoryRecord[] {
  const committed = new Map<string, CommitRecord>();
  for (const r of raw) if (r.type === 'commit') committed.set(r.of, r);
  const folders = raw.flatMap((r, at) => (r.type === 'folder' && committed.has(r.id) ? [{ r, at }] : [])),
    today = <T extends HistoryRecord>(r: T, at: number): T => {
      const later = folders.filter(f => f.at > at).map(f => f.r);
      return later.length ? { ...r, source: follow(r.source, later), destination: follow(r.destination, later) } : r;
    };
  const out: HistoryRecord[] = [];
  for (const [at, r] of raw.entries()) {
    if (r.type === 'move' || r.type === 'undo') out.push(today(r, at));
    else if (r.type === 'intent') {
      const c = committed.get(r.id);
      if (c)
        out.push(
          today(
            {
              ...r,
              type: 'move',
              time: c.time,
              reason: c.recovered ? `${r.reason} (recovered after crash)` : r.reason,
            },
            at,
          ),
        );
    }
  }
  return out;
}
export async function readHistory(file: string): Promise<HistoryRecord[]> {
  return deriveHistory(await readRawHistory(file));
}
export interface MoveJournal {
  /** Write-ahead record for a rename about to happen to `destination`. Throws HistoryWriteError (nothing has moved yet). */
  intent(destination: string): Promise<string>;
  commit(id: string): Promise<void>;
  /** Best effort: the rename did not happen (or was rolled back). */
  abort(id: string, why: string): Promise<void>;
}
export type JournalBase = Pick<
  MoveRecord,
  | 'runId'
  | 'mode'
  | 'source'
  | 'sha256'
  | 'size'
  | 'route'
  | 'tier'
  | 'outcome'
  | 'reason'
  | 'renamed'
  | 'confidence'
  | 'doubt'
> & { ino?: number };
export function makeJournal(file: string, base: JournalBase): MoveJournal {
  return {
    async intent(destination) {
      const rec: IntentRecord = { type: 'intent', ...stamp(base.runId), destination, ...base };
      try {
        await appendHistory(file, rec);
      } catch (e) {
        throw new HistoryWriteError(`history write failed (${(e as Error).message}); nothing was moved`);
      }
      return rec.id;
    },
    async commit(id) {
      try {
        await appendHistory(file, { type: 'commit', ...stamp(base.runId), of: id });
      } catch (e) {
        throw new HistoryWriteError(`history commit failed (${(e as Error).message})`);
      }
    },
    async abort(id, why) {
      await appendHistory(file, { type: 'abort', ...stamp(base.runId), of: id, why }).catch(() => {});
    },
  };
}
export interface Reconciled {
  recovered: number;
  aborted: number;
}
/** Only a path that really does not exist counts as gone; any other error is passed on. */
const gone = (e: unknown): null => {
  if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') return null;
  throw e;
};
/**
 * Startup recovery after a crash between "intent" and "commit". For each dangling intent: if the destination holds exactly the
 * recorded content and the source is gone, the rename happened: commit it (so undo works). Otherwise record an abort. A path that cannot be
 * read right now is no verdict: the intent stays open (doctor lists it) and is looked at again on the next apply run.
 * Only appends journal records; never touches user files. Callers hold the run lock.
 */
export async function reconcileIntents(file: string): Promise<Reconciled> {
  const out: Reconciled = { recovered: 0, aborted: 0 },
    raw = await readRawHistory(file),
    settled = new Set(raw.flatMap(r => (r.type === 'commit' || r.type === 'abort' ? [r.of] : [])));
  for (const f of raw) {
    if (f.type !== 'folder' || settled.has(f.id)) continue;
    const at = await lstat(f.to)
      .catch(gone)
      .catch(() => undefined);
    if (at === undefined) continue; // cannot be looked at right now: no verdict
    const done = at?.isDirectory() && at.ino === f.ino;
    await appendHistory(
      file,
      done
        ? { type: 'commit', ...stamp(f.runId), of: f.id, recovered: true }
        : { type: 'abort', ...stamp(f.runId), of: f.id, why: 'rename_did_not_happen' },
    );
    out[done ? 'recovered' : 'aborted']++;
  }
  for (const i of pendingIntents(raw)) {
    let dst: Stats | null,
      src: Stats | null,
      sha = '';
    try {
      dst = await lstat(i.destination).catch(gone);
      src = await lstat(i.source).catch(gone);
      if (dst?.isFile() && dst.size === i.size) sha = await sha256File(i.destination);
    } catch {
      continue;
    }
    // `srcThere`: something is at the source path. With a recorded inode, a DIFFERENT file there (the user re-created the name after a failed rollback) does not make the destination any less ours.
    const srcThere =
      src !== null && !(src && dst && typeof i.ino === 'number' && src.ino !== dst.ino && dst.ino === i.ino);
    const landed = !!dst && sha === i.sha256 && (typeof i.ino !== 'number' || dst.ino === i.ino);
    if (landed && !srcThere) {
      await appendHistory(file, { type: 'commit', ...stamp(i.runId), of: i.id, recovered: true });
      out.recovered++;
    } else {
      await appendHistory(file, {
        type: 'abort',
        ...stamp(i.runId),
        of: i.id,
        why: landed
          ? 'source_and_destination_present'
          : srcThere
            ? 'rename_did_not_happen'
            : 'destination_missing_or_changed',
      });
      out.aborted++;
    }
  }
  return out;
}
export type UndoStatus =
  | 'restored'
  | 'would_restore'
  | 'skipped_missing'
  | 'skipped_changed'
  | 'skipped_original_occupied'
  | 'skipped_unsafe'
  | 'skipped_error';
export interface UndoItem {
  id: string;
  runId: string;
  from: string;
  to: string;
  status: UndoStatus /** Why it was skipped, or what went wrong (codes only, no paths). */;
  detail?: string;
}
export interface UndoSelection {
  runId?: string;
  last?: boolean;
  /** Only these moves (ids), as they were shown. */
  only?: ReadonlySet<string>;
}
/** Moves still eligible for undo (not yet undone), newest first. */
export function undoable(records: HistoryRecord[]): MoveRecord[] {
  const undone = new Set(records.filter((r): r is UndoRecord => r.type === 'undo').map(r => r.of));
  return records.filter((r): r is MoveRecord => r.type === 'move' && !undone.has(r.id)).reverse();
}
export function selectForUndo(records: HistoryRecord[], sel: UndoSelection): MoveRecord[] {
  const moves = undoable(records);
  const runId = sel.runId ?? (sel.last ? moves[0]?.runId : undefined);
  return runId ? moves.filter(m => m.runId === runId && (!sel.only || sel.only.has(m.id))) : [];
}
/**
 * Restores a moved file to its original path only if (a) the destination still exists as a regular file with the recorded sha256,
 * (b) the original path is free, and (c) both ends are inside the iCloud root and allowed locations. Never overwrites: the restore is an
 * exclusive rename. History paths are untrusted input (the file is user-writable), so everything is re-validated.
 */
export async function undoMoves(
  config: Config,
  layout: Layout,
  historyFile: string,
  sel: UndoSelection,
  opts: { apply: boolean; rename?: RenameOptions; undoRunId: string; hold?: boolean },
): Promise<UndoItem[]> {
  const chosen = selectForUndo(await readHistory(historyFile), sel),
    items: UndoItem[] = [];
  let held: HeldStore | null = null;
  if (opts.apply && opts.hold !== false) {
    await ensureStateDir(config);
    held = await HeldStore.load(stateFiles(config).held);
  }
  let stopped = false; // the history cannot be written: an undo that is not recorded must not happen
  for (const m of chosen) {
    const name = basename(m.source),
      item = (status: UndoStatus, detail?: string): UndoItem => ({
        id: m.id,
        runId: m.runId,
        from: m.destination,
        to: m.source,
        status,
        ...(detail ? { detail } : {}),
      });
    const one = async (): Promise<UndoItem> => {
      try {
        // Destination must still be a plain file inside the root (a bucket or Needs_Review); original location must be _Inbox/<name> or <root>/<name>.
        await assertDestFile(layout, config, m.destination);
        const srcParts = segmentsFromRoot(layout, m.source);
        const parentOk =
          srcParts.length === 2 ? key(srcParts[0]!) === key(basename(layout.inbox)) : srcParts.length === 1;
        if (!parentOk || name !== srcParts.at(-1) || m.source.includes('\0'))
          throw new UnsafePathError(m.source, 'unexpected_original_location');
        // The journal is a file on disk: a changed entry must not hide a file, touch a protected name or turn a document into a script.
        const sameType = extname(name).toLowerCase() === extname(m.destination).toLowerCase();
        if (!safeName(name) || protectedName(name, config) || !sameType)
          throw new UnsafePathError(m.source, 'unexpected_original_name');
        if (srcParts.length === 2) await assertDestInbox(layout, m.source);
      } catch (e) {
        if (e instanceof UnsafePathError) return item('skipped_unsafe', e.reason);
        throw e;
      }
      const st = await lstat(m.destination).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile()) return item('skipped_missing');
      if ((await sha256File(m.destination)) !== m.sha256) return item('skipped_changed');
      if ((await exists(m.source)) || (await exists(join(dirname(m.source), `.${name}.icloud`))))
        return item('skipped_original_occupied'); // an evicted iCloud file occupies the name too (same check as the mover)
      if (!opts.apply) return item('would_restore');
      let restored = false;
      try {
        if (held) {
          held.add(m.sha256, name);
          await held.save();
        } // before the rename: a restored file is never without its hold, or the next run would sort it again
        const r = await exclusiveRename(m.destination, m.source, opts.rename);
        if (r !== 'ok')
          return item(
            r === 'exists' ? 'skipped_original_occupied' : r === 'missing' ? 'skipped_missing' : 'skipped_error',
            r === 'exists' || r === 'missing' ? undefined : `rename:${r}`,
          );
        restored = true;
        try {
          await appendHistory(historyFile, {
            type: 'undo',
            ...stamp(opts.undoRunId),
            of: m.id,
            source: m.destination,
            destination: m.source,
          });
        } catch (e) {
          stopped = true;
          restored = (await exclusiveRename(m.source, m.destination, opts.rename)) !== 'ok';
          return restored
            ? item('restored', `not recorded: the history cannot be written (${errCode(e)})`)
            : item('skipped_error', `the history cannot be written (${errCode(e)}); the file was put back`);
        }
        return item('restored');
      } finally {
        if (held && !restored) {
          held.release(m.sha256, name);
          await held.save().catch(() => {});
        }
      }
    };
    if (stopped) {
      items.push(item('skipped_error', 'not tried: the history cannot be written'));
      continue;
    }
    try {
      items.push(await one());
    } catch (e) {
      items.push(item('skipped_error', errCode(e)));
    } // one unreadable file must not stop the undo of the others
  }
  return items;
}
async function assertDestInbox(layout: Layout, file: string): Promise<void> {
  const s = await lstat(layout.inbox);
  if (s.isSymbolicLink() || !s.isDirectory() || dirname(file) !== layout.inbox)
    throw new UnsafePathError(file, 'inbox_not_a_plain_directory');
}
