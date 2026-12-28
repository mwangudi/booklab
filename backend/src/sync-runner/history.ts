import type { Prisma, PrismaClient } from '@prisma/client';
import { BRANCH_HISTORY, HISTORY, type HistoryEntity } from '../lib/historyFeed.js';
import { isRef, newRef } from '../lib/docNumber.js';

/**
 * A laptop's copy of what was recorded elsewhere, so its lists and reports match the main system
 * as of the last sync (see lib/historyFeed.ts): everything from every branch on the head-office
 * laptop; on a branch laptop, its own branch's sales and expenses.
 *
 * - A copy has a negative id: the main system's number, negated. It can never take a number this
 *   laptop gives its own records, and the app refuses to change it (lib/copies.ts).
 * - A record made on this laptop keeps its id and takes later changes from the main system.
 * - Stock is never touched: the stock figures come down by themselves.
 * - Nothing is applied while anything here is still unsent, or the main system's older version
 *   would replace a change it has not seen.
 */
type Json = Record<string, any>;
type Tx = Prisma.TransactionClient;
export const HISTORY_LOADED = 'history:loaded';
/** A branch laptop only: what it was first sent goes back to here. */
export const HISTORY_FROM = 'history:from';
const BRANCH_DAYS = 90;

/** Asked for again each round, for rows saved out of order by a slow save on the main system. */
const OVERLAP_MS = 5 * 60_000;
/** Few rows at a time, with a pause: a sale here waits while a batch is being saved. */
const BATCH = 10;
const PAUSE_MS = 15;
/** Rows left out are asked for again the next round, then at most this often: it re-reads all since the oldest. */
const RETRY_MS = 10 * 60_000;
let retriedAt = -Infinity;

class Unsent extends Error {}
/** The row names something this laptop does not have. */
class Missing extends Error {}

const date = (v: unknown) => (v ? new Date(v as string) : null);

type Table = 'branch' | 'user' | 'book' | 'customer' | 'supplier' | 'sale' | 'invoice' | 'quotation' | 'goodsReceipt';
async function find(tx: Tx, table: Table, uuid: string | null | undefined): Promise<number | null> {
  if (!uuid) return null;
  return (await (tx as any)[table].findUnique({ where: { uuid }, select: { id: true } }))?.id ?? null;
}
async function need(tx: Tx, table: Table, uuid: string | null | undefined): Promise<number> {
  const id = await find(tx, table, uuid);
  if (id == null) throw new Missing(`${table} ${uuid} is not on this laptop`);
  return id;
}
/** Present on the main system but not here is an error; none on either side is fine. */
const optional = async (tx: Tx, table: Table, uuid: string | null | undefined) => (uuid ? need(tx, table, uuid) : null);

/** Keep lines that stayed (an open form refers to them by id), add new ones, drop removed ones. */
async function saveLines(tx: Tx, table: 'saleItem' | 'invoiceItem' | 'quotationItem' | 'goodsReceiptItem', parent: Json, lines: Json[], fields: (l: Json) => Json) {
  const db = (tx as any)[table];
  await db.deleteMany({ where: { ...parent, uuid: { notIn: lines.map((l) => l.uuid) } } });
  for (const l of lines) {
    const data = { ...parent, bookId: await optional(tx, 'book', l.bookUuid), ...fields(l) };
    await db.upsert({ where: { uuid: l.uuid }, create: { uuid: l.uuid, ...data }, update: data });
  }
}

/** The link code, unless another record here has it. */
async function freeRef(tx: Tx, table: 'invoice' | 'quotation' | 'goodsReceipt', r: Json, mine: { ref: string | null } | null) {
  if (mine?.ref === r.ref && mine?.ref) return mine.ref;
  const holder = isRef(r.ref) ? await (tx as any)[table].findUnique({ where: { ref: r.ref }, select: { uuid: true } }) : null;
  return isRef(r.ref) && (!holder || holder.uuid === r.uuid) ? r.ref : mine?.ref ?? newRef();
}

const docLine = (l: Json) => ({
  description: l.description, unit: l.unit, packSize: l.packSize, quantity: l.quantity, unitPrice: l.unitPrice, vatRate: l.vatRate,
  netAmount: l.netAmount, vatAmount: l.vatAmount, total: l.total, sortOrder: l.sortOrder,
});
const docTerms = (r: Json) => ({
  number: r.number, status: r.status, priceTier: r.priceTier, issueDate: date(r.issueDate)!, notes: r.notes,
  chargeVat: r.chargeVat, vatMode: r.vatMode, subtotal: r.subtotal, vatTotal: r.vatTotal, total: r.total,
});

async function applyRow(tx: Tx, entity: HistoryEntity, r: Json, since: string | null): Promise<void> {
  const db = (tx as any)[entity];
  const updatedAt = date(r.updatedAt)!;
  const mine = await db.findUnique({ where: { uuid: r.uuid } });
  // Older than this laptop's copies go back, and only touched again now: a few of them would make an
  // earlier month look complete.
  if (!mine && since && new Date(r.createdAt) < new Date(since)) return;
  // A copied sale that was an invoice's, where the invoices do not come down (see markOnAccount).
  const onAccount = entity === 'sale' && r.onAccount === true && !(mine?.id > 0);
  // Already as the main system has it. (A laptop's invoice reaches it just after its sale.)
  if (mine && mine.updatedAt.getTime() === updatedAt.getTime() && !(onAccount && mine.paymentMethod !== 'INVOICE')) return;
  const stamps = { updatedAt, deletedAt: date(r.deletedAt) };
  const save = async (fields: Json, onlyNew: Json = {}): Promise<number> => {
    const data = { ...fields, ...stamps };
    if (mine) await db.update({ where: { id: mine.id }, data });
    else await db.create({ data: { id: -r.id, uuid: r.uuid, ...onlyNew, ...data } });
    return mine?.id ?? -r.id;
  };
  const made = { createdAt: date(r.createdAt) ?? undefined };

  switch (entity) {
    case 'sale': {
      const id = await save({
        branchId: await need(tx, 'branch', r.branchUuid), userId: await need(tx, 'user', r.userUuid),
        subtotal: r.subtotal, discount: r.discount, discountReason: r.discountReason, total: r.total,
        paymentMethod: onAccount ? 'INVOICE' : r.paymentMethod, mpesaRef: r.mpesaRef, priceTier: r.priceTier,
        voidedAt: date(r.voidedAt), voidedById: await optional(tx, 'user', r.voidedByUuid), voidReason: r.voidReason,
      }, { ...made, reprintCount: r.reprintCount });
      await saveLines(tx, 'saleItem', { saleId: id }, r.items, (l) => ({
        quantity: l.quantity, unitPrice: l.unitPrice, costPrice: l.costPrice, packUnit: l.packUnit, packSize: l.packSize, packPrice: l.packPrice,
      }));
      return;
    }
    case 'stockMovement': {
      let note: string | null = r.note;
      const saleId = r.saleUuid ? await find(tx, 'sale', r.saleUuid) : null;
      if (!mine && saleId != null && saleId > 0) {
        // This laptop's own sale: it recorded the stock leaving itself, and the return if it voided it.
        if (r.type === 'SALE') return;
        if (r.type === 'VOID' && (await tx.stockMovement.count({ where: { type: 'VOID', id: { gt: 0 }, note: { startsWith: `Void of sale #${saleId}:` } } })) > 0) return;
        note = note?.replace(/#\d+/, `#${saleId}`) ?? null;
      } else if (r.saleUuid) {
        // The website's number, marked as on the Sales page.
        note = note?.replace(/#(\d+)/, 'Web #$1') ?? null;
      }
      await save({
        branchId: await need(tx, 'branch', r.branchUuid), bookId: await need(tx, 'book', r.bookUuid), userId: (await optional(tx, 'user', r.userUuid)) ?? mine?.userId ?? null, // the main system is not told who, for a laptop's
        delta: r.delta, type: r.type, note: mine ? mine.note : note,
      }, made);
      return;
    }
    case 'quotation': {
      const id = await save({
        ...docTerms(r), validDays: r.validDays, ref: await freeRef(tx, 'quotation', r, mine),
        customerId: await need(tx, 'customer', r.customerUuid), branchId: await optional(tx, 'branch', r.branchUuid),
      }, made);
      await saveLines(tx, 'quotationItem', { quotationId: id }, r.items, docLine);
      return;
    }
    case 'invoice': {
      const id = await save({
        ...docTerms(r), ref: await freeRef(tx, 'invoice', r, mine), deliveryNoteNo: r.deliveryNoteNo,
        customerId: await need(tx, 'customer', r.customerUuid), branchId: await optional(tx, 'branch', r.branchUuid), saleId: await optional(tx, 'sale', r.saleUuid),
        // The quotation may not be on this laptop (another branch's): then the invoice just names none.
        ...('quotationUuid' in r ? { quotationId: await find(tx, 'quotation', r.quotationUuid) } : {}),
        dueDate: date(r.dueDate), deliveredAt: date(r.deliveredAt),
        receivedBy: r.receivedBy, receivedIdNo: r.receivedIdNo, receivedDesignation: r.receivedDesignation,
      }, made);
      await saveLines(tx, 'invoiceItem', { invoiceId: id }, r.items, (l) => ({ ...docLine(l), deliveredQty: l.deliveredQty }));
      return;
    }
    case 'goodsReceipt': {
      const id = await save({
        number: r.number, ref: await freeRef(tx, 'goodsReceipt', r, mine), status: r.status, notes: r.notes, totalCost: r.totalCost,
        supplierId: await need(tx, 'supplier', r.supplierUuid), branchId: await need(tx, 'branch', r.branchUuid),
        deliveryNoteNo: r.deliveryNoteNo, invoiceNo: r.invoiceNo, receivedAt: date(r.receivedAt)!, postedAt: date(r.postedAt),
      }, made);
      await saveLines(tx, 'goodsReceiptItem', { receiptId: id }, r.items, (l) => ({
        description: l.description, unit: l.unit, packSize: l.packSize, quantity: l.quantity, unitCost: l.unitCost, total: l.total, sortOrder: l.sortOrder,
      }));
      return;
    }
    case 'customerPayment':
    case 'supplierPayment': {
      const links = entity === 'customerPayment'
        ? { customerId: await need(tx, 'customer', r.customerUuid), invoiceId: await optional(tx, 'invoice', r.invoiceUuid) }
        : { supplierId: await need(tx, 'supplier', r.supplierUuid), receiptId: await optional(tx, 'goodsReceipt', r.receiptUuid) };
      await save({ ...links, amount: r.amount, paidAt: date(r.paidAt)!, method: r.method, reference: r.reference, note: r.note }, made);
      return;
    }
    case 'expense':
      await save({
        branchId: await optional(tx, 'branch', r.branchUuid), category: r.category, description: r.description, amount: r.amount, incurredAt: date(r.incurredAt)!,
        // No payroll runs here, but the daily cash-up must still know it was not paid from the till.
        payrollRunId: r.payrollRunId == null ? null : -r.payrollRunId,
      });
  }
}

/** Apply rows together, unless something here became unsent meanwhile. */
const applyBatch = (branch: PrismaClient, entity: HistoryEntity, rows: Json[], since: string | null) =>
  branch.$transaction(async (tx) => {
    // The activity log does not touch these records, and grows with every sign-in.
    if ((await tx.outbox.count({ where: { syncedAt: null, NOT: { entity: 'auditLog' } } })) > 0) throw new Unsent();
    for (const r of rows) await applyRow(tx, entity, r, since);
  }, { timeout: 60_000, maxWait: 10_000 });

/** The laptop was busy (someone selling), not the row at fault: carry on next round. */
const busy = (e: unknown) =>
  ['P1008', 'P2024', 'P2028', 'P2034'].includes((e as { code?: string }).code ?? '') || /database is locked|SQLITE_BUSY/i.test(e instanceof Error ? e.message : '');
/** This row cannot be stored here, now at least: it names something missing, its number is taken, or it is malformed. */
const unusable = (e: unknown) =>
  !busy(e) && (e instanceof Missing || /^P2\d{3}$/.test((e as { code?: string }).code ?? '') || e instanceof TypeError || e instanceof RangeError || (e as Error)?.name === 'PrismaClientValidationError');

/** Rows left out, by type: their uuids, and where to start asking for them again. */
type LeftOut = Partial<Record<HistoryEntity, { from: string; uuids: string[] }>>;
const LEFT_OUT = 'history:left-out';

const put = (db: PrismaClient, entity: string, cursor: string, extra: { lastPulledAt?: Date } = {}) =>
  db.syncState.upsert({ where: { entity }, create: { entity, cursor, ...extra }, update: { cursor, ...extra } });

export async function pullHistory(branch: PrismaClient, cloudBase: string, token: string, headOffice: boolean): Promise<{ state: 'done' | 'waiting' | 'unsupported'; rows: number; skipped: number }> {
  let rows = 0;
  const saved = new Map((await branch.syncState.findMany({ where: { entity: { startsWith: 'history:' } } })).map((x) => [x.entity, x.cursor ?? '']));
  const leftOut = JSON.parse(saved.get(LEFT_OUT) || '{}') as LeftOut;
  const skipped = () => Object.values(leftOut).reduce((n, l) => n + l.uuids.length, 0);
  const result = (state: 'done' | 'waiting' | 'unsupported') => ({ state, rows, skipped: skipped() });

  const fetchPages = async (want: Array<{ entity: HistoryEntity; after: string | null }>) => {
    const url = new URL(`${cloudBase}/api/sync/history`);
    for (const w of want) url.searchParams.set(w.entity, w.after ?? '');
    const res = await fetch(url.toString(), { headers: { authorization: `Bearer ${token}` } });
    // A main system not yet updated. (A refused token has already failed the push or pull before this.)
    if (res.status === 404 || (res.status === 403 && !headOffice)) return null;
    if (!res.ok) throw new Error(`history failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as Partial<Record<HistoryEntity, { rows: Json[]; more: boolean }>>;
  };

  const wanted: readonly HistoryEntity[] = headOffice ? HISTORY : BRANCH_HISTORY;
  let start: string | null = null;
  if (!headOffice) {
    start = saved.get(HISTORY_FROM) ?? new Date(Date.now() - BRANCH_DAYS * 86_400_000).toISOString();
  }
  const retry = skipped() > 0 && performance.now() - retriedAt > RETRY_MS;
  const before = (at: string, ms: number) => `${new Date(Date.parse(at) - ms).toISOString()}|0`;
  const first = await fetchPages(wanted.map((entity) => {
    const at = saved.get(`history:${entity}`)?.split('|')[0];
    const from = retry ? leftOut[entity]?.from : undefined;
    const starts = [at && before(at, OVERLAP_MS), from && before(from, 1)].filter((x): x is string => !!x).sort();
    return { entity, after: starts[0] ?? (start && `${start}|0`) };
  }));
  if (!first) return result('unsupported');
  if (start && !saved.has(HISTORY_FROM)) await put(branch, HISTORY_FROM, start);

  const noteRow = (entity: HistoryEntity, r: Json, ok: boolean) => {
    const l = leftOut[entity];
    if (ok) {
      if (!l?.uuids.includes(r.uuid)) return;
      l.uuids = l.uuids.filter((u) => u !== r.uuid);
      if (l.uuids.length === 0) delete leftOut[entity];
    } else {
      leftOut[entity] = { from: l && l.from < r.updatedAt ? l.from : r.updatedAt, uuids: [...new Set([...(l?.uuids ?? []), r.uuid])] };
    }
  };

  /** Save a batch, or row by row when one of them cannot be stored: it must not hold back the rest. */
  const apply = async (entity: HistoryEntity, batch: Json[]) => {
    try {
      await applyBatch(branch, entity, batch, start);
      rows += batch.length;
      batch.forEach((r) => noteRow(entity, r, true));
    } catch (e) {
      if (!unusable(e)) throw e;
      if (batch.length > 1) {
        for (const r of batch) await apply(entity, [r]);
        return;
      }
      const [r] = batch;
      if (!leftOut[entity]?.uuids.includes(r.uuid)) console.error(`history: ${entity} ${r.number ?? `#${r.id}`} left out:`, (e as Error).message.split('\n').pop());
      noteRow(entity, r, false);
    }
  };

  // In this order, each to its end: a movement or invoice names its sale, a payment its invoice.
  for (const entity of wanted) {
    let page = first[entity];
    while (page) {
      for (let i = 0; i < page.rows.length; i += BATCH) {
        const batch = page.rows.slice(i, i + BATCH);
        try {
          await apply(entity, batch);
          // Before the position moves past them, what was left out.
          const left = JSON.stringify(leftOut);
          if (left !== (saved.get(LEFT_OUT) || '{}')) {
            await put(branch, LEFT_OUT, left);
            saved.set(LEFT_OUT, left);
          }
          const last = batch[batch.length - 1];
          const cursor = `${last.updatedAt}|${last.id}`;
          const known = saved.get(`history:${entity}`);
          // Never backwards: a round starts a little before where the last one ended.
          if (!known || last.updatedAt > known.split('|')[0]) {
            await put(branch, `history:${entity}`, cursor);
            saved.set(`history:${entity}`, cursor);
          }
        } catch (e) {
          if (e instanceof Unsent || busy(e)) return result('waiting');
          throw e;
        }
        await new Promise((r) => setTimeout(r, PAUSE_MS));
      }
      const last = page.rows.at(-1);
      page = page.more && last ? (await fetchPages([{ entity, after: `${last.updatedAt}|${last.id}` }]))?.[entity] : undefined;
    }
  }
  if (retry) retriedAt = performance.now();
  await put(branch, HISTORY_LOADED, 'done', { lastPulledAt: new Date() });
  return result('done');
}
