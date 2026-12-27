import { links } from '@/lib/links';
import { AppIcon, Button, Reveal, Section } from './parts';

export function Closing() {
  return (
    <Section className="gap-0 desk:pt-35">
      <Reveal className="pb-7">
        <AppIcon size={112} className="motion-safe:animate-float" />
      </Reveal>
      <Reveal className="flex max-w-[720px] flex-col items-center gap-6 text-center">
        <h2 className="type-h1 text-balance">
          Empty your inbox. <span className="text-ink-3">Keep every file.</span>
        </h2>
        <p className="type-lead text-balance text-ink-2">
          Start with the practice folder. It needs a few lines in the terminal and none of your own documents.
        </p>
      </Reveal>
      <Reveal className="flex flex-col items-center gap-4 pt-9 pb-[18px] tab:flex-row tab:gap-7">
        <Button href="#start">Get cloudtidy</Button>
        <Button href={links.repo} look="link">
          View on GitHub
        </Button>
      </Reveal>
      <p className="type-small text-ink-2">macOS 26 or newer · Apple silicon</p>
    </Section>
  );
}
