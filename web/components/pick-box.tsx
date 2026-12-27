import { CheckIcon, MinusIcon } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { pickable, type Row } from '@/lib/rows';
import type { Store } from '@/lib/store';

/** The tick of one file. After a sort: whether it has moved. */
export function PickBox({ row, busy, store }: { row: Row; busy: boolean; store: Store }) {
  if (busy) return <Spinner />;
  if (row.after === 'moved') return <CheckIcon className="size-4 shrink-0" role="img" aria-label="Moved" />;
  if (!pickable(row)) return <MinusIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  return (
    <Checkbox
      data-pick
      checked={row.picked}
      onCheckedChange={on => store.pick([row.id], on)}
      aria-label={`${row.name}, goes to ${row.file!.folder} as ${row.file!.newName}`}
    />
  );
}
/** The tick of many files: on, off, or in between. */
export function PickAll({ rows, store, label }: { rows: Row[]; store: Store; label: string }) {
  const can = rows.filter(pickable),
    on = can.filter(r => r.picked).length;
  if (!can.length) return null;
  return (
    <Checkbox
      checked={on === can.length}
      indeterminate={on > 0 && on < can.length}
      onCheckedChange={all =>
        store.pick(
          can.map(r => r.id),
          all,
        )
      }
      aria-label={label}
    />
  );
}
