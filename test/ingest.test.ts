// What is picked up from _Inbox and by a sweep, and what is skipped.
import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readHistory } from '../src/history';
import { listCandidates, waitForStable } from '../src/ingest';
import { resolveLayout } from '../src/paths';
import { type RunOptions, runOnce, shown } from '../src/run';
import { stateFiles } from '../src/state';
import { asRoot, inboxFiles, model, personal, put, reachable, sandbox, tree, UNI, UNI_SHORT } from './helpers';

test('blocklisted / ~ entries in the iCloud root are skipped as sweep sources', async () => {
  const sb = await sandbox();
  try {
    for (const n of ['Pages', 'Keynote', 'notes~1.txt', 'ok.txt', '.hidden', 'x.icloud'])
      await writeFile(join(sb.root, n), 'x');
    await mkdir(join(sb.root, 'Numbers'));
    await mkdir(join(sb.root, '_Archiv'));
    const c = await listCandidates(await resolveLayout(sb.config), sb.config, 'root');
    expect(c.files.map(f => f.name)).toEqual(['ok.txt']);
    expect(c.skipped.map(s => `${s.name}:${s.reason}`).sort()).toEqual(
      [
        '.hidden:dotfile',
        '01_Studies:directory',
        '02_Admin & Finance:directory',
        '03_Projects:directory',
        '04_Personal:directory',
        '05_Pictures:directory',
        'Keynote:protected_name',
        'Numbers:directory',
        'Pages:protected_name',
        '_Archiv:directory',
        '_Inbox:directory',
        'notes~1.txt:protected_name',
        'x.icloud:icloud_placeholder',
      ].sort(),
    );
  } finally {
    await sb.cleanup();
  }
});
test('.icloud placeholders, dotfiles, partial downloads and folders are skipped', async () => {
  const sb = await sandbox();
  try {
    for (const n of ['.Rechnung.pdf.icloud', '.DS_Store', 'movie.mp4.crdownload', 'x.part', 'real.txt'])
      await writeFile(join(sb.inbox, n), 'x');

    const c = await listCandidates(await resolveLayout(sb.config), sb.config, 'inbox');
    expect(c.files.map(f => f.name)).toEqual(['real.txt']);
    expect(c.skipped.find(s => s.name === '.Rechnung.pdf.icloud')?.reason).toBe('icloud_placeholder');
    expect(c.skipped.find(s => s.name === 'Needs_Review')?.reason).toBe('directory');
  } finally {
    await sb.cleanup();
  }
});
test('unstable file (still growing) is skipped; stable file passes', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'growing.txt'), 'a');
    await writeFile(join(sb.inbox, 'done.txt'), 'b');
    await writeFile(join(sb.inbox, 'empty.txt'), '');
    const files = ['done.txt', 'empty.txt', 'growing.txt'].map(name => ({ name, path: join(sb.inbox, name) }));
    const sleep = async () => {
      const { appendFile } = await import('node:fs/promises');
      await appendFile(join(sb.inbox, 'growing.txt'), 'more');
    };
    const r = await waitForStable(files, { debounceMs: 5, stabilityRetries: 0 }, sleep);
    // Empty files are stable (they are handled by the empty-file grace logic in run.ts); only the growing file is unstable.
    expect(r.stable.map(s => s.name)).toEqual(['done.txt', 'empty.txt']);
    expect(r.unstable.map(s => s.name)).toEqual(['growing.txt']);
    // a file that stops changing becomes stable on a retry round
    let n = 0;
    const settle = async () => {
      if (n++ === 0) {
        const { appendFile } = await import('node:fs/promises');
        await appendFile(join(sb.inbox, 'growing.txt'), 'x');
      }
    };
    expect((await waitForStable([files[2]!], { debounceMs: 5, stabilityRetries: 2 }, settle)).stable.length).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test('sort --root: a preview never moves, the sort moves exactly the loose files it showed', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.root, 'loose.txt'), UNI);
    await writeFile(join(sb.root, 'mystery.txt'), 'unclear');
    await writeFile(join(sb.root, 'Pages'), 'x');
    await writeFile(join(sb.root, 'a~b.txt'), 'x');
    await writeFile(join(sb.root, '.hidden'), 'x');
    await mkdir(join(sb.root, 'Numbers'));
    await writeFile(join(sb.root, 'Numbers', 'inside.txt'), UNI);
    await mkdir(join(sb.root, '_Archiv'));
    await writeFile(join(sb.root, '_Archiv', 'old.txt'), UNI);
    const before = await tree(sb.root);
    const sweep = (o: { apply: boolean; only?: RunOptions['only'] }) =>
      runOnce(sb.config, { kind: 'root', mode: 'sweep', notify: false, model: model({ needsReview: true }), ...o });
    const preview = await sweep({ apply: false });
    expect(preview.items.map(i => i.file)).toEqual(['loose.txt', 'mystery.txt']);
    expect(await tree(sb.root)).toEqual(before);
    await writeFile(join(sb.root, 'later.txt'), UNI);
    const done = await sweep({ apply: true, only: shown(preview.items) });
    expect(done.counts).toMatchObject({ moved: 1, review: 1 });
    expect(await reachable(join(sb.root, 'later.txt'))).toBe(true);
    expect(await reachable(join(sb.root, '01_Studies', 'loose.txt'))).toBe(true);
    expect(await reachable(join(sb.review, 'mystery.txt'))).toBe(true);
    expect((await tree(sb.root)).filter(l => /Pages|a~b|\.hidden|Numbers|_Archiv/.test(l))).toEqual(
      before.filter(l => /Pages|a~b|\.hidden|Numbers|_Archiv/.test(l)),
    );
    expect((await readHistory(stateFiles(sb.config).history)).every(h => h.type === 'move' && h.mode === 'sweep')).toBe(
      true,
    );
  } finally {
    await sb.cleanup();
  }
});
test('N-12 guard: a file with a bidi-override name is skipped as unsafe_name, not an error on every run', async () => {
  const sb = await sandbox();
  try {
    await writeFile(join(sb.inbox, 'Rechnung\u202Efdp.exe.txt'), 'VO 123.456 exercise');
    await put(sb, 'ok.txt', 'VO 123.456 exercise');
    const r = await runOnce(sb.config, {
      apply: true,
      now: () => 1_000_000_000_000,
      sleep: async () => {},
      model: personal,
    });
    expect(r.skipped.map(s => s.reason)).toContain('unsafe_name');
    expect(r.counts.errors).toBe(0);
    expect(r.counts.moved).toBe(1);
  } finally {
    await sb.cleanup();
  }
});
test('2 an unreadable file is an error with its code in every mode, and the other files are still sorted', async () => {
  if (asRoot) return;
  const sb = await sandbox();
  try {
    await put(sb, 'locked.txt', UNI_SHORT);
    await put(sb, 'ok.txt', UNI_SHORT);
    await chmod(join(sb.inbox, 'locked.txt'), 0o000);
    for (const o of [{ apply: false }, { apply: true }]) {
      const r = await runOnce(sb.config, { ...o, model: model() });
      expect(r.items.find(i => i.file === 'locked.txt')).toMatchObject({
        outcome: 'error',
        reason: 'source_unreadable:EACCES',
        destination: '_Inbox/locked.txt',
      });
      expect(r.counts.errors).toBe(1);
    }
    expect(await inboxFiles(sb)).toEqual(['locked.txt']);
    expect(await readdir(join(sb.root, '01_Studies'))).toEqual(['ok.txt']);
  } finally {
    await sb.cleanup();
  }
});
