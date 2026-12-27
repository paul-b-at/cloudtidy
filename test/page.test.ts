// What the page of `cloudtidy open` knows and does (web/lib), against the real server. What it looks like is tried in a browser.
import { expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOptions } from '../src/run';
import type { FileView } from '../src/web/api';
import { startApp } from '../src/web/server';
import { Peeks } from '../web/lib/peeks';
import {
  added,
  count,
  fate,
  found,
  groups,
  picks,
  type Row,
  settled,
  shade,
  size,
  told,
  tree,
  within,
} from '../web/lib/rows';
import { Server } from '../web/lib/server';
import { Store } from '../web/lib/store';
import { inboxFiles, inSandbox, model, put, type Sandbox, UNI_SHORT } from './helpers';

const page = (f: (sb: Sandbox, store: Store, stop: () => Promise<void>) => Promise<void>, run?: Partial<RunOptions>) =>
  inSandbox(async sb => {
    await put(sb, 'one.txt', `${UNI_SHORT} one`);
    await put(sb, 'two.txt', `${UNI_SHORT} two`);
    await put(sb, 'odd.txt', 'nothing that says where this belongs, at some length');
    const app = await startApp({ config: sb.config, demo: false, run: { model: model(), ...run } }),
      url = `http://127.0.0.1:${app.port}`,
      from = { url, headers: { origin: url } },
      info = await new Server('', from).call('start', { token: app.url.split('#')[1]! });
    try {
      await f(sb, new Store(new Server(info.key, from), info), app.stop);
    } finally {
      await app.stop();
    }
  });
const by = (store: Store) => Object.fromEntries(store.get().rows.map(r => [r.name, r])) as Record<string, Row>;
const id = (store: Store, name: string) => by(store)[name]!.id;

test(
  'preview, pick, sort, look, undo: the page says what happened, and only what was picked moves',
  page(async (sb, store) => {
    await store.preview();
    let s = store.get();
    expect(s).toMatchObject({ work: null, failed: null, result: null });
    expect(s.plan).not.toBe('');
    expect(s.rows.map(r => r.name)).toEqual(['odd.txt', 'one.txt', 'two.txt']);
    expect(picks(s.rows).length).toBe(3); // everything that has a place starts with a tick
    expect(groups(s.rows, store.info).map(g => [g.id, g.rows.length])).toEqual([
      ['folder:01_Studies', 2],
      ['review', 1],
    ]);

    store.pick([id(store, 'two.txt'), id(store, 'odd.txt')], false);
    await store.sort();
    s = store.get();
    expect(s.result).toEqual({ title: '1 file sorted', text: '', run: expect.any(String) });
    expect(s.plan).toBe('');
    expect(by(store)['one.txt']!.after).toBe('moved');
    expect(fate(by(store)['two.txt']!)).toBe('not picked');
    // what was not picked is shown where it is: in the inbox
    expect(groups(s.rows, store.info).map(g => [g.id, g.rows.map(r => r.name)])).toEqual([
      ['folder:01_Studies', ['one.txt']],
      ['inbox', ['odd.txt', 'two.txt']],
    ]);
    expect((await inboxFiles(sb)).sort()).toEqual(['odd.txt', 'two.txt']);

    await store.look(s.result!.run);
    expect(store.get().look!.files.map(f => f.to)).toEqual(['one.txt']);
    await store.undo();
    s = store.get();
    expect(s).toMatchObject({ look: null, result: { title: '1 file put back', run: '' }, view: 'preview' });
    expect((await inboxFiles(sb)).length).toBe(3);
    expect(by(store)['one.txt']!.file!.kind).toBe('held');
    // the ticks that were taken away stay away
    expect(picks(s.rows)).toEqual([]);
    await store.preview(true);
    expect(picks(store.get().rows).map(r => r.name)).toEqual(['one.txt']);
  }),
);
test(
  'nothing picked, a second run, an unknown pick: nothing happens',
  page(async (sb, store) => {
    await Promise.all([store.preview(), store.preview()]);
    expect(store.get()).toMatchObject({ failed: null, work: null });
    store.pick(['no such id'], true);
    store.pick(
      store.get().rows.map(r => r.id),
      false,
    );
    await store.sort();
    expect(store.get().result).toBeNull();
    await Promise.all([store.sort(), store.undo()]);
    expect((await inboxFiles(sb)).length).toBe(3);
  }),
);
test(
  'a side step that does not work leaves the page as it is; when the server is gone, the page says so',
  page(async (_, store, stop) => {
    await store.preview();
    const { rows, plan } = store.get();
    await store.look('no-such-run');
    expect(store.get()).toMatchObject({ failed: null, plan, look: null });
    expect(store.get().refused!.title).toBe('Nothing can be put back now');
    expect(store.get().rows).toBe(rows);
    store.close();
    expect(store.get().refused).toBeNull();
    await stop();
    await store.sort();
    expect(store.get()).toMatchObject({ work: null, plan: '', failed: { ended: true } });
    expect(store.get().failed!.text).toContain('cloudtidy open');
  }),
);
test(
  'a file that is gone at the sort, history and numbers of the model',
  page(async (sb, store) => {
    await store.preview();
    await rm(join(sb.inbox, 'two.txt'));
    await store.sort();
    expect(store.get().result).toMatchObject({
      title: '1 file sorted',
      text: '1 to _Inbox/Needs_Review, 1 was gone already',
    });
    expect(fate(by(store)['two.txt']!)).toBe('not in the inbox any more');
    await store.show('history');
    expect(store.get().history!.map(r => r.files.map(f => f.name).sort())).toEqual([['odd.txt', 'one.txt']]);
    await store.show('model');
    expect(store.get().stats).toMatchObject({ decided: 3, byRule: 2 });
    await store.show('preview');
    expect(store.get()).toMatchObject({ view: 'preview', failed: null });
  }),
);
test(
  'while it reads, every file is listed first and then gets its place; the page is not drawn for every line',
  page(async (_, store) => {
    const seen: string[] = [];
    let drawn = 0;
    store.subscribe(() => {
      drawn++;
      const { rows, work } = store.get();
      if (work) seen.push(`${work.what} ${rows.filter(r => r.file).length}/${rows.length}`);
    });
    await store.preview();
    expect(seen[0]).toBe('Reading 0/0');
    expect(seen.at(-1)).toBe('Reading 3/3');
    expect(drawn).toBeLessThan(12);
  }),
);

const file = (name: string, kind: FileView['kind'], folder: string, more: Partial<FileView> = {}): FileView => ({
  id: name,
  name,
  kind,
  folder,
  newName: name,
  why: 'a keyword in the document',
  sure: '',
  size: 1,
  gone: false,
  ...more,
});
const places = { inbox: '_In', review: '_In/Look', folders: ['A', 'B/X', 'B/Y', 'B', 'C'] },
  none = new Set<string>();
test('folders: in the order of the settings, a folder before the ones inside it, then review, then the inbox', () => {
  const list = [
      file('5', 'waiting', '_In'),
      file('4', 'review', '_In/Look'),
      file('10', 'move', 'C'),
      file('2', 'move', 'B/Y'),
      file('1', 'move', 'B'),
      file('3', 'move', 'Z/other'),
      file('6', 'move', 'B/X'),
    ],
    all = groups(told(added(list), list, none), places);
  expect(all.map(g => g.id)).toEqual([
    'folder:B',
    'folder:B/X',
    'folder:B/Y',
    'folder:C',
    'folder:Z/other',
    'review',
    'inbox',
  ]);
  expect(all[1]).toMatchObject({ parent: 'B', name: 'X' });
  expect(tree(all).map(b => [b.name, b.files, b.inside.map(i => `${i.name} ${i.files}`)])).toEqual([
    ['B', 3, ['X 1', 'Y 1']],
    ['C', 1, []],
    ['Z', 1, ['other 1']],
    ['Look', 1, []],
    ['_In', 1, []],
  ]);
  // one colour for a top folder and all inside it, the same whatever else is shown; none for the rest
  expect(all.map(g => shade(g, places))).toEqual([1, 1, 1, 2, -1, -1, -1]);
  const many = { ...places, folders: ['A', 'B', 'C', 'D', 'E', 'F/1', 'F/2'] };
  expect(['A', 'E/x', 'F/2'].map(f => shade({ id: `folder:${f}`, parent: '', name: f, rows: [] }, many))).toEqual([
    0, 4, -1,
  ]);
  expect(all.filter(g => within('folder:B', g.id)).length).toBe(3);
  expect(within('folder:B', 'folder:Bills')).toBe(false);
  expect(within('', 'inbox')).toBe(true);
});
test('rows: order, search, words', () => {
  const rows = added(['b 10.pdf', 'b 9.pdf', 'A.pdf'].map(name => ({ id: name, name })));
  expect(rows.map(r => r.name)).toEqual(['A.pdf', 'b 9.pdf', 'b 10.pdf']);
  expect(fate(rows[0]!)).toBe('not read yet');
  const [r] = told(rows, [file('A.pdf', 'move', 'B/Rechnungen', { newName: 'Müller.pdf' })], none);
  // a name typed on the keyboard finds one that is written decomposed on the disk
  for (const word of ['a.PDF', ' müller ', 'mu\u0308ller', 'rechnungen/mü']) expect(found(r!, word), word).toBe(true);
  expect(found(r!, 'contract')).toBe(false);
  expect(told(rows, [file('A.pdf', 'move', 'A')], new Set(['A.pdf']))[0]!.picked).toBe(false);
  // a preview drops what is not there any more, a sort keeps it
  const now = [file('A.pdf', 'waiting', '_In', { why: 'the model is busy' })];
  expect(settled(rows, now, false, none).length).toBe(1);
  expect(settled(rows, now, true, none).map(x => x.after)).toEqual(['stayed', 'stayed', 'stayed']);
  expect(fate(settled(rows, now, false, none)[0]!)).toBe('waits: the model is busy');
  expect([size(999), size(1500), size(2_340_000), count(1, 'file'), count(0, 'file')]).toEqual([
    '999 bytes',
    '2 KB',
    '2.3 MB',
    '1 file',
    '0 files',
  ]);
});
test('peeks: asked once, the oldest pictures are given up, and a failed look is tried again', async () => {
  let asked: string[] = [],
    broken = true;
  const peeks = new Peeks({
    peek: async (id: string) => {
      asked.push(id);
      if (id === 'text') return { lines: ['Hello'] };
      if (id === 'later' && broken) throw Error('Not in the preview.');
      return new Blob(['png']);
    },
  } as unknown as Server);
  const first = await peeks.get('0');
  expect('url' in first && first.url).toStartWith('blob:');
  expect(await peeks.get('0')).toBe(first);
  expect(await peeks.get('text')).toEqual({ lines: ['Hello'] });
  expect(await peeks.get('later')).toEqual({ why: 'Not in the preview.' });
  broken = false;
  expect('url' in (await peeks.get('later'))).toBe(true);
  expect(asked).toEqual(['0', 'text', 'later', 'later']);
  for (let i = 1; i <= 58; i++) await peeks.get(String(i));
  asked = [];
  await peeks.get('later'); // among the last 60
  await peeks.get('0'); // not any more: its picture is gone
  expect(asked).toEqual(['0']);
  await expect(fetch(first && 'url' in first ? first.url : '')).rejects.toThrow();
});
