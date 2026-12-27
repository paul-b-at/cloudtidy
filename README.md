# cloudtidy

Sorts the documents in your iCloud Drive inbox into folders. Invoices, contracts, bank statements, lecture notes and photos go where they belong, and invoices and contracts get a proper name such as `2026-03-14_Example-Power-Invoice.pdf`.

**[See what it does: cloudtidy.paulbreburda.at](https://cloudtidy.paulbreburda.at)**

- **Everything stays on your Mac.** Keywords decide first, then Apple's on-device model. No cloud, no account, no network access.
- **Nothing is deleted or overwritten.** You see the plan first, and `undo` puts files back.
- **When in doubt, it asks you.** Unclear files go to `_Inbox/Needs_Review` with a reason.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/open-dark.png">
  <img src="docs/open.png" alt="The page of cloudtidy open: the folders with the files that would go there, each with a tick, and a button to sort them">
</picture>

## What you need

- a Mac with Apple silicon and macOS 26 or newer
- Apple Intelligence, turned on and downloaded (without it only the keywords sort, other files wait)
- [Bun](https://bun.sh) 1.4 or newer
- Apple's Command Line Tools 26 or newer (`xcode-select --install`) or Xcode, because the two small Swift helpers are built on your Mac

## Install

```sh
git clone https://github.com/paul-b-at/cloudtidy.git
cd cloudtidy
./cloudtidy setup
```

`setup` checks the Mac, builds the helpers and creates the missing folders. It asks before it changes anything outside of its own folder. Let iCloud Drive finish syncing first. Keep the repository out of iCloud Drive, Desktop, Documents and Downloads, where macOS restricts background programs.

## Try it without your own files

```sh
./cloudtidy demo             # makes a practice folder with 33 sample documents
./cloudtidy open --demo      # shows where they would go, in the browser; pick, sort, undo
```

Or stay in the terminal: `preview --demo`, `sort --demo`, `undo --demo`.

## Use it

```sh
./cloudtidy open             # everything below in the browser
./cloudtidy preview          # where would the files in _Inbox go?
./cloudtidy sort             # move them, after a yes
./cloudtidy list             # what needs you
./cloudtidy undo             # put the last run back
./cloudtidy auto on          # from now on in the background
```

`./cloudtidy` alone shows what is going on, `./cloudtidy help` lists everything. All commands: [docs/commands.md](docs/commands.md).

## Where files go

| Folder | What goes there |
|---|---|
| `01_Studies` | exercise sheets, lecture notes, assignments |
| `02_Admin & Finance` | letters from authorities and insurers |
| `02_Admin & Finance/Invoices`, `Contracts`, `Bank`, `Taxes`, `Receipts` | what the names say |
| `03_Projects` | software and other projects |
| `04_Personal` | everything private: CV, passport, medical letters |
| `04_Personal/Tickets` | flights, trains, concerts and other events |
| `05_Pictures` | pictures that are not documents, also scanned ones |
| `_Inbox/Needs_Review` | what cloudtidy is not sure about |

Every folder can have another name, for example `./cloudtidy folders set invoices "Money/Bills"`, also through environment variables. You can add keywords and folders of your own. The rules understand English and German; a preset adds Austrian authorities and firms. See [docs/configuration.md](docs/configuration.md).

## More

| | |
|---|---|
| [Commands](docs/commands.md) | every command and option |
| [Settings](docs/configuration.md) | folders, variables, own rules, presets |
| [How it works](docs/how-it-works.md) | diagrams, rules, model, names, learning |
| [Safety and privacy](docs/safety.md) | what is protected, and what is not |
| [Problems](docs/troubleshooting.md) | what a reason means and what to do |
| [Development](docs/development.md) | tests, evaluation, project structure |
| [Changes](CHANGELOG.md) | what is new |

Ideas and bug reports are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). [MIT licence](LICENSE). The demo contains a few files from other sources, see [demo/SOURCES.md](demo/SOURCES.md).
