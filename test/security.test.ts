import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkModel } from '../src/classifier';
import { validateConfig } from '../src/config';
import { doctor, smokePdf } from '../src/doctor';
import { plan } from '../src/engine';
import { extract, MAX_FILE_BYTES, unpackedSize } from '../src/extract';
import { exclusiveRename, fingerprint, openPlain, sha256File } from '../src/fsx';
import { appendHistory, newRunId, readHistory, undoMoves } from '../src/history';
import { bunFlags, installedPlist, plistInput, plistPath, renderPlist } from '../src/install';
import { targetName } from '../src/naming';
import { resolveLayout } from '../src/paths';
import { HelperError, helperState, locked, lockIn, run, SANDBOX } from '../src/process';
import { show, showJson } from '../src/report';
import { runOnce } from '../src/run';
import { ensureStateDir, stateFiles } from '../src/state';
import { baseJson, defaultConfig, failingModel, sandbox } from './helpers';

const mac = process.platform === 'darwin';
const unavailable = async () => {
  throw new HelperError('helper_unavailable');
};
const cli = resolve(import.meta.dir, '../src/cli.ts');
const tmp = async () => realpath(await mkdtemp(join(tmpdir(), 'cloudtidy-sec-')));
async function start(argv: string[], env: Record<string, string> = {}) {
  const { NODE_ENV: _test, ...rest } = process.env; // like a real start, not like a test
  const p = Bun.spawn(argv, { env: { ...rest, ...env }, stdout: 'pipe', stderr: 'pipe', timeout: 20000 });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

// ---- the lock-in of the helpers (macOS only)
test.if(mac)(
  'lock-in: a helper reads its one document, and nothing else',
  async () => {
    const dir = await tmp();
    try {
      const mine = join(dir, 'mine.txt'),
        other = join(dir, 'other.txt'),
        target = join(dir, 'new.txt');
      await writeFile(mine, 'mine');
      await writeFile(other, 'other');
      const go = async (command: string, args: string[]) => {
        const [c, a] = await locked(command, args, '/dev/null', mine);
        return start([c, ...a]);
      };
      expect(await go('/bin/cat', [mine])).toMatchObject({ code: 0, out: 'mine' });
      expect((await go('/bin/cat', [other])).code).not.toBe(0);
      expect((await go('/usr/bin/touch', [target])).code).not.toBe(0);
      expect((await go('/usr/bin/touch', [mine])).code).not.toBe(0);
      expect((await go('/bin/rm', ['-f', mine])).code).not.toBe(0);
      expect((await go('/bin/sh', ['-c', '/usr/bin/true'])).code).not.toBe(0); // no other program
      expect(await readFile(mine, 'utf8')).toBe('mine');
      expect(await stat(target).catch(() => null)).toBeNull();
      // no second name for a file it must not touch, although it may write into its cache
      const cache = join(dir, 'cache');
      await mkdir(cache);
      const inCache = async (command: string, args: string[]) => {
        const [c, a] = await locked(command, args, cache, mine);
        return (await start([c, ...a])).code;
      };
      expect(await inCache('/usr/bin/touch', [join(cache, 'a')])).toBe(0);
      for (const from of [other, mine, join(cache, 'a')]) {
        expect(await inCache('/bin/ln', [from, join(cache, 'b')])).not.toBe(0);
        expect(await inCache('/bin/cp', ['-c', from, join(cache, 'c')])).not.toBe(0);
      }
      // nor the terminal: a program that controls it can type commands (`script` gives the test a terminal of its own)
      const stty = ['/bin/stty', '-f', '/dev/tty', '-a'],
        [c, a] = await locked(stty[0]!, stty.slice(1), '/dev/null', mine);
      expect((await start(['/usr/bin/script', '-q', '/dev/null', ...stty])).out).toContain('baud');
      expect((await start(['/usr/bin/script', '-q', '/dev/null', c, ...a])).out).not.toContain('baud');
      const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('reached') });
      try {
        const url = `http://127.0.0.1:${server.port}/`;
        expect((await start(['/usr/bin/curl', '-s', url])).out).toBe('reached');
        expect((await go('/usr/bin/curl', ['-s', url])).out).toBe('');
        // nor through a system service that downloads on behalf of others
        const service = ['--background', '--max-time', '5', url];
        expect((await start(['/usr/bin/nscurl', ...service])).out).toBe('reached');
        expect((await go('/usr/bin/nscurl', service)).out).not.toContain('reached');
      } finally {
        await server.stop(true);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  20_000, // the service behind nscurl may take its 5 s, twice
);
test.if(mac)('lock-in: textutil still converts a real Word file, also one with an awkward name', async () => {
  const sb = await sandbox();
  try {
    const txt = join(sb.dir, 'a.txt'),
      docx = join(sb.inbox, `a=b "c" Größe; $x'.docx`);
    await writeFile(txt, 'Service agreement, twelve months.');
    expect((await start(['/usr/bin/textutil', '-convert', 'docx', txt, '-output', docx])).code).toBe(0);
    expect((await extract(docx, { ...sb.config, timeoutMs: 20000 })).trim()).toBe('Service agreement, twelve months.');
  } finally {
    await sb.cleanup();
  }
});
const built = mac && existsSync(resolve(import.meta.dir, '../bin/ocr'));
test.if(built)(
  'lock-in: the real text recognition reads the same as without it, in every format of phones and scanners',
  async () => {
    const dir = await tmp(),
      ocr = resolve(import.meta.dir, '../bin/ocr');
    try {
      const pdf = join(dir, 'a.pdf');
      await writeFile(pdf, smokePdf());
      for (const format of ['jpeg', 'heic', 'png', 'tiff', 'gif', 'bmp']) {
        const f = join(dir, `a.${format}`);
        expect((await start(['/usr/bin/sips', '-s', 'format', format, pdf, '--out', f])).code).toBe(0);
        const [c, a] = await lockIn(ocr, [f], f);
        expect(c).toBe(SANDBOX);
        const free = await start([ocr, f]);
        if (format === 'heic') {
          // the same through our own code, started with another HOME
          const script = `console.log(await (await import(${JSON.stringify(resolve(import.meta.dir, '../src/process.ts'))})).runLocked(...${JSON.stringify([ocr, [f], '', 60000, 65536, f])}))`;
          expect((await start([process.execPath, '-e', script], { HOME: dir })).out.trim()).toBe(free.out.trim());
        }
        expect(await start([c, ...a]), format).toEqual(free);
        if (!process.env.CI) expect(free.out).toContain('CT4711'); // a virtual Mac may not recognize text at all
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  120_000, // the first text recognition on a Mac takes half a minute
);
test.if(mac)('lock-in: the cache folder is the one of the account, whatever HOME says', async () => {
  const lib = resolve(import.meta.dir, '../src/process.ts'),
    own = resolve(import.meta.dir, '../bin/ocr'),
    script = `console.log((await (await import(${JSON.stringify(lib)})).lockIn(${JSON.stringify(own)}, [])).flat().find(a => a.startsWith('CACHE=')))`,
    home = (await start(['/usr/bin/id', '-P'])).out.split(':')[8]!,
    usual = `CACHE=${await realpath(join(home, 'Library/Caches'))}/ocr`;
  for (const HOME of [home, `${home}/`, '/nonexistent'])
    expect((await start([process.execPath, '-e', script], { HOME })).out.trim(), HOME).toBe(usual);
});
test.if(mac)('lock-in: a link that takes the place of the document does not open its target', async () => {
  const dir = await tmp();
  try {
    const f = join(dir, 'a.txt'),
      secret = join(dir, 'secret.txt');
    await writeFile(secret, 'secret');
    await symlink(secret, f);
    const [c, a] = await locked('/bin/cat', [f], '/dev/null', f);
    expect(await start([c, ...a])).toMatchObject({ out: '' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('a helper that cannot be started says nothing about the document: it waits', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'a.docx'), 'x');
    const r = await runOnce(sb.config, { apply: true, extract: unavailable, notify: false });
    expect(r.items).toMatchObject([{ file: 'a.docx', outcome: 'pending' }]);
    expect(await stat(join(sb.inbox, 'a.docx'))).toBeTruthy();
  } finally {
    await sb.cleanup();
  }
});
test.if(mac)('lock-in: when it cannot be set up, that is no verdict on the document', async () => {
  const e = await run(SANDBOX, ['-f', '/nonexistent.sb', '/usr/bin/true'], '', 5000).catch(x => x);
  expect(e).toBeInstanceOf(HelperError);
  expect([e.message, e.diag, e.exitCode]).toEqual(['helper_unavailable', 'spawn:sandbox', null]);
});

// ---- which programs are started
test.if(mac)('doctor tries the real lock-in and says when it does not work', async () => {
  const sb = await sandbox();
  try {
    const check = async (code: number | null) =>
      (
        await doctor(sb.config, async argv =>
          code === null ? { code: (await start(argv)).code, output: '' } : { code, output: '' },
        )
      ).find(c => c.name.startsWith('helpers run locked in'))!;
    expect(await check(null)).toMatchObject({ ok: true });
    expect(await check(71)).toMatchObject({ ok: false, warn: true }); // sandbox-exec cannot start anything
    expect(await check(0)).toMatchObject({ ok: false, warn: true }); // it starts, but keeps nothing out
  } finally {
    await sb.cleanup();
  }
});
test('outside the tests a config cannot name a helper program, and no variable can', async () => {
  const dir = await tmp();
  try {
    const cfg = join(dir, 'config.json');
    await writeFile(cfg, JSON.stringify({ ...baseJson, root: dir, ocr: '/bin/sh' }));
    const r = await start([process.execPath, cli, 'review', '--config', cfg]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('"ocr" is not an option any more');
    const p = join(dir, 'print.ts');
    await writeFile(
      p,
      `console.log((await import(${JSON.stringify(resolve(import.meta.dir, '../src/extract.ts'))})).textutilPath());`,
    );
    const t = await start([process.execPath, p], { CLOUDTIDY_TEXTUTIL: '/bin/sh' });
    expect(t.out.trim()).toBe(mac ? '/usr/bin/textutil' : 'null');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('a helper that everybody may overwrite is not started', async () => {
  const dir = await tmp();
  try {
    const h = join(dir, 'ocr');
    await writeFile(h, '#!/bin/sh\n');
    await chmod(h, 0o755);
    expect(await helperState(h)).toBe('ok');
    await chmod(h, 0o777);
    expect(await helperState(h)).toBe('writable_by_others');
    await writeFile(h, '#!/bin/sh\necho \'{"version":2,"available":true}\'\n');
    expect(await checkModel({ ...defaultConfig, classifier: h })).toEqual({
      available: false,
      reason: 'helper_writable_by_others',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('CLOUDTIDY_CONTEXT is a label: it cannot turn a preview into moves', async () => {
  const sb = await sandbox();
  const before = process.env.CLOUDTIDY_CONTEXT;
  try {
    sb.config.daemon = { ...sb.config.daemon, apply: true };
    await writeFile(join(sb.inbox, 'a.txt'), 'Steuerbescheid 2025');
    process.env.CLOUDTIDY_CONTEXT = 'launchd';
    const r = await runOnce(sb.config, { apply: false, model: unavailable, notify: false });
    expect([r.mode, r.counts.moved]).toEqual(['dry-run', 0]);
    const d = await runOnce(sb.config, { apply: false, daemon: true, model: unavailable, notify: false });
    expect([d.mode, d.counts.moved]).toEqual(['apply', 1]);
  } finally {
    if (before === undefined) delete process.env.CLOUDTIDY_CONTEXT;
    else process.env.CLOUDTIDY_CONTEXT = before;
    await sb.cleanup();
  }
});
test('the LaunchAgent starts Bun with the same protection as the launcher, and older ones are still understood', async () => {
  const home = await tmp();
  try {
    const xml = renderPlist(plistInput(defaultConfig, '/c/config.json', '/r/_Inbox', '/b/bun'));
    const flags = ['--no-env-file', `--config=${resolve(import.meta.dir, '../bunfig.toml')}`];
    expect(bunFlags(resolve(import.meta.dir, '..'))).toEqual(flags);
    const args = [...xml.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]);
    expect(args.slice(1, 5)).toEqual(['/b/bun', ...flags, cli]);
    await mkdir(join(home, 'Library/LaunchAgents'), { recursive: true });
    for (const body of [xml, xml.replace(/ *<string>--(?:no-env-file|config=[^<]*)<\/string>\n/g, '')]) {
      await writeFile(plistPath(home), body);
      expect(await installedPlist(home)).toEqual({ bun: '/b/bun', script: cli, configPath: '/c/config.json' });
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// ---- hostile documents
/** A zip file with one entry whose directory claims `size` unpacked bytes. */
function zip(size: number, entries = 1): Buffer {
  const name = Buffer.from('word/document.xml'),
    dir = Buffer.alloc(46 + name.length);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt32LE(size, 24);
  dir.writeUInt16LE(name.length, 28);
  name.copy(dir, 46);
  const all = Buffer.concat(Array(entries).fill(dir)),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries, 10);
  end.writeUInt32LE(all.length, 12);
  end.writeUInt32LE(4, 16);
  return Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), all, end]);
}
test('a Word file that unpacks to gigabytes goes to review at once', async () => {
  const sb = await sandbox();
  try {
    const f = join(sb.inbox, 'bomb.docx');
    await writeFile(f, zip(3_000_000_000));
    expect(await unpackedSize(f)).toBe(3_000_000_000);
    await writeFile(f, zip(60_000_000, 5));
    expect(await unpackedSize(f)).toBe(300_000_000);
    if (mac) await expect(extract(f, sb.config)).rejects.toThrow('too_large');
    const broken = zip(10);
    broken.writeUInt32LE(0xffffffff, broken.length - 6);
    await writeFile(f, broken);
    expect(await unpackedSize(f)).toBe(Number.POSITIVE_INFINITY);
    // ways to make us look at another directory than textutil does
    const real = zip(3_000_000_000),
      changed = (at: number, value: number) => {
        const b = Buffer.from(real);
        b.writeUInt32LE(value, b.length - 22 + at);
        return b;
      };
    const empty = Buffer.alloc(22);
    empty.writeUInt32LE(0x06054b50, 0);
    for (const [what, b, size] of [
      ['cut-off end record', Buffer.concat([real, Buffer.from('PK\x05\x06\0\0\0\0\0\0', 'latin1')]), Infinity],
      ['directory length 0', changed(12, 0), Infinity],
      ['directory too short', changed(12, 20), Infinity],
      ['no end record', real.subarray(0, -22), Infinity],
      ['a second, empty end record', Buffer.concat([real, empty]), 3_000_000_000],
      ['zero bytes at the end', Buffer.concat([zip(5000), Buffer.alloc(40)]), 5000],
    ] as const) {
      await writeFile(f, b);
      expect(await unpackedSize(f), what).toBe(size);
    }
    await writeFile(f, '{\\rtf1 an old .doc file is no zip}');
    expect(await unpackedSize(f)).toBe(0);
  } finally {
    await sb.cleanup();
  }
});
test('a document that keeps textutil busy goes to review instead of being tried for a day', async () => {
  const sb = await sandbox(),
    before = process.env.CLOUDTIDY_TEXTUTIL;
  try {
    const slow = join(sb.dir, 'textutil');
    await writeFile(slow, '#!/bin/sh\nexec sleep 20\n');
    await chmod(slow, 0o755);
    process.env.CLOUDTIDY_TEXTUTIL = slow;
    await writeFile(join(sb.inbox, 'a.rtf'), '{\\rtf1 x}');
    await expect(extract(join(sb.inbox, 'a.rtf'), { ...sb.config, timeoutMs: 200 })).rejects.toThrow(
      'extraction_failed:textutil:timeout',
    );
  } finally {
    if (before === undefined) delete process.env.CLOUDTIDY_TEXTUTIL;
    else process.env.CLOUDTIDY_TEXTUTIL = before;
    await sb.cleanup();
  }
});
test('a pipe or a link in place of the file is refused, not waited for or followed', async () => {
  const dir = await tmp();
  try {
    const file = join(dir, 'a.txt'),
      pipe = join(dir, 'pipe.txt'),
      ln = join(dir, 'link.txt');
    await writeFile(file, 'abc');
    expect(await sha256File(file)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect((await start(['/usr/bin/mkfifo', pipe])).code).toBe(0);
    await symlink(file, ln);
    for (const p of [pipe, ln, dir]) {
      await expect(openPlain(p)).rejects.toThrow();
      await expect(sha256File(p)).rejects.toThrow();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('files that are too big to read are handled last, so they cannot use up the time of the others', async () => {
  const sb = await sandbox();
  try {
    const files = [];
    for (const name of ['a.txt', 'big.bin', 'c.txt']) {
      const path = join(sb.inbox, name);
      await writeFile(path, name);
      if (name === 'big.bin') await truncate(path, MAX_FILE_BYTES + 1); // a sparse file: big, but written at once
      files.push({ name, path, snapshot: (await fingerprint(path))! });
    }
    const { planned } = await plan(files, sb.config, { extract: async () => 'Steuerbescheid', model: unavailable });
    expect(planned.map(p => p.name)).toEqual(['a.txt', 'c.txt', 'big.bin']);
  } finally {
    await sb.cleanup();
  }
});
test('a rule that would explode on some text is refused when the config is read', () => {
  const withPattern = (p: string) =>
    validateConfig({
      ...baseJson,
      routes: baseJson.routes.map((r: { id: string }, i: number) => (i ? r : { ...r, patterns: [p] })),
    });
  for (const p of ['(a+)+b', '(?:\\p{L}+\\s?)+x', '(-+)+a', '(?:ä+)+x', '(?:Seite ?|Seite )+x'])
    expect(() => withPattern(p), p).toThrow('takes too long');
  // slow is not exploding: these work, and the verdict must not depend on how busy the Mac is
  for (const p of [
    'Übungsblatt \\d+',
    '\\w+.*Rechnung',
    '.*\\d+.*EUR',
    '(?:\\p{L}+ ){1,3}GmbH',
    '[A-Z]{2}\\d{2}(?: ?[A-Z0-9]{4}){3,7}',
  ])
    expect(withPattern(p).routes[0]!.patterns).toEqual([p]);
}, 60_000); // every refusal costs one to two seconds on a slow machine
test('only documents get the name of a checked invoice', () => {
  const route = defaultConfig.routes.find(r => r.id === 'invoices')!,
    text = 'Wien Energie GmbH\nRechnungsdatum: 14.03.2026\nRechnung Nr. 5',
    name = (filename: string) =>
      targetName({ filename, text, route, documentDate: '2026-03-14', sender: 'Wien Energie' }, defaultConfig);
  expect(name('x.pdf')).toMatchObject({ renamed: true });
  for (const n of ['x.sh', 'x.js', 'x.command', 'x.html'])
    expect(name(n)).toEqual({ name: n, renamed: false, reason: 'naming_not_a_document' });
});

// ---- moving and undoing
test.if(mac)('a folder that was swapped for a link right before the move is refused by the rename itself', async () => {
  const dir = await tmp();
  try {
    await mkdir(join(dir, 'real'));
    await mkdir(join(dir, 'elsewhere'));
    await writeFile(join(dir, 'a.txt'), 'a');
    await symlink(join(dir, 'elsewhere'), join(dir, 'swapped'));
    expect(await exclusiveRename(join(dir, 'a.txt'), join(dir, 'swapped', 'a.txt'))).not.toBe('ok');
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('a');
    expect(await exclusiveRename(join(dir, 'a.txt'), join(dir, 'real', 'a.txt'))).toBe('ok');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('undo: a changed journal cannot hide a file, turn it into a script or give it a protected name', async () => {
  const sb = await sandbox();
  try {
    const layout = await resolveLayout(sb.config),
      history = stateFiles(sb.config).history,
      dest = join(sb.review, 'a.pdf');
    await writeFile(dest, 'a');
    await ensureStateDir(sb.config);
    const names = ['.zshrc', 'a.command', 'x~y.pdf', 'a.pdf'],
      runId = newRunId();
    for (const [i, n] of names.entries())
      await appendHistory(history, {
        v: 1,
        type: 'move',
        mode: 'run',
        id: `m${i}`,
        runId,
        time: new Date().toISOString(),
        source: join(sb.inbox, n),
        destination: dest,
        sha256: await sha256File(dest),
        route: null,
        tier: 'none',
        reason: 'x',
        outcome: 'review',
        renamed: false,
        size: 1,
      });
    expect(await readHistory(history)).toHaveLength(4);
    const items = await undoMoves(sb.config, layout, history, { runId }, { apply: true, undoRunId: newRunId() });
    const by = Object.fromEntries(items.map(i => [i.to.slice(sb.inbox.length + 1), [i.status, i.detail]]));
    for (const n of names.slice(0, 3)) expect(by[n], n).toEqual(['skipped_unsafe', 'unexpected_original_name']);
    expect(by['a.pdf']![0]).toBe('restored');
  } finally {
    await sb.cleanup();
  }
});

// ---- state and output
test('the state folder is made private, and one of another user is refused', async () => {
  const sb = await sandbox();
  try {
    await mkdir(sb.state, { recursive: true });
    await chmod(sb.state, 0o777);
    await ensureStateDir(sb.config);
    expect((await stat(sb.state)).mode & 0o777).toBe(0o700);
    if (process.getuid!() !== 0)
      await expect(ensureStateDir({ ...sb.config, stateDir: '/usr' })).rejects.toThrow('belongs to another user');
  } finally {
    await sb.cleanup();
  }
});
test('no output contains control or bidi characters from a file name, and JSON stays valid', async () => {
  const sb = await sandbox();
  try {
    const evil = 'a\u001b[2Jb\u202e\nmoved x\u200e.gnp.txt';
    expect(show(evil)).toBe('a\\u{1b}[2Jb\\u{202e}\\u{a}moved x\\u{200e}.gnp.txt');
    expect(JSON.parse(showJson('tag\u{e0041}'))).toBe('tag\u{e0041}');
    expect(showJson('tag\u{e0041}')).toMatch(/^[ -~]+$/);
    expect(JSON.parse(showJson({ evil, two: 'x\ny' }))).toEqual({ evil, two: 'x\ny' });
    const dir = join(sb.dir, 'docs');
    await mkdir(dir);
    await writeFile(join(dir, evil), 'Rechnung Zahlungsziel');
    const cfg = join(sb.dir, 'config.json');
    await writeFile(
      cfg,
      JSON.stringify({ ...baseJson, root: sb.root, stateDir: sb.state, logDir: join(sb.dir, 'logs') }),
    );
    for (const more of [[], ['--json']]) {
      const r = await start([process.execPath, cli, 'eval', dir, '--config', cfg, ...more]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('gnp.txt');
      expect(r.out + r.err).not.toMatch(/[\u001b\u202e]|^moved x/m); // nor a line of its own
    }
  } finally {
    await sb.cleanup();
  }
});
test('the journal is never written through a link', async () => {
  const sb = await sandbox();
  try {
    const { history } = stateFiles(sb.config),
      victim = join(sb.dir, 'profile');
    await ensureStateDir(sb.config);
    await writeFile(victim, 'mine\n');
    await symlink(victim, history);
    await writeFile(join(sb.inbox, 'Rechnung.txt'), 'Rechnung');
    const r = await runOnce(sb.config, { apply: true, model: failingModel, notify: false }).catch(e => e);
    expect(await readFile(victim, 'utf8')).toBe('mine\n');
    expect(await stat(join(sb.inbox, 'Rechnung.txt')), String(r)).toBeTruthy(); // no journal, no move
  } finally {
    await sb.cleanup();
  }
});
