import { join } from 'node:path';
import type { Config } from '../config';
import {
  agentProblems,
  agentState,
  installAgent,
  installedPlist,
  plistInput,
  renderPlist,
  resolveBunPath,
  uninstallAgent,
} from '../install';
import { resolveLayout } from '../paths';
import { loadConfig, loadSettings, type Settings, saveAutomatic, terminalOnly } from '../settings';
import { err, out, say, text, typable, UsageError, yesNo } from '../ui';
import type { Command, Context } from './command';

export const every = (seconds: number) =>
  seconds % 60 ? `every ${seconds} seconds` : seconds === 60 ? 'every minute' : `every ${seconds / 60} minutes`;
export interface Background {
  on: boolean;
  /** Null: its config cannot be read. */
  sorts: boolean | null;
  text: string;
  problems: string[];
}
/** What works in the background, and with whose settings: the agent follows its own config, not the one of this command. */
export async function background(c: Pick<Context, 'config' | 'settings' | 'demo'>): Promise<Background> {
  const a = await agentState(),
    plist = a.installed ? await installedPlist() : null,
    p = plist ? await agentProblems(plist, c.settings.file) : null,
    problems = [p?.script, p?.config].filter(x => x != null).map(s => typable(c, s));
  if (a.loaded && !a.installed) problems.push(`it still runs although its file is gone: ${say(c, 'auto off')}`);
  if (a.installed && !a.loaded) problems.push(`it is installed, but not running: ${say(c, 'auto restart')}`);
  if (!a.installed) return { on: a.loaded, sorts: null, text: a.loaded ? 'running' : 'off', problems };
  let d: Config | null = c.config;
  if (p?.otherConfig) d = await loadConfig(p.otherConfig).catch(() => null);
  const text = p?.dead
    ? 'on, but it fails at every start: nothing is previewed or sorted'
    : !d
      ? 'on, but its settings cannot be read'
      : `${d.daemon.apply ? 'sorts' : 'only previews'} ${every(d.daemon.intervalSec)}`;
  return {
    on: true,
    sorts: d ? d.daemon.apply : null,
    text: `${text}${p?.otherConfig ? `, with other settings: ${p.otherConfig}` : ''}`,
    problems,
  };
}
/** `restart` goes on with the settings the agent has now, unless `--config` names others or its own are gone. */
export async function agentSettings(c: Pick<Context, 'settings' | 'file'>, home?: string): Promise<Settings> {
  const plist = c.file ? null : await installedPlist(home),
    other = plist && (await agentProblems(plist, c.settings.file)).otherConfig;
  return other ? loadSettings({ file: other }) : c.settings;
}
export const auto: Command = {
  name: 'auto',
  args: '[on | off | restart]',
  summary: 'Sort in the background: on, off',
  help: `Without a word it shows whether it is on.

  on             sort new files by themselves, every two minutes
  on --preview   only look and notify, move nothing
  off            stop; settings, history and logs stay
  restart        start again the same way, after cloudtidy was moved or updated

  --yes          do not ask
  --print        show the file for macOS (LaunchAgent), change nothing
  --bun PATH     use this Bun`,
  flags: ['--preview', '--print', '--yes'],
  values: ['--bun'],
  positionals: 1,
  async run(c, a) {
    const [word] = a.pos,
      bun = a.values['--bun'];
    let { config, settings } = c;
    if (c.demo) throw new UsageError('the demo does not run in the background');
    if (word && !['on', 'off', 'restart'].includes(word)) throw new UsageError('auto on | off | restart');
    if (word !== 'on' && a.flags.has('--preview')) throw new UsageError('--preview belongs to "auto on"');
    if (a.flags.has('--print')) {
      const layout = await resolveLayout(config).catch(() => null),
        inbox = layout ? layout.inbox : join(config.root, config.inbox); // the resolved path, exactly what `on` would write
      err(`# watching ${inbox}${layout ? '' : ' (root not found here: unresolved path)'}`);
      return text(renderPlist(plistInput(config, settings.file, inbox, await resolveBunPath(bun))));
    }
    if (word === 'off') {
      for (const n of await uninstallAgent()) out(n);
      return out('Background sorting is off.');
    }
    if (!word) {
      const b = await background(c);
      out(`Background: ${b.text}`);
      for (const p of b.problems) out(`  ${p}`, 'yellow');
      if (!b.on) out(`Turn it on: ${say(c, 'auto on')}`);
      return;
    }
    if (word === 'restart') {
      settings = await agentSettings(c);
      config = settings.config;
    }
    const only = terminalOnly(settings);
    if (only.length) throw Error(only.join('\n'));
    const sorts = word === 'restart' ? config.daemon.apply : !a.flags.has('--preview');
    if (word === 'on' && sorts && !a.flags.has('--yes')) {
      out(`From now on cloudtidy looks into ${config.inbox} ${every(config.daemon.intervalSec)} and moves the files`);
      out('without asking. "undo" still puts them back.');
      if (!(await yesNo('\nTurn it on?'))) return;
    }
    // stopping to move comes before the agent starts, starting to move only once it runs
    if (!sorts) await saveAutomatic(settings, false);
    const notes = await installAgent(config, settings.file, undefined, undefined, { bun });
    if (sorts) await saveAutomatic(settings, true);
    for (const n of notes) out(n, 'dim');
    out(`Background sorting is on: it ${sorts ? 'sorts' : 'only previews'} ${every(config.daemon.intervalSec)}.`);
  },
};
