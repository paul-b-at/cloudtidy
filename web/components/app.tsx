'use client';
import { CircleAlertIcon, PowerOffIcon } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppSidebar } from '@/components/app-sidebar';
import { HistoryView } from '@/components/history-view';
import { ModelView } from '@/components/model-view';
import { PreviewView } from '@/components/preview-view';
import { TopBar } from '@/components/top-bar';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { UndoDialog } from '@/components/undo-dialog';
import { Ended } from '@/lib/server';
import { Store } from '@/lib/store';
import { start } from '@/lib/tab';

/** The token works once, so the page asks once, however often React mounts it. */
let opening: Promise<Store> | null = null;
const open = () => {
  opening ??= start().then(({ info, server }) => {
    const store = new Store(server, info);
    void store.preview();
    return store;
  });
  return opening;
};

export default function App() {
  const [store, setStore] = useState<Store | null>(null),
    [failed, setFailed] = useState<{ ended: boolean; text: string } | null>(null);
  useEffect(() => {
    open().then(setStore, e =>
      setFailed({
        ended: e instanceof Ended,
        text: e instanceof Ended ? 'Start it again in the terminal: cloudtidy open' : (e as Error).message,
      }),
    );
  }, []);
  if (failed)
    return (
      <main className="flex min-h-svh">
        <Failed {...failed} />
      </main>
    );
  return store && <Opened store={store} />;
}
function Failed({ ended, text, again }: { ended: boolean; text: string; again?: () => void }) {
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon">{ended ? <PowerOffIcon /> : <CircleAlertIcon />}</EmptyMedia>
        <EmptyTitle>{ended ? 'cloudtidy has ended' : 'That did not work'}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {again && (
        <EmptyContent>
          <Button onClick={again}>Try again</Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
function Opened({ store }: { store: Store }) {
  const state = useSyncExternalStore(store.subscribe, store.get),
    /** Which folder is chosen on the side; empty: all. */
    [where, setWhere] = useState('');
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void store.alive();
    }, 60_000);
    return () => clearInterval(timer);
  }, [store]);
  const failed = state.failed;
  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar
          store={store}
          state={state}
          where={where}
          choose={id => {
            setWhere(id);
            if (state.view !== 'preview') void store.show('preview');
          }}
        />
        <SidebarInset className="min-w-0">
          <TopBar store={store} state={state} />
          {failed ? (
            <Failed {...failed} again={failed.ended ? undefined : () => void store.show('preview')} />
          ) : state.view === 'preview' ? (
            <PreviewView store={store} state={state} where={where} all={() => setWhere('')} />
          ) : state.view === 'history' ? (
            <HistoryView store={store} state={state} />
          ) : (
            <ModelView state={state} />
          )}
        </SidebarInset>
        <UndoDialog store={store} state={state} />
      </SidebarProvider>
    </TooltipProvider>
  );
}
