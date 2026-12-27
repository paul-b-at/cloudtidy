import { cn } from 'cn';
import { ArrowUpRight } from 'lucide-react';
import Link from 'next/link';
import { links } from '@/lib/links';
import { AppIcon, Button } from './parts';

const menus = [
  {
    title: 'Page',
    items: [
      ['Features', '#features'],
      ['Views', '#views'],
      ['How it works', '#steps'],
      ['Get started', '#start'],
    ],
  },
  {
    title: 'Help',
    items: [
      ['Commands', links.commands],
      ['Settings', links.settings],
      ['How it decides', links.how],
      ['Problems', links.problems],
    ],
  },
  {
    title: 'Project',
    items: [
      ['GitHub', links.repo],
      ['Changes', links.changes],
      ['Report a bug', links.issues],
      ['Sample documents', links.sources],
    ],
  },
  {
    title: 'Trust',
    items: [
      ['Safety and privacy', links.safety],
      ['Report a security hole', links.security],
      ['Licence', links.licence],
    ],
  },
] as const;

/** All links, as a window with its menus open. Narrow windows show the titles inside the menus. */
export function Footer() {
  return (
    <footer className="flex w-full flex-col items-center gap-7 px-4 pt-14 pb-8 tab:px-7 desk:px-10 desk:pt-18">
      <div className="hairline relative w-full max-w-[1120px] overflow-clip rounded-2xl bg-mist pb-10 [--line:8%]">
        <div className="hairline relative flex h-9 items-center gap-2 bg-card/85 px-5 [--line-width:0_0_1px] [--line:7%]">
          <AppIcon size={20} />
          <p className="text-sm font-semibold tracking-[-0.01em]">cloudtidy</p>
        </div>
        <div className="grid items-start gap-3.5 px-3.5 tab:grid-cols-2 tab:gap-5 tab:px-5 desk:grid-cols-5">
          <div className="flex flex-col items-start gap-4 px-1 pt-6 pb-2 tab:col-span-2 desk:col-span-1">
            <p className="type-small text-ink-2">Sorts your documents into folders. On your Mac.</p>
            <Button href="#start" look="small">
              Get cloudtidy
            </Button>
          </div>
          {menus.map(({ title, items }) => (
            <div key={title} className="hairline relative rounded-[10px] bg-card p-[5px]">
              <h2
                id={`footer-${title}`}
                className="type-small px-2.5 pt-1.5 pb-0.5 text-ink-2 desk:absolute desk:bottom-[calc(100%+5px)] desk:left-0 desk:z-1 desk:rounded-[5px] desk:bg-tone/7 desk:px-2 desk:py-[3px] desk:text-ink"
              >
                {title}
              </h2>
              <ul aria-labelledby={`footer-${title}`}>
                {items.map(([label, href]) => (
                  <li key={label}>
                    <a
                      href={href}
                      className="group/row type-small flex items-center justify-between rounded-md px-2.5 py-1.5 transition-colors duration-75 hover:bg-fill hover:text-white"
                    >
                      {label}
                      <ArrowUpRight
                        aria-hidden
                        size={14}
                        className={cn('text-ink-3 group-hover/row:text-white/80', href.startsWith('#') && 'hidden')}
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <p className="type-small w-full max-w-[1120px] px-1 text-ink-2">
        © 2026 The cloudtidy authors, MIT licence. Mac, macOS, iPhone, iCloud Drive and Apple Intelligence are
        trademarks of Apple Inc. cloudtidy is not connected with Apple.{' '}
        <Link href="/imprint/" prefetch={false} className="text-ink underline underline-offset-2 hover:text-ink-2">
          Imprint
        </Link>
      </p>
    </footer>
  );
}
