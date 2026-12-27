# Classifier protocol v2

One process per request (`bin/classify`). On macOS it runs under `sandbox-exec` (`helpers/sandbox.sb`). One UTF-8 JSON object on stdin; one JSON object on stdout followed by a newline. Diagnostics on stderr never include document content. The parent (Bun) enforces a timeout and a combined stdout/stderr size bound.

v2 replaces v1's `suggestedName` with explicit `documentDate` and `sender` fields: **the model never supplies a filename, path, command or extension.** Bun builds any new name deterministically (`YYYY-MM-DD_<Sender>-<Doctype>.<original ext>`) and only if both values can be found verbatim in the extracted text. The one exception is the [title request](#title-request): a suggestion from which Bun takes only words that occur in the text. Readers must reject any other protocol version and any response with unknown or missing keys (only the rating may be missing).

## Request

```json
{"version":2,"filename":"bill.pdf","text":"bounded extracted text","routes":[{"id":"invoices","description":"Invoices and payment requests"}]}
```

`routes` is the configured route list (`id` + `description`), so it contains every route, including routes without Tier-1 patterns such as the `admin` root (the model is the only way to reach it). The model must answer with one of these ids or `review`; Bun rejects any other id (`invalid_response`).

Optional `lockedRoute` (a route id from `routes`): a deterministic rule in Bun already chose the route, so the model is only asked for `documentDate` and `sender`. The helper then restricts the generation schema to that one route, tells the model "the route is already decided", and fails closed (exit 3) if the id is unknown or the output names any other route. Without `lockedRoute` the model picks a route (or `review`) as before.

Optional `task`: `"title"` asks for a short title instead of a route, see [Title request](#title-request). Leave it out for a classification; any other value is an invalid request (exit 3).

Limits: 32 KiB request, 2,400 characters of text (Bun slices on a code-point boundary, never through a surrogate pair), a file name of at most 640 UTF-8 bytes, 1 to 32 routes (a title request may send none), route IDs `^[a-z][a-z0-9_-]{0,31}$` (ASCII, checked scalar by scalar so `"uni\n"` is rejected), `review` is reserved, descriptions at most 240 characters.

## Response

```json
{"version":2,"route":"invoices","documentDate":"2026-10-07","sender":"Drei","needsReview":false,"confidence":100,"doubt":"none"}
```

Uncertain:

```json
{"version":2,"route":"review","documentDate":"","sender":"","needsReview":true,"confidence":0,"doubt":"too_little_text"}
```

- `route`: one of the supplied IDs or `review` (restricted by the dynamic generation schema and re-checked in the helper and again in Bun).
- `documentDate`: `YYYY-MM-DD` or `""`. A suggestion only: Bun accepts it only if the same date is written in the document text.
- `sender`: organisation name or `""`. Bun accepts it only if it appears in the document text.
- `needsReview`: true exactly when the route is `review`. The model is not asked for a separate flag: it set it on nearly every real document, also when the route was right. `needsReview:false` is not proof of correctness.
- `confidence` (integer, 0 to 100) and `doubt` (`none`, `too_little_text`, `garbled_text`, `several_routes_fit`, `no_route_fits`), both optional: the model's rating of its own answer. **For statistics only, nothing may be decided by it.** The helper asks for it in a second question in the same session, when the route is already fixed: in one form with the route it changed which route the model chose. It is left out with `lockedRoute`, when it takes longer than three seconds, and by a helper built before it. Bun drops an invalid rating and keeps the answer.

Invalid output, refusal, helper failure or unavailability produce a review proposal, never a cloud retry. Routes with `rename:false` need no valid name (there is none in v2).

## Title request

Used when the model could not place a document, to give it a descriptive name. The protocol version stays 2.

```json
{"version":2,"task":"title","filename":"","text":"bounded extracted text","routes":[]}
```

```json
{"version":2,"title":"Protokoll der Vereinssitzung"}
```

- `routes` may be empty and is not used. A helper built before this task ignores the unknown field and refuses the empty list (`invalid_request`), so it never answers with a route.
- `filename` must be present but is not shown to the model: the title has to come from the text.
- `title`: a few words, or `""` when the text does not say what the document is. A suggestion only: the model also uses words that are not in the text, so Bun has to check each word against the text before it uses it in a file name.
- Bun rejects a response with other keys, another version, or a title that is not a string or is longer than 200 characters, and treats it as no title.
- Limits, model options, tokens and exit codes are those of a classification.

## Model options

Greedy sampling (repeatable for a given model version) and a 256-token response cap. On a context-window overflow (input + output; the size depends on the system model: 4,096 tokens on macOS 26, 8,192 reported by macOS 27.2) the helper retries once with a 600-character excerpt before failing.

## `--check`

`bin/classify --check` does not generate. It prints `{"version":2,"available":true}` or `{"version":2,"available":false,"reason":"<code>"}` where `reason` is one of `device_not_eligible`, `apple_intelligence_not_enabled`, `model_not_ready`, `unknown`. Readers must ignore unknown fields.

## Failure and exit codes

On failure the helper prints nothing on stdout and writes exactly one fixed token to stderr: `classification_failed:<code>`, with `<code>` one of `context_window_exceeded`, `guardrail_violation`, `refusal`, `unsupported_language`, `assets_unavailable`, `rate_limited`, `concurrent_requests`, `timeout`, `decoding_failure`, `generation_error`, `model_unavailable`, `invalid_request`, `oversized_request`, `other`. Tokens never contain document text. A helper built with the macOS 27 SDK receives `LanguageModelError`, `SystemLanguageModel.Error`, `LanguageModelSession.Error` and `GeneratedContent.ParsingError` instead of `GenerationError`; both families map to the same tokens, and the retry and the exit code derive from the token.

| Exit | Meaning | Bun treats it as |
| --- | --- | --- |
| `0` | success | answer |
| `2` | model unavailable (`modelNotReady`, Apple Intelligence off, assets not downloaded) | **transient**: file stays in `_Inbox` as *pending*, retried later with backoff |
| `4` | `rateLimited` / `concurrentRequests` / the model's own `timeout` (macOS 27) | **transient** (same) |
| timeout / killed by signal | no answer in `timeoutMs` / helper crashed | **transient** (same) |
| `3` | invalid (including malformed JSON) or oversized request, invalid output (route outside the allowed set) | non-transient: `Needs_Review` (`model_invalid_request`) |
| `1` | refusal, guardrail, unsupported language, context overflow after the retry, decoding failure, anything else | non-transient: `Needs_Review` (specific reason, see below) |

Bun reads the stderr token and keeps the reason specific: `refusal` → `model_refusal`, `guardrail_violation` → `model_guardrail`, `unsupported_language` → `model_unsupported_language`, `context_window_exceeded` → `model_context_overflow`, `decoding_failure` → `model_invalid_output`, `invalid_request`/`oversized_request` → `model_invalid_request`; any other token or none → `model_failed`. A malformed or non-conforming answer on stdout is `invalid_response`. Transient exits map to `model_unavailable` (2), `model_busy` (4), `model_timeout`, `model_crashed`. When the file already matched a rule (`lockedRoute` was sent), a definite failure does **not** send it to review: it keeps the rule's folder and its original name, with the reason recorded as `naming_<reason>`.

Transient failures never cause a review decision by themselves: a pending file is retried (backoff 5, 10, 20, 40, then every 60 minutes) and only moves to `_Inbox/Needs_Review` with reason `deferred_too_long:<reason>` after `model.maxDeferHours` (default 24) of apply-mode attempts, at least 3 of them, and one final attempt that also fails transiently (a final call that returns exit 4 / `model_busy` counts as an attempt but leaves the file pending and keeps its backoff (it is not re-asked on every run); only after 4 x `maxDeferHours` of wall-clock time since the first apply attempt (not time spent busy) does a busy final call give `deferred_too_long:model_busy`; only timeout, unavailable and crash give `deferred_too_long:*`). Real helper calls for that file in that run and the file's own extraction (OCR/textutil) timeouts count as attempts: a file answered by the per-run circuit breaker (opened by an earlier file's transient failure) counts nothing, starts no clock and gets no longer backoff; an expired file bypasses the breaker and gets exactly one real call (no retries). Only a definite "no" (refusal, guardrail, invalid output) reviews immediately. Bun retries timeouts and exit 4 a bounded number of times within one run (`classifierRetries`) before deferring.

Guardrails may refuse sensitive documents or unsupported languages, and structured (guided) output cannot use the permissive guardrails mode. Such documents end in `_Inbox/Needs_Review` — the intended behaviour.

# OCR helper

`bin/ocr <file>` prints the text of a PDF or image on stdout, at most 6,000 characters, and nothing else. On failure it exits 1 with one fixed token on stderr, `ocr_failed:<step>[:<code>]`: the failed step and, for a system error, its domain and number, never document text or a path. Files over 25 MB (`too_large`) and images over 30,000 pixels per side or 120 million pixels (`image_size`) are refused.

`bin/ocr --thorough <file>` is the second look at a document the model was unsure about. Limits, output and tokens are the same; a helper built before the option answers `ocr_failed:usage`, which Bun treats as "nothing better found".

`bin/ocr --picture <file>` prints a PNG of the first page or the image on stdout, drawn anew and at most 720 pixels wide and high, for the page of `cloudtidy open`. No text recognition. Limits, tokens and lock-in are the same. Bun accepts only output that starts like a PNG and has at most 8 MB; anything else, also from a helper built before the option, means "no picture".

`bin/ocr --photo <file>` answers `yes` when an image, or every page of a PDF, is a photo and not a document, else `no`. Bun asks when nothing points to a document and either nobody could place the PDF or only the model named a folder. The rules for one page or image:

- A PDF page has no text layer (fewer than 30 characters). More than 20 pages are always `no`.
- Vision's picture classification recognizes a subject (at least 40 %; `art`, `frame` and other vague labels do not count) and sees hardly any sign of paper (`document`, `handwriting`, `passport`, …): less than 10 %, or less than 20 % when fewer than 40 characters can be read.
- If Vision finds a sheet in the image, the same must be true for what is on the sheet. So a letter on a table with people behind it is a letter, and a printed photo is a photo.

Only `yes` counts, so a helper built before the option changes nothing. It runs on the processor, because the graphics chip would need one more system service.

| | default | `--thorough` |
| --- | --- | --- |
| PDF pages | the first 2 | the first 5, fewer once 6,000 characters are read |
| PDF page | its text layer if that has 30 characters or more, otherwise OCR | always both; the one with more characters (white space not counted) is used |
| Size for OCR | PDF page 1600 x 2200, image 2200 pixels on the long side | both this size and twice this size (3200 x 4400, 4400 pixels); the longer text is used, because which size reads better differs from page to page |
| Languages | German, English | also Italian and French, detected automatically |
