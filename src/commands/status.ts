import { version } from '../../package.json';
import { readHistory, undoable } from '../history';
import { listCandidates } from '../ingest';
import { resolveLayout } from '../paths';
import { helperState } from '../process';
import { INBOX_UNREADABLE } from '../report';
import { readStatus, stateFiles } from '../state';
import { count, json, local, out, say } from '../ui';
import { background } from './auto';
import type { Command } from './command';
import { inReview, inWaiting } from './list';

/** `cloudtidy` alone: what is going on, and what to do next. */
export const status: Command = {
  name: 'status',
  summary: 'What is going on (the same as no command at all)',
  help: `Shows what is in the inbox, what needs you, whether background sorting is on,
and the next step.

  --json      for scripts`,
  flags: ['--json'],
  async run(c, a) {
    const { config } = c,
      root = await resolveLayout(config).catch((e: Error) => e),
      layout = root instanceof Error ? null : root,
      inbox = layout && (await listCandidates(layout, config, 'inbox').catch(() => null)),
      review = await inReview(config).catch(() => null),
      waiting = await inWaiting(config).catch(() => []),
      built = (await Promise.all([config.classifier, config.ocr].map(helperState))).every(s => s === 'ok'),
      last = await readStatus(config),
      undo = undoable(await readHistory(stateFiles(config).history)),
      bg = c.demo ? null : await background(c);
    if (a.flags.has('--json'))
      return json({
        version,
        inbox: layout?.inbox ?? null,
        files: inbox?.files.length ?? null,
        review: review?.length ?? null,
        waiting: waiting.length,
        helpersBuilt: built,
        background: bg,
        lastRun: last,
        undoable: undo.length,
      });
    const row = (label: string, text: string, warn = false) =>
        out(`  ${label.padEnd(12)}  ${text}`, warn ? 'yellow' : undefined),
      n = inbox?.files.length ?? 0;
    out(`cloudtidy ${version}${c.demo ? ', demo' : ''}`, 'bold');
    row(
      config.inbox,
      inbox ? count(n, 'file') : root instanceof Error ? root.message : 'not there or not readable',
      !inbox,
    );
    if (review?.length) row(config.review, `${count(review.length, 'file')} need${review.length === 1 ? 's' : ''} you`);
    if (waiting.length) row('Waiting', count(waiting.length, 'file'));
    if (bg) row('Background', bg.text, bg.problems.length > 0);
    for (const p of bg?.problems ?? []) row('', p, true);
    if (last) {
      const { moved = 0, review: r = 0, duplicate = 0, errors = 0 } = last.counts;
      row(
        'Last run',
        `${local(last.time)}${last.context === 'launchd' ? ', background' : ''}, ${last.mode === 'apply' ? `${count(moved + r + duplicate, 'file')} moved${errors ? `, ${errors} failed` : ''}` : 'preview'}`,
      );
      if (last.model && !last.model.available) row('Model', `not available (${last.model.reason})`, true);
      if (!last.inboxReadable) out(`\n${INBOX_UNREADABLE}`, 'yellow');
      if (last.budget?.hit)
        row(
          '',
          `ran out of time (${config.maxRunSeconds} s) ${last.budget.streak > 1 ? `${last.budget.streak} times in a row` : ''}, ${count(last.budget.left, 'file')} left`,
          true,
        );
    }
    const next = !built || !layout || !inbox || !review ? 'setup' : n ? 'preview' : review.length ? 'list' : null;
    if (next) out(`\nNext: ${say(c, next)}`);
    else out('\nNothing to do.');
    if (!next && undo.length) out(`Put the last files back: ${say(c, 'undo')}`, 'dim');
    if (next === 'setup' && !c.demo) out(`All commands: ${say(c, 'help')}`, 'dim');
  },
};
