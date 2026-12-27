'use client';

import { cn } from 'cn';
import { type ComponentProps, useEffect, useRef, useState } from 'react';

/** True from the first time that much of the element has been in the window. */
export function useSeen<T extends Element>(share = 0) {
  const ref = useRef<T>(null),
    [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new IntersectionObserver(
      entries => {
        if (!entries.some(e => e.isIntersecting)) return;
        setSeen(true);
        watch.disconnect();
      },
      { threshold: share },
    );
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [share]);
  return [ref, seen] as const;
}

/** Fades and moves into place the first time it is seen. */
export function Reveal({
  delay,
  from,
  className,
  ...rest
}: ComponentProps<'div'> & { delay?: number; from?: 'right' }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div
      ref={ref}
      data-from={from}
      data-shown={seen || undefined}
      className={cn('reveal', className)}
      style={delay ? ({ '--delay': `${delay}s` } as object) : undefined}
      {...rest}
    />
  );
}
