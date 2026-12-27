import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { type Config, nameKey, validateConfig } from './config';
import { exclusiveRename, type RenameOptions } from './fsx';
import { appendHistory, newRunId, reconcileIntents, stamp } from './history';
import { assertApplyAllowed, protectedName, resolveLayout } from './paths';
import { defaultConfigPath, loadSettings, parseJson, type Settings, saveNames } from './settings';
import { stateFiles } from './state';

/** The names before 1.0, and for everybody who prefers them. English is the default config. */
const GERMAN: Record<string, string> = {
  uni: '01_Uni',
  invoices: '02_Admin & Finanzen/Rechnungen',
  contracts: '02_Admin & Finanzen/Verträge',
  bank: '02_Admin & Finanzen/Bank',
  tax: '02_Admin & Finanzen/Steuern',
  receipts: '02_Admin & Finanzen/Belege',
  admin: '02_Admin & Finanzen',
  dev: '03_Projekte & Dev',
  personal: '04_Persönlich',
  tickets: '04_Persönlich/Tickets',
  images: '05_Bilder',
};
export const LANGUAGES = ['english', 'german'] as const;
export type Names = Record<string, string>;
/** What every folder is called now: `inbox`, `review` and the route ids. Names of routes are paths from the root, `review` is a name in the inbox. */
export const namesOf = (c: Config): Names => ({
  inbox: c.inbox,
  review: c.review,
  ...Object.fromEntries(c.routes.map(r => [r.id, r.folder])),
});
export const settingOf = (id: string) => (id === 'inbox' || id === 'review' ? id : `folder:${id}`);
export async function language(name: string, c: Config): Promise<Names> {
  if (!(LANGUAGES as readonly string[]).includes(name)) throw Error(`folders use ${LANGUAGES.join('|')}`);
  const names =
      name === 'german'
        ? GERMAN
        : Object.fromEntries(
            (parseJson(await readFile(defaultConfigPath, 'utf8')).routes as { id: string; folder: string }[]).map(r => [
              r.id,
              r.folder,
            ]),
          ),
    now = namesOf(c);
  return Object.fromEntries(Object.entries(names).filter(([id]) => id in now));
}

export interface FolderStep {
  /** `rename`: a real folder gets the new name. `create`: a new parent folder is needed. `setting`: only the setting changes. */
  action: 'rename' | 'create' | 'setting' | 'problem';
  from: string;
  to: string;
  detail?: string;
  /** What every folder is called once this step is done. */
  names: Names;
}
const segs = (p: string) => p.split('/');
const under = (p: string, dir: string) => nameKey(`${p}/`).startsWith(nameKey(`${dir}/`));
const swap = (p: string, from: string, to: string) =>
  under(p, from) ? [...segs(to), ...segs(p).slice(segs(from).length)].join('/') : p;
/** `review` lives in the inbox: as a path from the root, like all the others. */
const asPaths = (n: Names): Names => ({ ...n, review: `${n.inbox}/${n.review}` });
const asNames = (p: Names): Names => ({ ...p, review: segs(p.review!).at(-1)! });

/** Looks only. The steps that turn the folders of today into the wanted ones: parents first, a shared parent once. */
export async function planFolders(config: Config, change: Names): Promise<FolderStep[]> {
  const layout = await resolveLayout(config),
    now = namesOf(config);
  for (const id of Object.keys(change))
    if (!(id in now)) throw Error(`there is no folder "${id}". Possible: ${Object.keys(now).join(', ')}`);
  const wantNames = { ...now, ...change };
  const { classifier: _classifier, ocr: _ocr, ...file } = config; // these two are never in a file, and refused there
  validateConfig({
    ...file,
    inbox: wantNames.inbox,
    review: wantNames.review,
    routes: config.routes.map(r => ({ ...r, folder: wantNames[r.id] })),
  }); // the same checks as for a config file, before anything is touched
  let cur = asPaths(now);
  const want = asPaths(wantNames),
    steps: FolderStep[] = [],
    made = new Set<string>(),
    gone = new Set<string>();
  /** The folder as it will be when the steps so far are done. */
  const there = async (rel: string) => {
    if (made.has(nameKey(rel))) return true;
    let at = rel;
    for (const s of [...steps].reverse()) if (s.action === 'rename') at = swap(at, s.to, s.from);
    if ([...gone].some(g => under(rel, g)) && at === rel) return false;
    const s = await lstat(join(layout.root, at)).catch(() => null);
    if (s && !s.isDirectory()) throw Error(`${at} is not a folder`);
    return !!s;
  };
  const add = (action: FolderStep['action'], from: string, to: string, detail?: string) => {
    if (action === 'rename') {
      cur = Object.fromEntries(Object.entries(cur).map(([k, p]) => [k, swap(p, from, to)]));
      gone.add(from);
    }
    if (action === 'create') made.add(nameKey(to));
    steps.push({ action, from, to, ...(detail ? { detail } : {}), names: asNames(cur) });
  };
  const only = (id: string, detail: string) => {
    const from = cur[id]!;
    cur = { ...cur, [id]: want[id]! };
    add('setting', from, want[id]!, detail);
  };
  const ids = Object.keys(now).sort((a, b) => segs(cur[a]!).length - segs(cur[b]!).length);
  for (const id of ids) {
    if (cur[id] === want[id]) continue;
    const a = segs(cur[id]!),
      b = segs(want[id]!),
      k = a.findIndex((s, i) => s !== b[i]);
    // A parent that all its folders want to rename in the same way is renamed as a whole, with everything else in it.
    const from = a.slice(0, k + 1).join('/'),
      to = b.slice(0, k + 1).join('/'),
      together = k >= 0 && k < b.length && ids.every(x => !under(cur[x]!, from) || under(want[x]!, to));
    const [src, dst] = together ? [from, to] : [cur[id]!, want[id]!];
    if (nameKey(src) === nameKey(dst)) {
      only(id, 'only the spelling changes: the folder itself keeps its name');
      continue;
    }
    if (under(dst, src) || under(src, dst)) {
      add('problem', src, dst, 'one is inside the other: move the files yourself');
      return steps;
    }
    const [old, target] = [await there(src), await there(dst)];
    if (old && target) {
      add('problem', src, dst, 'both exist, and cloudtidy never merges folders');
      return steps;
    }
    if (!old) {
      only(id, target ? 'the folder already has this name' : 'the folder does not exist yet');
      continue;
    }
    if (!together && ids.some(x => x !== id && under(cur[x]!, src))) {
      only(id, `${src} also holds other folders and stays; files that are in it stay there`);
      continue;
    }
    for (let n = 1; n < segs(dst).length; n++) {
      const parent = segs(dst).slice(0, n).join('/');
      if (!(await there(parent))) add('create', '', parent);
    }
    add('rename', src, dst);
    if (cur[id] !== want[id]) ids.push(id); // the parent is done, the folder itself may still need its new name
  }
  return steps;
}

export interface FolderResult {
  steps: FolderStep[];
  /** Set when a step failed: the steps before it are done, the settings say so. */
  failed?: string;
}
/**
 * Renames the real folders and changes the settings with them. The caller holds the run lock. Every rename is journaled like a move, so `undo`
 * still finds what was sorted into the old folder. Never merges, never overwrites.
 */
export async function applyFolders(
  settings: Settings,
  change: Names,
  o: { rename?: RenameOptions } = {},
): Promise<FolderResult> {
  const { config } = settings,
    layout = await resolveLayout(config),
    history = stateFiles(config).history;
  await assertApplyAllowed(layout, config);
  await reconcileIntents(history); // paths of unfinished moves are about to change
  const steps = await planFolders(config, change),
    bad = steps.find(s => s.action === 'problem');
  if (bad) return { steps, failed: `${bad.from} → ${bad.to}: ${bad.detail}` };
  const runId = newRunId();
  for (const s of steps) {
    const [from, to] = [join(layout.root, s.from), join(layout.root, s.to)];
    for (const p of [...segs(s.from), ...segs(s.to)])
      if (p && protectedName(p, config)) return { steps, failed: `${p} is a protected name` };
    if (s.action === 'create') await mkdir(to, { mode: 0o755 });
    if (s.action === 'rename') {
      const st = await lstat(from);
      if (!st.isDirectory() || nameKey(await realpath(from)) !== nameKey(from))
        return { steps, failed: `${s.from} is not a plain folder` };
      const rec = { type: 'folder' as const, ...stamp(runId), from, to, ino: st.ino };
      await appendHistory(history, rec);
      const r = await exclusiveRename(from, to, o.rename);
      await appendHistory(
        history,
        r === 'ok'
          ? { type: 'commit', ...stamp(runId), of: rec.id }
          : { type: 'abort', ...stamp(runId), of: rec.id, why: r },
      );
      if (r !== 'ok') return { steps, failed: `${s.from} → ${s.to}: ${r}` };
    }
    await saveNames(settings, s.names);
  }
  // Read again: the settings on disk must now say exactly this.
  const saved = namesOf((await loadSettings({ file: settings.file })).config),
    wrong = Object.keys(change).filter(id => saved[id] !== change[id]);
  return wrong.length ? { steps, failed: `the settings still say otherwise for: ${wrong.join(', ')}` } : { steps };
}

export interface FolderRow {
  id: string;
  folder: string;
  source: string;
  /** null: the folder does not exist or cannot be read. */
  files: number | null;
}
export async function listFolders(s: Settings): Promise<FolderRow[]> {
  const layout = await resolveLayout(s.config);
  return Promise.all(
    Object.entries(asPaths(namesOf(s.config))).map(async ([id, folder]) => ({
      id,
      folder,
      source: s.from[settingOf(id)]?.label ?? 'default',
      files: await readdir(join(layout.root, folder), { withFileTypes: true }).then(
        l => l.filter(e => e.isFile() && !e.name.startsWith('.')).length,
        () => null,
      ),
    })),
  );
}
