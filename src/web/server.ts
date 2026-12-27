// The web app of `cloudtidy open`: the dry run as a picture. It sorts and undoes with the same functions as the terminal.
//
// Who may talk to it: only a page that was opened from this terminal. The address carries a token that works once, behind a `#`, so that it is in
// no request and no log. The page swaps it for a key, keeps the key for its tab, and sends it with every call. No cookie: a cookie would also go to
// every other program that listens on 127.0.0.1, whatever its port. Another website can neither send the key nor pass the checks of Host and Origin.
// The page never names a file or a path, only the number of a file in the preview that the server has just made.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { extname, join, relative } from 'node:path';
import { version } from '../../package.json';
import { putBack, STATUS } from '../commands/undo';
import { type Config, repoRoot } from '../config';
import type { Item, RunEvent } from '../engine';
import { readHistory, type UndoItem } from '../history';
import { listCandidates } from '../ingest';
import { resolveLayout } from '../paths';
import { peek } from '../peek';
import { doubtWords, sureness, why } from '../reasons';
import { INBOX_UNREADABLE, show } from '../report';
import { type RunOptions, type RunReport, runOnce, shown } from '../run';
import { stateFiles } from '../state';
import { modelStats } from '../stats';
import { BusyError, type Where } from '../ui';
import { dirOf, hints, kindOf, nameOf } from '../view';
import type { Calls, FileView, HistoryRun, PeekView, RunLine, UndoFile } from './api';

/** Something the page may show: a wrong or outdated request, or an action that cannot be done now. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export interface AppOptions extends Where {
  config: Config;
  /** Tests: another model, clock and so on for the runs. */
  run?: Partial<RunOptions>;
  /** The server ends after this time without a visible page (default half an hour). */
  idleMs?: number;
}
export interface App {
  port: number;
  /** The address to open, with the token that works once. */
  url: string;
  /** Resolves when the server has ended. */
  ended: Promise<void>;
  /** Waits for the file that is being moved. */
  stop(): Promise<void>;
}
const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const HISTORY_RUNS = 50;
const nfc = (s: string) => s.normalize('NFC');
const secret = () => randomBytes(32).toString('hex');
const same = (a: unknown, b: string | null) => {
  if (typeof a !== 'string' || b === null) return false;
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};
/** Names pass show() here as everywhere: the page cannot be made to show one that reads differently from what it is. */
const text = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === 'string' ? show(v) : v));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
/** The page as `bun run build:page` made it. Only what is in this list can be asked for. */
async function files(): Promise<Record<string, { headers: Record<string, string>; body: Uint8Array<ArrayBuffer> }>> {
  const dir = join(repoRoot, 'web/dist'),
    page: Awaited<ReturnType<typeof files>> = {};
  for await (const name of new Bun.Glob('**/*').scan(dir)) {
    const type = TYPES[extname(name)];
    if (type)
      page[`/${name}`] = {
        headers: { ...HEADERS, 'content-type': type },
        body: await Bun.file(join(dir, name)).bytes(),
      };
  }
  const html = page['/index.html'];
  if (!html) throw Error('The page is missing. Get it again with git, or build it: bun run build:page');
  delete page['/index.html'];
  // Next.js starts its page with a few lines inside the HTML: exactly these may run, by their fingerprint, and no others
  const own = [
    ...Buffer.from(html.body)
      .toString()
      .matchAll(/<script(?![^>]*\ssrc=)[^>]*>(.*?)<\/script>/gs),
  ].map(m => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
  html.headers['content-security-policy'] =
    `default-src 'none'; script-src 'self' ${own.join(' ')}; style-src 'self'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  page['/'] = html;
  return page;
}

export async function startApp(o: AppOptions): Promise<App> {
  const { config } = o,
    page = await files();
  let token: string | null = secret(),
    key: string | null = null,
    plan: { id: string; again: boolean; items: Map<string, Item> } | null = null,
    back: { id: string; run: string; only: Set<string> } | null = null,
    /** Where the files of the page are now, below the root and by their number: also while the preview is still reading, and after a sort. */
    places = new Map<string, string>(),
    /** One action at a time. */
    busy: { stop: AbortController; done: Promise<unknown> } | null = null,
    seen = Date.now(),
    lastId = 0;
  /** No number is given twice, so an old page can never mean another file. */
  const newId = () => String(++lastId);

  /** Runs `work` alone; whoever comes meanwhile is told so. */
  async function alone<T>(work: (stop: AbortSignal) => Promise<T>, stop = new AbortController()): Promise<T> {
    // a preview whose page is gone only finishes its file: that is worth a moment
    while (busy?.stop.signal.aborted) await busy.done;
    if (busy) throw new Refused(409, 'Something else is still running. Wait for it to finish.');
    const done = work(stop.signal);
    busy = { stop, done: done.catch(() => {}) };
    try {
      return await done;
    } finally {
      busy = null;
    }
  }
  const view = (id: string, i: Item): FileView => {
    const kind = kindOf(i),
      stays = kind !== 'move' && kind !== 'review';
    places.set(id, ['moved', 'review', 'duplicate'].includes(i.outcome) ? i.destination : `${config.inbox}/${i.file}`);
    return {
      id,
      name: i.file,
      kind,
      folder: stays ? config.inbox : dirOf(i.destination),
      newName: stays ? i.file : nameOf(i.destination),
      why: why(i, config),
      sure: sureness(i),
      size: i.size,
      gone: i.outcome === 'skipped' && i.reason === 'source_missing' && i.detail !== 'run_aborted',
    };
  };
  /** A run as a stream of lines. A preview stops when the page is gone; a sort goes on, because it was asked for. */
  function streamed(work: (send: (l: RunLine) => void, stop: AbortSignal) => Promise<void>, stopsWithPage: boolean) {
    const stop = new AbortController();
    let gone = false,
      alive: ReturnType<typeof setInterval>;
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        const send = (l: RunLine) => {
          seen = Date.now();
          if (!gone) c.enqueue(Buffer.from(`${text(l)}\n`));
        };
        alive = setInterval(() => send({ type: 'alive' }), 5000);
        try {
          await alone(signal => work(send, signal), stop);
        } catch (e) {
          send({ type: 'error', text: (e as Error).message });
        }
        clearInterval(alive);
        if (!gone) c.close();
      },
      cancel() {
        gone = true;
        clearInterval(alive);
        if (stopsWithPage) stop.abort();
      },
    });
    return new Response(body, { headers: { ...HEADERS, 'content-type': 'application/x-ndjson' } });
  }
  /** Runs once and tells the page about it. `ids`: what the files are called on the page. */
  async function run(send: (l: RunLine) => void, ids: Map<string, string>, opts: RunOptions): Promise<RunReport> {
    const r = await runOnce(config, { ...o.run, notify: false, ...opts, onEvent: tell });
    if (r.locked) throw new BusyError();
    if (!r.inboxReadable) throw Error(INBOX_UNREADABLE);
    plan = { id: secret(), again: !!opts.again, items: new Map(r.items.map(i => [idOf(i.file), i])) };
    send({
      type: 'done',
      plan: plan.id,
      files: [...plan.items].map(([id, i]) => view(id, i)),
      skipped: r.skipped.map(s => ({ name: s.name, why: s.reason.replaceAll('_', ' ') })),
      notes: hints(r, o).map(l => ({ text: l.text, warn: l.style === 'yellow' })),
      run: r.runId,
    });
    return r;
    function idOf(name: string) {
      const known = ids.get(nfc(name)) ?? newId();
      ids.set(nfc(name), known);
      return known;
    }
    function tell(e: RunEvent) {
      if (e.type === 'reading') send({ type: 'reading', name: e.file, done: e.done, total: e.total });
      else send({ type: 'file', file: view(idOf(e.item.file), e.item), done: e.done, total: e.total });
    }
  }
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(s => typeof s === 'string');
  const root = async () => (await resolveLayout(config).catch(() => null))?.root ?? config.root;
  const undoFiles = async (items: UndoItem[]): Promise<UndoFile[]> => {
    const top = await root();
    return items.map(i => ({
      name: nameOf(i.from),
      to: nameOf(i.to),
      folder: dirOf(relative(top, i.to)),
      why: i.status === 'would_restore' ? '' : [STATUS[i.status], i.detail].filter(Boolean).join(': '),
    }));
  };
  const json = (x: unknown) => new Response(text(x), { headers: { ...HEADERS, 'content-type': 'application/json' } });
  type Handlers = { [K in keyof Calls]: (b: Partial<Calls[K][0]>) => Promise<Calls[K][1]> };
  const calls: Handlers = {
    async start({ token: given }) {
      if (!same(given, token))
        throw new Refused(
          401,
          'This address works once, and it has been used. Start again in the terminal: cloudtidy open',
        );
      token = null;
      key = secret();
      const layout = await resolveLayout(config).catch(() => null);
      return {
        key,
        version,
        demo: o.demo,
        path: layout?.inbox ?? join(config.root, config.inbox),
        inbox: config.inbox,
        review: `${config.inbox}/${config.review}`,
        folders: config.routes.map(r => r.folder),
      };
    },
    alive: async () => ({}),
    async look({ run: id }) {
      if (id !== undefined && (typeof id !== 'string' || !/^[\w-]+$/.test(id))) throw new Refused(400, 'Not a run.');
      const items = await alone(() => putBack(config, id)),
        good = items.filter(i => i.status === 'would_restore');
      if (!items.length) throw new Refused(404, 'There is nothing to put back.');
      back = { id: secret(), run: items[0]!.runId, only: new Set(good.map(i => i.id)) };
      return { plan: back.id, run: back.run, files: await undoFiles(items) };
    },
    async undo({ plan: id }) {
      const b = back;
      if (!b || !same(id, b.id)) throw new Refused(409, 'Something changed since. Look at the list again.');
      const items = await alone(() => {
        back = plan = null; // the inbox is a different one now
        places.clear();
        return putBack(config, b.run, b.only);
      });
      return {
        back: items.filter(i => i.status === 'restored').length,
        files: await undoFiles(items.filter(i => i.status !== 'restored' || i.detail)),
      };
    },
    async history() {
      const top = await root(),
        all = await readHistory(stateFiles(config).history),
        undone = new Set(all.flatMap(r => (r.type === 'undo' ? [r.of] : []))),
        runs = new Map<string, HistoryRun>();
      for (const r of all) {
        if (r.type !== 'move') continue;
        const run = runs.get(r.runId) ?? { id: r.runId, time: r.time, files: [] };
        runs.set(r.runId, run);
        run.files.push({
          name: nameOf(r.source),
          folder: dirOf(relative(top, r.destination)),
          newName: nameOf(r.destination),
          why: why(r, config),
          undone: undone.has(r.id),
        });
      }
      return [...runs.values()].slice(-HISTORY_RUNS).reverse();
    },
    async stats() {
      const s = await modelStats(config);
      return {
        decided: s.decided,
        byRule: s.byRule,
        rated: s.files.length,
        folders: s.folders.map(f => ({
          folder: f.folder ?? '',
          files: f.files,
          average: f.average,
          lowest: f.lowest,
          doubts: Object.entries(f.doubts)
            .sort((a, b) => b[1] - a[1])
            .map(([d, n]) => `${n} × ${doubtWords(d)}`),
        })),
      };
    },
  };
  async function call(name: string, body: Record<string, unknown>): Promise<Response> {
    if (name === 'preview') {
      const again = body.again === true;
      return streamed(async (send, signal) => {
        plan = null;
        const layout = await resolveLayout(config),
          list = (await listCandidates(layout, config, 'inbox').catch(() => null))?.files ?? [],
          ids = new Map(list.map(f => [nfc(f.name), newId()]));
        places = new Map(list.map(f => [ids.get(nfc(f.name))!, `${config.inbox}/${f.name}`]));
        send({ type: 'files', files: list.map(f => ({ id: ids.get(nfc(f.name))!, name: f.name })) });
        await run(send, ids, { apply: false, again, signal });
      }, true);
    }
    if (name === 'sort') {
      const p = plan,
        ids = body.ids;
      if (!p || !same(body.plan, p.id)) throw new Refused(409, 'The preview is out of date. Look again.');
      const items = strings(ids) ? ids.map(id => p.items.get(id)) : [];
      if (!items.length || items.some(i => i?.outcome !== 'planned'))
        throw new Refused(400, 'Pick files of the preview.');
      return streamed(async (send, signal) => {
        const known = new Map([...p.items].map(([id, i]) => [nfc(i.file), id]));
        await run(send, known, { apply: true, again: p.again, only: shown(items as Item[]), signal });
      }, false);
    }
    if (name === 'peek') {
      const place = typeof body.id === 'string' ? places.get(body.id) : undefined;
      if (!place) throw new Refused(404, 'Not in the preview.');
      const p = await peek(join((await resolveLayout(config)).root, place), config);
      if ('png' in p)
        return new Response(new Uint8Array(p.png), { headers: { ...HEADERS, 'content-type': 'image/png' } });
      return json(p satisfies PeekView);
    }
    if (!Object.hasOwn(calls, name)) throw new Refused(404, 'There is no such thing.');
    return json(await calls[name as keyof Calls](body as never));
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 1_000_000,
    idleTimeout: 60, // more than the pause between two lines of a run
    development: false,
    async fetch(req) {
      const refuse = (status: number, message: string) =>
        new Response(text({ error: message }), {
          status,
          headers: { ...HEADERS, 'content-type': 'application/json' },
        });
      const here = `127.0.0.1:${server.port}`,
        { pathname } = new URL(req.url);
      // another name that leads here (DNS rebinding) is not this address
      if (req.headers.get('host') !== here) return refuse(403, 'Wrong address.');
      const file = Object.hasOwn(page, pathname) ? page[pathname] : undefined;
      if (file)
        return req.method === 'GET' ? new Response(file.body, { headers: file.headers }) : refuse(405, 'Only to read.');
      const name = /^\/api\/([a-z]+)$/.exec(pathname)?.[1];
      if (!name) return refuse(404, 'There is no such page.');
      if (req.method !== 'POST') return refuse(405, 'Only POST.');
      if (req.headers.get('origin') !== `http://${here}`) return refuse(403, 'Not from this page.');
      if (req.headers.get('content-type') !== 'application/json') return refuse(415, 'Only JSON.');
      if (name !== 'start' && !same(req.headers.get('authorization')?.replace(/^Bearer /, ''), key))
        return refuse(401, 'Open the page from the terminal: cloudtidy open');
      seen = Date.now();
      try {
        const body: unknown = await req.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'Not a JSON object.');
        return await call(name, body as Record<string, unknown>);
      } catch (e) {
        return refuse(e instanceof Refused ? e.status : 500, (e as Error).message);
      }
    },
    error: () => new Response('', { status: 500, headers: HEADERS }),
  });
  let end = () => {};
  const ended = new Promise<void>(resolve => {
    end = resolve;
  });
  const stop = async () => {
    clearInterval(idle);
    busy?.stop.abort();
    await busy?.done;
    await server.stop(true);
    end();
  };
  const idleMs = o.idleMs ?? 30 * 60_000,
    idle = setInterval(
      () => {
        if (!busy && Date.now() - seen > idleMs) void stop();
      },
      Math.min(idleMs, 60_000),
    );
  return { port: server.port!, url: `http://127.0.0.1:${server.port}/#${token}`, ended, stop };
}
