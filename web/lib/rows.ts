// The files of the preview, and the folders they go to. Only functions: every change makes a new list.
import type { FileView, Kind } from '../../src/web/api';

export interface Row {
  id: string;
  name: string;
  /** Empty until the file has been read. */
  file: FileView | null;
  picked: boolean;
  /** Set by "Sort": this preview is over, and the file has moved or not; gone: something else took it away. */
  after: '' | 'moved' | 'stayed' | 'gone';
}
export interface Group {
  /** `inbox`, `review`, or `folder:` and the path. */
  id: string;
  /** `02_Admin & Finance` of `02_Admin & Finance/Invoices`. */
  parent: string;
  name: string;
  rows: Row[];
}
/** Names of the settings that the page needs to put the folders in order. */
export interface Places {
  inbox: string;
  review: string;
  folders: string[];
}
const STAYS: Partial<Record<Kind, string>> = { waiting: 'waits', trouble: 'has a problem', held: 'left alone' };

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const files = (n: number) => count(n, 'file');
export const size = (n: number) =>
  n < 1000 ? `${n} bytes` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`;
/** The order of the Finder. */
const names = new Intl.Collator(undefined, { numeric: true });

/** It leaves the inbox, or did. */
export const goes = (r: Row) => r.file?.kind === 'move' || r.file?.kind === 'review';
export const pickable = (r: Row) => goes(r) && !r.after;
export const picks = (rows: Row[]) => rows.filter(r => pickable(r) && r.picked);
/** Where it stands on the page: files that stay are in the inbox, whatever the preview had said. */
const stands = (r: Row) => goes(r) && r.after !== 'stayed' && r.after !== 'gone';

export const added = (list: { id: string; name: string }[]): Row[] =>
  [...list]
    .sort((a, b) => names.compare(a.name, b.name))
    .map(f => ({ id: f.id, name: f.name, file: null, picked: false, after: '' }));

/** What is known about files now. A file that is new here starts with a tick, unless its name is in `unpicked`. */
export function told(rows: Row[], news: FileView[], unpicked: ReadonlySet<string>): Row[] {
  const by = new Map(news.map(f => [f.id, f])),
    known = rows.map(r => {
      const file = by.get(r.id);
      if (!file) return r;
      by.delete(r.id);
      return { ...r, file, picked: r.file ? r.picked : !unpicked.has(r.name) };
    });
  return [
    ...known,
    ...[...by.values()].map(
      (file): Row => ({ id: file.id, name: file.name, file, picked: !unpicked.has(file.name), after: '' }),
    ),
  ];
}
/** The run has ended. After a preview the list is what the server says; after a sort every file has moved or not. */
export function settled(rows: Row[], list: FileView[], sorted: boolean, unpicked: ReadonlySet<string>): Row[] {
  const here = new Map(list.map(f => [f.id, f])),
    all = told(rows, list, unpicked);
  if (!sorted) return all.filter(r => here.has(r.id));
  return all.map(r => {
    const f = here.get(r.id);
    return { ...r, after: f?.gone ? 'gone' : f?.kind === 'move' || f?.kind === 'review' ? 'moved' : 'stayed' };
  });
}
export const picked = (rows: Row[], ids: ReadonlySet<string>, on: boolean) =>
  rows.map(r => (ids.has(r.id) && pickable(r) && r.picked !== on ? { ...r, picked: on } : r));

/** What happens to it, in a few words. */
export function fate(r: Row): string {
  if (!r.file) return 'not read yet';
  if (r.after === 'gone') return 'not in the inbox any more';
  if (!goes(r)) return `${STAYS[r.file.kind]}: ${r.file.why}`;
  if (r.after === 'stayed') return 'not picked';
  return r.file.why;
}
/** The folders with files in them, in the order of the settings, then review, then what stays. */
export function groups(rows: Row[], places: Places): Group[] {
  const all = new Map<string, Group>(),
    group = (id: string, path: string) => {
      const at = path.lastIndexOf('/'),
        g = all.get(id) ?? { id, parent: at < 0 ? '' : path.slice(0, at), name: path.slice(at + 1), rows: [] };
      all.set(id, g);
      return g;
    };
  for (const r of rows) {
    if (!stands(r)) group('inbox', places.inbox).rows.push(r);
    else if (r.file!.kind === 'review') group('review', places.review).rows.push(r);
    else group(`folder:${r.file!.folder}`, r.file!.folder).rows.push(r);
  }
  const top = (path: string) => path.split('/')[0]!,
    tops = [...new Set(places.folders.map(top))],
    at = (list: string[], x: string) => list.indexOf(x) + 1 || list.length + 1,
    /** Next to its neighbours, and a folder before the ones inside it. */
    place = (g: Group): number[] => {
      if (!g.id.startsWith('folder:')) return [g.id === 'inbox' ? 2e6 : 1e6];
      const path = g.id.slice('folder:'.length);
      return [at(tops, top(path)), g.parent ? 1 : 0, at(places.folders, path)];
    },
    compare = (a: number[], b: number[]) => a.map((n, i) => n - (b[i] ?? 0)).find(Boolean) ?? 0;
  return [...all.values()].sort((a, b) => compare(place(a), place(b)) || names.compare(a.id, b.id));
}
/** The colour of a folder: its top folder's place in the settings. -1: none, for review, the inbox, and all after the fifth. */
export function shade(g: Group, places: Places): number {
  if (!g.id.startsWith('folder:')) return -1;
  const top = (path: string) => path.split('/')[0]!,
    at = [...new Set(places.folders.map(top))].indexOf(top(g.id.slice('folder:'.length)));
  return at < 5 ? at : -1;
}
/** `where`: all, one group, or a folder with everything inside it. */
export const within = (where: string, id: string) => !where || id === where || id.startsWith(`${where}/`);
export function found(r: Row, search: string): boolean {
  const text = (s: string) => s.normalize('NFC').toLowerCase();
  return text(`${r.name}\n${r.file?.folder ?? ''}/${r.file?.newName ?? ''}`).includes(text(search.trim()));
}
export interface Branch {
  id: string;
  name: string;
  files: number;
  inside: { id: string; name: string; files: number }[];
}
/** The folders as a tree with one level, for the side of the page. */
export function tree(list: Group[]): Branch[] {
  const tops = new Map<string, Branch>();
  for (const g of list) {
    const folder = g.id.startsWith('folder:'),
      path = folder && g.parent ? `${g.parent}/${g.name}` : g.name,
      top = folder ? path.split('/')[0]! : g.name,
      id = folder ? `folder:${top}` : g.id,
      b = tops.get(id) ?? { id, name: top, files: 0, inside: [] };
    tops.set(id, b);
    b.files += g.rows.length;
    if (id !== g.id) b.inside.push({ id: g.id, name: path.slice(top.length + 1), files: g.rows.length });
  }
  return [...tops.values()];
}
