// From file to text: PDFs and images through the OCR helper, textutil, text files that are not UTF-8, and helpers that fail (Swift: static checks only).

import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyze } from '../src/engine';
import { evaluate, formatReport } from '../src/evaluate';
import { decodeText, ExtractError, extract, extractThorough, MAX_FILE_BYTES, textutilPath } from '../src/extract';
import { HelperError } from '../src/process';
import { renderReport } from '../src/report';
import { type RunOptions, runOnce } from '../src/run';
import { DecisionCache, stateFiles } from '../src/state';
import {
  caught,
  defaultConfig as config,
  HOUR,
  inboxFiles,
  model,
  type Sandbox,
  sandbox,
  script,
  scriptAt,
  source,
  withPng,
} from './helpers';

const withEnv = async (k: string, v: string | undefined, f: () => Promise<void>) => {
  const old = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
  try {
    await f();
  } finally {
    if (old === undefined) delete process.env[k];
    else process.env[k] = old;
  }
};
/** extract() of an invented PDF with a fake OCR helper that prints `out` (`null` = not built). */
async function pdf(out: string | null) {
  const sb = await sandbox();
  try {
    if (out !== null) {
      await writeFile(join(sb.dir, 'out'), out);
      await writeFile(sb.config.ocr, `#!/bin/sh\ncat '${join(sb.dir, 'out')}'\n`);
      await chmod(sb.config.ocr, 0o755);
    } // from a file, so no shell quoting
    const file = join(sb.inbox, 'a.pdf');
    await writeFile(file, '%PDF-1.4 invented');
    return await extract(file, sb.config).then(
      text => ({ text, error: null }),
      error => ({ text: null, error: error as Error }),
    );
  } finally {
    await sb.cleanup();
  }
}
const file = async (name: string, bytes: Uint8Array) => {
  const sb = await sandbox();
  try {
    const f = join(sb.inbox, name);
    await writeFile(f, bytes);
    return await extract(f, sb.config);
  } finally {
    await sb.cleanup();
  }
};
const START = 1_800_000_000_000;
const CRASH = '#!/bin/sh\nkill -9 $$\n';
// An executable file, but spawning it fails with ENOENT.
const CANNOT_START = '#!/nonexistent/interpreter\n';
const HANGS = '#!/bin/sh\nexec sleep 5\n';
const helper = async (sb: Sandbox, name: string, body: string) => {
  const p = join(sb.dir, name);
  await writeFile(p, body);
  await chmod(p, 0o755);
  return p;
};
/**
 * A sandbox with a scan `a.pdf` and a fake OCR helper. A helper that crashes, cannot be started or times out says nothing about the document:
 * the file stays pending, like after the same classifier failure.
 */
async function withScan(
  ocr: string,
  body: (sb: Sandbox, run: (o?: Partial<RunOptions>) => ReturnType<typeof runOnce>) => Promise<void>,
) {
  const sb = await sandbox();
  try {
    await helper(sb, 'ocr', ocr);
    await writeFile(join(sb.inbox, 'a.pdf'), '%PDF-1.4 invented');
    await body(sb, o =>
      runOnce(sb.config, {
        apply: true,
        model: model({ route: 'personal' }),
        sleep: async () => {},
        now: () => START,
        ...o,
      }),
    );
  } finally {
    await sb.cleanup();
  }
}

test('F-17 an OCR/helper timeout during extraction is cached as transient, not as a permanent verdict', async () => {
  const { analyze } = await import('../src/engine');
  const { DecisionCache } = await import('../src/state');
  const { HelperError } = await import('../src/process');
  const sb = await sandbox();
  try {
    const cache = await DecisionCache.load(null, 'fp');
    const a = await analyze('/x/scan.pdf', 'scan.pdf', 'sha', sb.config, {
      cache,
      extract: async () => {
        throw new HelperError('helper_timeout');
      },
    });
    expect(a.reason).toBe('extraction_failed');
    expect(a.transient).toBe(true); // today: false -> cached forever (until config/classifier changes), the scan stays in review
  } finally {
    await sb.cleanup();
  }
});
test('OCR/extraction timeout is transient (pending), never cached as a verdict', async () => {
  const cache = await DecisionCache.load(null, 'fp'),
    sb = await sandbox();
  try {
    const a = await analyze('/x/scan.pdf', 'scan.pdf', 'sha', sb.config, {
      cache,
      extract: async () => {
        throw new HelperError('helper_timeout');
      },
    });
    expect(a).toMatchObject({ transient: true, needsReview: false });
    expect(cache.get('sha', 'scan.pdf')).toBeNull();
  } finally {
    await sb.cleanup();
  }
});
test('R9 extract: a failing OCR helper gives extraction_failed:ocr:<step>; a timeout stays transient', async () => {
  const sb = await sandbox();
  try {
    const pdf = join(sb.inbox, 'scan.pdf');
    await writeFile(pdf, '%PDF-1.4 not really');
    const cfg = (ocr: string) => ({ ...sb.config, ocr });
    let e = (await caught(
      extract(pdf, cfg(await script(sb, 'o1.sh', "echo 'ocr_failed:pdf_open' >&2; exit 1"))),
    )) as ExtractError;
    expect(e).toBeInstanceOf(ExtractError);
    expect(e.reason).toBe('extraction_failed:ocr:pdf_open');
    e = (await caught(
      extract(pdf, cfg(await script(sb, 'o2.sh', "echo 'ocr_failed:vision:com.apple.vision.5' >&2; exit 1"))),
    )) as ExtractError;
    expect(e.reason).toBe('extraction_failed:ocr:vision:com.apple.vision.5');
    // a missing / non-executable / non-file helper is a build problem (HelperError helper_missing -> pending), not an extraction verdict
    for (const [path, state] of [
      ['/nonexistent/bin/ocr', 'missing'],
      [join(sb.dir, 'noexec'), 'not_executable'],
      [sb.dir, 'not_a_file'],
    ] as const) {
      if (state === 'not_executable') await writeFile(path, '#!/bin/sh\n', { mode: 0o644 });
      const m = (await caught(extract(pdf, cfg(path)))) as HelperError;
      expect(m).toBeInstanceOf(HelperError);
      expect(m.message).toBe('helper_missing');
      expect(m.diag).toBe(`ocr:${state}`);
    }
    e = (await caught(extract(pdf, cfg(await script(sb, 'o3.sh', 'exit 3'))))) as ExtractError;
    expect(e.reason).toBe('extraction_failed:ocr:exit:3');
    const slow = await caught(extract(pdf, { ...cfg(await script(sb, 'o4.sh', 'sleep 5')), timeoutMs: 150 }));
    expect(slow).toBeInstanceOf(HelperError);
    expect((slow as HelperError).message).toBe('helper_timeout');
    expect(await extract(pdf, cfg(await script(sb, 'ok.sh', 'echo "Rechnung Nr. 5 Betrag 10,00"')))).toContain(
      'Rechnung',
    );
  } finally {
    await sb.cleanup();
  }
});
test('R9 run/eval: the diagnostic reaches the review reason (history, review list, eval row) and a timeout is still pending', async () => {
  const sb = await sandbox();
  try {
    const ocr = await script(sb, 'o.sh', "echo 'ocr_failed:thumbnail' >&2; exit 1");
    await writeFile(join(sb.inbox, 'a.pdf'), '%PDF-1.4');
    await writeFile(join(sb.inbox, 'b.txt'), 'Rechnung Betrag 5');
    const cfg = { ...sb.config, ocr };
    const r = await runOnce(cfg, { apply: true, model: model({ route: 'review', needsReview: true }) });
    expect(r.items.find(i => i.file === 'a.pdf')).toMatchObject({
      outcome: 'review',
      reason: 'extraction_failed:ocr:thumbnail',
    });
    expect(await readdir(sb.review)).toEqual(['a.pdf']);
    await writeFile(join(sb.inbox, 'c.pdf'), '%PDF-1.4');
    const rep = await evaluate(sb.inbox, cfg, null, { model: model({ route: 'review', needsReview: true }) });
    expect(rep.rows.find(x => x.file === 'c.pdf')).toMatchObject({
      got: 'review',
      reason: 'extraction_failed:ocr:thumbnail',
    });
    expect(formatReport(rep)).toContain('extraction_failed:ocr:thumbnail');
  } finally {
    await sb.cleanup();
  }
});
test('R9 textutil: docx/doc/rtf/odt are converted with textutil (absolute path, UTF-8, bounded); without textutil they stay unsupported_type', async () => {
  const sb = await sandbox();
  try {
    const log = join(sb.dir, 'args.txt');
    const fake = await script(
      sb,
      'textutil',
      `printf '%s\\n' "$@" > '${log}'\nprintf 'Gr\\303\\266\\303\\237e Rechnung Betrag 5'`,
    );
    await withEnv('CLOUDTIDY_TEXTUTIL', fake, async () => {
      expect(textutilPath()).toBe(fake);
      for (const ext of ['docx', 'doc', 'rtf', 'odt', 'DOCX']) {
        const f = join(sb.inbox, `brief.${ext}`);
        await writeFile(f, 'binary-ish');
        expect(await extract(f, sb.config)).toBe('Größe Rechnung Betrag 5');
        expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual([
          '-convert',
          'txt',
          '-encoding',
          'UTF-8',
          '-noload',
          '-stdout',
          f,
        ]);
      }
      // end to end: the document text decides the route
      await writeFile(join(sb.inbox, 'schreiben.docx'), 'x');
      const r = await runOnce(sb.config, { apply: false, model: model({ route: 'review', needsReview: true }) });
      expect(r.items.find(i => i.file === 'schreiben.docx')).toMatchObject({ route: 'invoices', tier: 'rule' });
      // failure / bounded output / output cap
      const bad = await script(sb, 'textutil-bad', 'echo boom >&2; exit 2');
      await withEnv('CLOUDTIDY_TEXTUTIL', bad, async () => {
        expect(((await caught(extract(join(sb.inbox, 'brief.docx'), sb.config))) as ExtractError).reason).toBe(
          'extraction_failed:textutil:exit:2',
        );
      });
      const big = await script(sb, 'textutil-big', "yes 'Rechnung ' | head -c 100000");
      await withEnv('CLOUDTIDY_TEXTUTIL', big, async () => {
        expect((await extract(join(sb.inbox, 'brief.docx'), sb.config)).length).toBe(20000);
      });
    });
    await withEnv('CLOUDTIDY_TEXTUTIL', 'relative/textutil', async () => {
      expect(textutilPath()).toBe(process.platform === 'darwin' ? '/usr/bin/textutil' : null);
    }); // only absolute overrides count
    if (process.platform !== 'darwin')
      await withEnv('CLOUDTIDY_TEXTUTIL', undefined, async () => {
        expect(textutilPath()).toBeNull();
        expect(((await caught(extract(join(sb.inbox, 'brief.docx'), sb.config))) as ExtractError).reason).toBe(
          'unsupported_type',
        );
      });
    await writeFile(join(sb.inbox, 'x.pages'), 'x');
    expect(((await caught(extract(join(sb.inbox, 'x.pages'), sb.config))) as ExtractError).reason).toBe(
      'unsupported_type',
    );
  } finally {
    await sb.cleanup();
  }
});
test('R9 ocr.swift (cannot be compiled on Linux): text layer first, OCR only below 30 characters, fixed diagnostic vocabulary without paths or document text', async () => {
  const src = await readFile(new URL('../helpers/ocr.swift', import.meta.url), 'utf8');
  expect(src).toContain('page.string');
  expect(src).toContain('let minTextLayer = 30');
  expect(src).toContain('layer.count >= minTextLayer');
  expect(src.indexOf('layer.count >= minTextLayer')).toBeLessThan(src.indexOf('recognize(image)'));
  const steps = [...src.matchAll(/Step\("([a-z_]+)"/g)].map(m => m[1]!);
  for (const s of [
    'usage',
    'stat',
    'too_large',
    'pdf_open',
    'locked',
    'cgimage',
    'vision',
    'image_open',
    'image_size',
    'thumbnail',
  ])
    expect(steps).toContain(s);
  expect(src).toContain('ocr_failed:');
  expect(src).not.toMatch(/standardError\.write\([^)]*(url|path|parts|layer)/);
  expect(src).toContain('prefix(6000)');
  expect(src).toContain('25 * 1024 * 1024');
  expect(src).toContain('min(document.pageCount, 2)');
  expect(src).toContain('120_000_000');
});
test('R9 a missing OCR helper is a build problem: the file stays pending as ocr_helper_missing (not review), is retried at once when the helper appears, and every report says what to do', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'scan.pdf'), '%PDF-1.4');
    const missing = { ...sb.config, ocr: join(sb.dir, 'bin-ocr') };
    const r1 = await runOnce(missing, { apply: true, model: model({ route: 'review', needsReview: true }) });
    expect(r1.items[0]).toMatchObject({ outcome: 'pending', reason: 'ocr_helper_missing' });
    expect(await readdir(sb.review)).toEqual([]);
    const rendered = (await import('../src/report')).renderReport(r1, true).out.join('\n');
    expect(rendered).toContain('OCR helper');
    expect(rendered).toContain('cloudtidy setup');
    // still missing on the very next run: still pending, backoff applies (no extra attempt)
    const r2 = await runOnce(missing, { apply: true, model: model({ route: 'review', needsReview: true }) });
    expect(r2.items[0]).toMatchObject({ outcome: 'pending' });
    // helper appears: retried at once (backoff bypassed) and sorted
    const fixed = { ...missing, ocr: await script(sb, 'bin-ocr', 'echo "Rechnung Nr. 7 Zahlungsziel 14 Tage"') };
    const r3 = await runOnce(fixed, { apply: true, model: model({ route: 'review', needsReview: true }) });
    expect(r3.items[0]).toMatchObject({ outcome: 'moved', route: 'invoices' });
    // not executable / a directory: same reason family
    await writeFile(join(sb.inbox, 'scan2.pdf'), '%PDF-1.4 2');
    await writeFile(join(sb.dir, 'noexec2'), '#!/bin/sh\n', { mode: 0o644 });
    expect(
      (await runOnce({ ...sb.config, ocr: join(sb.dir, 'noexec2') }, { apply: false, model: model() })).items[0],
    ).toMatchObject({ outcome: 'pending', reason: 'ocr_helper_missing:not_executable' });
    await writeFile(join(sb.inbox, 'scan3.pdf'), '%PDF-1.4 3');
    expect(
      (await runOnce({ ...sb.config, ocr: sb.dir }, { apply: false, model: model() })).items.find(
        i => i.file === 'scan3.pdf',
      ),
    ).toMatchObject({ outcome: 'pending', reason: 'ocr_helper_missing:not_a_file' });
  } finally {
    await sb.cleanup();
  }
});
test('R10 a Word file whose converted text exceeds 256 KiB goes to review with extraction_failed:textutil:output_limit (not truncated)', async () => {
  const { mkdtemp, writeFile, chmod, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { extract, ExtractError } = await import('../src/extract');
  const d = await mkdtemp(join(tmpdir(), 'ct-tu-')),
    old = process.env.CLOUDTIDY_TEXTUTIL;
  try {
    const fake = join(d, 'textutil');
    await writeFile(fake, '#!/bin/sh\nhead -c 300000 /dev/zero | tr "\\0" "a"\n');
    await chmod(fake, 0o755);
    const doc = join(d, 'big.docx');
    await writeFile(doc, 'x');
    process.env.CLOUDTIDY_TEXTUTIL = fake;
    const err = await extract(doc, config).then(
      () => null,
      e => e,
    );
    expect(err).toBeInstanceOf(ExtractError);
    expect((err as Error).message).toBe('extraction_failed:textutil:output_limit');
  } finally {
    if (old === undefined) delete process.env.CLOUDTIDY_TEXTUTIL;
    else process.env.CLOUDTIDY_TEXTUTIL = old;
    await rm(d, { recursive: true, force: true });
  }
});
test('R13 PDF: the text of the OCR helper is returned unchanged, also a short or an empty one; without the helper there is no text, but no verdict either', async () => {
  for (const text of [
    'Muster Handel GmbH\nRechnung Nr. 77 vom 03.10.2026\nBetrag 120,00 EUR\nSeite 2, Zahlungsziel 17.10.2026\n',
    'Scanned with CamScanner\n',
    '\n',
  ])
    expect(await pdf(text)).toEqual({ text, error: null });
  const missing = (await pdf(null)).error as HelperError;
  expect(missing).toBeInstanceOf(HelperError);
  expect([missing.message, missing.diag]).toEqual(['helper_missing', 'ocr:missing']);
});
test('R13 ocr.swift (cannot be compiled on Linux): text layer or OCR is decided page by page; a page that OCR cannot improve keeps its text layer, and a failed page costs no other page its text', async () => {
  const src = await readFile(new URL('../helpers/ocr.swift', import.meta.url), 'utf8'),
    pages = src.slice(
      src.indexOf('for page in pages {'),
      src.indexOf('if parts.isEmpty, let failure = failure { throw failure }'),
    );
  for (const s of [
    'if layer.count >= minTextLayer, !thorough { parts.append(layer); return }',
    'if text.isEmpty || (thorough && ink(layer) >= ink(text)) { text = layer }',
    'if !text.isEmpty { parts.append(text) }',
    'failure = failure ?? Step("vision", error)',
  ])
    expect(pages, s).toContain(s);
  expect(pages).not.toContain('throw ');
});
test('R13 text files: Windows-1252 and UTF-16 keep their umlauts, UTF-8 is unchanged', async () => {
  const text = 'Kontoauszüge für Österreich;Übung\n';
  expect(await file('a.csv', Buffer.from(text, 'latin1'))).toBe(text);
  expect(await file('b.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))).toBe(text);
  expect(await file('c.txt', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]))).toBe(
    text,
  );
  expect(await file('d.txt', Buffer.from(text))).toBe(text);
  expect(decodeText(new Uint8Array([0x35, 0x20, 0x80]))).toBe('5 €'); // Windows-1252, not ISO-8859-1
  expect(decodeText(Buffer.from('Café', 'latin1'))).toBe('Café'); // the only umlaut is the last byte of a complete file
});
test('R13 text files: a UTF-8 file cut inside a character at 16 KiB stays UTF-8, and one broken byte does not garble the rest', async () => {
  for (const [char, before] of [
    ['ü', 1],
    ['€', 1],
    ['€', 2],
    ['😀', 3],
  ] as const) {
    // `before`: bytes of the character inside the limit
    const ascii = 'a'.repeat(16384 - before),
      umlauts = 'Übungsblatt für Algorithmen ';
    expect(await file('a.txt', Buffer.from(ascii + char.repeat(100)))).toBe(ascii); // nothing but ASCII before the cut
    const head = umlauts + 'a'.repeat(16384 - before - Buffer.byteLength(umlauts));
    expect(await file('b.txt', Buffer.from(head + char.repeat(100)))).toBe(head);
  }
  expect(decodeText(Buffer.concat([Buffer.from('Übung '), Buffer.from([0xff]), Buffer.from(' für')]))).toBe(
    'Übung \ufffd für',
  );
});
test('R14 a crashed OCR helper keeps the file pending with the signal as cause; once the helper works, the file is sorted', () =>
  withScan(CRASH, async (sb, run) => {
    const r = await run();
    expect(r.items[0]).toMatchObject({ outcome: 'pending', reason: 'ocr_crashed:SIGKILL' });
    expect(r.items[0]!.detail).toContain('only if the OCR helper still fails then');
    expect(await inboxFiles(sb)).toEqual(['a.pdf']);
    expect(await readdir(sb.review)).toEqual([]);
    await helper(sb, 'ocr', '#!/bin/sh\necho "Notiz fuer den Garten, Blumen giessen"\n');
    expect((await run({ now: () => START + 60_000 })).items[0]).toMatchObject({
      outcome: 'pending',
      reason: 'ocr_crashed:SIGKILL',
    }); // the backoff holds: a crash loop is not re-run every 2 minutes
    expect((await run({ now: () => START + 6 * 60_000 })).items[0]).toMatchObject({
      outcome: 'moved',
      route: 'personal',
    });
  }));
test('R14 an OCR helper that cannot be started, or that times out, is pending with its own reason; eval says pending, not review', async () => {
  for (const [ocr, reason] of [
    [CANNOT_START, 'ocr_unavailable:ENOENT'],
    [HANGS, 'ocr_timeout'],
  ] as const)
    await withScan(ocr, async (sb, run) => {
      sb.config.timeoutMs = 200;
      expect((await run()).items[0]).toMatchObject({ outcome: 'pending', reason });
      expect((await evaluate(sb.inbox, sb.config, { 'a.pdf': 'personal' }, { model: model() })).rows[0]).toMatchObject({
        got: 'pending',
        verdict: 'pending',
        reason,
      });
    });
});
test('R14 a crash does not stop the other files: the model is still asked for them, and only the scan waits', () =>
  withScan(CRASH, async (sb, run) => {
    await writeFile(join(sb.inbox, 'b.pdf'), '%PDF-1.4 another');
    await writeFile(join(sb.inbox, 'c.txt'), 'Notiz fuer den Garten');
    await writeFile(join(sb.inbox, 'd.txt'), 'Notiz fuer die Reise');
    let calls = 0;
    const r = await run({
      model: async (...a) => {
        calls++;
        return model({ route: 'personal' })(...a);
      },
    });
    expect(Object.fromEntries(r.items.map(i => [i.file, i.outcome]))).toEqual({
      'a.pdf': 'pending',
      'b.pdf': 'pending',
      'c.txt': 'moved',
      'd.txt': 'moved',
    });
    expect(calls).toBe(2);
  }));
test('R14 a document that crashes the helper every time backs off and ends in review as deferred_too_long, also after a dry run that never counts', () =>
  withScan(CRASH, async (sb, run) => {
    let t = START;
    const at = (o: Partial<RunOptions> = {}) => run({ now: () => t, ...o }),
      max = sb.config.model.maxDeferHours * HOUR;
    for (let i = 0; i < 5; i++) {
      expect((await at({ apply: false })).items[0]).toMatchObject({ outcome: 'pending' });
      t += max;
    } // previews never expire a file
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      expect((await at()).items[0]).toMatchObject({ outcome: 'pending', reason: 'ocr_crashed:SIGKILL' });
      const e = JSON.parse(await readFile(stateFiles(sb.config).pending, 'utf8')).entries['a.pdf'];
      expect(e.applyAttempts).toBe(i + 1);
      gaps.push(e.next - t);
      t = e.next;
    }
    expect(gaps.every((g, i) => g > 0 && g <= HOUR && (i === 0 || g >= gaps[i - 1]!))).toBe(true);
    t += max;
    expect((await at()).items[0]).toMatchObject({ outcome: 'review', reason: 'deferred_too_long:ocr_crashed:SIGKILL' });
    expect(await inboxFiles(sb)).toEqual([]);
    expect(await readdir(sb.review)).toEqual(['a.pdf']);
  }));
test('R14 what the helper says about the document is still a verdict: step codes and exit codes go to review, even when it crashes after printing one', async () => {
  for (const [ocr, reason] of [
    ["echo 'ocr_failed:locked' >&2; exit 1", 'extraction_failed:ocr:locked'],
    ['exit 3', 'extraction_failed:ocr:exit:3'],
    ["echo 'ocr_failed:pdf_open' >&2; kill -9 $$", 'extraction_failed:ocr:pdf_open'],
  ] as const)
    await withScan(`#!/bin/sh\n${ocr}\n`, async (_sb, run) => {
      expect((await run()).items[0]).toMatchObject({ outcome: 'review', reason });
    });
});
test('R14 the hint to rebuild the helpers is printed for an OCR helper that cannot be started, not for one that crashed', async () => {
  for (const [code, cause, reason, hint] of [
    ['helper_unavailable', 'EACCES', 'ocr_unavailable:EACCES', true],
    ['helper_failed', 'SIGKILL', 'ocr_crashed:SIGKILL', false],
  ] as const) {
    const sb = await sandbox();
    try {
      // a new sandbox each time: a waiting file keeps the reason of its last attempt
      await writeFile(join(sb.inbox, 'scan.pdf'), 'x');
      const r = await runOnce(sb.config, {
        apply: false,
        extract: async () => {
          throw new HelperError(code, null, null, false, `ocr:${cause}`);
        },
      });
      expect(r.items.map(i => [i.outcome, i.reason])).toEqual([['pending', reason]]);
      expect(JSON.stringify(renderReport(r, false)).includes('cloudtidy setup'), code).toBe(hint);
    } finally {
      await sb.cleanup();
    }
  }
});
test('R16 extractThorough passes --thorough before the file and returns the text; the normal extraction does not pass it', () =>
  withPng(async (sb, scan) => {
    await scriptAt(sb.config.ocr, `printf '%s|' "$#" "$@"; printf '\\n\\n'`);
    expect(await extractThorough(scan, sb.config)).toBe(`2|--thorough|${scan}|`);
    expect((await extract(scan, sb.config)).trim()).toBe(`1|${scan}|`);
  }));
test('R16 extractThorough never throws for a PDF: every helper problem means "nothing better found" (images: R18)', () =>
  withPng(async sb => {
    const scan = join(sb.inbox, 'scan.pdf');
    await writeFile(scan, 'invented');
    sb.config.timeoutMs = 300;
    expect(await extractThorough(scan, sb.config), 'missing helper').toBe('');
    for (const [name, body] of Object.entries({
      'helper without the option': "echo 'ocr_failed:usage' >&2; exit 1",
      'failed step': "echo part; echo 'ocr_failed:vision:x.5' >&2; exit 1",
      crash: 'echo part; kill -9 $$',
      hang: 'exec sleep 5',
      'no text': "printf ' \\n'",
    })) {
      await scriptAt(sb.config.ocr, body);
      expect(await extractThorough(scan, sb.config), name).toBe('');
    }
    await writeFile(sb.config.ocr, '#!/nonexistent/interpreter\n');
    expect(await extractThorough(scan, sb.config), 'cannot start').toBe('');
    await chmod(sb.config.ocr, 0o644);
    expect(await extractThorough(scan, sb.config), 'not executable').toBe('');
  }));
test('R16 extractThorough asks the helper only for the OCR types, and not for a missing, linked or too large file or a folder', () =>
  withPng(async (sb, scan) => {
    const called = join(sb.dir, 'called');
    await scriptAt(sb.config.ocr, `echo x >> '${called}'; echo text`);
    for (const n of ['a.txt', 'a.docx', 'a.csv', 'a.zip', 'a']) {
      await writeFile(join(sb.inbox, n), 'invented');
      expect(await extractThorough(join(sb.inbox, n), sb.config), n).toBe('');
    }
    const at = (n: string) => join(sb.inbox, n);
    await symlink(scan, at('link.png'));
    await mkdir(at('folder.pdf'));
    await writeFile(at('big.pdf'), '');
    await truncate(at('big.pdf'), MAX_FILE_BYTES + 1);
    for (const n of ['gone.pdf', 'link.png', 'folder.pdf', 'big.pdf'])
      expect(await extractThorough(at(n), sb.config), n).toBe('');
    expect(existsSync(called)).toBe(false);
    for (const n of ['A.PDF', 'a.jpeg', 'a.heic']) {
      await writeFile(at(n), 'invented');
      expect(await extractThorough(at(n), sb.config), n).toBe('text');
    }
  }));
test('R16 ocr.swift (cannot be compiled on Linux): --thorough only adds pages, a second size and languages; the defaults and the guards stay', async () => {
  const src = await source('helpers/ocr.swift');
  expect(src).toContain('dropFirst().first == "--thorough"');
  expect(src).toContain('CommandLine.arguments.count == (thorough || small || photo ? 3 : 2)');
  expect(src).toContain('thorough ? min(document.pageCount, 5) : min(document.pageCount, 2)');
  expect(src).toContain('let scales = thorough ? [1, 2] : [1]');
  expect(src).toContain('CGSize(width: 1600 * scale, height: 2200 * scale)');
  expect(src).toContain('min(limit.width / width, limit.height / height)');
  expect(src).not.toMatch(/import AppKit|\.thumbnail\(of/); // both ask the window server, which the lock-in refuses
  expect(src).toContain('ThumbnailMaxPixelSize:side');
  expect(src).toContain('upright(2200 * scale)');
  expect(src.match(/if scale == 1 \|\| ink\(read\) > ink\(text\) \{ text = read \}/g)).toHaveLength(2); // the larger size alone can miss text that the normal size reads
  expect(src).toContain(
    'recognitionLanguages = ["de-DE", "en-US"]\n if thorough { request.recognitionLanguages += ["it-IT", "fr-FR"]',
  );
  expect(src).toContain('layer.count >= minTextLayer, !thorough');
  expect(src.match(/25 \* 1024 \* 1024/g)).toHaveLength(1);
  expect(src.indexOf('120_000_000')).toBeLessThan(src.indexOf('CGImageSourceCreateThumbnailAtIndex(')); // both guards run in both modes
  // --picture: small, and after the guards for a locked document, its size and the size of the image
  expect(src).toContain('let smallSize = 720');
  const small = [...src.matchAll(/if small \{ try writePNG/g)].map(m => m.index);
  expect(small).toHaveLength(2);
  expect(src.indexOf('Step("too_large")')).toBeLessThan(small[0]!);
  expect(src.indexOf('Step("locked")')).toBeLessThan(small[0]!);
  expect(src.indexOf('120_000_000')).toBeLessThan(small[1]!);
  // --photo: after the same guards, every page, what is on a sheet and not around it, and on the processor (the graphics chip needs a system service that the lock-in refuses)
  const photo = src.indexOf('  if photo {');
  expect(src.indexOf('Step("too_large")')).toBeLessThan(photo);
  expect(src.indexOf('Step("locked")')).toBeLessThan(photo);
  expect(src.indexOf('120_000_000')).toBeLessThan(src.indexOf('try isPhoto(upright)'));
  expect(src).toContain('(hint, subject) = (max(hint, inside.hint), min(subject, inside.subject))');
  expect(src).toContain('for i in 0..<document.pageCount where yes {');
  expect(src.match(/guard subject >= 0\.4, hint < 0\.2 else \{ return false \}/g)).toHaveLength(2);
  expect(src).toContain('if case .cpu = device { request.setComputeDevice(device, for: .main) }');
  expect(src).toContain('request.revision = VNClassifyImageRequestRevision2');
});
