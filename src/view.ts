// What a run did or would do, for people: files grouped by the folder they go to.
import type { Config } from './config';
import type { Item } from './engine';
import { sureness, why } from './reasons';
import { INBOX_UNREADABLE, isHeld, stuckSkips } from './report';
import type { RunReport } from './run';
import { count, type Line, say, type Where } from './ui';
import type { Kind } from './web/api';

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export interface Groups {
  /** Folder by folder, in the order of the config. */
  folders: { folder: string; items: Item[] }[];
  review: Item[];
  waiting: Item[];
  /** Failed, or left alone although it was meant to move. */
  trouble: Item[];
  held: Item[];
}
export const kindOf = (i: Item): Kind =>
  isHeld(i)
    ? 'held'
    : i.outcome === 'pending'
      ? 'waiting'
      : i.outcome === 'error' || i.outcome === 'skipped'
        ? 'trouble'
        : i.outcome === 'moved' || (i.outcome === 'planned' && i.action === 'move')
          ? 'move'
          : 'review';
/** Preview and result look the same, so that they can be compared. */
export function groups(items: Item[], config: Config): Groups {
  const g: Groups = { folders: [], review: [], waiting: [], trouble: [], held: [] },
    by = new Map<string, Item[]>(config.routes.map(r => [r.folder, []]));
  for (const i of items) {
    const kind = kindOf(i),
      dir = dirOf(i.destination);
    if (kind === 'move') (by.get(dir) ?? by.set(dir, []).get(dir)!).push(i);
    else g[kind].push(i);
  }
  for (const [folder, list] of by) if (list.length) g.folders.push({ folder, items: list });
  return g;
}
const LONGEST = 44;
/** File names in one column, what there is to say in the next. */
function table(rows: [string, string][]): Line[] {
  const width = Math.min(LONGEST, Math.max(0, ...rows.filter(r => r[1]).map(r => [...r[0]].length)));
  return rows.map(([a, b]) => ({
    text: b ? `  ${a}${' '.repeat(Math.max(0, width - [...a].length))}  ${b}` : `  ${a}`,
  }));
}
export interface ViewOptions extends Where {
  applied: boolean;
  /** Also why each file goes where it goes, and what was left out. */
  verbose?: boolean;
  /** `--root`: loose files of the root folder instead of the inbox. */
  root?: boolean;
}
/** What kept a run from doing everything, and what to do about it. */
export function hints(r: RunReport, o: Where): Line[] {
  const lines: Line[] = [];
  for (const [reason, what] of [
    [/^ocr_(?:helper_missing|unavailable)/, 'The text recognition'],
    [/^classifier_helper_missing/, 'The model helper'],
  ] as const)
    if (r.items.some(i => reason.test(i.reason)))
      lines.push({ text: `${what} is not ready. Its files wait until it is: ${say(o, 'setup')}`, style: 'yellow' });
  if (r.model && !r.model.available && r.items.some(i => i.outcome === 'pending' && i.reason.startsWith('model_')))
    lines.push({ text: `The model is not available (${r.model.reason}): ${say(o, 'doctor')}`, style: 'yellow' });
  if (r.items.some(i => /^folder_missing/.test(i.reason) || /^folder_missing/.test(i.detail ?? '')))
    lines.push({ text: `Create the missing folders: ${say(o, 'setup --folders')}`, style: 'yellow' });
  if (r.recovered.recovered || r.recovered.aborted)
    lines.push({
      text: `An earlier run was interrupted: ${count(r.recovered.recovered, 'move')} had worked, ${r.recovered.aborted} had not.`,
    });
  if (r.budget)
    lines.push({
      text: `Stopped after ${r.budget.elapsedSeconds} s, ${count(r.budget.left, 'file')} not looked at yet. Run it again to go on.`,
      style: 'yellow',
    });
  return lines;
}
export function viewRun(r: RunReport, config: Config, o: ViewOptions): Line[] {
  if (!r.inboxReadable) return [{ text: INBOX_UNREADABLE, style: 'red' }];
  const g = groups(r.items, config),
    moved = g.folders.reduce((n, f) => n + f.items.length, 0),
    review = `${config.inbox}/${config.review}`,
    from = o.root ? 'the root folder' : config.inbox,
    lines: Line[] = [],
    block = (title: string, rows: [string, string][], style: Line['style'] = 'bold') => {
      if (rows.length) lines.push({ text: title, style }, ...table(rows), { text: '' });
    };
  const because = (i: Item) => {
    const s = i.reason === 'model_suggestion' ? '' : sureness(i);
    return `${why(i, config)}${o.verbose && s ? ` (model ${s})` : ''}`;
  };
  /** The new name, if it gets one, and what else there is to say. */
  const row = (i: Item, more: string): [string, string] => {
    const to = nameOf(i.destination),
      same = to.normalize('NFC') === i.file.normalize('NFC');
    return [i.file, [same ? '' : `→ ${to}`, more].filter(Boolean).join('   ')];
  };
  for (const f of g.folders)
    block(
      f.folder,
      f.items.map(i => row(i, o.verbose ? because(i) : '')),
    );
  block(
    review,
    g.review.map(i => row(i, because(i))),
    'yellow',
  );
  block(
    `Stays in ${from} for now`,
    g.waiting.map(i => [i.file, `${because(i)}${o.verbose && i.detail ? ` (${i.detail})` : ''}`]),
    'dim',
  );
  block(
    o.applied ? 'Not moved' : 'Cannot be moved',
    g.trouble.map(i => [i.file, because(i)]),
    'red',
  );
  if (o.verbose)
    block(
      'Left out',
      [
        ...g.held.map(i => [i.file, because(i)] as [string, string]),
        ...r.skipped.map(s => [s.name, s.reason.replaceAll('_', ' ')] as [string, string]),
      ],
      'dim',
    );
  lines.push(...hints(r, o));
  const parts = [
    o.applied ? `${count(moved, 'file')} moved` : `${count(moved, 'file')} would move`,
    ...(g.review.length ? [`${g.review.length} to ${review}`] : []),
    ...(g.waiting.length ? [`${g.waiting.length} waiting`] : []),
    ...(g.trouble.length ? [o.applied ? `${g.trouble.length} not moved` : `${g.trouble.length} with a problem`] : []),
  ];
  lines.push({
    text:
      moved || g.review.length || g.waiting.length || g.trouble.length
        ? `${parts.join(', ')}.`
        : `Nothing to sort in ${from}.`,
  });
  const stuck = stuckSkips(r.skipped);
  if (stuck.n && !o.verbose)
    lines.push({
      text: `${count(stuck.n, 'file')} cannot be sorted (${stuck.reasons.map(s => s.replaceAll('_', ' ')).join(', ')}). --verbose lists ${stuck.n === 1 ? 'it' : 'them'}.`,
      style: 'dim',
    });
  if (g.held.length)
    lines.push({
      text: `${count(g.held.length, 'file')} that you put back with undo ${g.held.length === 1 ? 'is' : 'are'} left alone. Sort ${g.held.length === 1 ? 'it' : 'them'} too: ${say(o, `sort${o.root ? ' --root' : ''} --again`)}`,
      style: 'dim',
    });
  return lines;
}
/** Files the preview would move somewhere, also to review. */
export const movable = (items: Item[]) => items.filter(i => i.outcome === 'planned').length;
