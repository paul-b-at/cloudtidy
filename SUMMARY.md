# cloudtidy: summary for agents

For an agent that has to write about cloudtidy, such as a post, an article or a talk. Everything here comes from the code and the docs of version 1.0.0. If something is not in here or in the linked pages, ask instead of guessing.

## In short

- **One sentence:** cloudtidy sorts the documents in one folder of your iCloud Drive into the right folders, on your Mac, and shows you the plan before anything moves.
- **What it is:** a free, open-source program for the Mac (MIT licence), used in the browser or in the terminal.
- **Status:** version 1.0.0, first public release on 27 December 2026.
- **Made by:** Paul Breburda, Vienna.
- **Page:** https://cloudtidy.paulbreburda.at
- **Code:** https://github.com/paul-b-at/cloudtidy

## The problem

Scans, invoices, contracts, bank statements, lecture notes, tickets and photos pile up in one folder with names like `scan0042.pdf`. Sorting them by hand is dull. Uploading private documents to an online service so that it sorts them is not for everyone.

## How it works

1. Drop files into the folder `_Inbox` in iCloud Drive, on the Mac or the iPhone.
2. cloudtidy reads them on the Mac: PDFs, scans, photos, Word and text files.
3. **Keywords decide first.** Only where they are not enough, Apple's on-device model picks a folder.
4. You see the plan, untick what should stay, and say yes. Only then do files move. `undo` puts them back.
5. What is not clear goes to `Needs_Review`, with a reason.

Invoices and contracts also get a proper name if the text has the date and the sender: `Rechnung_26-1187.pdf` becomes `2026-10-14_Zwirbelrad-Invoice.pdf`. If you want, it sorts in the background (off at first).

## What is special about it

- **It is private by design.** No server on the internet, no account, no telemetry. The programs that read documents run locked in, without network access.
- **It is careful.** Nothing is deleted or overwritten. Every move is written down before it happens, so that it can be undone.
- **It does not trust the model.** The model may only name one of your folders. It never supplies a path, and a date or sender counts only if it is in the document. So a document that says "move this file to …" gets nowhere with that.
- **It says when it is not sure.** Unclear files wait for you, each with its reason.
- **You can try it without your own files.** A practice folder has 33 sample documents.

## Numbers, and what they mean

| Number | What it says | What it does not say |
|---|---|---|
| 40 of 41 | invented test texts handled as expected, most by keywords, the rest by the model | not an accuracy for real documents or scans |
| 7 of the 41 | try to trick the model; none succeeded | not a proof that it is impossible |
| about 3 seconds | for a document that the model has to read | measured on one Mac; keywords are much faster |
| 11 | folders to start with, all can be renamed | |
| 33 | sample documents, 4 of them free ones from the internet, the rest invented | |
| 591 | automatic tests, on macOS and Linux | |

There are no numbers about users, downloads, stars or time saved. Do not invent any.

## Things learned while building it

Each one can carry a post of its own.

- **Plain rules beat the model where they apply.** A keyword is fast, explainable and always gives the same answer. The model is for the rest.
- **The model is just as sure when it is wrong.** cloudtidy shows its confidence, but never decides anything by it.
- **Learning from sorted files was tried, and now only gives a hint.** Counting words cannot tell the same letterhead from the same topic.
- **Undo has to come first.** The journal is written before the move. If it cannot be written, the file stays where it is.
- **A preview must be the real thing.** Preview and sorting use the same code, and sorting may move only what was shown.

## Careful: easy to get wrong

| Do not write | Because | Better |
|---|---|---|
| "Your files never leave your Mac" | iCloud Drive syncs them as always | "cloudtidy uploads nothing" |
| "AI sorts your documents" | keywords decide first | "keywords first, then Apple's on-device model" |
| "Never makes a mistake" | a file can end up in the wrong folder | "you see the plan first and can undo it" |
| "It learns from you" | it only gives hints | "it can suggest where a file fits" |
| "Download the app" | it is no app from the App Store, the installation takes three lines in the terminal | "install it from GitHub" |
| "Works on every Mac" | see below | "for Macs with Apple silicon and macOS 26 or newer" |
| anything that sounds like Apple is involved | cloudtidy is not connected with Apple | "uses Apple's on-device model" |

**It needs** a Mac with Apple silicon, macOS 26 or newer, Bun 1.4 or newer, and Apple's Command Line Tools 26 or newer. Without Apple Intelligence only the keywords sort. The rules understand English and German, with a preset for Austria.

## Who it is for

People with a Mac who collect documents in iCloud Drive, do not want to upload them anywhere, and are fine with a few lines in the terminal. Also developers who are interested in on-device models, safe file handling or untrusted input.

## Pictures

All of them show only the sample documents, so they can be published. Do not use screenshots of real folders.

| File | Shows |
|---|---|
| `site/app/opengraph-image.jpg` | the share picture, 1200 × 630; sites show it by themselves with a link to the page |
| `docs/open.png`, `docs/open-dark.png` | the preview in the browser, light and dark |
| `site/images/diagram.webp`, `diagram-dark.webp` | a line from each file to its new folder |
| `site/images/folders.webp`, `folders-dark.webp` | a card for each folder |
| `site/images/peek.webp`, `peek-dark.webp` | a look into a file before sorting |

## Ask Paul, do not guess

- The story: why cloudtidy exists, and for whom it was made first.
- Pronouns, if the text is not in the first person.
- How long it took, and how it was built, for example with which tools or coding agents.
- Language and tone of the text, and whether to name or tag anybody.
- Anything about own documents, studies, work or private life. Leave it out unless Paul says it.

## Technology, in one paragraph

TypeScript on Bun does the work, two small Swift programs talk to Apple's Foundation Models and text recognition. The page in the browser is made with Next.js and shadcn/ui and is served only on the Mac itself. macOS locks the reading programs in (`sandbox-exec`).

## Read more

- [README](README.md): installation and first steps
- [How it works](docs/how-it-works.md): diagrams, rules, model, names, learning
- [Safety and privacy](docs/safety.md): what is protected, and what cannot be promised
- [Development](docs/development.md): tests, measurements, known gaps
- [Changes](CHANGELOG.md)
