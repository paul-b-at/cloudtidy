# Commands

Run them as `./cloudtidy <command>` in the repository, or as `cloudtidy <command>` everywhere after `setup` has made the link in `~/.local/bin`. `cloudtidy help <command>` explains one command.

| Command | What it does |
|---|---|
| `cloudtidy` | what is going on: files in the inbox and in review, background sorting, last run |
| `setup` | checks the Mac, builds the helpers, creates missing folders, offers the link. Repeat it after an update |
| `demo` | makes a practice folder with sample documents |
| `open` | the same in the browser: preview, pick, sort, undo |
| `preview` | shows where the files in the inbox would go |
| `sort` | shows it, asks, moves the files |
| `undo [run]` | puts the files of the last run (or another one) back |
| `list [review \| waiting \| history \| stats]` | what needs you, what waits, what was moved, how sure the model was |
| `explain <file>` | why a file goes where it goes, and which keywords matched |
| `folders` | the folders, where their names come from, and how to rename them |
| `auto [on \| off \| restart]` | background sorting |
| `doctor` | finds problems |
| `dev eval \| learn` | reports for working on the rules, see [development](development.md) |

Options for every command: `--demo` works in the practice folder, `--config <file>` uses other settings. Most take `--json` for scripts.

## preview and sort

`preview` changes no file. It remembers its decisions, so that `sort` right after it takes no time.

`sort` moves **exactly the files it has shown**. If a file was changed, replaced or added in the meantime, or would now go to another folder, it stays where it is and you are told. Without a terminal and without `--yes` nothing moves.

- `--root` sorts loose files in the root folder (iCloud Drive itself) instead of the inbox. Folders are left alone. This never happens in the background.
- `--again` decides every file anew, also files you put back with `undo`.
- `--verbose` adds the reason for each file and lists what was left out: folders, links, hidden files, unfinished downloads.

A run takes on no new files after five minutes and says how many are left (`maxRunSeconds`).

## open

`open` shows the preview in your browser: a card for each folder with the files that would go there and their new names. The cards fill while the model decides. *Diagram* draws a line from each file in the inbox to its new place, *List* shows the same as a table with the reasons. Choose a folder on the left to see only that one.

- Untick the files or whole folders that should stay, then press **Sort**. It moves exactly the ticked files, by the same rules as `sort`.
- Point at a file to look into it: the first page of PDFs and photos, the first lines of text and Word files. If neither works, it says why.
- Click a file to see it larger, with the reason and how sure the model was. Arrow keys go through the files, the space bar ticks them, `/` jumps to the search.
- **Put them back** is `undo`, for the run you just made or any run under *History*. *Model* shows the numbers of `list stats`.

The page works for one browser window, on this Mac only. It ends with Ctrl-C in the terminal, or after half an hour without a visible page. `--no-browser` only prints the address. What protects it: [safety](safety.md#the-page-in-the-browser).

## undo

A file goes back only if it is unchanged and its old place is free. `undo` moves only the files it has shown. They then stay in the inbox: background sorting leaves them alone until you say `sort --again`. `list history` shows the runs.

## list

- `review`: files in `Needs_Review` with the reason, and the folder they resemble, if there is one. Move them by hand; cloudtidy learns from where you put them.
- `waiting`: files that stay in the inbox for now, for example because the model is busy.
- `history`: what was moved, run by run. `--limit N`, `--run ID`.
- `stats`: how sure the model said it was. It is only a statistic, see [how it works](how-it-works.md#how-sure-the-model-is).

## folders

`folders set <id> <name>` renames one folder, `folders use english` or `german` all of them. The real folder and the setting change together, after a preview and a yes. Folders are never merged, and older moves can still be undone. See [settings](configuration.md#new-names-for-folders-that-already-exist).

## auto

`auto on` starts a LaunchAgent that looks into the inbox when something changes in it, and every two minutes (`daemon.intervalSec`). `auto on --preview` only looks and notifies. `auto off` stops it; settings, history and logs stay. After moving the repository, or changing the interval, the root or the log folder, run `auto restart`. It keeps the settings file that background sorting already uses, unless you name another one with `--config`.

Use it on **one Mac only**. Two Macs that sort the same iCloud inbox get in each other's way.

Notifications contain folder names and numbers, never file names or text.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | all fine |
| 1 | something failed: a file could not be moved, the inbox is unreadable, nobody could answer the question |
| 2 | wrong usage |
| 3 | another run is active |

## Names before 1.0

`scan`, `run`, `sweep`, `init`, `install`, `uninstall`, `review`, `history`, `stats`, `classify`, `eval` and `learn` still work for a while and say what they are called now.
