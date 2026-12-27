import { basename, extname, join, relative, sep } from 'node:path';
import {
  type ClassifyDeps,
  callHelper,
  callTitle,
  classify,
  type Decision,
  explainRules,
  formatRuleTrace,
  modelFailure,
  type Rating,
  type RuleTrace,
  rating,
  review,
  type Tier,
  type TitleCall,
  wantsNaming,
} from './classifier';
import { type Config, type Route, safeName } from './config';
import type { Learner } from './examples';
import {
  ExtractError,
  extractThorough,
  hasPicture,
  isImage,
  isPhoto,
  MAX_FILE_BYTES,
  extract as realExtract,
} from './extract';
import { type Fingerprint, fingerprint, type RenameOptions, sameFingerprint, sha256File } from './fsx';
import { makeJournal, type Outcome } from './history';
import { findTarget, moveNoClobber, withCounter } from './mover';
import { saysNothing, targetName, titleName } from './naming';
import type { Layout, SourceKind } from './paths';
import { BUSY_CAP, MIN_APPLY_ATTEMPTS, type PendingEntry, type PendingStore } from './pending';
import { cleanDiag, HelperError, helperState } from './process';
import type { DecisionCache, HeldStore, LearnedMemo } from './state';

export interface Analysis extends Rating {
  /** Only with `deps.trace`: which routes matched in the file name vs the text (keywords sanitized), for local CLI output. */
  rules?: string;
  matches?: RuleTrace['matches'];
  route: Route | null;
  tier: Tier;
  needsReview: boolean;
  reason: string;
  /** The model was unavailable/busy/timed out: the file stays in `_Inbox` as pending and is retried later. */
  transient: boolean;
  name: string;
  renamed: boolean;
  cached: boolean;
  held: boolean;
  detail?: string;
  /** Why a file that was supposed to be renamed kept its name (e.g. `naming_sender_unverified`, `naming_model_refusal`). */
  note?: string;
  /** The already sorted file that `suggest` is based on. */
  like?: string;
  /** Goes to review, but resembles a file in this folder: a hint for the person who sorts it. */
  suggest?: Route;
  routeMs?: number;
  namingMs?: number;
  modelCalls?: number;
}
/** `thorough` and `title` serve the second pass. Left out, they are the real helpers, unless `extract` or `model` is replaced: then there is no second pass; null switches them off. */
export interface AnalyzeDeps extends ClassifyDeps {
  /** The sorted folders (examples.ts); left out or null: nothing is learned. */ learner?:
    | (() => Promise<Learner | null>)
    | null;
  thorough?: ((file: string, config: Config) => Promise<string>) | null;
  title?: TitleCall | null;
  /** Does this image or PDF look like a photo? Left out, it is the real helper, unless `extract` is replaced. */
  photo?: ((file: string, config: Config) => Promise<boolean>) | null;
  cache?: DecisionCache | null;
  held?: HeldStore | null;
  extract?: (
    file: string,
    config: Config,
  ) => Promise<string> /** Diagnostics for local CLI output (`classify <file>`, `eval --verbose`): attach the Tier-1 keyword trace. Never persisted. */;
  trace?: boolean;
}
const reviewAnalysis = (name: string, reason: string): Analysis => ({
  route: null,
  tier: 'none',
  needsReview: true,
  reason,
  transient: false,
  name,
  renamed: false,
  cached: false,
  held: false,
});
/** Failures of the OCR helper itself, marked by extract() with an `ocr` diagnostic. They say nothing about the document: the file stays pending like after the same classifier failure. */
const OCR_DOWN: Record<string, string> = {
  helper_missing: 'ocr_helper_missing',
  helper_unavailable: 'ocr_unavailable',
  helper_failed: 'ocr_crashed',
  helper_timeout: 'ocr_timeout',
};
/** `ocr_helper_missing`, `ocr_unavailable:EACCES` (cannot be started), `ocr_crashed:SIGKILL`, `ocr_timeout`; null: not such a failure. */
export function ocrPending(e: unknown): string | null {
  if (!(e instanceof HelperError) || !Object.hasOwn(OCR_DOWN, e.message) || !/^ocr(?::|$)/.test(e.diag ?? ''))
    return null;
  const cause = cleanDiag(e.diag!.slice(4), 40);
  return `${OCR_DOWN[e.message]}${cause && cause !== 'missing' ? `:${cause}` : ''}`;
}
const titleCall = (deps: Pick<AnalyzeDeps, 'title' | 'model'>): TitleCall | null =>
  deps.title !== undefined ? deps.title : deps.model ? null : callTitle;
/**
 * The verdicts on the content that name no folder, and what may still happen to such a file. All of them may get a hint from the sorted files.
 * `again`: "could not tell", so a second look is worth it; the others would only be repeated. `picture`: an image or a scan with this verdict may be just a picture. Not when the model did name a folder
 * (then it has to look like a photo first: `looks_like_photo`), when there was too much text, or when the request failed and says nothing about the image.
 * Every other reason (locked, broken, unknown type, unsafe name) means review.
 */
export const OPEN = new Map<string, { again?: boolean; picture?: boolean }>([
  ['model_uncertain', { again: true, picture: true }],
  ['empty_text', { again: true, picture: true }],
  ['model_route_unverified', { again: true }],
  ['model_refusal', { picture: true }],
  ['model_guardrail', { picture: true }],
  ['model_unsupported_language', { picture: true }],
  ['model_invalid_output', { picture: true }],
  ['invalid_response', { picture: true }],
  ['looks_like_photo', { picture: true }],
  ['model_context_overflow', {}],
  ['model_invalid_request', {}],
  ['model_failed', {}],
]);
const openVerdict = (v: { needsReview: boolean; transient: boolean; reason: string }) =>
  v.needsReview && !v.transient ? OPEN.get(v.reason.split(':')[0]!) : undefined;
/** The thorough OCR counts only when it read clearly more: a few extra characters are the same misread scan again. */
const MORE_TEXT = 1.5;
/** The text to decide on: the thorough OCR's when it read clearly more. */
async function betterText(text: string, file: string, config: Config, deps: AnalyzeDeps): Promise<string> {
  const thorough = deps.thorough !== undefined ? deps.thorough : deps.extract ? null : extractThorough,
    more = thorough ? await thorough(file, config) : '';
  return more.trim().length > text.trim().length * MORE_TEXT ? more : text;
}
interface Pass {
  d: Decision;
  text: string /** The file name from here on: the original, or one built from the document when the original says nothing. */;
  as: string;
}
/**
 * One more try before an uncertain file goes to review: read it again more thoroughly, give a file whose name says nothing (`IMG_1234`) a name from its own words, and ask again.
 * Nothing new to go on: the first answer stands and nothing is asked. The rules still see the ORIGINAL name, so a name the model suggested can never trigger a rule; only the model sees the new one.
 * A transient failure on the way leaves the file pending, like in the first pass.
 */
async function secondPass(file: string, name: string, first: Pass, config: Config, deps: AnalyzeDeps): Promise<Pass> {
  const titled = titleCall(deps),
    text = await betterText(first.text, file, config, deps);
  let as = name,
    asked = first.d.modelCalls ?? 0;
  if (titled && text.trim() && saysNothing(name)) {
    asked++;
    try {
      as = titleName(await titled(text, config), text, name) ?? name;
    } catch (e) {
      const f = modelFailure(e);
      if (f.kind === 'transient') return { d: { ...review(f.reason, true), modelCalls: asked }, text, as: name };
    } // a definite failure only means: no new name
  }
  if (text === first.text && as === name) return { ...first, d: { ...first.d, modelCalls: asked } };
  const ask = deps.model ?? callHelper,
    d = await classify(name, text, config, { ...deps, model: (_name, ...rest) => ask(as, ...rest) });
  return {
    d: { ...d, routeMs: (first.d.routeMs ?? 0) + (d.routeMs ?? 0), modelCalls: asked + (d.modelCalls ?? 0) },
    text,
    as: d.transient ? name : as,
  };
}
/** A file that could not be read. The OCR helper is missing, cannot be started, crashed or timed out, or textutil cannot be started: transient, retried with backoff and given up on only after maxDeferHours of apply runs. A definite failure is a review verdict. */
function unreadable(e: unknown): Decision {
  const ocr = ocrPending(e),
    code = (e as NodeJS.ErrnoException)?.code;
  if (ocr) return review(ocr, true);
  if (e instanceof HelperError && (e.message === 'helper_timeout' || e.message === 'helper_unavailable'))
    return review('extraction_failed', true);
  return review(
    e instanceof ExtractError
      ? e.reason
      : typeof code === 'string'
        ? `extraction_failed:${cleanDiag(code, 40)}`
        : 'extraction_failed',
  );
}
/** So many words of three or more letters are a page of text, not a picture with some writing on it. */
const PAGE_WORDS = 60;
/** A photographed or scanned document that nobody could place still needs a person. A document can also have very few words (a page of formulas), so this only finds the clear cases: a page of text, or a keyword of any rule. */
const looksLikeDocument = (name: string, text: string, config: Config) =>
  explainRules(name, text, config).matches.length > 0 || (text.match(/\p{L}{3,}/gu)?.length ?? 0) >= PAGE_WORDS;
/**
 * Just a picture? An image that nobody could place, unless something points to a document. A PDF has to look like a photo: most scans are documents, also those that nobody can read.
 * The same look decides when only the model named a folder: it knows nothing but the words, and those can be on a sign behind the people. A rule is final.
 */
async function justPicture(d: Decision, name: string, text: string, file: string, config: Config, deps: AnalyzeDeps) {
  const open = !!openVerdict(d)?.picture,
    named = d.tier === 'model' || d.reason.startsWith('model_route_unverified:');
  if (!(open || named) || looksLikeDocument(name, text, config)) return false;
  if (open && isImage(name)) return true;
  const photo = deps.photo !== undefined ? deps.photo : deps.extract ? null : isPhoto;
  return !!photo && hasPicture(name) && config.routes.some(r => r.pictures) && (await photo(file, config));
}
/** An analysis and what settle() has to know: `picture` = an image or a scanned photo without any sign of a document, `memo` = the last answer of the sorted folders, `text` = null when it comes from the cache, `thorough` = the second look has been taken. */
interface Verdict {
  a: Analysis;
  picture?: boolean;
  memo?: LearnedMemo;
  text: string | null;
  thorough: boolean;
}
/** Known already? Put back by `undo` (stays where it is), or decided before and still in the cache. A name from the state file must be the original, or a safe one with the same extension. */
function lookUp(sha256: string, name: string, config: Config, deps: AnalyzeDeps): Verdict | null {
  const known = { text: null, thorough: false };
  if (deps.held?.has(sha256, name))
    return { a: { ...reviewAnalysis(name, 'held_after_undo'), cached: true, held: true }, ...known };
  const e = deps.cache?.get(sha256, name),
    route = config.routes.find(r => r.id === e?.route) ?? null;
  if (!e || (e.route && !route) || !(e.name === name || (safeName(e.name) && extname(e.name) === extname(name))))
    return null;
  return {
    a: {
      route,
      tier: e.tier,
      needsReview: e.needsReview || !route,
      reason: e.reason,
      transient: false,
      name: e.name,
      renamed: e.renamed,
      cached: true,
      held: false,
      ...(e.note ? { note: e.note } : {}),
      ...rating(e),
    },
    picture: e.picture,
    memo: e.learned,
    ...known,
  };
}
const traced = (t: RuleTrace) => ({ rules: formatRuleTrace(t), matches: t.matches });
/** Reads the file and decides: rules, then the model, and once more with better text when they could not tell. Then the name. */
async function judge(file: string, name: string, config: Config, deps: AnalyzeDeps): Promise<Verdict> {
  let p: Pass = { d: review('unsafe_filename'), text: '', as: name },
    thorough = false,
    picture = false;
  if (safeName(name) && !name.includes('~'))
    try {
      p.text = await (deps.extract ?? realExtract)(file, config);
      p.d = await classify(name, p.text, config, deps);
      if (openVerdict(p.d)?.again) {
        thorough = true;
        p = await secondPass(file, name, p, config, deps);
      }
      picture = await justPicture(p.d, name, p.text, file, config, deps);
      // words on a sign: neither the folder nor the name the model made of them counts
      if (picture && !openVerdict(p.d)?.picture) p = { ...p, d: { ...p.d, ...review('looks_like_photo') }, as: name };
    } catch (e) {
      p = { ...p, d: unreadable(e), as: name };
    }
  const { d, text, as } = p,
    route = d.needsReview || d.transient ? null : (config.routes.find(r => r.id === d.route) ?? null);
  const named = route
    ? targetName({ filename: as, text, route, documentDate: d.documentDate, sender: d.sender }, config)
    : { name: as, renamed: false, reason: '' };
  const note = route && !named.renamed && wantsNaming(route, config) ? (d.namingReason ?? named.reason) : undefined;
  const a: Analysis = {
    route,
    tier: d.tier,
    needsReview: !d.transient && !route,
    reason: d.reason,
    transient: d.transient,
    name: named.name,
    renamed: named.name !== name,
    cached: false,
    held: false,
    routeMs: d.routeMs,
    namingMs: d.namingMs,
    modelCalls: d.modelCalls,
    ...rating(d),
    ...(note ? { note } : {}),
    ...(deps.trace && text ? traced(explainRules(name, text, config)) : {}),
  };
  return {
    a,
    text,
    thorough,
    picture,
  };
}
/** The folder whose files this one resembles, or null. Only ever a suggestion, see learnedRoute(). */
async function resembles(
  v: Verdict,
  file: string,
  name: string,
  sha256: string | null,
  config: Config,
  deps: AnalyzeDeps,
): Promise<Pick<Analysis, 'suggest' | 'like'> | null> {
  const l = await deps.learner?.();
  if (!l) return null;
  let m = v.memo?.digest === l.digest ? v.memo : null,
    text = v.text;
  if (!m) {
    // Always the best text there is, however far the first attempt came, so that a preview and a later run give the same hint.
    try {
      text ??= await (deps.extract ?? realExtract)(file, config);
      if (!v.thorough) text = await betterText(text, file, config, deps);
    } catch {
      text = null;
    } // cannot be read: no hint, and no new attempt on every run
    const f = text === null ? null : l.find(name, text),
      ruled = explainRules(name, text ?? '', config).matches; // the original name: one the model suggested must not decide
    m =
      f && (!ruled.length || ruled.some(r => r.route === f.route))
        ? { digest: l.digest, route: f.route, like: f.like }
        : { digest: l.digest, route: null }; // when rules disagree, only the folders they name make sense
    if (sha256) deps.cache?.learned(sha256, name, m);
  }
  const suggest = config.routes.find(r => r.id === m.route);
  return suggest ? { suggest, like: m.like } : null;
}
/** What becomes of a file that nobody could place: review with a suggested folder if it resembles sorted files, the folder for pictures if it is just an image, else review. Not cached as such, because a file sorted later can change it. */
async function settle(
  v: Verdict,
  file: string,
  name: string,
  sha256: string | null,
  config: Config,
  deps: AnalyzeDeps,
): Promise<Analysis> {
  if (!openVerdict(v.a)) return v.a;
  const hint = await resembles(v, file, name, sha256, config, deps);
  if (hint) return { ...v.a, ...hint };
  const route = v.picture ? config.routes.find(r => r.pictures) : undefined;
  return route ? { ...v.a, route, needsReview: false, reason: `picture:${v.a.reason}` } : v.a;
}
/** The decision about one file: known already, or read and judged; then settled. Never touches the filesystem except reading `file`. */
export async function analyze(
  file: string,
  name: string,
  sha256: string | null,
  config: Config,
  deps: AnalyzeDeps = {},
): Promise<Analysis> {
  const known = sha256 ? lookUp(sha256, name, config, deps) : null,
    v = known ?? (await judge(file, name, config, deps)),
    { a, picture } = v;
  if (sha256 && !known && !a.transient)
    deps.cache?.set(sha256, name, {
      route: a.route?.id ?? null,
      name: a.name,
      tier: a.tier,
      reason: a.reason,
      needsReview: a.needsReview,
      renamed: a.renamed,
      ...(a.note ? { note: a.note } : {}),
      ...rating(a),
      ...(picture ? { picture } : {}),
    });
  return settle(v, file, name, sha256, config, deps);
}

export type ItemOutcome = 'planned' | 'moved' | 'review' | 'duplicate' | 'pending' | 'skipped' | 'error';
export interface Item extends Rating {
  file: string;
  action: 'move' | 'review' | 'defer';
  outcome: ItemOutcome;
  route: string | null;
  tier: Tier;
  reason: string;
  /** Path relative to the iCloud root where the file goes (planned) or went (applied). */
  destination: string;
  renamed: boolean;
  cached: boolean;
  sha256: string;
  size: number;
  detail?: string;
}
export interface Planned {
  name: string;
  path: string;
  snapshot: Fingerprint;
  sha256: string;
  analysis: Analysis;
}
const rel = (...p: string[]) => p.join('/');
/** A file that stays in `_Inbox` for now. */
const stays = (
  config: Config,
  name: string,
  outcome: ItemOutcome,
  reason: string,
  detail?: string,
  more: Partial<Item> = {},
): Item => ({
  file: name,
  action: 'defer',
  outcome,
  route: null,
  tier: 'none',
  reason,
  destination: rel(config.inbox, name),
  renamed: false,
  cached: false,
  sha256: '',
  size: 0,
  ...(detail ? { detail } : {}),
  ...more,
});
/** One that has not been analyzed (still changing, empty). */
export const pendingItem = (config: Config, name: string, e: Pick<PendingEntry, 'reason' | 'detail'>): Item =>
  stays(config, name, 'pending', e.reason, e.detail);
export function plannedItem(config: Config, p: Planned): Item {
  const a = p.analysis,
    id = { sha256: p.sha256, size: p.snapshot.size };
  if (a.held) return stays(config, p.name, 'skipped', a.reason, 'held_after_undo', { ...id, cached: true });
  if (a.transient) return stays(config, p.name, 'pending', a.reason, a.detail, { ...id, tier: a.tier });
  const detail = !a.needsReview ? a.note : a.suggest && `fits ${a.suggest.folder}? like ${a.like}`;
  return {
    file: p.name,
    action: a.needsReview ? 'review' : 'move',
    outcome: 'planned',
    route: a.route?.id ?? null,
    tier: a.tier,
    reason: a.reason,
    destination: a.needsReview ? rel(config.inbox, config.review, a.name) : rel(a.route!.folder, a.name),
    renamed: a.renamed,
    cached: a.cached,
    ...id,
    ...rating(a),
    ...(detail ? { detail } : {}),
  };
}
/** `apply`: this run may move files. Only apply-mode attempts count towards the give-up rule (pending.ts); dry-runs never expire a file. */
export interface PlanDeps extends AnalyzeDeps {
  pending?: PendingStore | null;
  modelAvailable?: boolean;
  apply?: boolean /** Run time budget: checked before STARTING each file. */;
  budget?: { ms: number; elapsed: () => number };
  onEvent?: (e: RunEvent) => void;
  /** Aborted: no further file is started. */
  signal?: AbortSignal;
}
/** What a run tells while it works, for a progress line or the web app. `planned` comes before the target folder was looked at: a name may still get a number. */
export type RunEvent =
  | { type: 'reading'; file: string; done: number; total: number }
  | { type: 'planned'; item: Item; done: number; total: number }
  | { type: 'placed'; item: Item; done: number; total: number };
/** The retry/give-up schedule for a file that waits for the model or the OCR helper (see pending.ts). */
function deferDetail(config: Config, pend: PendingStore, e: PendingEntry): string {
  const next = `next try ${new Date(e.next).toISOString().slice(11, 16)}Z`;
  const n = e.applyAttempts ?? 0;
  if (e.applySince === undefined)
    return `attempt ${e.attempts}; ${next}; the ${config.model.maxDeferHours} h limit starts with the first run that applies`;
  if (e.reason === 'model_busy' && pend.expired(e, config, e.lastSeen)) {
    const capH = Math.max(
      1,
      Math.round((e.applySince + BUSY_CAP * config.model.maxDeferHours * 3_600_000 - e.lastSeen) / 3_600_000),
    );
    return `attempt ${n}; ${next}; the model was busy at the final call, so the file stays pending; it goes to Needs_Review if the model is still busy after ~${capH} h, or when another attempt fails for any other reason`;
  }
  const leftMs = e.applySince + config.model.maxDeferHours * 3_600_000 - e.lastSeen,
    more = Math.max(0, MIN_APPLY_ATTEMPTS - n);
  const when =
    leftMs > 0
      ? `after ~${Math.max(1, Math.round(leftMs / 3_600_000))} h${more ? ` and ${more} more attempt${more === 1 ? '' : 's'}` : ''}`
      : more
        ? `once ${more} more attempt${more === 1 ? ' has' : 's have'} been made (the ${config.model.maxDeferHours} h are over)`
        : 'at the next attempt';
  return `attempt ${n}; ${next}; goes to Needs_Review ${when}, only if ${e.reason.startsWith('ocr_') ? 'the OCR helper' : 'the model'} still fails then`;
}
/** A file the open breaker answered for: not asked, not counted. */
const skippedDetail = (e: PendingEntry) =>
  `model failed earlier in this run, not counted as an attempt${e.applyAttempts ? ` (${e.applyAttempts} so far)` : ''}; asked again on the next due run`;
/**
 * Per-run circuit breaker: once the model failed transiently (timeout, unavailable, busy, crashed), later files in this run are not sent to it.
 * Without it a hung helper costs (classifierRetries + 1) x timeoutMs for EVERY file, with the run lock held. The title call of the second pass shares it.
 */
class Breaker {
  private tripped: HelperError | null = null;
  /** About the current file: a real helper call was made / the open breaker answered instead of the model. */
  asked = false;
  skipped = false;
  next() {
    this.asked = this.skipped = false;
  }
  /** `always`: a real call even when the breaker is open. */
  guard<A extends unknown[], R>(call: (...args: A) => Promise<R>, always: boolean) {
    return async (...args: A): Promise<R> => {
      if (this.tripped && !always) {
        const t = this.tripped;
        this.skipped = true;
        throw new HelperError(t.message, t.exitCode, null, true, t.diag);
      }
      this.asked = true;
      return call(...args);
    };
  }
  private static readonly DOWN: Record<string, [string, number | null]> = {
    classifier_helper_missing: ['helper_unavailable', null],
    model_timeout: ['helper_timeout', null],
    model_unavailable: ['helper_unavailable', null],
    model_busy: ['helper_failed', 4],
    model_crashed: ['helper_failed', null],
  };
  /** This file really asked and already used its retries: stop asking for the rest of the run. `classifier_helper_missing:not_executable` is the same outage as `classifier_helper_missing`. */
  learn(a: Analysis) {
    const kind = a.reason.split(':')[0]!,
      down = a.transient && this.asked && !this.tripped ? Breaker.DOWN[kind] : undefined;
    if (down)
      this.tripped = new HelperError(
        ...down,
        null,
        false,
        kind !== 'classifier_helper_missing' ? null : a.reason.includes(':') ? a.reason : `${a.reason}:missing`,
      );
  }
}
/** `stuck`: files that could not be planned but are still there (changed since the debounce, unreadable), to be reported. A file that is really gone is not mentioned. */
export async function plan(
  files: { name: string; path: string; snapshot: Fingerprint }[],
  config: Config,
  deps: PlanDeps,
): Promise<{ planned: Planned[]; stuck: Item[]; left: string[] }> {
  const planned: Planned[] = [],
    stuck: Item[] = [],
    pend = deps.pending,
    breaker = new Breaker(),
    title = titleCall(deps);
  const left: string[] = [];
  let done = 0;
  const huge = (f: { snapshot: Fingerprint }) => f.snapshot.size > MAX_FILE_BYTES; // last: only their checksum is computed, and that takes long
  for (const f of [...files.filter(f => !huge(f)), ...files.filter(huge)]) {
    // Time budget: checked before a file is STARTED. Once spent, the rest is left completely untouched (no pending change, no attempt, no review): it is simply next in line.
    if (deps.signal?.aborted || (deps.budget && deps.budget.elapsed() >= deps.budget.ms)) {
      left.push(f.name);
      continue;
    }
    deps.onEvent?.({ type: 'reading', file: f.name, done: done++, total: files.length });
    let sha: string | null = null,
      code = '';
    try {
      sha = await sha256File(f.path);
    } catch (e) {
      code = (e as NodeJS.ErrnoException).code ?? 'error';
    }
    const now = await fingerprint(f.path);
    if (!now) continue;
    if (sha === null) {
      stuck.push(
        stays(
          config,
          f.name,
          'error',
          `source_unreadable:${cleanDiag(code, 40)}`,
          'the file cannot be read and stays where it is; tried again on every run',
          { size: now.size },
        ),
      );
      continue;
    }
    if (!sameFingerprint(now, f.snapshot)) {
      const e = { reason: 'unstable', detail: 'changed while this run was working; checked again on the next run' };
      stuck.push(pendingItem(config, f.name, pend?.touch(f.name, 'unstable', e.reason, { detail: e.detail }) ?? e));
      continue;
    }
    planned.push({
      ...f,
      sha256: sha,
      analysis: f.snapshot.size === 0 ? reviewAnalysis(f.name, 'empty_file') : await decide(f, sha),
    }); // empty: the grace period has already elapsed (run.ts); the entry stays until the file really moves, so a preview never restarts the clock
    deps.onEvent?.({ type: 'planned', item: plannedItem(config, planned.at(-1)!), done, total: files.length });
  }
  return { planned, stuck, left };
  /** analyze() plus the waiting list: a file that waits for the model or the OCR helper is not tried before its time, and not forever. */
  async function decide(f: { name: string; path: string }, sha256: string): Promise<Analysis> {
    const e = pend?.get(f.name),
      mine = e?.kind === 'model' && e.sha256 === sha256 ? e : undefined;
    // An expired entry is NOT a verdict by itself (dry-run runs, a closed laptop or a long outage age it without any attempt): it gets exactly ONE real helper call in this run
    // (bypassing an open breaker, no retries, so a hung helper costs at most 1 x timeoutMs per expired file) and only a transient failure of THAT call sends it to review.
    const last = !!(deps.apply && mine && pend!.expired(mine, config));
    // Waiting for the backoff: no model call. Two exceptions: the last call (but after `model_busy` it keeps its backoff, otherwise it would ask on every run), and an OCR helper that was missing and is there now.
    if (
      mine &&
      !(last && mine.reason !== 'model_busy') &&
      !pend!.due(mine, !!deps.modelAvailable) &&
      !(mine.reason.startsWith('ocr_helper_missing') && (await helperState(config.ocr)) === 'ok')
    )
      return {
        ...reviewAnalysis(f.name, mine.reason),
        needsReview: false,
        transient: true,
        detail: deferDetail(config, pend!, mine),
      };
    breaker.next();
    const a = await analyze(f.path, f.name, sha256, last ? { ...config, classifierRetries: 0 } : config, {
      ...deps,
      title: title && breaker.guard(title, last),
      model: breaker.guard(deps.model ?? callHelper, last),
    });
    breaker.learn(a);
    if (!a.transient) {
      pend?.clear(f.name);
      return a;
    }
    if (!pend) return a;
    // An attempt = a real helper call OR any other transient failure that is the file's own (an OCR timeout): it backs off and may expire. The breaker's answer is none: no attempt, no backoff growth, asked again on the next due run.
    const ent = pend.touch(f.name, 'model', a.reason, { sha256, attempt: !breaker.skipped, apply: !!deps.apply });
    if (breaker.skipped) return { ...a, detail: skippedDetail(ent) };
    return last && (a.reason !== 'model_busy' || pend.hardExpired(ent, config))
      ? reviewAnalysis(f.name, `deferred_too_long:${a.reason}`)
      : { ...a, detail: deferDetail(config, pend, ent) }; // `model_busy` on the final call says nothing about the file: it counts as an attempt but stays pending (until BUSY_CAP x maxDeferHours)
  }
}
/** What a preview showed for one file. */
export interface Shown {
  sha256: string;
  destination: string;
}
/** The place that was shown? Only the number in `Invoice (2).pdf` may differ: it depends on which other files go along. */
function isShown(dir: string, name: string, destination: string): boolean {
  const at = destination.lastIndexOf('/'),
    nfc = (s: string) => s.normalize('NFC'),
    base = nfc(destination.slice(at + 1)),
    n = /.* \((\d+)\)/.exec(base)?.[1];
  return (
    nfc(destination.slice(0, at)) === nfc(dir) &&
    (base === nfc(name) || (!!n && base === nfc(withCounter(name, Number(n)))))
  );
}
export interface PlaceCtx {
  /** For a preview, see MoveRequest. */ promised?: Map<string, string>;
  layout: Layout;
  config: Config;
  kind: SourceKind;
  runId: string;
  mode: 'run' | 'sweep';
  historyFile: string;
  rename?: RenameOptions;
  deviceOf?: (dir: string) => Promise<number>;
}
/**
 * Puts one planned file where it belongs, or into Needs_Review when that is not possible. Preview and `--apply` take this one path: a preview asks findTarget(), which can only look;
 * `--apply` asks moveNoClobber(), which journals every move write-ahead (intent before the rename, commit after it).
 * With `was`, a file goes only where a preview showed it: with another content or another place it stays (`changed_since_preview`).
 */
export async function place(ctx: PlaceCtx, p: Planned, apply: boolean, was?: Shown): Promise<Item> {
  const base = plannedItem(ctx.config, p),
    a = p.analysis;
  if (base.outcome !== 'planned') return base;
  const changed: Item = {
    ...base,
    action: 'defer',
    outcome: 'skipped',
    renamed: false,
    detail: 'changed_since_preview',
  };
  if (was && was.sha256 !== p.sha256) return changed;
  const go = async (destDir: string, name: string, outcome: Outcome, reason: string) => {
    const req = {
        layout: ctx.layout,
        config: ctx.config,
        kind: ctx.kind,
        src: p.path,
        snapshot: p.snapshot,
        sha256: p.sha256,
        destDir,
        name,
        deviceOf: ctx.deviceOf,
      },
      extra = outcome === 'moved' ? a.note : outcome === 'review' && a.suggest ? `fits:${a.suggest.id}` : undefined;
    if (was && !isShown(relative(ctx.layout.root, destDir).split(sep).join('/'), name, was.destination)) {
      const t = await findTarget(req); // not the place that was shown, so only look: perhaps it leads there, like a copy that goes to review
      return 'to' in t ? { kind: 'changed' as const } : t;
    }
    return apply
      ? moveNoClobber({
          ...req,
          rename: ctx.rename,
          journal: makeJournal(ctx.historyFile, {
            runId: ctx.runId,
            mode: ctx.mode,
            source: p.path,
            sha256: p.sha256,
            size: p.snapshot.size,
            ino: p.snapshot.ino,
            route: a.route?.id ?? null,
            tier: a.tier,
            ...rating(a),
            outcome,
            reason: extra ? `${reason}:${extra}` : reason,
            renamed: (outcome === 'moved' || a.needsReview) && a.renamed,
          }),
        })
      : findTarget({ ...req, promised: ctx.promised });
  };
  const failed = (reason: string): ItemOutcome =>
    reason === 'source_changed' || reason === 'source_missing' ? 'skipped' : 'error';
  const toReview = async (
    reason: string,
    outcome: 'review' | 'duplicate',
    name: string,
    detail = base.detail,
  ): Promise<Item> => {
    const r = await go(ctx.layout.review, name, outcome, reason),
      item: Item = { ...base, action: 'review', reason };
    if ('to' in r)
      return {
        ...item,
        outcome: apply ? outcome : 'planned',
        renamed: name !== p.name,
        destination: rel(ctx.config.inbox, ctx.config.review, basename(r.to)),
        ...(detail ? { detail } : {}),
      };
    if (r.kind === 'changed') return changed;
    if (r.kind === 'duplicate') return { ...item, outcome: 'skipped', detail: 'identical_file_already_in_review' };
    return {
      ...item,
      outcome: failed(r.reason),
      detail: r.detail ?? r.reason,
    };
  };
  if (a.needsReview) return toReview(a.reason, 'review', a.name); // the original name, unless the second look replaced one that said nothing
  const r = await go(join(ctx.layout.root, ...a.route!.folder.split('/')), a.name, 'moved', a.reason);
  if ('to' in r)
    return { ...base, outcome: apply ? 'moved' : 'planned', destination: rel(a.route!.folder, basename(r.to)) };
  if (r.kind === 'changed') return changed;
  if (r.kind === 'duplicate') {
    const existing = relative(ctx.layout.root, r.existing).split(sep).join('/');
    return toReview(`duplicate_of_existing:${existing}`, 'duplicate', p.name, `same content as ${existing}`);
  } // names the file that is already there
  if (r.reason === 'folder_missing') return toReview(r.detail!, 'review', p.name);
  if (r.reason === 'exdev' || r.reason === 'destination_unsafe' || r.reason === 'name_exhausted')
    return toReview(r.reason, 'review', p.name);
  return r.reason === 'destination_unreadable'
    ? {
        ...base,
        outcome: 'error',
        reason: r.detail!,
        renamed: false,
        detail: `${a.route!.folder} cannot be read: the file stays where it is (the other files are not affected)`,
      }
    : { ...base, outcome: failed(r.reason), detail: r.reason };
}
