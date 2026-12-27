// A look into a file before it moves (`cloudtidy open`): the first page as a picture, or the first lines of its text, or why there is neither.
import type { Config } from './config';
import { ocrPending } from './engine';
import { drawPicture, ExtractError, extract, hasPicture } from './extract';
import { why } from './reasons';
import { bare } from './report';

export type Peek = { png: Buffer } | { lines: string[] } | { why: string };

const MAX_LINES = 80,
  MAX_CHARS = 4000;
/** The beginning of a text for the eye: no invisible characters, no gaps, and an end. */
export function firstLines(text: string): string[] {
  const lines: string[] = [];
  let left = MAX_CHARS;
  for (const l of text.split(/\r\n?|[\n\f\v\u2028\u2029]/)) {
    const line = bare(l.replaceAll('\t', '    ').replaceAll('\ufffc', '')).trimEnd(); // U+FFFC: where a picture was in a Word file
    if (!line && !lines.at(-1)) continue;
    lines.push(line.slice(0, left).replace(/[\ud800-\udbff]$/, '')); // no half emoji at the end
    left -= line.length + 1;
    if (left <= 0 || lines.length === MAX_LINES) break;
  }
  while (lines.at(-1) === '') lines.pop();
  return lines;
}
/** Never throws: a file that cannot be shown is an answer too. The text goes to the page and nowhere else. */
export async function peek(file: string, config: Config): Promise<Peek> {
  try {
    if (hasPicture(file)) return { png: await drawPicture(file, config) };
    const text = await extract(file, config),
      lines = firstLines(text);
    return lines.length ? { lines } : { why: why({ reason: text ? 'empty_text' : 'empty_file' }, config) };
  } catch (e) {
    const gone = (e as NodeJS.ErrnoException).code === 'ENOENT',
      reason = e instanceof ExtractError ? e.reason : gone ? 'source_missing' : ocrPending(e);
    return { why: why({ reason: reason ?? 'extraction_failed:peek' }, config) };
  }
}
