import { GaugeIcon, InfoIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { files } from '@/lib/rows';
import type { State } from '@/lib/store';

export function ModelView({ state }: { state: State }) {
  const s = state.stats;
  if (!s)
    return (
      <div className="p-4 lg:p-6">
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  if (!s.decided)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <GaugeIcon />
          </EmptyMedia>
          <EmptyTitle>No numbers yet</EmptyTitle>
          <EmptyDescription>They come with the first files that cloudtidy reads.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="flex flex-col gap-4 p-4 lg:gap-6 lg:p-6">
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ['Settled by a keyword', s.byRule, `of ${files(s.decided)}`],
            ['Rated by the model', s.rated, 'with a number for how sure it was'],
          ] as const
        ).map(([label, value, hint]) => (
          <Card key={label} size="sm">
            <CardHeader>
              <CardDescription>{label}</CardDescription>
              <CardTitle className="text-2xl font-semibold tabular-nums group-data-[size=sm]/card:text-2xl">
                {value}
              </CardTitle>
              <CardDescription className="text-xs">{hint}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>
      <Alert>
        <InfoIcon />
        <AlertTitle>These numbers decide nothing</AlertTitle>
        <AlertDescription>The model is just as sure of some wrong answers.</AlertDescription>
      </Alert>
      {s.folders.length > 0 && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Folder</TableHead>
                <TableHead className="text-right">Files</TableHead>
                <TableHead>On average</TableHead>
                <TableHead>Lowest</TableHead>
                <TableHead className="hidden pr-4 lg:table-cell">Doubts</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.folders.map(f => (
                <TableRow key={f.folder}>
                  <TableCell className="pl-4 font-medium">{f.folder || 'no folder'}</TableCell>
                  <TableCell className="text-right tabular-nums">{f.files}</TableCell>
                  <Percent label={`${f.folder || 'no folder'}, on average`} value={f.average} />
                  <Percent label={`${f.folder || 'no folder'}, lowest`} value={f.lowest} />
                  <TableCell className="hidden pr-4 whitespace-normal lg:table-cell">
                    <span className="flex flex-wrap gap-1">
                      {f.doubts.map(d => (
                        <Badge key={d} variant="outline">
                          {d}
                        </Badge>
                      ))}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
function Percent({ label, value }: { label: string; value: number }) {
  return (
    <TableCell>
      <span className="flex items-center gap-2">
        <Progress value={value} aria-label={label} className="w-20" />
        <span className="tabular-nums">{value} %</span>
      </span>
    </TableCell>
  );
}
