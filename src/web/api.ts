// What the page and the server say to each other. Only types: the page runs in the browser.
export type Kind = 'move' | 'review' | 'waiting' | 'trouble' | 'held';

/** One file of a preview. The page only ever sends `id` back, never a name or a path. */
export interface FileView {
  id: string;
  name: string;
  kind: Kind;
  /** Where it goes, and as what. */
  folder: string;
  newName: string;
  why: string;
  /** What the model says about itself; empty when a rule decided. */
  sure: string;
  size: number;
  /** Not in the inbox any more, and not because of this run. */
  gone: boolean;
}
export interface Note {
  text: string;
  warn: boolean;
}
export interface Start {
  key: string;
  version: string;
  demo: boolean;
  /** The folder on disk, for the empty page. */
  path: string;
  inbox: string;
  review: string;
  folders: string[];
}
/** What a run says while it works, one JSON object per line. */
export type RunLine =
  | { type: 'alive' }
  | { type: 'files'; files: { id: string; name: string }[] }
  | { type: 'reading'; name: string; done: number; total: number }
  | { type: 'file'; file: FileView; done: number; total: number }
  | {
      type: 'done';
      plan: string;
      files: FileView[];
      skipped: { name: string; why: string }[];
      notes: Note[];
      run: string;
    }
  | { type: 'error'; text: string };
export interface UndoFile {
  name: string;
  to: string;
  /** The folder it goes back to. */
  folder: string;
  /** Why it cannot go back; empty when it can. */
  why: string;
}
export interface UndoLook {
  plan: string;
  run: string;
  files: UndoFile[];
}
export interface HistoryRun {
  id: string;
  time: string;
  files: { name: string; folder: string; newName: string; why: string; undone: boolean }[];
}
export interface StatsView {
  decided: number;
  byRule: number;
  rated: number;
  folders: { folder: string; files: number; average: number; lowest: number; doubts: string[] }[];
}
/** Request and answer of every call but the two that run (`preview`, `sort`: lines of RunLine) and `peek` (a PNG or a PeekView). */
export interface Calls {
  start: [{ token: string }, Start];
  alive: [Record<string, never>, Record<string, never>];
  look: [{ run?: string }, UndoLook];
  undo: [{ plan: string }, { back: number; files: UndoFile[] }];
  history: [Record<string, never>, HistoryRun[]];
  stats: [Record<string, never>, StatsView];
}
export type PreviewCall = { again: boolean };
export type SortCall = { plan: string; ids: string[] };
export type PeekCall = { id: string };
/** A look into a file that has no picture: the first lines of its text, or why there is nothing to see. */
export type PeekView = { lines: string[] } | { why: string };
