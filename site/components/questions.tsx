import { Plus } from 'lucide-react';
import { links } from '@/lib/links';
import { Button, Heading, Reveal, Section } from './parts';

const questions = [
  [
    'Does anything leave my Mac?',
    'Not through cloudtidy. It has no server on the internet, no account and no telemetry. Keywords and Apple’s on-device model read your documents. iCloud Drive syncs your files as it always does, also with their new names.',
  ],
  [
    'What if a file ends up in the wrong folder?',
    'It can happen, so look through your folders now and then. Undo puts the files of a run back, as long as they are unchanged and their old place is free. You can also move a file by hand.',
  ],
  [
    'Can it delete or overwrite something?',
    'No. A move is one rename on the same disk that fails if the name is taken. Two different files with the same name get a number. If the same file is already there, the new copy goes to review.',
  ],
  [
    'Will it run on my Mac?',
    'If it has Apple silicon and macOS 26 or newer. Bun runs cloudtidy, and Apple’s Command Line Tools build two small helpers during the setup.',
  ],
  [
    'What if I do not use Apple Intelligence?',
    'Then only the keywords sort. Files that need the model wait in the inbox. With background sorting they go to review after a day.',
  ],
  [
    'Do I have to use iCloud Drive?',
    'It is the default. Another folder works too, once you allow it in your settings.',
  ],
] as const;

export function Questions() {
  return (
    <Section id="questions" className="gap-12 bg-mist">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="Questions" title={['Good to know', 'before you start.']} />
      </Reveal>
      <Reveal className="w-full max-w-[800px] border-t border-tone/12">
        {questions.map(([question, answer]) => (
          <details key={question} name="question" className="question group/q border-b border-tone/12">
            <summary className="flex cursor-pointer list-none items-center gap-6 py-6 [&::-webkit-details-marker]:hidden">
              <h3 className="type-h4 flex-1">{question}</h3>
              <Plus
                aria-hidden
                size={24}
                strokeWidth={1.6}
                className="shrink-0 transition-[rotate,color] duration-500 ease-soft group-open/q:rotate-45 group-open/q:text-brand"
              />
            </summary>
            <p className="type-body max-w-[720px] pt-1 pr-10 pb-7 text-pretty text-ink-2">{answer}</p>
          </details>
        ))}
      </Reveal>
      <p className="type-body flex flex-col items-center gap-1 text-ink-2 tab:flex-row tab:gap-2">
        Something not working?
        <Button href={links.problems} look="link">
          Find the reason
        </Button>
      </p>
    </Section>
  );
}
