import type { PrismaClient } from '@prisma/client';

/**
 * Catalogue prices are whole, round figures (PM, December 2026):
 * - a retail price rounds UP to the next 5 shillings;
 * - a wholesale or school price rounds UP to the next 10, but never past the retail price: a
 *   tier price at or below retail that would round above it takes the retail figure instead.
 *   264.48 / 264.48 → retail 265, school 265; 300 / 281 → retail 300, school 290.
 *   A tier price deliberately set above retail just rounds up to the next 10.
 * A price already on its step stays as it is.
 *
 * Only the catalogue is rounded: a product's own prices, its pack prices and a branch's price
 * overrides. Document lines (quotations, invoices, sales) keep whatever price was agreed, and
 * cost prices are never touched.
 */
export const RETAIL_STEP = 5;
export const TIER_STEP = 10;

/** Up to the next `step` shillings; worked in cents so 265.00 does not become 270. */
export function roundUpTo(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return value;
  const cents = Math.round(value * 100);
  const stepCents = step * 100;
  return (Math.ceil(cents / stepCents) * stepCents) / 100;
}

/** A wholesale or school price, given the (already rounded) retail price it sits under. */
export function roundTier(value: number, retail: number | null | undefined): number {
  const up = roundUpTo(value, TIER_STEP);
  if (retail == null || !(retail > 0) || !Number.isFinite(value) || value <= 0) return up;
  return value <= retail + 1e-9 && up > retail ? retail : up;
}

const RETAIL_FIELD: Record<string, string> = { Book: 'unitPrice', ProductPack: 'price', Stock: 'price' };
const TIER_FIELDS = ['priceWholesale', 'priceSchool'];

/** Relations a write may reach another priced model through. */
const RELATIONS: Record<string, Record<string, string>> = {
  Book: { packs: 'ProductPack', stock: 'Stock' },
};

type Obj = Record<string, unknown>;
type Model = 'Book' | 'ProductPack' | 'Stock';
/**
 * The retail price a record's tiers are capped by when the write does not carry its own:
 * `retail` for a product or a branch price (the product's or catalogue price), `piece` for a
 * pack (the product's price for one; a pack without its own price costs that times its size).
 */
export type RetailHint = { retail?: number | null; piece?: number | null };

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const toNum = (v: unknown): number | null => {
  if (v == null) return null;
  if (isObj(v) && 'set' in v) return toNum(v.set);
  const n = typeof v === 'number' ? v : Number(String(v));
  return Number.isFinite(n) ? n : null;
};

/** One price value as Prisma takes it: a number, a numeric string, a Decimal, or { set }. */
function mapValue(v: unknown, f: (n: number) => number): unknown {
  if (v == null) return v;
  if (isObj(v) && 'set' in v) return { ...v, set: mapValue(v.set, f) };
  const n = toNum(v);
  if (n == null) return v;
  const r = f(n);
  return r === n ? v : r;
}

function roundData(model: string, data: unknown, hint: RetailHint = {}): unknown {
  if (Array.isArray(data)) return data.map((d) => roundData(model, d, hint));
  if (!isObj(data) || !(model in RETAIL_FIELD)) return data;
  const rf = RETAIL_FIELD[model];
  const out: Obj = { ...data };
  // The retail figure this record's tiers must not pass, rounded.
  let retail: number | null | undefined;
  const own = rf in data ? toNum(data[rf]) : undefined;
  if (own != null && own > 0) retail = roundUpTo(own, RETAIL_STEP);
  else if (model === 'ProductPack') {
    const size = toNum(data.size);
    retail = hint.piece != null && size ? Math.round(roundUpTo(hint.piece, RETAIL_STEP) * size * 100) / 100 : null;
  } else retail = hint.retail != null ? roundUpTo(hint.retail, RETAIL_STEP) : null;

  if (rf in data) out[rf] = mapValue(data[rf], (n) => roundUpTo(n, RETAIL_STEP));
  for (const k of TIER_FIELDS) if (k in data) out[k] = mapValue(data[k], (n) => roundTier(n, retail));
  for (const [k, sub] of Object.entries(RELATIONS[model] ?? {})) {
    if (!isObj(data[k])) continue;
    // A product's packs are capped by its piece price; its branch rows by its catalogue price.
    out[k] = roundNested(sub, data[k] as Obj, sub === 'ProductPack' ? { piece: retail } : { retail });
  }
  return out;
}

/** A nested write: { create, createMany: { data }, update, updateMany, upsert, connectOrCreate }. */
function roundNested(model: string, ops: Obj, hint: RetailHint): Obj {
  const out: Obj = { ...ops };
  const r = (d: unknown) => roundData(model, d, hint);
  const each = (v: unknown, f: (o: Obj) => Obj) => (Array.isArray(v) ? v.map((x) => (isObj(x) ? f(x) : x)) : isObj(v) ? f(v) : v);
  if ('create' in ops) out.create = r(ops.create);
  if (isObj(ops.createMany)) out.createMany = { ...ops.createMany, data: r(ops.createMany.data) };
  for (const k of ['update', 'updateMany'] as const) {
    if (k in ops) out[k] = each(ops[k], (o) => ('data' in o ? { ...o, data: r(o.data) } : (r(o) as Obj)));
  }
  if ('upsert' in ops) out.upsert = each(ops.upsert, (o) => ({ ...o, create: r(o.create), update: r(o.update) }));
  if ('connectOrCreate' in ops) out.connectOrCreate = each(ops.connectOrCreate, (o) => ({ ...o, create: r(o.create) }));
  return out;
}

/** Rewrites the price fields in one query's arguments. */
export function roundWriteArgs(model: string, action: string, args: Obj | undefined, hint: RetailHint = {}): Obj | undefined {
  if (!args || !(model in RETAIL_FIELD)) return args;
  switch (action) {
    case 'create': case 'update': case 'updateMany': case 'createMany': case 'createManyAndReturn':
      return 'data' in args ? { ...args, data: roundData(model, args.data, hint) } : args;
    case 'upsert':
      return { ...args, create: roundData(model, args.create, hint), update: roundData(model, args.update, hint) };
    default:
      return args;
  }
}

/**
 * The same rounding on a request body, for routes that also write what they saved to the audit
 * trail: rounding first means the log shows the price actually stored. Price fields only.
 */
export function roundCatalogue<T>(model: Model, data: T, hint: RetailHint = {}): T {
  return roundData(model, data, hint) as T;
}

/** The record data a write carries, for deciding whether a retail lookup is needed. */
function writeBodies(action: string, args: Obj): Obj[] {
  const list = action === 'upsert' ? [args.create, args.update] : [args.data];
  return list.flatMap((d) => (Array.isArray(d) ? d : [d])).filter(isObj);
}

const same = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) < 0.005;

/**
 * What an edit means for the tier prices already stored, given the retail price before and after:
 * - a tier sent back unchanged (the product form sends every field) is left out, so it is not
 *   rounded again against a new retail price;
 * - a tier that sat at or under the old retail price and is now above the new one comes down to
 *   the new retail price, whichever screen or upload changed the retail.
 * `body` is changed in place. `oldRetail` / `newRetail` are the effective retail prices, unrounded.
 */
export function settleTiers(body: Obj, stored: Record<string, unknown>, oldRetail: number | null, newRetail: number | null) {
  const oldR = oldRetail != null && oldRetail > 0 ? roundUpTo(oldRetail, RETAIL_STEP) : null;
  const newR = newRetail != null && newRetail > 0 ? roundUpTo(newRetail, RETAIL_STEP) : null;
  for (const k of TIER_FIELDS) {
    const was = toNum(stored[k]);
    if (was == null) continue;
    if (k in body && same(toNum(body[k]), was)) delete body[k];
    if (!(k in body) && oldR != null && newR != null && was <= oldR + 1e-9 && was > newR + 1e-9) body[k] = newR;
  }
}

/**
 * The same for a product's packs on an edit, which sends every pack whole. A pack tier sent back
 * unchanged keeps its stored value, except that one at or under the pack's old retail price comes
 * down to its new retail price if it would now be above it. Call after rounding the packs.
 */
export function settlePackTiers<P extends { unit: string; size: number; price?: unknown; priceWholesale?: unknown; priceSchool?: unknown }>(
  sent: P[], old: Array<{ unit: string; size: number; price: unknown; priceWholesale: unknown; priceSchool: unknown }>,
  sentRaw: P[], oldPiece: number | null, newPiece: number | null,
): P[] {
  const packRetail = (own: unknown, piece: number | null, size: number) => {
    const o = toNum(own);
    if (o != null && o > 0) return roundUpTo(o, RETAIL_STEP);
    return piece != null && piece > 0 ? Math.round(roundUpTo(piece, RETAIL_STEP) * size * 100) / 100 : null;
  };
  return sent.map((p, i) => {
    const was = old.find((o) => o.unit.trim().toLowerCase() === p.unit.trim().toLowerCase() && o.size === p.size);
    if (!was) return p;
    const oldR = packRetail(was.price, oldPiece, was.size);
    const newR = packRetail(p.price, newPiece, p.size);
    const out = { ...p } as Record<string, unknown>;
    for (const k of TIER_FIELDS) {
      const stored = toNum((was as Record<string, unknown>)[k]);
      if (stored == null || !same(toNum((sentRaw[i] as Record<string, unknown>)[k]), stored)) continue;
      // Kept as stored, but as the nested save will round it (it stays on its step), so the audit matches.
      out[k] = oldR != null && newR != null && stored <= oldR + 1e-9 && stored > newR + 1e-9 ? newR : roundTier(stored, newR);
    }
    return out as P;
  });
}

/**
 * Before a single-record write: settle the stored tiers against the retail change (above), and
 * find the retail price that caps a tier sent without one. Looks the record up only when needed.
 */
async function prepare(prisma: PrismaClient, model: string, action: string, args: Obj): Promise<{ args: Obj; hint: RetailHint }> {
  if (!['update', 'upsert', 'create'].includes(action) || model === 'ProductPack') return { args, hint: {} };
  const rf = RETAIL_FIELD[model];
  const bodies = writeBodies(action, args);
  const touches = bodies.some((b) => rf in b || TIER_FIELDS.some((k) => k in b) || (model === 'Book' && isObj(b.packs)));
  if (!touches) return { args, hint: {} };
  const where = action !== 'create' && isObj(args.where) ? args.where : undefined;
  // A failed lookup fails the save: saving without the cap could put a tier above retail.
  if (model === 'Book') {
    const book = where ? await prisma.book.findUnique({ where: where as never, select: { unitPrice: true, priceWholesale: true, priceSchool: true } }) : null;
    if (!book) return { args, hint: {} };
    const old = Number(book.unitPrice);
    const next = { ...args };
    const upd = action === 'upsert' ? { ...(args.update as Obj) } : { ...(args.data as Obj) };
    const sent = rf in upd ? toNum(upd[rf]) : old;
    settleTiers(upd, book, old, sent);
    if (action === 'upsert') next.update = upd; else next.data = upd;
    return { args: next, hint: { retail: old } };
  }
  // Stock: a branch's own price, else the catalogue's.
  const row = where ? await prisma.stock.findUnique({ where: where as never, select: { price: true, priceWholesale: true, priceSchool: true, bookId: true } }) : null;
  const compound = where && isObj(where.branchId_bookId) ? toNum(where.branchId_bookId.bookId) : null;
  const bookId = row?.bookId ?? compound ?? bodies.map((b) => toNum(b.bookId)).find((n) => n != null) ?? null;
  const book = bookId != null ? await prisma.book.findUnique({ where: { id: bookId }, select: { unitPrice: true } }) : null;
  const catalogue = book ? Number(book.unitPrice) : null;
  const old = row?.price != null ? Number(row.price) : catalogue;
  const next = { ...args };
  if (row && action !== 'create') {
    const upd = action === 'upsert' ? { ...(args.update as Obj) } : { ...(args.data as Obj) };
    const sent = 'price' in upd ? toNum(upd.price) ?? catalogue : old;
    settleTiers(upd, row, old, sent);
    if (action === 'upsert') next.update = upd; else next.data = upd;
  }
  // A branch price being cleared in this write falls back to the catalogue price.
  const clearing = bodies.some((b) => 'price' in b && toNum(b.price) == null);
  return { args: next, hint: { retail: clearing ? catalogue : row ? old : catalogue } };
}

/** Every catalogue price this client saves is rounded, whichever route saves it. */
export function installPriceRounding(prisma: PrismaClient) {
  prisma.$use(async (params, next) => {
    if (params.model && params.model in RETAIL_FIELD && params.args) {
      const { args, hint } = await prepare(prisma, params.model, params.action, params.args);
      params.args = roundWriteArgs(params.model, params.action, args, hint);
    }
    return next(params);
  });
}
