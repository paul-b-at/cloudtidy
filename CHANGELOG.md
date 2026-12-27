# Changes

## 1.0.0

The first public version.

- Sorts the documents of an iCloud Drive inbox into folders: keywords first, then Apple's on-device model. Reads PDFs, scans, photos, Word and text files.
- `open` shows the preview in the browser: every folder with the files that would go there, as cards, as a diagram, or as a list. Point at a file to look into it. Pick, sort and undo there. Light or dark, as the Mac is set.
- `preview`, `sort` and `undo` do the same in the terminal. Nothing moves without a yes, and only what was shown.
- Pictures that are no documents get a folder of their own, also when they were scanned as PDF or have words in them.
- `demo` makes a practice folder with 33 sample documents.
- Folder names are free: `folders set`, a settings file, or environment variables. English by default, German with `folders use german`.
- Rules for English and German documents, from invoices and contracts to coursework and tickets, and a preset for Austria.
- `auto on` sorts in the background.
- The programs that read documents run locked in: no network, no other files.
