// The shipped config and its validation.

import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { oneFileMaxSeconds, routeEvidence, routePatterns, validateConfig, worstCaseLockSeconds } from '../src/config';
import { loadConfig } from '../src/settings';
import { baseJson, cfgFor, defaultConfig as config, route, runCli, sandbox } from './helpers';

const invalid = (patch: Record<string, unknown>) => {
  try {
    validateConfig({ ...baseJson, ...patch });
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};

test('default config validates and carries the Notion Tier-1 patterns (whole-word, Unicode aware)', () => {
  expect(config.routes.map(r => r.id)).toEqual([
    'uni',
    'invoices',
    'contracts',
    'bank',
    'tax',
    'receipts',
    'admin',
    'dev',
    'personal',
    'tickets',
    'images',
  ]);
  expect(route('admin')).toMatchObject({ folder: '02_Admin & Finance', rename: false }); // root; round 11: strong authority markers are Tier-1 patterns again
  for (const [id, folder] of [
    ['bank', 'Bank'],
    ['tax', 'Taxes'],
    ['receipts', 'Receipts'],
  ] as const)
    expect(route(id)).toMatchObject({ folder: `02_Admin & Finance/${folder}`, rename: false });
  expect(route('invoices').folder).toBe('02_Admin & Finance/Invoices');
  expect(route('contracts').folder).toBe('02_Admin & Finance/Contracts');
  expect(config.daemon.apply).toBe(false);
  expect(config.naming.datePrefix).toBe(false);
  expect(config.allowNonICloudRoot).toBe(false);
  expect(config.model.maxDeferHours).toBe(24);
  expect(config.knownSenders.map(k => k.name)).toContain('Wien Energie');
  expect(routePatterns(route('invoices'))[0]!.test('Zahlungsziel: 14 Tage')).toBe(true);
});
for (const folder of [
  '../oops',
  '/tmp/oops',
  '_Archiv/anything',
  '01_Studies/../Shortcuts',
  '01_Studies/.secret',
  '01_Studies/a\\b',
  '01_Studies/a~b',
  'Pages/x',
])
  test(`reject route traversal or protected bucket: ${folder}`, () =>
    expect(() => validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], folder }] })).toThrow());
test('reject duplicate route IDs', () =>
  expect(() => validateConfig({ ...baseJson, routes: [baseJson.routes[0], baseJson.routes[0]] })).toThrow());
test('every route may be renamed, but only with a document type', () => {
  const only = (more: object) => validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], ...more }] });
  expect(only({ rename: true, docType: 'Notes' }).routes[0]).toMatchObject({ rename: true, docType: 'Notes' });
  expect(() => only({ rename: true })).toThrow('"docType"');
});
test('folders are free names inside the root: not in the inbox, not protected, not twice', () => {
  const only = (more: object, top: object = {}) =>
    validateConfig({ ...baseJson, ...top, routes: [{ ...baseJson.routes[0], ...more }, baseJson.routes[1]] });
  for (const folder of ['Money', 'Money/2026/Bills', 'Größe & Co', '05_Neu'])
    expect(only({ folder }).routes[0]!.folder).toBe(folder);
  expect(() => only({ folder: '_INBOX/x' })).toThrow('must not be inside the inbox');
  expect(() => only({ folder: 'Post/x' }, { inbox: 'Post' })).toThrow('must not be inside the inbox');
  for (const folder of ['../x', '/x', 'a//b', '.x', 'a~b', 'a/ b', ''])
    expect(() => only({ folder }), folder).toThrow('"folder"');
  for (const folder of ['Pages', 'x/_Archiv', '_archive'])
    expect(() => only({ folder }), folder).toThrow('never touches');
  expect(() => only({ folder: baseJson.routes[1].folder.toUpperCase() })).toThrow('used by another route');
  for (const inbox of ['a/b', '..', '', 'x~', 3]) expect(() => only({}, { inbox }), String(inbox)).toThrow('"inbox"');
  expect(only({}, { inbox: 'Post', review: 'Check' })).toMatchObject({ inbox: 'Post', review: 'Check' });
});
test('reject unknown keys, bad regex, bad numbers', () => {
  expect(() => validateConfig({ ...baseJson, daemonn: {} })).toThrow();
  expect(() => validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], patterns: ['('] }] })).toThrow();
  expect(() => validateConfig({ ...baseJson, debounceMs: -1 })).toThrow();
  expect(() => validateConfig({ ...baseJson, daemon: { apply: 'yes' } })).toThrow();
});
test('gap: daemon.apply defaults to false when the key (or the whole daemon block) is absent', () => {
  const { daemon: _d, ...noDaemon } = baseJson;
  expect(validateConfig(noDaemon).daemon.apply).toBe(false);
  expect(validateConfig({ ...baseJson, daemon: { notify: true } }).daemon.apply).toBe(false);
  expect(() => validateConfig({ ...baseJson, daemon: { apply: 'true' } })).toThrow();
  expect(() => validateConfig({ ...baseJson, daemon: { apply: 1 } })).toThrow();
});
test('defaults: daemon.intervalSec 120 and stabilityRetries 2 (shared window), in the shipped config and as validation defaults', () => {
  expect(config.daemon.intervalSec).toBe(120);
  expect(config.stabilityRetries).toBe(2);
  const bare = { ...baseJson };
  delete bare.stabilityRetries;
  bare.daemon = {};
  const v = validateConfig(bare);
  expect(v.stabilityRetries).toBe(2);
  expect(v.daemon.intervalSec).toBe(120);
});
test('config errors name the key and the reason; a missing config or root is a clean message, not a raw ENOENT', async () => {
  const bad = (patch: Record<string, unknown>) => {
    try {
      validateConfig({ ...baseJson, ...patch });
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  };
  expect(bad({ daemon: { intervalSec: 5 } })).toBe(
    'Invalid configuration: "daemon.intervalSec" must be a whole number from 60 to 86400 (found 5)',
  );
  expect(bad({ model: { maxDeferHours: 'x' } })).toContain('"model.maxDeferHours"');
  expect(bad({ routes: [{ ...baseJson.routes[0], patterns: ['('] }] })).toMatch(
    /routes\[0\] \("uni"\): "patterns\[0\]" is not a valid regular expression/,
  );
  expect(bad({ routes: [{ ...baseJson.routes[0], folder: '_Inbox/Neu' }] })).toContain('must not be inside the inbox');
  expect(bad({ timeoutMs: 1 })).toContain('"timeoutMs"');
  expect(bad({ naming: { datePrefix: 'yes' } })).toContain('"naming.datePrefix" must be true or false');
  await expect(loadConfig('/nonexistent/c.json')).rejects.toThrow('not found');
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb, { root: join(sb.dir, 'nope') });
    for (const args of [['preview'], ['setup', '--folders'], ['sort'], ['undo']]) {
      const r = await runCli([...args, '--config', cfg]);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toContain('root folder not found');
      expect(r.err).not.toContain('ENOENT');
    }
    await writeFile(join(sb.dir, 'broken.json'), '{ nope');
    const r = await runCli(['status', '--config', join(sb.dir, 'broken.json')]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('not valid JSON');
  } finally {
    await sb.cleanup();
  }
});
test('A config: maxRunSeconds defaults to 300, range 60-3600, validated like the other numbers; the worst-case lock hold is budget + one file', () => {
  expect(config.maxRunSeconds).toBe(300);
  expect(baseJson.maxRunSeconds).toBe(300);
  expect(validateConfig({ ...baseJson, maxRunSeconds: undefined }).maxRunSeconds).toBe(300);
  for (const bad of [59, 3601, 1.5, '300', null])
    expect(() => validateConfig({ ...baseJson, maxRunSeconds: bad }), String(bad)).toThrow('"maxRunSeconds"');
  expect(validateConfig({ ...baseJson, maxRunSeconds: 60 }).maxRunSeconds).toBe(60);
  expect(validateConfig({ ...baseJson, maxRunSeconds: 3600 }).maxRunSeconds).toBe(3600);
  expect(worstCaseLockSeconds(config)).toBe(300 + oneFileMaxSeconds(config));
  expect(oneFileMaxSeconds(config)).toBeGreaterThanOrEqual(2 * 60);
});
test('R7 patterns that match the empty string are rejected (no accidental match-all route); real patterns and the empty list are fine', () => {
  const withP = (patterns: string[]) => () =>
    validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], patterns }] });
  for (const p of ['(?:a|)', 'a*', '.*', '(?:)', 'x?', '|Rechnung'])
    expect(withP([p]), p).toThrow('matches the empty string');
  expect(withP(['Kontoauszug'])).not.toThrow();
  expect(withP([])).not.toThrow();
  expect(withP(['('])).toThrow('not a valid regular expression');
  for (const r of config.routes) for (const re of routePatterns(r)) expect(re.test(''), r.id).toBe(false);
});
test('R8 config validation of `evidence` (same rules as patterns)', () => {
  const withE = (evidence: unknown) => () =>
    validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], evidence }] });
  expect(withE(['SVS', 'Magistrat(?:s\\p{L}*)?'])).not.toThrow();
  expect(withE([])).not.toThrow();
  expect(withE(undefined)).not.toThrow();
  expect(withE(['(?:a|)'])).toThrow('matches the empty string');
  expect(withE(['.*'])).toThrow('matches the empty string');
  expect(withE(['('])).toThrow('not a valid regular expression');
  expect(withE([''])).toThrow('non-empty string');
  expect(withE([5])).toThrow('non-empty string');
  expect(withE('SVS')).toThrow('list of at most 16');
  expect(withE(Array.from({ length: 17 }, (_, i) => `w${i}`))).toThrow('at most 16');
  expect(withE(['x'.repeat(401)])).toThrow('at most 400');
  const v = validateConfig({ ...baseJson, routes: [{ ...baseJson.routes[0], evidence: ['SVS'] }] });
  expect(v.routes[0]!.evidence).toEqual(['SVS']);
  expect(validateConfig(baseJson).routes.find(r => r.id === 'uni')!.evidence).toBeUndefined();
  for (const r of config.routes) for (const re of routeEvidence(r)) expect(re.test(''), r.id).toBe(false);
});
test('5 a misspelled key inside a route is rejected by name', () => {
  const admin = baseJson.routes.find((r: { evidence?: unknown }) => r.evidence),
    { evidence, ...rest } = admin;
  expect(invalid({ routes: [{ ...rest, evidance: evidence }] })).toContain('unknown key "evidance"');
  expect(invalid({ routes: [{ ...rest, pattern: [] }] })).toContain('unknown key "pattern"');
  expect(invalid({ routes: [admin] })).toBe('');
});
test('14 relative root, stateDir and logDir are rejected; absolute and ~ paths are fine', () => {
  for (const k of ['root', 'stateDir', 'logDir']) {
    for (const p of ['state', './state', '../x', '~other/x'])
      expect(invalid({ [k]: p }), `${k} ${p}`).toContain(`"${k}" must be an absolute path or start with "~/"`);
    for (const p of ['/x/state', '~', '~/state']) expect(invalid({ [k]: p }), `${k} ${p}`).toBe('');
  }
});
test('18 a debounce that uses up the whole run budget is rejected; the defaults fit the smallest budget', () => {
  expect(invalid({ debounceMs: 60000, stabilityRetries: 0, maxRunSeconds: 60 })).toContain('uses up "maxRunSeconds"');
  expect(invalid({ debounceMs: 20000, stabilityRetries: 3, maxRunSeconds: 80 })).toContain('80s');
  expect(invalid({ debounceMs: 20000, stabilityRetries: 3, maxRunSeconds: 81 })).toBe('');
  expect(invalid({ maxRunSeconds: 60 })).toBe('');
});
test('19 the blocklist cannot contain a folder cloudtidy sorts into', () => {
  for (const b of ['01_Studies', '01_studies', '_Inbox', 'Needs_Review', 'Invoices'])
    expect(invalid({ blocklist: [b] }), b).toContain('"blocklist" must not contain');
  expect(invalid({ blocklist: ['Secrets'] })).toBe('');
  const routes = [{ ...baseJson.routes[0], folder: 'Persönlich' }];
  expect(invalid({ blocklist: ['Perso\u0308nlich'], routes }), 'umlaut stored in two characters').toContain(
    'must not contain',
  );
});
