import { cn } from 'cn';
import { links } from '@/lib/links';
import { Heading, Reveal, Section } from './parts';

/** The numbers: `bun run eval:fixtures` with the real model (texts only, no scans), docs/troubleshooting.md, config/default.config.json. */
const figures = [
  ['0', 'documents, names or words that cloudtidy sends to the internet'],
  ['40 of 41', 'invented test texts handled as expected, most by keywords, the rest by the model'],
  ['3 s', 'or so for a document the model has to read, measured on one Mac'],
  ['11', 'folders to start with, and you can rename every one'],
] as const;

export function Local() {
  return (
    <Section id="privacy" className="bg-night desk:gap-18">
      <Reveal className="flex w-full justify-center">
        <Heading night eyebrow="Privacy" title={['Read on your Mac.', 'Not on a server.']}>
          Keywords decide first. Where they are not enough, Apple’s on-device model helps. The programs that read PDFs,
          pictures and Word files run locked in, without network access.
        </Heading>
      </Reveal>
      <dl className="grid w-full max-w-[1080px] grid-cols-1 gap-x-8 gap-y-10 tab:grid-cols-2 desk:grid-cols-4">
        {figures.map(([figure, text], i) => (
          <Reveal key={figure} delay={i * 0.08} className="flex flex-col gap-3 border-t border-white/16 pt-7">
            <dt
              className={cn('type-figure whitespace-nowrap desk:text-[3.5rem]', i ? 'text-white' : 'text-night-brand')}
            >
              {figure}
            </dt>
            <dd className="type-body text-pretty text-night-2">{text}</dd>
          </Reveal>
        ))}
      </dl>
      <Reveal className="flex flex-col items-center gap-2.5 tab:flex-row">
        {[
          ['What is protected', links.safety],
          ['What cannot be promised', `${links.safety}#what-it-cannot-promise`],
        ].map(([label, href]) => (
          <a
            key={label}
            href={href}
            className="type-small rounded-full border border-white/16 px-4 py-2 text-night-2 transition-colors duration-200 hover:border-white/40 hover:text-white"
          >
            {label}
          </a>
        ))}
      </Reveal>
    </Section>
  );
}
