import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * The main system's side of history for the head-office laptop: sales, stock movements, documents,
 * payments and expenses changed since the laptop last asked, oldest change first. Related records
 * travel as uuids. The laptop's side is sync-runner/history.ts.
 */
export const HISTORY = ['sale', 'stockMovement', 'quotation', 'invoice', 'goodsReceipt', 'customerPayment', 'supplierPayment', 'expense'] as const;
export type HistoryEntity = (typeof HISTORY)[number];

/** The last row received: when it changed, and its id for rows changed in the same millisecond. */
export interface HistoryCursor {
  at: Date;
  id: number;
}
type Row = Record<string, unknown>;
const PAGE = 500;

const uuid = { select: { uuid: true } } as const;
const lines = { include: { book: uuid }, orderBy: { id: 'asc' } } as const;

/** Money as text, so no cent is lost on the way; related records as `<name>Uuid`. */
function flat(row: Row, refs: Record<string, { uuid: string } | null | undefined>): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
      if (Array.isArray(v)) out[k] = v.map((i: Row) => flat(i, { book: i.book as { uuid: string } | null }));
      else if (typeof (v as { toFixed?: unknown }).toFixed === 'function') out[k] = String(v);
    } else out[k] = v;
  }
  for (const [k, r] of Object.entries(refs)) out[`${k}Uuid`] = r?.uuid ?? null;
  return out;
}

export async function historyPage(db: PrismaClient, entity: HistoryEntity, after: HistoryCursor | null) {
  const where = after ? { OR: [{ updatedAt: { gt: after.at } }, { updatedAt: after.at, id: { gt: after.id } }] } : {};
  const page = { where, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }] as Prisma.SaleOrderByWithRelationInput[], take: PAGE + 1 };
  const rows = await read(db, entity, page);
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

async function read(db: PrismaClient, entity: HistoryEntity, page: { where: object; orderBy: object[]; take: number }): Promise<Row[]> {
  /** The sales a set of ids names, as uuids. */
  const saleUuids = async (ids: Array<number | null>) => {
    const wanted = [...new Set(ids.filter((i): i is number => i != null))];
    const found = wanted.length ? await db.sale.findMany({ where: { id: { in: wanted } }, select: { id: true, uuid: true } }) : [];
    const byId = new Map(found.map((s) => [s.id, s]));
    return (id: number | null) => (id == null ? null : byId.get(id));
  };
  switch (entity) {
    case 'sale':
      return (await db.sale.findMany({ ...page, include: { branch: uuid, user: uuid, voidedBy: uuid, items: lines } })).map((r) =>
        flat(r, { branch: r.branch, user: r.user, voidedBy: r.voidedBy }));
    case 'stockMovement': {
      const rows = await db.stockMovement.findMany({ ...page, include: { branch: uuid, book: uuid, user: uuid } });
      // Which sale a movement belongs to is written only in its note ("Sale #59", "Void of sale #59: …").
      const saleOf = rows.map((r) => Number(/^(?:Sale|Void of sale) #(\d+)/.exec(r.note ?? '')?.[1]) || null);
      const sale = await saleUuids(saleOf);
      return rows.map((r, i) => flat(r, { branch: r.branch, book: r.book, user: r.user, sale: sale(saleOf[i]) }));
    }
    case 'quotation':
      return (await db.quotation.findMany({ ...page, include: { branch: uuid, customer: uuid, items: lines } })).map((r) =>
        flat(r, { branch: r.branch, customer: r.customer }));
    case 'invoice': {
      const rows = await db.invoice.findMany({ ...page, include: { branch: uuid, customer: uuid, items: lines } });
      const sale = await saleUuids(rows.map((r) => r.saleId));
      return rows.map((r) => flat(r, { branch: r.branch, customer: r.customer, sale: sale(r.saleId) }));
    }
    case 'goodsReceipt':
      return (await db.goodsReceipt.findMany({ ...page, include: { branch: uuid, supplier: uuid, items: lines } })).map((r) =>
        flat(r, { branch: r.branch, supplier: r.supplier }));
    case 'customerPayment':
      return (await db.customerPayment.findMany({ ...page, include: { customer: uuid, invoice: uuid } })).map((r) =>
        flat(r, { customer: r.customer, invoice: r.invoice }));
    case 'supplierPayment':
      return (await db.supplierPayment.findMany({ ...page, include: { supplier: uuid, receipt: uuid } })).map((r) =>
        flat(r, { supplier: r.supplier, receipt: r.receipt }));
    case 'expense':
      return (await db.expense.findMany({ ...page, include: { branch: uuid } })).map((r) => flat(r, { branch: r.branch }));
  }
}
