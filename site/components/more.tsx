import {
  Clock,
  FlaskConical,
  FolderPen,
  Image,
  Languages,
  Lightbulb,
  ListPlus,
  MessageCircleQuestionMark,
  Moon,
  ScanText,
  Terminal,
  Ticket,
} from 'lucide-react';
import { Heading, Reveal, Section } from './parts';

const more = [
  [ScanText, 'Scans', 'Reads the words in scanned pages and photos of paper.'],
  [Image, 'Photos', 'Holiday pictures get a folder of their own, most scanned ones too.'],
  [Ticket, 'Tickets', 'Flights, trains and concerts, found by the words on them.'],
  [Languages, 'English and German', 'The rules know both, with a preset for Austria.'],
  [FolderPen, 'Your folder names', 'Rename any folder. Older moves can still be undone.'],
  [ListPlus, 'Your rules', 'Add your own keywords and folders.'],
  [MessageCircleQuestionMark, 'Reasons', 'Ask why a file goes where it goes.'],
  [Lightbulb, 'Suggestions', 'Some files that wait for you come with a hint where they fit.'],
  [Clock, 'In the background', 'Off at first. Turn it on, and new files are sorted without asking.'],
  [Terminal, 'Terminal', 'Preview, sort and undo work there, too.'],
  [Moon, 'Light and dark', 'The page follows the setting of your Mac.'],
  [FlaskConical, 'Practice folder', '33 sample documents to try it out.'],
] as const;

export function More() {
  return (
    <Section className="gap-16">
      <Reveal className="flex w-full justify-center">
        <Heading eyebrow="Also inside" title={['Twelve more things.', 'Briefly.']} />
      </Reveal>
      <ul className="grid w-full max-w-[1080px] grid-cols-2 gap-x-5 gap-y-9 tab:grid-cols-3 tab:gap-x-8 tab:gap-y-12 desk:grid-cols-4">
        {more.map(([Icon, title, text], i) => (
          <li key={title}>
            <Reveal delay={(i % 4) * 0.06} className="flex flex-col gap-2">
              <Icon aria-hidden size={30} strokeWidth={1.6} className="mb-2 text-brand" />
              <h3 className="type-h4">{title}</h3>
              <p className="type-body text-pretty text-ink-2">{text}</p>
            </Reveal>
          </li>
        ))}
      </ul>
    </Section>
  );
}
