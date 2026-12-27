import { cn } from 'cn';
import { Check } from 'lucide-react';
import { links, REPO } from '@/lib/links';
import { Commands } from './commands';
import { Button, Heading, Reveal, Section } from './parts';

const cards = [
  {
    title: 'Install',
    figure: 'Free',
    note: 'for everyone',
    text: 'Three lines in the terminal. The setup checks your Mac, builds two small helpers, and asks before it creates folders.',
    lines: [`git clone ${REPO}.git`, 'cd cloudtidy', './cloudtidy setup'],
    points: [
      'A Mac with Apple silicon and macOS 26 or newer',
      'Apple Intelligence, or only the keywords sort',
      'Bun 1.4 or newer, and Apple’s Command Line Tools 26',
    ],
    link: ['Read the guide', links.readme],
  },
  {
    title: 'Practise first',
    figure: '33',
    note: 'sample documents',
    text: 'After the setup, sort a practice folder before you let cloudtidy near your own files.',
    lines: ['./cloudtidy demo', './cloudtidy open --demo'],
    points: [
      'Pick, sort and undo as often as you like',
      'A folder of its own, not in iCloud Drive',
      'Start over with demo --reset',
    ],
    link: ['All commands', links.commands],
  },
] as const;

export function Start() {
  return (
    <Section id="start">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="Get started" title={['Free.', 'And open source.']}>
          Use it, change it, share it: the licence is MIT, and all of the code is there to read.
        </Heading>
      </Reveal>
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-5 tab:grid-cols-2">
        {cards.map(({ title, figure, note, text, lines, points, link: [label, href] }, i) => (
          <Reveal
            key={title}
            delay={i * 0.08}
            className={cn(
              'flex min-w-0 flex-col items-start rounded-[28px] px-6 py-8 tab:p-10',
              i ? 'bg-night text-white' : 'bg-mist',
            )}
          >
            <h3 className="type-h4">{title}</h3>
            <p className="flex items-end gap-2 pt-4">
              <span className="text-[clamp(2.5rem,2.2rem+1.3vw,3.25rem)] leading-none font-semibold tracking-[-0.04em]">
                {figure}
              </span>
              <span className={cn('type-small pb-0.5', i ? 'text-night-2' : 'text-ink-2')}>{note}</span>
            </p>
            <p className={cn('type-body pt-2.5 pb-6 text-pretty', i ? 'text-night-2' : 'text-ink-2')}>{text}</p>
            <Commands lines={lines} night={i > 0} />
            <ul className="flex flex-col gap-3 py-7">
              {points.map(point => (
                <li key={point} className="type-body flex items-start gap-2.5">
                  <Check
                    aria-hidden
                    size={18}
                    strokeWidth={2.4}
                    className={cn('mt-1 shrink-0', i ? 'text-night-brand' : 'text-brand')}
                  />
                  {point}
                </li>
              ))}
            </ul>
            <Button href={href} look={i ? 'light' : 'main'} className="mt-auto">
              {label}
            </Button>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}
