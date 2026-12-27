'use client';

import { cn } from 'cn';
import { useEffect, useState } from 'react';
import { links } from '@/lib/links';
import { AppIcon, Button } from './parts';

const menu = [
  ['Features', '#features'],
  ['Views', '#views'],
  ['Privacy', '#privacy'],
  ['How it works', '#steps'],
  ['Questions', '#questions'],
  ['GitHub', links.repo],
] as const;
const line = 'absolute left-3 h-0.5 w-4 rounded-sm bg-ink transition-transform duration-300 ease-soft';

/** The links stand next to each other if there is room (`desk`), else behind a button. */
export function Nav() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);
  const close = () => setOpen(false);

  return (
    <nav
      aria-label="Main"
      data-open={open || undefined}
      className="group hairline sticky top-0 z-10 h-14 bg-page/80 backdrop-blur-[20px] transition-colors [--line-width:0_0_1px] [--line:8%] data-open:bg-page desk:h-13"
    >
      <div className="mx-auto flex h-full max-w-[1100px] items-center px-5 desk:px-8">
        {/* biome-ignore lint/a11y/useValidAnchor: it leads to the top of the page and closes the menu */}
        <a href="#top" onClick={close} className="flex flex-1 items-center gap-2">
          <AppIcon size={30} />
          <span className="text-xl leading-none font-semibold tracking-[-0.02em]">cloudtidy</span>
        </a>
        <button
          type="button"
          aria-label="Menu"
          aria-expanded={open}
          aria-controls="menu"
          onClick={() => setOpen(!open)}
          className="relative size-10 cursor-pointer rounded-full desk:hidden"
        >
          <span className={cn(line, 'top-4', open && 'translate-y-[3.5px] rotate-45')} />
          <span className={cn(line, 'top-[23px]', open && '-translate-y-[3.5px] -rotate-45')} />
        </button>
        <div
          id="menu"
          className={cn(
            'hairline flex gap-8 [--line-width:0] max-desk:absolute max-desk:inset-x-0 max-desk:top-full max-desk:flex-col max-desk:gap-6 max-desk:bg-page max-desk:px-5 max-desk:pt-4 max-desk:pb-8 max-desk:shadow-[0_24px_40px_-20px_rgb(0_0_0/.2)] desk:flex-[2.6] desk:items-center desk:justify-end',
            'max-desk:transition-[opacity,translate,visibility] max-desk:duration-300 max-desk:ease-soft motion-reduce:transition-none',
            !open && 'max-desk:invisible max-desk:-translate-y-2 max-desk:opacity-0',
          )}
        >
          <ul className="flex flex-col gap-5 text-sm leading-none font-medium tracking-[-0.01em] desk:flex-row desk:gap-8">
            {menu.map(([label, href]) => (
              <li key={label}>
                <a href={href} onClick={close} className="transition-colors duration-200 hover:text-ink-2">
                  {label}
                </a>
              </li>
            ))}
          </ul>
          <div>
            <Button href="#start" look="small" onClick={close}>
              Get cloudtidy
            </Button>
          </div>
        </div>
      </div>
    </nav>
  );
}
