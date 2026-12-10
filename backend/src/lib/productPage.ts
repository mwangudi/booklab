import type { Book } from '@prisma/client';
import { makeMatcher } from './search.js';
import { findDuplicates } from './duplicates.js';

/**
 * One page of the Products table, worked out on the server like a jTable: search,
 * category, price ranges and sort over the whole catalogue, then only the rows asked for.
 * The page no longer downloads ~8,500 products to show 12.
 */

export interface PageQuery {
  offset: number;
  limit: number;
  q: string;
  category: string;
  dupsOnly: boolean;
  sort: string;
  dir: 'asc' | 'desc';
  ranges: Partial<Record<'cost' | 'price', { min?: number; max?: number }>>;
}

export interface Shelf {
  quantity: number;
  price: unknown;
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const margin = (b: Book) => (num(b.unitPrice) > 0 ? (num(b.unitPrice) - num(b.costPrice)) / num(b.unitPrice) : 0);
const text = (b: Book) => `${b.title} ${b.author ?? ''} ${b.sku} ${b.isbn ?? ''} ${b.category ?? ''}`;

/** Duplicate sets for a catalogue, worked out once per catalogue version. */
let dupCache: { books: Book[]; map: Map<number, { group: number; others: Book[] }> } | null = null;
export function duplicatesOf(books: Book[]) {
  if (dupCache?.books !== books) dupCache = { books, map: findDuplicates(books) };
  return dupCache.map;
}

export function productPage<B extends Book>(books: B[], p: PageQuery, opts: { shelf?: Map<number, Shelf>; dups?: Map<number, { group: number }> }) {
  const { shelf, dups } = opts;
  let rows = books;
  if (p.category) rows = rows.filter((b) => b.category === p.category);
  if (p.dupsOnly && dups) rows = rows.filter((b) => dups.has(b.id));
  // The list chosen (category, duplicates) before any search or price range: "filtered from".
  const base = rows.length;
  for (const [key, r] of Object.entries(p.ranges)) {
    if (!r || (r.min == null && r.max == null)) continue;
    const val = key === 'cost' ? (b: Book) => num(b.costPrice) : (b: Book) => num(b.unitPrice);
    rows = rows.filter((b) => (r.min == null || val(b) >= r.min) && (r.max == null || val(b) <= r.max));
  }
  if (p.q.trim()) {
    const m = makeMatcher(p.q);
    rows = rows.filter((b) => m.test(text(b)));
  }

  const onHand = (b: Book) => shelf?.get(b.id)?.quantity ?? 0;
  const branchPrice = (b: Book) => num(shelf?.get(b.id)?.price ?? b.unitPrice);
  const keyOf: Record<string, (b: Book) => string | number> = {
    title: (b) => b.title,
    sku: (b) => b.sku,
    cost: (b) => num(b.costPrice),
    price: (b) => num(b.unitPrice),
    margin,
    onHand,
    branchPrice,
    dupSet: (b) => dups?.get(b.id)?.group ?? 0,
  };
  const acc = keyOf[p.sort];
  // Without a sort the catalogue's own order (by title) stands.
  if (acc) {
    const d = p.dir === 'desc' ? -1 : 1;
    const collator = new Intl.Collator(undefined, { numeric: true });
    rows = [...rows].sort((a, b) => {
      const va = acc(a);
      const vb = acc(b);
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb))) * d;
    });
  }

  const page = rows.slice(p.offset, p.offset + p.limit).map((b) => ({
    ...b,
    ...(shelf ? { onHand: onHand(b), branchPrice: shelf.get(b.id)?.price ?? null } : {}),
    ...(dups ? { dupSet: dups.get(b.id)?.group ?? null } : {}),
  }));
  return { rows: page, total: rows.length, base };
}

/** The figures above the table, for the whole list in view (live or archived). */
export function catalogueSummary(books: Book[], dups?: Map<number, { group: number }>) {
  const value = books.reduce((s, b) => s + num(b.unitPrice), 0);
  return {
    products: books.length,
    categoriesUsed: new Set(books.map((b) => b.category).filter(Boolean)).size,
    avgRetail: books.length ? value / books.length : 0,
    dupGroups: dups ? new Set([...dups.values()].map((d) => d.group)).size : 0,
  };
}
