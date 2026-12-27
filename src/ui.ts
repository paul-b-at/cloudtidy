// The terminal: safe output, questions, a progress line, options.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { repoRoot } from './config';
import type { RunEvent } from './engine';
import { show, showJson } from './report';

/** Wrong usage: exit code 2. */
export class UsageError extends Error {}
/** Another run is active: exit code 3. */
export class BusyError extends Error {
  constructor() {
    super('cloudtidy is already running (perhaps in the background). Try again in a moment.');
  }
}
/** Everything printed passes show(): a file name must not be able to move the cursor or reorder the line. Colours are added afterwards. */
const safe = (s: string) => s.split('\n').map(show).join('\n');
const colours = !!process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const STYLE = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33 } as const;
export type Style = keyof typeof STYLE;
/** One line; only blank lines may come before it. A line break anywhere else is part of a name and must not forge a line of its own. */
export function out(s = '', style?: Style) {
  const start = /^\n*/.exec(s)![0],
    line = show(s.slice(start.length));
  console.log(start + (style && colours ? `\u001b[${STYLE[style]}m${line}\u001b[0m` : line));
}
/** Several lines: fixed texts, or names that have already passed show(). */
export const text = (s: string) => console.log(safe(s));
export const err = (s: string) => console.error(safe(s));
export const json = (x: unknown) => console.log(showJson(x));
export interface Line {
  text: string;
  style?: Style;
}
export const print = (lines: Line[]) => {
  for (const l of lines) out(l.text, l.style);
};

/** What was typed before the question was there is no answer to it. */
function forgetTyped() {
  try {
    const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi'),
      mac = process.platform === 'darwin';
    dlopen(mac ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
      tcflush: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    }).symbols.tcflush(0, mac ? 1 : 0); // TCIFLUSH
  } catch {} // then it counts, as in any other program
}
/** Enter means no. Without a terminal nobody can answer, so nothing happens. */
export async function yesNo(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw Error('Not done: nobody can answer here. Read what it would do, then add --yes.');
  forgetTyped();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes|j|ja)$/i.test((await rl.question(`${safe(question)} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/** `Reading 7 of 33: scan.pdf`, one line that is overwritten. Only on a terminal, and never in the output itself (stderr). */
export function progress(on = !!process.stderr.isTTY): { onEvent: (e: RunEvent) => void; end: () => void } {
  let drawn = false;
  return {
    onEvent: e => {
      if (!on || e.type === 'planned') return;
      const file = e.type === 'placed' ? e.item.file : e.file,
        n = e.type === 'placed' ? e.done : e.done + 1,
        text = show(`${e.type === 'placed' ? 'Moving' : 'Reading'} ${n} of ${e.total}: ${file}`);
      process.stderr.write(
        `\r\u001b[2K${[...text].slice(0, Math.max(20, (process.stderr.columns || 80) - 1)).join('')}`,
      );
      drawn = true;
    },
    end: () => {
      if (drawn) process.stderr.write('\r\u001b[2K');
      drawn = false;
    },
  };
}

export interface Spec {
  flags?: string[];
  values?: string[];
  positionals?: number;
}
export interface Parsed {
  flags: Set<string>;
  values: Record<string, string>;
  pos: string[];
}
export function parse(argv: string[], spec: Spec): Parsed {
  const flags = new Set<string>(),
    values: Record<string, string> = {},
    pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (spec.flags?.includes(a)) flags.add(a);
    else if (spec.values?.includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      values[a] = v;
    } else if (!a.startsWith('--') && pos.length < (spec.positionals ?? 0)) pos.push(a);
    else throw new UsageError(`unexpected argument: ${a}`);
  }
  return { flags, values, pos };
}
const launcher = join(repoRoot, 'cloudtidy'),
  quote = (s: string) => (/[^\w./~-]/.test(s) ? `'${s.replaceAll("'", "'\\''")}'` : s);
/** How to start cloudtidy from here: by its name only when that really is this checkout. */
const command = (() => {
  const found = Bun.which('cloudtidy');
  try {
    if (found && realpathSync(found) === realpathSync(launcher)) return 'cloudtidy';
  } catch {}
  return process.cwd() === repoRoot ? './cloudtidy' : quote(launcher);
})();
/** Where a command works: the practice folder, or the settings named with `--config`. */
export interface Where {
  demo: boolean;
  file?: string;
}
/** A command to copy: `cloudtidy undo`, with `--demo` or `--config` when that is where we are. */
export const say = (c: Where, words: string) =>
  `${command} ${words}${c.demo ? ' --demo' : c.file ? ` --config ${quote(c.file)}` : ''}`;
/** The same for the commands in a finished text, such as a line of `doctor`. */
export const typable = (c: Where, s: string) =>
  s.replace(/\bcloudtidy (setup|auto (?:on|off|restart)|list|sort --again)\b/g, (_, words: string) => say(c, words));
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A time of the journal, in the time zone of this Mac. */
export const local = (iso: string) => {
  const d = new Date(iso),
    two = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime())
    ? iso
    : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
