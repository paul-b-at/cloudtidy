// Reason codes (journal, --json) as sentences for people. The terminal and the web app both use this table.
import { type Rating, rating } from './classifier';
import type { Config } from './config';
import type { RefusalReason } from './mover';

export interface Reasoned extends Rating {
  reason: string;
  detail?: string;
  outcome?: string;
}
type Say = string | ((rest: string, config: Pick<Config, 'routes' | 'inbox' | 'review'>) => string);
const folderOf = (id: string, config: Pick<Config, 'routes'>) => config.routes.find(r => r.id === id)?.folder ?? id;
/** Why something could not be read: the step after the tool in `extraction_failed:ocr:<step>`. */
const STEP: Record<string, string> = {
  locked: 'the PDF is locked with a password',
  pdf_open: 'the PDF is damaged',
  image_open: 'the picture is damaged',
  thumbnail: 'the picture is damaged',
  image_size: 'the picture is too large',
  too_large: 'the file is too large',
  output_limit: 'the document is too large',
  timeout: 'reading the file took too long',
};
/** Everything the mover can say no with; a new one does not compile without a sentence. */
const REFUSED: Record<RefusalReason, Say> = {
  folder_missing: path => `the folder ${path} does not exist`,
  exdev: 'the folder is on another disk',
  destination_unsafe: 'the folder is a link or leads out of the root folder',
  destination_unreadable: 'the folder cannot be read',
  name_exhausted: 'too many files with this name',
  source_changed: 'the file changed in the meantime',
  source_missing: 'the file is gone',
  source_unsafe: 'the file is not where it should be',
  rename_failed: 'macOS refused the move',
  rollback_failed: 'the move went wrong and could not be taken back: look for it in the folder and in "list history"',
  atomic_rename_unavailable: 'this disk cannot move files safely',
};
const SAY: Record<string, Say> = {
  ...REFUSED,
  // placed
  rule_match: 'a keyword in the document',
  rule_match_filename: 'a keyword in the file name',
  model_suggestion: 'the model recognised it',
  picture: 'a picture, not a document',
  looks_like_photo: 'it looks like a photo',
  // not clear
  model_uncertain: 'not clear what it is',
  no_match: 'not clear what it is',
  model_route_unverified: (id, c) => `the model said ${folderOf(id, c)}, but the text does not support that`,
  model_refusal: 'the model did not want to answer',
  model_guardrail: "Apple's content filter stopped the model",
  model_unsupported_language: 'the model does not know the language',
  model_context_overflow: 'too much text for the model',
  model_invalid_output: 'the model gave no usable answer',
  model_invalid_request: 'the model gave no usable answer',
  invalid_response: 'the model gave no usable answer',
  model_failed: 'the model gave no usable answer',
  empty_text: 'no text found in it',
  empty_file: 'the file is empty',
  unsupported_type: 'cloudtidy cannot read this kind of file',
  unsupported_or_large_file: 'cloudtidy cannot read this kind of file, or it is too large',
  too_large: 'the file is too large',
  extraction_failed: rest => STEP[rest.split(':')[1] ?? ''] ?? 'the file could not be read',
  unsafe_filename: 'the file name contains characters that are not safe',
  // the same twice
  duplicate_of_existing: path => `a copy of ${path}`,
  // waiting
  unstable: 'still being written or synced',
  model_unavailable: 'the model is not available right now',
  model_busy: 'the model is busy',
  model_timeout: 'the model took too long',
  model_crashed: 'the model stopped unexpectedly',
  classifier_helper_missing: 'the model helper is not built',
  ocr_helper_missing: 'the text recognition is not built',
  ocr_unavailable: 'the text recognition cannot be started',
  ocr_timeout: 'reading the text took too long',
  ocr_crashed: 'the text recognition stopped unexpectedly',
  deferred_too_long: (rest, c) => `tried for too long: ${sentence(rest, c)}`,
  // left alone, or failed
  held_after_undo: 'you put it back with undo',
  source_unreadable: 'the file cannot be read',
  identical_file_already_in_review: (_, c) => `the same file is already in ${c.inbox}/${c.review}`,
  changed_since_preview: 'something changed since the preview',
  run_aborted: 'the run stopped before its turn',
  history_or_io_error: 'the journal or the disk had a problem',
};
export const known = (code: string) => Object.hasOwn(SAY, code.split(':')[0]!);
/** One code with its parameters. An unknown one is shown as it is. */
export function sentence(code: string, config: Pick<Config, 'routes' | 'inbox' | 'review'>): string {
  const at = code.indexOf(':'),
    head = at < 0 ? code : code.slice(0, at),
    say = Object.hasOwn(SAY, head) ? SAY[head]! : code;
  return typeof say === 'string' ? say : say(at < 0 ? '' : code.slice(at + 1), config);
}
const DOUBT: Record<string, string> = {
  several_routes_fit: 'several folders fit',
  no_route_fits: 'no folder fits',
  too_little_text: 'too little text',
  garbled_text: 'garbled text',
};
export const doubtWords = (d: string) => DOUBT[d] ?? d;
/** `95 % sure, several folders fit`. Empty for a file the model has not rated. */
export function sureness(r: Rating): string {
  const { confidence, doubt } = rating(r);
  return confidence === undefined ? '' : `${confidence} % sure${doubt ? `, ${doubtWords(doubt)}` : ''}`;
}
/** Why a file goes, stays or failed. */
export function why(i: Reasoned, config: Pick<Config, 'routes' | 'inbox' | 'review'>): string {
  // for these the detail says what happened, and the reason only where the file was meant to go
  if ((i.outcome === 'error' || i.outcome === 'skipped') && i.detail && known(i.detail))
    return sentence(i.detail, config);
  const said = sentence(i.reason, config),
    sure = i.reason === 'model_suggestion' ? sureness(i) : '',
    fits = /^fits (.*)\? like (.*)$/s.exec(i.detail ?? '');
  return `${said}${sure ? ` (${sure})` : ''}${fits ? `, but it looks like the files in ${fits[1]}` : ''}`;
}
