import { lstat } from 'node:fs/promises';
import { extname } from 'node:path';
import { type Config, TESTING } from './config';
import { openPlain } from './fsx';
import { bytesLocked, cleanDiag, HelperError, helperState, runLocked } from './process';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TEXT = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.swift',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.rs',
  '.go',
  '.html',
  '.xml',
  '.yml',
  '.yaml',
  '.toml',
  '.tex',
  '.sql',
  '.sh',
]);
/** Word-processor formats converted by macOS's own `textutil` (absolute path, macOS only). */
const TEXTUTIL = new Set(['.docx', '.doc', '.rtf', '.odt']);
/** `CLOUDTIDY_TEXTUTIL` (an absolute path) only counts in tests: nobody else may name a program that reads documents. */
export const textutilPath = (): string | null => {
  const o = TESTING ? process.env.CLOUDTIDY_TEXTUTIL : undefined;
  return o?.startsWith('/') ? o : process.platform === 'darwin' ? '/usr/bin/textutil' : null;
};
/** The image types of scanners and phones; the others are mostly graphics. */
const SCAN = ['.png', '.jpg', '.jpeg', '.tiff', '.tif', '.heic'],
  IMAGE = new Set([...SCAN, '.heif', '.webp', '.gif', '.bmp', '.avif']),
  OCR = new Set(['.pdf', ...IMAGE]);
export const isImage = (filename: string) => IMAGE.has(extname(filename).toLowerCase());
/** A document rather than source code, data or the graphics of a website. */
export const isDocument = (filename: string) => {
  const e = extname(filename).toLowerCase();
  return e === '.pdf' || SCAN.includes(e) || TEXTUTIL.has(e) || e === '.txt' || e === '.md';
};
export class ExtractError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
/**
 * A helper failure becomes a review reason with a short diagnostic (`extraction_failed:ocr:pdf_open`, `…:textutil:exit:1`): allowlisted characters only, never document text.
 * What is no verdict on the document stays a HelperError (transient): a helper that could not be started, and an OCR helper that crashed or took too long (its `ocr:<cause>` diagnostic names the cause).
 * `textutil` needs no model and takes milliseconds, so a timeout there is a verdict: the document is made to keep it busy.
 */
function failed(tool: 'ocr' | 'textutil', e: unknown): never {
  if (e instanceof HelperError) {
    const down = e.message === 'helper_timeout' ? '' : /^(?:signal|spawn):(.*)$/.exec(e.diag ?? '')?.[1]; // a step code printed before a crash is still the helper's verdict
    if (tool === 'ocr' && down !== undefined)
      throw new HelperError(e.message, e.exitCode, null, false, down ? `ocr:${down}` : 'ocr');
    if (e.message === 'helper_unavailable') throw e; // could not be started: no verdict on the document
    throw new ExtractError(
      `extraction_failed:${tool}:${cleanDiag((e.diag ?? e.message.replace(/^helper_/, '')).replace(/^ocr_failed:?/, '') || 'failed', 60)}`,
    );
  }
  throw new ExtractError(`extraction_failed:${tool}:error`);
}
/** Real Word files unpack to a few MB; a small one that unpacks to gigabytes is an attack or broken. */
const MAX_UNPACKED = 200 * 1024 * 1024;
/**
 * What a zip file (.docx, .odt) says it unpacks to, in bytes; 0 for any other file. Infinity when its directory is not in order: then textutil might read
 * the file in another way than we do. The last end record has to be valid, and an earlier valid one counts too. No honest Word file under 25 MB needs zip64.
 */
export async function unpackedSize(file: string): Promise<number> {
  const h = await openPlain(file);
  try {
    const { size } = await h.stat(),
      head = Buffer.alloc(2),
      tail = Buffer.alloc(Math.min(size, 65557)); // the end record plus the longest comment
    await h.read(head, 0, 2, 0);
    if (head.toString('latin1') !== 'PK') return 0;
    await h.read(tail, 0, tail.length, size - tail.length);
    const listed = async (end: number): Promise<number | null> => {
      if (end + 22 > tail.length) return null;
      const entries = tail.readUInt16LE(end + 10),
        length = tail.readUInt32LE(end + 12),
        start = tail.readUInt32LE(end + 16);
      if (start + length > size) return null;
      const dir = Buffer.alloc(length);
      await h.read(dir, 0, length, start);
      let sum = 0,
        i = 0,
        n = 0;
      for (; i + 46 <= length && dir.readUInt32LE(i) === 0x02014b50; n++) {
        sum += dir.readUInt32LE(i + 24);
        i += 46 + dir.readUInt16LE(i + 28) + dir.readUInt16LE(i + 30) + dir.readUInt16LE(i + 32);
      }
      return i === length && n === entries ? sum : null;
    };
    const END = Buffer.from('PK\x05\x06', 'latin1');
    let at = tail.lastIndexOf(END),
      most = at < 0 ? null : await listed(at);
    if (most === null) return Number.POSITIVE_INFINITY;
    for (let tries = 0; at > 0 && tries < 50; tries++) {
      at = tail.lastIndexOf(END, at - 1);
      if (at < 0) return most;
      most = Math.max(most, (await listed(at)) ?? 0);
    }
    return at > 0 ? Number.POSITIVE_INFINITY : most;
  } finally {
    await h.close();
  }
}
const TEXT_BYTES = 16384;
/** UTF-16 (by its BOM), UTF-8, else Windows-1252 (bank CSV exports, old notes). `cut`: the bytes stop at the read limit, possibly inside a character, which is then dropped. A file with valid umlauts and a few broken bytes stays UTF-8. */
export function decodeText(b: Uint8Array, cut = false): string {
  const as = (encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252') =>
    new TextDecoder(encoding).decode(b, { stream: cut });
  if (b[0] === 0xff && b[1] === 0xfe) return as('utf-16le');
  if (b[0] === 0xfe && b[1] === 0xff) return as('utf-16be');
  const utf8 = as('utf-8');
  return utf8.includes('\ufffd') && !/[^\x00-\x7f\ufffd]/.test(utf8) ? as('windows-1252') : utf8;
}
/** Bounded text for rules (<=16 KiB of a text file, <=20,000 characters from textutil, <=6,000 from the OCR helper) and the model (further capped by the classifier). */
export async function extract(file: string, config: Config): Promise<string> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new ExtractError('unsupported_or_large_file');
  if (stat.size > MAX_FILE_BYTES) throw new ExtractError('too_large');
  const ext = extname(file).toLowerCase();
  if (TEXT.has(ext)) {
    const handle = await openPlain(file);
    try {
      const b = Buffer.alloc(TEXT_BYTES);
      const { bytesRead } = await handle.read(b, 0, b.length, 0);
      return decodeText(b.subarray(0, bytesRead), stat.size > bytesRead);
    } finally {
      await handle.close();
    }
  }
  if (TEXTUTIL.has(ext)) {
    const tool = textutilPath();
    if (!tool) throw new ExtractError('unsupported_type');
    if ((await unpackedSize(file)) > MAX_UNPACKED) throw new ExtractError('too_large');
    const args = ['-convert', 'txt', '-encoding', 'UTF-8', '-noload', '-stdout', file]; // -noload: nothing the document refers to is loaded
    try {
      return (await runLocked(tool, args, '', config.timeoutMs, 262144, file)).slice(0, 20000);
    } catch (e) {
      return failed('textutil', e);
    }
  }
  if (OCR.has(ext)) {
    // the helper takes the text layer of a PDF page where there is one, and OCRs the rest
    const st = await helperState(config.ocr);
    if (st !== 'ok') throw new HelperError('helper_missing', null, null, false, `ocr:${st}`); // build problem: the caller keeps the file pending instead of reviewing it
    try {
      return await runLocked(config.ocr, [file], '', config.timeoutMs, 262144, file);
    } catch (e) {
      return failed('ocr', e);
    }
  }
  throw new ExtractError('unsupported_type');
}
/**
 * Second look at a document the model was unsure about: `ocr --thorough` reads up to 5 pages, each at two sizes. `''` means there is nothing better than what `extract()` found
 * (another file type, no helper, a failure or timeout, or a helper built before `--thorough`, which answers `usage`). Throws only for an image whose second reading crashed, timed out or could not start:
 * "no words found" would file it as a picture, so it stays pending instead.
 */
export async function extractThorough(file: string, config: Config): Promise<string> {
  if (!OCR.has(extname(file).toLowerCase())) return '';
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return '';
    return (await runLocked(config.ocr, ['--thorough', file], '', config.timeoutMs, 262144, file)).trim();
  } catch (e) {
    if (isImage(file) && e instanceof HelperError && (e.message !== 'helper_failed' || e.exitCode === null))
      return failed('ocr', e);
    return '';
  }
}
/** Does this image, or every page of this PDF, look like a photo and not like a document? False for a damaged file and for a helper built before `--photo`; throws when the helper gave no answer. */
export async function isPhoto(file: string, config: Pick<Config, 'ocr' | 'timeoutMs'>): Promise<boolean> {
  try {
    return (await runLocked(config.ocr, ['--photo', file], '', config.timeoutMs, 64, file)).trim() === 'yes';
  } catch (e) {
    try {
      failed('ocr', e);
    } catch (f) {
      if (f instanceof HelperError) throw f; // crashed, too slow or not started: no verdict on the file
    }
    return false;
  }
}
export const hasPicture = (file: string) => OCR.has(extname(file).toLowerCase());
/** A small PNG of the first page or the image, drawn anew by the locked-in helper. Throws like extract() when there is none (damaged, locked, too large). */
export async function drawPicture(file: string, config: Pick<Config, 'ocr' | 'timeoutMs'>): Promise<Buffer> {
  const stat = await lstat(file);
  if (!hasPicture(file) || !stat.isFile()) throw new ExtractError('unsupported_type');
  if (stat.size > MAX_FILE_BYTES) throw new ExtractError('too_large');
  if (!stat.size) throw new ExtractError('empty_file');
  const st = await helperState(config.ocr);
  if (st !== 'ok') throw new HelperError('helper_missing', null, null, false, `ocr:${st}`);
  const png = await bytesLocked(config.ocr, ['--picture', file], '', config.timeoutMs, 8_000_000, file).catch(e =>
    failed('ocr', e),
  );
  if (!png.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')))
    throw new ExtractError('extraction_failed:ocr:no_png');
  return png;
}
