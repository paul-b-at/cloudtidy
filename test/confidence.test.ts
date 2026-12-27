// The model's confidence and doubt are kept for statistics and never decide anything.

import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type ModelCall, parseModelResult } from '../src/classifier';
import { analyze } from '../src/engine';
import { inspectFile } from '../src/evaluate';
import { readHistory } from '../src/history';
import { itemLines } from '../src/report';
import { type RunOptions, runOnce } from '../src/run';
import { stateFiles } from '../src/state';
import { modelStats, statsLines } from '../src/stats';
import { inboxFiles, inSandbox, type Sandbox } from './helpers';

const answer = (route: string, more: object = {}) => ({
  version: 2,
  route,
  documentDate: '',
  sender: '',
  needsReview: route === 'review',
  ...more,
});
const saysByName =
  (by: Record<string, object>): ModelCall =>
  async (name, _t, _c, locked) =>
    locked ? answer(locked) : by[name]!;
const run = (sb: Sandbox, model: ModelCall, o: Partial<RunOptions> = {}) =>
  runOnce(sb.config, { apply: false, notify: false, model, ...o });

test(
  'R20 the rating is optional, and a wrong one is dropped without touching the answer; other unknown keys still fail',
  inSandbox(async ({ config }) => {
    const plain = parseModelResult(answer('uni'), config);
    expect(plain).toEqual({ route: 'uni', needsReview: false, documentDate: null, sender: null });
    expect(parseModelResult(answer('uni', { confidence: 85, doubt: 'several_routes_fit' }), config)).toEqual({
      ...plain!,
      confidence: 85,
      doubt: 'several_routes_fit',
    });
    expect(parseModelResult(answer('uni', { confidence: 100, doubt: 'none' }), config)).toEqual({
      ...plain!,
      confidence: 100,
    });
    for (const bad of [
      { confidence: 101 },
      { confidence: -1 },
      { confidence: 0.5 },
      { confidence: '90' },
      { confidence: null },
      { doubt: 'Text aus dem Dokument' },
      { doubt: 7 },
      { confidence: NaN, doubt: 'constructor' },
    ])
      expect(parseModelResult(answer('uni', bad), config), JSON.stringify(bad)).toEqual(plain);
    expect(parseModelResult(answer('uni', { confidence: 90, extra: 1 }), config)).toBeNull();
    expect(
      parseModelResult({ version: 2, route: 'uni', confidence: 90, doubt: 'none', needsReview: false }, config),
    ).toBeNull();
  }),
);
test(
  'R20 no confidence changes a decision: the same folder, name and reason with 0, 100 and none',
  inSandbox(async ({ config }) => {
    for (const route of ['uni', 'dev', 'review']) {
      const of = async (more: object) => {
        const {
          confidence: _,
          doubt: __,
          routeMs: ___,
          namingMs: ____,
          ...a
        } = await analyze('/x/a.pdf', 'a.pdf', null, config, {
          extract: async () => 'Sommerfest im Garten',
          model: async () => answer(route, more),
        });
        return a;
      };
      const plain = await of({});
      for (const more of [
        { confidence: 0, doubt: 'no_route_fits' },
        { confidence: 100, doubt: 'none' },
        { confidence: 50 },
      ])
        expect(await of(more)).toEqual(plain);
    }
  }),
);
test(
  'R20 the rating is shown per file, survives the cache and is written to the journal; a rule hit has none',
  inSandbox(async sb => {
    for (const n of ['a.txt', 'b.txt', 'c.txt'])
      await writeFile(join(sb.inbox, n), n === 'c.txt' ? 'Mietvertrag' : `Sommerfest ${n}`);
    const m = saysByName({
      'a.txt': answer('personal', { confidence: 85, doubt: 'several_routes_fit' }),
      'b.txt': answer('review', { confidence: 0, doubt: 'too_little_text' }),
    });
    const first = await run(sb, m),
      again = await run(sb, async () => {
        throw Error('asked again');
      }),
      done = await run(sb, m, { apply: true });
    for (const r of [first, again, done])
      expect(r.items.map(i => [i.file, i.confidence, i.doubt])).toEqual([
        ['a.txt', 85, 'several_routes_fit'],
        ['b.txt', 0, 'too_little_text'],
        ['c.txt', undefined, undefined],
      ]);
    const lines = itemLines(first.items);
    expect(lines[0]).toContain(', model 85 % sure (several_routes_fit)');
    expect(lines[1]).toContain(', model 0 % sure (too_little_text)');
    expect(lines[2]).not.toContain('sure');
    expect(
      (await readHistory(stateFiles(sb.config).history)).map(r => r.type === 'move' && [r.confidence, r.doubt]),
    ).toEqual([
      [85, 'several_routes_fit'],
      [0, 'too_little_text'],
      [undefined, undefined],
    ]);
    expect(await inboxFiles(sb)).toEqual([]);
  }),
);
test(
  'R20 stats: per folder with average, lowest and doubts, least sure first; a tampered rating is ignored',
  inSandbox(async sb => {
    expect(statsLines(await modelStats(sb.config), true)).toEqual([
      '0 files decided: 0 by a rule, 0 rated by the model, 0 without a rating.',
    ]);
    for (const n of ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt'])
      await writeFile(join(sb.inbox, n), n === 'f.txt' ? 'Mietvertrag' : `Sommerfest ${n}`);
    await run(
      sb,
      saysByName({
        'a.txt': answer('personal', { confidence: 100, doubt: 'none' }),
        'b.txt': answer('personal', { confidence: 85, doubt: 'several_routes_fit' }),
        'c.txt': answer('review', { confidence: 0, doubt: 'no_route_fits' }),
        'd.txt': answer('review', { confidence: 10, doubt: 'no_route_fits' }),
        'e.txt': answer('personal'),
      }),
    );
    const s = await modelStats(sb.config);
    expect(s).toMatchObject({
      decided: 6,
      byRule: 1,
      unrated: 1,
      folders: [
        { folder: '04_Personal', files: 2, average: 93, lowest: 85, doubts: { several_routes_fit: 1 } },
        { folder: null, files: 2, average: 5, lowest: 0, doubts: { no_route_fits: 2 } },
      ],
    });
    expect(s.files.map(f => f.file)).toEqual(['c.txt', 'd.txt', 'b.txt', 'a.txt']);
    const lines = statsLines(s, false);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain('no folder');
    expect(lines[3]).toContain('2 x no_route_fits');
    expect(statsLines(s, true).join('\n')).toContain('c.txt  →  no folder   [model_uncertain, no_route_fits]');
    const file = stateFiles(sb.config).cache,
      raw = await readFile(file, 'utf8');
    await writeFile(
      file,
      raw
        .replace(/"confidence":\s*85/, '"confidence": 9000')
        .replace(/"doubt":\s*"several_routes_fit"/, '"doubt": "geheim"'),
    );
    const t = await modelStats(sb.config);
    expect(t).toMatchObject({ decided: 6, unrated: 2 });
    expect(JSON.stringify(t)).not.toContain('geheim');
  }),
);
test(
  'R20 the helper asks for the rating only after the route, and `classify` prints it',
  inSandbox(async sb => {
    const swift = await readFile(new URL('../helpers/classify.swift', import.meta.url), 'utf8'),
      form = swift.slice(swift.indexOf('name: "Classification"'), swift.indexOf('let routes = request.routes'));
    expect(form).toContain('"route"');
    expect(form).not.toMatch(/confidence|doubt/);
    const bin = join(sb.dir, 'classify'),
      file = join(sb.dir, 'a.txt');
    await writeFile(
      bin,
      `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify(answer('personal', { confidence: 70, doubt: 'garbled_text' }))}'\n`,
      { mode: 0o755 },
    );
    await writeFile(file, 'Sommerfest');
    expect(await inspectFile(file, { ...sb.config, classifier: bin, learnFromFolders: false })).toMatchObject({
      route: 'personal',
      confidence: 70,
      doubt: 'garbled_text',
    });
  }),
);
