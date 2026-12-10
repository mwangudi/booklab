// Copy of frontend/src/lib/search.ts, so the server's product page searches and groups exactly as the screens do. Keep the two in step.
/**
 * The one rule every search box uses.
 *
 * - Any characters can be typed: the text is matched as plain text, never as a pattern.
 * - Words can come in any order: "small abacus" finds "ABACUS SMALL". Every word typed
 *   must appear in the item.
 * - A word of letters must match the start of a word: "geog" finds "GEOGRAPHY", but
 *   "graph" does not, and "book" does not find "TEXTBOOK". Letters and digits written
 *   together count as separate words, so "pgs" finds "96PGS".
 * - A word with a digit in it (a code, a size, an ISBN) may match anywhere: "0314" finds
 *   "BS-0314".
 * - Capitals, accents and punctuation or spacing inside a word don't have to match:
 *   "a4 80gsm" finds "A4-80 GSM", and "exercise-book" finds "Exercise Book".
 */

const COMBINING_MARKS = /[̀-ͯ]/g;
const fold = (s: string) => s.normalize('NFKD').replace(COMBINING_MARKS, '').toLowerCase();
/** Letters and digits only, for matching across punctuation and spaces. */
const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * An item's letters and digits run together ("A4-80 GSM" → "a480gsm"), with where each
 * word starts: after a space or punctuation, and where letters turn to digits or back.
 */
function wordStarts(hay: string): { joined: string; starts: number[] } {
  const hit = startsCache.get(hay);
  if (hit) return hit;
  let joined = '';
  const starts: number[] = [];
  let prev = 0; // 0 none, 1 letter, 2 digit
  let gap = true;
  for (const ch of hay) {
    const c = ch.charCodeAt(0);
    // Plain letters and digits are told apart by code; anything else by its Unicode class.
    const kind = c >= 48 && c <= 57 ? 2 : c >= 97 && c <= 122 ? 1 : c < 128 ? 0 : /\p{N}/u.test(ch) ? 2 : /\p{L}/u.test(ch) ? 1 : 0;
    if (kind === 0) {
      gap = true;
      continue;
    }
    if (gap || kind !== prev) starts.push(joined.length);
    joined += ch;
    prev = kind;
    gap = false;
  }
  const out = { joined, starts };
  // The same product texts are searched again and again: keep their word starts.
  if (startsCache.size >= 20_000) startsCache.clear();
  startsCache.set(hay, out);
  return out;
}
const startsCache = new Map<string, { joined: string; starts: number[] }>();

/**
 * Prepares a query once, so a long list (the ~2,000-product picker) is tested without
 * re-reading the query for every item. `test` says whether an item matches; `exact` says
 * whether it contains the typed text as written, so those can be listed first.
 */
export function makeMatcher(query: string): { empty: boolean; test: (text: string | null | undefined) => boolean; exact: (text: string | null | undefined) => boolean } {
  const phrase = fold(query).trim().replace(/\s+/g, ' ');
  const words = phrase.split(' ').filter(Boolean).map((w) => {
    const s = squash(w);
    return { w, s, digits: /\p{N}/u.test(s) };
  });
  return {
    empty: words.length === 0,
    test: (text) => {
      if (words.length === 0) return true;
      const hay = fold(text ?? '');
      let index: { joined: string; starts: number[] } | null = null;
      return words.every(({ w, s, digits }) => {
        // Only punctuation typed: look for it as it is.
        if (s === '') return hay.includes(w);
        index ??= wordStarts(hay);
        if (digits) return index.joined.includes(s);
        return index.starts.some((i) => index!.joined.startsWith(s, i));
      });
    },
    // The phrase as typed, starting at the start of a word, as `test` asks of each word.
    exact: (text) => {
      if (phrase === '') return false;
      const hay = fold(text ?? '').replace(/\s+/g, ' ');
      for (let i = hay.indexOf(phrase); i >= 0; i = hay.indexOf(phrase, i + 1)) {
        if (i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1]) || /\p{N}/u.test(phrase[0]) !== /\p{N}/u.test(hay[i - 1])) return true;
      }
      return false;
    },
  };
}

/** True when every word of `query` is found in `text` (in any order). An empty query matches everything. */
export const matchesSearch = (text: string | null | undefined, query: string): boolean => makeMatcher(query).test(text);

/** The same test over several fields of one item (title, code, author…), joined. */
export const matchesAny = (fields: Array<string | number | null | undefined>, query: string): boolean =>
  matchesSearch(fields.filter((f) => f != null && f !== '').join(' '), query);
