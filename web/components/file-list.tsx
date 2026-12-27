import { ArrowRightIcon, FolderIcon, InboxIcon } from 'lucide-react';
import { memo } from 'react';
import { FileIcon } from '@/components/file-icon';
import { FileName } from '@/components/file-peek';
import { PickAll, PickBox } from '@/components/pick-box';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fate, goes, type Row, size } from '@/lib/rows';
import type { Store } from '@/lib/store';

/** One line per file: from where it is to where it goes. */
export function FileList({
  rows,
  reading,
  store,
  open,
}: {
  rows: Row[];
  /** The name of the file at work. */
  reading: string;
  store: Store;
  open: (id: string) => void;
}) {
  if (!rows.length) return null;
  return (
    <Card className="py-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10 pl-4">
              <PickAll rows={rows} store={store} label="Pick all files" />
            </TableHead>
            <TableHead>File</TableHead>
            <TableHead>Goes to</TableHead>
            <TableHead className="hidden xl:table-cell">New name</TableHead>
            <TableHead className="hidden lg:table-cell">Because</TableHead>
            <TableHead className="hidden pr-4 text-right sm:table-cell">Size</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(r => (
            <Line key={r.id} row={r} busy={r.name === reading} inbox={store.info.inbox} store={store} open={open} />
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
const Line = memo(function Line({
  row,
  busy,
  inbox,
  store,
  open,
}: {
  row: Row;
  busy: boolean;
  inbox: string;
  store: Store;
  open: (id: string) => void;
}) {
  const { file } = row,
    leaves = goes(row) && row.after !== 'stayed' && row.after !== 'gone';
  return (
    <TableRow>
      <TableCell className="pl-4">
        <PickBox row={row} busy={busy} store={store} />
      </TableCell>
      <TableCell className="max-w-40 sm:max-w-64">
        <span className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
          <FileIcon name={row.name} />
          <FileName row={row} open={open} />
        </span>
      </TableCell>
      <TableCell>
        {file && (
          <span className="flex items-center gap-2">
            {leaves && <ArrowRightIcon className="size-4 text-muted-foreground" aria-hidden />}
            <Badge variant={leaves ? 'secondary' : 'outline'}>
              {leaves ? <FolderIcon data-icon="inline-start" /> : <InboxIcon data-icon="inline-start" />}
              {leaves ? file.folder : `stays in ${inbox}`}
            </Badge>
          </span>
        )}
      </TableCell>
      <TableCell className="hidden max-w-60 truncate xl:table-cell">
        {leaves &&
          (file!.newName === row.name ? <span className="text-muted-foreground">the same</span> : file!.newName)}
      </TableCell>
      <TableCell className="hidden max-w-52 truncate text-muted-foreground lg:table-cell">
        {file && fate(row)}
      </TableCell>
      <TableCell className="hidden pr-4 text-right text-muted-foreground tabular-nums sm:table-cell">
        {file && size(file.size)}
      </TableCell>
    </TableRow>
  );
});
