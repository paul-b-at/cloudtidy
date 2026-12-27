'use client';

import { cn } from 'cn';
import { useState } from 'react';
import { diagram, folders, list } from '@/lib/pictures';
import { Heading, Reveal, Section, Window } from './parts';

const views = [
  { name: 'Folders', picture: folders, alt: 'A card for each folder, with the files that would go there' },
  { name: 'Diagram', picture: diagram, alt: 'A line from each file that moves to its new place' },
  { name: 'List', picture: list, alt: 'A table with the new folder of each file and the reason' },
];

export function Views() {
  const [active, setActive] = useState('Folders');
  return (
    <Section id="views" className="bg-mist">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="Views" title={['One plan.', 'Three ways to look at it.']}>
          Folders shows what lands where. Diagram draws a line from each file to its new place. List tells you the
          reason for each one.
        </Heading>
      </Reveal>
      <div className="flex w-full max-w-[1000px] flex-col items-center gap-14">
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for forms */}
        <div role="group" aria-label="View" className="flex gap-0.5 rounded-[10px] bg-tone/6 p-[3px]">
          {views.map(({ name }) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === active}
              onClick={() => setActive(name)}
              className={cn(
                'cursor-pointer rounded-lg px-[18px] py-1.5 text-sm leading-[1.25] font-semibold tracking-[-0.01em] transition-colors duration-300 ease-soft',
                name === active ? 'bg-card text-ink dark:bg-tone/20' : 'text-ink-2 hover:text-ink',
              )}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="grid w-full">
          {views.map(({ name, picture, alt }) => (
            <div
              key={name}
              inert={name !== active}
              className={cn(
                'col-start-1 row-start-1 transition-[opacity,scale] duration-500 ease-soft motion-reduce:transition-none',
                name === active ? 'z-1' : 'scale-[.985] opacity-0',
              )}
            >
              <Window picture={picture} alt={alt} />
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}
