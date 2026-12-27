import { FolderInputIcon, RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { files, picks } from '@/lib/rows';
import type { State, Store } from '@/lib/store';

const TITLES = { preview: 'Preview', history: 'History', model: 'Model' };
export function TopBar({ store, state }: { store: Store; state: State }) {
  const n = picks(state.rows).length,
    { work, plan, failed, view } = state;
  return (
    <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-center" />
      <h1 className="text-base font-medium">{TITLES[view]}</h1>
      {view === 'preview' && !failed && (
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" disabled={!!work} onClick={() => void store.preview()}>
            <RefreshCwIcon data-icon="inline-start" />
            Look again
          </Button>
          {(plan || work) && (
            <Button disabled={!plan || !!work || !n} onClick={() => void store.sort()}>
              {work?.what === 'Moving' ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <FolderInputIcon data-icon="inline-start" />
              )}
              {work?.what === 'Moving' ? 'Sorting' : n ? `Sort ${files(n)}` : 'Sort'}
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
