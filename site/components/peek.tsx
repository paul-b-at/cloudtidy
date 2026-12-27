import { Check } from 'lucide-react';
import { peek } from '@/lib/pictures';
import { Heading, Reveal, Section, Window } from './parts';

const points = [
  'Works for PDFs, photos, Word and text files',
  'Drawn on your Mac and never saved',
  'Click for the reason, and how sure the model was if it was asked',
];

export function Peek() {
  return (
    <Section className="tab:gap-14 desk:flex-row desk:justify-center desk:gap-18">
      <Reveal className="flex w-full max-w-[560px] flex-col gap-7 desk:max-w-[420px] desk:flex-1">
        <Heading left eyebrow="Look inside" title={['What was that again?', 'Just point at it.']}>
          The first page, or the first lines, appear next to the name before you sort anything.
        </Heading>
        <ul className="flex flex-col gap-3.5">
          {points.map(point => (
            <li key={point} className="type-body flex items-start gap-3">
              <span className="mt-px grid size-6 shrink-0 place-items-center rounded-full bg-green text-white">
                <Check aria-hidden size={14} strokeWidth={3} />
              </span>
              {point}
            </li>
          ))}
        </ul>
      </Reveal>
      <Reveal from="right" className="w-full desk:max-w-[588px] desk:flex-1">
        <Window picture={peek} alt="Pointing at an invoice shows its first page next to the name" />
      </Reveal>
    </Section>
  );
}
