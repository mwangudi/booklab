import type { Book, Pack, Stock } from '../types';
import type { PriceTier } from './categories';
import { num } from './format';

/**
 * Packs: a product is counted in its own unit (Piece) and may also be sold or received by the
 * pack: Dozen of 12, Box of 50. The server does the same sums (backend/src/lib/packs.ts).
 */
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The price of one of the product's own unit: the branch's for the tier, else the catalogue's. */
export function piecePrice(row: Stock, tier: string): number {
  const retail = num(row.price ?? row.book.unitPrice);
  if (tier === 'WHOLESALE') return num(row.priceWholesale ?? row.book.priceWholesale ?? retail);
  if (tier === 'SCHOOL') return num(row.priceSchool ?? row.book.priceSchool ?? retail);
  return retail;
}

/** What one pack costs at a tier; not set = the pieces' price, never above the pack's retail price. */
export function packPrice(pack: Pack, tier: string, perPiece: number): number {
  const set = tier === 'WHOLESALE' ? pack.priceWholesale : tier === 'SCHOOL' ? pack.priceSchool : pack.price;
  if (set != null) return num(set);
  const pieces = round2(perPiece * pack.size);
  return tier !== 'RETAIL' && pack.price != null ? Math.min(pieces, num(pack.price)) : pieces;
}

export const packOf = (book: Book | undefined | null, unit: string | null | undefined): Pack | undefined =>
  unit ? book?.packs?.find((p) => same(p.unit, unit)) : undefined;

/** The price of one `unit` of a product: a pack's, or the piece's for its own unit. */
export function unitPriceOf(row: Stock, tier: PriceTier | string, unit: string | null): number {
  const pack = packOf(row.book, unit);
  return pack ? packPrice(pack, tier, piecePrice(row, tier)) : piecePrice(row, tier);
}

/**
 * A line's unit picker: the product's own unit and its packs first, saying what each holds,
 * then every other unit on the list.
 */
export function lineUnitOptions(book: Book | undefined | null, all: Array<{ value: string; label: string }>) {
  if (!book?.packs?.length) return all;
  const base = book.unit || 'Piece';
  const own = [
    { value: base, label: base },
    ...book.packs.map((p) => ({ value: p.unit, label: `${p.unit} (${p.size} ${base})` })),
  ];
  return [...own, ...all.filter((o) => !own.some((x) => same(x.value, o.value)))];
}

/** A sale line as it was sold: by the pack, or in pieces. */
export function soldAs(i: { quantity: number; unitPrice: unknown; packUnit?: string | null; packSize?: number; packPrice?: unknown }) {
  const size = i.packSize ?? 1;
  if (!i.packUnit || size < 2 || i.packPrice == null || i.quantity % size !== 0) {
    return { unit: null, qty: i.quantity, price: num(i.unitPrice as number), amount: i.quantity * num(i.unitPrice as number) };
  }
  const qty = i.quantity / size;
  const price = num(i.packPrice as number);
  return { unit: i.packUnit, qty, price, amount: qty * price };
}
