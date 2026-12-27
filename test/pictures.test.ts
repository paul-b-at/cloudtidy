// An image that neither a rule nor the model can place is a picture and goes to 05_Pictures, not to review. An image of a document is still treated as a document.

import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callHelper, type ModelCall, parseModelResult } from '../src/classifier';
import { repoRoot, validateConfig } from '../src/config';
import { analyze } from '../src/engine';
import { folderLearner } from '../src/examples';
import { ExtractError, extractThorough, isDocument, isImage, isPhoto } from '../src/extract';
import { readHistory, undoMoves } from '../src/history';
import { resolveLayout } from '../src/paths';
import { HelperError } from '../src/process';
import { type RunOptions, runOnce } from '../src/run';
import { ensureStateDir, stateFiles } from '../src/state';
import { defaultConfig as config, inboxFiles, model, type Sandbox, sandbox } from './helpers';
import { GERMAN } from './letters';

const using = (over: Partial<Sandbox['config']>, f: (sb: Sandbox) => Promise<void>) => async () => {
  const sb = await sandbox(over);
  try {
    await f(sb);
  } finally {
    await sb.cleanup();
  }
};
const asks = (answer: Record<string, unknown> = { route: 'review', needsReview: true }) => {
  const seen: string[] = [];
  const m: ModelCall = async (n, ...rest) => {
    seen.push(n);
    return model(answer)(n, ...rest);
  };
  return { m, seen };
};
/** The text of an image is what the fake OCR returns for it. */
const go = async (sb: Sandbox, texts: Record<string, string>, o: Partial<RunOptions> = {}) => {
  for (const n of Object.keys(texts)) await writeFile(join(sb.inbox, n), n);
  return runOnce(sb.config, {
    apply: false,
    notify: false,
    model: asks().m,
    extract: async f => texts[f.split('/').pop()!] ?? '',
    ...o,
  });
};
const PAGE = GERMAN.slice(0, 3).join('\n');

test(
  'R18 a photo without text and a picture with a few words go to 05_Pictures; the model has seen the words first; undo brings them back',
  using({}, async sb => {
    const { m, seen } = asks(),
      texts = { 'Strand.jpg': '', 'Plakat.png': 'Sommerfest am See' };
    const r = await go(sb, texts, { apply: true, model: m });
    expect(seen).toEqual(['Plakat.png']); // without words there is nothing to ask about
    expect(r.items.map(i => [i.file, i.outcome, i.route, i.reason, i.destination])).toEqual([
      ['Plakat.png', 'moved', 'images', 'picture:model_uncertain', '05_Pictures/Plakat.png'],
      ['Strand.jpg', 'moved', 'images', 'picture:empty_text', '05_Pictures/Strand.jpg'],
    ]);
    expect(await readdir(sb.review)).toEqual([]);
    expect(await readHistory(stateFiles(sb.config).history)).toHaveLength(2);
    await undoMoves(
      sb.config,
      await resolveLayout(sb.config),
      stateFiles(sb.config).history,
      { runId: r.runId },
      { apply: true, undoRunId: 'u', hold: true },
    );
    expect(await inboxFiles(sb)).toEqual(['Plakat.png', 'Strand.jpg']);
  }),
);
test(
  'R18 an image of a document goes to the folder of the document: by a rule, or by the model',
  using({}, async sb => {
    expect((await go(sb, { 'IMG_1.jpg': 'Rechnungsnummer 5' })).items[0]).toMatchObject({
      route: 'invoices',
      tier: 'rule',
    });
    expect(
      (await go(sb, { 'IMG_1.jpg': 'Trainingsplan Montag' }, { model: asks({ route: 'personal' }).m, useCache: false }))
        .items[0],
    ).toMatchObject({ route: 'personal', tier: 'model' });
  }),
);
test(
  'R18 an image that is clearly a document but cannot be placed still goes to review: a page of text, or keywords',
  using({}, async sb => {
    const r = await go(sb, { 'Brief.jpg': PAGE, 'Zwei.jpg': 'Mietvertrag, Rechnungsnummer', 'Reisepass.jpg': '' });
    expect(r.items).toHaveLength(3);
    for (const i of r.items) expect(i, i.file).toMatchObject({ action: 'review', route: null });
  }),
);
test(
  'R18 whatever the model says about a picture, it is not review; but the model must have been asked',
  using({}, async sb => {
    const says = async (e: unknown) =>
      (
        await go(
          sb,
          { 'a.jpg': 'Sommerfest am See' },
          {
            useCache: false,
            model: async () => {
              if (e instanceof Error) throw e;
              return e;
            },
          },
        )
      ).items[0]!;
    expect(await says(new HelperError('helper_failed', 1, 'refusal'))).toMatchObject({
      route: 'images',
      reason: 'picture:model_refusal',
    });
    expect(await says({ nonsense: 1 })).toMatchObject({ route: 'images', reason: 'picture:invalid_response' });
    for (const busy of [new HelperError('helper_failed', 4), new HelperError('helper_timeout')])
      expect(await says(busy)).toMatchObject({
        outcome: 'pending',
        route: null,
        reason: expect.stringMatching(/^model_/),
      });
  }),
);
test(
  'R18 an answer that names a folder without evidence, and a request that failed, say nothing about a picture: review',
  using({}, async sb => {
    const one = async (m: ModelCall) =>
      (await go(sb, { 'a.jpg': 'Sommerfest am See' }, { useCache: false, model: m })).items[0]!;
    expect(await one(asks({ route: 'admin' }).m)).toMatchObject({
      action: 'review',
      route: null,
      reason: 'model_route_unverified:admin',
    });
    for (const [token, reason] of [
      ['invalid_request', 'model_invalid_request'],
      [null, 'model_failed'],
      ['context_window_exceeded', 'model_context_overflow'],
    ] as const)
      expect(
        await one(async () => {
          throw new HelperError('helper_failed', 3, token);
        }),
      ).toMatchObject({ action: 'review', route: null, reason });
  }),
);
test(
  'R18 an image that resembles the sorted files stays in review with the suggested folder, also when they were sorted after the first look, and never the other way round',
  using({}, async sb => {
    const n = 'Mitschrift Topologie 3.jpg',
      sorted = (i: number) => join(sb.root, '01_Studies', `Mitschrift Topologie ${i}.jpg`),
      { m, seen } = asks(),
      look = async (apply = false) => (await go(sb, { [n]: 'Skizze Torus' }, { model: m, apply })).items[0]!;
    expect(await look()).toMatchObject({ route: 'images', destination: `05_Pictures/${n}` });
    for (const i of [1, 2]) await writeFile(sorted(i), 'x'.repeat(i));
    for (const i of [await look(), await look()])
      expect(i).toMatchObject({
        action: 'review',
        route: null,
        reason: 'model_uncertain',
        detail: expect.stringMatching(/^fits 01_Studies\?/),
      });
    for (const i of [1, 2]) await rm(sorted(i));
    expect(await look()).toMatchObject({ route: 'images', reason: 'picture:model_uncertain' });
    expect(seen).toHaveLength(1); // all of it from the cached verdict
    for (const i of [1, 2]) await writeFile(sorted(i), 'x'.repeat(i));
    expect(await look(true)).toMatchObject({ outcome: 'review', route: null });
    expect(await readdir(join(sb.root, '05_Pictures'))).toEqual([]);
  }),
);
test(
  'R18 a damaged picture mark in the cache is not believed: the image is looked at again',
  using({}, async sb => {
    const { m, seen } = asks(),
      look = async () => (await go(sb, { 'a.jpg': 'Sommerfest am See' }, { model: m })).items[0]!,
      file = stateFiles(sb.config).cache;
    await look();
    await look();
    expect(seen).toHaveLength(1);
    const saved = await readFile(file, 'utf8'),
      bad = saved.replace(/"picture":\s*true/, '"picture":"yes"');
    expect(bad).not.toBe(saved);
    await writeFile(file, bad);
    expect(await look()).toMatchObject({ route: 'images' });
    expect(seen).toHaveLength(2);
  }),
);
test(
  'R18 the second reading of an image crashes or times out: the image waits; a PDF, or a helper that does not know --thorough, is as before',
  using({}, async sb => {
    const jpg = join(sb.inbox, 'a.jpg'),
      pdf = join(sb.inbox, 'a.pdf'),
      bin = join(sb.dir, 'ocr'),
      cfg = { ...sb.config, ocr: bin },
      script = async (body: string) => {
        await writeFile(bin, `#!/bin/sh\n${body}\n`);
        await chmod(bin, 0o755);
      };
    for (const f of [jpg, pdf]) await writeFile(f, 'x');
    await script('kill -9 $$');
    await expect(extractThorough(jpg, cfg)).rejects.toMatchObject({ message: 'helper_failed', diag: 'ocr:SIGKILL' });
    expect(await extractThorough(pdf, cfg)).toBe('');
    await script('sleep 5');
    await expect(extractThorough(jpg, { ...cfg, timeoutMs: 100 })).rejects.toMatchObject({ message: 'helper_timeout' });
    await script('echo usage >&2; exit 64');
    expect(await extractThorough(jpg, cfg)).toBe('');
    await script('kill -9 $$');
    expect(
      await analyze(jpg, 'a.jpg', null, cfg, { extract: async () => '', thorough: extractThorough, model: asks().m }),
    ).toMatchObject({ transient: true, route: null, reason: 'ocr_crashed:SIGKILL' });
  }),
);
test(
  'R18 broken images and other file types go to review as before',
  using({}, async sb => {
    const broken = async () => {
      throw new ExtractError('extraction_failed:ocr:image_open');
    };
    expect((await go(sb, { 'a.jpg': '' }, { extract: broken })).items[0]).toMatchObject({
      action: 'review',
      reason: 'extraction_failed:ocr:image_open',
    });
    await rm(join(sb.inbox, 'a.jpg'));
    for (const i of (await go(sb, { 'b.pdf': '', 'c.txt': 'Sommerfest am See' })).items)
      expect(i, i.file).toMatchObject({ action: 'review', route: null });
  }),
);
test(
  'a PDF that nobody can place goes to 05_Pictures only when it is a scanned photo; the answer is cached',
  using({}, async sb => {
    const asked: string[] = [],
      photo = async (f: string) => {
        asked.push(f.split('/').pop()!);
        return !f.endsWith('Scan 2.pdf');
      },
      texts = { 'Scan 1.pdf': '', 'Scan 2.pdf': '', 'Scan 3.PDF': 'Sommerfest am See' },
      look = async () => (await go(sb, texts, { photo })).items.map(i => [i.file, i.route, i.reason, i.destination]);
    const first = await look();
    expect(first).toEqual([
      ['Scan 1.pdf', 'images', 'picture:empty_text', '05_Pictures/Scan 1.pdf'],
      ['Scan 2.pdf', null, 'empty_text', '_Inbox/Needs_Review/Scan 2.pdf'],
      ['Scan 3.PDF', 'images', 'picture:model_uncertain', '05_Pictures/Scan 3.PDF'],
    ]);
    expect(asked.sort()).toEqual(Object.keys(texts));
    expect(await look()).toEqual(first);
    expect(asked).toHaveLength(3);
  }),
);
test(
  'only a PDF without any sign of a document is looked at as a photo',
  using({}, async sb => {
    const asked: string[] = [],
      photo = async (f: string) => asked.push(f) > 0,
      texts = {
        'Brief.pdf': PAGE,
        'Zwei.pdf': 'Mietvertrag, Rechnungsnummer',
        'Reisepass.pdf': '',
        'Rechnung.pdf': 'Rechnungsnummer 5',
        'c.txt': 'Sommerfest am See',
        'd.jpg': '',
      };
    const by = new Map((await go(sb, texts, { photo })).items.map(i => [i.file, i.route]));
    expect(asked).toEqual([]);
    expect([by.get('Brief.pdf'), by.get('Zwei.pdf'), by.get('c.txt')]).toEqual([null, null, null]);
    expect([by.get('Rechnung.pdf'), by.get('d.jpg')]).toEqual(['invoices', 'images']);
    const config = { ...sb.config, routes: sb.config.routes.filter(r => !r.pictures) },
      o = { extract: async () => '', photo, model: asks().m };
    expect(await analyze(join(sb.inbox, 'f.pdf'), 'f.pdf', null, config, o)).toMatchObject({ reason: 'empty_text' });
    expect(asked).toEqual([]);
  }),
);
test(
  'a photo with a sign in it: when only the model named a folder, a look at the photo decides, and neither the folder nor the name it made of the words counts',
  using({}, async sb => {
    const asked: string[] = [],
      photo = async (f: string) => {
        asked.push(f.split('/').pop()!);
        return f.includes('Urlaub');
      },
      SIGN = 'Gate 7 ING Sommerfest 20.07.2026',
      answer = asks({ route: 'invoices', documentDate: '2026-07-20', sender: 'ING' }).m,
      texts = { 'Urlaub.jpg': SIGN, 'Urlaub 2.pdf': SIGN, 'Notiz.jpg': SIGN, 'Urlaub.txt': SIGN },
      look = async (o: Partial<RunOptions> = {}) =>
        new Map((await go(sb, texts, { photo, model: answer, ...o })).items.map(i => [i.file, i]));
    const first = await look();
    for (const n of ['Urlaub.jpg', 'Urlaub 2.pdf'])
      expect(first.get(n), n).toMatchObject({
        route: 'images',
        reason: 'picture:looks_like_photo',
        destination: `05_Pictures/${n}`,
        renamed: false,
      });
    for (const n of ['Notiz.jpg', 'Urlaub.txt']) expect(first.get(n), n).toMatchObject({ route: 'invoices' });
    expect(asked.sort()).toEqual(['Notiz.jpg', 'Urlaub 2.pdf', 'Urlaub.jpg']);
    expect((await look()).get('Urlaub.jpg')).toMatchObject({ route: 'images', cached: true });
    expect(asked).toHaveLength(3);
    // a folder without evidence is only a guess as well
    const admin = await look({ model: asks({ route: 'admin' }).m, useCache: false });
    expect(admin.get('Urlaub.jpg')).toMatchObject({ route: 'images', reason: 'picture:looks_like_photo' });
    expect(admin.get('Notiz.jpg')).toMatchObject({ route: null, reason: 'model_route_unverified:admin' });
  }),
);
test(
  'a rule and a page of text are stronger than the look at the photo; without the folder for pictures nothing is asked',
  using({}, async sb => {
    const asked: string[] = [],
      photo = async (f: string) => asked.push(f) > 0,
      personal = asks({ route: 'personal' }).m,
      by = new Map(
        (await go(sb, { 'a.jpg': 'Rechnungsnummer 5', 'b.jpg': PAGE }, { photo, model: personal })).items.map(i => [
          i.file,
          i.route,
        ]),
      );
    expect([by.get('a.jpg'), by.get('b.jpg')]).toEqual(['invoices', 'personal']);
    const config = { ...sb.config, routes: sb.config.routes.filter(r => !r.pictures) },
      o = { extract: async () => 'Sommerfest am See', photo, model: personal };
    expect(await analyze(join(sb.inbox, 'a.jpg'), 'a.jpg', null, config, o)).toMatchObject({
      route: { id: 'personal' },
    });
    expect(asked).toEqual([]);
  }),
);
test(
  'the look at the photo gives no answer: the PDF waits, and nothing is cached',
  using({}, async sb => {
    let down = true;
    const photo = async () => {
        if (down) throw new HelperError('helper_timeout', null, null, false, 'ocr');
        return true;
      },
      look = async (at = Date.now()) => (await go(sb, { 'Scan 1.pdf': '' }, { photo, now: () => at })).items[0]!;
    expect(await look()).toMatchObject({ outcome: 'pending', route: null, reason: 'ocr_timeout' });
    down = false;
    expect(await look(Date.now() + 3_600_000)).toMatchObject({ outcome: 'planned', route: 'images' });
  }),
);
test(
  'isPhoto asks the helper: only a clear yes counts, a crash or a timeout is no answer',
  using({}, async sb => {
    const pdf = join(sb.inbox, 'a.pdf'),
      bin = join(sb.dir, 'ocr'),
      cfg = { ...sb.config, ocr: bin },
      script = async (body: string) => {
        await writeFile(bin, `#!/bin/sh\n${body}\n`);
        await chmod(bin, 0o755);
      };
    await writeFile(pdf, 'x');
    await script(`[ "$#" = 2 ] && [ "$1" = --photo ] && [ "$2" = '${pdf}' ] && echo yes`);
    expect(await isPhoto(pdf, cfg)).toBe(true);
    for (const no of ['echo no', 'echo yes, maybe', 'true', 'echo ocr_failed:usage >&2; exit 1', 'exec yes']) {
      await script(no);
      expect(await isPhoto(pdf, cfg), no).toBe(false);
    }
    await script('kill -9 $$');
    await expect(isPhoto(pdf, cfg)).rejects.toMatchObject({ message: 'helper_failed', diag: 'ocr:SIGKILL' });
    await script('sleep 5');
    await expect(isPhoto(pdf, { ...cfg, timeoutMs: 100 })).rejects.toMatchObject({ message: 'helper_timeout' });
  }),
);
test(
  'R18 without the folder the file goes to review with that reason; without the route in the config everything is as before',
  using({}, async sb => {
    await rm(join(sb.root, '05_Pictures'), { recursive: true });
    expect((await go(sb, { 'a.jpg': '' })).items[0]).toMatchObject({
      action: 'review',
      reason: 'folder_missing:05_Pictures',
    });
    expect(
      (
        await runOnce(
          { ...sb.config, routes: sb.config.routes.filter(r => !r.pictures) },
          { apply: false, notify: false, model: asks().m, extract: async () => '' },
        )
      ).items[0],
    ).toMatchObject({ action: 'review', reason: 'empty_text' });
  }),
);
test(
  'R18 the model is never offered the folder for pictures, and cannot pick it',
  using({}, async sb => {
    const log = join(sb.dir, 'req.json'),
      bin = join(sb.dir, 'fake');
    await writeFile(bin, `#!/bin/sh\ncat > '${log}'\nprintf '{}'\n`);
    await chmod(bin, 0o755);
    await callHelper('a.jpg', 'x', { ...sb.config, classifier: bin });
    const ids = (JSON.parse(await readFile(log, 'utf8')) as { routes: { id: string }[] }).routes.map(r => r.id);
    expect(ids).toContain('personal');
    expect(ids).not.toContain('images');
    expect(ids).toHaveLength(config.routes.length - 1);
    const answer = (route: string) =>
      parseModelResult({ version: 2, route, documentDate: '', sender: '', needsReview: false }, config);
    expect(answer('personal')).not.toBeNull();
    expect(answer('images')).toBeNull();
    expect(
      await analyze('x.pdf', 'x.pdf', null, config, {
        extract: async () => 'Sommerfest',
        model: asks({ route: 'images' }).m,
      }),
    ).toMatchObject({ route: null, reason: 'invalid_response' });
  }),
);
test(
  'R18 pictures teach nothing and are not read for learning, however many there are',
  using({}, async sb => {
    for (let i = 0; i < 1100; i++) await writeFile(join(sb.root, '05_Pictures', `Foto ${i}.jpg`), 'x');
    await mkdir(join(sb.root, '05_Pictures', 'Urlaub'));
    await writeFile(join(sb.root, '01_Studies', 'a.txt'), 'a');
    await ensureStateDir(sb.config);
    const read: string[] = [];
    const l = (await folderLearner({
      layout: await resolveLayout(sb.config),
      config: sb.config,
      file: stateFiles(sb.config).examples,
      history: stateFiles(sb.config).history,
      save: true,
      extract: async f => {
        read.push(f.split('/').pop()!);
        return 'Text';
      },
    })())!;
    expect(read).toEqual(['a.txt']);
    expect(l).toMatchObject({ gap: null, unread: 0 });
  }),
);
test('R18 config: one such route, without keywords or renaming; image types', async () => {
  const base = (await Bun.file(join(repoRoot, 'config/default.config.json')).json()) as {
      routes: Record<string, unknown>[];
    },
    last = base.routes.at(-1)!,
    wrong = (x: object) => () => validateConfig({ ...base, routes: [...base.routes.slice(0, -1), { ...last, ...x }] });
  expect(wrong({})().routes.at(-1)).toMatchObject({ id: 'images', folder: '05_Pictures', pictures: true });
  expect(wrong({ pictures: 'yes' })).toThrow('"pictures" must be true or false');
  for (const x of [{ patterns: ['Foto'] }, { evidence: ['Foto'] }]) expect(wrong(x)).toThrow('takes no "patterns"');
  expect(() =>
    validateConfig({ ...base, routes: [...base.routes, { ...last, id: 'zwei', folder: '05_Pictures/Zwei' }] }),
  ).toThrow('only one route');
  for (const n of ['a.JPG', 'a.heic', 'a.webp', 'a.gif', 'a.avif']) expect(isImage(n), n).toBe(true);
  for (const n of ['a.pdf', 'jpg', 'a.jpg.txt']) expect(isImage(n), n).toBe(false);
  for (const n of ['a.pdf', 'a.JPG', 'a.heic', 'a.docx']) expect(isDocument(n), n).toBe(true);
  for (const n of ['a.webp', 'a.gif', 'a.avif']) expect(isDocument(n), n).toBe(false); // the graphics of a website in 03_Projects do not count as sorted documents
});
