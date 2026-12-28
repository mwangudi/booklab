import type { FastifyInstance } from 'fastify';
import type { Customer, Prisma } from '@prisma/client';
import { z } from 'zod';
import { authGuard, requireRole, branchScope, isAdmin, ownsBranchRecord } from '../middleware/authGuard.js';
import { can, requireAnyCapability, requireCapability } from '../middleware/permissions.js';
import { asVatMode, type InvoiceStatus } from '../lib/enums.js';
import { auditRequest, diff } from '../lib/audit.js';
import { queueCustomer, queueCustomerEdit } from '../lib/customerSync.js';
import { refuseCopy } from '../lib/copies.js';
import { SYNC_ROLE, enqueueOutbox, queueInvoice, queueCustomerPayment, queueQuotation } from '../lib/outbox.js';
import { HEAD_OFFICE_CODE, LAPTOP_DOC_CODE, assertLaptopNumbering, cloudSeriesFloor, idFromParam, newRef, nextInSeries, seriesStem } from '../lib/docNumber.js';
import { mergedProductProblem } from '../lib/mergedProducts.js';
import { packPrice, packsByBook, sameUnit, withPackSizes } from '../lib/packs.js';

const customerSchema = z.object({
  name: z.string().min(1).max(160),
  type: z.enum(['SCHOOL', 'INSTITUTION', 'BUSINESS', 'INDIVIDUAL']).default('SCHOOL'),
  contactPerson: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().email().nullable().optional().or(z.literal('')),
  address: z.string().nullable().optional(),
  kraPin: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  chargeVat: z.boolean().optional(),
  vatMode: z.enum(['EXCLUSIVE', 'INCLUSIVE']).optional(),
  openingBalance: z.number().min(-9_999_999_999).max(9_999_999_999).optional(),
  openingBalanceDate: z.string().nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  active: z.boolean().default(true),
});
const customerUpdateSchema = customerSchema.partial();

export const itemFields = z.object({
  /** The saved line this edits. Needed to keep track of what has already been delivered. */
  id: z.number().int().optional(),
  bookId: z.number().int().nullable().optional(),
  description: z.string().min(1).max(190),
  unit: z.string().min(1).max(40).default('Piece'),
  /** How many of the product's own unit one of `unit` is, as the page showed it (see withPackSizes). */
  packSize: z.number().int().min(1).max(10_000).optional(),
  // Bounded so a slip of the keyboard is a clear 400 rather than a database overflow.
  quantity: z.number().nonnegative().max(1_000_000),
  unitPrice: z.number().nonnegative().max(100_000_000),
  vatRate: z.number().min(0).max(100).default(16),
});
/** A line's total must fit its DECIMAL(12,2) column. */
export const lineTotalFits = [
  (l: { quantity: number; unitPrice: number }) => l.quantity * l.unitPrice <= 9_000_000_000,
  { message: 'A line total is too large. Check the quantity and price.' },
] as const;
export const itemSchema = itemFields.refine(...lineTotalFits);
const invoiceSchema = z.object({
  customerId: z.number().int(),
  branchId: z.number().int().nullable().optional(),
  priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).default('SCHOOL'),
  chargeVat: z.boolean().optional(),
  vatMode: z.enum(['EXCLUSIVE', 'INCLUSIVE']).optional(),
  issueDate: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid invoice date.').optional(),
  dueDate: z.string().nullable().optional(),
  deliveryNoteNo: z.string().max(40).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  receivedBy: z.string().max(120).nullable().optional(),
  receivedIdNo: z.string().max(60).nullable().optional(),
  receivedDesignation: z.string().max(120).nullable().optional(),
  items: z.array(itemSchema).default([]),
});
const invoiceUpdateSchema = invoiceSchema.partial();

const n = (v: unknown) => Number(v ?? 0);

/** Raised inside a delivery when the shelf does not hold what is being booked out. */
class DeliveryStockError extends Error {}
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** True when a write failed only because another save took the same invoice or delivery-note number first. */
const isNumberClash = (e: unknown) => {
  if ((e as { code?: string })?.code !== 'P2002') return false;
  const target = String((e as { meta?: { target?: unknown } }).meta?.target ?? '');
  // Invoice_number_key, Invoice_deliveryNoteNo_key, or Invoice_ref_key (a link-code clash).
  return target.includes('number') || target.includes('deliveryNoteNo') || target.includes('ref');
};

/** The calendar year in Kenya, whatever the server clock's own timezone. */
/** The year in Kenya at a moment (now by default). An invoice's number carries the year of its date. */
export const kenyaYear = (at: Date = new Date()) =>
  new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', year: 'numeric' }).format(at);

/**
 * Run a create that mints an invoice number, taking the next free one if saves race.
 * A short random pause between attempts spreads out saves that arrive together.
 */
export async function withFreshNumber<T>(create: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create();
    } catch (e) {
      if (attempt >= 12 || !isNumberClash(e)) throw e;
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 25 * attempt));
    }
  }
}

/** Statuses at which the goods on an invoice have (at least partly) left the shelf. */
const DELIVERED_STATUSES = ['DELIVERED', 'PAID'];

/**
 * What has been delivered on each saved line. Invoices delivered on a branch laptop
 * before lines tracked this carry 0 on every line although everything went out: a
 * delivered invoice with nothing marked delivered is read as delivered in full.
 */
function deliveredByLine(
  status: string,
  items: Array<{ id: number; quantity: unknown; deliveredQty: unknown }>,
): Map<number, number> {
  const legacy = DELIVERED_STATUSES.includes(status) && items.every((i) => n(i.deliveredQty) === 0);
  return new Map(items.map((i) => [i.id, legacy ? n(i.quantity) : n(i.deliveredQty)]));
}

/**
 * Book out of the branch's shelf whatever on the invoice has not left it yet, as one
 * sale, so stock, COGS and revenue flow through the normal reporting. Used by the
 * first delivery and by every later edit of a delivered invoice — customers keep
 * collecting against the same invoice until they pay. Runs inside the caller's
 * transaction and throws DeliveryStockError (rolling everything back) when the
 * shelf is short. Returns the new sale's id, or null when nothing was pending.
 */
async function bookOutPending(
  tx: Prisma.TransactionClient,
  inv: { id: number; number: string; priceTier: string },
  branchId: number,
  userId: number,
): Promise<number | null> {
  const items = await tx.invoiceItem.findMany({ where: { invoiceId: inv.id }, orderBy: { sortOrder: 'asc' } });
  // Stock moves in whole pieces, as at the till: 2 dozen is 24.
  const pending = items
    .map((i) => {
      const qty = n(i.quantity);
      const done = n(i.deliveredQty);
      const units = i.bookId != null ? Math.round(qty * i.packSize) - Math.round(done * i.packSize) : 0;
      // Revenue for the part not yet booked out, net of VAT (VAT is owed to KRA, not earned).
      const share = qty > 0 ? Math.max(0, qty - done) / qty : 0;
      return { item: i, units, net: round2(n(i.netAmount) * share) };
    })
    .filter((p) => p.units > 0 || p.net > 0);
  // Every line now counts as delivered in full, including any free (zero-priced) ones.
  for (const i of items) {
    if (n(i.deliveredQty) !== n(i.quantity)) await tx.invoiceItem.update({ where: { id: i.id }, data: { deliveredQty: i.quantity } });
  }
  if (pending.length === 0) return null;
  const stockLines = pending.filter((p) => p.units > 0);

  let saleId: number | null = null;
  if (stockLines.length > 0) {
    const ids = [...new Set(stockLines.map((p) => p.item.bookId!))];
    const [books, shelf] = await Promise.all([
      tx.book.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, costPrice: true } }),
      tx.stock.findMany({ where: { branchId, bookId: { in: ids } }, select: { bookId: true, quantity: true, costPrice: true } }),
    ]);
    const bookById = new Map(books.map((b) => [b.id, b]));
    const shelfByBook = new Map(shelf.map((x) => [x.bookId, x]));
    // Goods cannot leave an empty shelf: receive them first.
    const wanted = new Map<number, number>();
    for (const p of stockLines) wanted.set(p.item.bookId!, (wanted.get(p.item.bookId!) ?? 0) + p.units);
    const short = [...wanted].filter(([bookId, qty]) => (shelfByBook.get(bookId)?.quantity ?? 0) < qty);
    if (short.length > 0) {
      const detail = short
        .map(([bookId, qty]) => `${bookById.get(bookId)?.title ?? `#${bookId}`} (needs ${qty}, on hand ${shelfByBook.get(bookId)?.quantity ?? 0})`)
        .join('; ');
      throw new DeliveryStockError(`Not enough stock to deliver — ${detail}.`);
    }
    // The same cost a till sale at this branch would use, so COGS agrees either way.
    const costOf = (bookId: number) => Number(shelfByBook.get(bookId)?.costPrice ?? bookById.get(bookId)?.costPrice ?? 0);
    // Lines with no catalogue product (e.g. a service) are revenue too, but move no stock.
    const net = round2(pending.reduce((s, p) => s + p.net, 0));

    const sale = await tx.sale.create({
      data: {
        branchId,
        userId,
        originBranchId: branchId,
        paymentMethod: 'CASH',
        priceTier: inv.priceTier as never,
        subtotal: net,
        total: net,
        items: {
          create: stockLines.map((p) => {
            const size = p.item.packSize;
            return {
              bookId: p.item.bookId!,
              quantity: p.units,
              unitPrice: round2(p.net / p.units),
              costPrice: costOf(p.item.bookId!),
              ...(size > 1 && p.units % size === 0 ? { packUnit: p.item.unit, packSize: size, packPrice: round2(p.net / (p.units / size)) } : {}),
            };
          }),
        },
      },
      select: { id: true, uuid: true, createdAt: true, items: { select: { uuid: true, bookId: true, quantity: true, unitPrice: true, costPrice: true, packUnit: true, packSize: true, packPrice: true } } },
    });
    saleId = sale.id;

    if (SYNC_ROLE === 'branch') {
      const [b, u, bks] = await Promise.all([
        tx.branch.findUnique({ where: { id: branchId }, select: { uuid: true } }),
        tx.user.findUnique({ where: { id: userId }, select: { uuid: true } }),
        tx.book.findMany({ where: { id: { in: sale.items.map((i) => i.bookId) } }, select: { id: true, uuid: true } }),
      ]);
      const bookUuid = new Map(bks.map((x) => [x.id, x.uuid]));
      await enqueueOutbox(tx, 'sale', sale.uuid, {
        branchUuid: b?.uuid, userUuid: u?.uuid,
        subtotal: net, discount: 0, discountReason: null, total: net,
        paymentMethod: 'CASH', priceTier: inv.priceTier, createdAt: sale.createdAt,
        items: sale.items.map((i) => ({
          uuid: i.uuid, bookUuid: bookUuid.get(i.bookId), quantity: i.quantity,
          unitPrice: Number(i.unitPrice), costPrice: Number(i.costPrice),
          ...(i.packUnit ? { packUnit: i.packUnit, packSize: i.packSize, packPrice: Number(i.packPrice) } : {}),
        })),
      });
    }

    for (const p of stockLines) {
      const { count: took } = await tx.stock.updateMany({
        where: { branchId, bookId: p.item.bookId!, quantity: { gte: p.units } },
        data: { quantity: { decrement: p.units } },
      });
      if (took === 0) throw new DeliveryStockError('Not enough stock to deliver — another sale took the units. Try again.');
      // A plain movement, not recordMovement: on a branch the sale event above
      // already carries this stock to the cloud, and a queued movement as well
      // would take it off there twice.
      await tx.stockMovement.create({
        data: { branchId, bookId: p.item.bookId!, delta: -p.units, type: 'SALE', note: `Invoice ${inv.number}`, userId, originBranchId: branchId },
      });
    }
  }

  return saleId;
}

export type LineInput = { bookId?: number | null; description: string; unit: string; packSize: number; quantity: number; unitPrice: number; vatRate: number };

/**
 * Split each line into net, VAT and gross. With EXCLUSIVE pricing the captured
 * price is net and VAT is added; with INCLUSIVE it already contains VAT.
 * When the customer is not charged VAT every line is zero-rated.
 */
export function priceLines(items: LineInput[], vatMode: 'EXCLUSIVE' | 'INCLUSIVE', chargeVat: boolean) {
  const lines = items.map((it, i) => {
    const rate = chargeVat ? (it.vatRate ?? 16) : 0;
    const raw = round2(it.quantity * it.unitPrice);
    const net = rate > 0 && vatMode === 'INCLUSIVE' ? round2(raw / (1 + rate / 100)) : raw;
    const vat = rate === 0 ? 0 : vatMode === 'INCLUSIVE' ? round2(raw - net) : round2(net * (rate / 100));
    return {
      bookId: it.bookId ?? null,
      description: it.description,
      unit: it.unit,
      packSize: it.packSize,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      vatRate: rate,
      netAmount: net,
      vatAmount: vat,
      total: round2(net + vat),
      sortOrder: i,
    };
  });
  return {
    lines,
    subtotal: round2(lines.reduce((s, l) => s + l.netAmount, 0)),
    vatTotal: round2(lines.reduce((s, l) => s + l.vatAmount, 0)),
    total: round2(lines.reduce((s, l) => s + l.total, 0)),
  };
}

/**
 * A cashier may raise invoices (and quotations), but not below the price the shop has
 * set for the document's tier, unless an admin has granted them `sale.belowPrice`. The floor is the lower of the branch's and the catalogue's tier
 * price, so the price the editor suggests is always accepted. Lines with no
 * catalogue product (a service, a delivery charge) move no stock and are not checked.
 */
/**
 * The lines a cashier's save must have price-checked. With the customer and price tier unchanged,
 * a line that matches a saved one (same product, unit, pack and price, at no more than its saved
 * quantity) was accepted before, or quoted, so it passes; each saved line covers one line only.
 * Everything else, or every line when the customer or tier changes, is checked.
 */
type PricedLine = { bookId?: number | null; description: string; unit: string; packSize: number; unitPrice: unknown; quantity?: unknown };
export function linesToPriceCheck(
  lines: PricedLine[],
  saved: Array<{ bookId: number | null; unit: string; packSize: number; unitPrice: unknown; quantity: unknown }>,
  sameTerms: boolean,
): PricedLine[] {
  if (!sameTerms) return lines;
  const free = [...saved];
  return lines.filter((l) => {
    const k = free.findIndex((s) =>
      s.bookId === (l.bookId ?? null) && s.unit === l.unit && s.packSize === l.packSize
      && Math.abs(Number(s.unitPrice) - Number(l.unitPrice)) < 0.005 && Number(l.quantity ?? Infinity) <= Number(s.quantity) + 1e-9);
    if (k < 0) return true;
    free.splice(k, 1);
    return false;
  });
}

export async function cashierPriceProblem(
  prisma: FastifyInstance['prisma'],
  branchId: number | null,
  priceTier: string,
  items: Array<{ bookId?: number | null; description: string; unit: string; packSize: number; unitPrice: unknown }>,
  /** They hold `sale.belowPrice`: any price will do, except none. */
  mayGoBelow = false,
): Promise<string | null> {
  const ids = items.map((i) => i.bookId).filter((x): x is number => x != null);
  if (ids.length === 0) return null;
  const [packs, books, shelf] = await Promise.all([
    packsByBook(prisma, ids),
    prisma.book.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, unitPrice: true, priceWholesale: true, priceSchool: true } }),
    branchId == null ? Promise.resolve([]) : prisma.stock.findMany({ where: { branchId, bookId: { in: ids } }, select: { bookId: true, price: true, priceWholesale: true, priceSchool: true } }),
  ]);
  const bookById = new Map(books.map((b) => [b.id, b]));
  const shelfById = new Map(shelf.map((s) => [s.bookId, s]));
  const tierOf = (retail: unknown, wholesale: unknown, school: unknown) =>
    Number(priceTier === 'WHOLESALE' ? wholesale ?? retail : priceTier === 'SCHOOL' ? school ?? retail : retail);
  const problems: string[] = [];
  for (const it of items) {
    if (it.bookId == null) continue;
    const b = bookById.get(it.bookId);
    if (!b) continue;
    const sh = shelfById.get(it.bookId);
    const catalogue = tierOf(b.unitPrice, b.priceWholesale, b.priceSchool);
    const branch = tierOf(sh?.price ?? b.unitPrice, sh?.priceWholesale ?? b.priceWholesale, sh?.priceSchool ?? b.priceSchool);
    // A line by the pack is held to the pack's price; one whose pack has changed since, to its pieces'.
    const pack = it.packSize > 1
      ? packs.get(b.id)?.find((p) => sameUnit(p.unit, it.unit) && p.size === it.packSize)
        ?? { unit: it.unit, size: it.packSize, price: null, priceWholesale: null, priceSchool: null }
      : null;
    const floor = pack ? Math.min(packPrice(pack, priceTier, catalogue), packPrice(pack, priceTier, branch)) : Math.min(catalogue, branch);
    const price = Number(it.unitPrice);
    if (floor <= 0 && price <= 0) problems.push(`${b.title} (no price set)`);
    else if (mayGoBelow && price <= 0) problems.push(`${b.title} (enter a price)`);
    else if (!mayGoBelow && floor > 0 && price < floor - 0.01) problems.push(`${b.title} (minimum ${floor.toFixed(2)}${pack ? ` per ${it.unit}` : ''})`);
  }
  if (problems.length && mayGoBelow) return `These lines need a price: ${problems.join('; ')}.`;
  return problems.length ? `These lines are below the ${priceTier.toLowerCase()} price: ${problems.join('; ')}. Ask a manager.` : null;
}

export async function invoiceRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);
  // Each route is gated by capability (Administration → Permissions): cashiers see
  // customers and raise invoices by default; delivery, payments and customer edits
  // are manager defaults an admin can grant to a person.

  /**
   * The invoice a URL names: its link code (/invoices/XR56LK), or — so old links and
   * bookmarks keep working — its numeric id. Null when there is no such invoice.
   */
  async function invoiceIdFrom(param: string): Promise<number | null> {
    if (/^-?\d+$/.test(param)) {
      const n = Number(param);
      return Number.isSafeInteger(n) ? n : null;
    }
    if (!/^[A-Za-z0-9]{4,12}$/.test(param)) return null;
    const row = await app.prisma.invoice.findUnique({ where: { ref: param.toUpperCase() }, select: { id: true } });
    return row?.id ?? null;
  }

  async function branchCode(branchId: number | null): Promise<string> {
    if (branchId == null) return HEAD_OFFICE_CODE;
    const b = await app.prisma.branch.findUnique({ where: { id: branchId }, select: { code: true } });
    return b?.code ?? HEAD_OFFICE_CODE;
  }

  /**
   * Next invoice or delivery-note number: one company-wide series a year, INV-2026-0007,
   * so the number says nothing about which branch (or town) raised it. A branch laptop,
   * which may be working offline, keeps its branch code inside the number —
   * INV-2026-KAP-0007 — so what it mints can never collide with the main system's.
   * Numbers issued before this scheme (INV-LUA-0001) are left as they are.
   */
  /** Next number in the series for the year of `at` (the invoice date), so an old invoice keyed in now is INV-2025-…. */
  async function nextNumber(prefix: 'INV' | 'DLV', branchId: number | null, at: Date = new Date()): Promise<string> {
    const year = kenyaYear(at);
    await assertLaptopNumbering(app.prisma);
    const code = SYNC_ROLE === 'branch' ? `${year}-${LAPTOP_DOC_CODE ?? (await branchCode(branchId))}` : year;
    const stem = seriesStem(prefix, code);
    if (prefix === 'INV') {
      const rows = await app.prisma.invoice.findMany({ where: { number: { startsWith: stem } }, select: { number: true } });
      return nextInSeries(prefix, code, [...rows.map((r) => r.number), ...(await cloudSeriesFloor(app.prisma, stem))]);
    }
    // Delivery notes were DN-… until December 2026; DLV-… carries on the same count, so no
    // number is given twice (DN-2026-0006, then DLV-2026-0007).
    const oldStem = seriesStem('DN', code);
    const rows = await app.prisma.invoice.findMany({
      where: { OR: [{ deliveryNoteNo: { startsWith: stem } }, { deliveryNoteNo: { startsWith: oldStem } }] },
      select: { deliveryNoteNo: true },
    });
    const issued = [...rows.map((r) => r.deliveryNoteNo), ...(await cloudSeriesFloor(app.prisma, stem)), ...(await cloudSeriesFloor(app.prisma, oldStem))];
    return nextInSeries(prefix, code, issued.map((no) => (no?.startsWith(oldStem) ? stem + no.slice(oldStem.length) : no)));
  }

  const withItems = {
    customer: true,
    branch: { select: { id: true, name: true, location: true } },
    items: { orderBy: { sortOrder: 'asc' as const } },
  };

  /** Money received against each invoice (reversed payments excluded). */
  const paidByInvoice = async (ids: number[]): Promise<Map<number, number>> => {
    if (ids.length === 0) return new Map();
    const sums = await app.prisma.customerPayment.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, deletedAt: null },
      _sum: { amount: true },
    });
    return new Map(sums.map((r) => [r.invoiceId as number, round2(n(r._sum.amount))]));
  };

  /**
   * What is still owed on an invoice: nothing on a draft or a cancelled one, and nothing on
   * one marked paid (the old "Mark as paid" button settled invoices with no payment row).
   */
  const balanceOf = (inv: { status: string; total: unknown }, paid: number) =>
    inv.status === 'DRAFT' || inv.status === 'CANCELLED' || inv.status === 'PAID' ? 0 : Math.max(0, round2(n(inv.total) - paid));

  /** Where an invoice stands once a payment is reversed: back to unpaid if it no longer covers the total. */
  const unpaidStatus = (inv: { deliveredAt: Date | null; saleId: number | null }): InvoiceStatus =>
    (inv.deliveredAt || inv.saleId ? 'DELIVERED' : 'ISSUED') as InvoiceStatus;

  /* --------------------------------------------------------- customers */

  app.get('/customers', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req) => {
    const { q, archived } = req.query as { q?: string; archived?: string };
    const scope = archived === 'only' ? { NOT: { deletedAt: null } } : archived === 'all' ? {} : { deletedAt: null };
    return app.prisma.customer.findMany({
      where: { ...scope, ...(q ? { name: { contains: q } } : {}) },
      orderBy: { name: 'asc' },
      include: { _count: { select: { invoices: true } } },
      take: 500,
    });
  });

  /** Save a change to a customer and, on a laptop, queue it for the main system in the same step. */
  const saveCustomer = (before: Customer, data: Prisma.CustomerUpdateInput) =>
    app.prisma.$transaction(async (tx) => {
      const after = await tx.customer.update({ where: { id: before.id }, data });
      await queueCustomerEdit(tx, before, after);
      return after;
    });

  app.post('/customers', { preHandler: requireCapability('customer.manage') }, async (req, reply) => {
    const body = customerSchema.parse(req.body);
    const created = await app.prisma.$transaction(async (tx) => {
      const c = await tx.customer.create({
        data: {
          ...body,
          ref: newRef(),
          email: body.email || null,
          openingBalanceDate: body.openingBalanceDate ? new Date(body.openingBalanceDate) : null,
        },
      });
      await queueCustomer(tx, c);
      return c;
    });
    await auditRequest(app.prisma, req, {
      entity: 'customer', entityId: created.id, action: 'CREATE', details: { name: created.name, type: created.type },
    });
    return reply.code(201).send(created);
  });

  app.patch('/customers/:id', { preHandler: requireCapability('customer.manage') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customer.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Customer not found' });
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid customer id' });
    const body = customerUpdateSchema.parse(req.body);
    const before = await app.prisma.customer.findUnique({ where: { id } });
    if (!before) return reply.code(404).send({ error: 'Customer not found' });
    const updated = await saveCustomer(before, {
      ...body,
      ...(body.email !== undefined ? { email: body.email || null } : {}),
      ...(body.openingBalanceDate !== undefined
        ? { openingBalanceDate: body.openingBalanceDate ? new Date(body.openingBalanceDate) : null }
        : {}),
    });
    await auditRequest(app.prisma, req, {
      entity: 'customer', entityId: id, action: 'UPDATE',
      details: { name: before.name, changes: diff(before as unknown as Record<string, unknown>, body as Record<string, unknown>) },
    });
    return updated;
  });

  app.delete('/customers/:id', { preHandler: requireCapability('customer.manage') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customer.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Customer not found' });
    const cust = await app.prisma.customer.findUnique({ where: { id } });
    if (!cust) return reply.code(404).send({ error: 'Customer not found' });
    if (cust.deletedAt) return reply.code(409).send({ error: 'This customer is already archived.' });
    const archived = await saveCustomer(cust, { deletedAt: new Date(), active: false });
    await auditRequest(app.prisma, req, { entity: 'customer', entityId: id, action: 'ARCHIVE', details: { name: cust.name } });
    return archived;
  });

  app.post('/customers/:id/restore', { preHandler: requireCapability('customer.manage') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customer.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Customer not found' });
    const cust = await app.prisma.customer.findUnique({ where: { id } });
    if (!cust) return reply.code(404).send({ error: 'Customer not found' });
    if (!cust.deletedAt) return reply.code(409).send({ error: 'This customer is not archived.' });
    const restored = await saveCustomer(cust, { deletedAt: null, active: true });
    await auditRequest(app.prisma, req, { entity: 'customer', entityId: id, action: 'RESTORE', details: { name: cust.name } });
    return restored;
  });

  /* ---------------------------------------------------------- invoices */

  app.get('/', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req, reply) => {
    const { status, customerId, from, to, branchId } = req.query as {
      status?: string; customerId?: string; from?: string; to?: string; branchId?: string;
    };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    return app.prisma.invoice.findMany({
      where: {
        deletedAt: null,
        ...(scoped == null ? {} : { OR: [{ branchId: scoped }, { branchId: null }] }),
        ...(status ? { status: status as never } : {}),
        ...(customerId ? { customerId: Number(customerId) } : {}),
        issueDate: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined },
      },
      include: { customer: true, branch: { select: { name: true } }, _count: { select: { items: true } } },
      orderBy: { issueDate: 'desc' },
      take: 500,
    }).then(async (rows) => {
      const paid = await paidByInvoice(rows.map((r) => r.id));
      return rows.map((r) => ({ ...r, paid: paid.get(r.id) ?? 0, balance: balanceOf(r, paid.get(r.id) ?? 0) }));
    });
  });

  /**
   * What needs chasing, for the dashboard: money still owed on issued and delivered
   * invoices, those past their due date, and drafts left unissued for days.
   */
  app.get('/follow-up', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req, reply) => {
    const scoped = branchScope(req, reply, undefined);
    const branchWhere = scoped == null ? {} : { OR: [{ branchId: scoped }, { branchId: null }] };
    const DRAFT_DAYS = 3;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const [open, drafts] = await Promise.all([
      app.prisma.invoice.findMany({
        where: { deletedAt: null, status: { in: ['ISSUED', 'DELIVERED'] as InvoiceStatus[] }, ...branchWhere },
        select: { id: true, ref: true, number: true, status: true, total: true, dueDate: true, issueDate: true, customer: { select: { name: true } } },
        orderBy: { issueDate: 'asc' },
      }),
      app.prisma.invoice.findMany({
        where: { deletedAt: null, status: 'DRAFT' as InvoiceStatus, updatedAt: { lt: new Date(Date.now() - DRAFT_DAYS * 86_400_000) }, ...branchWhere },
        select: { id: true, ref: true, number: true, total: true, issueDate: true, updatedAt: true, customer: { select: { name: true } } },
        orderBy: { updatedAt: 'asc' },
      }),
    ]);
    const paid = await paidByInvoice(open.map((i) => i.id));
    const owing = open
      .map((i) => ({ id: i.id, ref: i.ref, number: i.number, customer: i.customer.name, dueDate: i.dueDate, issueDate: i.issueDate, total: n(i.total), balance: balanceOf(i, paid.get(i.id) ?? 0) }))
      .filter((i) => i.balance > 0);
    const overdue = owing.filter((i) => i.dueDate && i.dueDate < startOfToday);
    return {
      owed: round2(owing.reduce((s, i) => s + i.balance, 0)),
      owingCount: owing.length,
      overdueTotal: round2(overdue.reduce((s, i) => s + i.balance, 0)),
      overdue: overdue.slice(0, 8),
      overdueCount: overdue.length,
      draftDays: DRAFT_DAYS,
      oldDrafts: drafts.slice(0, 8).map((d) => ({ id: d.id, ref: d.ref, number: d.number, customer: d.customer.name, total: n(d.total), updatedAt: d.updatedAt })),
      oldDraftCount: drafts.length,
      oldDraftTotal: round2(drafts.reduce((s, d) => s + n(d.total), 0)),
    };
  });

  app.get('/:id', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid invoice id' });
    const inv = await app.prisma.invoice.findUnique({
      where: { id },
      include: {
        ...withItems,
        quotation: { select: { id: true, ref: true, number: true, deletedAt: true } },
        payments: { where: { deletedAt: null }, orderBy: { paidAt: 'asc' }, select: { id: true, amount: true, paidAt: true, method: true, reference: true, note: true } },
      },
    });
    if (!inv || inv.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    const paid = round2(inv.payments.reduce((s, p) => s + n(p.amount), 0));
    return { ...inv, paid, balance: balanceOf(inv, paid) };
  });

  app.post('/', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const body = invoiceSchema.parse(req.body);
    const mergedProblem = await mergedProductProblem(app.prisma, body.items.map((i) => i.bookId));
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });
    const customer = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
    if (!customer) return reply.code(400).send({ error: 'Choose a valid customer.' });

    // VAT settings default to the customer's, but the invoice can override them.
    const chargeVat = body.chargeVat ?? customer.chargeVat;
    const vatMode = asVatMode(body.vatMode ?? customer.vatMode);
    const items = await withPackSizes(app.prisma, body.items);
    const priced = priceLines(items, vatMode, chargeVat);
    // A manager raises documents for their own branch; only an admin picks another.
    const branchId = isAdmin(req) ? body.branchId ?? req.user.branchId ?? null : req.user.branchId ?? null;
    if (req.user.role === 'CASHIER') {
      const problem = await cashierPriceProblem(app.prisma, branchId, body.priceTier, items, await can(app.prisma, req.user, 'sale.belowPrice'));
      if (problem) return reply.code(400).send({ error: problem });
    }

    const issueDate = body.issueDate ? new Date(body.issueDate) : new Date();
    const created = await withFreshNumber(async () => app.prisma.invoice.create({
      data: {
        number: await nextNumber('INV', branchId, issueDate),
        ref: newRef(),
        customerId: body.customerId,
        branchId,
        priceTier: body.priceTier,
        chargeVat,
        vatMode,
        issueDate,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        deliveryNoteNo: body.deliveryNoteNo ?? null,
        notes: body.notes ?? null,
        subtotal: priced.subtotal,
        vatTotal: priced.vatTotal,
        total: priced.total,
        createdById: req.user.id,
        items: { create: priced.lines },
      },
      include: withItems,
    }));
    await queueInvoice(app.prisma, created.id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: created.id, branchId: created.branchId, action: 'CREATE',
      details: { number: created.number, customer: customer.name, total: priced.total, vat: priced.vatTotal, lines: priced.lines.length },
    });
    return reply.code(201).send(created);
  });

  app.patch('/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (refuseCopy(reply, id)) return reply;
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid invoice id' });
    const body = invoiceUpdateSchema.parse(req.body);
    const mergedProblem = await mergedProductProblem(app.prisma, (body.items ?? []).map((i) => i.bookId));
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });
    const before = await app.prisma.invoice.findUnique({ where: { id }, include: { items: { orderBy: { sortOrder: 'asc' } } } });
    if (!before || before.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, before.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    // A paid invoice is settled; a cancelled one is gone.
    if (before.status === 'PAID') return reply.code(409).send({ error: 'A paid invoice can no longer be edited.' });
    if (before.status === 'CANCELLED') return reply.code(409).send({ error: 'A cancelled invoice can no longer be edited.' });

    const items = body.items ? await withPackSizes(app.prisma, body.items, before.items) : undefined;

    // A delivered invoice stays open: customers keep collecting goods against it until
    // they pay. Whatever is added is booked out of stock on save, so editing one needs
    // the right to deliver, and what has already left the shelf is fixed.
    const delivered = before.status === 'DELIVERED';
    const done = deliveredByLine(before.status, before.items);
    if (delivered) {
      if (!(await can(app.prisma, req.user, 'invoice.deliver'))) {
        return reply.code(403).send({ error: 'Adding to a delivered invoice books goods out of stock. Ask someone who can confirm deliveries.' });
      }
      const changed = (k: string, now: unknown, was: unknown) => (now !== undefined && now !== was ? k : null);
      const locked = [
        changed('customer', body.customerId, before.customerId),
        isAdmin(req) ? changed('branch', body.branchId, before.branchId) : null,
        changed('price tier', body.priceTier, before.priceTier),
        changed('VAT setting', body.chargeVat, before.chargeVat),
        changed('VAT mode', body.vatMode, before.vatMode),
      ].filter(Boolean);
      if (locked.length) {
        return reply.code(409).send({ error: `Goods on this invoice have been delivered, so its ${locked.join(', ')} can no longer change.` });
      }
      if (items) {
        const sent = new Map(items.filter((i) => i.id != null).map((i) => [i.id!, i]));
        const problems: string[] = [];
        for (const old of before.items) {
          const out = done.get(old.id) ?? 0;
          if (out <= 0) continue;
          const now = sent.get(old.id);
          if (!now) problems.push(`${old.description} (already delivered — it cannot be removed)`);
          else if ((now.bookId ?? null) !== old.bookId) problems.push(`${old.description} (already delivered — the product cannot change)`);
          else if (now.packSize !== old.packSize || (old.packSize > 1 && !sameUnit(now.unit, old.unit))) problems.push(`${old.description} (already delivered by the ${old.unit} — add a new line for another unit)`);
          else if (now.quantity + 0.001 < out) problems.push(`${old.description} (${out} already delivered — the quantity cannot go below that)`);
          else if (Math.abs(now.unitPrice - n(old.unitPrice)) > 0.001 || Math.abs((before.chargeVat ? now.vatRate : 0) - n(old.vatRate)) > 0.001) {
            problems.push(`${old.description} (already delivered at ${n(old.unitPrice).toFixed(2)} — add a new line for a different price)`);
          }
        }
        if (problems.length) return reply.code(409).send({ error: `These lines cannot change: ${problems.join('; ')}.` });
      }
    }

    // Changing the lines or the tier must not take a cashier's invoice below the set price.
    if (req.user.role === 'CASHIER' && (body.items || body.priceTier)) {
      const sameTerms = (body.priceTier ?? before.priceTier) === before.priceTier && (body.customerId ?? before.customerId) === before.customerId;
      const lines = linesToPriceCheck(items ?? before.items, before.items, sameTerms);
      const problem = await cashierPriceProblem(app.prisma, before.branchId, body.priceTier ?? before.priceTier, lines, await can(app.prisma, req.user, 'sale.belowPrice'));
      if (problem) return reply.code(400).send({ error: problem });
    }

    const branchId = before.branchId ?? req.user.branchId ?? null;
    if (delivered && body.items && branchId == null) return reply.code(400).send({ error: 'Set a branch on the invoice before adding goods.' });

    // Re-price whenever the lines or the VAT settings change.
    const chargeVat = body.chargeVat ?? before.chargeVat;
    const vatMode = asVatMode(body.vatMode ?? before.vatMode);
    const source: Array<LineInput & { id?: number }> | null =
      items ??
      (body.chargeVat !== undefined || body.vatMode !== undefined
        ? before.items.map((i) => ({
            id: i.id,
            bookId: i.bookId,
            description: i.description,
            unit: i.unit,
            packSize: i.packSize,
            quantity: n(i.quantity),
            unitPrice: n(i.unitPrice),
            vatRate: n(i.vatRate),
          }))
        : null);
    const priced = source ? priceLines(source, vatMode, chargeVat) : null;
    // A line keeps what has been delivered on it; a new line has delivered nothing yet.
    const ownIds = new Set(before.items.map((i) => i.id));
    const lineData = priced?.lines.map((l, i) => {
      const lineId = source![i].id;
      return { ...l, invoiceId: id, deliveredQty: lineId != null && ownIds.has(lineId) ? done.get(lineId) ?? 0 : 0 };
    });

    // A draft whose date moves into another year moves to that year's series (INV-2025-…).
    // Once issued the number is on paper, so it stays.
    const newIssueDate = body.issueDate !== undefined ? new Date(body.issueDate) : null;
    // Compared with the year in the number, so a draft keyed in before this rule (INV-2026-… dated
    // 2025) also moves on its next save. Older-style numbers (INV-LUA-0001) are left alone.
    const numberYear = /^INV-(\d{4})-/.exec(before.number)?.[1] ?? null;
    const renumber = before.status === 'DRAFT' && newIssueDate != null && numberYear != null && numberYear !== kenyaYear(newIssueDate);

    // The new number is worked out before the transaction opens: a laptop's SQLite has a single
    // connection, so reading outside the transaction from inside it would wait for itself.
    const save = (number?: string) => app.prisma.$transaction(async (tx) => {
      if (lineData) {
        await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
        if (lineData.length) await tx.invoiceItem.createMany({ data: lineData });
      }
      const updated = await tx.invoice.update({
        where: { id },
        data: {
          ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
          ...(body.branchId !== undefined && isAdmin(req) ? { branchId: body.branchId } : {}),
          ...(body.priceTier !== undefined ? { priceTier: body.priceTier } : {}),
          ...(body.chargeVat !== undefined ? { chargeVat } : {}),
          ...(body.vatMode !== undefined ? { vatMode } : {}),
          ...(newIssueDate ? { issueDate: newIssueDate } : {}),
          ...(number ? { number } : {}),
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate ? new Date(body.dueDate) : null } : {}),
          ...(body.deliveryNoteNo !== undefined ? { deliveryNoteNo: body.deliveryNoteNo } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.receivedBy !== undefined ? { receivedBy: body.receivedBy } : {}),
          ...(body.receivedIdNo !== undefined ? { receivedIdNo: body.receivedIdNo } : {}),
          ...(body.receivedDesignation !== undefined ? { receivedDesignation: body.receivedDesignation } : {}),
          ...(priced ? { subtotal: priced.subtotal, vatTotal: priced.vatTotal, total: priced.total } : {}),
        },
      });
      // On a delivered invoice, what was just added leaves the shelf now.
      const saleId = delivered && lineData ? await bookOutPending(tx, updated, branchId!, req.user.id) : null;
      if (saleId != null && updated.saleId == null) await tx.invoice.update({ where: { id }, data: { saleId } });
      await queueInvoice(tx, id);
      const full = await tx.invoice.findUniqueOrThrow({ where: { id }, include: withItems });
      return { invoice: full, saleId };
    });
    const outcome = await (renumber ? withFreshNumber(async () => save(await nextNumber('INV', branchId, newIssueDate!))) : save()).catch((e) => {
      if (e instanceof DeliveryStockError) return e;
      if (isNumberClash(e)) {
        const target = String((e as { meta?: { target?: unknown } }).meta?.target ?? '');
        // A delivery-note number typed by hand that another invoice already has.
        if (target.includes('deliveryNoteNo')) return new DeliveryStockError('That delivery note number is already used on another invoice.');
        return new DeliveryStockError('Another invoice took that number at the same moment. Save again.');
      }
      throw e;
    });
    if (outcome instanceof DeliveryStockError) {
      const clash = outcome.message.startsWith('That delivery note') || outcome.message.startsWith('Another invoice took');
      return reply.code(clash ? 409 : 400).send({ error: outcome.message });
    }

    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: id, branchId: outcome.invoice.branchId, action: 'UPDATE',
      details: {
        number: outcome.invoice.number,
        ...(outcome.invoice.number !== before.number ? { renumberedFrom: before.number } : {}),
        total: n(outcome.invoice.total),
        ...(delivered ? { totalBefore: n(before.total), addedAfterDelivery: outcome.saleId != null, saleId: outcome.saleId } : {}),
      },
    });
    return outcome.invoice;
  });

  app.delete('/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (refuseCopy(reply, id)) return reply;
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid invoice id' });
    const inv = await app.prisma.invoice.findUnique({ where: { id } });
    if (!inv || inv.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    if (inv.status === 'DELIVERED' || inv.status === 'PAID') {
      return reply.code(409).send({ error: 'A delivered or paid invoice cannot be deleted. Cancel it instead.' });
    }
    // An issued invoice is a debt the customer has been told about; cancelling it is
    // a manager's decision. A draft can be thrown away by whoever can raise invoices.
    if (inv.status !== 'DRAFT' && req.user.role === 'CASHIER') {
      return reply.code(403).send({ error: 'Only a manager can cancel an issued invoice.' });
    }
    await app.prisma.invoice.update({ where: { id }, data: { deletedAt: new Date(), status: 'CANCELLED' } });
    await queueInvoice(app.prisma, id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: id, branchId: inv.branchId, action: 'CANCEL', details: { number: inv.number },
    });
    return { ok: true };
  });

  /**
   * Turn a website request into a draft invoice. The customer is an existing one, or
   * (with permission to add customers) a new one made from the request's details.
   * Lines take the school price for the branch, falling back to the catalogue; a
   * product with no selling price yet comes in at 0 and must be priced before issuing.
   */
  app.post('/from-request/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customerRequest.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Request not found' });
    const body = z.object({
      customerId: z.number().int().optional(),
      createCustomer: z.boolean().optional(),
      branchId: z.number().int().nullable().optional(),
      priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).default('SCHOOL'),
    }).parse(req.body ?? {});
    const request = await app.prisma.customerRequest.findUnique({ where: { id }, include: { items: true } });
    if (!request) return reply.code(404).send({ error: 'Request not found' });
    if (request.status === 'INVOICED' && request.invoiceId) return reply.code(409).send({ error: 'This request already has an invoice.' });

    let customer;
    if (body.customerId) {
      customer = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
      if (!customer || customer.deletedAt) return reply.code(400).send({ error: 'Choose a valid customer.' });
    } else if (body.createCustomer) {
      if (!(await can(app.prisma, req.user, 'customer.manage'))) {
        return reply.code(403).send({ error: 'You do not have permission to add customers. Choose an existing customer.' });
      }
      customer = await app.prisma.customer.create({
        data: {
          ref: newRef(),
          name: request.organisation || request.name,
          type: request.organisation ? 'SCHOOL' : 'INDIVIDUAL',
          contactPerson: request.name,
          phone: request.phone,
          email: request.email,
          address: request.location,
          notes: `From website request ${request.number}`,
        },
      });
      await queueCustomer(app.prisma, customer);
      await auditRequest(app.prisma, req, {
        entity: 'customer', entityId: customer.id, action: 'CREATE', details: { name: customer.name, fromRequest: request.number },
      });
    } else {
      return reply.code(400).send({ error: 'Choose the customer to invoice, or create one from the request.' });
    }

    const branchId = isAdmin(req) ? body.branchId ?? req.user.branchId ?? null : req.user.branchId ?? null;
    const ids = request.items.map((i) => i.bookId);
    const [books, shelf] = await Promise.all([
      app.prisma.book.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, unit: true, vatRate: true, unitPrice: true, priceWholesale: true, priceSchool: true } }),
      branchId == null ? Promise.resolve([]) : app.prisma.stock.findMany({ where: { branchId, bookId: { in: ids } }, select: { bookId: true, price: true, priceWholesale: true, priceSchool: true } }),
    ]);
    const bookById = new Map(books.map((b) => [b.id, b]));
    const shelfById = new Map(shelf.map((x) => [x.bookId, x]));
    const tier = body.priceTier;
    const priceOf = (bookId: number) => {
      const b = bookById.get(bookId)!;
      const sh = shelfById.get(bookId);
      const retail = Number(sh?.price ?? b.unitPrice);
      if (tier === 'WHOLESALE') return Number(sh?.priceWholesale ?? b.priceWholesale ?? retail);
      if (tier === 'SCHOOL') return Number(sh?.priceSchool ?? b.priceSchool ?? retail);
      return retail;
    };
    const lines = request.items.map((i) => {
      const b = bookById.get(i.bookId)!;
      return { bookId: i.bookId, description: b.title, unit: b.unit || 'Piece', packSize: 1, quantity: i.quantity, unitPrice: priceOf(i.bookId), vatRate: Number(b.vatRate) };
    });
    const unpriced = lines.filter((l) => l.unitPrice <= 0).map((l) => l.description);
    const chargeVat = customer.chargeVat;
    const vatMode = asVatMode(customer.vatMode);
    const priced = priceLines(lines, vatMode, chargeVat);

    const created = await withFreshNumber(() => app.prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.create({
        data: {
          number: await nextNumber('INV', branchId),
          ref: newRef(),
          customerId: customer.id,
          branchId,
          priceTier: tier,
          chargeVat,
          vatMode,
          notes: [
            `Website request ${request.number} — deliver to: ${request.location}`,
            request.preferredBranch ? `Preferred branch: ${request.preferredBranch}` : null,
            request.listText ? `Requested list:\n${request.listText}` : null,
            request.note ? `Customer note: ${request.note}` : null,
          ].filter(Boolean).join('\n'),
          subtotal: priced.subtotal,
          vatTotal: priced.vatTotal,
          total: priced.total,
          createdById: req.user.id,
          items: { create: priced.lines },
        },
        include: withItems,
      });
      // Claimed in the same transaction, so two people cannot invoice one request twice.
      const { count } = await tx.customerRequest.updateMany({
        where: { id, OR: [{ invoiceId: null }, { status: { not: 'INVOICED' } }] },
        data: { status: 'INVOICED', invoiceId: inv.id, handledById: req.user.id },
      });
      if (count === 0) throw Object.assign(new Error('This request already has an invoice.'), { statusCode: 409 });
      return inv;
    }));
    await queueInvoice(app.prisma, created.id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: created.id, branchId: created.branchId, action: 'CREATE',
      details: { number: created.number, customer: customer.name, fromRequest: request.number, lines: lines.length, unpriced: unpriced.length },
    });
    return reply.code(201).send({ invoice: created, unpriced });
  });

  /**
   * Make a draft invoice from a quotation: same customer, branch, price tier, VAT and lines, at
   * the prices quoted (not today's). The quotation is marked accepted and the invoice names it.
   * A quotation that already has an invoice (not cancelled) gets that one back, not a second.
   */
  app.post('/from-quotation/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const param = (req.params as { id: string }).id;
    const id = await idFromParam(param, (ref) => app.prisma.quotation.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Quotation not found' });
    if (refuseCopy(reply, id)) return reply;
    const q = await app.prisma.quotation.findUnique({ where: { id }, include: { customer: true, items: { orderBy: { sortOrder: 'asc' } } } });
    if (!q || q.deletedAt || !ownsBranchRecord(req, q.branchId)) return reply.code(404).send({ error: 'Quotation not found' });

    const already = await app.prisma.invoice.findFirst({ where: { quotationId: id, deletedAt: null }, select: { id: true, ref: true, number: true } });
    if (already) return reply.code(200).send({ invoice: already, existing: true, changed: [] });

    if (q.status === 'DECLINED') return reply.code(409).send({ error: 'This quotation was declined. Change its status first if the customer has now accepted it.' });
    if (q.items.length === 0) return reply.code(400).send({ error: 'This quotation has no items to invoice.' });
    if (q.customer.deletedAt) return reply.code(400).send({ error: 'This quotation\'s customer has been removed. Make the invoice for a current customer instead.' });
    const ids = [...new Set(q.items.map((i) => i.bookId).filter((x): x is number => x != null))];
    if (ids.length) {
      const live = await app.prisma.book.count({ where: { id: { in: ids }, deletedAt: null } });
      if (live !== ids.length) return reply.code(400).send({ error: 'A product on this quotation is no longer in the catalogue. Edit the quotation, pick it again, then make the invoice.' });
      const merged = await mergedProductProblem(app.prisma, ids);
      if (merged) return reply.code(400).send({ error: merged });
    }

    // The quoted prices stand. Lines whose price for this tier has changed since are listed for the user to check.
    const [books, shelf] = await Promise.all([
      app.prisma.book.findMany({ where: { id: { in: ids } }, select: { id: true, unitPrice: true, priceWholesale: true, priceSchool: true } }),
      q.branchId == null ? Promise.resolve([]) : app.prisma.stock.findMany({ where: { branchId: q.branchId, bookId: { in: ids } }, select: { bookId: true, price: true, priceWholesale: true, priceSchool: true } }),
    ]);
    const bookById = new Map(books.map((b) => [b.id, b]));
    const shelfById = new Map(shelf.map((x) => [x.bookId, x]));
    const priceNow = (bookId: number) => {
      const b = bookById.get(bookId);
      if (!b) return null;
      const sh = shelfById.get(bookId);
      const retail = Number(sh?.price ?? b.unitPrice);
      if (q.priceTier === 'WHOLESALE') return Number(sh?.priceWholesale ?? b.priceWholesale ?? retail);
      if (q.priceTier === 'SCHOOL') return Number(sh?.priceSchool ?? b.priceSchool ?? retail);
      return retail;
    };
    const changed = q.items
      .filter((i) => i.bookId != null && i.packSize === 1)
      .filter((i) => { const now = priceNow(i.bookId!); return now != null && Math.abs(now - n(i.unitPrice)) >= 0.005; })
      .map((i) => `${i.description} (quoted ${n(i.unitPrice).toFixed(2)}, now ${priceNow(i.bookId!)!.toFixed(2)})`);

    const lines = q.items.map((i) => ({
      bookId: i.bookId, description: i.description, unit: i.unit, packSize: i.packSize,
      quantity: n(i.quantity), unitPrice: n(i.unitPrice), vatRate: n(i.vatRate),
    }));
    const vatMode = asVatMode(q.vatMode);
    const priced = priceLines(lines, vatMode, q.chargeVat);

    const created = await withFreshNumber(() => app.prisma.$transaction(async (tx) => {
      // Checked again inside, so two quick presses cannot make two invoices.
      const twin = await tx.invoice.findFirst({ where: { quotationId: id, deletedAt: null }, select: { id: true } });
      if (twin) throw Object.assign(new Error('This quotation already has an invoice. Open it from the quotation.'), { statusCode: 409 });
      const inv = await tx.invoice.create({
        data: {
          number: await nextNumber('INV', q.branchId),
          ref: newRef(),
          customerId: q.customerId,
          branchId: q.branchId,
          priceTier: q.priceTier,
          chargeVat: q.chargeVat,
          vatMode,
          quotationId: id,
          notes: [`From quotation ${q.number}`, q.notes].filter(Boolean).join('\n'),
          subtotal: priced.subtotal,
          vatTotal: priced.vatTotal,
          total: priced.total,
          createdById: req.user.id,
          items: { create: priced.lines },
        },
        include: withItems,
      });
      if (q.status !== 'ACCEPTED') await tx.quotation.update({ where: { id }, data: { status: 'ACCEPTED' } });
      return inv;
    }));
    // The quotation first, so the main system has it when the invoice naming it arrives.
    await queueQuotation(app.prisma, id);
    await queueInvoice(app.prisma, created.id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: created.id, branchId: created.branchId, action: 'CREATE',
      details: { number: created.number, customer: q.customer.name, fromQuotation: q.number, lines: lines.length, total: n(created.total), pricesChangedSince: changed.length },
    });
    if (q.status !== 'ACCEPTED') {
      await auditRequest(app.prisma, req, {
        entity: 'quotation', entityId: id, branchId: q.branchId, action: 'UPDATE',
        details: { number: q.number, status: { from: q.status, to: 'ACCEPTED' }, invoice: created.number },
      });
    }
    return reply.code(201).send({ invoice: created, existing: false, changed });
  });

  /** Issue the invoice — it stops being a draft and gets a delivery note number. */
  app.post('/:id/issue', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (refuseCopy(reply, id)) return reply;
    const inv = await app.prisma.invoice.findUnique({ where: { id }, include: { items: true } });
    if (!inv || inv.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    if (inv.status !== 'DRAFT') return reply.code(409).send({ error: 'Only a draft invoice can be issued.' });
    if (inv.items.length === 0) return reply.code(400).send({ error: 'Add at least one item before issuing.' });
    const free = inv.items.filter((i) => i.bookId != null && Number(i.unitPrice) <= 0).map((i) => i.description);
    if (free.length) return reply.code(400).send({ error: `Set a price before issuing: ${free.join('; ')}.` });

    const updated = await withFreshNumber(async () => app.prisma.invoice.update({
      where: { id },
      data: { status: 'ISSUED', deliveryNoteNo: inv.deliveryNoteNo ?? (await nextNumber('DLV', inv.branchId, inv.issueDate)) },
      include: withItems,
    }));
    await queueInvoice(app.prisma, id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: id, branchId: inv.branchId, action: 'ISSUE',
      details: { number: inv.number, deliveryNote: updated.deliveryNoteNo, total: n(inv.total) },
    });
    return updated;
  });

  /**
   * Confirm delivery. Catalogue lines are booked out as a real sale so stock,
   * COGS and revenue all flow through the normal reporting.
   */
  app.post('/:id/deliver', { preHandler: requireCapability('invoice.deliver') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (refuseCopy(reply, id)) return reply;
    const body = z.object({
      receivedBy: z.string().max(120).optional(),
      receivedIdNo: z.string().max(60).optional(),
      receivedDesignation: z.string().max(120).optional(),
    }).parse(req.body ?? {});

    const inv = await app.prisma.invoice.findUnique({ where: { id }, include: { items: true } });
    if (!inv || inv.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    if (inv.status === 'DELIVERED' || inv.status === 'PAID') return reply.code(409).send({ error: 'This invoice has already been delivered.' });
    if (inv.status === 'CANCELLED') return reply.code(409).send({ error: 'This invoice was cancelled.' });

    const branchId = inv.branchId ?? req.user.branchId;
    if (branchId == null) return reply.code(400).send({ error: 'Set a branch on the invoice before delivering.' });

    const result = await app.prisma.$transaction(async (tx) => {
      // Claim the delivery first, so a double click cannot book the goods out twice.
      const { count } = await tx.invoice.updateMany({
        where: { id, status: { notIn: ['DELIVERED', 'PAID', 'CANCELLED'] } },
        data: { status: 'DELIVERED' },
      });
      if (count === 0) return null;
      const saleId = await bookOutPending(tx, inv, branchId, req.user.id);
      const delivered = await tx.invoice.update({
        where: { id },
        data: {
          status: 'DELIVERED',
          deliveredAt: new Date(),
          saleId,
          branchId,
          deliveryNoteNo: inv.deliveryNoteNo ?? undefined,
          receivedBy: body.receivedBy ?? inv.receivedBy,
          receivedIdNo: body.receivedIdNo ?? inv.receivedIdNo,
          receivedDesignation: body.receivedDesignation ?? inv.receivedDesignation,
        },
        include: withItems,
      });
      await queueInvoice(tx, id);
      return delivered;
    }).catch((e) => {
      if (e instanceof DeliveryStockError) return e;
      throw e;
    });
    if (result instanceof DeliveryStockError) return reply.code(400).send({ error: result.message });
    if (!result) return reply.code(409).send({ error: 'This invoice has already been delivered.' });

    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: id, branchId, action: 'DELIVER',
      details: { number: inv.number, total: n(inv.total), receivedBy: body.receivedBy ?? null, saleId: result.saleId },
    });
    // Paid in advance: delivery completes it.
    const paidSoFar = (await paidByInvoice([id])).get(id) ?? 0;
    if (paidSoFar > 0 && paidSoFar + 0.01 >= n(result.total)) {
      await app.prisma.invoice.update({ where: { id }, data: { status: 'PAID' } });
      await queueInvoice(app.prisma, id);
      return { ...result, status: 'PAID' };
    }
    return result;
  });

  app.post('/:id/paid', { preHandler: requireCapability('payment.record') }, async (req, reply) => {
    const id = await invoiceIdFrom((req.params as { id: string }).id);
    if (id == null) return reply.code(404).send({ error: 'Invoice not found' });
    if (refuseCopy(reply, id)) return reply;
    const inv = await app.prisma.invoice.findUnique({ where: { id } });
    if (!inv || inv.deletedAt) return reply.code(404).send({ error: 'Invoice not found' });
    if (!ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
    if (inv.status === 'PAID') return reply.code(409).send({ error: 'This invoice is already marked paid.' });
    const updated = await app.prisma.invoice.update({ where: { id }, data: { status: 'PAID' }, include: withItems });
    await queueInvoice(app.prisma, id);
    await auditRequest(app.prisma, req, {
      entity: 'invoice', entityId: id, branchId: inv.branchId, action: 'MARK_PAID',
      details: { number: inv.number, total: n(inv.total) },
    });
    return updated;
  });

  /* ---------------------------------------------------------- payments */

  const paymentSchema = z.object({
    customerId: z.number().int(),
    invoiceId: z.number().int().nullable().optional(),
    amount: z.number().positive(),
    paidAt: z.string().optional(),
    method: z.enum(['CASH', 'MPESA', 'BANK_TRANSFER', 'CHEQUE', 'CARD']).default('BANK_TRANSFER'),
    reference: z.string().max(60).nullable().optional(),
    note: z.string().max(190).nullable().optional(),
  });

  app.get('/payments', { preHandler: requireCapability('customer.view') }, async (req) => {
    const { customerId, from, to } = req.query as { customerId?: string; from?: string; to?: string };
    return app.prisma.customerPayment.findMany({
      where: {
        deletedAt: null,
        customerId: customerId ? Number(customerId) : undefined,
        paidAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined },
      },
      include: { customer: { select: { name: true } }, invoice: { select: { number: true } } },
      orderBy: { paidAt: 'desc' },
      take: 500,
    });
  });

  app.post('/payments', { preHandler: requireCapability('payment.record') }, async (req, reply) => {
    const body = paymentSchema.parse(req.body);
    if (refuseCopy(reply, body.invoiceId)) return reply;
    const customer = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
    if (!customer) return reply.code(400).send({ error: 'Choose a valid customer.' });
    // A payment against an invoice must belong to that invoice's customer and branch, and
    // cannot pay more than is left on it (an overpayment goes on the account, unlinked).
    if (body.invoiceId) {
      const inv = await app.prisma.invoice.findUnique({ where: { id: body.invoiceId }, select: { id: true, number: true, customerId: true, branchId: true, status: true, total: true, deletedAt: true } });
      if (!inv || inv.deletedAt || !ownsBranchRecord(req, inv.branchId)) return reply.code(404).send({ error: 'Invoice not found' });
      if (inv.customerId !== body.customerId) return reply.code(400).send({ error: `Invoice ${inv.number} belongs to another customer.` });
      if (inv.status === 'DRAFT' || inv.status === 'CANCELLED') {
        return reply.code(409).send({ error: `Invoice ${inv.number} is ${inv.status.toLowerCase()}; issue it before taking payment.` });
      }
      if (inv.status === 'PAID') {
        return reply.code(409).send({ error: `Invoice ${inv.number} is already paid. Record this on the customer's account instead.` });
      }
      const left = balanceOf(inv, (await paidByInvoice([inv.id])).get(inv.id) ?? 0);
      if (body.amount > left + 0.01) {
        return reply.code(400).send({
          error: left <= 0
            ? `Invoice ${inv.number} is already paid in full. Record this on the customer's account instead.`
            : `Only ${left.toFixed(2)} is left on invoice ${inv.number}. Record the extra on the customer's account.`,
        });
      }
    }

    const created = await app.prisma.customerPayment.create({
      data: {
        customerId: body.customerId,
        invoiceId: body.invoiceId ?? null,
        amount: body.amount,
        paidAt: body.paidAt ? new Date(body.paidAt) : new Date(),
        method: body.method,
        reference: body.reference ?? null,
        note: body.note ?? null,
        createdById: req.user.id,
      },
    });
    await queueCustomerPayment(app.prisma, created.id);

    // Settle the invoice automatically once it is fully covered.
    if (body.invoiceId) {
      const inv = await app.prisma.invoice.findUnique({ where: { id: body.invoiceId }, include: { payments: true } });
      // Only a delivered invoice becomes PAID: one paid in advance stays ISSUED so it can still
      // be delivered (delivery refuses a PAID invoice), and delivery settles it afterwards.
      if (inv && inv.status === 'DELIVERED') {
        const paid = inv.payments.filter((p) => !p.deletedAt).reduce((s, p) => s + n(p.amount), 0);
        if (paid + 0.01 >= n(inv.total)) {
          await app.prisma.invoice.update({ where: { id: inv.id }, data: { status: 'PAID' } });
          await queueInvoice(app.prisma, inv.id);
        }
      }
    }

    await auditRequest(app.prisma, req, {
      entity: 'customer.payment', entityId: created.id, action: 'CREATE',
      details: { customer: customer.name, amount: body.amount, method: body.method, reference: body.reference ?? null },
    });
    return reply.code(201).send(created);
  });

  app.delete('/payments/:id', { preHandler: requireRole('ADMIN') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (refuseCopy(reply, id)) return reply;
    const pay = await app.prisma.customerPayment.findUnique({ where: { id } });
    if (!pay || pay.deletedAt) return reply.code(404).send({ error: 'Payment not found' });
    await app.prisma.customerPayment.update({ where: { id }, data: { deletedAt: new Date() } });
    await queueCustomerPayment(app.prisma, id);
    if (pay.invoiceId) {
      // An invoice settled by this payment is owed again once it is reversed.
      const inv = await app.prisma.invoice.findUnique({ where: { id: pay.invoiceId }, select: { id: true, status: true, total: true, deliveredAt: true, saleId: true } });
      if (inv?.status === 'PAID') {
        const paid = (await paidByInvoice([inv.id])).get(inv.id) ?? 0;
        if (paid + 0.01 < n(inv.total)) await app.prisma.invoice.update({ where: { id: inv.id }, data: { status: unpaidStatus(inv) } });
      }
      await queueInvoice(app.prisma, pay.invoiceId);
    }
    await auditRequest(app.prisma, req, {
      entity: 'customer.payment', entityId: id, action: 'REVERSE', details: { amount: n(pay.amount) },
    });
    return { ok: true };
  });

  /* --------------------------------------------------------- statement */

  /**
   * Customer statement over a period: brought-forward balance, every invoice and
   * receipt with a running balance, and the outstanding amount split into
   * ageing buckets.
   */
  app.get('/customers/:id/statement', { preHandler: requireCapability('customer.view') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customer.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Customer not found' });
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid customer id' });
    const { from, to } = req.query as { from?: string; to?: string };

    const customer = await app.prisma.customer.findUnique({ where: { id } });
    if (!customer) return reply.code(404).send({ error: 'Customer not found' });

    const start = from ? new Date(from) : new Date(new Date().getFullYear(), 0, 1);
    const end = to ? new Date(to) : new Date();

    // Drafts and cancelled invoices are not debts.
    const billableStatuses: InvoiceStatus[] = ['ISSUED', 'DELIVERED', 'PAID'];
    const billable = { customerId: id, deletedAt: null, status: { in: billableStatuses } };
    const [invoicesBefore, paymentsBefore, invoices, payments] = await Promise.all([
      app.prisma.invoice.findMany({ where: { ...billable, issueDate: { lt: start } }, select: { total: true } }),
      app.prisma.customerPayment.findMany({ where: { customerId: id, deletedAt: null, paidAt: { lt: start } }, select: { amount: true } }),
      app.prisma.invoice.findMany({
        where: { ...billable, issueDate: { gte: start, lte: end } },
        select: { id: true, number: true, issueDate: true, dueDate: true, total: true, status: true },
        orderBy: { issueDate: 'asc' },
      }),
      app.prisma.customerPayment.findMany({
        where: { customerId: id, deletedAt: null, paidAt: { gte: start, lte: end } },
        select: { id: true, amount: true, paidAt: true, method: true, reference: true, invoice: { select: { number: true } } },
        orderBy: { paidAt: 'asc' },
      }),
    ]);

    const openingBalance = round2(
      n(customer.openingBalance) +
        invoicesBefore.reduce((s, i) => s + n(i.total), 0) -
        paymentsBefore.reduce((s, p) => s + n(p.amount), 0),
    );

    type Row = { date: Date; kind: 'INVOICE' | 'PAYMENT'; label: string; amount: number; balance: number };
    const rows: Row[] = [
      ...invoices.map((i) => ({ date: i.issueDate, kind: 'INVOICE' as const, label: `INV #${i.number}`, amount: n(i.total), balance: 0 })),
      ...payments.map((p) => ({
        date: p.paidAt,
        kind: 'PAYMENT' as const,
        label: `PMT${p.reference ? ` #${p.reference}` : ''}${p.invoice ? ` (${p.invoice.number})` : ''}`,
        amount: -n(p.amount),
        balance: 0,
      })),
    ].sort((a, b) => a.date.getTime() - b.date.getTime());

    let running = openingBalance;
    for (const r of rows) {
      running = round2(running + r.amount);
      r.balance = running;
    }
    const closingBalance = running;

    // Age what is still outstanding by how long each invoice has been due.
    const allOpen = await app.prisma.invoice.findMany({
      where: { ...billable, NOT: { status: 'PAID' } },
      select: { id: true, number: true, issueDate: true, dueDate: true, total: true, payments: { where: { deletedAt: null }, select: { amount: true } } },
    });
    const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0 };
    const today = new Date();
    for (const inv of allOpen) {
      const outstanding = round2(n(inv.total) - inv.payments.reduce((s, p) => s + n(p.amount), 0));
      if (outstanding <= 0) continue;
      const due = inv.dueDate ?? new Date(inv.issueDate.getTime() + customer.paymentTermsDays * 864e5);
      const overdue = Math.floor((today.getTime() - due.getTime()) / 864e5);
      if (overdue <= 0) buckets.current += outstanding;
      else if (overdue <= 30) buckets.d1_30 += outstanding;
      else if (overdue <= 60) buckets.d31_60 += outstanding;
      else if (overdue <= 90) buckets.d61_90 += outstanding;
      else buckets.over90 += outstanding;
    }

    return {
      customer,
      period: { from: start.toISOString(), to: end.toISOString() },
      openingBalance,
      closingBalance,
      amountDue: round2(Object.values(buckets).reduce((s, v) => s + v, 0)),
      ageing: {
        current: round2(buckets.current),
        d1_30: round2(buckets.d1_30),
        d31_60: round2(buckets.d31_60),
        d61_90: round2(buckets.d61_90),
        over90: round2(buckets.over90),
      },
      rows: rows.map((r) => ({ date: r.date.toISOString(), kind: r.kind, label: r.label, amount: r.amount, balance: r.balance })),
      totals: {
        invoiced: round2(invoices.reduce((s, i) => s + n(i.total), 0)),
        received: round2(payments.reduce((s, p) => s + n(p.amount), 0)),
      },
    };
  });

  /** Every credit customer with what they owe — the receivables list. */
  app.get('/customers/balances', { preHandler: requireCapability('customer.view') }, async () => {
    const customers = await app.prisma.customer.findMany({
      where: { deletedAt: null },
      include: {
        invoices: { where: { deletedAt: null, status: { in: ['ISSUED', 'DELIVERED', 'PAID'] as InvoiceStatus[] } }, select: { total: true } },
        payments: { where: { deletedAt: null }, select: { amount: true } },
      },
      orderBy: { name: 'asc' },
    });
    return customers.map((c) => {
      const invoiced = c.invoices.reduce((s, i) => s + n(i.total), 0);
      const received = c.payments.reduce((s, p) => s + n(p.amount), 0);
      return {
        id: c.id,
        ref: c.ref,
        name: c.name,
        type: c.type,
        phone: c.phone,
        contactPerson: c.contactPerson,
        invoices: c.invoices.length,
        invoiced: round2(invoiced),
        received: round2(received),
        balance: round2(n(c.openingBalance) + invoiced - received),
      };
    });
  });
}
