// Copy of frontend/src/lib/duplicates.ts, so the server's product page searches and groups exactly as the screens do. Keep the two in step.
/**
 * Finds products that are probably the same item entered twice, e.g. "A5 EXE BOOK 96PGS-SL"
 * and "EX BOOK 96 PGS A5 SL". Two names match when they have the same words in any order,
 * once spacing, punctuation and the shop's usual short forms are evened out. A word only
 * one of them has (KASUKU, DULL, a colour) keeps them apart.
 */

/** Short forms used in the catalogue, read as one word. */
const SAME_WORD: Record<string, string> = {
  EXE: 'EXERCISE', EX: 'EXERCISE', EXER: 'EXERCISE',
  BK: 'BOOK', BKS: 'BOOK', BOOKS: 'BOOK',
  PG: 'PGS', PAGE: 'PGS', PAGES: 'PGS', PGES: 'PGS',
  SQUARE: 'SQ', SQUARED: 'SQ',
  SINGLE: 'SL', LINED: 'SL', RULED: 'SL',
  PCS: 'PC', PIECES: 'PC',
  PKT: 'PACKET', PKTS: 'PACKET',
};

/** The words of a name, evened out and sorted, as one key. */
export function duplicateKey(title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    // Letters and digits written together are read apart: "200PGS" is "200 PGS".
    .replace(/(\d)([A-Z])/g, '$1 $2')
    .replace(/([A-Z])(\d)/g, '$1 $2')
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .map((w) => SAME_WORD[w] ?? w);
  return words.sort().join(' ');
}

/** Products sharing a key with at least one other, as groups numbered 1, 2, 3… by name. */
export function findDuplicates<T extends { id: number; title: string }>(items: T[]): Map<number, { group: number; others: T[] }> {
  const byKey = new Map<string, T[]>();
  for (const it of items) {
    const key = duplicateKey(it.title);
    if (!key) continue;
    const list = byKey.get(key);
    if (list) list.push(it);
    else byKey.set(key, [it]);
  }
  const groups = [...byKey.values()]
    .filter((g) => g.length > 1)
    .sort((a, b) => a[0].title.localeCompare(b[0].title));
  const out = new Map<number, { group: number; others: T[] }>();
  groups.forEach((g, i) => {
    for (const it of g) out.set(it.id, { group: i + 1, others: g.filter((o) => o.id !== it.id) });
  });
  return out;
}
