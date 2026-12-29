import type { PrismaClient } from '@prisma/client';
import { standardCategory } from './productCategories.js';

/**
 * Catalogue price rules (PM, December 2026):
 * - retail and wholesale: a price with cents rounds UP to the next 10 shillings (264.48 → 270);
 *   a whole-shilling price is never changed (412 stays 412);
 * - school, for textbooks and story books: every price rounds UP to the next 100 shillings
 *   (264.48 → 300, 412 → 500); one already on a hundred stays;
 * - school, for every other product: a price with cents rounds UP to the next shilling
 *   (264.48 → 265); a whole-shilling price is never changed.
 * The category decides, so a pack or branch price follows its product's category.
 *
 * Only the catalogue is rounded: a product's own prices, its pack prices and a branch's price
 * overrides. Document lines (quotations, invoices, sales) keep whatever price was agreed, and
 * cost prices are never touched.
 */

/** How one price field rounds: up to the next `step` shillings, only when it has cents or always. */
export type Rule = { step: number; centsOnly: boolean };
export const RETAIL_RULE: Rule = { step: 10, centsOnly: true };
export const SCHOOL_BOOK_RULE: Rule = { step: 100, centsOnly: false };
export const SCHOOL_OTHER_RULE: Rule = { step: 1, centsOnly: true };

/** Textbooks and story books, however the category is spelt. */
export function isSchoolBook(category: string | null | undefined): boolean {
  const c = standardCategory(category);
  return c === 'Textbook' || c === 'Story Book';
}

/** One price under a rule. Worked in cents, so 270.00 stays 270 and 300.00 stays 300. */
export function roundPrice(value: number, rule: Rule): number {
  if (!Number.isFinite(value) || value <= 0) return value;
  const cents = Math.round(value * 100);
  if (rule.centsOnly && cents % 100 === 0) return cents / 100;
  return Math.ceil(cents / (rule.step * 100)) * rule.step;
}

/** Price fields per model; `school` follows the product's category. */
const PRICE_FIELDS: Record<string, Record<string, Rule | 'school'>> = {
  Book: { unitPrice: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: 'school' },
  ProductPack: { price: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: 'school' },
  Stock: { price: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: 'school' },
};

/** What a write needs to know beyond its own data: is the product a textbook or story book. */
export type RoundContext = { schoolBook?: boolean };

/** Relations a write may reach another priced model through. */
const RELATIONS: Record<string, Record<string, string>> = {
  Book: { packs: 'ProductPack', stock: 'Stock' },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** One price value as Prisma takes it: a number, a numeric string, a Decimal, or { set }. */
function roundValue(v: unknown, rule: Rule): unknown {
  if (v == null) return v;
  if (isObj(v) && 'set' in v) return { ...v, set: roundValue(v.set, rule) };
  const n = typeof v === 'number' ? v : Number(String(v));
  if (!Number.isFinite(n)) return v;
  const r = roundPrice(n, rule);
  return r === n ? v : r;
}

function roundData(model: string, data: unknown, ctx: RoundContext): unknown {
  if (Array.isArray(data)) return data.map((d) => roundData(model, d, ctx));
  if (!isObj(data)) return data;
  const fields = PRICE_FIELDS[model] ?? {};
  const rels = RELATIONS[model] ?? {};
  // A product's own category, when this write sets it, decides for it and its packs.
  const here: RoundContext = model === 'Book' && typeof data.category === 'string' ? { schoolBook: isSchoolBook(data.category) } : ctx;
  const out: Obj = { ...data };
  for (const [k, v] of Object.entries(data)) {
    if (k in fields) {
      const f = fields[k];
      out[k] = roundValue(v, f === 'school' ? (here.schoolBook ? SCHOOL_BOOK_RULE : SCHOOL_OTHER_RULE) : f);
    } else if (k in rels && isObj(v)) out[k] = roundNested(rels[k], v, here);
  }
  return out;
}

/** A nested write: { create, createMany: { data }, update, updateMany, upsert, connectOrCreate }. */
function roundNested(model: string, ops: Obj, ctx: RoundContext): Obj {
  const out: Obj = { ...ops };
  const r = (d: unknown) => roundData(model, d, ctx);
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
export function roundWriteArgs(model: string, action: string, args: Obj | undefined, ctx: RoundContext = {}): Obj | undefined {
  if (!args || !(model in PRICE_FIELDS)) return args;
  switch (action) {
    case 'create': case 'update': case 'updateMany': case 'createMany': case 'createManyAndReturn':
      return 'data' in args ? { ...args, data: roundData(model, args.data, ctx) } : args;
    case 'upsert':
      return { ...args, create: roundData(model, args.create, ctx), update: roundData(model, args.update, ctx) };
    default:
      return args;
  }
}

/**
 * The same rounding on a request body, for routes that also write what they saved to the audit
 * trail: rounding first means the log shows the price actually stored. Price fields only.
 */
export function roundCatalogue<T>(model: 'Book' | 'ProductPack' | 'Stock', data: T, ctx: RoundContext = {}): T {
  return roundData(model, data, ctx) as T;
}

/** Does this write set a school price anywhere (its own, or on a product's packs or branch rows)? */
function setsSchool(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(setsSchool);
  if (!isObj(v)) return false;
  return Object.entries(v).some(([k, x]) => k === 'priceSchool' || (isObj(x) || Array.isArray(x) ? setsSchool(x) : false));
}

/**
 * The product's category, for a write that sets a school price without carrying it. Looked up
 * from the stored product (by the write's `where`, or the branch row's product).
 */
async function lookupContext(prisma: PrismaClient, model: string, action: string, args: Obj): Promise<RoundContext> {
  if (model === 'ProductPack' || !setsSchool(action === 'upsert' ? [args.create, args.update] : args.data)) return {};
  const where = isObj(args.where) ? args.where : undefined;
  if (model === 'Book') {
    const book = where ? await prisma.book.findUnique({ where: where as never, select: { category: true } }) : null;
    return { schoolBook: isSchoolBook(book?.category) };
  }
  // Stock: the product it prices.
  const bodies = (action === 'upsert' ? [args.create, args.update] : [args.data]).filter(isObj);
  let bookId: number | null = null;
  if (where && isObj(where.branchId_bookId)) bookId = Number(where.branchId_bookId.bookId);
  else if (where) bookId = (await prisma.stock.findUnique({ where: where as never, select: { bookId: true } }))?.bookId ?? null;
  bookId ??= bodies.map((b) => Number(b.bookId)).find((n) => Number.isInteger(n)) ?? null;
  const book = bookId != null ? await prisma.book.findUnique({ where: { id: bookId }, select: { category: true } }) : null;
  return { schoolBook: isSchoolBook(book?.category) };
}

/** Every catalogue price this client saves is rounded, whichever route saves it. */
export function installPriceRounding(prisma: PrismaClient) {
  prisma.$use(async (params, next) => {
    if (params.model && params.model in PRICE_FIELDS && params.args) {
      const ctx = await lookupContext(prisma, params.model, params.action, params.args);
      params.args = roundWriteArgs(params.model, params.action, params.args, ctx);
    }
    return next(params);
  });
}
