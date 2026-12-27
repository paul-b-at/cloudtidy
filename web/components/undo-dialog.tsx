import { TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { files } from '@/lib/rows';
import type { State, Store } from '@/lib/store';

/** Shows what would go back, asks, does it. Also says why something cannot be done now. */
export function UndoDialog({ store, state }: { store: Store; state: State }) {
  const now = state.look || state.refused ? { look: state.look, refused: state.refused } : null,
    /** Still there while the dialog fades. */
    [last, setLast] = useState(now);
  if (now && (now.look !== last?.look || now.refused !== last?.refused)) setLast(now);
  const { look, refused } = now ?? last ?? { look: null, refused: null },
    { inbox } = store.info,
    good = look?.files.filter(f => !f.why) ?? [],
    bad = look?.files.filter(f => f.why) ?? [],
    home = good.every(f => f.folder === inbox);
  return (
    <AlertDialog open={!!now} onOpenChange={open => !open && store.close()}>
      <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {refused
              ? refused.title
              : good.length
                ? `Put ${files(good.length)} back${home ? ' into the inbox' : ''}?`
                : 'Nothing can go back'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {refused
              ? refused.text
              : good.length
                ? 'They get their old names again. Later runs leave them alone until you include them.'
                : 'Every file of this run is somewhere else now.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!refused && (good.length > 0 || bad.length > 0) && (
          <div className="flex max-h-[45svh] flex-col gap-3 overflow-y-auto">
            {good.length > 0 && (
              <ItemGroup className="gap-0 has-data-[size=xs]:gap-0">
                {good.map(f => (
                  <Item key={`${f.folder}/${f.to}`} size="xs" role="listitem" className="px-0 py-1">
                    <ItemContent className="min-w-0">
                      <ItemTitle className="font-normal break-all">{f.to}</ItemTitle>
                      {f.folder !== inbox && <ItemDescription>{f.folder || 'outside the inbox'}</ItemDescription>}
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            )}
            {bad.length > 0 && (
              <Alert>
                <TriangleAlertIcon />
                <AlertTitle>These stay where they are</AlertTitle>
                <AlertDescription>
                  {bad.map(f => (
                    <span key={f.name} className="block break-words">
                      {f.name}: {f.why}
                    </span>
                  ))}
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{refused || !good.length ? 'Close' : 'Cancel'}</AlertDialogCancel>
          {!refused && good.length > 0 && (
            <AlertDialogAction onClick={() => void store.undo()}>Put {files(good.length)} back</AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
