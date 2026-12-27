/**
 * Which system services does the text recognition need on this version of macOS? For helpers/sandbox.sb, after `bun run build:helpers`:
 *   bun scripts/lock-in.ts [pictures and scans with text ...]
 * Compares every result with and without the lock-in, also with --thorough, --picture and --photo. If one differs, it reads from the system log what was refused and finds the
 * smallest list that helps. Look at what such a service can do before allowing it: a helper that stops needing it is better.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { smokePdf } from '../src/doctor';
import { lockIn } from '../src/process';

const ocr = resolve(import.meta.dir, '../bin/ocr'),
  profile = resolve(import.meta.dir, '../helpers/sandbox.sb'),
  dir = await mkdtemp(join(tmpdir(), 'cloudtidy-lock-'));
const sh = async (...argv: string[]) => {
  const p = Bun.spawn(argv, { stdout: 'pipe', stderr: 'ignore', timeout: 90_000 });
  return { out: (await new Response(p.stdout).text()).trim(), code: await p.exited };
};
/** A photo and a scan (a PDF without a text layer). */
const samples = async () => {
  const [text, photo, png, scan] = ['a.pdf', 'photo.heic', 'a.png', 'scan.pdf'].map(n => join(dir, n)) as [
    string,
    string,
    string,
    string,
  ];
  await writeFile(text, smokePdf());
  await sh('/usr/bin/sips', '-s', 'format', 'heic', text, '--out', photo);
  await sh('/usr/bin/sips', '-s', 'format', 'png', text, '--out', png);
  await sh('/usr/bin/sips', '-s', 'format', 'pdf', png, '--out', scan);
  return [photo, scan];
};
try {
  const files = process.argv.length > 2 ? process.argv.slice(2).map(f => resolve(f)) : await samples(),
    rules = await readFile(profile, 'utf8');
  const run = async (args: string[], file: string, services: string[]) => {
    const p = join(dir, 'try.sb'),
      allow = services.map(n => `(global-name "${n}") (xpc-service-name "${n}")`).join(' '),
      [cmd, argv] = await lockIn(ocr, [...args, file], file);
    await writeFile(p, services.length ? `${rules}\n(allow mach-lookup ${allow})\n` : rules);
    return sh(cmd, ...argv.map(a => (a === profile ? p : a)));
  };
  const differ: { args: string[]; file: string; free: string }[] = [],
    since = Date.now();
  for (const file of files)
    for (const args of [[], ['--thorough'], ['--picture'], ['--photo']]) {
      const free = await sh(ocr, ...args, file),
        locked = await run(args, file, []),
        same = free.out === locked.out && free.code === locked.code;
      console.log(
        `${same ? 'same     ' : 'DIFFERENT'} ${[basename(file), ...args].join(' ')}: exit ${free.code}, ${free.out.length} characters; locked in: exit ${locked.code}, ${locked.out.length} characters`,
      );
      if (!same) differ.push({ args, file, free: free.out });
      // two empty results are equal as well, and would hide everything
      if (process.argv.length <= 2 && !free.out) process.exitCode = 1;
    }
  if (differ.length) {
    await Bun.sleep(1500); // the log is written with a delay
    const last = `${Math.ceil((Date.now() - since) / 1000) + 1}s`,
      what = 'eventMessage CONTAINS "denied lookup"',
      log = (await sh('/usr/bin/log', 'show', '--last', last, '--info', '--predicate', what)).out,
      refused = [...log.matchAll(/denied lookup: name = ([\w.-]+), .*requestor = ocr\[/g)].map(m => m[1]!);
    const helps = async (names: string[]) => {
      for (const d of differ) if ((await run(d.args, d.file, names)).out !== d.free) return false;
      return true;
    };
    let needed = [...new Set(refused)].sort();
    console.log(`refused: ${needed.join(' ') || '(nothing in the log)'}`);
    if (!(await helps(needed)))
      console.log('Allowing all of them does not help: the cause is another rule of the profile.');
    else {
      for (const n of [...needed]) {
        const rest = needed.filter(x => x !== n);
        if (await helps(rest)) needed = rest;
      }
      console.log(`needed: ${needed.join(' ')}`);
    }
    process.exitCode = 1;
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
