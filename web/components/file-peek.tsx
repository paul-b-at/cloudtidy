import { PreviewCard } from '@base-ui/react/preview-card';
import { FileXIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Skeleton } from '@/components/ui/skeleton';
import type { Peek } from '@/lib/peeks';
import type { Row } from '@/lib/rows';
import type { Store } from '@/lib/store';
import { cn } from '@/lib/utils';

interface Shown {
  id: string;
  name: string;
}
/** One card for all names on the page: with many files, one for each would make it slow. */
const card = PreviewCard.createHandle<Shown>();

/** The first page of a file, or its first lines, or why there is neither. The size is fixed, so that nothing jumps. */
export function FilePeek({ store, id, name, className }: Shown & { store: Store; className: string }) {
  const [peek, setPeek] = useState<Peek | null>(null);
  useEffect(() => {
    let over = false;
    // not for every file that the pointer or the arrow keys pass
    const timer = setTimeout(() => void store.peeks.get(id).then(p => over || setPeek(p)), 80);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [store, id]);
  return (
    <div className={cn('flex items-center justify-center overflow-hidden rounded-md bg-muted', className)}>
      {!peek ? (
        <Skeleton className="size-full" />
      ) : 'url' in peek ? (
        // biome-ignore lint/performance/noImgElement: a picture from this Mac, nothing for the image service of Next.js
        <img src={peek.url} alt={`First page of ${name}`} className="max-h-full max-w-full object-contain" />
      ) : 'lines' in peek ? (
        <div className="size-full mask-b-from-80% p-3 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">
          {peek.lines.join('\n')}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 p-6 text-center text-xs text-balance text-muted-foreground">
          <FileXIcon className="size-6" aria-hidden />
          No preview: {peek.why}
        </div>
      )}
    </div>
  );
}
/** Belongs once on the page. */
export function PeekCard({ store }: { store: Store }) {
  return (
    <HoverCard
      handle={card as PreviewCard.Handle<unknown>}
      onOpenChange={(open, e) => {
        if (open && e.reason === 'trigger-focus') e.cancel(); // the keyboard has the panel: Enter opens it
      }}
    >
      {({ payload }) => {
        const shown = payload as Shown | undefined;
        return (
          <HoverCardContent side="right" sideOffset={12} className="w-72 p-1.5">
            {shown && <FilePeek key={shown.id} store={store} {...shown} className="h-88" />}
          </HoverCardContent>
        );
      }}
    </HoverCard>
  );
}
/** The name of a file. Pointing at it shows the file, a click tells everything about it. */
export function FileName({
  row,
  name = row.name,
  quiet = false,
  again = false,
  open,
}: {
  row: Row;
  /** Its new name, where that is what counts. */
  name?: string;
  quiet?: boolean;
  /** It stands on the page twice: the Tab key stops only at the first. */
  again?: boolean;
  open: (id: string) => void;
}) {
  return (
    <HoverCardTrigger
      handle={card as PreviewCard.Handle<unknown>}
      payload={{ id: row.id, name: row.name } satisfies Shown}
      delay={350}
      closeDelay={100}
      render={<Button variant="link" />}
      aria-disabled={!row.file}
      tabIndex={again ? -1 : undefined}
      onClick={() => {
        card.close();
        if (row.file) open(row.id);
      }}
      className={cn(
        'h-auto max-w-full min-w-0 shrink justify-start p-0 text-foreground aria-disabled:cursor-default aria-disabled:no-underline aria-disabled:opacity-50',
        quiet && 'text-muted-foreground',
      )}
    >
      <span className="truncate">{name}</span>
    </HoverCardTrigger>
  );
}
