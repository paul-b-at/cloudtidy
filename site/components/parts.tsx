import { cn } from 'cn';
import { ChevronRight } from 'lucide-react';
import Image, { type StaticImageData } from 'next/image';
import type { ComponentProps, ReactNode } from 'react';
import icon from '@/app/icon.svg';
import { Reveal } from './reveal';

export const AppIcon = ({ size, className }: { size: number; className?: string }) => (
  <Image src={icon} alt="" width={size} height={size} className={className} loading="eager" />
);

export function Section({ className, ...rest }: ComponentProps<'section'>) {
  return (
    <section
      className={cn(
        'relative flex w-full flex-col items-center gap-14 overflow-clip px-5 py-18 tab:px-7 tab:py-24 desk:px-10 desk:py-30',
        className,
      )}
      {...rest}
    />
  );
}

/** The small line, the heading in two tones, and a sentence or two. */
export function Heading({
  eyebrow,
  title: [first, second],
  children,
  night,
  left,
}: {
  eyebrow: string;
  title: [string, string];
  children?: ReactNode;
  night?: boolean;
  left?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex w-full max-w-[780px] flex-col gap-4',
        left ? 'items-start text-left' : 'items-center text-center',
      )}
    >
      <p className={cn('type-eyebrow', night ? 'text-night-brand' : 'text-brand')}>{eyebrow}</p>
      <h2 className={cn('type-h2 text-balance', night && 'text-white')}>
        <span className="inline-block">{first}</span>{' '}
        <span className={cn('inline-block', night ? 'text-night-2/70' : 'text-ink-3')}>{second}</span>
      </h2>
      {children && (
        <p
          className={cn(
            'type-lead max-w-[680px] pt-2',
            left ? 'text-pretty' : 'text-balance',
            night ? 'text-night-2' : 'text-ink-2',
          )}
        >
          {children}
        </p>
      )}
    </div>
  );
}

const looks = {
  main: 'rounded-full bg-fill px-[22px] py-[13px] text-[15px] font-medium text-white hover:bg-fill-2',
  light: 'rounded-full bg-white px-[22px] py-[13px] text-[15px] font-medium text-black hover:bg-white/85',
  small: 'rounded-full bg-fill px-[15px] py-2 text-[13px] font-medium text-white hover:bg-fill-2',
  link: 'group/link gap-1 py-1 text-[17px] text-brand hover:text-brand-2',
};
export function Button({
  look = 'main',
  className,
  children,
  ...rest
}: ComponentProps<'a'> & { look?: keyof typeof looks }) {
  return (
    <a
      className={cn(
        'inline-flex items-center justify-center leading-none tracking-[-0.01em] whitespace-nowrap transition-colors duration-300 ease-soft',
        looks[look],
        className,
      )}
      {...rest}
    >
      {children}
      {look === 'link' && (
        <ChevronRight
          aria-hidden
          size={16}
          strokeWidth={2.2}
          className="mt-px transition-transform duration-300 ease-soft group-hover/link:translate-x-[3px]"
        />
      )}
    </a>
  );
}

export type Views = Record<'light' | 'dark', StaticImageData>;

/** A picture of the page of cloudtidy, which looks like the rest of the device as well. */
export const Picture = ({
  picture: { light, dark },
  className,
  ...rest
}: Omit<ComponentProps<typeof Image>, 'src'> & { picture: Views }) => (
  <picture>
    <source srcSet={dark.src} media="(prefers-color-scheme: dark)" />
    <Image src={light} className={cn('block h-auto w-full', className)} {...rest} />
  </picture>
);

/** A window of the browser, because that is where cloudtidy shows its page. */
export function Window({
  picture,
  alt,
  className,
  bar = true,
}: {
  picture: Views;
  alt: string;
  className?: string;
  bar?: boolean;
}) {
  return (
    <div className={cn('hairline relative w-full overflow-clip rounded-xl bg-card [--line:14%]', className)}>
      {bar && (
        <div className="hairline relative flex h-9 items-center bg-mist-2/40 px-3.5 [--line-width:0_0_1px]">
          <div className="flex flex-1 gap-2">
            <span className="size-3 rounded-full bg-[#ff5f57]" />
            <span className="size-3 rounded-full bg-[#febc2e]" />
            <span className="size-3 rounded-full bg-[#28c840]" />
          </div>
          <p className="rounded-md bg-tone/5 px-4 py-1 text-[12px] leading-none text-ink-2">127.0.0.1</p>
          <span className="flex-1" />
        </div>
      )}
      <Picture picture={picture} alt={alt} />
    </div>
  );
}

export { Reveal };
