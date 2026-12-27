import { constants } from 'node:fs';
import { access, chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Config, repoRoot, TESTING } from './config';
import { rotateLogs } from './log';
import { ACCESS_HINT, resolveLayout } from './paths';
import { userConfigPath } from './settings';
import { ensureLogDir } from './state';

export const LABEL = 'local.cloudtidy.agent';
const LAUNCHCTL = '/bin/launchctl';
export const plistPath = (home = homedir()) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
/** As in the launcher `cloudtidy`: Bun must not load a .env or bunfig.toml from the folder it starts in. */
export const bunFlags = (repo: string) => ['--no-env-file', `--config=${join(repo, 'bunfig.toml')}`];
export interface PlistInput {
  bun: string;
  script: string;
  configPath: string;
  inbox: string;
  workDir: string;
  logDir: string;
  intervalSec: number;
  throttleSec?: number;
}
/** Characters XML 1.0 cannot represent (everything below 0x20 except tab/LF/CR, 0x7f-0x9f is legal but suspicious, lone surrogates, U+FFFE/FFFF). */
const XML_INVALID =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
export class PlistError extends Error {}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const str = (s: string, pad = '    ') => {
  // A path or config value with a control character would make the plist invalid XML (launchd silently ignores it) or smuggle odd arguments.
  if (XML_INVALID.test(s) || /[\n\r\t\u007f-\u009f]/.test(s))
    throw new PlistError('refusing to write the LaunchAgent: a path or value contains a control character');
  return `${pad}<string>${esc(s)}</string>`;
};
/**
 * LaunchAgent: WatchPaths on `_Inbox` (fast reaction) + StartInterval (periodic rescan, catches iCloud arrivals launchd missed).
 * Absolute paths only. `run --daemon` moves files solely when `daemon.apply` is true in the config.
 */
export function renderPlist(i: PlistInput): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
${str(LABEL, '  ')}
  <key>ProgramArguments</key>
  <array>
${[i.bun, ...bunFlags(i.workDir), i.script, 'run', '--daemon', '--config', i.configPath].map(a => str(a)).join('\n')}
  </array>
  <key>WorkingDirectory</key>
${str(i.workDir, '  ')}
  <key>WatchPaths</key>
  <array>
${str(i.inbox)}
  </array>
  <key>StartInterval</key>
  <integer>${i.intervalSec}</integer>
  <key>ThrottleInterval</key>
  <integer>${i.throttleSec ?? 15}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>CLOUDTIDY_CONTEXT</key>
    <string>launchd</string>
    <key>PATH</key>
    <string>/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
${str(join(i.logDir, 'launchd.out.log'), '  ')}
  <key>StandardErrorPath</key>
${str(join(i.logDir, 'launchd.err.log'), '  ')}
</dict>
</plist>
`;
}
/** A path that changes on `brew upgrade bun` (Cellar/<version>) or is not absolute: the LaunchAgent and its permission for iCloud Drive would silently break. */
export const isVersionedBunPath = (p: string) =>
  !p.startsWith('/') || /\/Cellar\//.test(p) || /\/bun-v?\d+\.\d+/.test(p) || /\/\d+\.\d+\.\d+\//.test(p);
const executable = (p: string) =>
  access(p, constants.X_OK).then(
    () => true,
    () => false,
  );
/**
 * The bun binary the LaunchAgent runs. Stable locations first (`~/.bun/bin/bun` from the official installer, then Homebrew's
 * `/opt/homebrew/bin/bun` symlink), never a versioned Cellar path from `process.execPath`. `override` (install --bun <path>) wins but must be
 * absolute, executable and not versioned.
 */
export async function resolveBunPath(override?: string | null, home = homedir()): Promise<string> {
  if (override) {
    if (!override.startsWith('/')) throw Error(`--bun needs an absolute path (got ${override})`);
    if (isVersionedBunPath(override))
      throw Error(
        `--bun ${override} is a version-specific path that breaks on upgrade; use ~/.bun/bin/bun or /opt/homebrew/bin/bun`,
      );
    if (!(await executable(override))) throw Error(`--bun ${override} is not an executable file`);
    return override;
  }
  for (const p of [join(home, '.bun', 'bin', 'bun'), '/opt/homebrew/bin/bun', '/usr/local/bin/bun'])
    if (await executable(p)) return p;
  if (!isVersionedBunPath(process.execPath) && (await executable(process.execPath))) return process.execPath;
  throw Error(
    'no stable bun path found (looked for ~/.bun/bin/bun, /opt/homebrew/bin/bun, /usr/local/bin/bun). Install bun from https://bun.sh or pass --bun <absolute path>.',
  );
}
/** The script the LaunchAgent runs when it is installed from this checkout. */
export const ownScript = resolve(repoRoot, 'src/cli.ts');
export function plistInput(config: Config, configPath: string, inbox: string, bun: string): PlistInput {
  return {
    bun,
    script: ownScript,
    configPath: resolve(configPath),
    inbox,
    workDir: repoRoot,
    logDir: config.logDir,
    intervalSec: config.daemon.intervalSec,
  };
}
export interface PlistFacts {
  bun: string | null;
  script: string | null;
  configPath: string | null;
}
/** What the installed LaunchAgent will actually run (doctor, status): bun, script and `--config` from ProgramArguments. */
export async function installedPlist(home = homedir()): Promise<PlistFacts | null> {
  let xml: string;
  try {
    xml = await readFile(plistPath(home), 'utf8');
  } catch {
    return null;
  }
  const un = (v: string) =>
    v
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
  const args = [
      ...(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] ?? '').matchAll(
        /<string>([^<]*)<\/string>/g,
      ),
    ].map(m => un(m[1]!)),
    ci = args.indexOf('--config'),
    script = args.slice(1).find(a => !a.startsWith('-')); // Bun's own flags come first
  return { bun: args[0] ?? null, script: script ?? null, configPath: ci < 0 ? null : (args[ci + 1] ?? null) };
}
const samePath = async (a: string, b: string) =>
  a === b || (await realpath(a).catch(() => a)) === (await realpath(b).catch(() => b));
/** Why the installed LaunchAgent cannot do its job, or runs something else than this checkout with `configPath`. `dead`: launchd starts it, but it fails every time. */
export async function agentProblems(
  plist: PlistFacts,
  configPath?: string,
): Promise<{ script: string | null; config: string | null; otherConfig: string | null; dead: boolean }> {
  const there = (p: string | null) =>
    p
      ? access(p, constants.R_OK).then(
          () => true,
          () => false,
        )
      : false;
  const scriptOk = await there(plist.script),
    configOk = plist.configPath === userConfigPath() || (await there(plist.configPath)); // this one does not have to exist
  return {
    script: !scriptOk
      ? `it runs ${plist.script ?? 'no script'}, which does not exist or is unreadable. Fix it with: cloudtidy auto restart`
      : !(await samePath(plist.script!, ownScript))
        ? `it runs another checkout: ${plist.script} (this one is ${ownScript}). If that is not intended, run "cloudtidy auto restart" here`
        : null,
    config: configOk
      ? null
      : `its config ${plist.configPath ?? '(none)'} does not exist or is unreadable. Fix it with: cloudtidy auto restart`,
    otherConfig: configOk && configPath && !(await samePath(plist.configPath!, configPath)) ? plist.configPath : null,
    dead: !scriptOk || !configOk,
  };
}
export type Exec = (argv: string[]) => Promise<{ code: number; output: string }>;
export const realExec: Exec = async argv => {
  // a test must never touch the job that runs on this Mac, whatever its HOME says
  if (TESTING && argv[0] === LAUNCHCTL && argv[1] !== 'print') throw Error('not in tests: launchctl');
  const p = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe' });
  const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, output: `${o}${e}`.trim() };
};
const uid = () => process.getuid?.() ?? 0;
const need = (what: string) => {
  throw Error(`${what} requires macOS (LaunchAgents). Use "auto --print" to inspect the plist on other platforms.`);
};
export async function installAgent(
  config: Config,
  configPath: string,
  exec: Exec = realExec,
  home = homedir(),
  opts: { bun?: string | null } = {},
): Promise<string[]> {
  if (process.platform !== 'darwin') need('Background sorting');
  const layout = await resolveLayout(config),
    notes: string[] = [];
  await access(layout.inbox, constants.R_OK).catch(() => {
    throw Error(`${layout.inbox} does not exist or is unreadable; create the folder first.`);
  });
  for (const h of [config.classifier, config.ocr])
    await access(h, constants.X_OK).catch(() => {
      throw Error(`helper missing: ${h}. Build it with: cloudtidy setup`);
    });
  const bun = await resolveBunPath(opts.bun, home);
  const body = renderPlist(plistInput(config, configPath, layout.inbox, bun)); // throws before anything is written if a value is invalid
  await ensureLogDir(config);
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  for (const f of ['launchd.out.log', 'launchd.err.log']) {
    const p = join(config.logDir, f);
    await writeFile(p, '', { flag: 'a', mode: 0o600 });
    await chmod(p, 0o600).catch(() => {});
  }
  await rotateLogs(config.logDir);
  const file = plistPath(home);
  await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  await writeFile(file, body);
  notes.push(`wrote ${file}`, `bun: ${bun}`);
  notes.push(
    `macOS may ask once whether bun may access files in iCloud Drive: allow it. If "cloudtidy" later says that the inbox is not readable: ${ACCESS_HINT}.`,
  );
  await exec([LAUNCHCTL, 'bootout', `gui/${uid()}/${LABEL}`]); // not loaded yet is fine
  // bootout returns before launchd has fully removed the job; an immediate bootstrap can fail with "Bootstrap failed: 5: Input/output error". Retry briefly.
  let r = await exec([LAUNCHCTL, 'bootstrap', `gui/${uid()}`, file]);
  for (let i = 0; r.code !== 0 && i < 4; i++) {
    await Bun.sleep(500);
    r = await exec([LAUNCHCTL, 'bootstrap', `gui/${uid()}`, file]);
  }
  if (r.code !== 0)
    throw Error(
      `launchctl bootstrap failed: ${r.output}\nIf this persists: launchctl bootout gui/${uid()}/${LABEL}; launchctl enable gui/${uid()}/${LABEL}; then try again.`,
    );
  notes.push(`loaded ${LABEL}`);
  return notes;
}
export async function uninstallAgent(
  exec: Exec = realExec,
  home = homedir(),
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): Promise<string[]> {
  if (process.platform !== 'darwin') need('Background sorting');
  const out = await exec([LAUNCHCTL, 'bootout', `gui/${uid()}/${LABEL}`]); // also fails when it was not loaded, so ask launchd instead of trusting the exit code
  let loaded = (await agentState(exec, home)).loaded;
  for (let i = 0; loaded && i < 4; i++) {
    await sleep(500);
    loaded = (await agentState(exec, home)).loaded;
  } // bootout returns before launchd has fully removed the job
  if (loaded)
    throw Error(
      `launchctl could not unload ${LABEL}: it is still loaded${out.output ? ` (${out.output})` : ''}. Nothing was removed. Try again, or: launchctl bootout gui/${uid()}/${LABEL}`,
    );
  await rm(plistPath(home), { force: true });
  return [`unloaded ${LABEL} and removed ${plistPath(home)} (history, cache and logs are kept)`];
}
/** `loaded` is what launchd says, whether or not the plist file is still there: a job keeps running after its file was deleted. */
export async function agentState(
  exec: Exec = realExec,
  home = homedir(),
): Promise<{ installed: boolean; loaded: boolean; plist: string }> {
  const plist = plistPath(home),
    installed = await access(plist).then(
      () => true,
      () => false,
    );
  const loaded =
    process.platform === 'darwin' ? (await exec([LAUNCHCTL, 'print', `gui/${uid()}/${LABEL}`])).code === 0 : false;
  return { installed, loaded, plist };
}
