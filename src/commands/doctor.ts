import { doctor as check, checkLine } from '../doctor';
import { json, out, typable } from '../ui';
import type { Command } from './command';

export const doctor: Command = {
  name: 'doctor',
  summary: 'Find out what is wrong',
  help: `Checks the Mac, the helpers, the model, the folders, the background sorting and
the last run. To test safe moving it creates one hidden folder in the inbox and
removes it again.

  --verbose   also what is fine
  --json      for scripts`,
  flags: ['--json', '--verbose'],
  async run(c, a) {
    const all = (await check(c.config, undefined, { configPath: c.settings.file, settings: c.settings })).map(x => ({
        ...x,
        detail: typable(c, x.detail),
      })),
      checks = c.demo ? all.filter(x => !x.name.startsWith('LaunchAgent')) : all, // the demo does not run in the background
      broken = checks.filter(x => x.required && !x.ok);
    if (broken.length) process.exitCode = 1;
    if (a.flags.has('--json')) return json({ checks });
    const verbose = a.flags.has('--verbose'),
      shown = checks.filter(x => verbose || (!x.ok && (x.required || x.warn)));
    for (const x of shown) out(checkLine(x), x.ok ? undefined : x.required ? 'red' : x.warn ? 'yellow' : 'dim');
    if (shown.length) out();
    const fine = checks.filter(x => x.ok).length;
    out(
      broken.length
        ? `${broken.length === 1 ? 'One thing needs' : `${broken.length} things need`} fixing. ${fine} checks are fine.`
        : `Everything that matters works (${fine} checks${verbose ? '' : ', --verbose lists them'}).`,
    );
  },
};
