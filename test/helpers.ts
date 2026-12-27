import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ModelCall, ruleMatch } from '../src/classifier';
import { type Config, type Route, validateConfig } from '../src/config';
import { type Check, checkLine } from '../src/doctor';
import { FIXTURE_CONFIG, FIXTURE_DIR } from '../src/fixture-eval';
import { fingerprint, sha256File } from '../src/fsx';
import { newRunId, undoMoves } from '../src/history';
import { taxonomy } from '../src/init';
import { knownSenderMatches } from '../src/naming';
import { resolveLayout } from '../src/paths';
import { HelperError } from '../src/process';
import { type RunOptions, runOnce } from '../src/run';
import { readSettings } from '../src/settings';
import { stateFiles } from '../src/state';

process.env.CLOUDTIDY_QUIET = '1';
process.env.CLOUDTIDY_NO_NOTIFY = '1';
delete process.env.CLOUDTIDY_CONTEXT; // the settings of whoever runs the tests must not count
for (const k of Object.keys(process.env))
  if (/^CLOUDTIDY_(ROOT|INBOX|REVIEW|STATE_DIR|LOG_DIR|CONFIG|FOLDER_)/.test(k)) delete process.env[k];
/** The defaults, the preset for Austria and the rules of an invented user, as one complete config. */
// biome-ignore lint/suspicious/noExplicitAny: tests change it in every possible way
export const baseJson: any = (await readSettings({ file: FIXTURE_CONFIG, env: {} })).raw;
export const defaultConfig = validateConfig(baseJson);
export interface Sandbox {
  dir: string;
  root: string;
  inbox: string;
  review: string;
  state: string;
  config: Config;
  cleanup(): Promise<void>;
}
export const checkLines = (checks: Check[]) => checks.map(checkLine);
/** The route the rules alone choose, or null: no rule, or several. */
export const heuristics = (filename: string, text: string, config: Config): Route | null =>
  ruleMatch(filename, text, config)?.route ?? null;
/** The one known sender in a text, or null: none, or several. */
export function knownSenderIn(text: string, config: Pick<Config, 'knownSenders'>): string | null {
  const m = knownSenderMatches(text, config);
  return m.size === 1 ? [...m][0]! : null;
}
/** A fake iCloud root (its name contains `~` like com~apple~CloudDocs) with an _Inbox and an isolated state dir. */
export async function sandbox(over: Partial<Config> = {}, opts: { taxonomy?: boolean } = {}): Promise<Sandbox> {
  // realpath: on macOS tmpdir() is under the /var -> /private/var symlink, and the product (correctly) works on realpath'd roots.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cloudtidy-')));
  const root = join(dir, 'com~apple~CloudDocs'),
    inbox = join(root, '_Inbox'),
    state = join(dir, 'state');
  await mkdir(inbox, { recursive: true });
  const config: Config = {
    ...defaultConfig,
    root,
    stateDir: state,
    logDir: join(dir, 'logs'),
    classifier: join(dir, 'classify'),
    ocr: join(dir, 'ocr'),
    debounceMs: 0,
    stabilityRetries: 0,
    lockWaitMs: 50,
    classifierRetries: 0,
    allowNonICloudRoot: true,
    ...over,
  };
  // The product never creates ANY folder while moving (they must come from iCloud or `init`): the fixture pre-creates the full taxonomy (buckets, sub-folders, _Inbox/Needs_Review) unless `taxonomy: false`.
  if (opts.taxonomy !== false)
    for (const rel of taxonomy(config)) await mkdir(join(root, ...rel.split('/')), { recursive: true });
  return {
    dir,
    root,
    inbox,
    review: join(inbox, 'Needs_Review'),
    state,
    config,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
export const model =
  (
    r: Partial<{ route: string; documentDate: string; sender: string; needsReview: boolean }> &
      Record<string, unknown> = {},
  ): ModelCall =>
  async () => ({ version: 2, route: 'review', documentDate: '', sender: '', needsReview: false, ...r });
export const failingModel: ModelCall = async () => {
  throw new Error('boom');
};
/** Deterministic listing of every entry below `dir` (type, size/target) to prove a tree did not change. */
export async function tree(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const p = join(dir, name),
      s = await lstat(p);
    if (s.isSymbolicLink()) out.push(`${prefix}${name} -> ${await readlink(p)}`);
    else if (s.isDirectory()) {
      out.push(`${prefix}${name}/`);
      out.push(...(await tree(p, `${prefix}${name}/`)));
    } else out.push(`${prefix}${name} ${s.size} ${s.mtimeMs}`);
  }
  return out;
}
/** Replaces a pre-created bucket with a symlink (the fixture creates all buckets up front). */
export async function swapForSymlink(sb: Sandbox, bucket: string, target: string) {
  await rm(join(sb.root, bucket), { recursive: true });
  await symlink(target, join(sb.root, bucket));
}
/** Entries of `_Inbox` except the (pre-created, `init`-made) `Needs_Review` folder. */
export const inboxFiles = async (sb: Sandbox) => (await readdir(sb.inbox)).filter(n => n !== 'Needs_Review').sort(); // sorted: APFS lists entries in hash order

// Texts that a rule sends to 01_Studies without the model.
export const UNI = 'VO 123.456 Operating Systems exercise sheet';
export const UNI_SHORT = 'VO 123.456 exercise';
export const LECTURE = 'Nethermoor Vorlesung ';
export const ADMIN = '02_Admin & Finance';
// Documents in fixtures/eval.
export const EXERCISE = 'uebungsblatt_matrices_en.txt';
export const SERVICE = 'servicevertrag_iban_betrag.txt';
export const HOUR = 3_600_000;
export const T0 = 1_700_000_000_000;
/** Root ignores file permissions: permission tests say nothing there. */
export const asRoot = process.getuid?.() === 0;

/** A route of the default config. */
export const route = (id: string) => defaultConfig.routes.find(r => r.id === id)!;
/** The text of a document in fixtures/eval. */
export const fx = (name: string) => readFile(join(FIXTURE_DIR, name), 'utf8');
/** A file of the repository, for checks on source text that cannot be compiled on Linux. */
export const source = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

/** A model that always gives this route. */
export const says = (id: string) =>
  (async () => ({ version: 2, route: id, documentDate: '', sender: '', needsReview: false })) as never;
/** The model says `personal`. */
export const personal = async () => ({
  version: 2,
  route: 'personal',
  documentDate: '',
  sender: '',
  needsReview: false,
});
/** The same, but takes any arguments. */
export const healthy = model({ route: 'personal' }) as (...a: unknown[]) => Promise<unknown>;
/** The model never knows. */
export const reviewModel = (async () => ({
  version: 2,
  route: 'review',
  documentDate: '',
  sender: '',
  needsReview: true,
})) as never;
/** The model is not there (transient). */
export const unavailable = async () => {
  throw new HelperError('helper_unavailable');
};

export const put = (sb: Sandbox, name: string, body: string) => writeFile(join(sb.inbox, name), body);
/** An entry of this name, whatever it is: also true for a dangling link. */
export const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );
/** Follows links: false for a dangling one. */
export const reachable = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );
/** A shell script in the sandbox, as a fake helper. */
export const script = async (sb: Sandbox, name: string, body: string) => {
  const p = join(sb.dir, name);
  await writeFile(p, `#!/bin/sh\n${body}\n`);
  await chmod(p, 0o755);
  return p;
};
/** The same at a given path. */
export const scriptAt = async (path: string, body: string) => {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
};
/** The error a promise is rejected with, or null. */
export const caught = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    e => e as Error,
  );

/** A test body in a sandbox of its own. */
export const inSandbox = (f: (sb: Sandbox) => Promise<void>) => async () => {
  const sb = await sandbox();
  try {
    await f(sb);
  } finally {
    await sb.cleanup();
  }
};
/** A sandbox with an invented image in _Inbox. */
export const withPng = async (body: (sb: Sandbox, scan: string) => Promise<void>) => {
  const sb = await sandbox();
  try {
    const scan = join(sb.inbox, 'scan.png');
    await writeFile(scan, 'invented');
    await body(sb, scan);
  } finally {
    await sb.cleanup();
  }
};
export const apply = (sb: Sandbox, o = {}) => runOnce(sb.config, { apply: true, model: model(), ...o });
/** A preview with a model that never knows. */
export const look = (sb: Sandbox, o: Partial<RunOptions> = {}) =>
  runOnce(sb.config, { apply: false, notify: false, model: model({ route: 'review', needsReview: true }), ...o });

/** A config file for the CLI: the sandbox's root, but state and logs of its own (`s`, `l`). */
export const cfgFor = async (sb: Sandbox, extra: Record<string, unknown> = {}) => {
  const cfg = join(sb.dir, 'cli.json');
  await writeFile(
    cfg,
    JSON.stringify({
      ...baseJson,
      allowNonICloudRoot: true,
      root: sb.root,
      stateDir: join(sb.dir, 's'),
      logDir: join(sb.dir, 'l'),
      classifier: join(sb.dir, 'none'),
      debounceMs: 0,
      ...extra,
    }),
  );
  return cfg;
};
const spawnCli = (args: string[], env: Record<string, string> = {}) =>
  Bun.spawn([process.execPath, resolve('src/cli.ts'), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env, CLOUDTIDY_QUIET: '1' },
  });
export async function runCli(args: string[], env: Record<string, string> = {}) {
  const p = spawnCli(args, env);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
/** The CLI always gets the sandbox's own config AND home folder, so it can never see the LaunchAgent installed on this machine. */
export const sandboxCfg = async (sb: Sandbox, extra: Record<string, unknown> = {}, name = 'cli.json') => {
  const cfg = join(sb.dir, name);
  await writeFile(
    cfg,
    JSON.stringify({
      ...baseJson,
      allowNonICloudRoot: true,
      root: sb.root,
      stateDir: sb.state,
      logDir: join(sb.dir, 'logs'),
      classifier: join(sb.dir, 'none'),
      debounceMs: 0,
      lockWaitMs: 0,
      ...extra,
    }),
  );
  return cfg;
};
export async function cliIn(sb: Sandbox, args: string[], env: Record<string, string> = {}) {
  const p = Bun.spawn([process.execPath, resolve('src/cli.ts'), ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, CLOUDTIDY_QUIET: '1', CLOUDTIDY_NO_NOTIFY: '1', HOME: join(sb.dir, 'home'), ...env },
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
/** The CLI in a real terminal. `answer` is typed at the question, after `during` has run; `early` is typed at once. */
export async function inTerminal(
  sb: Sandbox,
  args: string[],
  answer: string,
  { during, early }: { during?: () => Promise<unknown>; early?: string } = {},
) {
  let out = '',
    asked = false;
  const p = Bun.spawn([process.execPath, resolve('src/cli.ts'), ...args], {
    env: {
      ...process.env,
      TERM: 'dumb',
      CLOUDTIDY_QUIET: '1',
      CLOUDTIDY_NO_NOTIFY: '1',
      HOME: join(sb.dir, 'home'),
    },
    terminal: {
      cols: 160,
      rows: 40,
      data(t, chunk) {
        out += new TextDecoder().decode(chunk);
        if (asked || !out.includes('[y/N]')) return;
        asked = true;
        void Promise.resolve(during?.()).then(() => t.write(answer));
      },
    },
  });
  if (early) p.terminal!.write(early);
  const code = await p.exited;
  await Bun.sleep(20); // the last output may arrive after the exit
  return { out, code };
}

/** A file in _Inbox with what the mover needs to know about it. */
export async function prepared(sb: Sandbox, name = 'a.txt', body = 'hello', dir = sb.inbox) {
  const layout = await resolveLayout(sb.config),
    src = join(dir, name);
  await writeFile(src, body);
  return { layout, src, snapshot: (await fingerprint(src))!, sha256: await sha256File(src) };
}
/** A request to moveNoClobber() for a prepared file. */
export const req = (
  sb: Sandbox,
  p: Awaited<ReturnType<typeof prepared>>,
  destDir: string,
  name = 'a.txt',
  extra = {},
) => ({
  layout: p.layout,
  config: sb.config,
  kind: 'inbox' as const,
  src: p.src,
  snapshot: p.snapshot,
  sha256: p.sha256,
  destDir,
  name,
  ...extra,
});

/** The sandbox of the test that runs through `withFiles`; `applyHere`, `undoHere`, `uniHere` and `historyHere` work on it. */
export let here: Sandbox;
const freshHere = async (names: string[] = []) => {
  here = await sandbox();
  for (const n of names) await writeFile(join(here.inbox, n), LECTURE + n);
  return here;
};
/** A test body in a fresh sandbox (`here`) with files of these names in _Inbox, all of them for 01_Studies. */
export const withFiles = (names: string[], body: () => Promise<void>) => async () => {
  await freshHere(names);
  try {
    await body();
  } finally {
    await here.cleanup();
  }
};
export const uniHere = (n = '') => join(here.root, '01_Studies', n);
export const historyHere = () => stateFiles(here.config).history;
export const applyHere = (o: Partial<RunOptions> = {}) => runOnce(here.config, { apply: true, ...o });
export const undoHere = async (go = true) =>
  undoMoves(
    here.config,
    await resolveLayout(here.config),
    historyHere(),
    { last: true },
    { apply: go, undoRunId: newRunId() },
  );
