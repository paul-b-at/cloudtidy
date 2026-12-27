# How it works

## Parts

```mermaid
flowchart TB
  launchd([launchd]) --> run
  cli([cli.ts · commands]) --> run
  page([browser]) <-- "127.0.0.1 + key" --> server[web/server.ts]
  cli -- open --> server
  server --> run
  run[run.ts] <--> status[(run.lock<br/>status.json)]
  run --> ingest
  inbox[/_Inbox/] -- files --> ingest[ingest.ts]
  ingest --> extract

  subgraph engine [engine.ts]
    extract[extract.ts] -- text --> classifier[classifier.ts<br/>rules → model]
    classifier -- 2nd look --> extract
    classifier -- folder --> naming[naming.ts]
    classifier -- unsure --> learn[learn.ts<br/>examples.ts]
  end

  extract <--> ocr[[bin/ocr<br/>textutil]]
  ocr --- vision{{PDFKit · Vision}}
  classifier <-- JSON --> classify[[bin/classify]]
  classify --- fm{{FoundationModels}}
  engine <--> cache[(cache.json<br/>pending.json<br/>held.json)]
  cache -. confidence .-> stats([list stats])
  ocr -. first page .-> server
  learn <--> examples[(examples.json)]

  naming --> mover[mover.ts]
  learn --> mover
  mover -- intent, commit --> history[(history.jsonl)]
  mover ==> sorted[/01 – 04/]
  mover ==> pictures[/05_Pictures/]
  mover ==> review[/Needs_Review/]
  sorted -. words .-> learn

  classDef go stroke:#2da44e,stroke-width:2px
  classDef rev stroke:#d4691e,stroke-width:2px
  class sorted,pictures go
  class review rev
```

## One file

```mermaid
flowchart TD
  start([preview · sort · open · launchd]) --> stable{stable 3 s?}
  stable -- no --> wait1([_Inbox])
  stable -- yes --> known{known?}
  known -- "undone, waiting" --> wait1
  known -- no --> read[[read<br/>bin/ocr · textutil]]
  read --> decide[[rules → model<br/>+ confidence]]
  read -- down --> wait2([_Inbox])
  decide -- busy --> wait2
  wait2 -. 24 h .-> review
  decide -- "unsure, 1st look" --> more[[ocr --thorough<br/>+ title]]
  more --> decide
  decide -- folder --> name[targetName]
  decide -- unsure --> settle{like sorted?<br/>picture?}
  known -. unsure .-> settle
  settle -- picture --> target
  settle -- "no / + hint" --> review[→ Needs_Review]
  read -- unreadable --> review
  name --> target{findTarget}
  known -. folder .-> target
  target -- "missing, duplicate" --> review
  review --> apply
  target -- "free name" --> apply{yes?}
  apply -- no --> print([show plan])
  apply -- yes --> move[[intent → rename → commit]]
  move -- "changed, failed" --> wait3([_Inbox])
  move ==> sorted[/01 – 05/]
  move ==> done[/Needs_Review/]
  sorted & done -. undo .-> wait3

  classDef go stroke:#2da44e,stroke-width:2px
  classDef rev stroke:#d4691e,stroke-width:2px
  classDef wait stroke-dasharray:5 4
  class sorted,name go
  class review,done rev
  class wait1,wait2,wait3 wait
```

## Reading

- Text files are read directly, Word files (`.docx`, `.doc`, `.rtf`, `.odt`) with macOS `textutil`.
- Of a PDF the first two pages count. Each page gives its text layer, or goes through text recognition when it has none (a scan).
- Pictures go through text recognition.
- Other formats (spreadsheets, slides, archives) and files over 25 MB go to review unread.

A file is only touched when it has not changed for three seconds. Links, hidden files, unfinished downloads and files that iCloud has not downloaded are left out.

## Rules first

Each folder can have patterns: whole words, in any case, looked up in the file name and in the text separately. If exactly **one** folder matches, that is final. The model is not asked and cannot change it.

If several folders match, a file name that points to exactly one of them decides. `Bike contract.pdf` is a contract, even if its text also says invoice. Otherwise the model decides.

`explain <file>` shows which keywords matched where.

## Then the model

Apple's on-device model reads the file name and up to 2,400 characters of text and picks one of the folders or "review". Some folders also need evidence: at least one word of a list must be in the document, or the choice does not count. That way a note that only says "admin" does not end up among your official letters.

**Second look.** If the answer is "not clear", PDFs and pictures are read again more thoroughly (up to five pages). If the file name says nothing (`IMG_1234`, `Scan 2`), the model suggests a title, made only of words from the document. Then it is asked once more. The file keeps the new name, also in review.

**No answer.** If the model is off, busy or too slow, the file waits in the inbox and is tried again after 5, 10, 20, 40, then every 60 minutes. Only after 24 hours and a last failed attempt does it go to review.

## Names

Invoices and contracts become `<date>_<sender>-Invoice.pdf` or `…-Contract.pdf`. The date must be labelled in the document ("Invoice date"), the sender must be a known one or stated in the text. If one is missing the model may suggest it, but it counts only if it is in the document. If anything is unclear, the file keeps its name. All other files keep theirs, too. If a name is taken, the new file gets ` (2)`.

## Pictures

Pictures are read like documents, because many are photos of documents. One that nobody can place goes to `05_Pictures`, unless something points to a document: a lot of text, a keyword, or a likeness to your sorted files. Then it goes to review. A photographed page with few words, for example formulas, can end up among the pictures.

Two kinds of pictures must also **look** like a photo: the Mac has to recognize a subject, such as people, an animal or a landscape, and no paper.

- **Scanned photos saved as PDF**, on every page. Most scans are documents, so in doubt a PDF goes to review.
- **Photos with words in them.** The model only knows the words, and those can be on a sign behind the people. So when only the model named a folder, the look decides. A keyword of your rules is stronger.

## Learning from your folders

A file in review is compared with the files already sorted. cloudtidy **suggests** a folder in two cases, and never moves a file because of it:

- **Series.** `Statics 1` and `Statics 2` are in one folder, so `Statics 3` probably belongs there.
- **Similar text.** The words are very close to one sorted file and clearly further from any other folder.

To teach it, move files out of `Needs_Review` yourself. What cloudtidy sorted itself teaches nothing for 14 days, so that it does not learn its own mistakes. Texts are compared in English and German, and only when at least ten sorted files have enough text. `"learnFromFolders": false` turns it off.

## How sure the model is

After each decision the model is asked how well the document fits, from 0 to 100 %, and what makes it doubt. `preview --verbose`, `list review` and `list stats` show it.

It never decides anything, because the model is just as sure of some wrong answers. A low number means "look here". A high one does not mean "correct". Files placed by a rule have no number.

## Moving

Preview and sorting take the same path; only the last step differs. A move is a single rename that fails if the name is taken. Before it, the file is checked once more against what was decided. Every move is written to a journal first, so that a crash in between can be settled and `undo` always knows the way back. More in [safety](safety.md).
