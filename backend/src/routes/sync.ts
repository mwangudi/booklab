import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authGuard, requireRole } from '../middleware/authGuard.js';
import { auditRequest, writeAudit } from '../lib/audit.js';
import { highestInSeries, isRef, newRef } from '../lib/docNumber.js';
import { kenyaYear, priceLines } from './invoices.js';
import { SYNC_ROLE } from '../lib/outbox.js';
import { BRANCH_HISTORY, HISTORY, historyPage, type HistoryEntity } from '../lib/historyFeed.js';
import { requestSync, syncStatus } from '../lib/syncStatus.js';
import { ingestCustomer, ingestCustomerEdit } from '../lib/customerSync.js';
import { PACK_FIELDS, round2 } from '../lib/packs.js';

/**
 * Sync engine (cloud master side).
 *   POST /token  (admin)  → mint a per-branch service token.
 *   POST /push   (branch) → ingest branch events (sale, stockMovement, expense) idempotently.
 *   GET  /pull   (branch) → master-data changes (branch, book, user) since a cursor.
 * Foreign keys travel as the related row's uuid and are resolved to local ids on ingest.
 */

type SyncClaims = { id: number; role: string; branchId: number | null; type?: string; jti?: string };

/**
 * A branch token is long-lived, so possession alone is not enough: the `jti` it
 * carries must still be an active `SyncToken`. That is what makes a lost laptop
 * revocable without rotating the server secret.
 */
async function syncGuard(this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
  try {
    await req.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
  const c = req.user as SyncClaims;
  if (c.type !== 'branch-sync') {
    // An admin token is only as good as the account behind it right now.
    const user = await this.prisma.user.findUnique({ where: { id: c.id }, select: { active: true, deletedAt: true, role: true } });
    if (!user?.active || user.deletedAt || user.role !== 'ADMIN') return reply.code(403).send({ error: 'Forbidden: sync access only' });
    return;
  }

  if (!c.jti) return reply.code(403).send({ error: 'This sync token predates revocation support. Issue a new one.' });
  const record = await this.prisma.syncToken.findUnique({ where: { jti: c.jti }, select: { id: true, active: true, branchId: true } });
  if (!record || !record.active) return reply.code(403).send({ error: 'This sync token has been revoked.' });
  if (record.branchId !== c.branchId) return reply.code(403).send({ error: 'Sync token does not match its branch.' });
  // A token reaches every branch only if it was issued as a head-office one: a branch
  // token can never be read as all-branch, even if its claims were somehow blank.
  if (record.branchId == null && (c as SyncClaims & { scope?: string }).scope !== 'all') {
    return reply.code(403).send({ error: 'Sync token does not match its branch.' });
  }
  await this.prisma.syncToken.update({ where: { id: record.id }, data: { lastUsedAt: new Date() } });
}

function tokenBranchId(req: FastifyRequest): number | null {
  const c = req.user as SyncClaims;
  return c.type === 'branch-sync' ? c.branchId : null;
}

const EVENT_ENTITIES = ['sale', 'saleVoid', 'salePayment', 'stockMovement', 'expense', 'invoice', 'quotation', 'goodsReceipt', 'customer', 'customerEdit', 'customerPayment', 'supplierPayment', 'auditLog'] as const;
const pushSchema = z.object({
  events: z
    .array(z.object({ entity: z.enum(EVENT_ENTITIES), uuid: z.string().min(1), op: z.enum(['upsert', 'delete']).default('upsert'), data: z.record(z.any()) }))
    .min(1)
    .max(1000),
});

type IngestResult = 'applied' | 'updated' | 'duplicate';

/**
 * The highest numbers the main system holds in a laptop's own series: its SYNC_DOC_CODE
 * (sent as ?code=) or, for a branch till, its branch code. Read-only counts.
 */
async function laptopSeries(prisma: FastifyInstance['prisma'], requested: string | undefined, tokenBranch: number | null): Promise<Record<string, number>> {
  let code = /^[A-Z]{2,6}$/.test(requested ?? '') ? requested! : null;
  if (!code && tokenBranch != null) code = (await prisma.branch.findUnique({ where: { id: tokenBranch }, select: { code: true } }))?.code ?? null;
  if (!code) return {};
  const year = kenyaYear();
  // Invoices and delivery notes carry the year of the invoice date, so an old invoice keyed in
  // on the laptop lands in an earlier year's series: report every year, not just this one.
  const [invoices, notes, quotes, receipts] = await Promise.all([
    prisma.invoice.findMany({ where: { number: { startsWith: 'INV-', contains: `-${code}-` } }, select: { number: true } }),
    prisma.invoice.findMany({ where: { OR: [{ deliveryNoteNo: { startsWith: 'DN-' } }, { deliveryNoteNo: { startsWith: 'DLV-' } }], deliveryNoteNo: { contains: `-${code}-` } }, select: { deliveryNoteNo: true } }),
    prisma.quotation.findMany({ where: { number: { startsWith: `QTN-${year}-${code}-` } }, select: { number: true } }),
    prisma.goodsReceipt.findMany({ where: { number: { startsWith: `GRN-${code}-` } }, select: { number: true } }),
  ]);
  const series: Record<string, number> = {
    [`INV-${year}-${code}-`]: 0,
    // Delivery notes: DLV-… now, carrying on the count of the older DN-… numbers.
    [`DLV-${year}-${code}-`]: 0,
    [`QTN-${year}-${code}-`]: highestInSeries(`QTN-${year}-${code}-`, quotes.map((r) => r.number)),
    [`GRN-${code}-`]: highestInSeries(`GRN-${code}-`, receipts.map((r) => r.number)),
  };
  const pattern = new RegExp(`^((?:INV|DN|DLV)-\\d{4}-${code}-)(\\d+)$`);
  for (const no of [...invoices.map((r) => r.number), ...notes.map((r) => r.deliveryNoteNo)]) {
    const m = no ? pattern.exec(no) : null;
    const stem = m?.[1].replace(/^DN-/, 'DLV-');
    if (m && stem) series[stem] = Math.max(series[stem] ?? 0, Number(m[2]));
  }
  // A laptop not yet updated still numbers delivery notes DN-…: give it the same floor.
  for (const [stem, max] of Object.entries(series)) if (stem.startsWith('DLV-')) series[stem.replace(/^DLV-/, 'DN-')] = max;
  return series;
}

/** Most rows of one type a single pull returns (see /pull). */
const PULL_CAP = 50_000;

export async function syncRoutes(app: FastifyInstance) {
  const guard = syncGuard.bind(app);

  // The Sync now button, on branch laptops only; anyone signed in there may press it. The
  // laptop's sync service does the work (see lib/syncStatus.ts).
  app.get('/status', { preHandler: authGuard }, async () => (SYNC_ROLE === 'branch' ? syncStatus(app.prisma) : { laptop: false }));
  app.post('/now', { preHandler: authGuard }, async (_req, reply) => {
    if (SYNC_ROLE !== 'branch') return reply.code(409).send({ error: 'This is the main system: there is nothing to sync.' });
    await requestSync(app.prisma);
    return { ok: true };
  });

  app.post('/token', { preHandler: [authGuard, requireRole('ADMIN')] }, async (req, reply) => {
    // branchId null issues a head-office token: the laptop syncs every branch's data.
    const body = z.object({ branchId: z.number().int().nullable(), label: z.string().trim().min(1).max(80).default('Branch laptop') }).parse(req.body);
    const found = body.branchId == null ? null : await app.prisma.branch.findUnique({ where: { id: body.branchId }, select: { id: true, name: true } });
    if (body.branchId != null && !found) return reply.code(404).send({ error: 'Branch not found' });
    const branch = found ?? { id: null, name: 'Head office (all branches)' };

    const jti = randomUUID();
    const record = await app.prisma.syncToken.create({
      data: { jti, branchId: branch.id, label: body.label, createdById: req.user.id },
    });
    const token = app.jwt.sign(
      { id: -1, role: 'SYNC', branchId: branch.id, type: 'branch-sync', ...(branch.id == null ? { scope: 'all' } : {}) } as unknown as { id: number; role: string; branchId: number | null },
      { expiresIn: '3650d', jti },
    );
    await auditRequest(app.prisma, req, {
      entity: 'syncToken', entityId: record.id, branchId: branch.id, action: 'ISSUE',
      details: { branch: branch.name, label: body.label },
    });
    return { id: record.id, branchId: branch.id, branchName: branch.name, label: record.label, token };
  });

  app.get('/tokens', { preHandler: [authGuard, requireRole('ADMIN')] }, async () =>
    app.prisma.syncToken.findMany({
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      include: { branch: { select: { name: true, code: true } } },
    }),
  );

  app.post('/tokens/:id/revoke', { preHandler: [authGuard, requireRole('ADMIN')] }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const before = await app.prisma.syncToken.findUnique({ where: { id }, include: { branch: { select: { name: true } } } });
    if (!before) return reply.code(404).send({ error: 'Sync token not found' });
    if (!before.active) return reply.code(409).send({ error: 'That token is already revoked.' });
    const updated = await app.prisma.syncToken.update({
      where: { id },
      data: { active: false, revokedAt: new Date(), revokedById: req.user.id },
    });
    await auditRequest(app.prisma, req, {
      entity: 'syncToken', entityId: id, branchId: before.branchId, action: 'REVOKE',
      details: { branch: before.branch?.name ?? 'Head office (all branches)', label: before.label },
    });
    return updated;
  });

  app.post('/push', { preHandler: guard }, async (req) => {
    const body = pushSchema.parse(req.body);
    const allowedBranch = tokenBranchId(req);
    const results: Array<{ uuid: string; status: IngestResult | 'error'; error?: string }> = [];
    for (const ev of body.events) {
      try {
        const status = await app.prisma.$transaction((tx) => ingestEvent(tx, ev.entity, ev.uuid, ev.data, allowedBranch));
        results.push({ uuid: ev.uuid, status });
      } catch (e) {
        results.push({ uuid: ev.uuid, status: 'error', error: (e as Error).message });
      }
    }
    return {
      received: body.events.length,
      applied: results.filter((r) => r.status === 'applied').length,
      updated: results.filter((r) => r.status === 'updated').length,
      duplicates: results.filter((r) => r.status === 'duplicate').length,
      errors: results.filter((r) => r.status === 'error').length,
      results,
    };
  });

  app.get('/pull', { preHandler: guard }, async (req) => {
    const { since, limit, code, allCustomers } = req.query as { since?: string; limit?: string; code?: string; allCustomers?: string };
    const sinceDate = since ? new Date(since) : undefined;
    // Everything changed since the laptop's last pull, in one response. It used to stop at
    // 500 rows a type while the laptop still moved its cursor past them, so a fresh laptop
    // (2,000+ products) never received most of the catalogue. The cap is now only a guard;
    // if any type reaches it the reply says so and the laptop keeps its old cursor.
    const take = Math.min(Number(limit) || PULL_CAP, PULL_CAP);
    const where = sinceDate ? { updatedAt: { gt: sinceDate } } : {};
    const serverTime = new Date().toISOString();
    const branchId = tokenBranchId(req);

    const [branches, books, users, stock, customers, suppliers, permissions, units, packs] = await Promise.all([
      app.prisma.branch.findMany({ where, take, orderBy: { updatedAt: 'asc' } }),
      app.prisma.book.findMany({ where, take, orderBy: { updatedAt: 'asc' } }),
      app.prisma.user.findMany({ where, take, orderBy: { updatedAt: 'asc' }, include: { branch: { select: { uuid: true } } } }),
      // Stock carries no `updatedAt` — it is derived from movements — so a branch
      // laptop gets a full snapshot of its own shelves, never another branch's, and
      // a head-office laptop gets every branch's.
      app.prisma.stock.findMany({
        where: branchId == null ? {} : { branchId },
        orderBy: { id: 'asc' },
        include: { branch: { select: { uuid: true } }, book: { select: { uuid: true } } },
      }),
      // Whole once, when a laptop first learns of their notes and opening balance dates.
      app.prisma.customer.findMany({ where: allCustomers === '1' ? {} : where, take, orderBy: { updatedAt: 'asc' } }),
      app.prisma.supplier.findMany({ where, take, orderBy: { updatedAt: 'asc' } }),
      // Permission exceptions for this branch's people, whole every time: the table is
      // tiny, and an expiry or a removal must reach the laptop as surely as a grant.
      app.prisma.userPermission.findMany({ where: branchId == null ? {} : { user: { branchId } }, include: { user: { select: { uuid: true } } } }),
      // Units of measure, whole every time: a short list, and a removal must reach the laptop too.
      app.prisma.unit.findMany({ orderBy: { id: 'asc' }, select: { name: true } }),
      app.prisma.productPack.findMany({ orderBy: { id: 'asc' }, select: { ...PACK_FIELDS, book: { select: { uuid: true } } } }),
    ]);

    const text = (v: unknown) => (v == null ? null : String(v));
    const complete = [branches, books, users, customers, suppliers].every((rows) => rows.length < take);
    const series = await laptopSeries(app.prisma, code, branchId);
    if (!complete) req.log.warn({ take }, 'sync pull hit its row cap; the laptop will not advance its cursor');

    return {
      serverTime,
      /** False when a type reached the cap: the laptop must not move its cursor to serverTime. */
      complete,
      /** Highest numbers already used in this laptop's own series, so a rebuilt laptop continues above them. */
      series,
      entities: {
        branch: branches.map((b) => ({ uuid: b.uuid, name: b.name, code: b.code, location: b.location, createdAt: b.createdAt, updatedAt: b.updatedAt, deletedAt: b.deletedAt })),
        book: books.map((b) => ({
          uuid: b.uuid, title: b.title, author: b.author, isbn: b.isbn, sku: b.sku, category: b.category,
          unit: b.unit, vatRate: String(b.vatRate),
          unitPrice: String(b.unitPrice),
          priceWholesale: b.priceWholesale == null ? null : String(b.priceWholesale),
          priceSchool: b.priceSchool == null ? null : String(b.priceSchool),
          costPrice: String(b.costPrice),
          createdAt: b.createdAt, updatedAt: b.updatedAt, deletedAt: b.deletedAt,
        })),
        user: users.map((u) => ({ uuid: u.uuid, email: u.email, username: u.username, name: u.name, role: u.role, active: u.active, passwordHash: u.passwordHash, branchUuid: u.branch?.uuid ?? null, createdAt: u.createdAt, updatedAt: u.updatedAt, deletedAt: u.deletedAt })),
        stock: stock.map((s) => ({
          branchUuid: s.branch.uuid, bookUuid: s.book.uuid, quantity: s.quantity,
          price: s.price == null ? null : String(s.price),
          priceWholesale: s.priceWholesale == null ? null : String(s.priceWholesale),
          priceSchool: s.priceSchool == null ? null : String(s.priceSchool),
          costPrice: s.costPrice == null ? null : String(s.costPrice),
        })),
        customer: customers.map((c) => ({
          uuid: c.uuid, ref: c.ref, name: c.name, type: c.type, contactPerson: c.contactPerson, phone: c.phone, email: c.email,
          address: c.address, kraPin: c.kraPin, paymentTermsDays: c.paymentTermsDays, openingBalance: String(c.openingBalance),
          chargeVat: c.chargeVat, vatMode: c.vatMode, notes: c.notes, openingBalanceDate: c.openingBalanceDate, active: c.active,
          createdAt: c.createdAt, updatedAt: c.updatedAt, deletedAt: c.deletedAt,
        })),
        permission: permissions.map((p) => ({ userUuid: p.user.uuid, capability: p.capability, allowed: p.allowed, expiresAt: p.expiresAt })),
        unit: units,
        // Whole every time, so a pack removed here goes there too, and a laptop updated later misses none.
        pack: packs.map(({ book, ...p }) => ({ bookUuid: book.uuid, unit: p.unit, size: p.size, price: text(p.price), priceWholesale: text(p.priceWholesale), priceSchool: text(p.priceSchool) })),
        supplier: suppliers.map((s) => ({
          uuid: s.uuid, ref: s.ref, name: s.name, contactPerson: s.contactPerson, phone: s.phone, email: s.email,
          address: s.address, kraPin: s.kraPin, paymentTermsDays: s.paymentTermsDays, openingBalance: String(s.openingBalance),
          createdAt: s.createdAt, updatedAt: s.updatedAt, deletedAt: s.deletedAt,
        })),
      },
    };
  });

  // Sales, stock movements, documents, payments and expenses for the head-office laptop, which
  // shows every branch's. A branch laptop gets its own branch's sales and expenses, nothing else.
  // ?sale=<changed at>|<id>&invoice=… : what to send, and after which row ('' for all).
  app.get('/history', { preHandler: guard }, async (req, reply) => {
    const branchId = tokenBranchId(req);
    const query = req.query as Partial<Record<HistoryEntity, string>>;
    const out: Partial<Record<HistoryEntity, Awaited<ReturnType<typeof historyPage>>>> = {};
    for (const entity of branchId == null ? HISTORY : BRANCH_HISTORY) {
      const after = query[entity];
      if (after === undefined) continue;
      const [at, id] = String(after).split('|');
      const cursor = after ? { at: new Date(at), id: Number(id) } : null;
      if (cursor && (Number.isNaN(cursor.at.getTime()) || !Number.isInteger(cursor.id) || Math.abs(cursor.id) > 2_147_483_647)) return reply.code(400).send({ error: `Invalid position for ${entity}` });
      out[entity] = await historyPage(app.prisma, entity, cursor, branchId);
    }
    return out;
  });
}

type Tx = Prisma.TransactionClient;

async function idByUuid(tx: Tx, model: 'branch' | 'user' | 'book' | 'customer' | 'supplier', uuid: string | null | undefined): Promise<number | null> {
  if (!uuid) return null;
  if (model === 'book') {
    // A product merged into another (a duplicate) hands its records to the one kept, so a
    // laptop's offline sale of the old product lands on the product the shop now uses.
    let row = await tx.book.findUnique({ where: { uuid }, select: { id: true, mergedIntoId: true } });
    for (let hops = 0; row?.mergedIntoId != null && hops < 10; hops++) {
      row = await tx.book.findUnique({ where: { id: row.mergedIntoId }, select: { id: true, mergedIntoId: true } });
    }
    return row?.id ?? null;
  }
  const row = await (tx as any)[model].findUnique({ where: { uuid }, select: { id: true } });
  return row?.id ?? null;
}

function assertBranch(allowed: number | null, branchId: number) {
  if (allowed != null && allowed !== branchId) throw new Error('Event branch does not match token branch');
}

async function ingestEvent(tx: Tx, entity: (typeof EVENT_ENTITIES)[number], uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  if (entity === 'sale') return ingestSale(tx, uuid, data, allowed);
  if (entity === 'saleVoid') return ingestSaleVoid(tx, data, allowed);
  if (entity === 'salePayment') return ingestSalePayment(tx, data, allowed);
  if (entity === 'stockMovement') return ingestMovement(tx, uuid, data, allowed);
  if (entity === 'invoice') return ingestInvoice(tx, uuid, data, allowed);
  if (entity === 'quotation') return ingestQuotation(tx, uuid, data, allowed);
  if (entity === 'goodsReceipt') return ingestGoodsReceipt(tx, uuid, data, allowed);
  // Customers are shared by every branch, so there is no branch to check, as on the website.
  if (entity === 'customer') return ingestCustomer(tx, uuid, data);
  if (entity === 'customerEdit') return ingestCustomerEdit(tx, data);
  if (entity === 'customerPayment') return ingestCustomerPayment(tx, uuid, data, allowed);
  if (entity === 'supplierPayment') return ingestSupplierPayment(tx, uuid, data, allowed);
  if (entity === 'auditLog') return ingestAuditLog(tx, uuid, data, allowed);
  return ingestExpense(tx, uuid, data, allowed);
}

/** A line's pack size as a laptop sent it; 1 from a laptop not yet updated, which counted every unit as one. */
const packSizeOf = (it: { packSize?: unknown }) => (Number.isInteger(it.packSize) && Number(it.packSize) > 1 ? Number(it.packSize) : 1);

async function ingestSale(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  if (await tx.sale.findUnique({ where: { uuid }, select: { id: true } })) return 'duplicate';
  const branchId = await idByUuid(tx, 'branch', data.branchUuid);
  const userId = await idByUuid(tx, 'user', data.userUuid);
  if (branchId == null) throw new Error('Unknown branchUuid');
  if (userId == null) throw new Error('Unknown userUuid');
  assertBranch(allowed, branchId);

  const items: Array<{ uuid?: string; bookId: number; quantity: number; unitPrice: number; costPrice: number; pack: { packUnit: string; packSize: number; packPrice: number } | null }> = [];
  for (const it of Array.isArray(data.items) ? data.items : []) {
    const bookId = await idByUuid(tx, 'book', it.bookUuid);
    if (bookId == null) throw new Error(`Unknown bookUuid: ${it.bookUuid}`);
    items.push({ uuid: it.uuid, bookId, quantity: it.quantity, unitPrice: it.unitPrice, costPrice: it.costPrice ?? 0,
      // `quantity` is in pieces whatever it was sold by; the pack only says how it was priced.
      pack: it.packUnit && packSizeOf(it) > 1 && it.packPrice != null ? { packUnit: String(it.packUnit).slice(0, 40), packSize: packSizeOf(it), packPrice: Number(it.packPrice) } : null,
    });
  }

  // A laptop only sees its own sales, so the same M-Pesa code used at two branches is
  // caught here. The sale is kept as sent (the goods are gone) and flagged for the owner.
  const mpesaRef = typeof data.mpesaRef === 'string' ? data.mpesaRef.replace(/\s+/g, '').toUpperCase() || null : null;
  const reused =
    data.paymentMethod === 'MPESA' && mpesaRef ? await tx.sale.findFirst({ where: { mpesaRef, voidedAt: null }, select: { id: true } }) : null;

  const created = await tx.sale.create({
    data: {
      uuid, branchId, userId, originBranchId: branchId,
      subtotal: data.subtotal ?? data.total,
      discount: data.discount ?? 0,
      discountReason: data.discountReason ?? null,
      total: data.total,
      paymentMethod: data.paymentMethod ?? 'CASH',
      priceTier: data.priceTier ?? 'RETAIL',
      mpesaRef,
      createdAt: data.createdAt ? new Date(data.createdAt) : undefined,
      items: { create: items.map((r) => ({ uuid: r.uuid, bookId: r.bookId, quantity: r.quantity, unitPrice: r.unitPrice, costPrice: r.costPrice, ...(r.pack ?? {}) })) },
    },
  });
  // The goods have already left the branch, so a shortfall is recorded, not refused.
  // The movement keeps the cloud's stock equal to the sum of its stock history.
  for (const r of items) {
    await tx.stock.upsert({
      where: { branchId_bookId: { branchId, bookId: r.bookId } },
      create: { branchId, bookId: r.bookId, quantity: -r.quantity },
      update: { quantity: { decrement: r.quantity } },
    });
    await tx.stockMovement.create({
      data: { branchId, bookId: r.bookId, delta: -r.quantity, type: 'SALE', note: `Sale #${created.id}`, userId, originBranchId: branchId, createdAt: created.createdAt },
    });
  }
  if (reused) {
    await writeAudit(tx, {
      userId, branchId, entity: 'sale', entityId: created.id, action: 'MPESA_REF_FLAGGED',
      details: { mpesaRef, problem: 'duplicate', otherSaleId: reused.id, fromLaptop: true },
    });
  }
  return 'applied';
}

/** A sale voided on a branch laptop: exclude it from revenue and return its stock, once. */
async function ingestSaleVoid(tx: Tx, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const sale = await tx.sale.findUnique({ where: { uuid: String(data.saleUuid ?? '') }, include: { items: true } });
  // The sale's own event is queued first; until it lands, fail so the runner retries.
  if (!sale) throw new Error('Unknown saleUuid');
  assertBranch(allowed, sale.branchId);
  const voidedById = await idByUuid(tx, 'user', data.voidedByUuid);
  const reason = String(data.reason ?? 'Voided at the branch').slice(0, 200);
  const { count } = await tx.sale.updateMany({
    where: { id: sale.id, voidedAt: null },
    data: { voidedAt: data.voidedAt ? new Date(data.voidedAt) : new Date(), voidedById, voidReason: reason },
  });
  if (count === 0) return 'duplicate';
  for (const item of sale.items) {
    await tx.stock.upsert({
      where: { branchId_bookId: { branchId: sale.branchId, bookId: item.bookId } },
      create: { branchId: sale.branchId, bookId: item.bookId, quantity: item.quantity },
      update: { quantity: { increment: item.quantity } },
    });
    await tx.stockMovement.create({
      data: { branchId: sale.branchId, bookId: item.bookId, delta: item.quantity, type: 'VOID', note: `Void of sale #${sale.id}: ${reason}`, userId: voidedById, originBranchId: sale.branchId },
    });
  }
  return 'applied';
}

/** A sale's payment method corrected on a branch laptop (cash ↔ M-Pesa). Setting the same values again is harmless. */
async function ingestSalePayment(tx: Tx, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const sale = await tx.sale.findUnique({ where: { uuid: String(data.saleUuid ?? '') }, select: { id: true, branchId: true, paymentMethod: true, mpesaRef: true, voidedAt: true, total: true } });
  // The sale's own event is queued first; until it lands, fail so the runner retries.
  if (!sale) throw new Error('Unknown saleUuid');
  assertBranch(allowed, sale.branchId);
  const method = ['CASH', 'MPESA', 'CARD'].includes(data.paymentMethod) ? (data.paymentMethod as 'CASH' | 'MPESA' | 'CARD') : null;
  if (!method) throw new Error('Invalid paymentMethod');
  const mpesaRef = method === 'MPESA' && typeof data.mpesaRef === 'string' ? data.mpesaRef.replace(/\s+/g, '').toUpperCase() || null : null;
  if (sale.voidedAt || (sale.paymentMethod === method && (sale.mpesaRef ?? null) === mpesaRef)) return 'duplicate';
  await tx.sale.update({ where: { id: sale.id }, data: { paymentMethod: method, mpesaRef } });
  const userId = await idByUuid(tx, 'user', data.byUuid);
  await writeAudit(tx, {
    userId, branchId: sale.branchId, entity: 'sale', entityId: sale.id, action: 'PAYMENT_CORRECTED',
    details: {
      reason: String(data.reason ?? '').slice(0, 150), total: Number(sale.total), fromLaptop: true,
      paymentMethod: { from: sale.paymentMethod, to: method }, mpesaRef: { from: sale.mpesaRef, to: mpesaRef },
    },
  });
  // A code already paying for another sale is kept as sent and flagged, like a laptop sale.
  if (mpesaRef) {
    const other = await tx.sale.findFirst({ where: { mpesaRef, voidedAt: null, id: { not: sale.id } }, select: { id: true } });
    if (other) {
      await writeAudit(tx, { userId, branchId: sale.branchId, entity: 'sale', entityId: sale.id, action: 'MPESA_REF_FLAGGED', details: { mpesaRef, problem: 'duplicate', otherSaleId: other.id, fromLaptop: true } });
    }
  }
  return 'updated';
}

async function ingestMovement(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  if (await tx.stockMovement.findUnique({ where: { uuid }, select: { id: true } })) return 'duplicate';
  const branchId = await idByUuid(tx, 'branch', data.branchUuid);
  const bookId = await idByUuid(tx, 'book', data.bookUuid);
  if (branchId == null) throw new Error('Unknown branchUuid');
  if (bookId == null) throw new Error('Unknown bookUuid');
  assertBranch(allowed, branchId);

  await tx.stockMovement.create({
    data: { uuid, branchId, bookId, originBranchId: branchId, delta: data.delta, type: data.type ?? 'INTAKE', note: data.note ?? null, createdAt: data.createdAt ? new Date(data.createdAt) : undefined },
  });
  // Apply the delta as it is. Flooring at zero (as this used to) threw away part of
  // a correction while synced sales could still go negative, so the cloud's stock
  // drifted from its own movement history.
  const delta = Math.trunc(Number(data.delta));
  if (!Number.isFinite(delta)) throw new Error('Invalid delta');
  await tx.stock.upsert({
    where: { branchId_bookId: { branchId, bookId } },
    create: { branchId, bookId, quantity: delta },
    update: { quantity: { increment: delta } },
  });
  return 'applied';
}

async function ingestExpense(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  if (await tx.expense.findUnique({ where: { uuid }, select: { id: true } })) return 'duplicate';
  const branchId = data.branchUuid ? await idByUuid(tx, 'branch', data.branchUuid) : null;
  if (branchId != null) assertBranch(allowed, branchId);
  await tx.expense.create({
    data: { uuid, branchId: branchId ?? undefined, originBranchId: branchId ?? undefined, category: data.category ?? 'MISC', description: data.description ?? null, amount: data.amount, incurredAt: data.incurredAt ? new Date(data.incurredAt) : undefined },
  });
  return 'applied';
}

/**
 * Documents differ from sales: a draft is edited before it is issued, so the same
 * uuid legitimately arrives more than once and the branch that raised it is the
 * authority. They are upserted, and lines are replaced wholesale.
 *
 * Stock is deliberately NOT touched here. Posting a receipt or delivering an
 * invoice writes its own StockMovement and Sale events, which travel separately —
 * applying stock here as well would count the goods twice.
 */
async function ingestInvoice(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const branchId = data.branchUuid ? await idByUuid(tx, 'branch', data.branchUuid) : null;
  // A branch laptop writes only its own branch's documents: it may not raise a
  // head-office invoice, nor rewrite one that belongs to anyone else.
  if (allowed != null && branchId !== allowed) throw new Error('Event branch does not match token branch');
  if (allowed != null) {
    const owner = await tx.invoice.findUnique({ where: { uuid }, select: { branchId: true } });
    if (owner && owner.branchId !== allowed) throw new Error('Invoice belongs to another branch');
  }
  const customerId = await idByUuid(tx, 'customer', data.customerUuid);
  if (customerId == null) throw new Error('Unknown customerUuid');
  const saleId = data.saleUuid ? (await tx.sale.findUnique({ where: { uuid: data.saleUuid }, select: { id: true } }))?.id ?? null : null;
  // The quotation it was made from. A laptop not yet updated sends no such field: leave the link as it is.
  const quotationId = typeof data.quotationUuid === 'string'
    ? (await tx.quotation.findUnique({ where: { uuid: data.quotationUuid }, select: { id: true } }))?.id ?? null
    : data.quotationUuid === null ? null : undefined;

  const fields = {
    number: data.number,
    deliveryNoteNo: data.deliveryNoteNo ?? null,
    customerId,
    branchId,
    status: data.status ?? 'DRAFT',
    priceTier: data.priceTier ?? 'SCHOOL',
    issueDate: data.issueDate ? new Date(data.issueDate) : undefined,
    dueDate: data.dueDate ? new Date(data.dueDate) : null,
    deliveredAt: data.deliveredAt ? new Date(data.deliveredAt) : null,
    receivedBy: data.receivedBy ?? null,
    receivedIdNo: data.receivedIdNo ?? null,
    receivedDesignation: data.receivedDesignation ?? null,
    notes: data.notes ?? null,
    chargeVat: data.chargeVat ?? true,
    vatMode: data.vatMode ?? 'EXCLUSIVE',
    subtotal: data.subtotal ?? 0,
    vatTotal: data.vatTotal ?? 0,
    total: data.total ?? 0,
    saleId,
    quotationId,
    deletedAt: data.deletedAt ? new Date(data.deletedAt) : null,
  };

  const existing = await tx.invoice.findUnique({ where: { uuid }, select: { id: true, ref: true, saleId: true } });
  // The link code: once an invoice has one here it never changes (links to it may be
  // saved). Otherwise the laptop's, if well-formed and not held by another invoice, else
  // a fresh one.
  let ref: string | null = existing?.ref ?? null;
  if (!ref && isRef(data.ref)) {
    const holder = await tx.invoice.findUnique({ where: { ref: data.ref }, select: { uuid: true } });
    if (!holder || holder.uuid === uuid) ref = data.ref;
  }
  ref = ref ?? newRef();
  const inv = existing
    ? await tx.invoice.update({ where: { id: existing.id }, data: { ...fields, ref } })
    : await tx.invoice.create({ data: { uuid, ...fields, ref, createdAt: data.createdAt ? new Date(data.createdAt) : undefined } });

  // The sale came first, on its own. Other laptops may have it as cash: send it again, now marked
  // as the invoice's (see markOnAccount).
  if (saleId != null && existing?.saleId !== saleId) await tx.sale.update({ where: { id: saleId }, data: { updatedAt: new Date() } });

  await tx.invoiceItem.deleteMany({ where: { invoiceId: inv.id } });
  for (const [i, it] of (Array.isArray(data.items) ? data.items : []).entries()) {
    const bookId = it.bookUuid ? await idByUuid(tx, 'book', it.bookUuid) : null;
    await tx.invoiceItem.create({
      data: {
        uuid: it.uuid, invoiceId: inv.id, bookId, description: it.description, unit: it.unit ?? 'Piece', packSize: packSizeOf(it),
        quantity: it.quantity, unitPrice: it.unitPrice, vatRate: it.vatRate ?? 0,
        netAmount: it.netAmount ?? 0, vatAmount: it.vatAmount ?? 0, total: it.total ?? 0,
        // A laptop not yet updated sends no deliveredQty: its delivered invoices went out in full.
        deliveredQty: it.deliveredQty ?? (['DELIVERED', 'PAID'].includes(fields.status) ? it.quantity : 0),
        sortOrder: it.sortOrder ?? i,
      },
    });
  }
  return existing ? 'updated' : 'applied';
}

/** What a laptop sends for a quotation (see queueQuotation). Checked so bad data is a clear error, not a crash. */
const quotationEvent = z.object({
  number: z.string().min(1).max(60),
  ref: z.string().nullish(),
  branchUuid: z.string().nullish(),
  customerUuid: z.string().min(1),
  status: z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED']).catch('DRAFT'),
  priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).catch('SCHOOL'),
  issueDate: z.coerce.date().optional(),
  validDays: z.number().int().min(1).max(365).catch(30),
  notes: z.string().max(12000).nullish(),
  // A laptop not yet updated sends none of the VAT fields: its quotations have no VAT.
  chargeVat: z.boolean().default(false),
  vatMode: z.enum(['EXCLUSIVE', 'INCLUSIVE']).default('EXCLUSIVE'),
  createdAt: z.coerce.date().optional(),
  deletedAt: z.coerce.date().nullish(),
  items: z.array(z.object({
    uuid: z.string().min(1),
    bookUuid: z.string().nullish(),
    description: z.string().min(1).max(190),
    unit: z.string().min(1).max(40).catch('Piece'),
    packSize: z.number().int().min(1).catch(1),
    quantity: z.number().nonnegative().max(1_000_000),
    unitPrice: z.number().nonnegative().max(100_000_000),
    vatRate: z.number().min(0).max(100).default(0),
    sortOrder: z.number().int().optional(),
  })).max(2000),
});

/**
 * A quotation made on a laptop: upserted by uuid with its lines replaced, like an invoice.
 * Amounts are worked out here, by the same pricing the main system uses, not taken from the laptop.
 */
async function ingestQuotation(tx: Tx, uuid: string, raw: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const parsed = quotationEvent.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid quotation: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const data = parsed.data;
  const branchId = data.branchUuid ? await idByUuid(tx, 'branch', data.branchUuid) : null;
  if (data.branchUuid && branchId == null) throw new Error('Unknown branchUuid');
  if (allowed != null && branchId !== allowed) throw new Error('Event branch does not match token branch');
  const existing = await tx.quotation.findUnique({ where: { uuid }, select: { id: true, ref: true, branchId: true } });
  if (allowed != null && existing && existing.branchId !== allowed) throw new Error('Quotation belongs to another branch');
  const customerId = await idByUuid(tx, 'customer', data.customerUuid);
  if (customerId == null) throw new Error('Unknown customerUuid');

  const priced = priceLines(data.items, data.vatMode, data.chargeVat);
  const lines = [];
  for (const [i, it] of data.items.entries()) {
    const bookId = it.bookUuid ? await idByUuid(tx, 'book', it.bookUuid) : null;
    if (priced.lines[i].total > 9_000_000_000) throw new Error('Invalid quotation: a line total is too large');
    lines.push({ ...priced.lines[i], uuid: it.uuid, bookId, sortOrder: it.sortOrder ?? i });
  }
  const fields = {
    number: data.number,
    customerId,
    branchId,
    status: data.status,
    priceTier: data.priceTier,
    issueDate: data.issueDate,
    validDays: data.validDays,
    notes: data.notes ?? null,
    chargeVat: data.chargeVat,
    vatMode: data.vatMode,
    subtotal: priced.subtotal,
    vatTotal: priced.vatTotal,
    total: priced.total,
    deletedAt: data.deletedAt ?? null,
  };
  // The link code never changes once set here; otherwise the laptop's if free, else a new one.
  let ref: string | null = existing?.ref ?? null;
  if (!ref && isRef(data.ref)) {
    const holder = await tx.quotation.findUnique({ where: { ref: data.ref }, select: { uuid: true } });
    if (!holder || holder.uuid === uuid) ref = data.ref;
  }
  ref = ref ?? newRef();
  const q = existing
    ? await tx.quotation.update({ where: { id: existing.id }, data: { ...fields, ref } })
    : await tx.quotation.create({ data: { uuid, ...fields, ref, createdAt: data.createdAt } });
  await tx.quotationItem.deleteMany({ where: { quotationId: q.id } });
  for (const l of lines) await tx.quotationItem.create({ data: { ...l, quotationId: q.id } });
  return existing ? 'updated' : 'applied';
}

async function ingestGoodsReceipt(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const branchId = await idByUuid(tx, 'branch', data.branchUuid);
  if (branchId == null) throw new Error('Unknown branchUuid');
  assertBranch(allowed, branchId);
  const supplierId = await idByUuid(tx, 'supplier', data.supplierUuid);
  if (supplierId == null) throw new Error('Unknown supplierUuid');
  const prior = await tx.goodsReceipt.findUnique({ where: { uuid }, select: { branchId: true, status: true } });
  if (allowed != null && prior && prior.branchId !== allowed) throw new Error('Goods receipt belongs to another branch');

  const fields = {
    number: data.number,
    supplierId,
    branchId,
    deliveryNoteNo: data.deliveryNoteNo ?? null,
    invoiceNo: data.invoiceNo ?? null,
    receivedAt: data.receivedAt ? new Date(data.receivedAt) : undefined,
    status: data.status ?? 'DRAFT',
    notes: data.notes ?? null,
    totalCost: data.totalCost ?? 0,
    postedAt: data.postedAt ? new Date(data.postedAt) : null,
    deletedAt: data.deletedAt ? new Date(data.deletedAt) : null,
  };

  const existing = await tx.goodsReceipt.findUnique({ where: { uuid }, select: { id: true, ref: true } });
  // Link code: kept once set; else the laptop's if well-formed and free; else a new one.
  let ref: string | null = existing?.ref ?? null;
  if (!ref && isRef(data.ref)) {
    const holder = await tx.goodsReceipt.findUnique({ where: { ref: data.ref }, select: { uuid: true } });
    if (!holder || holder.uuid === uuid) ref = data.ref;
  }
  ref = ref ?? newRef();
  const grn = existing
    ? await tx.goodsReceipt.update({ where: { id: existing.id }, data: { ...fields, ref } })
    : await tx.goodsReceipt.create({ data: { uuid, ...fields, ref, createdAt: data.createdAt ? new Date(data.createdAt) : undefined } });

  await tx.goodsReceiptItem.deleteMany({ where: { receiptId: grn.id } });
  for (const [i, it] of (Array.isArray(data.items) ? data.items : []).entries()) {
    const bookId = await idByUuid(tx, 'book', it.bookUuid);
    if (bookId == null) throw new Error(`Unknown bookUuid: ${it.bookUuid}`);
    await tx.goodsReceiptItem.create({
      data: {
        uuid: it.uuid, receiptId: grn.id, bookId, description: it.description, unit: it.unit ?? 'Piece', packSize: packSizeOf(it),
        quantity: it.quantity, unitCost: it.unitCost ?? 0, total: it.total ?? 0, sortOrder: it.sortOrder ?? i,
      },
    });
    // Posting set the branch's own cost on the laptop. Mirror it here the first time
    // the receipt arrives posted, or the next pull would put the old cost back.
    const pieceCost = round2(Number(it.unitCost ?? 0) / packSizeOf(it));
    if (fields.status === 'POSTED' && prior?.status !== 'POSTED' && pieceCost > 0) {
      await tx.stock.upsert({
        where: { branchId_bookId: { branchId, bookId } },
        create: { branchId, bookId, quantity: 0, costPrice: pieceCost },
        update: { costPrice: pieceCost },
      });
    }
  }
  return existing ? 'updated' : 'applied';
}

/**
 * A branch laptop may reverse only what a laptop recorded (the website's own payments name who
 * made them), and never one against another branch's invoice or receipt.
 */
function assertMayReverse(createdById: number | null, branchId: number | null | undefined, allowed: number | null) {
  if (allowed == null) return;
  if (createdById != null) throw new Error('Payment was recorded on the website');
  if (branchId != null && branchId !== allowed) throw new Error('Payment belongs to another branch');
}

async function ingestCustomerPayment(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const known = await tx.customerPayment.findUnique({
    where: { uuid },
    select: { id: true, deletedAt: true, createdById: true, amount: true, invoice: { select: { id: true, branchId: true, status: true, total: true, deliveredAt: true, saleId: true } } },
  });
  if (known) {
    // Sent again because it was reversed on the laptop.
    if (!data.deletedAt || known.deletedAt) return 'duplicate';
    assertMayReverse(known.createdById, known.invoice?.branchId, allowed);
    await tx.customerPayment.update({ where: { id: known.id }, data: { deletedAt: new Date(data.deletedAt) } });
    const inv = known.invoice;
    if (inv?.status === 'PAID') {
      // Owed again, as when it is reversed here.
      const paid = await tx.customerPayment.aggregate({ where: { invoiceId: inv.id, deletedAt: null }, _sum: { amount: true } });
      if (Number(paid._sum.amount ?? 0) + 0.01 < Number(inv.total)) {
        await tx.invoice.update({ where: { id: inv.id }, data: { status: inv.deliveredAt || inv.saleId ? 'DELIVERED' : 'ISSUED' } });
      }
    }
    await writeAudit(tx, { branchId: allowed ?? known.invoice?.branchId ?? null, entity: 'customer.payment', entityId: known.id, action: 'REVERSE', details: { amount: Number(known.amount), fromLaptop: true } });
    return 'updated';
  }
  const customerId = await idByUuid(tx, 'customer', data.customerUuid);
  if (customerId == null) throw new Error('Unknown customerUuid');
  const invoice = data.invoiceUuid
    ? await tx.invoice.findUnique({ where: { uuid: data.invoiceUuid }, select: { id: true, branchId: true, customerId: true } })
    : null;
  // Customers are shared by every branch, but a payment against an invoice must be
  // against this branch's invoice (or a head-office one) and for that customer.
  if (invoice && allowed != null && invoice.branchId != null && invoice.branchId !== allowed) throw new Error('Invoice belongs to another branch');
  if (invoice && invoice.customerId !== customerId) throw new Error('Invoice is for a different customer');
  const invoiceId = invoice?.id ?? null;
  await tx.customerPayment.create({
    data: {
      uuid, customerId, invoiceId, amount: data.amount, method: data.method ?? 'BANK_TRANSFER',
      reference: data.reference ?? null, note: data.note ?? null,
      paidAt: data.paidAt ? new Date(data.paidAt) : undefined,
      deletedAt: data.deletedAt ? new Date(data.deletedAt) : null,
    },
  });
  return 'applied';
}

async function ingestSupplierPayment(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  const known = await tx.supplierPayment.findUnique({
    where: { uuid },
    select: { id: true, deletedAt: true, createdById: true, amount: true, receipt: { select: { id: true, branchId: true } } },
  });
  if (known) {
    // Sent again because it was reversed on the laptop.
    if (!data.deletedAt || known.deletedAt) return 'duplicate';
    assertMayReverse(known.createdById, known.receipt?.branchId, allowed);
    await tx.supplierPayment.update({ where: { id: known.id }, data: { deletedAt: new Date(data.deletedAt) } });
    await writeAudit(tx, { branchId: allowed ?? known.receipt?.branchId ?? null, entity: 'supplier.payment', entityId: known.id, action: 'REVERSE', details: { amount: Number(known.amount), fromLaptop: true } });
    return 'updated';
  }
  const supplierId = await idByUuid(tx, 'supplier', data.supplierUuid);
  if (supplierId == null) throw new Error('Unknown supplierUuid');
  const receipt = data.receiptUuid
    ? await tx.goodsReceipt.findUnique({ where: { uuid: data.receiptUuid }, select: { id: true, branchId: true, supplierId: true } })
    : null;
  if (receipt && allowed != null && receipt.branchId !== allowed) throw new Error('Goods receipt belongs to another branch');
  if (receipt && receipt.supplierId !== supplierId) throw new Error('Goods receipt is for a different supplier');
  const receiptId = receipt?.id ?? null;
  await tx.supplierPayment.create({
    data: {
      uuid, supplierId, receiptId, amount: data.amount, method: data.method ?? 'BANK_TRANSFER',
      reference: data.reference ?? null, note: data.note ?? null,
      paidAt: data.paidAt ? new Date(data.paidAt) : undefined,
      deletedAt: data.deletedAt ? new Date(data.deletedAt) : null,
    },
  });
  return 'applied';
}

/**
 * The trail is append-only, so an audit entry is written once and any repeat is
 * a duplicate. `entityId` is left as the branch recorded it: local ids differ
 * from the cloud's, and rewriting them would be a guess.
 */
async function ingestAuditLog(tx: Tx, uuid: string, data: Record<string, any>, allowed: number | null): Promise<IngestResult> {
  if (await tx.auditLog.findUnique({ where: { uuid }, select: { id: true } })) return 'duplicate';
  const [userId, claimedBranchId] = await Promise.all([
    idByUuid(tx, 'user', data.userUuid),
    idByUuid(tx, 'branch', data.branchUuid),
  ]);
  // A laptop's entries are filed under its own branch, whatever they claim.
  const branchId = allowed ?? claimedBranchId;
  await tx.auditLog.create({
    data: {
      uuid, userId, branchId,
      entity: data.entity,
      entityId: data.entityId ?? null,
      action: data.action,
      details: data.details ?? null,
      ip: data.ip ?? null,
      createdAt: data.createdAt ? new Date(data.createdAt) : undefined,
    },
  });
  return 'applied';
}
