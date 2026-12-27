import { type Rating, rating } from './classifier';
import type { Item } from './engine';
import { ACCESS_HINT } from './paths';
import type { RunReport } from './run';

/** File names are untrusted: never echo raw control / bidi / invisible characters to a terminal or log (terminal escape injection, spoofing). */
const UNPRINTABLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;
export const show = (s: string) => s.replace(UNPRINTABLE, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
/** Without them, for the text of a document: there they hide nothing that matters, and an escape in the middle of a word only disturbs. */
export const bare = (s: string) => s.replace(UNPRINTABLE, '');
/** The same for JSON, in JSON's own spelling, so that it stays valid. */
export const showJson = (x: unknown) =>
  JSON.stringify(x, null, 2).replace(UNPRINTABLE, c =>
    c === '\n'
      ? c
      : c
          .split('')
          .map(u => `\\u${u.charCodeAt(0).toString(16).padStart(4, '0')}`)
          .join(''),
  );
export const INBOX_UNREADABLE = `The inbox is not readable. Check the path and iCloud sync; if macOS refuses the access: ${ACCESS_HINT}.`;
const HELD = 'held_after_undo';
export const isHeld = (i: Item) => i.detail === HELD;
const HELD_HINT = 'sort them too with: cloudtidy sort --again';
/** Skip reasons that are normal housekeeping (silent in the one-line no-op report); everything else is a file that can never be sorted and must not hide. */
const BENIGN_SKIPS = new Set(['dotfile', 'icloud_placeholder', 'partial_download', 'directory']);
export const stuckSkips = (skipped: RunReport['skipped']) => {
  const by = new Map<string, number>();
  for (const s of skipped) if (!BENIGN_SKIPS.has(s.reason)) by.set(s.reason, (by.get(s.reason) ?? 0) + 1);
  return { n: [...by.values()].reduce((a, b) => a + b, 0), reasons: [...by.keys()] };
};
/** `, model 85 % sure (several_routes_fit)`; empty for a file the model has not rated. */
export const sure = (r: Rating) => {
  const { confidence, doubt } = rating(r);
  return confidence === undefined ? '' : `, model ${confidence} % sure${doubt ? ` (${doubt})` : ''}`;
};
export const itemLines = (items: Item[]) =>
  items.map(i =>
    show(
      `${(i.outcome === 'planned' && i.action === 'review' ? 'review' : i.outcome).padEnd(9)} ${i.file}  →  ${i.destination}   [${i.tier}${i.cached ? ', cached' : ''}: ${i.reason}${i.renamed ? ', renamed' : ''}${sure(i)}${i.detail ? `, ${i.detail}` : ''}]`,
    ),
  );
/** Skipped entries: nothing is listed without `--verbose`; they are only counted (folders, dotfiles, iCloud placeholders, partial downloads, ...), grouped by reason. */
export function skippedLines(skipped: RunReport['skipped'], verbose: boolean): string[] {
  if (verbose) return skipped.map(s => show(`skipped   ${s.name}  (${s.reason})`));
  if (!skipped.length) return [];
  const by = new Map<string, number>();
  for (const s of skipped) by.set(s.reason, (by.get(s.reason) ?? 0) + 1);
  return [
    `skipped   ${[...by].map(([r, n]) => `${n} ${r === 'directory' ? (n === 1 ? 'folder' : 'folders') : r}`).join(', ')} (never touched; --verbose lists them)`,
  ];
}
export const budgetLine = (b: NonNullable<RunReport['budget']>) =>
  `time budget reached after ${b.elapsedSeconds}s: ${b.left} file(s) left for the next run`;
/** What `run` prints. A run with nothing to sort is exactly one line, whatever else is in `_Inbox` (dotfiles, placeholders, partial downloads, held files). */
export function renderReport(r: RunReport, apply: boolean, verbose = false): { out: string[]; err: string[] } {
  if (r.locked) return { out: ['Another cloudtidy run holds the lock; nothing done.'], err: [] };
  if (!r.inboxReadable) return { out: [], err: [INBOX_UNREADABLE] };
  const model = r.model ? (r.model.available ? 'model available' : `model UNAVAILABLE: ${r.model.reason}`) : '';
  const head = `${apply ? 'APPLY' : 'DRY-RUN'} ${r.runId}`;
  const held = r.items.filter(isHeld),
    shown = verbose ? r.items : r.items.filter(i => !isHeld(i));
  const stuck = stuckSkips(r.skipped),
    heldLine = `${held.length} file(s) held after an undo, left in place (${HELD_HINT})`;
  if (!verbose && !shown.length && !r.recovered.recovered && !r.recovered.aborted && !r.budget)
    return {
      out: [
        `${head}: nothing to sort${model ? ` (${model})` : ''}${held.length ? `; ${heldLine}` : ''}${stuck.n ? `; ${stuck.n} file(s) can't be handled (${stuck.reasons.join(', ')}); --verbose lists them` : ''}`,
      ],
      err: [],
    };
  const out = [`${head}${model ? `   ${model}` : ''}`, ...itemLines(shown)];
  if (!verbose && held.length) out.push(heldLine);
  out.push(...skippedLines(r.skipped, verbose));
  for (const [reason, what] of [
    [/^ocr_(?:helper_missing|unavailable)/, 'OCR helper (bin/ocr)'],
    [/^classifier_helper_missing/, 'classifier helper (bin/classify)'],
  ] as const)
    if (r.items.some(i => reason.test(i.reason)))
      out.push(
        `⚠ ${what} is missing or cannot be started: affected files stay pending (not reviewed). Build it with: cloudtidy setup`,
      );
  if (r.recovered.recovered || r.recovered.aborted)
    out.push(
      `journal: ${r.recovered.recovered} interrupted move(s) recovered, ${r.recovered.aborted} aborted (see "cloudtidy list history")`,
    );
  if (r.budget) out.push(budgetLine(r.budget));
  out.push(
    `counts: ${Object.entries(r.counts)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}${apply ? '' : '\nNo files were changed. Let it sort by itself with: cloudtidy auto on'}`,
  );
  return { out, err: [] };
}
