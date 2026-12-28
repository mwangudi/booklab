import type { Prisma, PrismaClient } from '@prisma/client';
import type { StockMoveType } from './enums.js';

/**
 * Sync role of this runtime.
 * - 'cloud'  : master server. Never enqueues outbox rows.
 * - 'branch' : per-branch desktop install. Records local writes to the Outbox so the
 *              sync runner can push them to the cloud when online.
 */
export const SYNC_ROLE = (process.env.SYNC_ROLE ?? 'cloud') as 'cloud' | 'branch';

type Tx = Prisma.TransactionClient | PrismaClient;

/** Record a local change for later push to the cloud. No-op on the cloud master. */
export async function enqueueOutbox(
  tx: Tx,
  entity: string,
  entityUuid: string,
  payload: unknown,
  op: 'upsert' | 'delete' = 'upsert',
): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  await tx.outbox.create({
    data: { entity, entityUuid, op, payload: JSON.stringify(payload) },
  });
}

/**
 * Create a stock movement and queue it for the cloud in one step. Every stock
 * change must go through here — a movement written directly would never reach
 * the cloud from a branch install.
 */
export async function recordMovement(
  tx: Prisma.TransactionClient,
  data: {
    branchId: number;
    bookId: number;
    delta: number;
    type: StockMoveType;
    note?: string | null;
    userId?: number | null;
    originBranchId?: number | null;
  },
) {
  const move = await tx.stockMovement.create({
    data: {
      branchId: data.branchId,
      bookId: data.bookId,
      delta: data.delta,
      type: data.type,
      note: data.note ?? null,
      userId: data.userId ?? null,
      originBranchId: data.originBranchId ?? data.branchId,
    },
    include: { branch: { select: { uuid: true } }, book: { select: { uuid: true } } },
  });
  await enqueueOutbox(tx, 'stockMovement', move.uuid, {
    branchUuid: move.branch.uuid,
    bookUuid: move.book.uuid,
    delta: move.delta,
    type: move.type,
    note: move.note,
    createdAt: move.createdAt,
  });
  return move;
}

/**
 * Queue a document's *current* state. Documents are upserted by uuid on the
 * cloud, so re-queueing the whole thing after any change is both simpler and
 * safer than tracking which fields moved.
 */
export async function queueInvoice(tx: Tx, invoiceId: number): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const inv = await tx.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      branch: { select: { uuid: true } },
      customer: { select: { uuid: true } },
      items: { include: { book: { select: { uuid: true } } }, orderBy: { sortOrder: 'asc' } },
    },
  });
  if (!inv) return;
  const sale = inv.saleId ? await tx.sale.findUnique({ where: { id: inv.saleId }, select: { uuid: true } }) : null;
  const quotation = inv.quotationId ? await tx.quotation.findUnique({ where: { id: inv.quotationId }, select: { uuid: true } }) : null;
  await enqueueOutbox(tx, 'invoice', inv.uuid, {
    number: inv.number,
    ref: inv.ref,
    deliveryNoteNo: inv.deliveryNoteNo,
    branchUuid: inv.branch?.uuid ?? null,
    customerUuid: inv.customer.uuid,
    status: inv.status,
    priceTier: inv.priceTier,
    issueDate: inv.issueDate,
    dueDate: inv.dueDate,
    deliveredAt: inv.deliveredAt,
    receivedBy: inv.receivedBy,
    receivedIdNo: inv.receivedIdNo,
    receivedDesignation: inv.receivedDesignation,
    notes: inv.notes,
    chargeVat: inv.chargeVat,
    vatMode: inv.vatMode,
    subtotal: Number(inv.subtotal),
    vatTotal: Number(inv.vatTotal),
    total: Number(inv.total),
    saleUuid: sale?.uuid ?? null,
    quotationUuid: quotation?.uuid ?? null,
    createdAt: inv.createdAt,
    deletedAt: inv.deletedAt,
    items: inv.items.map((i) => ({
      uuid: i.uuid,
      bookUuid: i.book?.uuid ?? null,
      description: i.description,
      unit: i.unit,
      packSize: i.packSize,
      quantity: Number(i.quantity),
      unitPrice: Number(i.unitPrice),
      vatRate: Number(i.vatRate),
      netAmount: Number(i.netAmount),
      vatAmount: Number(i.vatAmount),
      total: Number(i.total),
      deliveredQty: Number(i.deliveredQty),
      sortOrder: i.sortOrder,
    })),
  });
}

/** Queue a quotation's current state; the cloud upserts it by uuid, as with invoices. */
export async function queueQuotation(tx: Tx, quotationId: number): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const q = await tx.quotation.findUnique({
    where: { id: quotationId },
    include: {
      branch: { select: { uuid: true } },
      customer: { select: { uuid: true } },
      items: { include: { book: { select: { uuid: true } } }, orderBy: { sortOrder: 'asc' } },
    },
  });
  if (!q) return;
  await enqueueOutbox(tx, 'quotation', q.uuid, {
    number: q.number,
    ref: q.ref,
    branchUuid: q.branch?.uuid ?? null,
    customerUuid: q.customer.uuid,
    status: q.status,
    priceTier: q.priceTier,
    issueDate: q.issueDate,
    validDays: q.validDays,
    notes: q.notes,
    chargeVat: q.chargeVat,
    vatMode: q.vatMode,
    subtotal: Number(q.subtotal),
    vatTotal: Number(q.vatTotal),
    total: Number(q.total),
    createdAt: q.createdAt,
    deletedAt: q.deletedAt,
    items: q.items.map((i) => ({
      uuid: i.uuid,
      bookUuid: i.book?.uuid ?? null,
      description: i.description,
      unit: i.unit,
      packSize: i.packSize,
      quantity: Number(i.quantity),
      unitPrice: Number(i.unitPrice),
      vatRate: Number(i.vatRate),
      netAmount: Number(i.netAmount),
      total: Number(i.total),
      sortOrder: i.sortOrder,
    })),
  });
}

export async function queueGoodsReceipt(tx: Tx, receiptId: number): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const grn = await tx.goodsReceipt.findUnique({
    where: { id: receiptId },
    include: {
      branch: { select: { uuid: true } },
      supplier: { select: { uuid: true } },
      items: { include: { book: { select: { uuid: true } } }, orderBy: { sortOrder: 'asc' } },
    },
  });
  if (!grn) return;
  await enqueueOutbox(tx, 'goodsReceipt', grn.uuid, {
    number: grn.number,
    ref: grn.ref,
    branchUuid: grn.branch.uuid,
    supplierUuid: grn.supplier.uuid,
    deliveryNoteNo: grn.deliveryNoteNo,
    invoiceNo: grn.invoiceNo,
    receivedAt: grn.receivedAt,
    status: grn.status,
    notes: grn.notes,
    totalCost: Number(grn.totalCost),
    postedAt: grn.postedAt,
    createdAt: grn.createdAt,
    deletedAt: grn.deletedAt,
    items: grn.items.map((i) => ({
      uuid: i.uuid,
      bookUuid: i.book.uuid,
      description: i.description,
      unit: i.unit,
      packSize: i.packSize,
      quantity: i.quantity,
      unitCost: Number(i.unitCost),
      total: Number(i.total),
      sortOrder: i.sortOrder,
    })),
  });
}

const customerPaymentLinks = { customer: { select: { uuid: true } }, invoice: { select: { uuid: true } } } as const;
const customerPaymentEvent = (p: Prisma.CustomerPaymentGetPayload<{ include: typeof customerPaymentLinks }>) => ({
  customerUuid: p.customer.uuid,
  invoiceUuid: p.invoice?.uuid ?? null,
  amount: Number(p.amount),
  paidAt: p.paidAt,
  method: p.method,
  reference: p.reference,
  note: p.note,
  deletedAt: p.deletedAt,
});

export async function queueCustomerPayment(tx: Tx, paymentId: number): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const p = await tx.customerPayment.findUnique({ where: { id: paymentId }, include: customerPaymentLinks });
  if (p) await enqueueOutbox(tx, 'customerPayment', p.uuid, customerPaymentEvent(p));
}

const supplierPaymentLinks = { supplier: { select: { uuid: true } }, receipt: { select: { uuid: true } } } as const;
const supplierPaymentEvent = (p: Prisma.SupplierPaymentGetPayload<{ include: typeof supplierPaymentLinks }>) => ({
  supplierUuid: p.supplier.uuid,
  receiptUuid: p.receipt?.uuid ?? null,
  amount: Number(p.amount),
  paidAt: p.paidAt,
  method: p.method,
  reference: p.reference,
  note: p.note,
  deletedAt: p.deletedAt,
});

export async function queueSupplierPayment(tx: Tx, paymentId: number): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const p = await tx.supplierPayment.findUnique({ where: { id: paymentId }, include: supplierPaymentLinks });
  if (p) await enqueueOutbox(tx, 'supplierPayment', p.uuid, supplierPaymentEvent(p));
}

/**
 * Payments reversed on this laptop before reversals were sent: send them, once. Called by the sync
 * service, which may not have SYNC_ROLE set, so it writes the events itself.
 */
export async function queueMissedReversals(db: PrismaClient): Promise<number> {
  const done = { entity: 'payments:reversals' };
  if (await db.syncState.findUnique({ where: done })) return 0;
  const reversed = { where: { id: { gt: 0 }, deletedAt: { not: null } } };
  const [customer, supplier] = await Promise.all([
    db.customerPayment.findMany({ ...reversed, include: customerPaymentLinks }),
    db.supplierPayment.findMany({ ...reversed, include: supplierPaymentLinks }),
  ]);
  const events = [
    ...customer.map((p) => ({ entity: 'customerPayment', entityUuid: p.uuid, op: 'upsert', payload: JSON.stringify(customerPaymentEvent(p)) })),
    ...supplier.map((p) => ({ entity: 'supplierPayment', entityUuid: p.uuid, op: 'upsert', payload: JSON.stringify(supplierPaymentEvent(p)) })),
  ];
  await db.$transaction([
    ...events.map((data) => db.outbox.create({ data })),
    db.syncState.create({ data: { ...done, cursor: 'sent' } }),
  ]);
  return events.length;
}
