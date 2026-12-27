import { cn } from 'cn';
import { ArrowDown, CircleQuestionMark, LockKeyhole } from 'lucide-react';
import type { ReactNode } from 'react';
import { tile } from '@/lib/pictures';
import { Heading, Reveal, Section, Window } from './parts';

/** Names from the practice folder, before and after. */
const names = [
  ['Rechnung_26-1187.pdf', '2026-10-14_Zwirbelrad-Invoice.pdf'],
  ['Invoice-2026-0193.pdf', '2026-11-06_Quibblewick-Print-Studio-Invoice.pdf'],
  ['Versicherungsschein.pdf', '2026-09-21_Kullerstein-Versicherung-Contract.pdf'],
];
const unsure = [
  ['notes.txt', 'not clear what it is'],
  ['scan0051.pdf', 'no text found in it'],
];

export function Features() {
  return (
    <Section id="features">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="Features" title={['It puts things away.', 'It asks when unsure.']}>
          Invoices, contracts, bank statements, lecture notes, tickets and photos each get their folder. What is not
          clear waits for you.
        </Heading>
      </Reveal>
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-5 tab:grid-cols-2 desk:grid-cols-3">
        <Tile
          eyebrow="Preview"
          title="See the plan first."
          text="Each folder that gets files, and which ones. Untick what should stay, and sort the rest with one click."
          className="pb-0! tab:col-span-2"
        >
          <div className="h-[260px] w-full pt-6 tab:h-[330px]">
            <Window picture={tile} alt="The preview: folders as cards, each file with a tick" className="w-[760px]" />
          </div>
        </Tile>
        <Tile
          eyebrow="Names"
          title="Names that say something."
          text="Invoices and contracts get their date and sender as a name, if the text says both."
          className="pb-0!"
        >
          <ul className="flex w-full flex-col gap-2.5 pt-5 pb-8">
            {names.map(([before, after]) => (
              <li key={after} className="hairline type-small relative rounded-xl bg-card px-3.5 py-2.5 [--line:8%]">
                <span className="flex items-center gap-1.5 text-ink-2">
                  <ArrowDown aria-hidden size={13} strokeWidth={2.2} className="shrink-0 text-brand" />
                  {before}
                </span>
                <span className="block font-medium wrap-anywhere">{after}</span>
              </li>
            ))}
          </ul>
        </Tile>
        <Tile
          eyebrow="Review"
          title="When in doubt, it asks."
          text="Unclear files wait in one folder, each with the reason. Where you put them helps it suggest a folder next time."
        >
          <ul className="flex w-full flex-col gap-2 pt-4">
            {unsure.map(([name, why]) => (
              <li key={name} className="type-small flex items-start gap-2">
                <CircleQuestionMark aria-hidden size={17} className="mt-px shrink-0 text-brand" />
                <span>
                  <span className="font-medium">{name}</span> <span className="text-ink-2">{why}</span>
                </span>
              </li>
            ))}
          </ul>
        </Tile>
        <Tile
          night
          eyebrow="Privacy"
          title="Read on your Mac."
          text="By keywords and Apple’s on-device model. cloudtidy has no cloud, no account and no telemetry."
          top={<LockKeyhole aria-hidden size={52} strokeWidth={1.4} className="mb-4 text-night-brand" />}
        />
        <Tile
          eyebrow="Safety"
          title="Never deletes. Never overwrites."
          text="Every move is written down before it happens, so you can put unchanged files back."
          className="bg-brand-tint"
          top={
            <p className="order-1 flex items-end gap-2 text-brand">
              <span className="type-figure">0</span>
              <span className="type-small pb-1">files deleted</span>
            </p>
          }
        />
      </div>
    </Section>
  );
}

function Tile({
  eyebrow,
  title,
  text,
  night,
  top,
  className,
  children,
}: {
  eyebrow: string;
  title: string;
  text: string;
  night?: boolean;
  top?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Reveal
      className={cn(
        'flex flex-col items-start gap-2.5 overflow-clip rounded-[28px] px-6 py-8 tab:p-10',
        night ? 'bg-night' : 'bg-mist',
        className,
      )}
    >
      {top}
      <p className={cn('type-eyebrow', night ? 'text-night-brand' : 'text-brand')}>{eyebrow}</p>
      <h3 className={cn('type-h3 order-2 text-balance', night && 'text-white')}>{title}</h3>
      <p className={cn('type-body order-3 max-w-[460px] text-pretty', night ? 'text-night-2' : 'text-ink-2')}>{text}</p>
      {children && <div className="order-4 w-full">{children}</div>}
    </Reveal>
  );
}
