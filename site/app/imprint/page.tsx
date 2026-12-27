import type { Metadata } from 'next';
import Link from 'next/link';
import { AppIcon } from '@/components/parts';
import { links } from '@/lib/links';

export const metadata: Metadata = { title: 'Imprint: cloudtidy' };

const link = 'text-brand underline underline-offset-3 transition-colors duration-200 hover:text-brand-2';

/** Austrian law wants to know whose page this is. Whoever puts a copy online writes their own name here. */
export default function Imprint() {
  return (
    <>
      <header className="hairline relative h-14 [--line-width:0_0_1px] [--line:8%] desk:h-13">
        <div className="mx-auto flex h-full max-w-[1100px] items-center px-5 desk:px-8">
          <Link href="/" className="flex items-center gap-2">
            <AppIcon size={30} />
            <span className="text-xl leading-none font-semibold tracking-[-0.02em]">cloudtidy</span>
          </Link>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1100px] flex-col items-start gap-10 px-5 py-18 tab:py-24 desk:px-8">
        <div className="flex flex-col gap-4">
          <h1 className="type-h2">Imprint</h1>
          <p className="type-body text-ink-2">
            <span lang="de">Impressum</span>. Disclosure under § 25 of the Austrian Media Act (
            <span lang="de">Mediengesetz</span>).
          </p>
        </div>
        <dl className="type-body grid gap-x-10 gap-y-1 tab:grid-cols-[auto_1fr] tab:gap-y-4">
          <dt className="text-ink-2">Media owner</dt>
          <dd className="max-tab:pb-4">Paul Breburda</dd>
          <dt className="text-ink-2">Place of residence</dt>
          <dd className="max-tab:pb-4">Vienna, Austria</dd>
          <dt className="text-ink-2">Purpose</dt>
          <dd className="max-tab:pb-4">Presents cloudtidy, a free open-source program for the Mac</dd>
          <dt className="text-ink-2">Contact</dt>
          <dd>
            <a href={links.issues} className={link}>
              Issues on GitHub
            </a>
          </dd>
        </dl>
        <Link href="/" className={`type-body ${link}`}>
          Back to the page
        </Link>
      </main>
    </>
  );
}
