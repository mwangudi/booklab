/**
 * The standard product categories; keep in step with PRODUCT_CATEGORIES in
 * frontend/src/lib/categories.ts.
 */
const STANDARD = [
  'Textbook',
  'Exercise Book',
  'Story Book',
  'Novel',
  'Reference',
  'Children',
  'Stationery',
  'Art & Craft',
  'Office Supplies',
  'Lab Equipment',
  'Computers & IT',
  'Magazine',
  'Other',
];

/** Capitals, spaces, hyphens, "&"/"and" and a final "s" do not make a different category. */
const key = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '').replace(/s$/, '');

const BY_KEY = new Map(STANDARD.map((c) => [key(c), c]));

/**
 * The standard name for a category however a price list spelt it ("TEXTBOOK" and
 * "TEXT BOOK" are "Textbook"), so filters that compare names find every product.
 * A category not on the list is kept as written; blank is none.
 */
export function standardCategory(category: string | null | undefined): string | null {
  const c = category?.trim();
  if (!c) return null;
  return BY_KEY.get(key(c)) ?? c;
}
