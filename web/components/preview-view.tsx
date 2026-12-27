import {
  CircleCheckIcon,
  FolderOpenIcon,
  InboxIcon,
  InfoIcon,
  LayoutGridIcon,
  ListIcon,
  SearchIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { FileList } from '@/components/file-list';
import { PeekCard } from '@/components/file-peek';
import { FileSheet } from '@/components/file-sheet';
import { FlowView } from '@/components/flow-view';
import { FolderCards } from '@/components/folder-cards';
import { PickAll } from '@/components/pick-box';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
import { Progress, ProgressLabel } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-mobile';
import { count, files, found, groups, pickable, type Row, within } from '@/lib/rows';
import type { State, Store } from '@/lib/store';

export function PreviewView({
  store,
  state,
  where,
  all,
}: {
  store: Store;
  state: State;
  where: string;
  all: () => void;
}) {
  const { rows, work, result, notes, skipped } = state,
    { info } = store,
    [typed, setTyped] = useState(''),
    [open, setOpen] = useState<string | null>(null),
    [view, setView] = useState('folders'),
    /** The lines need the room. */
    narrow = useIsMobile(),
    search = useDeferredValue(typed),
    field = useRef<HTMLInputElement>(null),
    show = useMemo(
      () =>
        groups(rows, info)
          .filter(g => within(where, g.id))
          .map(g => (search.trim() ? { ...g, rows: g.rows.filter(r => found(r, search)) } : g))
          .filter(g => g.rows.length),
      [rows, info, where, search],
    ),
    seen = useMemo(() => show.flatMap(g => g.rows), [show]),
    can = seen.filter(pickable),
    held = rows.filter(r => r.file?.kind === 'held').length;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !(e.target instanceof HTMLInputElement && e.target.type === 'search')
      ) {
        e.preventDefault();
        field.current?.focus();
      }
      // the arrow keys go from tick to tick
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0,
        at = step && (e.target as HTMLElement).closest<HTMLElement>('[data-pick]');
      if (!at) return;
      e.preventDefault();
      const ticks = [...document.querySelectorAll<HTMLElement>('[data-pick]')];
      ticks[ticks.indexOf(at) + step]?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  const openFile = useCallback((id: string) => setOpen(id), []);
  if (!rows.length && !work && !state.notes.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>{result ? result.title : 'Nothing to sort'}</EmptyTitle>
          <EmptyDescription>Put files into this folder, then look again.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <code className="max-w-full font-mono text-xs break-all text-muted-foreground">{info.path}</code>
          <Button variant="outline" onClick={() => void store.preview()}>
            Look again
          </Button>
        </EmptyContent>
      </Empty>
    );
  return (
    <div className="flex flex-1 flex-col gap-4 p-4 lg:gap-6 lg:p-6">
      {work && (
        <Progress value={work.total ? (work.done / work.total) * 100 : null}>
          <ProgressLabel className="max-w-full truncate">
            {work.total
              ? `${work.what} ${Math.min(work.done + 1, work.total)} of ${work.total}`
              : work.what === 'Reading'
                ? 'Reading the inbox'
                : 'Moving'}
            {work.name && <span className="font-normal text-muted-foreground"> {work.name}</span>}
          </ProgressLabel>
        </Progress>
      )}
      {result && (
        <Alert className={result.run ? 'pr-36 has-data-[slot=alert-action]:pr-36' : ''}>
          <CircleCheckIcon />
          <AlertTitle>{result.title}</AlertTitle>
          {result.text && <AlertDescription>{result.text}</AlertDescription>}
          {result.run && (
            <AlertAction className="top-1/2 -translate-y-1/2">
              <Button size="sm" variant="outline" onClick={() => void store.look(result.run)}>
                Put them back
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}
      {notes.map(n => (
        <Alert key={n.text}>
          {n.warn ? <TriangleAlertIcon /> : <InfoIcon />}
          <AlertTitle>{n.text}</AlertTitle>
        </Alert>
      ))}
      {held > 0 && state.plan && (
        <Alert className="has-data-[slot=alert-action]:pr-32">
          <InfoIcon />
          <AlertTitle>
            {files(held)} you put back {held === 1 ? 'is' : 'are'} left alone
          </AlertTitle>
          <AlertAction className="top-1/2 -translate-y-1/2">
            <Button size="sm" variant="outline" onClick={() => void store.preview(true)}>
              Include {held === 1 ? 'it' : 'them'}
            </Button>
          </AlertAction>
        </Alert>
      )}
      <Numbers rows={rows} />
      <Tabs
        value={narrow && view === 'diagram' ? 'folders' : view}
        onValueChange={v => setView(String(v))}
        className="flex-1 gap-4"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <TabsList>
            <TabsTrigger value="folders" className="px-2.5">
              <LayoutGridIcon />
              Folders
            </TabsTrigger>
            <TabsTrigger value="diagram" className="hidden px-2.5 md:inline-flex">
              <WorkflowIcon />
              Diagram
            </TabsTrigger>
            <TabsTrigger value="list" className="px-2.5">
              <ListIcon />
              List
            </TabsTrigger>
          </TabsList>
          {can.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <PickAll rows={seen} store={store} label="Pick all files" />
              <span className="tabular-nums">
                {can.filter(r => r.picked).length} of {files(can.length)} picked
              </span>
            </div>
          )}
          {where && (
            <Button variant="link" className="px-0" onClick={all}>
              Show all folders
            </Button>
          )}
          <InputGroup className="w-full sm:ml-auto sm:w-64">
            <InputGroupInput
              ref={field}
              type="search"
              placeholder="Find a file"
              aria-label="Find a file"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={e => setTyped(e.target.value)}
              onKeyDown={e => e.key === 'Escape' && setTyped('')}
            />
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupAddon align="inline-end">
              <Kbd>/</Kbd>
            </InputGroupAddon>
          </InputGroup>
        </div>
        <TabsContent value="folders">
          <FolderCards groups={show} reading={work?.name ?? ''} store={store} open={openFile} />
        </TabsContent>
        <TabsContent value="diagram">
          {seen.length > 0 && <FlowView groups={show} reading={work?.name ?? ''} store={store} open={openFile} />}
        </TabsContent>
        <TabsContent value="list">
          <FileList rows={seen} reading={work?.name ?? ''} store={store} open={openFile} />
        </TabsContent>
        {!seen.length && !work && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderOpenIcon />
              </EmptyMedia>
              <EmptyTitle>No file here</EmptyTitle>
              <EmptyDescription>
                {search.trim() ? `Nothing matches “${search.trim()}”.` : 'This folder gets no file.'}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                variant="outline"
                onClick={() => {
                  setTyped('');
                  all();
                }}
              >
                Show all files
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </Tabs>
      {skipped.length > 0 && (
        <Accordion>
          <AccordionItem value="skipped">
            <AccordionTrigger>{count(skipped.length, 'thing')} in the inbox left out</AccordionTrigger>
            <AccordionContent className="flex flex-col gap-2">
              {skipped.map(s => (
                <div key={s.name} className="flex flex-wrap items-center gap-2">
                  <span className="break-all">{s.name}</span>
                  <Badge variant="outline">{s.why}</Badge>
                </div>
              ))}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
      <PeekCard store={store} />
      <FileSheet rows={seen} id={open} choose={setOpen} store={store} state={state} />
    </div>
  );
}
/** What the preview says in three numbers; after a sort, what it did. */
function Numbers({ rows }: { rows: Row[] }) {
  const over = rows.some(r => r.after),
    n = (f: (r: Row) => boolean) => rows.filter(f).length,
    left = (r: Row) => r.after === '' || r.after === 'moved',
    move = n(r => r.file?.kind === 'move' && left(r)),
    review = n(r => r.file?.kind === 'review' && left(r)),
    unread = n(r => !r.file),
    cards: [string, number, string][] = [
      [over ? 'Sorted' : 'Get a folder', move, over ? 'moved to their folders' : 'cloudtidy knows where they belong'],
      [over ? 'In review' : 'Go to review', review, 'you decide where they belong'],
      [
        'Stay in the inbox',
        rows.length - move - review - unread,
        unread ? `${unread} not read yet` : 'nothing happens to them',
      ],
    ];
  return (
    <div className="grid grid-cols-3 gap-2 sm:gap-4">
      {cards.map(([label, value, hint]) => (
        <Card key={label} size="sm">
          <CardHeader>
            <CardDescription>{label}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums group-data-[size=sm]/card:text-2xl">
              {value}
            </CardTitle>
            <CardDescription className="hidden text-xs sm:block">{hint}</CardDescription>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}
