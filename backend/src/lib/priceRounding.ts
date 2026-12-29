import type { PrismaClient } from '@prisma/client';

/**
 * Catalogue price rules (PM, December 2026):
 * - retail and wholesale: a price with cents rounds UP to the next 10 shillings (264.48 → 270);
 *   a whole-shilling price is never changed (412 stays 412);
 * - school: every price rounds UP to the next 100 shillings (264.48 → 300, 412 → 500, 15 → 100);
 *   one already on a hundred stays.
 *
 * Only the catalogue is rounded: a product's own prices, its pack prices and a branch's price
 * overrides. Document lines (quotations, invoices, sales) keep whatever price was agreed, and
 * cost prices are never touched.
 */

/** How one price field rounds: up to the next `step` shillings, only when it has cents or always. */
export type Rule = { step: number; centsOnly: boolean };
export const RETAIL_RULE: Rule = { step: 10, centsOnly: true };
export const SCHOOL_RULE: Rule = { step: 100, centsOnly: false };

/** One price under a rule. Worked in cents, so 270.00 stays 270 and 300.00 stays 300. */
export function roundPrice(value: number, rule: Rule): number {
  if (!Number.isFinite(value) || value <= 0) return value;
  const cents = Math.round(value * 100);
  if (rule.centsOnly && cents % 100 === 0) return cents / 100;
  return Math.ceil(cents / (rule.step * 100)) * rule.step;
}

/** Price fields per model and the rule each follows. */
const PRICE_FIELDS: Record<string, Record<string, Rule>> = {
  Book: { unitPrice: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: SCHOOL_RULE },
  ProductPack: { price: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: SCHOOL_RULE },
  Stock: { price: RETAIL_RULE, priceWholesale: RETAIL_RULE, priceSchool: SCHOOL_RULE },
};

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

function roundData(model: string, data: unknown): unknown {
  if (Array.isArray(data)) return data.map((d) => roundData(model, d));
  if (!isObj(data)) return data;
  const fields = PRICE_FIELDS[model] ?? {};
  const rels = RELATIONS[model] ?? {};
  const out: Obj = { ...data };
  for (const [k, v] of Object.entries(data)) {
    if (k in fields) out[k] = roundValue(v, fields[k]);
    else if (k in rels && isObj(v)) out[k] = roundNested(rels[k], v);
  }
  return out;
}

/** A nested write: { create, createMany: { data }, update, updateMany, upsert, connectOrCreate }. */
function roundNested(model: string, ops: Obj): Obj {
  const out: Obj = { ...ops };
  const each = (v: unknown, f: (o: Obj) => Obj) => (Array.isArray(v) ? v.map((x) => (isObj(x) ? f(x) : x)) : isObj(v) ? f(v) : v);
  if ('create' in ops) out.create = roundData(model, ops.create);
  if (isObj(ops.createMany)) out.createMany = { ...ops.createMany, data: roundData(model, ops.createMany.data) };
  for (const k of ['update', 'updateMany'] as const) {
    if (k in ops) out[k] = each(ops[k], (o) => ('data' in o ? { ...o, data: roundData(model, o.data) } : (roundData(model, o) as Obj)));
  }
  if ('upsert' in ops) out.upsert = each(ops.upsert, (o) => ({ ...o, create: roundData(model, o.create), update: roundData(model, o.update) }));
  if ('connectOrCreate' in ops) out.connectOrCreate = each(ops.connectOrCreate, (o) => ({ ...o, create: roundData(model, o.create) }));
  return out;
}

/** Rewrites the price fields in one query's arguments. */
export function roundWriteArgs(model: string, action: string, args: Obj | undefined): Obj | undefined {
  if (!args || !(model in PRICE_FIELDS)) return args;
  switch (action) {
    case 'create': case 'update': case 'updateMany': case 'createMany': case 'createManyAndReturn':
      return 'data' in args ? { ...args, data: roundData(model, args.data) } : args;
    case 'upsert':
      return { ...args, create: roundData(model, args.create), update: roundData(model, args.update) };
    default:
      return args;
  }
}

/**
 * The same rounding on a request body, for routes that also write what they saved to the audit
 * trail: rounding first means the log shows the price actually stored. Price fields only.
 */
export function roundCatalogue<T>(model: 'Book' | 'ProductPack' | 'Stock', data: T): T {
  return roundData(model, data) as T;
}

/** Every catalogue price this client saves is rounded, whichever route saves it. */
export function installPriceRounding(prisma: PrismaClient) {
  prisma.$use(async (params, next) => {
    if (params.model && params.model in PRICE_FIELDS) params.args = roundWriteArgs(params.model, params.action, params.args);
    return next(params);
  });
}
