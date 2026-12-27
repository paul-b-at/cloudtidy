import { resolve } from 'node:path';
import { engines, version } from '../package.json';
import { auto } from './commands/auto';
import type { Command } from './commands/command';
import { demo, runDemo } from './commands/demo';
import { dev } from './commands/dev';
import { doctor } from './commands/doctor';
import { explain } from './commands/explain';
import { folders } from './commands/folders';
import { list } from './commands/list';
import { open } from './commands/open';
import { setup } from './commands/setup';
import { preview, sort } from './commands/sort';
import { status } from './commands/status';
import { undo } from './commands/undo';
import { expandHome } from './config';
import { prepareDemo } from './demo';
import { renderReport } from './report';
import { runOnce } from './run';
import { forgetVariables, loadSettings } from './settings';
import { BusyError, err, json, out, parse, text, UsageError } from './ui';

/** What an installed LaunchAgent starts. Its output is the log, so it stays as it is. */
const daemon: Command = {
  name: 'run',
  summary: '',
  help: 'Only for the LaunchAgent. It moves files only if "daemon.apply" is true.',
  flags: ['--daemon', '--json', '--verbose'],
  async run(c, a) {
    if (!a.flags.has('--daemon')) throw new UsageError('use "preview" or "sort"');
    const r = await runOnce(c.config, { apply: false, daemon: true });
    if (a.flags.has('--json')) json(r);
    else {
      const log = renderReport(r, r.mode === 'apply', a.flags.has('--verbose'));
      for (const l of log.out) text(l);
      for (const l of log.err) err(l);
    }
    if (r.counts.errors) process.exitCode = 1; // a busy lock or an unreadable inbox is no failure here: macOS simply starts it again
  },
};
const GROUPS: [string, Command[]][] = [
  ['Start', [setup, demo]],
  ['Sort', [open, preview, sort, undo]],
  ['Look', [status, list, explain, folders]],
  ['Background', [auto, doctor]],
  ['Development', [dev]],
];
const COMMANDS = [...GROUPS.flatMap(g => g[1]), daemon];
const overview = () => `cloudtidy sorts the documents in your iCloud Drive inbox into folders.
Everything happens on this Mac. Nothing is ever deleted or overwritten.

Usage: cloudtidy <command> [options]

${GROUPS.map(([title, list]) => `${title}\n${list.map(c => `  ${c.name.padEnd(10)} ${c.summary}`).join('\n')}`).join('\n\n')}

"cloudtidy help <command>" explains one command. Every command takes --demo (use
the practice folder) and --config FILE. Settings: docs/configuration.md`;
const helpFor = (c: Command) => `cloudtidy ${c.name}${c.args ? ` ${c.args}` : ''}
${c.summary ? `${c.summary}.\n` : ''}
${c.help}`;

/** The names before 1.0. They keep working for a while and say what they are called now. */
export function renamed(cmd: string, args: string[]): string[] | null {
  const has = (f: string) => args.includes(f),
    without = (...f: string[]) => args.filter(a => !f.includes(a)),
    again = (a: string[]) => a.map(x => (x === '--no-cache' ? '--again' : x));
  switch (cmd) {
    case 'run':
      return has('--daemon')
        ? null
        : has('--apply')
          ? ['sort', '--yes', ...again(without('--apply'))]
          : ['preview', ...again(args)];
    case 'scan':
      return ['preview', '--json', ...without('--dry-run')];
    case 'sweep':
      return [has('--apply') ? 'sort' : 'preview', '--root', ...without('--apply')];
    case 'init':
      return ['setup', '--folders', ...args];
    case 'review':
      return ['list', ...args];
    case 'history':
    case 'stats':
      return ['list', cmd, ...args];
    case 'classify':
      return ['explain', '--json', ...args];
    case 'install':
      return ['auto', 'restart', ...args];
    case 'uninstall':
      return ['auto', 'off', ...args];
    case 'eval':
    case 'learn':
      return ['dev', cmd, ...args];
    case 'undo':
      return has('--last') || has('--apply')
        ? ['undo', ...without('--last', '--apply'), ...(has('--apply') ? ['--yes'] : [])]
        : null;
    default:
      return null;
  }
}
async function main() {
  let argv = process.argv.slice(2);
  if (!Bun.semver.satisfies(Bun.version, engines.bun))
    throw Error(`cloudtidy needs Bun ${engines.bun} (this is ${Bun.version}). Update it with: bun upgrade`);
  if (argv[0] === '--version' || argv[0] === '-v') return out(`cloudtidy ${version} (Bun ${Bun.version})`);
  const ci = argv.indexOf('--config');
  let file: string | undefined;
  if (ci >= 0) {
    if (!argv[ci + 1]) throw new UsageError('--config needs a file');
    file = resolve(expandHome(argv[ci + 1]!));
    argv.splice(ci, 2);
  }
  const inDemo = argv.includes('--demo');
  argv = argv.filter(a => a !== '--demo');
  const help = argv[0] === 'help' || argv.some(a => a === '--help' || a === '-h');
  if (help) argv = argv.filter((a, i) => a !== '--help' && a !== '-h' && (i || a !== 'help'));
  const old = argv[0] && renamed(argv[0], argv.slice(1));
  if (old) {
    if (!help) err(`"${argv[0]}" is now "${old.join(' ')}".`);
    argv = old;
  }
  const name = argv[0]?.startsWith('--') ? undefined : argv.shift(), // `cloudtidy --json`
    command = name ? COMMANDS.find(c => c.name === name) : help ? undefined : status;
  if (help) {
    if (name && !command) throw new UsageError(`unknown command: ${name}`);
    return text(command ? helpFor(command) : overview());
  }
  if (!command) throw new UsageError(`unknown command: ${name}`);
  const args = parse(argv, command);
  if (inDemo || command === demo) {
    if (file) throw new UsageError('the demo has its own settings: use either --demo or --config');
    if (command === auto || command === daemon) throw new UsageError('the demo does not run in the background');
    forgetVariables(process.env);
    if (command === demo) return runDemo(args);
    file = (await prepareDemo()).file;
  }
  const settings = await loadSettings({ file });
  await command.run({ settings, config: settings.config, demo: inDemo, file: inDemo ? undefined : file }, args);
}
if (import.meta.main)
  main().catch(e => {
    err(e instanceof Error ? e.message : 'cloudtidy failed');
    if (e instanceof UsageError) err('\nShow the commands: cloudtidy help');
    process.exitCode = e instanceof UsageError ? 2 : e instanceof BusyError ? 3 : 1;
  });
