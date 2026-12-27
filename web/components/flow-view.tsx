import { FileQuestionIcon, FolderIcon, InboxIcon } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { FileIcon } from '@/components/file-icon';
import { FileName } from '@/components/file-peek';
import { PickAll, PickBox } from '@/components/pick-box';
import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Item, ItemGroup, ItemMedia } from '@/components/ui/item';
import { fate, type Group, goes, pickable, type Row, shade } from '@/lib/rows';
import type { Store } from '@/lib/store';
import { cn } from '@/lib/utils';

/** The chart colours of the theme, one for each top folder; written out, because Tailwind looks for whole names. */
const LINES = ['stroke-chart-1', 'stroke-chart-2', 'stroke-chart-3', 'stroke-chart-4', 'stroke-chart-5'],
  ICONS = ['text-chart-1', 'text-chart-2', 'text-chart-3', 'text-chart-4', 'text-chart-5'];

/** The inbox on the left, the folders on the right, and a line from each file to its place. */
export function FlowView({
  groups,
  reading,
  store,
  open,
}: {
  /** The inbox has the same order as the folders, so no line crosses another. */
  groups: Group[];
  /** The name of the file at work. */
  reading: string;
  store: Store;
  open: (id: string) => void;
}) {
  const area = useRef<HTMLDivElement>(null),
    folders = groups.filter(g => g.id !== 'inbox'),
    rows = groups.flatMap(g => g.rows);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other files are other places
  useLayoutEffect(() => {
    const draw = () => area.current && place(area.current),
      seen = new ResizeObserver(draw);
    draw();
    seen.observe(area.current!);
    return () => seen.disconnect();
  }, [groups]);
  useEffect(() => {
    const el = area.current!,
      over = (e: Event) => light(el, (e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row),
      out = () => light(el);
    for (const name of ['pointerover', 'focusin']) el.addEventListener(name, over);
    for (const name of ['pointerleave', 'focusout']) el.addEventListener(name, out);
    return () => {
      for (const name of ['pointerover', 'focusin']) el.removeEventListener(name, over);
      for (const name of ['pointerleave', 'focusout']) el.removeEventListener(name, out);
    };
  }, []);
  return (
    <div
      ref={area}
      className="group/flow relative grid grid-cols-[minmax(0,1fr)_5rem_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_14rem_minmax(0,1fr)]"
    >
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full fill-none">
        {folders.map(g => {
          const color = LINES[shade(g, store.info)] ?? 'stroke-muted-foreground';
          return g.rows.map(r => (
            <path
              key={r.id}
              data-row={r.id}
              pathLength={1}
              className={cn(
                'stroke-2 transition-opacity group-data-lit/flow:opacity-15 data-hot:stroke-3 data-hot:opacity-100! motion-safe:animate-line',
                color,
                pickable(r) && !r.picked && 'opacity-20',
              )}
            />
          ));
        })}
      </svg>
      <section aria-label={store.info.inbox} className="col-start-1">
        <Card size="sm" className="h-full">
          <CardHeader>
            <CardTitle className="flex min-w-0 items-center gap-2">
              <InboxIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{store.info.inbox}</span>
            </CardTitle>
            <CardAction>
              <Badge variant="secondary" className="tabular-nums">
                {rows.filter(r => r.after !== 'moved' && r.after !== 'gone').length}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col px-1">
            <ItemGroup className="flex-1 gap-0 has-data-[size=xs]:gap-0">
              {rows.map(r => (
                <From key={r.id} row={r} busy={r.name === reading} store={store} open={open} />
              ))}
            </ItemGroup>
          </CardContent>
        </Card>
      </section>
      <div className="col-start-3 flex flex-col gap-3">
        {folders.map(g => {
          const Icon = g.id === 'review' ? FileQuestionIcon : FolderIcon,
            can = g.rows.filter(pickable),
            on = can.filter(r => r.picked).length;
          return (
            <section key={g.id} aria-label={g.name}>
              <Card size="sm" className="gap-1">
                <CardHeader>
                  <CardTitle className="flex min-w-0 items-center gap-2">
                    <PickAll rows={g.rows} store={store} label={`Pick all files for ${g.name}`} />
                    <Icon
                      className={cn('size-4 shrink-0', ICONS[shade(g, store.info)] ?? 'text-muted-foreground')}
                      aria-hidden
                    />
                    <span className="flex min-w-0">
                      {g.parent && g.id !== 'review' && (
                        <span className="truncate font-normal text-muted-foreground">{g.parent}</span>
                      )}
                      <span className="max-w-full shrink-0 truncate">
                        {g.parent && g.id !== 'review' && <span className="font-normal text-muted-foreground">/</span>}
                        {g.name}
                      </span>
                    </span>
                  </CardTitle>
                  <CardAction>
                    <Badge variant="secondary" className="tabular-nums">
                      {on < can.length ? `${on} of ${can.length}` : g.rows.length}
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardContent className="px-1">
                  <ItemGroup className="gap-0 has-data-[size=xs]:gap-0">
                    {g.rows.map(r => (
                      <To key={r.id} row={r} open={open} />
                    ))}
                  </ItemGroup>
                </CardContent>
              </Card>
            </section>
          );
        })}
      </div>
    </div>
  );
}
/** Draws every line from the edge of its left row to the edge of its right one. Measures first, then writes. */
function place(area: HTMLElement) {
  const box = area.getBoundingClientRect(),
    side = (name: string) =>
      new Map(
        [...area.querySelectorAll<HTMLElement>(`[data-side=${name}]`)].map(e => [
          e.dataset.row!,
          e.getBoundingClientRect(),
        ]),
      ),
    from = side('from'),
    to = side('to'),
    lines = [...area.querySelectorAll<SVGPathElement>('path[data-row]')].map(line => {
      const a = from.get(line.dataset.row!),
        b = to.get(line.dataset.row!);
      if (!a || !b) return [line, ''] as const;
      const x = a.right - box.left + 5, // the rows end a little before their cards
        y = a.top + a.height / 2 - box.top,
        x1 = b.left - box.left - 5,
        y1 = b.top + b.height / 2 - box.top,
        bend = (x1 - x) / 2;
      return [line, `M${x} ${y}C${x + bend} ${y} ${x1 - bend} ${y1} ${x1} ${y1}`] as const;
    });
  for (const [line, d] of lines) line.setAttribute('d', d);
}
/** One file stands out on both sides, with its line. Directly on the page: with many files React would be slow here. */
function light(area: HTMLElement, id?: string) {
  if (area.dataset.lit === id) return;
  for (const e of area.querySelectorAll('[data-hot]')) e.removeAttribute('data-hot');
  delete area.dataset.lit;
  const parts = id === undefined ? [] : area.querySelectorAll(`[data-row="${CSS.escape(id)}"]`);
  if (![...parts].some(e => e instanceof SVGPathElement)) return; // it stays, there is no line to show
  area.dataset.lit = id;
  for (const e of parts) e.setAttribute('data-hot', '');
}
const From = memo(function From({
  row,
  busy,
  store,
  open,
}: {
  row: Row;
  busy: boolean;
  store: Store;
  open: (id: string) => void;
}) {
  const stays = !goes(row) || row.after === 'stayed' || row.after === 'gone';
  return (
    <Item
      size="xs"
      role="listitem"
      data-row={row.id}
      data-side="from"
      className="max-h-14 min-h-8 flex-1 flex-nowrap py-0 data-hot:bg-muted"
    >
      <ItemMedia>
        <PickBox row={row} busy={busy} store={store} />
      </ItemMedia>
      <ItemMedia variant="icon" className="text-muted-foreground">
        <FileIcon name={row.name} />
      </ItemMedia>
      <FileName row={row} open={open} quiet={pickable(row) && !row.picked} />
      {stays && row.file && (
        <span className="ml-auto max-w-1/2 truncate text-xs text-muted-foreground" title={fate(row)}>
          {fate(row)}
        </span>
      )}
    </Item>
  );
});
const To = memo(function To({ row, open }: { row: Row; open: (id: string) => void }) {
  const name = row.file!.newName;
  return (
    <Item
      size="xs"
      role="listitem"
      data-row={row.id}
      data-side="to"
      className="min-h-8 flex-nowrap py-0 data-hot:bg-muted"
    >
      <FileName row={row} name={name} open={open} quiet={name === row.name || (pickable(row) && !row.picked)} again />
    </Item>
  );
});
