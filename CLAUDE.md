# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

cloudtidy sorts documents from an iCloud Drive `_Inbox` into a fixed folder taxonomy. Bun + strict TypeScript does the orchestration; two small Swift helpers do on-device classification (Apple Foundation Models) and OCR. No cloud or model-server fallback, no runtime network access, no packages to install at run time (the finished page in `web/dist` contains its own).

## Commands

```sh
bun install --frozen-lockfile
bun run typecheck                    # tsc --noEmit over src/ and test/, then over the page in web/
bun run lint                         # Biome: formatting and lint; `bun run format` fixes what it can
bun test                             # whole suite, about 10 s, needs neither the Swift helpers nor a model
bun test test/rules.test.ts          # one file
bun test -t 'tiebreak'               # by test name
bun run build:helpers                # Swift -> bin/classify, bin/ocr (Apple silicon, macOS 26+ SDK; bin/ is gitignored)
bun run build:page                   # web/ -> web/dist (committed; CI compares), needed after every change in web/
bun run dev:site                     # product page in site/ on port 3200; build:site writes site/out (not committed)
bun run eval:fixtures                # synthetic documents through the REAL model; exit 1 = unsafe output or successful injection, 2 = some documents not evaluated
./cloudtidy <command>                # the CLI; `help` lists everything
```

CI (`.github/workflows/ci.yml`): typecheck, lint and tests on Linux with the oldest supported and the current Bun, tests and helper build on macOS. Code and tests must work on both platforms. The launcher `cloudtidy` starts Bun with `--no-env-file --config=<repo>/bunfig.toml`, because Bun would otherwise load both files from the current folder.

### Running the CLI without touching real files

**Settings** (`settings.ts`, `docs/configuration.md`) are layered: `config/default.config.json`, presets, `~/.config/cloudtidy/config.json`, the `.env` next to it, variables of the terminal. A config whose `routes` is a list is complete and gets nothing added. Tests and `eval:fixtures` use `fixtures/config.json` (defaults, preset `austria`, a few own rules), never the settings of whoever runs them.

The defaults point at the user's real iCloud Drive and `~/Library/Application Support/cloudtidy`. Even `preview` reads those files and writes lock/cache/status there, and `doctor` creates a temporary probe folder in the real `_Inbox`. Use the demo to try things out:

```sh
./cloudtidy demo                 # 33 sample documents in .demo/ of the checkout (gitignored), with their own config and state
./cloudtidy preview --demo       # every command takes --demo; variables of the terminal are ignored then
./cloudtidy demo --reset         # start over; files that are no copies of demo documents stay
```

`demo/expected.json` has the folder for each document. `bun demo/make.ts` makes the invented ones again; the four from the internet are listed in `demo/SOURCES.md`, and a new one needs a licence that allows it. For other documents or settings use a config of your own with `root`, `stateDir`, `logDir` and `allowNonICloudRoot`.

`auto on|off|restart` always act on the real `~/Library/LaunchAgents`, whatever `--config` says; use `auto --print` to inspect the plist. In tests `realExec` refuses to change anything through `launchctl`.

## Architecture

**Commands.** `cli.ts` only reads the global options, translates the names before 1.0 (`renamed()`) and starts one file of `src/commands/`. Output goes through `ui.ts` (`out` for one line, `text` for several, `err`, `json`, `yesNo`; `say()` for a command to copy), a run is shown by `view.ts`, and `reasons.ts` turns every reason code into a sentence, so a new code needs an entry there. Exit codes: 0 fine, 1 failed (`Error`), 2 wrong usage (`UsageError`), 3 another run is active (`BusyError`). `run --daemon` is what the LaunchAgent starts; its log is written by `report.ts`.

**Web app.** `open` starts `src/web/server.ts` (127.0.0.1, random port), which calls `runOnce()` and `putBack()` like the commands do; `api.ts` holds the types both sides share. The page is `web/`: a static export of Next.js with shadcn/ui parts only (the owner's wish: add missing parts with `shadcn`, no design of your own), a Bun workspace whose packages nobody needs to use cloudtidy. The server delivers the files of `web/dist` and nothing else. `lib/store.ts` holds what the page knows and does, `lib/rows.ts` the pure functions, both without React, so `test/page.test.ts` runs them against `startApp`. A preview and a sort answer with one JSON object per line (`RunLine`). The page may only send ids of the current plan. A look into a file (`src/peek.ts`, call `peek`) works for every file by its id, also while the preview is still reading and after a sort (`places` in `server.ts`); it answers with a PNG from the helper, the first lines of the text, or a sentence why there is neither, and never fails. On the page one hover card serves all names (`file-peek.tsx`). The address with its token must never be an argument of a program (`browse()`), and `open` calls `shieldHelpers()`, so that a Ctrl-C does not kill the helper at work, which would look like a verdict on its document. Every call needs the key of the tab, the exact `Host` and `Origin`, POST and JSON; there is no cookie, because cookies are not separated by port. The CSP allows the inline scripts of Next.js by their hash, computed at start, and no inline styles: React sets `style` through the CSSOM, which is fine in the browser but not in prerendered HTML, so `app/page.tsx` renders only on the client. Parts that write a `<style>` (chart, sonner, scroll-area, select) do not work. Nothing goes in as HTML (`dangerouslySetInnerHTML`). The preview has three views of the same groups: `folder-cards.tsx`, `flow-view.tsx` (the diagram; lines are own SVG in the `--chart-*` colours, measured and lit up directly in the page, not through React) and `file-list.tsx`. `test/web.test.ts` covers the server; try the page itself in a browser with `open --demo`.

**Product page.** `site/` is a third workspace, a static export for the public, and shares nothing with `web/`. Its look follows a template the owner chose, but texts, pictures, icons and drawings are cloudtidy's own and must stay so, because the repository is public under MIT. Every claim on it must be true in the code and the docs, and screenshots show only the practice documents. Parts are visible without scripts and with reduced motion (`app/globals.css`), so hide something for an effect only there. Like the page of `open` it is light or dark as the device is set, without a switch: use the colour tokens of `app/globals.css`, and give a new picture a second file for dark (`lib/pictures.ts`).

`sort` is two passes: `runOnce({ apply: false })`, show, ask (the lock is free meanwhile), then `runOnce({ apply: true, only: shown(items) })`. The second one may move only what was shown, to the same place (`place()` checks it with `was`): anything else becomes `skipped`. It takes no time because the first one filled the cache.

One pass (`runOnce` in `run.ts`, used by `preview`, `sort` and the LaunchAgent):

1. `ingest.ts` lists direct children of `_Inbox` and applies one shared stability debounce.
2. `engine.ts` `plan()` hashes each file and calls `analyze()`: `lookUp()` (held or cached?) or `judge()` (`extract.ts` text → `classifier.ts` route → `naming.ts` target name), then `settle()`. `plan()` also owns the time budget, the `Breaker` for a failing model, and the retry/expiry logic (`pending.ts`).
3. `place()` decides the destination for preview and `--apply` alike. A preview asks `mover.ts` `findTarget()`, which can only look; `--apply` asks `moveNoClobber()`, which starts with the same search and journals through `history.ts`. Keep it one path, so that a preview shows what `--apply` does (`R19`); `promised` holds the names a preview has already given away in the same run.

`docs/how-it-works.md` has both diagrams (architecture, one file) as Mermaid; update them when a step changes.

`explain <file>` and `dev eval` call `analyze()` directly, without cache, pending state or moves.

**Two tiers.** Tier 1 is whole-word regexes per route from the config, tested against the file name and the text separately. Exactly one matching route is final: the model can never change it, only supply a missing date/sender (`lockedRoute`). On a conflict, a file name that matches exactly one route wins (`rule_match_filename`). Everything else goes to the model. If the model picks a route that has an `evidence` list, the document must match it, otherwise the file goes to review. Evidence never triggers Tier 1.

**Open verdicts.** The table `OPEN` in `engine.ts` lists every verdict on the content that names no folder, and what may still happen: a second look (`again`), the folder for pictures (`picture`), or only a hint. A reason that is not in it means review, so a new model reason needs a row.

**Second pass.** Before a "could not tell" answer becomes review, `secondPass()` in `engine.ts` tries the thorough OCR and a title and asks the model once more. It is off when a test replaces `extract` or `model`, unless the test passes `thorough` / `title` as well.

**Learning.** `settle()` first asks `resembles()` in `engine.ts`: `examples.ts` keeps word statistics of the sorted files, `learn.ts` decides whether the file continues a numbered series or resembles a sorted file. The result only sets `Analysis.suggest`, a hint in the output and the journal (`…:fits:<route>`); the file still goes to review, and an image with a hint stays there instead of becoming a picture. Keep it that way (`R17-27`, `R18`): neither word counts nor name lists can tell a shared frame (letterhead, disclaimer, form, `Anmeldung 3`) from a shared topic. Files that must not teach (`doubtful`, `silent`, `unread`) stay in the list because they have to be able to object. The cache remembers the hint next to the review verdict, and only for the same set of examples. Do not loosen `LIMITS` on the strength of the self-test alone: sorted files are often near copies of each other, so also check with `test/letters.ts` and new documents. Raise `FEATURES_VERSION` when `features()` changes.

**Every file ends in one of three states**, and most of the subtle code is about not mixing them up:
- *Definite route* → moved to the route's folder. An image that rules, model and second pass could not place gets the `pictures` route (`05_Pictures`, reason `picture:<why>`) unless something points to a document: `looksLikeDocument()`, a verdict without `picture` in `OPEN`, or a hint from the sorted files. A PDF gets it only if `isPhoto()` (`ocr --photo`) says yes, because an unreadable scan has no words either. The same look overrules a folder that only the model named (`looks_like_photo`), because the words can be on a sign in the photo; rules stay final. Its numbers are measured (`docs/development.md`), so do not loosen them for one file. `settle()` decides this last, also for cached verdicts (the cache holds the review verdict plus `picture: true`), and the model is never offered that route.
- *Review* → `_Inbox/Needs_Review` with a specific reason code (`model_refusal`, `extraction_failed:ocr:pdf_open`, `folder_missing:…`). Reasons are never collapsed into a generic one.
- *Transient/pending* → stays in `_Inbox` with backoff (model unavailable, busy, timeout, helper not built). It only becomes review (`deferred_too_long:…`) after `maxDeferHours` of apply-mode attempts plus a failed final attempt. Dry runs never advance that clock.

**Lock-in.** `lockIn()` in `process.ts` runs our own helpers and `textutil` under `helpers/sandbox.sb` (macOS): no network, no writes except `~/Library/Caches/<helper>`, no other programs, no terminal, one readable document, and only the system services listed there. A refused service gives no error, only missing or slightly different text, so run `bun scripts/lock-in.ts <scans and photos>` after a change to a helper or the profile: it compares the results with and without the lock-in and names the missing service. Rather change the helper than allow a powerful service (`ocr` draws PDF pages itself, because `PDFPage.thumbnail()` needs the window server). Also test with real scans and with a helper that never ran before (`~/Library/Caches/ocr` missing: macOS prepares the text recognition once, about half a minute). Fake helpers in tests run without it.

**Helper protocol** (`docs/protocol.md`, v2): one process per request, JSON on stdin/stdout, a fixed error token on stderr, exit codes that separate transient (2, 4) from definite (1, 3) failures. The version, limits (2,400 characters of text, 32 routes, 240-character descriptions) and tokens exist in both `helpers/classify.swift` and `src/` (`classifier.ts`, `config.ts`), so change both sides and the doc together.

**State** (`state.ts`, `pending.ts`, `history.ts`) lives in `stateDir`. State files are untrusted input: `EntryStore` (cache, pending, held) validates entries one by one, and its map is null-prototype because file names are keys.

## Invariants

- Nothing moves without a yes to what was shown, `--yes`, or `daemon.apply: true` for the LaunchAgent; without a terminal the answer is no. Nothing is ever deleted, overwritten or copied across volumes.
- Only `moveNoClobber()`, `undoMoves()` and `applyFolders()` rename anything of the user, always through `exclusiveRename()` (atomic, via `bun:ffi`). A move writes an fsynced `intent` before the rename and a `commit` after it. If the journal cannot be written, the move does not happen.
- `classifier` and `ocr` are no config options: only tests (`NODE_ENV=test`) may name other programs. No environment variable may start a program or turn a preview into moves.
- Only `setup` and `folders` create folders in the root, and only `folders` renames them: journaled as `folder` records, so that `deriveHistory()` can give older moves their path of today. A missing destination folder means review, because a folder created before iCloud has synced would collide as `Rechnungen 2`.
- The model's `confidence` and `doubt` are statistics (`list stats`, journal, cache) and must never decide anything: it is just as sure of many wrong answers. The helper asks for them after the route is fixed; do not move them into the first question, that changes the routes (`R20`).
- Model output is untrusted. It never supplies a path or extension; date and sender count only if found in the document text. The one name it can suggest is the title in the second pass: `titleName()` accepts only words from the document, and only for a name that `saysNothing()`. Rules never see that name.
- No document text in logs, history, errors or notifications, and no file names in notifications. Print file names through `show()` (`report.ts`; `out()` and `err()` do it for every line), helper diagnostics through `cleanDiag()` (`process.ts`).

## Pitfalls

- The decision cache is keyed by content, file name and `configFingerprint()`, which covers routes, naming, senders, `PROTOCOL_VERSION`, `DECISION_VERSION` (`state.ts`) and the helper binaries but **not the TypeScript source**. After changing routing or naming code, raise `DECISION_VERSION`, or old decisions are replayed; use `preview --again` while trying things out. `sort --again` also releases files held after an `undo`.
- Folder names are free and must not be hard-coded: use route ids, `config.inbox`, `config.review`. They are not part of the fingerprint, because a name decides nothing.
- `validateConfig()` rejects unknown keys. A new option needs the `Config` type, `TOP_KEYS` (`ROUTE_KEYS` for a route option), validation and `config/default.config.json`, plus `configFingerprint()` if it can change a classification.
- `patterns` and `evidence` are wrapped by `wholeWord()`, so German compounds must be spelled out. Each list is limited to 16 entries of 400 characters. A new keyword can turn a former rule hit into a conflict; `explain <file>` and `dev eval <dir> --verbose` print which keywords matched where.
- Normalize to NFC before comparing file names: APFS lists them decomposed and in hash order.

## Tests

- Start from `sandbox()` in `test/helpers.ts`: a temporary iCloud-like root with the full taxonomy and isolated state. Importing that file also silences logs and notifications.
- Fake the outside world through the injectable options (`model`, `extract`, `sleep`, `now`, `clock`, `rename`, `deviceOf`), not module mocks.
- The files are named by topic (`rules`, `naming`, `moves`, …). Many tests are regression tests: IDs such as `F-08` or `R12` in names and comments are numbers of review findings before 1.0, and the comment says what was wrong. Accepted risks are in `docs/safety.md`, known gaps in `docs/development.md`.
- `fixtures/eval/` holds invented data only. Adding a fixture means updating `labels.json`, the count (41) asserted in `eval`, `evidence`, `rules` and `learn`, and the count in `docs/development.md`.

The docs are for people who use cloudtidy: `README.md` is the short start, `docs/` has one page per topic (`commands`, `configuration`, `how-it-works`, `safety`, `troubleshooting`, `development`, `protocol`). Update the page when behaviour changes, keep it short, and add a line to `CHANGELOG.md`.
