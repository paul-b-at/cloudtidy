import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { useState } from 'react';
import { FilePeek } from '@/components/file-peek';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableRow } from '@/components/ui/table';
import { fate, goes, pickable, type Row, size } from '@/lib/rows';
import type { State, Store } from '@/lib/store';

/** One file: its first page, where it goes, and why. The arrow keys go to the next one. */
export function FileSheet({
  rows,
  id,
  choose,
  store,
  state,
}: {
  rows: Row[];
  id: string | null;
  choose: (id: string | null) => void;
  store: Store;
  state: State;
}) {
  const list = rows.filter(r => r.file),
    at = list.findIndex(r => r.id === id),
    row = list[at],
    /** Still there while the sheet slides away. */
    [last, setLast] = useState<Row | undefined>(row);
  if (row && row !== last) setLast(row);
  const step = (n: number) => {
    const next = list[at + n];
    if (next) choose(next.id);
  };
  const shown = row ?? last;
  return (
    <Sheet open={!!row} onOpenChange={open => !open && choose(null)}>
      <SheetContent
        className="w-full overflow-y-auto sm:max-w-md"
        onKeyDown={e => {
          const n = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          if (!n) return;
          e.preventDefault();
          step(n);
        }}
      >
        {shown?.file && (
          <>
            <SheetHeader className="pr-12">
              <SheetTitle className="break-all">{shown.name}</SheetTitle>
              <SheetDescription>{size(shown.file.size)}</SheetDescription>
            </SheetHeader>
            <FilePeek
              key={shown.id}
              name={shown.name}
              id={shown.id}
              store={store}
              className="mx-4 h-[min(28rem,55vh)] shrink-0 border"
            />
            <div className="px-2">
              <Facts row={shown} inbox={store.info.inbox} />
            </div>
            <SheetFooter className="flex-row items-center">
              <Button variant="outline" size="icon" disabled={at < 1} onClick={() => step(-1)} aria-label="File before">
                <ChevronUpIcon />
              </Button>
              <Button
                variant="outline"
                size="icon"
                disabled={at < 0 || at >= list.length - 1}
                onClick={() => step(1)}
                aria-label="Next file"
              >
                <ChevronDownIcon />
              </Button>
              {pickable(shown) && state.work?.what !== 'Moving' && (
                <Button
                  variant={shown.picked ? 'outline' : 'default'}
                  className="ml-auto"
                  onClick={() => store.pick([shown.id], !shown.picked)}
                >
                  {shown.picked ? 'Leave it in the inbox' : 'Pick it'}
                </Button>
              )}
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
function Facts({ row, inbox }: { row: Row; inbox: string }) {
  const f = row.file!,
    leaves = goes(row) && row.after !== 'stayed' && row.after !== 'gone',
    facts: [string, string][] = [
      ['Folder', leaves ? f.folder : row.after === 'gone' ? `not in ${inbox} any more` : `stays in ${inbox}`],
      ...(leaves ? ([['Name', f.newName === f.name ? 'stays as it is' : f.newName]] as [string, string][]) : []),
      [
        'Because',
        row.after === 'stayed' && goes(row) ? 'you did not pick it' : row.after === 'gone' ? fate(row) : f.why,
      ],
      ...(f.sure && row.after !== 'stayed' ? ([['Model', f.sure]] as [string, string][]) : []),
    ];
  return (
    <Table>
      <TableBody>
        {facts.map(([label, value]) => (
          <TableRow key={label}>
            <TableHead scope="row" className="w-24 align-top text-muted-foreground">
              <span className="inline-block pt-2.5 pb-2">{label}</span>
            </TableHead>
            <TableCell className="py-2.5 break-words whitespace-normal">{value}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
