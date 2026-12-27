import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkModel } from './classifier';
import { type Config, oneFileMaxSeconds, worstCaseLockSeconds } from './config';
import { exclusiveRename, type RenameOptions } from './fsx';
import { pendingIntents, readRawHistory } from './history';
import { taxonomy } from './init';
import { agentProblems, agentState, type Exec, installedPlist, isVersionedBunPath, realExec } from './install';
import { isICloudRoot, type Layout, resolveLayout } from './paths';
import { HelperError, helperState, locked, runLocked, SANDBOX } from './process';
import { type Settings, variableFor } from './settings';
import { readStatus, stateFiles } from './state';

/** `warn`: an optional check that failed in a way worth noticing (shown as `!`, not as the neutral `·`). */
export interface Check {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
  warn?: boolean;
}
const ok = (p: string, mode: number) =>
  access(p, mode).then(
    () => true,
    () => false,
  );
/**
 * No-clobber rename probe on the volume that really matters: a dot-prefixed probe folder inside `_Inbox` (same volume/filesystem as the
 * files that get moved; iCloud may not support RENAME_EXCL the way a temp dir does). Creates and removes only its own files.
 */
export async function probeExclusiveRename(
  layout: Layout,
  opts: RenameOptions = {},
): Promise<{ ok: boolean; detail: string; native?: boolean }> {
  const dir = join(layout.inbox, `.cloudtidy-probe-${process.pid}-${Math.random().toString(36).slice(2, 8)}`),
    a = join(dir, 'a'),
    b = join(dir, 'b'),
    c = join(dir, 'c');
  let made = false;
  try {
    await mkdir(dir);
    made = true;
    await writeFile(a, '1');
    await writeFile(b, '2');
    let backend = 'native';
    const clash = await exclusiveRename(a, b, {
      ...opts,
      onBackend: x => {
        backend = x;
        opts.onBackend?.(x);
      },
    });
    if (clash !== 'exists')
      return { ok: false, detail: `RENAME_EXCL not enforced on ${layout.inbox}'s volume (result: ${clash})` };
    const free = await exclusiveRename(a, c, opts);
    if (free !== 'ok') return { ok: false, detail: `exclusive rename into a free name failed (${free})` };
    return {
      ok: true,
      native: backend === 'native',
      detail:
        backend === 'native'
          ? 'OS-level (renamex_np / renameat2) verified in the inbox'
          : 'WARNING: the NON-ATOMIC lstat+rename fallback is active; OS-level exclusive rename is NOT verified, a race can overwrite a file',
    };
  } catch (e) {
    return {
      ok: false,
      detail: `probe failed: ${(e as NodeJS.ErrnoException).code ?? 'error'} (cannot write to the inbox?)`,
    };
  } finally {
    if (made) {
      for (const f of [a, b, c]) await rm(f, { force: true }).catch(() => {});
      await rmdir(dir).catch(() => {});
    }
  }
}
/** The text of the generated smoke-test PDF; the helper must return it (>= 30 characters, so the PDF text layer is used). */
export const OCR_SMOKE_TEXT = 'cloudtidy ocr smoke test CT4711 ok';
/** A minimal one-page PDF whose text layer is OCR_SMOKE_TEXT (valid xref, Helvetica), black on white, so that a picture of it can be read too. */
export function smokePdf(): Buffer {
  const stream = `1 g 0 0 400 200 re f 0 g BT /F1 20 Tf 40 100 Td (${OCR_SMOKE_TEXT}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** Really run the OCR helper (own spawn, own temp folder, removed again) on a generated PDF. Never touches iCloud or the user's files. */
export async function ocrSmoke(config: Config, exec: Exec = realExec): Promise<{ ok: boolean; detail: string }> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'cloudtidy-ocr-'));
    const pdf = join(dir, 'smoke.pdf');
    await writeFile(pdf, smokePdf());
    const read = (f: string) => runLocked(config.ocr, [f], '', config.timeoutMs, 65536, f),
      out = await read(pdf);
    if (!out.includes('CT4711'))
      return { ok: false, detail: `ran, but did not return the known text (${out.trim().length} characters)` };
    // The same page as a phone photo. It goes through other parts of macOS, and a missing one gives no error but no text either.
    const photo = join(dir, 'smoke.heic'),
      made = await exec(['/usr/bin/sips', '-s', 'format', 'heic', pdf, '--out', photo]).catch(() => ({ code: 1 }));
    if (made.code !== 0) return { ok: true, detail: 'generated PDF read back; text in pictures not tested here' };
    return (await read(photo)).includes('CT4711')
      ? { ok: true, detail: 'generated PDF and photo read back' }
      : {
          ok: false,
          detail:
            'finds no text in a generated photo: scans would end up as pictures. Please report your macOS version and what "bun scripts/lock-in.ts" prints',
        };
  } catch (e) {
    const d = e instanceof HelperError ? (e.diag ?? e.message) : 'error';
    return {
      ok: false,
      detail: `helper failed: ${d.replace(/[^A-Za-z0-9_.:|-]/g, '').slice(0, 80)}${e instanceof HelperError && e.message === 'helper_unavailable' ? ' (cannot be started: check permissions, quarantine/signature, run cloudtidy setup)' : ''}`,
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
/** The real profile on a real program: it may read its one document, and not the file next to it. */
async function lockInWorks(exec: Exec): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), 'cloudtidy-lock-'));
  try {
    const [mine, other] = [join(dir, 'mine'), join(dir, 'other')];
    await writeFile(mine, 'x');
    await writeFile(other, 'x');
    const read = async (f: string) => {
      const [c, a] = await locked('/bin/cat', [f], '/dev/null', mine);
      return (await exec([c, ...a]).catch(() => ({ code: 1 }))).code === 0;
    };
    return (await read(mine)) && !(await read(other));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
/** Read-only diagnostics except the probe above (own dot-folder in _Inbox, removed again). Never creates taxonomy folders. */
export async function doctor(
  config: Config,
  exec: Exec = realExec,
  o: { home?: string; configPath?: string; settings?: Settings } = {},
): Promise<Check[]> {
  const checks: Check[] = [],
    add = (name: string, pass: boolean, required: boolean, detail: string, warn = false) =>
      checks.push({ name, ok: pass, required, detail, ...(warn ? { warn: true } : {}) });
  if (o.settings) {
    const { file, from } = o.settings,
      set = Object.entries(from).filter(([k]) => variableFor(k));
    add(
      'settings',
      true,
      false,
      `${file}${(await ok(file, constants.F_OK)) ? '' : ' (does not exist: defaults)'}${set.length ? `; ${set.map(([k, v]) => `${k} from ${v.label === file ? 'there' : v.label}`).join(', ')}` : ''}`,
    );
  }
  const darwin = process.platform === 'darwin',
    major = Number.parseInt(release(), 10);
  add('macOS 26+', darwin && major >= 25, true, darwin ? `Darwin ${release()}` : `not macOS (${process.platform})`);
  // Apple Foundation Models need Apple silicon, and a bun running under Rosetta (x64) cannot give the helper access to the model.
  const translated = darwin
    ? (
        await exec(['/usr/sbin/sysctl', '-n', 'sysctl.proc_translated']).catch(() => ({ code: 1, output: '' }))
      ).output.trim() === '1'
    : false;
  add(
    'native Apple silicon (arm64, not Rosetta)',
    process.arch === 'arm64' && !translated,
    true,
    `${process.arch}${translated ? ', running under Rosetta: install Bun for arm64 (https://bun.sh), then: cloudtidy auto restart' : ''}`,
  );
  const clsState = await helperState(config.classifier);
  add(
    'classifier helper built',
    clsState === 'ok',
    true,
    clsState === 'ok' ? config.classifier : `${config.classifier}: ${clsState} (build it with: cloudtidy setup)`,
  );
  if (darwin) {
    const ok = await lockInWorks(exec);
    add(
      'helpers run locked in (no network, no changes to files)',
      ok,
      false,
      ok
        ? 'helpers/sandbox.sb: one test file could be read, the one next to it could not'
        : `${SANDBOX} does not work here (missing, or cloudtidy itself runs in a sandbox); documents that need a helper wait in the inbox`,
      !ok,
    );
  }
  const model = await checkModel(config);
  add('Apple Foundation Model available', model.available, true, model.reason);
  const ocrState = await helperState(config.ocr),
    ocrBuilt = ocrState === 'ok';
  add(
    'OCR helper built',
    ocrBuilt,
    true,
    ocrBuilt ? config.ocr : `${config.ocr}: ${ocrState} (build it with: cloudtidy setup)`,
  );
  if (ocrBuilt) {
    const smoke = await ocrSmoke(config, exec);
    add('OCR helper works (smoke test)', smoke.ok, true, smoke.detail);
  }
  let inboxOk = false,
    detail = config.root,
    layout: Layout | null = null;
  try {
    layout = await resolveLayout(config);
    inboxOk = (await lstat(layout.inbox)).isDirectory() && (await ok(layout.inbox, constants.R_OK));
    detail = layout.inbox;
  } catch (e) {
    detail = (e as Error).message;
  } // e.g. `root folder not found: <path>`
  add('_Inbox readable', inboxOk, true, detail);
  if (layout) {
    const icloud = await isICloudRoot(layout);
    add(
      'root is iCloud Drive',
      icloud || config.allowNonICloudRoot,
      false,
      icloud
        ? layout.root
        : `${layout.root} is not under ~/Library/Mobile Documents/com~apple~CloudDocs: apply modes will refuse${config.allowNonICloudRoot ? ' (allowNonICloudRoot is true)' : ''}`,
    );
    const missing: string[] = [];
    for (const rel of taxonomy(config))
      if (
        !(await lstat(join(layout.root, rel)).then(
          s => s.isDirectory() && !s.isSymbolicLink(),
          () => false,
        ))
      )
        missing.push(rel);
    add(
      'taxonomy folders exist (buckets, sub-folders, Needs_Review)',
      missing.length === 0,
      true,
      missing.length
        ? `missing: ${missing.join(', ')}. Their files go to review until then. Wait until iCloud Drive has synced, then: cloudtidy setup`
        : `all ${taxonomy(config).length} folders present`,
    );
  }
  const probe =
    inboxOk && layout
      ? await probeExclusiveRename(layout)
      : { ok: false, detail: 'needs a readable inbox on the real volume' };
  add(
    'exclusive no-clobber rename (on the iCloud volume)',
    probe.ok && probe.native !== false,
    true,
    probe.ok ? probe.detail : `${probe.detail}; cloudtidy refuses to move files`,
  );
  let dir = config.stateDir;
  while (!(await ok(dir, constants.F_OK)) && dirname(dir) !== dir) dir = dirname(dir);
  add('state dir writable', await ok(dir, constants.W_OK), true, config.stateDir);
  const agent = await agentState(exec, o.home),
    plist = agent.installed ? await installedPlist(o.home) : null;
  add('LaunchAgent installed', agent.installed, false, agent.plist);
  add(
    'LaunchAgent loaded',
    agent.loaded && agent.installed,
    false,
    agent.loaded
      ? agent.installed
        ? 'loaded'
        : 'still loaded although its plist file is gone. Stop it with: cloudtidy auto off'
      : 'not loaded',
    agent.loaded && !agent.installed,
  );
  if (plist) {
    const p = await agentProblems(plist, o.configPath);
    add('LaunchAgent runs this checkout', !p.script, false, p.script ?? plist.script!, true);
    add(
      'LaunchAgent config exists',
      !p.config,
      false,
      p.config ?? `${plist.configPath}${p.otherConfig ? ` (not the config checked here: ${o.configPath})` : ''}`,
      true,
    );
    const bunOk = !!plist.bun && !isVersionedBunPath(plist.bun) && (await ok(plist.bun, constants.X_OK));
    add(
      'LaunchAgent bun path is stable',
      bunOk,
      false,
      bunOk
        ? plist.bun!
        : `${plist.bun ?? 'missing'} is versioned or no longer exists (brew upgrade?). Fix it with: cloudtidy auto restart`,
    );
  }
  const dangling = await readRawHistory(stateFiles(config).history).then(
    r => pendingIntents(r).length,
    () => -1,
  );
  add(
    'history journal has no unresolved moves',
    dangling === 0,
    false,
    dangling === 0
      ? 'clean'
      : dangling > 0
        ? `${dangling} move(s) were interrupted. The next "sort" settles them; "list history" shows the files`
        : 'history file unreadable',
  );
  add(
    'run time budget bounds the lock',
    true,
    false,
    `maxRunSeconds ${config.maxRunSeconds}s, checked before each file; one file takes at most ~${oneFileMaxSeconds(config)}s, so the lock is held for at most ~${worstCaseLockSeconds(config)}s (LaunchAgent interval ${config.daemon.intervalSec}s${worstCaseLockSeconds(config) > config.daemon.intervalSec ? `: a long run makes the triggers during it skip` : ''})`,
  );
  const st = await readStatus(config);
  if (st) {
    add(
      'last run: file errors',
      !st.counts?.errors,
      false,
      st.counts?.errors
        ? `${st.counts.errors} file(s) ended in an error (rollback_failed, folder_missing for Needs_Review, history/io): see the log and "cloudtidy list"`
        : 'none',
      true,
    );
    if (st.budget?.hit)
      add(
        'last run: time budget',
        false,
        false,
        `the last ${st.budget.streak} run(s) in a row stopped at the ${config.maxRunSeconds}s budget (${st.budget.left} file(s) left in the latest): more files arrive than one run can handle, or the model is slow; raise maxRunSeconds`,
        true,
      );
    add(
      'last run: model reachable',
      !!st.model?.available,
      false,
      `${st.context} run at ${st.time}: ${st.model ? `${st.model.available ? 'available' : 'unavailable'} (${st.model.reason})` : 'not checked'}`,
    );
    add('last run: _Inbox readable', st.inboxReadable, false, `${st.context} context`);
    const launchd = st.context === 'launchd';
    add(
      'LaunchAgent context has reached the model',
      launchd && !!st.model?.available,
      false,
      !launchd
        ? `not known: the last run was interactive (${agent.installed ? '' : 'turn on background sorting, then '}wait for a background run and check again)`
        : st.model?.available
          ? 'verified by a daemon run'
          : 'the last daemon run could not reach it',
    );
  } else add('LaunchAgent context has reached the model', false, false, 'no run recorded yet');
  return checks;
}
export const checkLine = (c: Check) => `${c.ok ? '✓' : c.required ? '✗' : c.warn ? '!' : '·'} ${c.name}: ${c.detail}`;
