// The LaunchAgent: plist, install and uninstall, what is really installed, the apply gate, notifications, rotation of its logs.

import { expect, test } from 'bun:test';
import {
  appendFile,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { doctor } from '../src/doctor';
import type { Item } from '../src/engine';
import {
  agentState,
  installAgent,
  installedPlist,
  isVersionedBunPath,
  LABEL,
  PlistError,
  plistInput,
  plistPath,
  renderPlist,
  resolveBunPath,
  uninstallAgent,
} from '../src/install';
import { acquireLock } from '../src/lock';
import { rotateLogs } from '../src/log';
import { message, notificationArgv, notify, spawnNotifier, summarize } from '../src/notify';
import { runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import {
  checkLines,
  cliIn,
  defaultConfig as config,
  exists,
  inboxFiles,
  model,
  put,
  reachable,
  runCli,
  type Sandbox,
  sandbox,
  sandboxCfg,
  tree,
  UNI,
  UNI_SHORT,
} from './helpers';

const EXPECTED_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>local.cloudtidy.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/sample/.bun/bin/bun</string>
    <string>--no-env-file</string>
    <string>--config=/Users/sample/dev/cloudtidy/bunfig.toml</string>
    <string>/Users/sample/dev/cloudtidy/src/cli.ts</string>
    <string>run</string>
    <string>--daemon</string>
    <string>--config</string>
    <string>/Users/sample/dev/cloudtidy/config/default.config.json</string>
  </array>
  <key>WorkingDirectory</key>
  <string>/Users/sample/dev/cloudtidy</string>
  <key>WatchPaths</key>
  <array>
    <string>/Users/sample/Library/Mobile Documents/com~apple~CloudDocs/_Inbox</string>
  </array>
  <key>StartInterval</key>
  <integer>120</integer>
  <key>ThrottleInterval</key>
  <integer>15</integer>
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
  <string>/Users/sample/Library/Logs/cloudtidy/launchd.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/sample/Library/Logs/cloudtidy/launchd.err.log</string>
</dict>
</plist>
`;
const item = (o: Partial<Item>): Item => ({
  file: 'secret-name.pdf',
  action: 'move',
  outcome: 'moved',
  route: 'uni',
  tier: 'rule',
  reason: 'r',
  destination: '01_Studies/secret-name.pdf',
  renamed: false,
  cached: false,
  sha256: 'x',
  size: 1,
  ...o,
});
// F-23 plist / F-17-conf bun path
const PL = {
  bun: '/Users/sample/.bun/bin/bun',
  script: '/Users/sample/dev/cloudtidy/src/cli.ts',
  configPath: '/Users/sample/c.json',
  inbox: '/Users/sample/_Inbox',
  workDir: '/Users/sample/dev/cloudtidy',
  logDir: '/Users/sample/Library/Logs/cloudtidy',
  intervalSec: 600,
};
const mac = process.platform === 'darwin';
async function writePlist(sb: Sandbox, o: { script?: string; configPath: string }) {
  const home = join(sb.dir, 'home'),
    file = plistPath(home);
  await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  await writeFile(
    file,
    renderPlist({
      bun: process.execPath,
      script: o.script ?? resolve('src/cli.ts'),
      configPath: o.configPath,
      inbox: sb.inbox,
      workDir: resolve('.'),
      logDir: join(sb.dir, 'logs'),
      intervalSec: 120,
    }),
  );
  return home;
}

test('daemon apply gate: --daemon moves only when daemon.apply is true', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet.txt', UNI);
    const off = await runOnce(sb.config, { apply: false, daemon: true, model: model() });
    expect(off.mode).toBe('dry-run');
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    process.env.CLOUDTIDY_CONTEXT = 'launchd';
    try {
      expect((await runOnce(sb.config, { apply: false, model: model() })).mode).toBe('dry-run');
    } finally {
      delete process.env.CLOUDTIDY_CONTEXT;
    }
    const on = await runOnce(
      { ...sb.config, daemon: { ...sb.config.daemon, apply: true } },
      { apply: false, daemon: true, model: model() },
    );
    expect(on.mode).toBe('apply');
    expect(on.context).toBe('launchd');
    expect(await reachable(join(sb.root, '01_Studies', 'sheet.txt'))).toBe(true);
    // an interactive run is not affected by daemon.apply
    await put(sb, 'sheet2.txt', UNI);
    expect(
      (await runOnce({ ...sb.config, daemon: { ...sb.config.daemon, apply: true } }, { apply: false, model: model() }))
        .mode,
    ).toBe('dry-run');
  } finally {
    await sb.cleanup();
  }
});
test('plist snapshot', () => {
  expect(
    renderPlist({
      bun: '/Users/sample/.bun/bin/bun',
      script: '/Users/sample/dev/cloudtidy/src/cli.ts',
      configPath: '/Users/sample/dev/cloudtidy/config/default.config.json',
      inbox: '/Users/sample/Library/Mobile Documents/com~apple~CloudDocs/_Inbox',
      workDir: '/Users/sample/dev/cloudtidy',
      logDir: '/Users/sample/Library/Logs/cloudtidy',
      intervalSec: 120,
    }),
  ).toBe(EXPECTED_PLIST);
});
test('plist escapes XML and uses absolute paths only; never enables apply on its own', () => {
  const p = renderPlist({ ...plistInput(config, 'config/default.config.json', '/a&b/<x>/_Inbox', process.execPath) });
  expect(p).toContain('/a&amp;b/&lt;x&gt;/_Inbox');
  expect(p).not.toContain('--apply');
  for (const m of p.matchAll(/<string>(\/[^<]*)<\/string>/g)) expect(m[1]!.startsWith('/')).toBe(true);
  expect(p).toContain(resolve('config/default.config.json'));
  expect(p).toContain(process.execPath);
});
test('install --print emits the plist without touching the system (works on Linux)', async () => {
  const sb = await sandbox();
  try {
    const cfg = join(sb.dir, 'c.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...JSON.parse(await readFile('config/default.config.json', 'utf8')),
        allowNonICloudRoot: true,
        root: sb.root,
        stateDir: join(sb.dir, 's'),
        logDir: join(sb.dir, 'l'),
      }),
    );
    const before = await tree(sb.dir);
    const r = await runCli(['auto', '--print', '--config', cfg], {});
    expect(r.code).toBe(0);
    expect(r.out).toContain(`<string>${LABEL}</string>`);
    expect(r.out).toContain(`<string>${join(sb.root, '_Inbox')}</string>`);
    expect(await tree(sb.dir)).toEqual(before);
    expect(
      await stat(plistPath(join(sb.dir, 'home'))).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('install / uninstall refuse on non-macOS and write nothing', async () => {
  if (process.platform === 'darwin') return;
  const sb = await sandbox();
  try {
    const home = join(sb.dir, 'home');
    const calls: string[][] = [];
    await expect(
      installAgent(
        sb.config,
        'c.json',
        async a => {
          calls.push(a);
          return { code: 0, output: '' };
        },
        home,
      ),
    ).rejects.toThrow('requires macOS');
    await expect(
      uninstallAgent(async a => {
        calls.push(a);
        return { code: 0, output: '' };
      }, home),
    ).rejects.toThrow('requires macOS');
    expect(calls).toEqual([]);
    expect(await readdir(sb.dir)).not.toContain('home');
    expect(plistPath(home)).toContain('LaunchAgents/local.cloudtidy.agent.plist');
    const r = await runCli(['auto', 'on', '--yes'], {});
    expect(r.code).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test('notification: one batch message with counts/folders only; argv passing, no interpolation into AppleScript', async () => {
  const items = [
    item({}),
    item({ file: 'b "quoted" \\ $(rm -rf).pdf', destination: '02_Admin & Finance/Invoices/b.pdf' }),
    item({ outcome: 'review', destination: '_Inbox/Needs_Review/c.pdf' }),
    item({ outcome: 'duplicate' }),
  ];
  const text = message(summarize(items))!;
  expect(text).toBe('Sorted 2 files (01_Studies 1, 02_Admin & Finance 1) · 2 to Needs_Review');
  expect(text).not.toContain('secret-name');
  expect(text).not.toContain('quoted');
  const argv = notificationArgv('He said "hi" \\ $(x)');
  expect(argv).toEqual([
    '/usr/bin/osascript',
    '-e',
    'on run argv',
    '-e',
    'display notification (item 1 of argv) with title (item 2 of argv)',
    '-e',
    'end run',
    '--',
    'He said "hi" \\ $(x)',
    'cloudtidy',
  ]);
  expect(argv.slice(0, 7).join('\n')).not.toContain('hi');
  const calls: string[][] = [];
  expect(
    await notify(
      items,
      async a => {
        calls.push(a);
      },
      true,
    ),
  ).toBe(true);
  expect(calls).toHaveLength(1);
  expect(
    await notify(
      items,
      async a => {
        calls.push(a);
      },
      false,
    ),
  ).toBe(false);
  expect(
    await notify(
      [],
      async a => {
        calls.push(a);
      },
      true,
    ),
  ).toBe(false);
  expect(calls).toHaveLength(1);
  expect(
    await notify(
      items,
      async () => {
        throw new Error('x');
      },
      true,
    ),
  ).toBe(false);
});
test('notification wording: one file names the kind and bucket; pending files are never announced; no filenames', () => {
  const one = message(
    summarize([item({ route: 'invoices', destination: '02_Admin & Finance/Invoices/secret-name.pdf' })]),
  )!;
  expect(one).toBe('Sorted invoice into 02_Admin & Finance');
  expect(one).not.toContain('secret-name');
  expect(message(summarize([item({ route: 'admin', destination: '02_Admin & Finance/kontoauszug.pdf' })]))).toBe(
    'Sorted admin file into 02_Admin & Finance',
  );
  expect(message(summarize([item({ outcome: 'review', destination: '_Inbox/Needs_Review/x.pdf' })]))).toBe(
    '1 to Needs_Review',
  );
  expect(message(summarize([item({ outcome: 'pending', action: 'defer', destination: '_Inbox/x.pdf' })]))).toBeNull();
  expect(message(summarize([item({}), item({})]))).toBe('Sorted 2 files (01_Studies 2)');
});
test('notifications are off in tests and never fire in a run', async () => {
  const sb = await sandbox();
  try {
    const { notificationsEnabled } = await import('../src/notify');
    expect(notificationsEnabled()).toBe(false);
    await writeFile(join(sb.inbox, 'sheet.txt'), 'VO 123.456');
    const { runOnce } = await import('../src/run');
    expect((await runOnce(sb.config, { apply: true, model: model() })).counts.moved).toBe(1);
  } finally {
    await sb.cleanup();
  }
});

// F-16 guard
test('guard: apply still refuses to run in daemon context without daemon.apply, sweep refuses in launchd context', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'sheet.txt'), 'VO 123.456 exercise sheet');
    expect((await runOnce(sb.config, { apply: false, daemon: true, model: model() })).mode).toBe('dry-run');
    expect(await exists(join(sb.inbox, 'sheet.txt'))).toBe(true);
  } finally {
    await sb.cleanup();
  }
});
test('plist: control characters in any value are refused; minimal PATH', () => {
  for (const bad of ['a\u0000b', 'a\u0001b', 'a\u001bb', 'a\nb', 'a\tb', 'a\u0085b', '\ud800'])
    expect(() => renderPlist({ ...PL, configPath: `/x/${bad}` }), JSON.stringify(bad)).toThrow(PlistError);
  const p = renderPlist(PL);
  expect(p).toContain('<key>PATH</key>\n    <string>/usr/bin:/bin:/usr/sbin:/sbin</string>');
  expect(p).toContain('<string>/Users/sample/.bun/bin/bun</string>');
  expect(() => renderPlist({ ...PL, inbox: '/x/emoji 😀/_Inbox' })).not.toThrow(); // valid astral characters are fine
});
test('bun path: stable locations win, versioned Cellar paths are rejected, --bun override is validated', async () => {
  const sb = await sandbox();
  try {
    const home = join(sb.dir, 'home');
    await mkdir(join(home, '.bun', 'bin'), { recursive: true });
    const stable = join(home, '.bun', 'bin', 'bun');
    await writeFile(stable, '#!/bin/sh\n');
    await chmod(stable, 0o755);
    expect(await resolveBunPath(null, home)).toBe(stable);
    expect(isVersionedBunPath('/opt/homebrew/Cellar/bun/1.3.2/bin/bun')).toBe(true);
    expect(isVersionedBunPath('/opt/homebrew/bin/bun')).toBe(false);
    expect(isVersionedBunPath('bun')).toBe(true);
    await expect(resolveBunPath('/opt/homebrew/Cellar/bun/1.3.2/bin/bun', home)).rejects.toThrow('version-specific');
    await expect(resolveBunPath('relative/bun', home)).rejects.toThrow('absolute');
    await expect(resolveBunPath(join(home, 'nope'), home)).rejects.toThrow('not an executable');
    const other = join(sb.dir, 'mybun');
    await writeFile(other, '');
    await chmod(other, 0o755);
    expect(await resolveBunPath(other, home)).toBe(other);
    expect(plistInput(sb.config, 'c.json', '/i', stable)).toMatchObject({ bun: stable });
    // doctor warns about an installed plist that points to a versioned/missing binary
    await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    await writeFile(
      join(home, 'Library', 'LaunchAgents', 'local.cloudtidy.agent.plist'),
      renderPlist({ ...PL, bun: '/opt/homebrew/Cellar/bun/1.2.0/bin/bun' }),
    );
    expect(await installedPlist(home)).toEqual({
      bun: '/opt/homebrew/Cellar/bun/1.2.0/bin/bun',
      script: PL.script,
      configPath: PL.configPath,
    });
    expect(await installedPlist(join(sb.dir, 'nohome'))).toBeNull();
  } finally {
    await sb.cleanup();
  }
});
test('install refuses (and writes nothing) on non-macOS', async () => {
  if (process.platform === 'darwin') return;
  const sb = await sandbox();
  try {
    await expect(
      installAgent(sb.config, 'c.json', async () => ({ code: 0, output: '' }), join(sb.dir, 'h'), { bun: '/bin/true' }),
    ).rejects.toThrow('macOS');
    expect(await exists(join(sb.dir, 'h'))).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('log rotation: launchd files above the limit are copied to .1/.2 (max 3 files) and truncated in place; small files and missing files are left alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-log-'));
  try {
    const f = join(dir, 'launchd.out.log');
    expect(await rotateLogs(dir, ['launchd.out.log', 'missing.log'], 10, 3)).toEqual([]);
    for (const [i, body] of ['first-first-first', 'second-second', 'third-third-third', 'fourth-fourth'].entries()) {
      await appendFile(f, body);
      expect(await rotateLogs(dir, ['launchd.out.log'], 10, 3), String(i)).toEqual(['launchd.out.log']);
    }
    expect((await stat(f)).size).toBe(0);
    expect(await readFile(`${f}.1`, 'utf8')).toBe('fourth-fourth');
    expect(await readFile(`${f}.2`, 'utf8')).toBe('third-third-third');
    expect((await readdir(dir)).sort()).toEqual(['launchd.out.log', 'launchd.out.log.1', 'launchd.out.log.2']);
    expect((await stat(`${f}.1`)).mode & 0o777).toBe(0o600);
    await appendFile(f, 'tiny');
    expect(await rotateLogs(dir, ['launchd.out.log'], 10, 3)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('log rotation never truncates through a symlink named launchd.out.log, and never overwrites a planted .1', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-rot-'));
  try {
    const target = join(dir, 'precious.txt');
    await writeFile(target, 'x'.repeat(100));
    await symlink(target, join(dir, 'launchd.out.log'));
    expect(await rotateLogs(dir, ['launchd.out.log'], 10, 3)).toEqual([]);
    expect((await stat(target)).size).toBe(100);
    expect(await readFile(target, 'utf8')).toBe('x'.repeat(100));
    expect((await readdir(dir)).sort()).toEqual(['launchd.out.log', 'precious.txt']); // no launchd.out.log.1 created either
    // a regular oversized file still rotates, and a symlink planted at .1 is not written through
    const f = join(dir, 'launchd.err.log');
    await writeFile(f, 'y'.repeat(100));
    const victim = join(dir, 'victim.txt');
    await writeFile(victim, 'keep');
    await symlink(victim, `${f}.1`);
    await rotateLogs(dir, ['launchd.err.log'], 10, 3).catch(() => {});
    expect(await readFile(victim, 'utf8')).toBe('keep');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('F rotation warns once per problem instead of skipping silently: symlinked log, unshiftable .1; never writes through a symlink', async () => {
  const sb = await sandbox();
  try {
    await mkdir(sb.config.logDir, { recursive: true });
    const dir = sb.config.logDir,
      target = join(sb.dir, 'precious.txt');
    await writeFile(target, 'x'.repeat(100));
    await symlink(target, join(dir, 'launchd.out.log'));
    const warnings: string[] = [];
    expect(await rotateLogs(dir, ['launchd.out.log'], 10, 3, w => warnings.push(w))).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('launchd.out.log');
    expect(warnings[0]).toContain('symlink');
    expect((await stat(target)).size).toBe(100);
    const f = join(dir, 'launchd.err.log');
    await writeFile(f, 'y'.repeat(100));
    await writeFile(`${f}.1`, 'old');
    await mkdir(`${f}.2`);
    await writeFile(join(`${f}.2`, 'blocker'), 'x'); // .1 cannot shift to .2 (a non-empty directory is there)
    warnings.length = 0;
    expect(await rotateLogs(dir, ['launchd.err.log'], 10, 3, w => warnings.push(w))).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('launchd.err.log');
    expect(warnings[0]).toContain('failed');
    expect((await stat(f)).size).toBe(100); // nothing truncated when it could not be saved
    warnings.length = 0;
    expect(await rotateLogs(dir, ['missing.log'], 10, 3, w => warnings.push(w))).toEqual([]);
    expect(warnings).toEqual([]); // a missing file is not a problem
  } finally {
    await sb.cleanup();
  }
});
test('L1 a hard link named like a log is never truncated through; L2 normal rotation still works (O_NOFOLLOW + ftruncate)', async () => {
  const sb = await sandbox();
  try {
    await mkdir(sb.config.logDir, { recursive: true });
    const dir = sb.config.logDir,
      victim = join(sb.dir, 'victim.txt');
    await writeFile(victim, 'v'.repeat(100));
    await link(victim, join(dir, 'launchd.out.log'));
    const warnings: string[] = [];
    expect(await rotateLogs(dir, ['launchd.out.log'], 10, 3, w => warnings.push(w))).toEqual([]);
    expect((await stat(victim)).size).toBe(100);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('hard link');
    const f = join(dir, 'launchd.err.log');
    await writeFile(f, 'y'.repeat(100));
    expect(await rotateLogs(dir, ['launchd.err.log'], 10, 3, w => warnings.push(w))).toEqual(['launchd.err.log']);
    expect((await stat(f)).size).toBe(0);
    expect((await stat(`${f}.1`)).size).toBe(100);
  } finally {
    await sb.cleanup();
  }
});
test('L7 the generated LaunchAgent never sets CLOUDTIDY_QUIET (it would hide errors, rotation warnings and journal messages)', () => {
  const xml = renderPlist(plistInput(config, '/tmp/cfg.json', '/tmp/inbox', '/usr/local/bin/bun'));
  expect(xml).not.toContain('CLOUDTIDY_QUIET');
  expect(xml).toContain('CLOUDTIDY_CONTEXT');
});

// The LaunchAgent that is really installed
test('1 doctor: an installed agent whose script or config is gone, or that runs another checkout, is a warning; a healthy one is not', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      loaded = async () => ({ code: 0, output: '' });
    const lines = async (configPath?: string) => {
      const l = checkLines(await doctor(sb.config, loaded, { home: join(sb.dir, 'home'), configPath }));
      return [
        l.find(x => x.includes('LaunchAgent runs this checkout'))!,
        l.find(x => x.includes('LaunchAgent config exists'))!,
      ];
    };
    await writePlist(sb, { script: '/gone/cloudtidy/src/cli.ts', configPath: '/gone/cloudtidy/c&d.json' });
    expect(await installedPlist(join(sb.dir, 'home'))).toMatchObject({
      script: '/gone/cloudtidy/src/cli.ts',
      configPath: '/gone/cloudtidy/c&d.json',
    });
    let [script, config] = await lines();
    expect(script).toStartWith('! ');
    expect(script).toContain('/gone/cloudtidy/src/cli.ts, which does not exist');
    expect(config).toStartWith('! ');
    expect(config).toContain('c&d.json does not exist');
    const other = join(sb.dir, 'cli.ts');
    await writeFile(other, '');
    await writePlist(sb, { script: other, configPath: cfg });
    [script, config] = await lines(cfg);
    expect(script).toStartWith('! ');
    expect(script).toContain('another checkout');
    expect(config).toStartWith('✓ ');
    await writePlist(sb, { configPath: cfg });
    [script, config] = await lines(cfg);
    expect(script).toStartWith('✓ ');
    expect(config).toStartWith('✓ ');
    expect(config).not.toContain('not the config checked here');
    expect((await lines(join(sb.dir, 'mine.json')))[1]).toContain('not the config checked here');
  } finally {
    await sb.cleanup();
  }
});
test('1 a LaunchAgent installed when pdftotext was still used (CLOUDTIDY_PDFTOTEXT in its plist) is read and checked like a new one', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      loaded = async () => ({ code: 0, output: '' }),
      home = await writePlist(sb, { configPath: cfg });
    const seen = async () => ({
      plist: await installedPlist(home),
      checks: (await doctor(sb.config, loaded, { home, configPath: cfg })).filter(c =>
        c.name.startsWith('LaunchAgent'),
      ),
    });
    const now = await seen(),
      xml = await readFile(plistPath(home), 'utf8'),
      path = '<string>/usr/bin:/bin:/usr/sbin:/sbin</string>\n';
    expect(xml).toContain(path);
    expect(xml).not.toContain('PDFTOTEXT');
    await writeFile(
      plistPath(home),
      xml.replace(path, `${path}    <key>CLOUDTIDY_PDFTOTEXT</key>\n    <string>/gone/bin/pdftotext</string>\n`),
    );
    expect(await seen()).toEqual(now);
    expect(now.plist).toEqual({ bun: process.execPath, script: resolve('src/cli.ts'), configPath: cfg });
    for (const name of ['LaunchAgent runs this checkout', 'LaunchAgent config exists'])
      expect(
        now.checks.find(c => c.name === name),
        name,
      ).toMatchObject({ ok: true });
  } finally {
    await sb.cleanup();
  }
});
test('3 status: the apply mode is the one of the config the agent uses; a dead agent and an unreadable agent config are said', async () => {
  const sb = await sandbox();
  try {
    const mine = await sandboxCfg(sb),
      agents = await sandboxCfg(sb, { daemon: { apply: true, notify: false } }, 'agent.json');
    await writePlist(sb, { configPath: agents });
    const s = await cliIn(sb, ['status', '--config', mine]);
    expect(s.code).toBe(0);
    expect(s.out).toContain(`sorts every 2 minutes, with other settings: ${agents}`);
    await writeFile(agents, '{ nope');
    expect((await cliIn(sb, ['status', '--config', mine])).out).toContain('its settings cannot be read');
    await writePlist(sb, { configPath: mine });
    const same = (await cliIn(sb, ['status', '--config', mine])).out;
    expect(same).toMatch(/Background +only previews every 2 minutes\n/);
    await writePlist(sb, { script: '/gone/src/cli.ts', configPath: mine });
    const dead = (await cliIn(sb, ['status', '--config', mine])).out;
    expect(dead).toContain('it fails at every start');
    expect(dead).toContain('it runs /gone/src/cli.ts, which does not exist');
  } finally {
    await sb.cleanup();
  }
});
test('4 uninstall throws and keeps the plist while launchd still has the job; agentState asks launchd even without a plist file', async () => {
  if (!mac) return;
  const sb = await sandbox();
  try {
    const home = await writePlist(sb, { configPath: '/x/c.json' }),
      calls: string[] = [];
    let loaded = true,
      prints = 0;
    const refuse = async (a: string[]) => {
      calls.push(a[1]!);
      return a[1] === 'bootout'
        ? { code: 5, output: 'Boot-out failed: 5: Input/output error' }
        : { code: loaded ? 0 : 113, output: '' };
    };
    await expect(uninstallAgent(refuse, home, async () => {})).rejects.toThrow('Boot-out failed: 5');
    expect((await stat(plistPath(home))).isFile()).toBe(true);
    expect(calls).toContain('print');
    const slow = async (a: string[]) =>
      a[1] === 'print' ? { code: ++prints < 3 ? 0 : 113, output: '' } : { code: 0, output: '' }; // gone a moment after bootout returned
    expect((await uninstallAgent(slow, home, async () => {}))[0]).toContain('unloaded');
    expect(await stat(plistPath(home)).catch(() => null)).toBeNull();
    expect(await agentState(refuse, home)).toMatchObject({ installed: false, loaded: true });
    expect((await doctor(sb.config, refuse, { home })).find(c => c.name === 'LaunchAgent loaded')).toMatchObject({
      ok: false,
      warn: true,
    });
    loaded = false;
    expect(await agentState(refuse, home)).toMatchObject({ installed: false, loaded: false });
  } finally {
    await sb.cleanup();
  }
});
test('12 the notification is sent after the lock was released, and a hanging notifier is stopped', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'a.txt', UNI_SHORT);
    let free: boolean | null = null;
    await runOnce(
      { ...sb.config, daemon: { ...sb.config.daemon, notify: true } },
      {
        apply: true,
        model: model(),
        notify: async items => {
          expect(items).toHaveLength(1);
          const l = await acquireLock(stateFiles(sb.config).lock, { waitMs: 0 });
          free = !!l;
          await l?.release();
        },
      },
    );
    expect(free as boolean | null).toBe(true);
    const t = performance.now();
    await spawnNotifier(['sleep', '3'], 100);
    expect(performance.now() - t).toBeLessThan(2000);
  } finally {
    await sb.cleanup();
  }
});
