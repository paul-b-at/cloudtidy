import { prepareDemo, resetDemo } from '../demo';
import { out, type Parsed, say } from '../ui';
import type { Command } from './command';
import { outdated } from './setup';

/** Does not get the settings of the user: they have nothing to do with it. */
export async function runDemo(a: Parsed): Promise<void> {
  const kept = a.flags.has('--reset') ? await resetDemo() : [],
    d = await prepareDemo(),
    c = { demo: true };
  if (kept.length) out('Not from the demo, so still there:');
  for (const f of kept) out(`  ${f}`);
  if (kept.length) out();
  out(`${d.fresh ? 'The demo is ready' : 'The demo is already there'}: ${d.inbox}`);
  if (process.platform === 'darwin' && (await outdated()).length)
    out(`First: ${say({ demo: false }, 'setup')}  (builds the helpers that read documents)`, 'yellow');
  const row = (command: string, what: string) => out(`  ${command.padEnd(34)}  ${what}`);
  out();
  row(say(c, 'open'), 'see what would happen, in the browser');
  row(say(c, 'preview'), 'the same in the terminal');
  row(say(c, 'sort'), 'sort the documents');
  row(say(c, 'undo'), 'put them back');
  row(say({ demo: false }, 'demo --reset'), 'start over');
  out('\nEvery command takes --demo. Your own files are never touched.');
}
export const demo: Command = {
  name: 'demo',
  summary: 'Try it with sample documents',
  help: `Makes a practice folder with its own settings and 33 sample documents. With
--demo every other command works there instead of on your files.

  --reset     start over; files that you put there yourself stay`,
  flags: ['--reset'],
  run: (_, a) => runDemo(a),
};
