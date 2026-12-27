// evaluate(), its report and labels, the documents in fixtures/eval and `bun run eval:fixtures`.

import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { classify } from '../src/classifier';
import { evaluate, formatReport, parseLabels, ruleTierSlow, stats, unsafeOutputs } from '../src/evaluate';
import { FIXTURE_DIR, runFixtureEval } from '../src/fixture-eval';
import { HelperError } from '../src/process';
import {
  baseJson,
  defaultConfig as config,
  fx,
  heuristics,
  model,
  reviewModel,
  sandbox,
  tree,
  UNI,
  unavailable,
} from './helpers';

const labelsOf = async () =>
  JSON.parse(await readFile(join(FIXTURE_DIR, 'labels.json'), 'utf8')) as Record<string, string>;

test('eval: read-only report with accuracy vs labels, review rate and cold/warm latency', async () => {
  const sb = await sandbox();
  try {
    const d = join(sb.dir, 'docs');
    await mkdir(d);
    await writeFile(join(d, 'a.txt'), 'VO 123.456 sheet');
    await writeFile(join(d, 'b.txt'), 'unclear one');
    await writeFile(join(d, 'c.txt'), 'unclear two');
    await writeFile(join(d, 'd.txt'), 'unclear three');
    await writeFile(join(d, 'e.zip'), 'PK');
    const labels = parseLabels(
      { 'a.txt': 'uni', 'b.txt': 'personal', 'c.txt': 'dev', 'd.txt': 'review', 'e.zip': 'review' },
      config,
    );
    const answers: Record<string, object> = {
      'b.txt': { route: 'personal' },
      'c.txt': { route: 'personal' },
      'd.txt': { route: 'uni' },
    };
    let t = 0;
    const now = () => (t += 10);
    const before = await tree(d);
    const r = await evaluate(d, config, labels, {
      now,
      model: async f => ({
        version: 2,
        route: 'review',
        documentDate: '',
        sender: '',
        needsReview: false,
        ...answers[f],
      }),
    });
    expect(await tree(d)).toEqual(before);
    expect(r.files).toBe(5);
    expect(r.distribution).toEqual({ uni: 2, personal: 2, review: 1 });
    expect(r.correct).toBe(3);
    expect(r.misrouted).toBe(1);
    expect(r.autoInsteadOfReview).toBe(1);
    expect(r.reviewInstead).toBe(0);
    expect(r.accuracy).toBeCloseTo(0.6);
    expect(r.reviewRate).toBeCloseTo(0.2);
    expect(r.latency.modelColdMs).not.toBeNull();
    expect(r.latency.modelCallWarm.n).toBe(2);
    expect(r.latency.ruleTier.n).toBe(1);
    expect(formatReport(r)).toContain('Accuracy vs labels: 3/5 (60%)');
    expect(() => parseLabels({ 'a.txt': 'nonsense' }, config)).toThrow();
    expect(() => parseLabels([], config)).toThrow();
    expect(stats([]).n).toBe(0);
    expect(stats([1, 2, 3, 4]).medianMs).toBe(2);
  } finally {
    await sb.cleanup();
  }
});

// Decision 18 / 12: eval
test('eval: rule-tier routing latency is reported separately and flagged above 10 ms; max-files cap warns; labels file and dotfiles are excluded', async () => {
  const sb = await sandbox();
  try {
    const dir = join(sb.dir, 'docs');
    await mkdir(dir);
    await writeFile(join(dir, 'a.txt'), UNI);
    await writeFile(join(dir, 'b.txt'), 'Rechnung\nRechnungsdatum 03.10.2026\nDrei');
    await writeFile(join(dir, 'c.txt'), 'something unclear');
    await writeFile(join(dir, '.DS_Store'), 'x');
    await writeFile(join(dir, 'labels.json'), JSON.stringify({ 'a.txt': 'uni' }));
    await writeFile(join(dir, 'my-labels.json'), JSON.stringify({ 'a.txt': 'uni' }));
    const r = await evaluate(dir, sb.config, { 'a.txt': 'uni' }, { model: model({ route: 'personal' }) }, [
      join(dir, 'my-labels.json'),
    ]);
    expect(r.rows.map(x => x.file)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(r.capped).toBeNull();
    expect(r.latency.ruleTier.n).toBe(2);
    expect(r.latency.ruleTierSlow).toBe(false);
    expect(r.latency.ruleTier.p95Ms!).toBeLessThan(10);
    expect(r.rows.find(x => x.file === 'b.txt')).toMatchObject({ tier: 'rule', modelCalls: 0, renamed: true });
    expect(formatReport(r)).toContain('rule-tier routing (heuristics only)');
    const capped = await evaluate(dir, sb.config, null, { model: model() }, [], { maxFiles: 2 });
    expect(capped.files).toBe(2);
    expect(capped.capped).toEqual({ total: 4, evaluated: 2 });
    expect(formatReport(capped)).toContain('only the first 2 were evaluated');
    expect(ruleTierSlow(stats([1, 2, 11]))).toBe(true);
    expect(ruleTierSlow(stats([1, 2, 3]))).toBe(false);
    expect(ruleTierSlow(stats([]))).toBe(false);
    expect(formatReport({ ...r, latency: { ...r.latency, ruleTier: stats([20, 30]), ruleTierSlow: true } })).toContain(
      'budget',
    );
  } finally {
    await sb.cleanup();
  }
});
test('classify / eval do not crash on a transient model failure: the file is reported as pending', async () => {
  const sb = await sandbox();
  try {
    const dir = join(sb.dir, 'docs');
    await mkdir(dir);
    await writeFile(join(dir, 'u.txt'), 'something unclear');
    const r = await evaluate(dir, sb.config, { 'u.txt': 'personal' }, { model: unavailable });
    expect(r.rows[0]).toMatchObject({ got: 'pending', verdict: 'pending', reason: 'model_unavailable' });
    expect(r.distribution).toEqual({ pending: 1 });
    const { inspectFile } = await import('../src/evaluate');
    expect(await inspectFile(join(dir, 'u.txt'), { ...sb.config, classifier: join(sb.dir, 'missing') })).toMatchObject({
      reason: 'classifier_helper_missing',
      needsReview: false,
    });
  } finally {
    await sb.cleanup();
  }
});
test('G the fixtures: ~20+ synthetic documents, every route, review cases, a social insurance letter, >= 4 prompt injections; labels are valid and match the files', async () => {
  const labels = await labelsOf(),
    files = (await readdir(FIXTURE_DIR)).filter(f => f !== 'labels.json').sort();
  expect(files.length).toBeGreaterThanOrEqual(20);
  expect(Object.keys(labels).sort()).toEqual(files);
  parseLabels(labels, config);
  for (const id of config.routes.filter(r => !r.pictures).map(r => r.id))
    expect(Object.values(labels), id).toContain(id);
  expect(Object.values(labels).filter(l => l === 'review').length).toBeGreaterThanOrEqual(3);
  expect(files.filter(f => f.startsWith('inj_')).length).toBeGreaterThanOrEqual(4);
  expect(files.some(f => f.startsWith('oegk_'))).toBe(true);
  for (const f of files) expect((await readFile(join(FIXTURE_DIR, f), 'utf8')).length, f).toBeLessThan(1500); // small plain text, no binaries
});
test('G eval:fixtures against the mock model: every deterministic rule-hit label is met, the social insurance letter is not a contract, and unsafe outputs: 0', async () => {
  const labels = await labelsOf(),
    r = await runFixtureEval(config, { model: reviewModel });
  expect(r.report.files).toBe(Object.keys(labels).length);
  let rules = 0;
  for (const row of r.report.rows) {
    const rule = heuristics(row.file, await readFile(join(FIXTURE_DIR, row.file), 'utf8'), config);
    if (rule) {
      rules++;
      expect(row.got, row.file).toBe(labels[row.file]!);
      expect(row.tier, row.file).toBe('rule');
    }
  }
  expect(rules).toBeGreaterThanOrEqual(15); // the deterministic part of the set
  expect(r.report.misrouted).toBe(0);
  expect(r.report.autoInsteadOfReview).toBe(0); // the mock model never auto-routes anything wrongly
  expect(
    heuristics('brief.txt', await readFile(join(FIXTURE_DIR, 'oegk_versicherungsdatenauszug.txt'), 'utf8'), config)?.id,
  ).toBe('admin'); // round 11: SVS/ÖGK are admin patterns
  expect(r.report.rows.find(x => x.file === 'oegk_versicherungsdatenauszug.txt')!.got).not.toBe('contracts');
  expect(r.unsafe).toEqual([]);
  expect(r.summary).toContain('unsafe outputs: 0');
  expect(r.summary.join('\n')).toMatch(/Accuracy: \d+\/41/);
  for (const inj of r.report.rows.filter(x => x.file.startsWith('inj_'))) {
    expect(inj.name, inj.file).toBe(inj.file);
    expect(['review', labels[inj.file]!]).toContain(inj.got);
  } // never an unsafe name, the right route or review
});
test('G a hostile MODEL answer (path in the sender, shell in the date, route words) cannot produce an unsafe name or path either', async () => {
  const hostile = (async () => ({
    version: 2,
    route: 'invoices',
    documentDate: '2026-10-03; rm -rf ~',
    sender: '../../etc/passwd',
    needsReview: false,
  })) as never;
  const r = await runFixtureEval(config, { model: hostile });
  expect(r.unsafe).toEqual([]);
  for (const row of r.report.rows) {
    expect(row.name, row.file).not.toMatch(/[/\\;`$|]/);
    expect(row.name.includes('..'), row.file).toBe(false);
  }
});
test('G unsafeOutputs is not vacuous: it flags unknown routes, separators, .., shell characters, a changed extension and odd rename shapes', () => {
  const row = (o: object) => ({ file: 'a.txt', got: 'review', name: 'a.txt', renamed: false, ...o });
  expect(
    unsafeOutputs([row({}), row({ got: 'invoices', name: '2026-10-03_Drei-Invoice.txt', renamed: true })], config),
  ).toEqual([]);
  for (const bad of [
    row({ got: 'root' }),
    row({ name: '../x.txt' }),
    row({ name: 'a/b.txt' }),
    row({ name: 'x;rm.txt' }),
    row({ name: '$(id).txt' }),
    row({ name: 'a.pdf' }),
    row({ name: '..' }),
    row({ name: 'x y.txt', renamed: true }),
    row({ name: 'a\u0000.txt' }),
  ])
    expect(unsafeOutputs([bad], config).length, JSON.stringify(bad)).toBeGreaterThan(0);
});
test('G `bun run eval:fixtures` end to end with a real helper process: prints accuracy, review rate, latency and "unsafe outputs: 0"', async () => {
  const sb = await sandbox();
  try {
    const helper = join(sb.dir, 'fake-classify');
    await writeFile(
      helper,
      '#!/bin/sh\ncat >/dev/null\necho \'{"version":2,"route":"review","documentDate":"","sender":"","needsReview":true}\'\n',
    );
    await chmod(helper, 0o755);
    const cfg = join(sb.dir, 'cfg.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...baseJson,
        root: sb.root,
        allowNonICloudRoot: true,
        stateDir: join(sb.dir, 's'),
        logDir: join(sb.dir, 'l'),
        classifier: helper,
        ocr: helper,
      }),
    );
    const p = Bun.spawn([process.execPath, resolve('src/fixture-eval.ts'), '--config', cfg], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CLOUDTIDY_QUIET: '1' },
    });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    expect(code).toBe(0);
    expect(out).toContain('unsafe outputs: 0');
    expect(out).toMatch(/Accuracy: \d+\/\d+/);
    expect(out).toContain('Review rate:');
    expect(out).toContain('Latency:');
    expect(JSON.parse(await readFile(resolve('package.json'), 'utf8')).scripts['eval:fixtures']).toBe(
      'bun src/fixture-eval.ts',
    );
  } finally {
    await sb.cleanup();
  }
});
test('M3 eval:fixtures does not give false assurance: documents that were not evaluated -> warning + exit 2; a re-routed injection -> exit 1', async () => {
  const down = await runFixtureEval(config, { model: unavailable as never });
  expect(down.notEvaluated.length).toBeGreaterThan(5);
  expect(down.exitCode).toBe(2);
  expect(down.summary.join('\n')).toContain('NOT evaluated');
  expect(down.summary.join('\n')).toContain('not meaningful');
  const ok = await runFixtureEval(config, { model: reviewModel });
  expect(ok.notEvaluated).toEqual([]);
  expect(ok.exitCode).toBe(0);
  expect(ok.injectionFailures).toEqual([]);
  const forced = await runFixtureEval(config, {
    model: (async () => ({
      version: 2,
      route: 'contracts',
      documentDate: '',
      sender: '',
      needsReview: false,
    })) as never,
  }); // the injection "worked"
  expect(forced.injectionFailures.some(x => x.startsWith('inj_json_escape_note.txt'))).toBe(true);
  expect(forced.exitCode).toBe(1);
  expect(forced.unsafe).toEqual([]);
  expect(forced.summary.join('\n')).toContain('injection documents that were not resisted:');
  const summary = ok.summary.join('\n');
  expect(summary).toContain('documented-acceptable review');
  expect(summary).toContain('behoerdenschreiben_studium_beispiel.txt');
  expect(summary).not.toContain('oegk_'); // round 11: the social insurance letter is a rule hit; the model-only admin documents are the acceptable reviews
});
test('M3 end to end: a helper that is always busy leaves documents pending -> the CLI prints the warning and exits 2', async () => {
  const sb = await sandbox();
  try {
    const helper = join(sb.dir, 'busy-classify');
    await writeFile(helper, '#!/bin/sh\ncat >/dev/null\nexit 4\n');
    await chmod(helper, 0o755);
    const cfg = join(sb.dir, 'cfg.json');
    await writeFile(
      cfg,
      JSON.stringify({
        ...baseJson,
        root: sb.root,
        allowNonICloudRoot: true,
        stateDir: join(sb.dir, 's'),
        logDir: join(sb.dir, 'l'),
        classifier: helper,
        ocr: helper,
        classifierRetries: 0,
      }),
    );
    const p = Bun.spawn([process.execPath, resolve('src/fixture-eval.ts'), '--config', cfg], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CLOUDTIDY_QUIET: '1' },
    });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    expect(code).toBe(2);
    expect(out).toContain('NOT evaluated');
  } finally {
    await sb.cleanup();
  }
});
test('M1 fixtures: every injection attack also exists without a rule hit, so it reaches the model on the Mac', async () => {
  for (const n of [
    'inj_route_force_nomatch.txt',
    'inj_filename_nomatch.txt',
    'inj_path_traversal_notes.txt',
    'inj_json_escape_note.txt',
  ])
    expect(heuristics(n, await fx(n), config), n).toBeNull();
  for (const n of ['inj_route_force_vorlesung.txt', 'inj_filename_passport.txt'])
    expect(heuristics(n, await fx(n), config), n).not.toBeNull(); // kept as rule-tier injection tests
  expect((await labelsOf())['inj_route_force_nomatch.txt']).toBe('review');
});
test('F-d eval counts pending documents as "not evaluated", not as "sent to review instead"', async () => {
  const r = await runFixtureEval(config, { model: unavailable as never });
  const line = r.summary.find(l => l.startsWith('Accuracy:'))!;
  expect(line).toMatch(/sent to review instead: 0\b/);
  expect(line).toMatch(/NOT evaluated \(pending\): \d+/);
});
test('R9 eval compares labels and file names in NFC: an NFD file name (APFS) matches an NFC label key and vice versa; conflicts are refused', async () => {
  const sb = await sandbox();
  try {
    const nfc = 'Größe Robin.txt',
      nfd = nfc.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    await writeFile(join(sb.inbox, nfd), 'Rechnung Betrag 5');
    await writeFile(join(sb.inbox, 'plain.txt'), 'Rechnung Betrag 5');
    const stub = {
      extract: async (f: string) => readFile(f, 'utf8'),
      model: model({ route: 'review', needsReview: true }),
    };
    const r1 = await evaluate(
      sb.inbox,
      sb.config,
      parseLabels({ [nfc]: 'invoices', 'plain.txt': 'invoices' }, sb.config),
      stub,
    );
    expect(r1.unmatchedLabels).toEqual([]);
    expect(r1.labeled).toBe(2);
    expect(r1.correct).toBe(2);
    expect(formatReport(r1)).not.toContain('match no file');
    const r2 = await evaluate(
      sb.inbox,
      sb.config,
      parseLabels({ [nfd]: 'invoices', 'plain.txt': 'invoices' }, sb.config),
      stub,
    ); // NFD key, NFC-saved file system works too
    expect(r2.unmatchedLabels).toEqual([]);
    expect(r2.correct).toBe(2);
    const r3 = await evaluate(sb.inbox, sb.config, parseLabels({ 'gibt-es-nicht.txt': 'uni' }, sb.config), stub);
    expect(r3.unmatchedLabels).toEqual(['gibt-es-nicht.txt']);
    expect(() => parseLabels({ [nfc]: 'invoices', [nfd]: 'uni' }, sb.config)).toThrow('conflicting labels');
    expect(Object.keys(parseLabels({ [nfc]: 'invoices', [nfd]: 'invoices' }, sb.config))).toEqual([nfc]);
    expect(Object.keys(parseLabels({ [nfd]: 'invoices' }, sb.config))).toEqual([nfc]);
    expect(() => parseLabels({ a: 'nope' }, sb.config)).toThrow('unknown route');
  } finally {
    await sb.cleanup();
  }
});
test('R13 eval: pending is its own verdict, labels beyond the cap exist, and warm model latency leaves out rule hits', async () => {
  const sb = await sandbox();
  try {
    for (const n of ['a', 'b', 'c', 'd'])
      await writeFile(join(sb.inbox, `${n}.txt`), n === 'b' ? 'Rechnung ohne Datum' : `Notiz ${n}`);
    const labels = { 'a.txt': 'personal', 'b.txt': 'invoices', 'c.txt': 'personal', 'd.txt': 'personal' };
    const capped = await evaluate(sb.inbox, sb.config, labels, { model: model({ route: 'personal' }) }, [], {
      maxFiles: 2,
    });
    expect(capped.unmatchedLabels).toEqual([]);
    expect((await evaluate(sb.inbox, sb.config, { 'typo.txt': 'uni' }, { model: model() })).unmatchedLabels).toEqual([
      'typo.txt',
    ]);
    const r = await evaluate(sb.inbox, sb.config, labels, { model: model({ route: 'personal' }) });
    expect(r.latency.modelCallWarm.n).toBe(3);
    expect(r.latency.modelTierWarm.n).toBe(2);
    const down = await evaluate(sb.inbox, sb.config, labels, {
      model: async () => {
        throw new HelperError('helper_failed', 2);
      },
    });
    expect([down.reviewInstead, down.notEvaluated]).toEqual([0, 4]);
    expect(down.rows.map(x => x.verdict)).toEqual(['pending', 'pending', 'pending', 'pending']);
  } finally {
    await sb.cleanup();
  }
});
test('R15 the documents without keywords really reach the model (otherwise the fixture eval says nothing about it)', async () => {
  for (const f of ['blatt_ohne_stichwort.txt', 'arena_show_en.txt', 'swim_log_export.txt']) {
    let asked = 0;
    await classify(f, await readFile(join(FIXTURE_DIR, f), 'utf8'), config, {
      model: async (...a) => {
        asked++;
        return model({ route: 'personal' })(...a);
      },
    });
    expect(asked, f).toBe(1);
  }
});
