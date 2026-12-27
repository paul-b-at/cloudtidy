import { FileQuestionIcon, FolderIcon, InboxIcon } from 'lucide-react';
import { memo } from 'react';
import { FileIcon } from '@/components/file-icon';
import { FileName } from '@/components/file-peek';
import { PickAll, PickBox } from '@/components/pick-box';
import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { fate, type Group, goes, pickable, type Row } from '@/lib/rows';
import type { Store } from '@/lib/store';

const hint = (g: Group) =>
  g.id === 'review'
    ? 'You decide where these belong'
    : g.id !== 'inbox'
      ? g.parent && `in ${g.parent}`
      : g.rows.some(r => !r.file)
        ? 'Not read yet'
        : 'These stay where they are';

/** Every folder with the files it gets, under their new names: the picture of how it will look. */
export function FolderCards({
  groups,
  reading,
  store,
  open,
}: {
  groups: Group[];
  /** The name of the file at work. */
  reading: string;
  store: Store;
  open: (id: string) => void;
}) {
  return (
    <div className="gap-4 md:columns-2 2xl:columns-3">
      {groups.map(g => {
        const Icon = g.id === 'inbox' ? InboxIcon : g.id === 'review' ? FileQuestionIcon : FolderIcon,
          can = g.rows.filter(pickable),
          on = can.filter(r => r.picked).length;
        return (
          <section key={g.id} aria-label={g.name} className="break-inside-avoid px-px pt-px pb-4">
            <Card size="sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <PickAll rows={g.rows} store={store} label={`Pick all files for ${g.name}`} />
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{g.name}</span>
                </CardTitle>
                {hint(g) && <CardDescription className="truncate text-xs">{hint(g)}</CardDescription>}
                <CardAction>
                  <Badge variant="secondary" className="tabular-nums">
                    {on < can.length ? `${on} of ${can.length}` : g.rows.length}
                  </Badge>
                </CardAction>
              </CardHeader>
              <CardContent className="px-1">
                <ItemGroup className="gap-0 has-data-[size=xs]:gap-0">
                  {g.rows.map(r => (
                    <FileRow key={r.id} row={r} busy={r.name === reading} store={store} open={open} />
                  ))}
                </ItemGroup>
              </CardContent>
            </Card>
          </section>
        );
      })}
    </div>
  );
}
const FileRow = memo(function FileRow({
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
  const { file } = row,
    leaves = goes(row) && row.after !== 'stayed' && row.after !== 'gone',
    name = leaves ? file!.newName : row.name,
    more =
      !leaves || file!.kind === 'review'
        ? file
          ? fate(row)
          : ''
        : file!.newName === row.name
          ? ''
          : `was ${row.name}`;
  return (
    <Item size="xs" role="listitem" className="flex-nowrap items-start py-1.5">
      <ItemMedia className="h-5 translate-y-0! self-start">
        <PickBox row={row} busy={busy} store={store} />
      </ItemMedia>
      <ItemMedia variant="icon" className="h-5 translate-y-0! self-start text-muted-foreground">
        <FileIcon name={row.name} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <FileName row={row} name={name} open={open} quiet={pickable(row) && !row.picked} />
        </ItemTitle>
        {more && <ItemDescription className="line-clamp-1 break-all">{more}</ItemDescription>}
      </ItemContent>
    </Item>
  );
});
