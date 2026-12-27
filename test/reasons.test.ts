// Sentences for people: every reason has one, and the view puts each file into the right block.
import { expect, test } from 'bun:test';
import { DOUBTS } from '../src/classifier';
import { type Item, OPEN } from '../src/engine';
import { known, sentence, sureness, why } from '../src/reasons';
import type { RunReport } from '../src/run';
import { groups, viewRun } from '../src/view';
import { defaultConfig as config } from './helpers';

const item = (o: Partial<Item>): Item =>
  ({
    file: 'a.txt',
    destination: '01_Studies/a.txt',
    action: 'move',
    outcome: 'planned',
    tier: 'rule',
    route: 'uni',
    reason: 'rule_match',
    renamed: false,
    cached: false,
    sha256: 'x',
    ...o,
  }) as Item;
const report = (items: Item[], o: Partial<RunReport> = {}) =>
  ({
    items,
    skipped: [],
    inboxReadable: true,
    model: { available: true, reason: 'available' },
    recovered: { recovered: 0, aborted: 0 },
    budget: null,
    ...o,
  }) as unknown as RunReport;
const text = (items: Item[], o: Partial<RunReport> = {}, view = {}) =>
  viewRun(report(items, o), config, { applied: false, demo: false, ...view })
    .map(l => l.text)
    .join('\n');

test('every verdict on the content and every doubt has a sentence', () => {
  for (const code of OPEN.keys()) expect(known(code), code).toBe(true);
  for (const doubt of DOUBTS) expect(sureness({ confidence: 50, doubt })).not.toContain('_');
  expect(known('toString')).toBe(false);
  expect(sentence('something_new:x', config)).toBe('something_new:x');
});
test('codes with parameters name the folder, the step, the first cause', () => {
  expect(sentence('model_route_unverified:admin', config)).toContain('02_Admin & Finance');
  expect(sentence('extraction_failed:ocr:locked', config)).toBe('the PDF is locked with a password');
  expect(sentence('extraction_failed:ocr:exit:3', config)).toBe('the file could not be read');
  expect(sentence('folder_missing:01_Studies', config)).toBe('the folder 01_Studies does not exist');
  expect(sentence('deferred_too_long:model_unavailable', config)).toBe(
    'tried for too long: the model is not available right now',
  );
  expect(why(item({ outcome: 'skipped', detail: 'changed_since_preview' }), config)).toContain('since the preview');
  expect(
    why(item({ reason: 'model_uncertain', detail: 'fits 04_Personal? like Letter 1.txt', route: null }), config),
  ).toBe('not clear what it is, but it looks like the files in 04_Personal');
  expect(why(item({ reason: 'model_suggestion', confidence: 95, doubt: 'several_routes_fit' }), config)).toBe(
    'the model recognised it (95 % sure, several folders fit)',
  );
});
test('the view: folders in the order of the config, then review, waiting, problems; the last line counts them', () => {
  const items = [
    item({ file: 'z.txt', destination: '04_Personal/z.txt' }),
    item({ file: 'bill.pdf', destination: '02_Admin & Finance/Invoices/2026-01-01_Shop-Invoice.pdf' }),
    item({ file: 'r.txt', action: 'review', destination: '_Inbox/Needs_Review/r.txt', reason: 'empty_text' }),
    item({ file: 'w.txt', outcome: 'pending', reason: 'model_busy', action: 'defer' }),
    item({ file: 'e.txt', outcome: 'error', reason: 'source_unreadable:EACCES' }),
    item({ file: 'h.txt', outcome: 'skipped', detail: 'held_after_undo' }),
  ];
  const g = groups(items, config);
  expect(g.folders.map(f => f.folder)).toEqual(['02_Admin & Finance/Invoices', '04_Personal']);
  expect([g.review, g.waiting, g.trouble, g.held].map(l => l.map(i => i.file))).toEqual([
    ['r.txt'],
    ['w.txt'],
    ['e.txt'],
    ['h.txt'],
  ]);
  const t = text(items);
  expect(t).toContain('02_Admin & Finance/Invoices\n  bill.pdf  → 2026-01-01_Shop-Invoice.pdf');
  expect(t).toContain('2 files would move, 1 to _Inbox/Needs_Review, 1 waiting, 1 with a problem.');
  expect(t).not.toContain('h.txt');
  expect(text(items, {}, { verbose: true })).toContain('h.txt');
  expect(text([])).toBe('Nothing to sort in _Inbox.');
});
test('the view says what to do when something is missing', () => {
  const has = (o: Partial<Item>, r: Partial<RunReport> = {}) => text([item({ outcome: 'pending', ...o })], r);
  expect(has({ reason: 'ocr_helper_missing' })).toMatch(/text recognition is not ready.*setup/);
  expect(has({ reason: 'classifier_helper_missing:not_executable' })).toMatch(/model helper is not ready.*setup/);
  const off = { model: { available: false, reason: 'apple_intelligence_not_enabled' } };
  expect(has({ reason: 'model_unavailable' }, off)).toMatch(/not available \(apple_intelligence_not_enabled\).*doctor/);
  expect(text([item({ action: 'review', reason: 'folder_missing:01_Studies' })])).toMatch(/setup --folders/);
  expect(text([], { budget: { left: 3, elapsedSeconds: 300 } } as Partial<RunReport>)).toContain(
    '3 files not looked at',
  );
});
