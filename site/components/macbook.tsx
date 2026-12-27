'use client';

import type { ReactNode } from 'react';
import { Picture, type Views } from './parts';
import { useSeen } from './reveal';

/** An open laptop. Lengths are in cqw, so that it keeps its proportions in every size. `.lid` and `.glow` move once, see globals.css. */
export function Macbook({ picture, alt, children }: { picture: Views; alt: string; children: ReactNode }) {
  const [ref, open] = useSeen<HTMLDivElement>(0.25);
  return (
    <div ref={ref} data-shown={open || undefined} className="relative flex w-full justify-center">
      <div className="@container relative w-full max-w-[1000px]">
        <div className="perspective-[1800px] perspective-origin-bottom">
          <div className="glow absolute inset-[6cqw_2cqw_4cqw] rounded-full bg-fill/30 dark:bg-fill/45 blur-[7cqw]" />
          <div className="lid relative mx-[7cqw] origin-bottom rounded-t-[2.4cqw] bg-[#101114] p-[1.5cqw] pt-[2cqw] shadow-[inset_0_0_0_.22cqw_#9ba3ae,inset_0_0_0_.4cqw_#2a2d33]">
            <span className="absolute top-[.85cqw] left-1/2 size-[.5cqw] -translate-x-1/2 rounded-full bg-[#2f3640]" />
            <Picture
              picture={picture}
              alt={alt}
              loading="eager"
              draggable={false}
              className="rounded-[.7cqw] select-none"
            />
          </div>
        </div>
        <div className="relative h-[2.1cqw] rounded-b-[1.9cqw] bg-linear-to-b from-[#eef1f5] from-20% to-[#a3abb6] dark:from-[#8d939d] dark:to-[#3d424b]">
          <span className="absolute inset-x-[43cqw] top-0 h-[.8cqw] rounded-b-[.8cqw] bg-[#b3bac4] dark:bg-[#5b616b]" />
        </div>
        <div className="mx-[3cqw] h-[2.6cqw] bg-[radial-gradient(50%_100%_at_50%_0,rgb(20_30_50/.3),transparent)]" />
      </div>
      {children}
    </div>
  );
}
