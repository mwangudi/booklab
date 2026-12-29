import type { PrismaClient } from '@prisma/client';

/**
 * Catalogue prices have no cents (PM, December 2026). A price with cents rounds UP: retail and
 * wholesale to the next 10 shillings, school to the next shilling (264.48 → retail 270,
 * wholesale 270, school 265). A whole-shilling price is never changed (412 stays 412).
 *
 * Only the catalogue is rounded: a product's own prices, its pack prices and a branch's price
 * overrides. Document lines (quotations, invoices, sales) keep whatever price was agreed, and
 * cost prices are never touched.
 */

/** A price with cents up to the next `step` shillings; a whole-shilling price as it is. Worked in cents. */
export function roundCents(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return value;
  const cents = Math.round(value * 100);
  if (cents % 100 === 0) return cents / 100;
  return Math.ceil(cents / (step * 100)) * step;
}

/** Price fields per model and the step a price with cents rounds up to. */
const PRICE_FIELDS: Record<string, Record<string, number>> = {
  Book: { unitPrice: 10, priceWholesale: 10, priceSchool: 1 },
  ProductPack: { price: 10, priceWholesale: 10, priceSchool: 1 },
  Stock: { price: 10, priceWholesale: 10, priceSchool: 1 },
};

/** Relations a write may reach another priced model through. */
const RELATIONS: Record<string, Record<string, string>> = {
  Book: { packs: 'ProductPack', stock: 'Stock' },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** One price value as Prisma takes it: a number, a numeric string, a Decimal, or { set }. */
function roundValue(v: unknown, step: number): unknown {
  if (v == null) return v;
  if (isObj(v) && 'set' in v) return { ...v, set: roundValue(v.set, step) };
  const n = typeof v === 'number' ? v : Number(String(v));
  if (!Number.isFinite(n)) return v;
  const r = roundCents(n, step);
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
