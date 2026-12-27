// Preview and --apply take one path (place()), and a preview can only look (findTarget()).

import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fingerprint, sha256File } from '../src/fsx';
import { readHistory } from '../src/history';
import { findTarget, moveNoClobber } from '../src/mover';
import { resolveLayout } from '../src/paths';
import { renderReport } from '../src/report';
import { type RunOptions, runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import { healthy, inboxFiles, inSandbox, look, model, put, type Sandbox, sandbox, tree, UNI } from './helpers';

const BILL = 'Mietvertrag';
const DIR = '02_Admin & Finance/Contracts';
/** What a preview promises and what --apply then does, apart from the outcome itself. */
const both = async (sb: Sandbox, o: Partial<RunOptions> = {}) => {
  const plan = (await look(sb, o)).items,
    done = (await look(sb, { ...o, apply: true })).items,
    same = (i: (typeof plan)[number]) => {
      const { outcome: _, cached: __, ...rest } = i;
      return rest;
    };
  expect(plan.map(same)).toEqual(done.map(same));
  return { plan, done };
};

test('dry-run never mutates the iCloud tree (also for review items)', async () => {
  const sb = await sandbox();
  try {
    await put(sb, 'sheet.txt', UNI);
    await put(sb, 'mystery.txt', 'something unclear');
    await put(sb, '.x.pdf.icloud', '');
    await symlink('/etc/passwd', join(sb.inbox, 'l.txt'));
    const before = await tree(sb.root);
    const r = await runOnce(sb.config, { apply: false, model: model({ needsReview: true }) });
    expect(r.mode).toBe('dry-run');
    expect(r.items.map(i => `${i.file}:${i.action}:${i.destination}`)).toEqual([
      'mystery.txt:review:_Inbox/Needs_Review/mystery.txt',
      'sheet.txt:move:01_Studies/sheet.txt',
    ]);
    expect(await tree(sb.root)).toEqual(before);
    expect(await readdir(sb.review)).toEqual([]);
    expect(await readHistory(stateFiles(sb.config).history)).toEqual([]);
  } finally {
    await sb.cleanup();
  }
});
test('D previews show the review (folder_missing:<path>) that --apply produces, and a review never carries `renamed`', async () => {
  const sb = await sandbox();
  try {
    await rm(join(sb.root, '02_Admin & Finance'), { recursive: true });
    await put(sb, 'k2.txt', 'Kontoauszug Oktober 2026\nDatum 31.10.2026\nWiener Städtische');
    const on = { ...sb.config, naming: { datePrefix: true } };
    const want = {
      action: 'review',
      reason: 'folder_missing:02_Admin & Finance',
      renamed: false,
      destination: '_Inbox/Needs_Review/k2.txt',
    };
    const r = await runOnce(on, { apply: false, model: healthy as never });
    expect(r.items[0]).toMatchObject(want);
    expect(renderReport(r, false).out.join('\n')).not.toContain('renamed');
    const sweepPrev = await runOnce(on, { apply: false, kind: 'root', mode: 'sweep', model: healthy as never });
    expect(sweepPrev.items.filter(i => i.file === 'k2.txt')).toEqual([]); // (sweep looks at the root, not _Inbox)
    const applied = await runOnce(on, { apply: true, model: healthy as never });
    expect(applied.items[0]).toMatchObject({ ...want, outcome: 'review' });
    expect(await readdir(sb.review)).toEqual(['k2.txt']);
  } finally {
    await sb.cleanup();
  }
});
test('D a sweep preview shows folder_missing too; a missing Needs_Review is reported in the preview', async () => {
  const sb = await sandbox();
  try {
    await rm(join(sb.root, '01_Studies'), { recursive: true });
    await writeFile(join(sb.root, 'loose.txt'), 'VO 123.456 exercise');
    const p = await runOnce(sb.config, { apply: false, kind: 'root', mode: 'sweep', model: healthy as never });
    expect(p.items.find(i => i.file === 'loose.txt')).toMatchObject({
      action: 'review',
      reason: 'folder_missing:01_Studies',
      renamed: false,
    });
    await rm(sb.review, { recursive: true });
    await put(sb, 'a.txt', 'unclear');
    const q = await runOnce(sb.config, { apply: false, model: model({ needsReview: true }) as never });
    expect(q.items.find(i => i.file === 'a.txt')!.detail ?? '').toContain('Needs_Review');
  } finally {
    await sb.cleanup();
  }
});
test(
  'R19 a preview shows the name and the duplicate that --apply finds in the folder, and moves nothing',
  inSandbox(async sb => {
    const dir = join(sb.root, ...DIR.split('/'));
    await writeFile(join(dir, 'a.txt'), `${BILL} alt`);
    await writeFile(join(dir, 'b.txt'), BILL);
    for (const n of ['a.txt', 'b.txt']) await writeFile(join(sb.inbox, n), BILL);
    await look(sb);
    expect(await inboxFiles(sb)).toEqual(['a.txt', 'b.txt']);
    expect(await readdir(sb.review)).toEqual([]);
    const { plan, done } = await both(sb);
    expect(plan.map(i => [i.outcome, i.destination, i.reason])).toEqual([
      ['planned', `${DIR}/a (2).txt`, 'rule_match'],
      ['planned', '_Inbox/Needs_Review/b.txt', `duplicate_of_existing:${DIR}/b.txt`],
    ]);
    expect(done.map(i => i.outcome)).toEqual(['moved', 'duplicate']);
  }),
);
test(
  'R19 new files that want the same name get it one after the other in a preview too',
  inSandbox(async sb => {
    const r = { route: 'invoices', needsReview: false },
      bill = (n: number) => `Rechnung\nRechnungsdatum: 03.10.2026\nAbsender: Drei Austria\nBetrag ${n}`;
    for (const [n, s] of [
      ['a.txt', bill(1)],
      ['b.txt', bill(2)],
      ['c.txt', bill(1)],
    ] as const)
      await writeFile(join(sb.inbox, n), s);
    const { plan, done } = await both(sb, { model: model(r) }),
      names = plan.map(i => i.destination.split('/').pop());
    expect(names[1]).toBe(names[0]!.replace('.txt', ' (2).txt'));
    expect(plan[2]).toMatchObject({ action: 'review', destination: '_Inbox/Needs_Review/c.txt' });
    expect(plan[2]!.reason).toStartWith('duplicate_of_existing:');
    expect(done.map(i => i.outcome)).toEqual(['moved', 'moved', 'duplicate']);
  }),
);
test(
  'R19 the same reason in preview and --apply when a folder is missing, a link, on another volume or not readable',
  inSandbox(async sb => {
    const dir = join(sb.root, ...DIR.split('/')),
      put = () => writeFile(join(sb.inbox, 'a.txt'), BILL);
    await put();
    await rm(dir, { recursive: true });
    expect((await both(sb)).plan[0]).toMatchObject({
      action: 'review',
      reason: `folder_missing:${DIR}`,
      destination: '_Inbox/Needs_Review/a.txt',
    });
    await rm(join(sb.review, 'a.txt'));
    await put();
    await symlink(sb.dir, dir);
    expect((await both(sb)).plan[0]).toMatchObject({ action: 'review', reason: 'destination_unsafe' });
    await rm(join(sb.review, 'a.txt'));
    await rm(dir);
    await mkdir(dir);
    await put();
    expect(
      (
        await both(sb, {
          deviceOf: async d => (d.endsWith('Contracts') ? -1 : (await import('node:fs')).statSync(d).dev),
        })
      ).plan[0],
    ).toMatchObject({ action: 'review', reason: 'exdev' });
    if (process.getuid?.() === 0) return; // root reads everything
    await rm(join(sb.review, 'a.txt'));
    await put();
    for (const mode of [0, 0o444]) {
      await chmod(dir, mode);
      try {
        expect((await both(sb)).done[0]).toMatchObject({ outcome: 'error', reason: 'destination_unreadable:EACCES' });
      } finally {
        await chmod(dir, 0o755);
      }
    }
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  }),
);
test(
  'R19 a missing Needs_Review is an error in both, and the file stays',
  inSandbox(async sb => {
    await writeFile(join(sb.inbox, 'a.txt'), 'Sommerfest');
    await rm(sb.review, { recursive: true });
    const { plan, done } = await both(sb);
    for (const i of [plan[0]!, done[0]!])
      expect(i).toMatchObject({
        action: 'review',
        outcome: 'error',
        detail: 'folder_missing:_Inbox/Needs_Review',
      });
    expect(await inboxFiles(sb)).toEqual(['a.txt']);
  }),
);
test(
  'R19 names that a preview has given away count as taken in any spelling; a name that is lost again and again is given up after three more looks',
  inSandbox(async sb => {
    const destDir = join(sb.root, '01_Studies'),
      src = join(sb.inbox, 'ä.txt');
    await writeFile(src, 'mine');
    const req = {
        layout: await resolveLayout(sb.config),
        config: sb.config,
        kind: 'inbox' as const,
        src,
        snapshot: (await fingerprint(src))!,
        sha256: await sha256File(src),
        destDir,
        name: 'ä.txt',
      },
      promised = new Map([[join(destDir, 'Ä.txt').normalize('NFC').toLowerCase(), 'other']]);
    expect(await findTarget({ ...req, promised })).toMatchObject({ kind: 'free', n: 2 });
    expect(await findTarget({ ...req, promised: new Map() })).toMatchObject({ kind: 'free', n: 1 });
    const tried: string[] = [],
      r = await moveNoClobber({
        ...req,
        journal: {
          intent: async to => {
            if (tried.length < 4) await writeFile(to, 'rival');
            tried.push(to);
            if (tried.length > 9) throw Error('no end');
            return 'x';
          },
          commit: async () => {},
          abort: async () => {
            await rm(tried.at(-1)!);
          },
        },
      });
    expect(tried).toEqual([...Array(4).fill(join(destDir, 'ä.txt')), join(destDir, 'ä (2).txt')]);
    expect(r).toEqual({ kind: 'moved', to: join(destDir, 'ä (2).txt') });
  }),
);
