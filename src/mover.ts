import { lstat, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Config, MAX_NAME } from './config';
import { exclusiveRename, type Fingerprint, fingerprint, type RenameOptions, sameFingerprint, sha256File } from './fsx';
import { HistoryWriteError, type MoveJournal } from './history';
import { splitName } from './naming';
import {
  assertDestDir,
  assertDestFile,
  assertSource,
  FOLDER_MISSING,
  key,
  type Layout,
  type SourceKind,
  UnsafePathError,
} from './paths';

export interface MoveRequest {
  layout: Layout;
  config: Config;
  kind: SourceKind;
  src: string;
  snapshot: Fingerprint;
  sha256: string;
  destDir: string;
  name: string;
  rename?: RenameOptions;
  /** Test hook: device id of the destination directory. */
  deviceOf?: (dir: string) => Promise<number>;
  /** Only in a preview: the names it has already given away in this run, with the sha256 of the file. With `--apply` those files are really there. */
  promised?: Map<string, string>;
  /** Write-ahead journal: an `intent` is fsynced before every rename and a `commit` after it (see history.ts). */
  journal?: MoveJournal;
}
export type RefusalReason =
  | 'exdev'
  | 'destination_unsafe'
  | 'source_unsafe'
  | 'source_changed'
  | 'source_missing'
  | 'name_exhausted'
  | 'rename_failed'
  | 'atomic_rename_unavailable'
  | 'folder_missing'
  | 'destination_unreadable'
  | 'rollback_failed';
type Refused = {
  kind: 'refused';
  reason: RefusalReason /** `folder_missing:<relative path>`, `destination_unreadable:<code>` */;
  detail?: string;
};
type Taken = { kind: 'duplicate'; existing: string } | Refused;
export type Target = { kind: 'free'; to: string; n: number } | Taken;
export type MoveOutcome = { kind: 'moved'; to: string } | Taken;
/** `Rechnung.pdf`, 2 -> `Rechnung (2).pdf` (deterministic collision suffix). The stem of a very long name is shortened so the result stays a legal name. */
export function withCounter(name: string, n: number): string {
  if (n <= 1) return name;
  const { stem, ext } = splitName(name),
    tail = ` (${n})${ext}`,
    cps = [...stem]; // whole code points: never leaves half a surrogate pair
  while (cps.length > 1 && cps.join('').length + tail.length > MAX_NAME) cps.pop();
  return `${cps.join('').trimEnd()}${tail}`;
}
const MAX_SUFFIX = 99;
/**
 * Where a file would land. Only looks, so a preview uses exactly this, and `--apply` (moveNoClobber) starts with it:
 * the folder is a configured bucket or Needs_Review, already exists (nothing is created), has no symlink components or protected names and lies on the same volume;
 * then the first free name of `name`, `name (2)`, ... Identical content under a taken name is a duplicate. `from`: the name to go on with after a lost race.
 */
export async function findTarget(req: MoveRequest, from = 1): Promise<Target> {
  try {
    await assertDestDir(req.layout, req.config, req.destDir);
    if ((await (req.deviceOf ? req.deviceOf(req.destDir) : stat(req.destDir).then(x => x.dev))) !== req.snapshot.dev)
      return { kind: 'refused', reason: 'exdev' };
    for (let n = from; n <= MAX_SUFFIX; n++) {
      const to = join(req.destDir, withCounter(req.name, n)),
        promised = req.promised?.get(key(to));
      await assertDestFile(req.layout, req.config, to);
      if (promised !== undefined) {
        if (promised === req.sha256) return { kind: 'duplicate', existing: to };
        continue;
      }
      // An evicted iCloud file at this name is only a `.name.icloud` placeholder: treat the name as occupied or the download later collides.
      if (
        await lstat(join(req.destDir, `.${withCounter(req.name, n)}.icloud`)).then(
          () => true,
          () => false,
        )
      )
        continue;
      const existing = await lstat(to).catch(e => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      });
      if (!existing) {
        req.promised?.set(key(to), req.sha256);
        return { kind: 'free', to, n };
      }
      if (
        existing.isFile() &&
        existing.size === req.snapshot.size &&
        (await sha256File(to).catch(() => null)) === req.sha256
      )
        return { kind: 'duplicate', existing: to };
      // Another file, or one that cannot be read: the name is taken, use the next one.
    }
    return { kind: 'refused', reason: 'name_exhausted' };
  } catch (e) {
    if (!(e instanceof UnsafePathError))
      return {
        kind: 'refused',
        reason: 'destination_unreadable',
        detail: `destination_unreadable:${(e as NodeJS.ErrnoException).code ?? 'error'}`,
      }; // one unreadable folder must not stop the other files
    return e.reason.startsWith(FOLDER_MISSING)
      ? { kind: 'refused', reason: 'folder_missing', detail: e.reason }
      : { kind: 'refused', reason: 'destination_unsafe' };
  }
}
/** Is the source still the plain file that was analyzed (same dev/ino/size/mtime before and after hashing, same sha256)? */
async function sourceProblem(req: MoveRequest): Promise<RefusalReason | null> {
  try {
    await assertSource(req.layout, req.config, req.src, req.kind);
  } catch (e) {
    return e instanceof UnsafePathError ? 'source_unsafe' : 'source_missing';
  }
  const now = await fingerprint(req.src);
  if (!now) return 'source_missing';
  if (!sameFingerprint(now, req.snapshot) || (await sha256File(req.src)) !== req.sha256) return 'source_changed';
  const after = await fingerprint(req.src);
  return after && sameFingerprint(after, req.snapshot) ? null : 'source_changed';
}
/** Is the file at `to` really the one that was checked? Something may have been swapped in at the last moment, and Bun has no openat. Null: all is well. */
async function landingProblem(req: MoveRequest, to: string): Promise<[RefusalReason, string] | null> {
  const landed = await fingerprint(to);
  if (!landed)
    return lstat(to).then(
      () => ['source_changed', 'not_a_regular_file'],
      () => ['rename_failed', 'landed_file_missing'],
    ); // a symlink or folder, or nothing at all
  if (landed.ino !== req.snapshot.ino) return ['source_changed', 'inode_mismatch']; // a different file
  if (!sameFingerprint(landed, req.snapshot)) return ['source_changed', 'content_changed']; // written to after the check: its recorded hash would be wrong and undo would refuse it
  return key(await realpath(to).catch(() => '')) === key(to) ? null : ['destination_unsafe', 'realpath_mismatch']; // a folder on the way was swapped for a symlink
}
/**
 * The only function that sorts user files (undoMoves in history.ts puts them back). Never overwrites, never deletes, never copies:
 * check the source, find the target, write the `intent`, rename exclusively, check what landed, write the `commit`. A file that turns out wrong is put back.
 */
export async function moveNoClobber(req: MoveRequest): Promise<MoveOutcome> {
  const { journal } = req,
    bad = await sourceProblem(req);
  if (bad) return { kind: 'refused', reason: bad };
  let races = 0,
    t = await findTarget(req);
  while (t.kind === 'free') {
    const { to, n } = t,
      intent = await journal?.intent(to),
      back = () => exclusiveRename(to, req.src, req.rename); // intent() throws HistoryWriteError before anything moved
    const result = await exclusiveRename(req.src, to, req.rename);
    if (result !== 'ok') {
      if (intent) await journal!.abort(intent, `rename:${result}`);
      if (result === 'exists') {
        t = await findTarget(req, ++races <= 3 ? n : n + 1);
        continue;
      } // lost a race: look at the same name again (may now be a duplicate), then move on
      return {
        kind: 'refused',
        reason:
          result === 'exdev'
            ? 'exdev'
            : result === 'missing'
              ? 'source_missing'
              : result === 'unsupported'
                ? 'atomic_rename_unavailable'
                : 'rename_failed',
      };
    }
    const wrong = await landingProblem(req, to);
    if (!wrong) {
      if (intent)
        try {
          await journal!.commit(intent);
        } catch (e) {
          const r = await back();
          throw new HistoryWriteError(
            (e as Error).message +
              (r === 'ok' ? '; move rolled back' : '; move NOT rolled back (reconciled on the next run)'),
          );
        }
      return { kind: 'moved', to };
    }
    const [reason, why] = wrong,
      gone = why === 'landed_file_missing';
    if (gone || (await back()) === 'ok') {
      if (intent) await journal!.abort(intent, gone ? why : `rolled_back:${why}`);
      return { kind: 'refused', reason };
    }
    // Rollback impossible (the source name is taken again): the file now sits in the destination, so it must be journaled and stay visible/undoable (undo re-checks the hash).
    // If even that fails the intent stays dangling for the next run's recovery, and the run stops (HistoryWriteError): an unjournaled file is never ignored.
    if (intent)
      try {
        await journal!.commit(intent);
      } catch (e) {
        throw new HistoryWriteError(
          `rollback failed and the move could not be journaled (${(e as Error).message}); ${to} is reconciled on the next run`,
        );
      }
    return { kind: 'refused', reason: 'rollback_failed' };
  }
  return t;
}
