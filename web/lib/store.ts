// What the page knows and does. No React and no browser in here: `bun test` runs it against the real server.
import type { FileView, HistoryRun, Note, RunLine, Start, StatsView, UndoFile, UndoLook } from '../../src/web/api';
import { Peeks } from './peeks';
import { added, files, picked, picks, type Row, settled, told } from './rows';
import { Ended, type Server } from './server';

export type View = 'preview' | 'history' | 'model';
export interface Work {
  what: 'Reading' | 'Moving';
  name: string;
  done: number;
  total: number;
}
export interface State {
  view: View;
  rows: Row[];
  /** The preview that "Sort" is about; empty while there is none. */
  plan: string;
  /** What is running now. */
  work: Work | null;
  /** What the last sort or undo did. `run`: "Put them back" undoes this one. */
  result: { title: string; text: string; run: string } | null;
  notes: Note[];
  skipped: { name: string; why: string }[];
  history: HistoryRun[] | null;
  stats: StatsView | null;
  /** The list of an undo, before the yes. */
  look: UndoLook | null;
  /** A side step that did not work: the page behind it stays as it is. */
  refused: { title: string; text: string } | null;
  /** Nothing works any more, or the preview did not. */
  failed: { ended: boolean; text: string } | null;
}
const EMPTY: State = {
  view: 'preview',
  rows: [],
  plan: '',
  work: null,
  result: null,
  notes: [],
  skipped: [],
  history: null,
  stats: null,
  look: null,
  refused: null,
  failed: null,
};
const words = (parts: (string | false | 0)[]) => parts.filter(Boolean).join(', ');
const trouble = (list: UndoFile[]): Note[] => list.map(f => ({ text: `${f.name}: ${f.why}`, warn: true }));

export class Store {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  /** Names whose tick was taken away: they stay without it when you look again. */
  private unpicked = new Set<string>();
  private news: RunLine[] = [];
  private due: ReturnType<typeof setTimeout> | null = null;
  readonly peeks: Peeks;
  constructor(
    readonly server: Server,
    readonly info: Start,
  ) {
    this.peeks = new Peeks(server);
  }
  get = () => this.state;
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  private set(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const f of this.listeners) f();
  }
  private fail(e: unknown) {
    this.flush();
    const ended = e instanceof Ended;
    this.set({
      work: null,
      plan: '',
      look: null,
      failed: { ended, text: ended ? 'Start it again in the terminal: cloudtidy open' : (e as Error).message },
    });
  }
  private refuse(title: string, e: unknown) {
    if (e instanceof Ended) this.fail(e);
    else this.set({ look: null, refused: { title, text: (e as Error).message } });
  }
  /** Many files come at once when they are known already: the page is drawn once for all of them. */
  private hear = (l: RunLine) => {
    this.news.push(l);
    this.due ??= setTimeout(() => this.flush(), 16);
  };
  private flush() {
    if (this.due) clearTimeout(this.due);
    this.due = null;
    const news = this.news,
      list: FileView[] = [];
    this.news = [];
    let { rows, work } = this.state;
    for (const l of news) {
      if (l.type === 'files') rows = added(l.files);
      if (l.type === 'file') list.push(l.file);
      if ((l.type === 'reading' || l.type === 'file') && work)
        work = { ...work, done: l.done, total: l.total, name: l.type === 'reading' ? l.name : '' };
    }
    if (news.length) this.set({ rows: list.length ? told(rows, list, this.unpicked) : rows, work });
  }
  private begin(what: Work['what'], total = 0) {
    this.set({ work: { what, name: '', done: 0, total }, notes: [], skipped: [], failed: null });
  }
  private async finish(change: Partial<State>) {
    this.flush();
    this.set({ ...change, work: null });
    if (this.state.view !== 'preview') await this.load(this.state.view);
  }

  /** `again`: also files that were put back with undo. */
  async preview(again = false, result: State['result'] = null, more: Note[] = []) {
    if (this.state.work) return;
    this.begin('Reading');
    this.set({ rows: [], plan: '', result });
    try {
      const done = await this.server.run('preview', { again }, this.hear);
      await this.finish({
        plan: done.plan,
        rows: settled(this.now(), done.files, false, this.unpicked),
        notes: [...more, ...done.notes],
        skipped: done.skipped,
      });
    } catch (e) {
      this.fail(e);
    }
  }
  async sort() {
    const ids = picks(this.state.rows).map(r => r.id),
      { plan } = this.state;
    if (this.state.work || !plan || !ids.length) return;
    this.begin('Moving', ids.length);
    this.set({ result: null });
    try {
      const done = await this.server.run('sort', { plan, ids }, this.hear),
        n = (f: (x: FileView) => boolean) => done.files.filter(f).length,
        moved = n(f => f.kind === 'move'),
        review = n(f => f.kind === 'review'),
        gone = n(f => f.gone),
        stayed = done.files.length - moved - review - gone;
      await this.finish({
        plan: '',
        rows: settled(this.now(), done.files, true, this.unpicked),
        notes: done.notes,
        result: {
          title: `${files(moved)} sorted`,
          text: words([
            review && `${review} to ${this.info.review}`,
            stayed && `${stayed} ${stayed === 1 ? 'stays where it is' : 'stay where they are'}`,
            gone && `${gone} ${gone === 1 ? 'was' : 'were'} gone already`,
          ]),
          run: moved + review ? done.run : '',
        },
      });
    } catch (e) {
      this.fail(e);
    }
  }
  /** The rows with everything that was said until now. */
  private now() {
    this.flush();
    return this.state.rows;
  }
  pick(ids: Iterable<string>, on: boolean) {
    if (this.state.work?.what === 'Moving') return; // what was picked is what moves
    const set = new Set(ids),
      rows = picked(this.now(), set, on);
    for (const r of rows)
      if (set.has(r.id)) {
        if (on) this.unpicked.delete(r.name);
        else this.unpicked.add(r.name);
      }
    this.set({ rows });
  }
  /** Shows what would go back. */
  async look(run: string) {
    if (this.state.look) return;
    try {
      this.set({ look: await this.server.call('look', { run }) });
    } catch (e) {
      this.refuse('Nothing can be put back now', e);
    }
  }
  async undo() {
    const { look } = this.state;
    if (!look) return;
    this.set({ look: null });
    try {
      const r = await this.server.call('undo', { plan: look.plan });
      this.set({ view: 'preview' });
      await this.preview(false, { title: `${files(r.back)} put back`, text: '', run: '' }, trouble(r.files));
    } catch (e) {
      this.refuse('Nothing was put back', e);
      this.set({ plan: '' }); // the server has dropped it as well
    }
  }
  close() {
    this.set({ look: null, refused: null });
  }
  async show(view: View) {
    this.set({ view });
    if (view !== 'preview') await this.load(view);
    else if (this.state.failed) await this.preview();
  }
  private async load(view: View) {
    try {
      if (view === 'history') this.set({ history: await this.server.call('history', {}) });
      if (view === 'model') this.set({ stats: await this.server.call('stats', {}) });
    } catch (e) {
      this.fail(e);
    }
  }
  /** Tells the server that somebody is still looking. */
  async alive() {
    if (!this.state.failed?.ended) await this.server.call('alive', {}).catch(e => this.fail(e));
  }
}
