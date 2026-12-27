import { Heading, Reveal, Section } from './parts';

const steps = [
  ['Drop it in.', 'Save or scan a file into _Inbox in your iCloud Drive, on your Mac or your iPhone.'],
  ['Look at the plan.', 'cloudtidy shows the folder for each file, and why. Nothing has moved yet.'],
  ['Sort.', 'Say yes, and the files move. Later you can leave it to the background.'],
] as const;

export function Steps() {
  return (
    <Section id="steps" className="bg-mist">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="How it works" title={['Drop. Look. Sort.', 'That’s all.']} />
      </Reveal>
      <ol className="grid w-full max-w-[1080px] grid-cols-1 gap-5 desk:grid-cols-3">
        {steps.map(([title, text], i) => (
          <li key={title} className="flex">
            <Reveal delay={i * 0.08} className="flex w-full flex-col gap-3 rounded-3xl bg-card p-8">
              <span className="grid size-9 place-items-center rounded-full bg-brand-tint text-[17px] font-semibold text-brand">
                {i + 1}
              </span>
              <h3 className="type-h4 pt-1">{title}</h3>
              <p className="type-body text-pretty text-ink-2">{text}</p>
            </Reveal>
          </li>
        ))}
      </ol>
    </Section>
  );
}
