# Problems

`./cloudtidy doctor` finds most of them. `./cloudtidy explain <file>` tells you why one file goes where it goes.

## Reasons in review

| It says | What to do |
|---|---|
| not clear what it is | Move the file yourself. cloudtidy learns from it. |
| the model said …, but the text does not support that | If the folder is right, move the file there, and add a word to `evidence` if it happens often ([settings](configuration.md)). |
| no text found in it | An empty page, or a scan that is too poor to read. |
| the PDF is locked with a password | Save a copy without the password, or move the file yourself. |
| a copy of … | The same file is already there. Delete this one if you do not need it. |
| cloudtidy cannot read this kind of file, or it is too large | Spreadsheets, slides, archives and files over 25 MB are not read. |
| the folder … does not exist | `./cloudtidy setup --folders`, but let iCloud Drive finish syncing first. |
| the model did not want to answer, Apple's content filter stopped the model | Apple's model refuses some topics. Move the file yourself. |
| tried for too long: … | Solve the cause (`doctor`), then move the file back into the inbox. |

## Files that stay in the inbox

| It says | What to do |
|---|---|
| still being written or synced | Nothing, the next run takes it. |
| the model is not available right now | Turn on Apple Intelligence in System Settings and wait until it is downloaded. |
| the model is busy, … took too long | Nothing, it is tried again. |
| the model helper is not built, the text recognition is not built | `./cloudtidy setup` |
| you put it back with undo | `./cloudtidy sort --again` |
| something changed since the preview | Run `sort` again. |

## Background sorting does nothing

`./cloudtidy status` shows what is on and when it last ran.

- **It fails at every start.** The repository was moved or renamed: run `./cloudtidy auto restart` in its new place.
- **It cannot read the inbox.** Open System Settings → Privacy & Security → Files and Folders and allow iCloud Drive for `bun`, then `./cloudtidy auto restart`. Do not use Full Disk Access ([why](safety.md#permissions)).
- **It worked until Bun was updated.** macOS ties the permission to the exact program. With Homebrew that is a new one after each update; Bun's own installer is steadier.
- **It only previews.** `./cloudtidy auto on` turns on sorting.

## setup cannot build the helpers

It needs Apple's Command Line Tools 26 or newer, or Xcode 26 or newer.

- Nothing installed yet: `xcode-select --install`, then `./cloudtidy setup` again.
- Too old: update them in System Settings → General → Software Update, or in the App Store for Xcode.
- Several versions: `sudo xcode-select -s /Applications/Xcode.app` picks Xcode, `sudo xcode-select -s /Library/Developer/CommandLineTools` the small tools.

## The page of `open` does not work

- **"This address works once."** It was opened before, for example in another window. End the command with Ctrl-C and start it again.
- **"cloudtidy has ended."** The command in the terminal has ended, by Ctrl-C or after half an hour without a visible page.
- **"cloudtidy is already running."** Background sorting or a second terminal is at work. Wait a moment, then press *Try again*.

## The first run is slow

macOS prepares its text recognition once, about half a minute. After that a file takes one to four seconds, and decisions are remembered.

## Start over

- `./cloudtidy sort --again` decides everything anew.
- `./cloudtidy auto off` and deleting the repository removes the program. Your files stay where they are, and so do the folders under [what is stored](safety.md#what-is-stored).
