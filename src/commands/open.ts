import { TESTING } from '../config';
import { shieldHelpers } from '../process';
import { out, say } from '../ui';
import { startApp } from '../web/server';
import type { Command } from './command';

/** The address goes in through a pipe: every account on this Mac can read what a program is started with, and the address opens the page. */
export const browse = (url: string, command = ['/usr/bin/osascript', '-']) =>
  Bun.spawn(command, { stdin: Buffer.from(`open location "${url}"\n`), stdout: 'ignore', stderr: 'ignore' }).exited;
export const open: Command = {
  name: 'open',
  summary: 'The same in the browser: preview, pick, sort, undo',
  help: `Shows the preview as a page: every folder, and the files that would go there.
Pick files, sort them, put them back. The page runs on this Mac only and works
for one browser window. It ends with Ctrl-C, or after half an hour unused.

  --no-browser   only print the address`,
  flags: ['--no-browser'],
  async run(c, a) {
    shieldHelpers();
    const app = await startApp({ config: c.config, demo: c.demo, file: c.file }),
      browser = process.platform === 'darwin' && !a.flags.has('--no-browser') && !TESTING;
    out(app.url);
    out(
      browser
        ? 'Opens in your browser. The address works once. Ctrl-C ends it.'
        : 'The address works once. Ctrl-C ends it.',
      'dim',
    );
    if (browser)
      void browse(app.url).then(code => {
        if (code) out('The browser did not open. Copy the address into it.', 'yellow');
      });
    process.once('SIGINT', () => {
      out();
      void app.stop(); // finishes the file at work; a second Ctrl-C ends it at once
      process.once('SIGINT', () => process.exit(130));
    });
    for (const s of ['SIGTERM', 'SIGHUP'] as const) process.once(s, () => process.exit(1));
    await app.ended;
    out(`Ended. Start it again: ${say(c, 'open')}`);
    process.exit();
  },
};
