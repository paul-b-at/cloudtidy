import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { inspectFile } from '../evaluate';
import { sureness, why } from '../reasons';
import { json, out, UsageError } from '../ui';
import type { Command } from './command';

export const explain: Command = {
  name: 'explain',
  args: '<file>',
  summary: 'Why a file goes where it goes',
  help: `Reads any file, wherever it is, and moves nothing. It shows the folder, the new
name, and which rules matched in the file name and in the text.

  --json      for scripts`,
  flags: ['--json'],
  positionals: 1,
  async run(c, a) {
    const file = a.pos[0];
    if (!file) throw new UsageError('explain <file>');
    if (!(await stat(file).catch(() => null))?.isFile()) throw Error(`This is not a file that can be read: ${file}`);
    const r = await inspectFile(file, c.config);
    if (a.flags.has('--json')) return json(r);
    const row = (label: string, text: string) => out(`  ${label.padEnd(9)} ${text}`),
      rules = r.matches ?? [];
    out(basename(file), 'bold');
    row('Folder', r.pending ? 'stays where it is for now' : (r.folder ?? `${c.config.inbox}/${c.config.review}`));
    row('Because', why(r, c.config));
    if (r.reason !== 'model_suggestion' && sureness(r)) row('Model', sureness(r));
    if (!r.pending) row('Name', r.renamed ? r.name : 'stays as it is');
    for (const m of rules)
      row(
        rules[0] === m ? 'Rules' : '',
        `${c.config.routes.find(x => x.id === m.route)?.folder ?? m.route}: ${[
          m.name.length && `"${m.name.join('", "')}" in the file name`,
          m.text.length && `"${m.text.join('", "')}" in the text`,
        ]
          .filter(Boolean)
          .join(', ')}`,
      );
    if (!rules.length) row('Rules', 'none matched');
    row('Code', `${r.reason}${r.namingReason ? `, ${r.namingReason}` : ''}`);
  },
};
