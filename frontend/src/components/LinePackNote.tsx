import type { Book } from '../types';
import { num } from '../lib/format';
import { packOf } from '../lib/packs';

/** Under a line's unit: how many pieces it stands for, or a warning when its unit counts as one. */
export function LinePackNote({ book, unit, size, quantity, locked, onUseCurrent }: {
  book: Book | undefined | null;
  unit: string;
  size: number;
  quantity: string;
  /** The line can no longer change (delivered, posted, read only): say what it is, offer nothing. */
  locked?: boolean;
  /** Take the product's pack as it is now. */
  onUseCurrent: () => void;
}) {
  const base = book?.unit || 'Piece';
  const current = packOf(book, unit)?.size ?? 1;
  const pieces = Math.round(num(quantity) * size);
  if (size > 1 || (!locked && current !== size)) {
    return (
      <div className="mt-0.5 text-[11px] text-muted-foreground">
        = {pieces.toLocaleString()} {base}
        {!locked && book && current !== size && (
          <button type="button" onClick={onUseCurrent} className="ml-1 font-medium text-primary hover:underline">
            {current > 1 ? `${unit} is now ${current}. Use it` : `${unit} is no longer a pack. Count as ${base}`}
          </button>
        )}
      </div>
    );
  }
  if (locked || !book || unit.toLowerCase() === base.toLowerCase()) return null;
  return (
    <div className="mt-0.5 text-[11px] text-[#8a5a00]">
      Counts as {pieces.toLocaleString()} {base}: no pack size is set for {unit} on this product.
    </div>
  );
}
