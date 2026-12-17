/**
 * Document numbers are `PREFIX-CODE-NNNN`, the sequence read back from the numbers
 * already issued with that stem.
 *
 * Invoices and delivery notes use the year as the code on the main system
 * (INV-2026-0007: one company-wide series a year, no branch shown to customers) and
 * year + branch code on a branch laptop (INV-2026-KAP-0007), so a number minted
 * offline can never collide. Goods receipts keep the branch code (GRN-KAP-0007).
 * Older invoices (INV-LUA-0001) keep the numbers they were issued with.
 */

import { randomInt } from 'node:crypto';

/** Letters and digits that cannot be misread for one another (no 0/O, 1/I/L). */
const REF_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const REF_ALPHABET = `${REF_LETTERS}23456789`;

/**
 * A short random code for links, e.g. XR56LK (23 × 31^5 ≈ 656 million possibilities).
 * It always starts with a letter, so it can never be mistaken for a numeric id.
 */
export function newRef(length = 6): string {
  let out = REF_LETTERS[randomInt(REF_LETTERS.length)];
  for (let i = 1; i < length; i++) out += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return out;
}

/**
 * The record a page address names: its link code (e.g. XR56LK) or — so old links and
 * bookmarks keep working — its numeric id. Null when the parameter is neither.
 */
export async function idFromParam(
  param: string,
  findByRef: (ref: string) => Promise<{ id: number } | null>,
): Promise<number | null> {
  // Negative: a copy on the head-office laptop (lib/copies.ts).
  if (/^-?\d+$/.test(param)) {
    const n = Number(param);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (!/^[A-Za-z0-9]{4,12}$/.test(param)) return null;
  return (await findByRef(param.toUpperCase()))?.id ?? null;
}

/** The shape of a link code we accept from a branch laptop. */
export const isRef = (v: unknown): v is string => typeof v === 'string' && /^[A-HJ-NP-Z][A-HJ-NP-Z2-9]{5}$/.test(v);

/** Code used when a document is raised centrally rather than at a branch. */
export const HEAD_OFFICE_CODE = 'HQ';

/**
 * A laptop's own code for the numbers it mints (SYNC_DOC_CODE in its .env), e.g. ADM on
 * the head-office laptop. Without it a laptop uses the document's branch code, which is
 * right for a till that only trades as its own branch; a laptop that raises documents
 * for several branches needs its own code so its numbers never meet another machine's.
 */
export const LAPTOP_DOC_CODE: string | null = (() => {
  const v = process.env.SYNC_DOC_CODE?.trim().toUpperCase();
  if (!v) return null;
  if (!/^[A-Z]{2,6}$/.test(v) || v === HEAD_OFFICE_CODE) {
    throw new Error(`SYNC_DOC_CODE must be 2–6 letters and not ${HEAD_OFFICE_CODE} (got "${process.env.SYNC_DOC_CODE}").`);
  }
  return v;
})();

export function seriesStem(prefix: string, branchCode: string): string {
  return `${prefix}-${branchCode}-`;
}

export function nextInSeries(prefix: string, branchCode: string, issued: Array<string | null>): string {
  const stem = seriesStem(prefix, branchCode);
  let max = 0;
  for (const n of issued) {
    if (!n?.startsWith(stem)) continue;
    const v = Number(n.slice(stem.length));
    if (Number.isInteger(v) && v > max) max = v;
  }
  return `${stem}${String(max + 1).padStart(4, '0')}`;
}

/** True when SYNC_TOKEN is a head-office (all-branch) token. Reads its claims only; the cloud verifies it. */
export function isHeadOfficeToken(token = process.env.SYNC_TOKEN ?? ''): boolean {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return claims?.scope === 'all';
  } catch {
    return false;
  }
}

type BranchCodes = { branch: { findFirst(args: { where: { code: string }; select: { name: true } }): Promise<{ name: string } | null> } };

/**
 * Why this laptop must not number documents, or null when it may. A head-office laptop
 * raises documents for every branch, so without its own SYNC_DOC_CODE its numbers would
 * repeat a till's (INV-2026-KAP-0001 twice) and the second could never upload. A code
 * equal to a branch's would do the same.
 */
export async function laptopNumberingProblem(db: BranchCodes): Promise<string | null> {
  if (process.env.SYNC_ROLE !== 'branch') return null;
  if (isHeadOfficeToken() && !LAPTOP_DOC_CODE) {
    return 'This is the head-office laptop: add SYNC_DOC_CODE=ADM to backend/.env and restart, so its document numbers cannot clash with a branch till.';
  }
  if (LAPTOP_DOC_CODE) {
    const clash = await db.branch.findFirst({ where: { code: LAPTOP_DOC_CODE }, select: { name: true } });
    if (clash) return `SYNC_DOC_CODE=${LAPTOP_DOC_CODE} is ${clash.name}'s branch code. Choose another (for example ADM) and restart.`;
  }
  return null;
}

/** Throws a 409 with the reason when this laptop must not number documents (see laptopNumberingProblem). */
export async function assertLaptopNumbering(db: BranchCodes): Promise<void> {
  const problem = await laptopNumberingProblem(db);
  if (problem) throw Object.assign(new Error(problem), { statusCode: 409 });
}

/** The highest number already used in a series ("INV-2026-ADM-" → 12), or 0. */
export function highestInSeries(stem: string, issued: Array<string | null>): number {
  let max = 0;
  for (const n of issued) {
    if (!n?.startsWith(stem)) continue;
    const v = Number(n.slice(stem.length));
    if (Number.isInteger(v) && v > max) max = v;
  }
  return max;
}

type SeriesStore = { syncState: { findUnique(args: { where: { entity: string }; select: { cursor: true } }): Promise<{ cursor: string | null } | null> } };

/**
 * On a laptop: the highest number the main system already holds in this series, as the
 * sync runner last heard it, returned as an "issued" entry so nextInSeries continues
 * above it. A laptop rebuilt with an empty database would otherwise start again at 0001
 * and repeat numbers the main system has, which can then never upload.
 */
export async function cloudSeriesFloor(db: SeriesStore, stem: string): Promise<string[]> {
  if (process.env.SYNC_ROLE !== 'branch') return [];
  const row = await db.syncState.findUnique({ where: { entity: `series:${stem}` }, select: { cursor: true } });
  const n = Number(row?.cursor);
  return Number.isInteger(n) && n > 0 ? [`${stem}${String(n).padStart(4, '0')}`] : [];
}
