import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { type Config, safeName } from './config';
import { assertApplyAllowed, key, type Layout, protectedName } from './paths';

export interface InitStep {
  path: string;
  action: 'create' | 'exists' | 'problem';
  detail?: string;
}
export interface InitPlan {
  steps: InitStep[];
  create: number;
  problems: number;
}
/** Every directory cloudtidy expects: `_Inbox`, `_Inbox/Needs_Review`, each route's bucket and the configured sub-folders (all prefixes), deduplicated. Only `setup` ever creates them. */
export function taxonomy(config: Config): string[] {
  const seen = new Map<string, string>(),
    add = (p: string) => {
      if (!seen.has(key(p))) seen.set(key(p), p);
    };
  add(config.inbox);
  add(`${config.inbox}/${config.review}`);
  for (const r of config.routes) {
    const parts = r.folder.split('/');
    for (let i = 1; i <= parts.length; i++) add(parts.slice(0, i).join('/'));
  }
  return [...seen.values()];
}
async function inspect(layout: Layout, config: Config, rel: string): Promise<InitStep> {
  const parts = rel.split('/'),
    abs = join(layout.root, ...parts);
  if (parts.some(p => !safeName(p) || protectedName(p, config)))
    return { path: rel, action: 'problem', detail: 'unsafe or protected name in the configuration' };
  try {
    const s = await lstat(abs);
    if (s.isSymbolicLink()) return { path: rel, action: 'problem', detail: 'is a symlink' };
    if (!s.isDirectory()) return { path: rel, action: 'problem', detail: 'exists but is not a folder' };
    if (key(await realpath(abs)) !== key(abs))
      return { path: rel, action: 'problem', detail: 'real path differs (symlinked parent?)' };
    return { path: rel, action: 'exists' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { path: rel, action: 'create' };
    if ((e as NodeJS.ErrnoException).code === 'ENOTDIR')
      return { path: rel, action: 'problem', detail: 'a parent exists but is not a folder' };
    throw e;
  }
}
/** Read-only: what `setup` would create. */
export async function planInit(layout: Layout, config: Config): Promise<InitPlan> {
  const steps: InitStep[] = [];
  for (const rel of taxonomy(config)) steps.push(await inspect(layout, config, rel));
  return {
    steps,
    create: steps.filter(s => s.action === 'create').length,
    problems: steps.filter(s => s.action === 'problem').length,
  };
}
/**
 * Creates the missing folders, parents first, one `mkdir` each (never recursive, never over an existing entry). Run it only once iCloud Drive
 * has fully synced: a folder created locally before the cloud copy arrives would later appear as "01_Studies 2". Refuses outside iCloud Drive.
 */
export async function applyInit(layout: Layout, config: Config): Promise<InitPlan> {
  await assertApplyAllowed(layout, config);
  const plan = await planInit(layout, config);
  if (plan.problems)
    throw Error(
      `The folders cannot be created: ${plan.steps
        .filter(s => s.action === 'problem')
        .map(s => `${s.path} (${s.detail})`)
        .join('; ')}`,
    );
  for (const s of plan.steps)
    if (s.action === 'create') await mkdir(join(layout.root, ...s.path.split('/')), { mode: 0o755 });
  return plan;
}
