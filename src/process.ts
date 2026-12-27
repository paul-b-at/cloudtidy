import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { repoRoot } from './config';

/** `skipped`: no helper call was made (the per-run circuit breaker answered); never an attempt, never retried. `token`: the helper's own diagnostic code from stderr (`classification_failed:<code>`), e.g. `refusal`. Never document text. */
export class HelperError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null = null,
    readonly token: string | null = null,
    readonly skipped = false,
    readonly diag: string | null = null,
  ) {
    super(message);
  }
}
const TOKEN = /^classification_failed:([a-z_]{1,40})$/m;
/** The OCR helper's own step code on stderr (`ocr_failed:pdf_open`, `ocr_failed:vision:com.apple.vision.5`): a fixed vocabulary, never document text. */
const OCR_DIAG = /^ocr_failed(?::([A-Za-z0-9_.]{1,40}(?::[A-Za-z0-9_.-]{1,40})?))?$/m;
/** A helper binary must exist, be a regular file and be executable (a directory also passes access(X_OK)). Checked before every spawn: a missing build is a configuration problem, not a document problem. */
export type HelperState = 'ok' | 'missing' | 'not_executable' | 'not_a_file' | 'writable_by_others';
export async function helperState(path: string): Promise<HelperState> {
  try {
    const s = await stat(path);
    if (!s.isFile()) return 'not_a_file';
    if (s.mode & 0o002) return 'writable_by_others'; // any program or person on this Mac could replace it
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR'
      ? 'missing'
      : 'not_executable';
  }
  return access(path, constants.X_OK).then(
    () => 'ok' as const,
    () => 'not_executable' as const,
  );
}
/** Anything that may reach a review reason, log or screen from a helper or the OS: allowlisted characters only, length-capped. */
export const cleanDiag = (s: string, max = 80): string => s.replace(/[^A-Za-z0-9_.:|-]/g, '').slice(0, max);
export const SANDBOX = '/usr/bin/sandbox-exec';
const PROFILE = join(repoRoot, 'helpers/sandbox.sb');
let account: string | undefined;
/** The home folder of the account on macOS, whatever the variable HOME says; `homedir()` and `userInfo()` of Bun both follow the variable. */
function accountHome(): string {
  if (account === undefined && process.platform === 'darwin')
    try {
      const { CString, dlopen, FFIType, read } = require('bun:ffi') as typeof import('bun:ffi'),
        { symbols } = dlopen('/usr/lib/libSystem.B.dylib', { getpwuid: { args: [FFIType.u32], returns: FFIType.ptr } }),
        entry = symbols.getpwuid(process.getuid!());
      if (entry) account = new CString(read.ptr(entry, 48) as never).toString(); // pw_dir
    } catch {}
  account ??= homedir();
  return account;
}
const real = (p: string) => realpath(p).catch(() => p);
/**
 * On a Mac our own helpers and `textutil` run locked in (helpers/sandbox.sb): no network, no changed files, no other programs, and `file` is the
 * only document they can read. Another command (a fake helper in a test) runs as it is.
 */
export async function lockIn(command: string, args: string[], file?: string): Promise<[string, string[]]> {
  const own = dirname(command) === join(repoRoot, 'bin');
  if (process.platform !== 'darwin' || !(own || command === '/usr/bin/textutil')) return [command, args];
  if (
    !(await access(SANDBOX, constants.X_OK).then(
      () => true,
      () => false,
    ))
  )
    return [command, args]; // `doctor` reports it
  // it may lie behind a link
  const cache = own ? join(await real(join(accountHome(), 'Library/Caches')), basename(command)) : '/dev/null';
  return locked(command, args, cache, file);
}
/** The command line that runs `command` under helpers/sandbox.sb. The kernel compares real paths, so links are resolved first. */
export async function locked(
  command: string,
  args: string[],
  cache = '/dev/null',
  file = '/dev/null',
): Promise<[string, string[]]> {
  const bin = await real(command);
  const params = {
    BIN: bin,
    DIR: dirname(bin),
    HOME: await real(accountHome()),
    CACHE: cache,
    FILE: join(await real(dirname(file)), basename(file)), // not the file itself: a link put in its place must not open its target
  };
  const defs = Object.entries(params).flatMap(([k, v]) => ['-D', `${k}=${v}`]);
  return [SANDBOX, [...defs, '-f', PROFILE, bin, ...args]];
}
/** Runs a helper on a document, locked in where macOS offers it. */
export async function runLocked(
  command: string,
  args: string[],
  input: string,
  timeout: number,
  maxBytes = 32768,
  file?: string,
): Promise<string> {
  return (await bytesLocked(command, args, input, timeout, maxBytes, file)).toString('utf8');
}
/** The same for output that is no text. */
export async function bytesLocked(
  command: string,
  args: string[],
  input: string,
  timeout: number,
  maxBytes: number,
  file?: string,
): Promise<Buffer> {
  const [c, a] = await lockIn(command, args, file);
  // the text recognition only works locked in when HOME is the real one
  return runBytes(c, a, input, timeout, maxBytes, c === SANDBOX ? { HOME: accountHome() } : undefined);
}
/**
 * For `open`, which lives on after a Ctrl-C to finish its file: a terminal sends Ctrl-C to everything it runs, and a helper that is killed that way would
 * look like a verdict on its document. So the helpers get a group of their own, and end with us instead.
 */
export function shieldHelpers() {
  shielded ??= new Set();
  process.once('exit', () => {
    for (const child of shielded!) child.kill('SIGKILL');
  });
}
let shielded: Set<ReturnType<typeof spawn>> | null = null;
/** sandbox-exec could not start the helper at all, for example because cloudtidy itself runs in a sandbox. That says nothing about the document. */
const NOT_STARTED = /^sandbox-exec: /m;
export const run = async (command: string, args: string[], input: string, timeout: number, maxBytes = 32768) =>
  (await runBytes(command, args, input, timeout, maxBytes)).toString('utf8');
// No shell, bounded output, enforced timeout. Never log document contents.
function runBytes(
  command: string,
  args: string[],
  input: string,
  timeout: number,
  maxBytes: number,
  env?: Record<string, string>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let done = false,
      size = 0;
    const output: Buffer[] = [];
    let err = '';
    let child: ReturnType<typeof spawn>;
    // Some runtimes throw from spawn() itself (instead of emitting 'error'): that is "helper unavailable" too, with the OS error code as diagnostic.
    try {
      child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: !!shielded,
        ...(env ? { env: { ...process.env, ...env } } : {}),
      });
    } catch (e) {
      reject(
        new HelperError(
          'helper_unavailable',
          null,
          null,
          false,
          cleanDiag(`spawn:${(e as NodeJS.ErrnoException).code ?? 'error'}`),
        ),
      );
      return;
    }
    shielded?.add(child);
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      shielded?.delete(child);
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        reject(error);
      } else resolve(Buffer.concat(output));
    };
    const timer = setTimeout(() => finish(new HelperError('helper_timeout')), timeout);
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(new HelperError('helper_unavailable', null, null, false, cleanDiag(`spawn:${e?.code ?? 'error'}`))),
    );
    for (const stream of [child.stdout!, child.stderr!])
      stream.on('data', (data: Buffer) => {
        size += data.length;
        if (size > maxBytes) finish(new HelperError('helper_output_limit'));
        else if (stream === child.stdout) output.push(data);
        else if (err.length < 2048) err += data.toString('utf8');
      });
    child.stdin!.on('error', () => {});
    child.stdin!.end(input);
    child.on('close', (code, signal) =>
      finish(
        code === 0
          ? undefined
          : command === SANDBOX && NOT_STARTED.test(err)
            ? new HelperError('helper_unavailable', null, null, false, 'spawn:sandbox')
            : new HelperError(
                'helper_failed',
                code,
                TOKEN.exec(err)?.[1] ?? null,
                false,
                cleanDiag(
                  OCR_DIAG.exec(err)?.[1]
                    ? `ocr_failed:${OCR_DIAG.exec(err)![1]}`
                    : code === null
                      ? `signal:${signal ?? 'unknown'}`
                      : `exit:${code}`,
                ),
              ),
      ),
    );
  });
}
