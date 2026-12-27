import { applyFolders, type FolderStep, language, listFolders, planFolders, settingOf } from '../folders';
import { agentState } from '../install';
import { variableFor } from '../settings';
import { ensureStateDir } from '../state';
import { json, out, say, UsageError, yesNo } from '../ui';
import { type Command, locked } from './command';

const line = (s: FolderStep) =>
  s.action === 'rename'
    ? `  rename   ${s.from}  →  ${s.to}`
    : s.action === 'create'
      ? `  create   ${s.to}`
      : `  ${s.action === 'setting' ? 'setting ' : 'PROBLEM '} ${s.from}  →  ${s.to}   (${s.detail})`;
export const folders: Command = {
  name: 'folders',
  args: '[set <id> <name> | use english | use german]',
  summary: 'The folders, and how to rename them',
  help: `Without a word it lists every folder with its files and where its name is set.

  set <id> <name>        give one folder another name, for example:
                         cloudtidy folders set invoices "Money/Bills"
  use english | german   the standard names in that language

Folder and setting change together. It shows the plan and asks. Folders are
never merged, and older moves can still be undone.

  --yes       do not ask
  --json      the list for scripts`,
  flags: ['--yes', '--json'],
  positionals: 3,
  async run(c, a) {
    const { settings, config } = c,
      [verb = 'list', id, name] = a.pos;
    if (verb === 'list' && !id) {
      const rows = await listFolders(settings);
      if (a.flags.has('--json')) return json(rows);
      const wide = Math.max(...rows.map(r => [...r.folder].length));
      for (const r of rows)
        out(
          `${r.id.padEnd(10)} ${r.folder.padEnd(wide)} ${(r.files === null ? 'missing' : `${r.files} files`).padStart(10)}   ${r.source}`,
          r.files === null ? 'yellow' : undefined,
        );
      if (rows.some(r => r.files === null)) out(`\nCreate the missing ones: ${say(c, 'setup')}`);
      return;
    }
    if (!(verb === 'use' && id && !name) && !(verb === 'set' && id && name))
      throw new UsageError('folders | folders set <id> <name> | folders use english|german');
    if (a.flags.has('--json')) throw new UsageError('--json belongs to the list of folders');
    const change = verb === 'use' ? await language(id!, config) : { [id!]: name! },
      blocked = Object.keys(change).filter(k => settings.from[settingOf(k)]?.kind === 'terminal');
    if (blocked.length)
      throw Error(
        `Set in this terminal, which would win over the new name: ${blocked.map(k => variableFor(settingOf(k))).join(', ')}. Unset it first.`,
      );
    const steps = await planFolders(config, change);
    if (!steps.length) return out('Nothing to change.');
    for (const s of steps) out(line(s), s.action === 'problem' ? 'red' : undefined);
    if (steps.some(s => s.action === 'problem')) {
      process.exitCode = 1;
      return out('Nothing was changed.');
    }
    if (!a.flags.has('--yes') && !(await yesNo('\nRename the folders and change the settings?'))) return;
    await locked(config, async () => {
      await ensureStateDir(config);
      const r = await applyFolders(settings, change);
      if (r.failed)
        throw Error(
          `${r.failed}. The steps before it are done and saved; "${say(c, 'folders')}" shows where things are.`,
        );
      out(
        `Done. The names are saved in ${Object.keys(change).some(k => settings.from[settingOf(k)]?.kind === 'env-file') ? settings.envFile : settings.file}.`,
      );
    });
    if (!c.demo && 'inbox' in change && (await agentState()).installed)
      out(`Background sorting still watches the old inbox: ${say(c, 'auto restart')}`, 'yellow');
  },
};
