// Copy of frontend/src/lib/search.ts, so the server's product page searches and groups exactly as the screens do. Keep the two in step.
/**
 * The one rule every search box uses.
 *
 * - Any characters can be typed: the text is matched as plain text, never as a pattern.
 * - Words can come in any order: "small abacus" finds "ABACUS SMALL". Every word typed
 *   must appear somewhere in the item.
 * - Capitals, accents and punctuation or spacing inside a word don't have to match:
 *   "a4 80gsm" finds "A4-80 GSM", and "exercise-book" finds "Exercise Book".
 */

const COMBINING_MARKS = /[̀-ͯ]/g;
const fold = (s: string) => s.normalize('NFKD').replace(COMBINING_MARKS, '').toLowerCase();
/** Letters and digits only, for matching across punctuation and spaces. */
const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Prepares a query once, so a long list (the ~2,000-product picker) is tested without
 * re-reading the query for every item. `test` says whether an item matches; `exact` says
 * whether it contains the typed text as written, so those can be listed first.
 */
export function makeMatcher(query: string): { empty: boolean; test: (text: string | null | undefined) => boolean; exact: (text: string | null | undefined) => boolean } {
  const phrase = fold(query).trim().replace(/\s+/g, ' ');
  const words = phrase.split(' ').filter(Boolean).map((w) => ({ w, s: squash(w) }));
  return {
    empty: words.length === 0,
    test: (text) => {
      if (words.length === 0) return true;
      const hay = fold(text ?? '');
      let haySquashed: string | null = null;
      return words.every(({ w, s }) => {
        if (hay.includes(w)) return true;
        if (s === '') return false;
        haySquashed ??= squash(hay);
        return haySquashed.includes(s);
      });
    },
    exact: (text) => phrase !== '' && fold(text ?? '').replace(/\s+/g, ' ').includes(phrase),
  };
}

/** True when every word of `query` is found in `text` (in any order). An empty query matches everything. */
export const matchesSearch = (text: string | null | undefined, query: string): boolean => makeMatcher(query).test(text);

/** The same test over several fields of one item (title, code, author…), joined. */
export const matchesAny = (fields: Array<string | number | null | undefined>, query: string): boolean =>
  matchesSearch(fields.filter((f) => f != null && f !== '').join(' '), query);
