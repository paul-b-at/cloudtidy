// The commands as a user calls them: usage errors, exit codes, what review, status, history and sweep print, and quiet output.

import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { renamed } from '../src/cli';
import { evaluate, formatReport, stats } from '../src/evaluate';
import { sha256File } from '../src/fsx';
import { acquireLock } from '../src/lock';
import { renderReport } from '../src/report';
import { runOnce, shown } from '../src/run';
import { HeldStore, stateFiles } from '../src/state';
import { viewRun } from '../src/view';
import {
  asRoot,
  baseJson,
  cfgFor,
  cliIn,
  healthy,
  inboxFiles,
  inTerminal,
  model,
  put,
  runCli,
  sandbox,
  sandboxCfg,
  tree,
  UNI_SHORT,
} from './helpers';

const CLI = resolve(import.meta.dir, '../src/cli.ts');

test('CLI: help, and usage errors', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb),
      go = (...a: string[]) => runCli([...a, '--config', cfg]);
    const help = await runCli(['--help']);
    expect(help.code).toBe(0);
    for (const w of [
      'setup',
      'demo',
      'open',
      'preview',
      'sort',
      'undo',
      'list',
      'explain',
      'folders',
      'auto',
      'doctor',
      'dev',
    ])
      expect(help.out).toMatch(new RegExp(`^  ${w} `, 'm'));
    const wrong = [
      ['bogus'],
      ['preview', 'x'],
      ['preview', '--yes'],
      ['open', 'x'],
      ['open', '--json'],
      ['sort', '--json'],
      ['sort', '--daemon'],
      ['run', '--daemon', '--apply'],
      ['list', 'bogus'],
      ['list', 'review', '--run', 'x'],
      ['undo', '../x'],
      ['explain'],
      ['folders', 'set', 'uni'],
      ['auto', 'maybe'],
      ['auto', 'off', '--preview'],
      ['dev'],
    ];
    // side by side: each one starts a program, and one after the other they take seconds on a slow machine
    await Promise.all(
      wrong.map(async bad => {
        const r = await go(...bad);
        expect(r.code, bad.join(' ')).toBe(2);
        expect(r.out, bad.join(' ')).toBe('');
        expect(r.err, bad.join(' ')).toContain('cloudtidy help');
      }),
    );
  } finally {
    await sb.cleanup();
  }
});
test('CLI: one round of preview, sort, list, undo', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb),
      go = (...a: string[]) => runCli([...a, '--config', cfg]);
    for (const a of [['sort', '--root', '--yes'], ['preview']])
      expect((await runCli([...a, '--config', cfg], { CLOUDTIDY_CONTEXT: 'launchd' })).code).toBe(1); // never in the background
    await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
    const before = await tree(sb.root);
    const seen = await go('preview');
    expect(seen.code).toBe(0);
    expect(seen.out).toContain('01_Studies\n  sheet.txt\n\n1 file would move.\n');
    expect(seen.out).toMatch(/Move them: \S*cloudtidy sort/);
    expect(JSON.parse((await go('preview', '--json')).out).items[0]).toMatchObject({
      file: 'sheet.txt',
      destination: '01_Studies/sheet.txt',
      action: 'move',
    });
    // these only look
    const [list, history, nothing, explain, asJson] = await Promise.all([
      go('list'),
      go('list', 'history'),
      go('undo'),
      go('explain', join(sb.inbox, 'sheet.txt')),
      go('explain', '--json', join(sb.inbox, 'sheet.txt')),
    ]);
    expect(list.out).toContain('Empty. Nothing needs you.');
    expect(history.out).toContain('Nothing was sorted yet');
    expect(nothing.out).toContain('Nothing to undo');
    expect(explain.out).toMatch(
      /Folder +01_Studies\n +Because +a keyword in the document\n[\s\S]*Rules +01_Studies: "Übungsblatt" in the text/,
    );
    expect(JSON.parse(asJson.out)).toMatchObject({
      route: 'uni',
      tier: 'rule',
    });
    const asked = await go('sort'); // nobody can answer here
    expect(asked.code).toBe(1);
    expect(asked.err).toContain('Not done');
    expect(await tree(sb.root)).toEqual(before);
    const sorted = await go('sort', '--yes');
    expect(sorted.out).toContain('1 file moved.');
    expect(sorted.out).toMatch(/Put them back: \S*cloudtidy undo/);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual(['sheet.txt']);
    expect((await go('list', 'history')).out).toContain('sheet.txt  →  01_Studies');
    const undo = await go('undo');
    expect(undo.code).toBe(1);
    expect(undo.out).toContain('sheet.txt  →  _Inbox');
    expect(await inboxFiles(sb)).toEqual([]);
    expect((await go('undo', '--yes')).out).toContain('1 file put back.');
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    const held = await go('sort', '--yes');
    expect(held.out).toContain('1 file that you put back with undo is left alone');
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    await go('sort', '--again', '--yes');
    expect(await inboxFiles(sb)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('CLI: doctor names what is wrong, and with --verbose also what is fine', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb),
      go = (...a: string[]) => runCli([...a, '--config', cfg]);
    const dr = await go('doctor');
    expect(dr.code).toBe(1);
    expect(dr.out).toContain('classifier helper built');
    expect(dr.out).not.toContain('exclusive no-clobber rename'); // fine, so only with --verbose
    expect((await go('doctor', '--verbose')).out).toContain('exclusive no-clobber rename');
  } finally {
    await sb.cleanup();
  }
});
test('the names before 1.0 still work and say what they are called now', async () => {
  for (const [old, now] of [
    ['run', 'preview'],
    ['run --apply --no-cache', 'sort --yes --again'],
    ['run --daemon', null],
    ['scan --dry-run', 'preview --json'],
    ['sweep --verbose', 'preview --root --verbose'],
    ['sweep --apply', 'sort --root'],
    ['sweep --apply --yes', 'sort --root --yes'],
    ['init', 'setup --folders'],
    ['init --yes', 'setup --folders --yes'],
    ['review', 'list'],
    ['history --limit 5', 'list history --limit 5'],
    ['stats', 'list stats'],
    ['classify x.pdf', 'explain --json x.pdf'],
    ['install --print', 'auto restart --print'],
    ['uninstall', 'auto off'],
    ['eval dir', 'dev eval dir'],
    ['learn', 'dev learn'],
    ['undo --last --apply', 'undo --yes'],
    ['undo r1 --apply', 'undo r1 --yes'],
    ['undo --last', 'undo'],
    ['undo r1', null],
    ['status', null],
  ] as const) {
    const [cmd, ...args] = old.split(' ');
    expect(renamed(cmd!, args)?.join(' ') ?? null, old).toBe(now);
  }
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb);
    await writeFile(join(sb.inbox, 'sheet.txt'), 'Übungsblatt 3');
    const seen = await runCli(['run', '--config', cfg]);
    expect(seen.err).toContain('"run" is now "preview"');
    expect(seen.out).toContain('1 file would move');
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
    expect((await runCli(['run', '--apply', '--config', cfg])).code).toBe(0);
    expect(await inboxFiles(sb)).toEqual([]);
    expect((await runCli(['undo', '--last', '--apply', '--config', cfg])).code).toBe(0);
    expect(await inboxFiles(sb)).toEqual(['sheet.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('sort: moves what it showed, also in a real terminal; Enter means no', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb);
    await writeFile(join(sb.inbox, 'a.txt'), UNI_SHORT);
    await writeFile(join(sb.inbox, 'b.txt'), `${UNI_SHORT} b`);
    const seen = await runOnce({ ...sb.config, debounceMs: 0 }, { apply: false, model: model() });
    expect(shown(seen.items).size).toBe(2);
    await writeFile(join(sb.inbox, 'b.txt'), 'something else');
    await writeFile(join(sb.inbox, 'c.txt'), `${UNI_SHORT} c`);
    const r = await runOnce(
      { ...sb.config, debounceMs: 0 },
      {
        apply: true,
        only: new Map([...shown(seen.items), ['gone.txt', { sha256: 'x', destination: 'y' }]]),
        model: model(),
      },
    );
    expect(Object.fromEntries(r.items.map(i => [i.file, i.detail ?? i.outcome]))).toEqual({
      'a.txt': 'moved',
      'b.txt': 'changed_since_preview',
      'gone.txt': 'source_missing',
    });
    expect(await inboxFiles(sb)).toEqual(['b.txt', 'c.txt']);
    const typed = (answer: string) => inTerminal(sb, ['sort', '--config', cfg], answer);
    expect((await typed('\n')).out).toContain('Nothing was moved');
    expect(await inboxFiles(sb)).toEqual(['b.txt', 'c.txt']);
    expect((await typed('y\n')).out).toContain('1 file moved');
    expect(await inboxFiles(sb)).toEqual(['b.txt']); // waits for the model
  } finally {
    await sb.cleanup();
  }
});
test('conformance review fixes: stats min, unmatched labels, unreadable inbox is an error, unknown undo run, missing file to explain', async () => {
  expect(stats([3, 1, 2]).minMs).toBe(1);
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'a.txt'), 'VO 123.456');
    const r = await evaluate(
      sb.inbox,
      sb.config,
      { 'a.txt': 'uni', 'ghost.pdf': 'invoices' },
      { model: model({ route: 'uni' }) },
    );
    expect(r.unmatchedLabels).toEqual(['ghost.pdf']);
    expect(formatReport(r)).toContain('WARNING: 1 label(s) match no file');
    const cfg = join(sb.dir, 'c.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...JSON.parse(await readFile('config/default.config.json', 'utf8')),
        allowNonICloudRoot: true,
        root: sb.root,
        stateDir: join(sb.dir, 's'),
        logDir: join(sb.dir, 'l'),
        classifier: join(sb.dir, 'none'),
        debounceMs: 0,
      }),
    );
    expect((await runCli(['undo', 'no-such-run', '--config', cfg])).code).toBe(1);
    expect((await runCli(['explain', join(sb.dir, 'missing.txt'), '--config', cfg])).code).toBe(1);
    const { rm } = await import('node:fs/promises');
    await rm(sb.inbox, { recursive: true });
    for (const c of [['preview'], ['preview', '--json'], ['sort', '--yes']]) {
      const r = await runCli([...c, '--config', cfg]);
      expect(r.code, c.join(' ')).toBe(1);
      expect(r.err).toContain('not readable');
      expect(r.out).toBe('');
    }
  } finally {
    await sb.cleanup();
  }
});
test('CLI: list and status show waiting files; dev eval has --max-files and a clean error for a missing folder; auto --bun validates', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb);
    await writeFile(join(sb.inbox, 'empty.txt'), '');
    await runCli(['sort', '--yes', '--config', cfg]);
    const list = await runCli(['list', '--config', cfg]);
    expect(list.out).toContain('Waiting in _Inbox\n  empty.txt\n      the file is empty');
    expect((await runCli(['list', 'waiting', '--verbose', '--config', cfg])).out).toContain('(empty_file');
    expect((await runCli(['--config', cfg])).out).toMatch(/Waiting +1 file\n/);
    const missing = await runCli(['dev', 'eval', join(sb.dir, 'nope'), '--config', cfg]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('not a folder that can be read');
    expect(missing.err.trim().split('\n')).toHaveLength(1);
    const docs = join(sb.dir, 'docs');
    await mkdir(docs);
    for (const n of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(docs, n), 'VO 123.456');
    const ev = await runCli(['dev', 'eval', docs, '--max-files', '2', '--config', cfg]);
    expect(ev.code).toBe(0);
    expect(ev.out).toContain('only the first 2 were evaluated');
    expect(ev.out).toContain('rule-tier routing');
    expect((await runCli(['dev', 'eval', docs, '--max-files', '0', '--config', cfg])).code).toBe(2);
    const bad = await runCli(['auto', '--print', '--bun', '/opt/homebrew/Cellar/bun/1.3.2/bin/bun', '--config', cfg]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('version-specific');
    expect((await runCli(['auto', '--print', '--bun', process.execPath, '--config', cfg])).out).toContain(
      `<string>${process.execPath}</string>`,
    );
  } finally {
    await sb.cleanup();
  }
});
test('F-09 terminal escape sequences in file names are not echoed raw by `list` / preview output', async () => {
  const sb = await sandbox();
  try {
    const cfg = join(sb.dir, 'cfg.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...baseJson,
        allowNonICloudRoot: true,
        root: sb.root,
        stateDir: sb.state,
        logDir: sb.config.logDir,
        classifier: sb.config.classifier,
        ocr: sb.config.ocr,
      }),
    );
    await mkdir(sb.review, { recursive: true });
    const evil = 'x\x1b]0;PWNED\x07\x1b[2J.pdf';
    await writeFile(join(sb.review, evil), 'x');
    await writeFile(join(sb.inbox, evil.replace('x', 'y')), 'y');
    const run = async (...a: string[]) => {
      const p = Bun.spawn([process.execPath, CLI, ...a, '--config', cfg], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, CLOUDTIDY_QUIET: '1' },
      });
      return await new Response(p.stdout).text();
    };
    for (const out of [await run('list'), await run('preview'), await run('run', '--daemon')])
      expect(out.includes('\x1b')).toBe(false);
  } finally {
    await sb.cleanup();
  }
});
test('gap: sort --root without a terminal and without --yes moves nothing (CLI level)', async () => {
  const sb = await sandbox();
  try {
    const cfg = join(sb.dir, 'cfg.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...baseJson,
        allowNonICloudRoot: true,
        root: sb.root,
        stateDir: sb.state,
        logDir: sb.config.logDir,
        classifier: sb.config.classifier,
        ocr: sb.config.ocr,
        debounceMs: 0,
        stabilityRetries: 0,
      }),
    );
    await writeFile(join(sb.root, 'loose.txt'), 'VO 123.456 exercise');
    for (const stdin of ['pipe', 'ignore'] as const) {
      const p = Bun.spawn([process.execPath, CLI, 'sort', '--root', '--config', cfg], {
        stdin,
        stdout: 'ignore',
        stderr: 'pipe',
        env: { ...process.env, CLOUDTIDY_QUIET: '1' },
      });
      if (stdin === 'pipe') {
        p.stdin!.write('yes\n');
        p.stdin!.end();
      } // even a piped "yes" must not count as interactive confirmation
      const err = await new Response(p.stderr).text();
      expect(await p.exited).toBe(1);
      expect(err).toContain('nobody can answer here');
      expect(await readFile(join(sb.root, 'loose.txt'), 'utf8')).toBe('VO 123.456 exercise');
      expect(await readdir(join(sb.root, '01_Studies'))).toEqual([]);
    }
  } finally {
    await sb.cleanup();
  }
});
test('preview --root names left out folders only with --verbose; one line when there is nothing to do; auto --print shows the resolved root', async () => {
  const sb = await sandbox();
  try {
    const cfg = await cfgFor(sb);
    expect((await runCli(['preview', '--root', '--config', cfg])).out).toBe('Nothing to sort in the root folder.\n');
    const verbose = await runCli(['preview', '--root', '--verbose', '--config', cfg]);
    expect(verbose.out).toMatch(/Left out\n[\s\S]*01_Studies +directory/);
    expect((await runCli(['preview', '--config', cfg])).out).toBe('Nothing to sort in _Inbox.\n');
    const pr = await runCli(['auto', '--print', '--bun', process.execPath, '--config', cfg]);
    expect(pr.out).toContain(`<string>${sb.inbox}</string>`);
    expect(pr.err).toContain(`watching ${sb.inbox}`);
  } finally {
    await sb.cleanup();
  }
});
test('C a run with nothing to sort is exactly one line even with dotfiles, .icloud placeholders, partial downloads and held files', async () => {
  const sb = await sandbox();
  try {
    await put(sb, '.DS_Store', 'x');
    await put(sb, '.report.pdf.icloud', 'x');
    await put(sb, 'movie.crdownload', 'x');
    await put(sb, 'held.txt', 'unclear held note');
    const held = await HeldStore.load(stateFiles(sb.config).held);
    held.add(await sha256File(join(sb.inbox, 'held.txt')), 'held.txt');
    await mkdir(sb.state, { recursive: true });
    await held.save();
    const r = await runOnce(sb.config, { apply: true, model: healthy as never });
    const quiet = renderReport(r, true);
    expect(quiet.err).toEqual([]);
    expect(quiet.out.length).toBe(1);
    expect(quiet.out[0]).toContain('nothing to sort');
    expect(quiet.out[0]).toContain('1 file(s) held after an undo');
    expect(quiet.out[0]).toContain('cloudtidy sort --again');
    expect(quiet.out[0]).not.toContain('.DS_Store');
    expect(quiet.out[0]).not.toContain('held.txt');
    expect(quiet.out[0]).not.toContain('available: nothing');
    const again = await runOnce(sb.config, { apply: false, model: healthy as never });
    expect(renderReport(again, false).out.length).toBe(1); // previews too
    const lines = (verbose: boolean) =>
      viewRun(again, sb.config, { applied: false, verbose, demo: false }).map(l => l.text);
    expect(lines(false)).toHaveLength(2); // nothing to sort, and the held file
    expect(lines(false).join()).toContain('sort --again');
    for (const n of ['.DS_Store', '.report.pdf.icloud', 'movie.crdownload', 'held.txt'])
      expect(lines(true).join('\n')).toContain(n);
  } finally {
    await sb.cleanup();
  }
});
test('C with real work, held files and skipped entries are summarized as one line each (no per-file lines, 20 held files = 1 line)', async () => {
  const sb = await sandbox();
  try {
    await mkdir(sb.state, { recursive: true });
    const held = await HeldStore.load(stateFiles(sb.config).held);
    for (let i = 0; i < 20; i++) {
      await put(sb, `held${i}.txt`, `held body ${i}`);
      held.add(await sha256File(join(sb.inbox, `held${i}.txt`)), `held${i}.txt`);
    }
    await held.save();
    await put(sb, '.DS_Store', 'x');
    await put(sb, 'b.part', 'x');
    await put(sb, 'real.txt', 'VO 123.456 exercise');
    const r = await runOnce(sb.config, { apply: true, model: healthy as never });
    const out = renderReport(r, true).out;
    expect(out.filter(l => l.includes('held'))).toHaveLength(1);
    expect(out.some(l => l.startsWith('moved'))).toBe(true);
    expect(out.filter(l => l.startsWith('skipped'))).toHaveLength(1);
    expect(out.join('\n')).not.toContain('.DS_Store');
    expect(out.length).toBeLessThanOrEqual(5); // head, 1 item, held line, skipped line, counts
  } finally {
    await sb.cleanup();
  }
});
test('E an unreadable _Inbox is reported on stderr, not stdout', async () => {
  const sb = await sandbox();
  try {
    await rm(sb.inbox, { recursive: true });
    const r = await runOnce(sb.config, { apply: false, model: healthy as never }).catch(() => null);
    if (r) {
      const x = renderReport(r, false);
      expect(x.out).toEqual([]);
      expect(x.err.join('\n')).toContain('not readable');
    }
    const fake = renderReport({ locked: false, inboxReadable: false } as never, false);
    expect(fake.out).toEqual([]);
    expect(fake.err[0]).toContain('is not readable');
  } finally {
    await sb.cleanup();
  }
});
test('E every command explains itself on one screen of 80 columns, and says what matters', async () => {
  const names = [
      'setup',
      'demo',
      'preview',
      'sort',
      'undo',
      'status',
      'list',
      'explain',
      'folders',
      'auto',
      'doctor',
      'dev',
    ],
    texts = await Promise.all([[], ...names.map(n => [n])].map(async n => (await runCli(['help', ...n])).out));
  for (const [i, t] of texts.entries()) {
    const lines = t.trimEnd().split('\n');
    expect(lines.length, names[i - 1]).toBeLessThanOrEqual(32);
    for (const l of lines) expect(l.length, l).toBeLessThanOrEqual(80);
    if (i) expect(t).toStartWith(`cloudtidy ${names[i - 1]}`);
  }
  expect(texts[0]).toContain('Nothing is ever deleted or overwritten');
  expect(texts[4]).toContain('Nothing is ever deleted or overwritten');
});
test('M2 the quiet no-op line counts files that can never be sorted (symlink, ...), but stays silent for dotfiles, .icloud, partial downloads', async () => {
  const sb = await sandbox();
  try {
    await put(sb, '.DS_Store', 'x');
    await put(sb, 'a.crdownload', 'x');
    expect(renderReport(await runOnce(sb.config, { apply: true, model: healthy as never }), true).out).toHaveLength(1);
    expect(renderReport(await runOnce(sb.config, { apply: true, model: healthy as never }), true).out[0]).not.toContain(
      "can't be handled",
    );
    await symlink('/etc/hostname', join(sb.inbox, 'link.txt'));
    const out = renderReport(await runOnce(sb.config, { apply: true, model: healthy as never }), true).out;
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("1 file(s) can't be handled (symlink)");
    expect(out[0]).toContain('--verbose');
    expect(out[0]).not.toContain('.DS_Store');
  } finally {
    await sb.cleanup();
  }
});
test('L5(conformance) a preview in the background prints the verb "review" for review proposals, like a real run', async () => {
  const sb = await sandbox();
  try {
    await rm(join(sb.root, '02_Admin & Finance', 'Invoices'), { recursive: true });
    await put(sb, 'fm.txt', 'Rechnung Nr. 5\nBetrag 5,00 EUR');
    const lines = renderReport(await runOnce(sb.config, { apply: false, model: healthy as never }), false).out;
    expect(lines.find(l => l.includes('fm.txt'))!).toMatch(/^review\s+fm\.txt/);
    expect(lines.join('\n')).not.toMatch(/^planned\s+fm\.txt/m);
  } finally {
    await sb.cleanup();
  }
});
test('6 list and status show a waiting file whose name is stored decomposed, and list knows why such a file is in review', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      empty = 'Pru\u0308fung.txt',
      odd = 'U\u0308bersicht.txt';
    await put(sb, empty, '');
    await put(sb, odd, 'something unclear');
    await runOnce(sb.config, { apply: true, model: model({ needsReview: true }) });
    const r = (await cliIn(sb, ['list', '--config', cfg])).out.normalize('NFC');
    expect(r).toContain(`${empty.normalize('NFC')}\n      the file is empty`);
    expect(r).toContain(`${odd.normalize('NFC')}\n      not clear what it is`);
    expect(r).not.toContain('not put there by cloudtidy');
    expect((await cliIn(sb, ['status', '--config', cfg])).out).toMatch(/Waiting +1 file\n/);
  } finally {
    await sb.cleanup();
  }
});
test('8 list review: a missing folder is not "empty", an unreadable one is an error, dotfiles and folders do not count', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb),
      review = () => cliIn(sb, ['list', 'review', '--config', cfg]);
    await writeFile(join(sb.review, '.DS_Store'), 'x');
    await mkdir(join(sb.review, 'sub'));
    const e = await review();
    expect(e.out).toContain('Empty.');
    expect(e.out).not.toContain('.DS_Store');
    expect(e.code).toBe(0);
    if (!asRoot) {
      await writeFile(join(sb.review, 'a.txt'), 'x');
      for (const [mode, text] of [
        [0o000, 'cannot be read (EACCES)'],
        [0o400, 'a.txt\n      cannot be read (EACCES)'],
      ] as const) {
        await chmod(sb.review, mode);
        const u = await review();
        await chmod(sb.review, 0o700);
        expect(u.code).toBe(1);
        expect(u.out + u.err).toContain(text);
        expect(u.out).not.toContain('Empty.');
      }
    }
    await rm(sb.review, { recursive: true });
    const m = await review();
    expect(m.code).toBe(1);
    expect(m.err).toContain('does not exist');
    expect(m.err).toContain('setup');
    expect(m.out).not.toContain('Empty.');
    await put(sb, 'empty.txt', '');
    await runOnce(sb.config, { apply: true, model: model() });
    const both = await cliIn(sb, ['list', '--config', cfg]); // what waits is still shown
    expect(both.out).toContain('empty.txt');
    expect(both.err).toContain('does not exist');
  } finally {
    await sb.cleanup();
  }
});
test('13 run --daemon --apply is a usage error and moves nothing', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb);
    await put(sb, 'a.txt', UNI_SHORT);
    const r = await cliIn(sb, ['run', '--daemon', '--apply', '--config', cfg]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--apply');
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
    expect((await cliIn(sb, ['run', '--daemon', '--config', cfg])).code).toBe(0);
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('16 every command that needs the lock exits 3 when another process holds it (not the LaunchAgent)', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb);
    await writeFile(join(sb.root, 'loose.txt'), UNI_SHORT);
    await put(sb, 'a.txt', UNI_SHORT);
    await runOnce(sb.config, { apply: true, model: model() }); // something to undo
    const lock = (await acquireLock(stateFiles(sb.config).lock, { waitMs: 0 }))!;
    try {
      for (const args of [
        ['preview'],
        ['sort'],
        ['sort', '--yes'],
        ['preview', '--root'],
        ['sort', '--root', '--yes'],
        ['undo', '--yes'],
        ['folders', 'set', 'uni', 'Uni', '--yes'],
      ]) {
        const r = await cliIn(sb, [...args, '--config', cfg]);
        expect(r.code, args.join(' ')).toBe(3);
        expect(r.err).toContain('already running');
        expect(r.out).not.toMatch(/moved|put back|Done/);
      }
      expect((await cliIn(sb, ['run', '--daemon', '--config', cfg], { CLOUDTIDY_CONTEXT: 'launchd' })).code).toBe(0);
    } finally {
      await lock.release();
    }
  } finally {
    await sb.cleanup();
  }
});
test('15 sort --root: a waiting file promises no schedule, and is nothing to ask about', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb);
    await writeFile(join(sb.root, 'note.txt'), 'an unclear note');
    const prev = await cliIn(sb, ['preview', '--root', '--verbose', '--config', cfg]);
    expect(prev.out).toContain('Stays in the root folder for now');
    expect(prev.out).toContain('run "sort --root" again later');
    expect(prev.out).not.toMatch(/next try|24 h|_Inbox\/note|Move them/);
    const only = await cliIn(sb, ['sort', '--root', '--config', cfg]);
    expect(only.out).toContain('0 files would move, 1 waiting.');
    expect(only.out).not.toMatch(/Nothing was|y\/N/);
    expect(only.code).toBe(0);
    await writeFile(join(sb.root, 'uni.txt'), UNI_SHORT);
    const some = await cliIn(sb, ['sort', '--root', '--config', cfg]);
    expect(some.err).toContain('Not done');
    expect(some.code).toBe(1);
    expect((await cliIn(sb, ['sort', '--root', '--yes', '--config', cfg])).code).toBe(0);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual(['uni.txt']);
    expect(await readdir(sb.root)).toContain('note.txt');
  } finally {
    await sb.cleanup();
  }
});
test('19 list history --run with an unknown id, no command at all, -h after a command, status without a root folder', async () => {
  const sb = await sandbox();
  try {
    const cfg = await sandboxCfg(sb);
    expect((await cliIn(sb, ['list', 'history', '--run', 'nosuch', '--config', cfg])).out).toContain(
      'Nothing was sorted',
    );
    await put(sb, 'a.txt', UNI_SHORT);
    await runOnce(sb.config, { apply: true, model: model() });
    const h = (await cliIn(sb, ['list', 'history', '--run', 'nosuch', '--config', cfg])).out;
    expect(h).toContain('There is no run nosuch');
    expect(h).not.toContain('Nothing was sorted');
    expect((await cliIn(sb, ['--config', cfg])).out).toStartWith('cloudtidy ');
    for (const [args, text] of [
      [['sort', '-h'], 'cloudtidy sort\n'],
      [['help', 'sort'], 'cloudtidy sort\n'],
      [['--config', cfg, '--help'], 'Usage: cloudtidy <command>'],
    ] as const) {
      const r = await cliIn(sb, [...args]);
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.out).toContain(text);
    }
    await rename(sb.root, `${sb.root}-away`);
    const s = await cliIn(sb, ['status', '--config', cfg]);
    expect(s.code).toBe(0);
    expect(s.out).toContain('root folder not found');
    expect(s.out).toMatch(/Next: \S*cloudtidy setup/);
  } finally {
    await sb.cleanup();
  }
});
