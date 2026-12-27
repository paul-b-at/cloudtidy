import { FolderIcon, HistoryIcon, Undo2Icon } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { files } from '@/lib/rows';
import type { State, Store } from '@/lib/store';
import type { HistoryRun } from '../../src/web/api';

export function HistoryView({ store, state }: { store: Store; state: State }) {
  const runs = state.history;
  if (!runs)
    return (
      <div className="p-4 lg:p-6">
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  if (!runs.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HistoryIcon />
          </EmptyMedia>
          <EmptyTitle>Nothing was sorted yet</EmptyTitle>
          <EmptyDescription>What you sort is listed here, and can be put back from here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="flex flex-col gap-4 p-4 lg:p-6">
      {runs.map((r, n) => (
        <Run key={r.id} run={r} open={!n} busy={!!state.work} back={() => void store.look(r.id)} />
      ))}
    </div>
  );
}
function Run({ run, open, busy, back }: { run: HistoryRun; open: boolean; busy: boolean; back: () => void }) {
  const undone = run.files.filter(f => f.undone).length,
    all = undone === run.files.length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {new Date(run.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
        </CardTitle>
        <CardDescription>
          {files(run.files.length)} sorted{all ? ', all put back' : undone ? `, ${undone} put back` : ''}
        </CardDescription>
        {!all && (
          <CardAction>
            <Button variant="outline" size="sm" disabled={busy} onClick={back}>
              <Undo2Icon data-icon="inline-start" />
              Put back
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        <Accordion defaultValue={open ? ['files'] : []}>
          <AccordionItem value="files">
            <AccordionTrigger>What went where</AccordionTrigger>
            <AccordionContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead>
                    <TableHead>Went to</TableHead>
                    <TableHead className="hidden xl:table-cell">New name</TableHead>
                    <TableHead className="hidden lg:table-cell">Because</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {run.files.map(f => (
                    <TableRow key={`${f.name}/${f.newName}`} className={f.undone ? 'text-muted-foreground' : ''}>
                      <TableCell className="max-w-40 truncate sm:max-w-64">{f.name}</TableCell>
                      <TableCell>
                        <Badge variant={f.undone ? 'outline' : 'secondary'}>
                          {f.undone ? <Undo2Icon data-icon="inline-start" /> : <FolderIcon data-icon="inline-start" />}
                          {f.undone ? 'put back' : f.folder}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden max-w-72 truncate xl:table-cell">
                        {f.newName === f.name ? <span className="text-muted-foreground">the same</span> : f.newName}
                      </TableCell>
                      <TableCell className="hidden max-w-72 truncate text-muted-foreground lg:table-cell">
                        {f.why}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </CardContent>
    </Card>
  );
}
