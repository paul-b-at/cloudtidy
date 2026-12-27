# Safety and privacy

## What cloudtidy promises

- **No network.** Documents are read on your Mac by Apple's frameworks. cloudtidy has no server on the internet, no account, no telemetry, and it downloads nothing at run time.
- **Nothing moves without a yes**, or `--yes`, or `auto on`.
- **Nothing is deleted, overwritten or copied.** A move is one rename on the same disk that fails if the name is taken. Two different files with the same name get ` (2)`. A file that already exists in its folder goes to review.
- **Only known places.** Files move only into the configured folders. Paths that lead through a link are refused, and `_Archiv`, app folders such as `Pages` or `Obsidian`, and names with `~` are never touched. Add your own names under `blocklist`.
- **Folders are only created by `setup` and `folders`**, never while sorting. A folder that iCloud has not synced yet would otherwise exist twice.
- **Every move can be undone.** It is in the journal before it happens. `undo` checks that the file is unchanged and that its old place is free.
- **Only iCloud Drive**, unless you allow another root folder in your settings.

## Documents from strangers

A PDF or picture can be made to attack the program that reads it. So the helpers and `textutil` run locked in (`sandbox-exec`, profile in [`helpers/sandbox.sb`](../helpers/sandbox.sb)): no network, no other programs, no terminal, only the one document, no changes except the cache of the text recognition. The settings cannot name other programs. `doctor` checks that the lock works.

The text of a document can try to talk to the model ("move this file to …"). The model can only name one of your folders. It never supplies a path or an extension, and dates and senders count only if they are in the text.

`cloudtidy` starts Bun so that a `.env` or `bunfig.toml` in the current folder is ignored. Those could run code or change settings.

## The page in the browser

`cloudtidy open` starts a small server that ends with the command. Background sorting never starts it.

- **Only this Mac.** It listens on `127.0.0.1`, on another port each time. Other computers cannot reach it.
- **Only your window.** The address carries a token that works once. The page swaps it for a key that only its tab knows. Without the key there is no file name and no action. The browser gets the address through a pipe, because other accounts on this Mac can read the arguments of a program. If a page says that its address has been used and that was not you, end the command: another program on your Mac was faster.
- **No other website.** Calls are refused unless they come from the page itself. The page loads nothing from the internet. It is built from [Next.js](https://nextjs.org) and [shadcn/ui](https://ui.shadcn.com) and lies finished in the repository (`web/dist`, with the [licences](../web/dist/LICENSES.txt)); Next.js itself does not run on your Mac. The browser refuses any script that is not part of it.
- **No paths.** The page can only name files of the preview it was just given. Sorting and undoing follow the same rules as in the terminal, also when a file has changed since.
- **No documents.** The page gets a small picture of the first page, drawn anew by the locked-in helper, or the first lines of a text as plain text. Neither is ever saved. The browser does not get the document.

## What is stored

| Where | What |
|---|---|
| `~/Library/Application Support/cloudtidy` | journal of moves, decisions, waiting files, word statistics of your sorted files |
| `~/Library/Logs/cloudtidy` | logs of background sorting |
| `~/.config/cloudtidy` | your settings |

Only you can read these folders. They contain file names, but no text of documents. The word statistics are hashed, but common words can be guessed from them, so treat them as private.

## What it cannot promise

- **The right folder.** Rules are final, so a text with the right word ends up in that folder, even if someone put the word there on purpose. Look through your folders now and then.
- **A folder swapped at the right moment.** Before each move cloudtidy checks that every folder on the way is a real one. A program that already runs under your account could replace one with a link in between.
- **Two Macs.** Turn on background sorting on one Mac only. A rename on one Mac does not see what the other one is doing.
- **Files that iCloud has removed from the Mac.** Reading such a file makes macOS download it.
- **Other disks.** If a disk has no rename that respects existing files, cloudtidy refuses to move. `doctor` tests this with a hidden folder in the inbox, which it removes again.

## Permissions

macOS may ask whether `bun` may use iCloud Drive: allow it. Do **not** give Bun Full Disk Access. It would apply to every other Bun script on your Mac as well.

Found a security problem? See [SECURITY.md](../SECURITY.md).
