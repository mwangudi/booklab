import type { Book } from '@prisma/client';
import { makeMatcher } from './search.js';

/**
 * One page of the Stock levels table, worked out on the server: search, filters and sort over
 * every product at the branch (or at all of them), then only the rows asked for, with the totals
 * for the cards above. The page no longer downloads ~8,500 products per branch to show 12.
 */

/** Below this many a product is "low". The dashboard's alert uses the same figure. */
const LOW = 5;
/** The filter choice for products with no category; the table sends the same word. */
const NONE = '__none__';

export interface StockPageQuery {
  offset: number;
  limit: number;
  q: string;
  sort: string;
  dir: 'asc' | 'desc';
  /** Low or out, low, ran out, in stock, never stocked here; anything else is no filter. */
  level: string;
  category: string;
  /** A branch's name, when every branch is listed. */
  branch: string;
  qtyMin?: number;
  qtyMax?: number;
}

/** What the filters, sort and totals need of a stock row; the rest is read for the page shown. */
export interface Held {
  quantity: number;
  price: unknown;
}
interface Shelf {
  branchId: number;
  name: string;
  stock: Map<number, Held>;
}
interface Row {
  book: Book;
  shelf: Shelf;
  /** Null when this branch has never held the product. */
  held: Held | null;
  qty: number;
  price: number;
}

const num = (v: unknown) => Number(v ?? 0) || 0;

const LEVELS: Record<string, (r: Row) => boolean> = {
  attention: (r) => isLow(r) || ranOut(r),
  low: (r) => isLow(r),
  out: (r) => ranOut(r),
  ok: (r) => r.qty >= LOW,
  never: (r) => !r.held,
};
const isLow = (r: Row) => r.qty > 0 && r.qty < LOW;
/** Stocked here before and now at nothing: what the dashboard counts as "out". */
const ranOut = (r: Row) => !!r.held && r.qty <= 0;

const SORTS: Record<string, (r: Row) => string | number> = {
  branch: (r) => r.shelf.name,
  title: (r) => r.book.title,
  qty: (r) => r.qty,
  price: (r) => r.price,
  value: (r) => r.qty * r.price,
};
const collator = new Intl.Collator(undefined, { numeric: true });

export function stockPage(books: Book[], shelves: Shelf[], p: StockPageQuery) {
  const all: Row[] = [];
  const totals = { units: 0, retail: 0, cost: 0, low: 0, out: 0 };
  for (const shelf of shelves) {
    for (const book of books) {
      const held = shelf.stock.get(book.id) ?? null;
      const r: Row = { book, shelf, held, qty: held?.quantity ?? 0, price: num(held?.price ?? book.unitPrice) };
      all.push(r);
      if (!held) continue;
      totals.units += r.qty;
      totals.retail += r.qty * r.price;
      totals.cost += r.qty * num(book.costPrice);
      if (ranOut(r)) totals.out += 1;
      else if (isLow(r)) totals.low += 1;
    }
  }

  let rows = all;
  const level = Object.hasOwn(LEVELS, p.level) ? LEVELS[p.level] : null;
  if (level) rows = rows.filter(level);
  if (p.branch) rows = rows.filter((r) => r.shelf.name === p.branch);
  if (p.category) rows = rows.filter((r) => (p.category === NONE ? !r.book.category : r.book.category === p.category));
  if (p.qtyMin != null) rows = rows.filter((r) => r.qty >= p.qtyMin!);
  if (p.qtyMax != null) rows = rows.filter((r) => r.qty <= p.qtyMax!);
  if (p.q.trim()) {
    const m = makeMatcher(p.q);
    const hits = new Set(books.filter((b) => m.test(`${b.title} ${b.sku} ${b.category ?? ''}`)).map((b) => b.id));
    rows = rows.filter((r) => hits.has(r.book.id));
  }
  // Without a sort, or between equals, the catalogue's own order (by title) stands.
  const key = Object.hasOwn(SORTS, p.sort) ? SORTS[p.sort] : null;
  if (key) {
    const d = p.dir === 'desc' ? -1 : 1;
    rows = rows
      .map((r) => ({ r, k: key(r) }))
      .sort((a, b) => (typeof a.k === 'number' && typeof b.k === 'number' ? a.k - b.k : collator.compare(String(a.k), String(b.k))) * d)
      .map((x) => x.r);
  }

  const categories = [...new Set(books.map((b) => b.category).filter((c): c is string => !!c))].sort(collator.compare);
  return {
    rows: rows.slice(p.offset, p.offset + p.limit).map((r) => ({ branchId: r.shelf.branchId, book: r.book })),
    total: rows.length,
    base: all.length,
    totals,
    categories: books.some((b) => !b.category) && categories.length ? [...categories, NONE] : categories,
  };
}
