'use client';

import { cn } from 'cn';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

/** Lines for the terminal, with a button to copy them all. */
export function Commands({ lines, night }: { lines: readonly string[]; night?: boolean }) {
  const [copied, setCopied] = useState(false),
    Icon = copied ? Check : Copy,
    quiet = night ? 'text-night-2' : 'text-ink-2';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
    } catch {
      return; // the browser said no: the lines can still be selected
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div
      className={cn(
        'hairline relative w-full overflow-clip rounded-xl',
        night ? 'bg-white/10 text-white [--line-color:rgb(255_255_255/.12)]' : 'bg-card',
      )}
    >
      <div className={cn('flex items-center justify-between pt-1.5 pr-1.5 pl-4', quiet)}>
        <p className="type-small">Terminal</p>
        <button
          type="button"
          onClick={copy}
          className={cn(
            'type-small relative z-1 flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 transition-colors',
            night ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-mist hover:text-ink',
          )}
        >
          <Icon aria-hidden size={14} strokeWidth={2.2} />
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-4 pt-1 pb-4 font-mono text-[13px] leading-[1.75]">
        <code>{lines.join('\n')}</code>
      </pre>
    </div>
  );
}
