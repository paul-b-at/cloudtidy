import { cn } from 'cn';
import { ChevronRight, FolderInput, type LucideIcon, ShieldCheck, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { links } from '@/lib/links';
import { screen } from '@/lib/pictures';
import { Macbook } from './macbook';
import { AppIcon, Button } from './parts';

const enter = 'motion-safe:animate-enter';

export function Hero() {
  return (
    <header
      id="top"
      className="flex w-full flex-col items-center overflow-clip px-5 pt-9 pb-10 tab:px-7 tab:pt-12 desk:px-10"
    >
      <div className="flex w-full max-w-[880px] flex-col items-center text-center">
        <a
          href={links.repo}
          className={cn(
            enter,
            'hairline type-small relative flex items-center gap-2 rounded-full bg-mist py-[5px] pr-3 pl-[5px] transition-colors duration-200 [--delay:.05s] [--line:6%] [--y:12px] hover:bg-mist-2',
          )}
        >
          <span className="rounded-full bg-fill px-[9px] py-[3px] text-white">Free</span>
          Open source on GitHub
          <ChevronRight aria-hidden size={14} strokeWidth={2.2} className="text-ink-3" />
        </a>
        <AppIcon size={128} className={cn(enter, 'mt-7 mb-4 [--delay:.15s] [--scale:.85] [--y:16px]')} />
        <h1 className={cn(enter, 'type-hero [--delay:.28s]')}>
          <span className="inline-block">Every file.</span>{' '}
          <span className="inline-block text-ink-3">In its place.</span>
        </h1>
        <p className={cn(enter, 'type-lead max-w-[640px] pt-6 text-balance text-ink-2 [--delay:.4s]')}>
          Drop your documents into one folder of iCloud Drive. cloudtidy reads them on your Mac, shows you where they
          belong, and moves them when you say so.
        </p>
        <div className={cn(enter, 'flex flex-col items-center gap-4 pt-8 [--delay:.52s] tab:flex-row tab:gap-7')}>
          <Button href="#start">Get cloudtidy</Button>
          <Button href="#steps" look="link">
            See how it works
          </Button>
        </div>
        <p className={cn(enter, 'type-small pt-[18px] text-ink-2 [--delay:.62s]')}>
          macOS 26 or newer · Apple silicon · No account
        </p>
      </div>
      <div
        className={cn(
          enter,
          'relative flex w-full max-w-[1100px] flex-col items-center pt-10 [--delay:.5s] [--scale:.96] [--time:1.4s] [--y:60px] tab:pt-12',
        )}
      >
        <Macbook
          picture={screen}
          alt="The diagram of cloudtidy: a line leads from each file that moves to the folder it belongs in"
        >
          <Chip
            icon={ShieldCheck}
            colour="bg-green text-white"
            className="top-[24%] -left-1.5 [--delay:1.1s] desk:-left-2.5"
          >
            <b>Read on your Mac</b>
            <span className="text-ink-2">cloudtidy uploads nothing</span>
          </Chip>
          <Chip
            icon={FolderInput}
            colour="bg-fill text-white"
            className="top-[42%] -right-1.5 [--delay:1.3s] desk:-right-2.5"
          >
            <b>Sort 33 files</b>
            <span className="text-ink-2">With one click</span>
          </Chip>
          <Chip
            icon={Undo2}
            colour="bg-ink text-page"
            className="bottom-[11%] left-[60px] [--delay:1.5s] max-desk:hidden"
          >
            <b>Put them back</b>
            <span className="text-ink-2">If you change your mind</span>
          </Chip>
        </Macbook>
      </div>
    </header>
  );
}

function Chip({
  icon: Icon,
  colour,
  className,
  children,
}: {
  icon: LucideIcon;
  colour: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'chip hairline absolute z-3 flex items-center gap-2.5 rounded-2xl bg-card/75 py-2.5 pr-4 pl-2.5 whitespace-nowrap shadow-[0_8px_24px_-12px_rgb(0_0_0/.25)] backdrop-blur-[20px] [--line-color:rgb(255_255_255/.7)] dark:[--line-color:rgb(255_255_255/.16)] max-tab:hidden',
        className,
      )}
    >
      <span className={cn('grid size-8 place-items-center rounded-[9px]', colour)}>
        <Icon aria-hidden size={18} />
      </span>
      <span className="type-small flex flex-col leading-[1.3] [&_b]:font-semibold">{children}</span>
    </div>
  );
}
