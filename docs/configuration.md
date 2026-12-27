# Settings

Nothing has to be set. Without any settings cloudtidy sorts `_Inbox` in iCloud Drive into English folder names.

## Where settings come from

The first place that says something wins:

1. a variable in the terminal, for example `CLOUDTIDY_FOLDER_UNI="Study" ./cloudtidy preview`
2. `~/.config/cloudtidy/.env`
3. `~/.config/cloudtidy/config.json`
4. presets named in `config.json`
5. the defaults in `config/default.config.json` (do not edit them: an update would conflict)

`doctor` shows the file in use and every value that is not a default, `folders` shows each folder and where its name comes from. `--config <file>` (or `CLOUDTIDY_CONFIG`) uses another config file, and the `.env` next to it.

Background sorting runs without your terminal, so it only sees 2 to 5. `auto on` stops and tells you if a value exists only in the terminal.

## Variables

| Variable | Sets | Default |
|---|---|---|
| `CLOUDTIDY_ROOT` | the folder everything happens in | iCloud Drive |
| `CLOUDTIDY_INBOX` | the folder that is sorted | `_Inbox` |
| `CLOUDTIDY_REVIEW` | the folder in the inbox for files that need you | `Needs_Review` |
| `CLOUDTIDY_FOLDER_<ID>` | a destination, as a path in the root | see below |
| `CLOUDTIDY_STATE_DIR`, `CLOUDTIDY_LOG_DIR` | history and cache, logs | `~/Library/…/cloudtidy` |

| ID | Default folder | ID | Default folder |
|---|---|---|---|
| `UNI` | `01_Studies` | `RECEIPTS` | `02_Admin & Finance/Receipts` |
| `ADMIN` | `02_Admin & Finance` | `DEV` | `03_Projects` |
| `INVOICES` | `02_Admin & Finance/Invoices` | `PERSONAL` | `04_Personal` |
| `CONTRACTS` | `02_Admin & Finance/Contracts` | `TICKETS` | `04_Personal/Tickets` |
| `BANK` | `02_Admin & Finance/Bank` | `IMAGES` | `05_Pictures` |
| `TAX` | `02_Admin & Finance/Taxes` | | |

[`.env.example`](../.env.example) has them all, ready to copy. A misspelled name is an error, not a silent default. No variable can switch on automatic sorting or start a program. Destinations are always inside the root, because files are renamed and never copied. A root outside iCloud Drive also needs `"allowNonICloudRoot": true` in `config.json`.

## New names for folders that already exist

```sh
./cloudtidy folders                              # names, number of files, where each name comes from
./cloudtidy folders set invoices "Money/Bills"   # one folder (also: inbox, review)
./cloudtidy folders use english                  # all folders; or: german
```

Both show what will happen and ask first (`--yes` skips the question). The real folder and the setting change together. Folders are never merged: if the new name is taken, nothing happens. `undo` still finds what was sorted before.

## config.json

Only what differs from the defaults:

```json
{
  "presets": ["austria"],
  "routes": {
    "uni": { "folder": "Study", "patterns": ["Biology\\s+101"] },
    "dev": false,
    "music": { "folder": "Music", "description": "Sheet music and song texts", "patterns": ["Sonata|Songbook"] }
  },
  "knownSenders": [{ "name": "Example Power", "aliases": ["Example Power and Light"] }],
  "daemon": { "intervalSec": 300 }
}
```

- `patterns`, `evidence`, `knownSenders` and `blocklist` are added to the defaults, everything else replaces them. `false` removes a route.
- `patterns` are regular expressions that match whole words, in any case. If exactly one route matches, that is final. `description` (up to 240 characters) is what the model reads. `evidence` are words of which one must be in the document before the model's choice counts.
- `rename: true` with a `docType` gives documents the name `2026-03-14_Example-Power-Invoice.pdf`, if date and sender are found in the text. `naming.datePrefix` puts the date in front of the documents of routes with `datePrefix`.
- A file whose `routes` is a list is a complete config: nothing is added to it.
- Presets are in `config/presets`: `austria` (authorities, social insurance, well-known firms).

| Key | Default | Meaning |
|---|---|---|
| `daemon.apply` | `false` | background sorting moves files instead of only previewing |
| `daemon.notify`, `daemon.intervalSec` | `true`, `120` | notifications; how often the inbox is looked at |
| `learnFromFolders` | `true` | suggest a folder for files in review by comparing them with sorted ones |
| `emptyGraceMinutes` | `10` | how long an empty file may stay before it goes to review |
| `model.maxDeferHours` | `24` | how long a file waits for a model that is not available |
| `maxRunSeconds` | `300` | time for one run; the rest waits for the next one |
| `timeoutMs` | `60000` | time for reading one file or asking the model once |
| `debounceMs`, `stabilityRetries` | `3000`, `2` | how long a file must not change before it is sorted |
| `classifierRetries`, `lockWaitMs` | `1`, `30000` | retries after a model error; how long to wait for another run |
| `blocklist` | `[]` | more folder names that cloudtidy must never touch |
