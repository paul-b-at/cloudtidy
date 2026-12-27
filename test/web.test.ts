// `cloudtidy open`: who may talk to the server, and that it sorts exactly what was shown and picked. What the page looks like is tried in a browser.

import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browse } from '../src/commands/open';
import { acquireLock } from '../src/lock';
import { firstLines, peek } from '../src/peek';
import type { RunOptions } from '../src/run';
import { stateFiles } from '../src/state';
import type { FileView, RunLine, Start } from '../src/web/api';
import { startApp } from '../src/web/server';
import {
  exists,
  inboxFiles,
  inSandbox,
  model,
  put,
  type Sandbox,
  sandboxCfg,
  script,
  source,
  UNI_SHORT,
} from './helpers';

type Done = Extract<RunLine, { type: 'done' }>;
/** The app on a sandbox, and a page that has already swapped its token for a key. */
async function opened(sb: Sandbox, run: Partial<RunOptions> = {}, idleMs?: number) {
  const app = await startApp({ config: sb.config, demo: false, run: { model: model(), ...run }, idleMs }),
    origin = `http://127.0.0.1:${app.port}`,
    token = app.url.split('#')[1]!;
  let key = '';
  const ask = (name: string, body: unknown = {}, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`${origin}/api/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, authorization: `Bearer ${key}`, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      ...init,
    });
  const info = (await (await ask('start', { token })).json()) as Start;
  key = info.key;
  const json = async (name: string, body?: unknown) => (await ask(name, body)).json() as Promise<never>;
  const lines = async (name: string, body: unknown = {}) =>
    (await (await ask(name, body)).text())
      .trim()
      .split('\n')
      .map(l => JSON.parse(l) as RunLine);
  /** A run to its end; the files by name. */
  const go = async (name: 'preview' | 'sort', body: unknown = {}) => {
    const last = (await lines(name, body)).at(-1)!;
    if (last.type !== 'done') throw Error(last.type === 'error' ? last.text : last.type);
    return { ...last, by: Object.fromEntries(last.files.map(f => [f.name, f])) } as Done & {
      by: Record<string, FileView>;
    };
  };
  return { app, origin, token, info, ask, json, lines, go };
}
type Page = Awaited<ReturnType<typeof opened>>;
/** A test with an opened app; the server ends with it. */
const web = (f: (sb: Sandbox, page: Page) => Promise<void>, run?: Partial<RunOptions>) =>
  inSandbox(async sb => {
    const page = await opened(sb, run);
    try {
      await f(sb, page);
    } finally {
      await page.app.stop();
    }
  });
/** Two files for 01_Studies and one that nobody can place. */
const three = async (sb: Sandbox) => {
  await put(sb, 'one.txt', `${UNI_SHORT} one`);
  await put(sb, 'two.txt', `${UNI_SHORT} two`);
  await put(sb, 'odd.txt', 'nothing that says where this belongs, at some length');
};

test(
  'the address works once, on this computer only, and carries its token behind a #',
  web(async (_, { app, token, info, ask }) => {
    expect(app.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}$/);
    expect(info.key).toMatch(/^[0-9a-f]{64}$/);
    expect(info.key).not.toBe(token);
    const again = await ask('start', { token });
    expect(again.status).toBe(401);
    expect(await again.text()).toContain('works once');
  }),
);
test(
  'a wrong token does not use up the right one',
  inSandbox(async sb => {
    const app = await startApp({ config: sb.config, demo: false }),
      origin = `http://127.0.0.1:${app.port}`,
      start = (token: unknown) =>
        fetch(`${origin}/api/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ token }),
        });
    try {
      for (const wrong of ['', 'x', '0'.repeat(64), null, 7, ['a']]) expect((await start(wrong)).status).toBe(401);
      expect((await start(app.url.split('#')[1])).status).toBe(200);
    } finally {
      await app.stop();
    }
  }),
);
test(
  'only the page itself may call: key, Host, Origin, method and type are checked',
  web(async (sb, { origin, ask }) => {
    await three(sb);
    const status = async (...a: Parameters<typeof ask>) => (await ask(...a)).status;
    for (const name of ['preview', 'sort', 'look', 'undo', 'history', 'stats', 'peek', 'alive']) {
      expect(await status(name, {}, { authorization: '' })).toBe(401);
      for (const wrong of ['0'.repeat(64), `${'0'.repeat(63)}\u00e9`])
        expect(await status(name, {}, { authorization: `Bearer ${wrong}` })).toBe(401);
      expect(await status(name, {}, { origin: 'http://evil.example' })).toBe(403);
      expect(await status(name, {}, { origin: 'null' })).toBe(403);
      expect(await status(name, {}, { origin: origin.replace('127.0.0.1', 'localhost') })).toBe(403);
      expect(await status(name, {}, { host: 'evil.example' })).toBe(403);
      expect(await status(name, {}, { 'content-type': 'text/plain' })).toBe(415);
      expect((await fetch(`${origin}/api/${name}`)).status).toBe(405);
    }
    expect((await fetch(`${origin}/`, { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await fetch(`${origin}/`, { method: 'POST' })).status).toBe(405);
    for (const body of ['', 'x', '[]', 'null', '7']) expect(await status('alive', body)).toBe(400);
    for (const name of ['constructor', 'nothing']) expect(await status(name)).toBe(404);
    for (const path of [
      '/%2e%2e/package.json',
      '/package.json',
      '/api/',
      '/toString',
      '/index.html',
      '/LICENSES.txt',
      '/_next/',
      '/_next/%2e%2e/%2e%2e/package.json',
      '/%2e%2e/etc/passwd',
    ])
      expect((await fetch(origin + path)).status).toBe(404);
    expect(await status('alive', { x: 'y'.repeat(1_100_000) })).toBe(413);
    expect((await inboxFiles(sb)).length).toBe(3);
  }),
);
test(
  'the page: strict headers, no inline code, and nothing ever goes in as HTML',
  web(async (_, { origin, ask }) => {
    const html = await (await fetch(origin)).text(),
      files = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m => m[1]!);
    expect(files.length).toBeGreaterThan(5);
    for (const path of ['/', ...files]) {
      const r = await fetch(origin + path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(r.headers.get('content-security-policy')).not.toContain('unsafe');
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
      expect(r.headers.get('set-cookie')).toBeNull();
      for (const [name, value] of [
        ['x-content-type-options', 'nosniff'],
        ['cache-control', 'no-store'],
        ['referrer-policy', 'no-referrer'],
        ['cross-origin-resource-policy', 'same-origin'],
      ] as const)
        expect(r.headers.get(name)).toBe(value);
    }
    expect((await ask('alive')).headers.get('content-security-policy')).toContain("default-src 'none'");
    // the lines inside the HTML run by their fingerprint: another one, or one letter more, does not
    const csp = (await fetch(origin)).headers.get('content-security-policy')!,
      own = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>(.*?)<\/script>/gs)].map(m => m[1]!),
      print = (code: string) => `'sha256-${new Bun.CryptoHasher('sha256').update(code).digest('base64')}'`;
    expect(own.length).toBeGreaterThan(0);
    expect(/script-src ([^;]*)/.exec(csp)![1]!.split(' ').sort()).toEqual(["'self'", ...own.map(print)].sort());
    expect(csp).toContain(
      "style-src 'self'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'",
    );
    expect(html).not.toMatch(/<style|<[^>]*\s(?:style|on\w+)=/i);
    expect(html).not.toMatch(/(?:src|href)="(?!\/)/); // nothing from anywhere else
    for (const f of new Bun.Glob('{app,components,hooks,lib}/**/*.{ts,tsx}').scanSync(resolve('web')))
      expect(await source(`web/${f}`), f).not.toMatch(
        /innerHTML|outerHTML|insertAdjacent|document\.(?:write|cookie)|\beval\b|new Function|srcdoc|dangerously/i,
      );
  }),
);
test(
  'preview: names every file first, then each result, and moves nothing',
  web(async (sb, { lines }) => {
    await three(sb);
    const all = await lines('preview'),
      first = all[0]!,
      done = all.at(-1)!;
    if (first.type !== 'files' || done.type !== 'done') throw Error('wrong lines');
    expect(first.files.map(f => f.name).sort()).toEqual(['odd.txt', 'one.txt', 'two.txt']);
    expect(all.filter(l => l.type === 'file').length).toBe(3);
    const by = Object.fromEntries(done.files.map(f => [f.name, f]));
    expect(by['one.txt']).toMatchObject({ kind: 'move', folder: '01_Studies', newName: 'one.txt' });
    expect(by['odd.txt']).toMatchObject({ kind: 'review', folder: '_Inbox/Needs_Review' });
    expect(by['one.txt']!.id).toBe(first.files.find(f => f.name === 'one.txt')!.id);
    expect(JSON.stringify(all)).not.toContain('at some length'); // no text of a document
    expect((await inboxFiles(sb)).length).toBe(3);
  }),
);
test(
  'sort: moves the picked files and no other, and the same preview counts once',
  web(async (sb, { go, ask, lines }) => {
    await three(sb);
    const { plan, by } = await go('preview'),
      one = by['one.txt']!.id;
    for (const ids of [[], 'one', [one, '999'], ['one.txt'], ['../../one.txt'], [Number(one)], [null], undefined])
      expect((await ask('sort', { plan, ids })).status).toBe(400);
    for (const wrong of ['', 'x', plan.replace(/^./, c => (c === '0' ? '1' : '0')), 7, undefined])
      expect((await ask('sort', { plan: wrong, ids: [one] })).status).toBe(409);
    expect((await inboxFiles(sb)).length).toBe(3);
    const r = await go('sort', { plan, ids: [one] });
    expect(r.files.map(f => [f.name, f.kind])).toEqual([['one.txt', 'move']]);
    expect(await inboxFiles(sb)).toEqual(['odd.txt', 'two.txt']);
    expect(await exists(join(sb.root, '01_Studies', 'one.txt'))).toBe(true);
    expect((await ask('sort', { plan, ids: [by['two.txt']!.id] })).status).toBe(409);
    // what has been moved is no plan
    expect((await ask('sort', { plan: r.plan, ids: [r.files[0]!.id] })).status).toBe(400);
    expect((await lines('preview')).at(-1)).toMatchObject({ type: 'done' });
  }),
);
test(
  'sort: a file that changed since the preview stays, and the page says why',
  web(async (sb, { go }) => {
    await three(sb);
    const { plan, by } = await go('preview');
    await appendFile(join(sb.inbox, 'one.txt'), ' and more');
    const r = await go('sort', { plan, ids: [by['one.txt']!.id, by['two.txt']!.id] });
    expect(r.by['two.txt']!.kind).toBe('move');
    expect(r.by['one.txt']).toMatchObject({ kind: 'trouble', folder: '_Inbox', newName: 'one.txt' });
    expect(r.by['one.txt']!.why).toContain('since the preview');
    expect(await inboxFiles(sb)).toEqual(['odd.txt', 'one.txt']);
  }),
);
test(
  'sort: a file that was taken away since the preview is gone, not staying',
  web(async (sb, { go }) => {
    await three(sb);
    const { plan, by } = await go('preview');
    await rm(join(sb.inbox, 'one.txt'));
    await appendFile(join(sb.inbox, 'two.txt'), ' and more');
    const r = await go('sort', { plan, ids: [by['one.txt']!.id, by['two.txt']!.id] });
    expect(r.by['one.txt']).toMatchObject({ kind: 'trouble', gone: true });
    expect(r.by['two.txt']).toMatchObject({ kind: 'trouble', gone: false });
  }),
);
test(
  'undo: names the folder a file goes back to, and what could not go back after all',
  web(async (sb, { go, json }) => {
    await three(sb);
    const a = await go('preview'),
      { run } = await go('sort', { plan: a.plan, ids: [a.by['one.txt']!.id, a.by['two.txt']!.id] }),
      look = (await json('look', { run })) as { plan: string; files: object[] };
    expect(look.files).toHaveLength(2);
    for (const name of ['one.txt', 'two.txt'])
      expect(look.files).toContainEqual({ name, to: name, folder: '_Inbox', why: '' });
    await put(sb, 'one.txt', 'another file with the old name');
    expect((await json('undo', { plan: look.plan })) as object).toEqual({
      back: 1,
      files: [{ name: 'one.txt', to: 'one.txt', folder: '_Inbox', why: 'another file has its old name' }],
    });
  }),
);
test(
  'undo: shows what would go back, puts exactly that back, and the preview before it is void',
  web(async (sb, { go, json, ask }) => {
    await three(sb);
    expect((await ask('look')).status).toBe(404);
    const a = await go('preview'),
      sorted = await go('sort', { plan: a.plan, ids: [a.by['one.txt']!.id, a.by['two.txt']!.id] }),
      b = await go('preview');
    for (const run of ['../x', '', 7, 'nobody']) expect((await ask('look', { run })).status).toBeOneOf([400, 404]);
    await appendFile(join(sb.root, '01_Studies', 'two.txt'), ' and more');
    const look = (await json('look', { run: sorted.run })) as {
      plan: string;
      files: { name: string; to: string; why: string }[];
    };
    expect(look.files.map(f => [f.to, f.why]).sort()).toEqual([
      ['one.txt', ''],
      ['two.txt', 'it was changed since'],
    ]);
    expect((await ask('undo', { plan: 'x' })).status).toBe(409);
    // it could go back by now, but nobody was shown that
    await writeFile(join(sb.root, '01_Studies', 'two.txt'), `${UNI_SHORT} two`);
    expect(await json('undo', { plan: look.plan })).toMatchObject({ back: 1 });
    expect(await inboxFiles(sb)).toEqual(['odd.txt', 'one.txt']);
    expect((await ask('undo', { plan: look.plan })).status).toBe(409);
    expect((await ask('sort', { plan: b.plan, ids: [b.by['odd.txt']!.id] })).status).toBe(409);
    const [run] = (await json('history')) as { files: { name: string; folder: string; undone: boolean }[] }[];
    expect(run!.files.map(f => [f.name, f.folder, f.undone]).sort()).toEqual([
      ['one.txt', '01_Studies', true],
      ['two.txt', '01_Studies', false],
    ]);
    // a file that was put back stays until somebody asks for it
    expect((await go('preview')).by['one.txt']!.kind).toBe('held');
    const again = await go('preview', { again: true });
    expect(again.by['one.txt']!.kind).toBe('move');
    await go('sort', { plan: again.plan, ids: [again.by['one.txt']!.id] });
    expect(await inboxFiles(sb)).toEqual(['odd.txt']);
  }),
);
test(
  'names that pretend: control characters and changes of direction are shown, HTML is only text',
  web(async (sb, { lines }) => {
    const name = '<img src=x onerror=alert(1)> \u202Efdp.txt';
    await put(sb, name, UNI_SHORT);
    const text = JSON.stringify(await lines('preview'));
    expect(text).toContain('<img src=x onerror=alert(1)>');
    expect(text).not.toContain('\u202E');
  }),
);
test(
  'one thing at a time, also when two calls arrive together',
  inSandbox(async sb => {
    await three(sb);
    let running = 0,
      most = 0;
    const slow: RunOptions['model'] = async (...a) => {
      most = Math.max(most, ++running);
      await Bun.sleep(50);
      running--;
      return model()(...a);
    };
    const { app, lines } = await opened(sb, { model: slow });
    try {
      const both = await Promise.all([lines('preview'), lines('preview'), lines('preview')]),
        ends = both.map(l => l.at(-1)!);
      expect(ends.filter(l => l.type === 'done').length).toBe(1);
      for (const l of ends) if (l.type === 'error') expect(l.text).toContain('still running');
      expect(most).toBe(1);
    } finally {
      await app.stop();
    }
  }),
);
test(
  'a preview stops when its page is gone, and the next one does not have to ask twice',
  inSandbox(async sb => {
    for (const n of ['a', 'b', 'c', 'd', 'e'])
      await put(sb, `${n}.txt`, `nothing to go by in file ${n}, at some length`);
    let calls = 0;
    const { app, ask, go } = await opened(sb, {
      model: async (...a) => {
        calls++;
        await Bun.sleep(80);
        return model()(...a);
      },
    });
    try {
      const page = new AbortController(),
        reader = (await ask('preview', {}, {}, { signal: page.signal })).body!.getReader();
      while (!calls) await reader.read();
      page.abort();
      await reader.read().catch(() => {});
      const next = await go('preview'); // like a reload
      expect(next.files.length).toBe(5);
      expect(calls).toBeLessThan(10); // 5 files, at most one of them twice; without the stop it would be all of them (and the title pass)
    } finally {
      await app.stop();
    }
  }),
);
test(
  'another run in the terminal: the page says so, and nothing moves',
  web(async (sb, { go, lines }) => {
    await three(sb);
    const { plan, by } = await go('preview'),
      lock = await acquireLock(stateFiles(sb.config).lock, { waitMs: 0 });
    try {
      expect((await lines('sort', { plan, ids: [by['one.txt']!.id] })).at(-1)).toMatchObject({ type: 'error' });
    } finally {
      await lock!.release();
    }
    expect((await inboxFiles(sb)).length).toBe(3);
  }),
);
test(
  'peek: every file of the preview has one, by its number only, and it follows the file into its folder',
  inSandbox(async sb => {
    // the fake helper answers with the start of a PNG and the path it was given
    sb.config.ocr = await script(
      sb,
      'ocr',
      `[ "$1" = --picture ] && printf '\\211PNG\\r\\n\\032\\n%s' "$2" || echo '{}'`,
    );
    await put(sb, 'photo.png', 'invented');
    await put(sb, 'one.txt', `${UNI_SHORT}\n<b>x</b>\u202e`);
    await put(sb, 'data.zip', 'PK');
    const { app, go, ask, lines } = await opened(sb, { extract: async () => ({ ok: true, text: UNI_SHORT }) as never });
    const see = async (id: unknown) => {
      const r = await ask('peek', { id });
      return [r.status, r.headers.get('content-type'), await r.text()] as const;
    };
    try {
      const first = await lines('preview'),
        by = Object.fromEntries(first.flatMap(l => (l.type === 'files' ? l.files : [])).map(f => [f.name, f.id])),
        done = first.at(-1)!;
      if (done.type !== 'done') throw Error('wrong lines');
      const path = join(sb.inbox, 'photo.png');
      expect(await see(by['photo.png'])).toEqual([200, 'image/png', expect.stringMatching(new RegExp(`${path}$`))]);
      const [status, type, text] = await see(by['one.txt']);
      expect([status, type]).toEqual([200, 'application/json']);
      expect(JSON.parse(text).lines.slice(-1)).toEqual(['<b>x</b>']);
      expect(JSON.parse((await see(by['data.zip']))[2])).toEqual({ why: 'cloudtidy cannot read this kind of file' });
      for (const id of ['photo.png', '../x', `_Inbox/photo.png`, '', 7, null, undefined, [by['photo.png']], '999'])
        expect((await see(id))[0]).toBe(404);
      const r = await go('sort', { plan: done.plan, ids: [by['photo.png']!] }),
        moved = r.files.find(f => f.name === 'photo.png')!;
      expect((await see(by['photo.png']))[2].endsWith(join(sb.root, moved.folder, moved.newName))).toBe(true);
      await go('preview');
      expect((await see(by['photo.png']))[0]).toBe(404); // a number of the preview before
    } finally {
      await app.stop();
    }
  }),
);
test(
  'peek: whatever cannot be shown says why, and nothing follows a link',
  inSandbox(async sb => {
    const file = join(sb.inbox, 'a.png'),
      good = `printf '\\211PNG\\r\\n\\032\\nrest'`,
      see = async (body: string, name = 'a.png') =>
        peek(join(sb.inbox, name), { ...sb.config, ocr: await script(sb, 'ocr', body) });
    await writeFile(file, 'invented');
    expect(await see(good)).toEqual({ png: Buffer.from('\x89PNG\r\n\x1a\nrest', 'latin1') });
    for (const [body, why] of [
      ['echo "<svg onload=alert(1)>"', 'the file could not be read'],
      [`${good}; exit 1`, 'the file could not be read'],
      ['exit 0', 'the file could not be read'],
      ['echo ocr_failed:locked >&2; exit 1', 'the PDF is locked with a password'],
    ] as const)
      expect(await see(body)).toEqual({ why });
    expect(await peek(file, { ...sb.config, ocr: join(sb.inbox, 'no-helper') })).toEqual({
      why: 'the text recognition is not built',
    });
    await symlink(file, join(sb.inbox, 'link.png'));
    await writeFile(join(sb.root, 'secret.txt'), 'outside');
    await symlink(join(sb.root, 'secret.txt'), join(sb.inbox, 'link.txt'));
    await mkdir(join(sb.inbox, 'folder.png'));
    await writeFile(join(sb.inbox, 'empty.txt'), '');
    await writeFile(join(sb.inbox, 'empty.png'), '');
    for (const [name, why] of [
      ['link.png', 'cloudtidy cannot read this kind of file'],
      ['link.txt', 'cloudtidy cannot read this kind of file, or it is too large'],
      ['folder.png', 'cloudtidy cannot read this kind of file'],
      ['missing.png', 'the file is gone'],
      ['missing.txt', 'the file is gone'],
      ['empty.txt', 'the file is empty'],
      ['empty.png', 'the file is empty'],
    ] as const)
      expect(await see(good, name)).toEqual({ why });
  }),
);
test('peek: the first lines are short, without gaps and invisible characters', () => {
  expect(firstLines('\n\nOne\r\nTwo\tx\r\r\r\n\u200bThree\u202e \n\ufffc\n')).toEqual(['One', 'Two    x', '', 'Three']);
  expect(firstLines(' \n\t\n')).toEqual([]);
  expect(firstLines('line\n'.repeat(500)).length).toBe(80);
  expect(firstLines('x'.repeat(50_000)).join('').length).toBe(4000);
  expect(firstLines(`${'x'.repeat(3999)}😀`)).toEqual(['x'.repeat(3999)]);
});
test(
  'model: what decided, also for a preview',
  web(async (sb, { go, json }) => {
    await three(sb);
    await go('preview');
    expect((await json('stats')) as unknown).toEqual({ decided: 3, byRule: 2, rated: 0, folders: [] });
  }),
);
test(
  'ends by itself when no page is open, and not while one is',
  inSandbox(async sb => {
    const { app, ask } = await opened(sb, {}, 300);
    let ended = false;
    void app.ended.then(() => {
      ended = true;
    });
    for (let i = 0; i < 8; i++) {
      await Bun.sleep(80);
      expect((await ask('alive')).status).toBe(200);
    }
    expect(ended).toBe(false);
    await app.ended;
    expect(
      await ask('alive').then(
        () => 'there',
        () => 'gone',
      ),
    ).toBe('gone');
  }),
);
test(
  'the browser gets the address through a pipe: arguments of a program can be read by every account',
  inSandbox(async sb => {
    const got = join(sb.dir, 'got'),
      fake = await script(sb, 'osascript', `printf '%s\\n' "$@" > '${got}'; cat >> '${got}'`),
      url = `http://127.0.0.1:1/#${'a'.repeat(64)}`;
    expect(await browse(url, [fake, '-'])).toBe(0);
    expect(await readFile(got, 'utf8')).toBe(`-\nopen location "${url}"\n`);
    expect(await source('src/commands/open.ts')).not.toContain('/usr/bin/open');
  }),
);
test(
  'open: Ctrl-C goes to everything the terminal runs, but not to the helper at work, whose end would look like a verdict',
  inSandbox(async sb => {
    const mark = join(sb.dir, 'at-work'),
      ocr = await script(sb, 'slow-ocr', `: > '${mark}'; sleep 1; echo '${UNI_SHORT}'`),
      cfg = await sandboxCfg(sb, { ocr });
    await put(sb, 'photo.png', 'invented');
    // a group of its own, as in a terminal
    const p = spawn(process.execPath, [resolve('src/cli.ts'), 'open', '--config', cfg], {
      detached: true,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, CLOUDTIDY_QUIET: '1', HOME: join(sb.dir, 'home') },
    });
    const ended = new Promise(r => p.once('exit', r));
    let out = '';
    p.stdout.on('data', d => {
      out += d;
    });
    while (!out.includes('Ctrl-C ends it.')) await Bun.sleep(20);
    const url = new URL(out.split('\n')[0]!),
      ask = (name: string, body: object, key = '') =>
        fetch(`${url.origin}/api/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: url.origin, authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
        });
    const { key } = (await (await ask('start', { token: url.hash.slice(1) })).json()) as Start,
      run = ask('preview', {}, key)
        .then(r => r.text())
        .catch(() => ''); // the server ends in the middle of it
    while (!(await exists(mark))) await Bun.sleep(20);
    process.kill(-p.pid!, 'SIGINT');
    expect(await ended).toBe(0);
    await run;
    const { entries } = JSON.parse(await readFile(stateFiles(sb.config).cache, 'utf8'));
    expect(Object.values(entries)).toMatchObject([{ name: 'photo.png', route: 'uni' }]);
    const { pending } = stateFiles(sb.config);
    if (await exists(pending)) expect(await readFile(pending, 'utf8')).not.toContain('crashed');
  }),
);
test(
  'open: prints the address, Ctrl-C ends it, and it never starts a browser in a test',
  inSandbox(async sb => {
    const cfg = await sandboxCfg(sb),
      p = Bun.spawn([process.execPath, resolve('src/cli.ts'), 'open', '--config', cfg], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, CLOUDTIDY_QUIET: '1', HOME: join(sb.dir, 'home') },
      }),
      reader = p.stdout.getReader();
    let out = '';
    const until = async (text: string) => {
      while (!out.includes(text)) {
        const { done, value } = await reader.read();
        if (done) throw Error(`ended early: ${out}`);
        out += new TextDecoder().decode(value);
      }
    };
    await until('Ctrl-C ends it.');
    const url = out.split('\n')[0]!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}$/);
    expect(out).not.toContain('Opens in your browser');
    expect((await fetch(url)).status).toBe(200);
    p.kill('SIGINT');
    await until('Ended.');
    expect(await p.exited).toBe(0);
  }),
);
