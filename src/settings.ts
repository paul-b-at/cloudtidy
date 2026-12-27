import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type Config, expandHome, record, repoRoot, resolvePaths, validateConfig } from './config';

/**
 * Where the settings come from, weakest first: the defaults of the repository, presets, the user's config.json, the .env file next to it,
 * variables of the terminal. Nobody has to edit a file of the repository, so `git pull` keeps working.
 */
export interface Settings {
  config: Config;
  /** The user's config file (it may not exist) and the .env file next to it. */
  file: string;
  envFile: string;
  /** Per setting (`root`, `inbox`, `folder:uni`, ...): what set it. A setting that is missing here has its default. */
  from: Record<string, Source>;
}
export interface Source {
  kind: 'preset' | 'config' | 'env-file' | 'terminal';
  /** For people: `preset "austria"`, a file, or a variable. */
  label: string;
}
type Json = Record<string, unknown>;

export const defaultConfigPath = resolve(repoRoot, 'config/default.config.json');
const presetDir = resolve(repoRoot, 'config/presets');
export const userConfigPath = (home = homedir()) => join(home, '.config', 'cloudtidy', 'config.json');

/** Variables that change a setting. None of them can start a program or switch on automatic sorting. */
const PLAIN = {
  CLOUDTIDY_ROOT: 'root',
  CLOUDTIDY_INBOX: 'inbox',
  CLOUDTIDY_REVIEW: 'review',
  CLOUDTIDY_STATE_DIR: 'stateDir',
  CLOUDTIDY_LOG_DIR: 'logDir',
} as const;
const FOLDER = 'CLOUDTIDY_FOLDER_';
/** Not settings: labels and switches of the LaunchAgent and the tests, and the choice of the config file itself. */
const OTHER = new Set([
  'CLOUDTIDY_CONFIG',
  'CLOUDTIDY_CONTEXT',
  'CLOUDTIDY_DEMO_DIR',
  'CLOUDTIDY_QUIET',
  'CLOUDTIDY_NO_NOTIFY',
  'CLOUDTIDY_TEXTUTIL',
  'CLOUDTIDY_PDFTOTEXT', // still in the LaunchAgent of old installations
]);
/** `--demo`: no variable of the terminal may lead the demo to other folders. */
export const forgetVariables = (env: Record<string, string | undefined>) => {
  for (const k of Object.keys(env)) if (k in PLAIN || k.startsWith(FOLDER) || k === 'CLOUDTIDY_CONFIG') delete env[k];
};
export const folderVariable = (id: string) => FOLDER + id.toUpperCase().replaceAll('-', '_');
/** The variable that sets `root`, `inbox`, `folder:uni`, ... */
export const variableFor = (setting: string) =>
  setting.startsWith('folder:')
    ? folderVariable(setting.slice(7))
    : Object.entries(PLAIN).find(([, s]) => s === setting)?.[0];

/** `NAME=value` lines, `#` comments, optional quotes and `export`. Nothing is expanded or run. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const [n, raw] of text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^#"']*?))\s*(?:#.*)?$/.exec(line);
    if (!m) throw Error(`line ${n + 1} is not NAME="value"`);
    if (m[1]! in out) throw Error(`line ${n + 1}: ${m[1]} is set twice`);
    out[m[1]!] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

export async function readOwn(file: string): Promise<string | null> {
  try {
    const s = await stat(file),
      me = process.getuid?.();
    if ((me !== undefined && s.uid !== me && s.uid !== 0) || s.mode & 0o002)
      throw Error('belongs to somebody else or everybody may change it');
    return await readFile(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw code ? Error(`cannot be read (${code})`) : e;
  }
}
export const parseJson = (text: string): Json => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw Error(`not valid JSON (${(e as Error).message.slice(0, 120)})`);
  }
  if (!record(json)) throw Error('Invalid configuration: the file must contain a JSON object');
  return json;
};
/** Errors say which file they come from. */
async function inFile<T>(file: string, f: () => Promise<T> | T): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw Error(`config file ${file}: ${(e as Error).message}`);
  }
}

const list = (x: unknown) => (Array.isArray(x) ? x : x === undefined ? [] : [x]);
/** Lists grow, everything else is replaced: `{"routes": {"uni": {"folder": "Study", "patterns": ["Moodle"]}}}`. `false` removes a route. */
export function overlay(base: Json, over: Json, set: (setting: string) => void): Json {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over)) {
    if (k === 'presets' || k === 'version') continue;
    if (k === 'routes') {
      if (!record(v)) throw Error('Invalid configuration: "routes" must be an object of route ids here');
      const routes = out.routes as Json[];
      for (const [id, change] of Object.entries(v)) {
        const at = routes.findIndex(r => r.id === id);
        if (change === false) {
          if (at < 0) throw Error(`Invalid configuration: "routes.${id}" does not exist, so it cannot be removed`);
          routes.splice(at, 1);
          continue;
        }
        if (!record(change))
          throw Error(`Invalid configuration: "routes.${id}" must be an object, or false to remove it`);
        if ('id' in change) throw Error(`Invalid configuration: "routes.${id}": the id is the key, remove "id"`);
        if ('folder' in change) set(`folder:${id}`);
        const old = routes[at];
        if (!old) {
          routes.push({ id, rename: false, patterns: [], ...change });
          continue;
        }
        const next: Json = { ...old, ...change };
        for (const l of ['patterns', 'evidence'] as const)
          if (l in change) next[l] = [...list(old[l]), ...list(change[l])];
        routes[at] = next;
      }
    } else if (k === 'knownSenders' || k === 'blocklist') {
      const name = (s: unknown) => (record(s) ? s.name : s);
      const added = list(v);
      out[k] = [...list(out[k]).filter(o => !added.some(a => name(a) === name(o))), ...added];
    } else if (record(v) && record(out[k])) out[k] = { ...(out[k] as Json), ...v };
    else {
      out[k] = v;
      set(k);
    }
  }
  return out;
}
/** Settings from variables. An unknown CLOUDTIDY_ name is an error: a typo must not sort files into the wrong folder. */
function applyVariables(raw: Json, vars: Record<string, string | undefined>, set: (setting: string) => void) {
  const routes = raw.routes as Json[];
  for (const [name, value] of Object.entries(vars)) {
    if (!name.startsWith('CLOUDTIDY_') || OTHER.has(name)) continue;
    if (value === undefined || value === '') continue; // an empty variable is as good as none
    if (name.startsWith(FOLDER)) {
      const hit = routes.filter(r => typeof r.id === 'string' && folderVariable(r.id) === name);
      if (hit.length !== 1)
        throw Error(
          `${name}: there is no folder of that name. Possible: ${routes.map(r => folderVariable(String(r.id))).join(', ')}`,
        );
      hit[0]!.folder = value;
      set(`folder:${hit[0]!.id}`);
    } else if (Object.hasOwn(PLAIN, name)) {
      const key = PLAIN[name as keyof typeof PLAIN];
      raw[key] = value;
      set(key);
    } else throw Error(`${name} is not a setting. Possible: ${Object.keys(PLAIN).join(', ')}, ${FOLDER}<ID>`);
  }
}

export interface LoadOptions {
  /** `--config`; else CLOUDTIDY_CONFIG; else ~/.config/cloudtidy/config.json, which does not have to exist. */
  file?: string;
  env?: Record<string, string | undefined>;
  home?: string;
}
/** All layers put together, not checked yet. */
export async function readSettings(o: LoadOptions = {}): Promise<Omit<Settings, 'config'> & { raw: Json }> {
  const env = o.env ?? process.env,
    named = o.file ?? (env.CLOUDTIDY_CONFIG ? expandHome(env.CLOUDTIDY_CONFIG) : undefined),
    file = named ?? userConfigPath(o.home),
    envFile = join(dirname(file), '.env'),
    from: Settings['from'] = {};
  const own = await inFile(file, async () => {
    const text = await readOwn(file);
    if (text === null && file !== userConfigPath(o.home)) throw Error('not found');
    return text === null ? {} : parseJson(text);
  });
  let raw: Json;
  if (Array.isArray(own.routes))
    raw = structuredClone(own); // a complete config: nothing is added to it
  else {
    raw = await inFile(defaultConfigPath, async () => parseJson(await readFile(defaultConfigPath, 'utf8')));
    raw = await inFile(file, async () => {
      if (own.version !== undefined && own.version !== 1)
        throw Error(`Invalid configuration: "version" must be 1 (found ${JSON.stringify(own.version)})`);
      for (const p of list(own.presets)) {
        if (typeof p !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(p))
          throw Error('Invalid configuration: "presets" must be a list of names');
        const text = await readFile(join(presetDir, `${p}.json`), 'utf8').catch(() => {
          throw Error(`Invalid configuration: there is no preset "${p}"`);
        });
        raw = overlay(raw, parseJson(text), s => {
          from[s] = { kind: 'preset', label: `preset "${p}"` };
        });
      }
      return overlay(raw, own, s => {
        from[s] = { kind: 'config', label: file };
      });
    });
  }
  if (Array.isArray(own.routes)) {
    for (const k of Object.values(PLAIN)) if (k in own) from[k] = { kind: 'config', label: file };
    for (const r of own.routes) if (record(r)) from[`folder:${r.id}`] = { kind: 'config', label: file };
  }
  await inFile(envFile, async () => {
    const vars = parseEnv((await readOwn(envFile)) ?? '');
    for (const k of Object.keys(vars))
      if (!k.startsWith('CLOUDTIDY_') || OTHER.has(k)) throw Error(`${k} is not a setting of cloudtidy`);
    applyVariables(raw, vars, s => {
      from[s] = { kind: 'env-file', label: envFile };
    });
  });
  applyVariables(raw, env, s => {
    from[s] = { kind: 'terminal', label: `${variableFor(s)} in this terminal` };
  });
  return { raw, file, envFile, from };
}
export async function loadSettings(o: LoadOptions = {}): Promise<Settings> {
  const { raw, ...rest } = await readSettings(o),
    variables = Object.values(rest.from).some(s => s.kind === 'env-file' || s.kind === 'terminal'),
    where = variables ? `${rest.file} (with ${basename(rest.envFile)} and variables)` : rest.file;
  return { config: await inFile(where, () => resolvePaths(validateConfig(raw))), ...rest };
}
export const loadConfig = async (file?: string): Promise<Config> => (await loadSettings({ file })).config;
/** The LaunchAgent does not see the variables of a terminal. What to do about each value that only exists there. */
export const terminalOnly = (s: Settings): string[] => {
  const mine = Object.entries(s.from).filter(([, v]) => v.kind === 'terminal');
  return mine.length
    ? [
        `Background sorting does not see the variables of this terminal. Put them into ${s.envFile}:`,
        ...mine.map(([k]) => `  ${variableFor(k)}="${process.env[variableFor(k)!]}"`),
      ]
    : [];
};

/**
 * Writes folder names back to where each one is set: the .env file if it is set there, else config.json. Only names that differ from the
 * settings in effect are touched; a name that is the default again is removed from config.json.
 */
export async function saveNames(settings: Settings, names: Record<string, string>): Promise<void> {
  const { config } = await loadSettings({ file: settings.file }),
    current: Record<string, string> = {
      inbox: config.inbox,
      review: config.review,
      ...Object.fromEntries(config.routes.map(r => [r.id, r.folder])),
    },
    changed = Object.entries(names).filter(([id, name]) => current[id] !== name),
    setting = (id: string) => (id === 'inbox' || id === 'review' ? id : `folder:${id}`);
  if (!changed.length) return;
  const inEnv = changed.filter(([id]) => settings.from[setting(id)]?.kind === 'env-file'),
    inConfig = changed.filter(([id]) => settings.from[setting(id)]?.kind !== 'env-file');
  if (inEnv.length) {
    let text = (await readOwn(settings.envFile)) ?? '';
    for (const [id, name] of inEnv) {
      const v = variableFor(setting(id))!,
        line = new RegExp(`^([ \\t]*(?:export[ \\t]+)?${v}[ \\t]*=).*$`, 'm');
      if (name.includes('"')) throw Error(`${v}: a name in ${settings.envFile} cannot contain "`);
      text = text.replace(line, (_, start: string) => `${start}"${name}"`);
    }
    await replaceFile(settings.envFile, text);
  }
  if (inConfig.length) {
    const own = parseJson((await readOwn(settings.file)) ?? '{}'),
      base = parseJson(await readFile(defaultConfigPath, 'utf8')),
      find = (routes: unknown, id: string) =>
        Array.isArray(routes) ? (routes as Json[]).find(r => r.id === id) : undefined;
    for (const [id, name] of inConfig) {
      if (id === 'inbox' || id === 'review') {
        if (base[id] === name && !Array.isArray(own.routes)) delete own[id];
        else own[id] = name;
        continue;
      }
      if (Array.isArray(own.routes)) {
        find(own.routes, id)!.folder = name;
        continue;
      }
      own.routes ??= {};
      const routes = own.routes as Json,
        mine = { ...(record(routes[id]) ? routes[id] : {}) } as Json;
      if (find(base.routes, id)?.folder === name) delete mine.folder;
      else mine.folder = name;
      if (Object.keys(mine).length) routes[id] = mine;
      else delete routes[id];
      if (!Object.keys(routes).length) delete own.routes;
    }
    await replaceFile(settings.file, `${JSON.stringify(own, null, 2)}\n`);
  }
}
/** Automatic sorting on or off, in config.json. */
export async function saveAutomatic(settings: Settings, apply: boolean): Promise<void> {
  if (settings.config.daemon.apply === apply) return;
  const own = parseJson((await readOwn(settings.file)) ?? '{}');
  own.daemon = { ...(record(own.daemon) ? own.daemon : {}), apply };
  await replaceFile(settings.file, `${JSON.stringify(own, null, 2)}\n`);
}
/** Whole or not at all, also when the file is a link into somebody's dotfiles. */
export async function replaceFile(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const real = await realpath(file).catch(() => file),
    mode = await stat(real).then(
      s => s.mode & 0o777,
      () => 0o600,
    ),
    tmp = `${real}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, text, { mode, flag: 'wx' });
    await rename(tmp, real);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
