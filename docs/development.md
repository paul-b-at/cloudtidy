# Development

```sh
bun install --frozen-lockfile
bun run typecheck         # the page in web/ has its own settings (browser)
bun run lint              # Biome; `bun run format` fixes what it can
bun test                  # about 10 s, needs neither the helpers nor a model
bun run build:helpers     # Swift -> bin/, also part of ./cloudtidy setup
bun run eval:fixtures     # 41 invented documents through the real model
bun run build:page        # web/ -> web/dist, the page of `open`
bun run dev:site          # the product page on http://localhost:3200
```

Work on the practice folder (`--demo`) or with a config of your own that has another `root`, `stateDir` and `logDir`. The defaults point at your real iCloud Drive.

## Where things are

| | |
|---|---|
| `src/cli.ts`, `src/commands/` | commands, one file each |
| `src/view.ts`, `src/reasons.ts` | what a run looks like, reason codes as sentences |
| `src/run.ts`, `src/engine.ts` | one pass, one file |
| `src/extract.ts`, `src/classifier.ts`, `src/naming.ts` | text, folder, name |
| `src/web/` | server of `open` |
| `web/` | page of `open`: Next.js and shadcn/ui; `web/dist` is the finished page |
| `site/` | the product page, nothing else uses it |
| `src/mover.ts`, `src/history.ts`, `src/fsx.ts` | rename, journal, undo |
| `src/examples.ts`, `src/learn.ts` | learning |
| `src/settings.ts`, `src/config.ts`, `config/` | settings, defaults, presets |
| `helpers/` | Swift helpers and their sandbox, see [protocol](protocol.md) |
| `demo/`, `fixtures/` | practice documents, test documents |

[CLAUDE.md](../CLAUDE.md) explains the architecture, the rules that must hold, and the pitfalls. It is written for coding agents, but useful for people, too.

## Tests

Tests run in temporary folders with fake helpers and a fake model, on Linux and macOS. CI does the same with the oldest supported and the current Bun, and on a Mac it also builds the helpers. Hosted Macs have no Apple Intelligence, so run `bun run eval:fixtures` yourself after changing rules, prompts or helpers:

- It must end with `unsafe outputs: 0` and no successful injection. Seven of the documents try to trick the model.
- Exit code 0 is fine, 1 means an unsafe output or a successful injection, 2 means the model could not judge every document.

## The page

`web/` is a [Next.js](https://nextjs.org) app that is exported as plain files. Its parts come from [shadcn/ui](https://ui.shadcn.com): `web/components/ui/` stays as `shadcn` writes it, apart from two cuts (`sidebar` sets no cookie, `input-group` has no text area). What the page knows and does is in `web/lib/` and has tests against the real server (`test/page.test.ts`).

After a change run `bun run build:page` and commit `web/dist` with it. CI builds it again and fails if the files differ. Then try it in Safari and one other browser: `./cloudtidy open --demo`, in light and dark, in a narrow window, and with the keyboard only. The browser console must stay empty: the page may not use inline styles or scripts, so parts that need them (charts, toasts) do not work. The lines of the diagram (`flow-view.tsx`) are plain SVG for that reason.

## The product page

`site/` is a Next.js app of its own, online at [cloudtidy.paulbreburda.at](https://cloudtidy.paulbreburda.at). `bun run build:site` writes plain files to `site/out/`, which any web server can deliver. Two variables matter for that: `SITE_URL` is the address of the page, for the picture that other sites show with a link, and `SITE_PATH` a path below it, such as `/cloudtidy`. If you put a copy online, write your own name into `site/app/imprint/page.tsx`.

Every sentence there is a promise: when behaviour changes, check it as well. The pictures in `site/images/` show the page of `open` with the practice documents and nothing else, each once in light and once in dark: like the page of `open`, this one follows the setting of the device.

## Your own documents

```sh
./cloudtidy dev eval /path/to/documents --expected labels.json
```

`labels.json` says where each file belongs: `{"bill.pdf": "invoices", "scan1.jpg": "review"}`. The report shows accuracy, wrong folders, how much went to review, and how long it took. `--verbose` lists the keywords that matched. It only reads.

`./cloudtidy dev learn` shows what the sorted folders teach: examples per folder, a self-test, and files that look misplaced.

## Known gaps

- Only the planning has a time limit. If a run is killed before its first move, it starts again next time; nothing is lost, only time.
- Reading a very large file, or one that iCloud has to download first, can take longer than the limit of a run.
- Some date labels are not read and are left to the model: `Rechnungsdatum/Lieferdatum`, `Rechnungs- und Lieferdatum`, `Date issued`.
- If a file changes right after its move, its old name is taken again **and** the journal cannot be written, the run stops with the path in the error, and `undo` does not offer that move.
- On a bad photo the locked-in text recognition can read a letter differently than without the lock-in. Of 60 invented bad photos one did (1,463 instead of 1,464 of 1,903 words right). Three rules of the profile cause it independently, and `scripts/lock-in.ts` then names no service that would help. That is no reason to loosen the profile.
- Whether something looks like a photo is a guess of the Mac. Measured in December 2026 with invented pages and free photos, how many counted as a photo: of 345 pages of paper, ID cards and CVs with a portrait 0; of 288 small ID cards, many of them blurred, dark or on a table, 3; of 240 photos with a document that covers 40 or 65 % of them, 11; of 120 photos 103. So a photo can stay in review, and a card or a sheet in front of people can end up among the pictures, if no keyword and no page of text says otherwise.

## Rules

Patterns are in `config/default.config.json` and `config/presets/`. They match whole words, so German compounds must be spelled out. A new keyword can turn a former hit into a conflict, so run the tests and `eval:fixtures` afterwards. All documents in the repository are invented or freely licensed. Keep it that way.
