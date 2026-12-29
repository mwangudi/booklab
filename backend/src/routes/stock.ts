import type { FastifyInstance, FastifyRequest } from 'fastify';
import { roundCatalogue, settleTiers } from '../lib/priceRounding.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { authGuard, requireRole, branchScope, enforceWriteBranch, isAdmin } from '../middleware/authGuard.js';
import { can, requireCapability } from '../middleware/permissions.js';
import { mainSiteOnly, onLaptop, PRODUCTS_ON_MAIN_SITE, transfersNotOnBranchLaptop } from '../lib/mainSite.js';
import { SYNC_ROLE, enqueueOutbox, recordMovement } from '../lib/outbox.js';
import { actor, auditRequest, writeAudit } from '../lib/audit.js';
import { DUE_WINDOW_DAYS, FULL_COUNT_SHARE, daysUntil, nextDueAfter, scheduleStatus, startOfDay, type Frequency } from '../lib/stockTakeSchedule.js';
import { mergedProductProblem } from '../lib/mergedProducts.js';
import { standardCategory } from '../lib/productCategories.js';
import { stockPage, type Held } from '../lib/stockPage.js';
import { invalidateCatalogue, liveCatalogue } from '../lib/catalogueCache.js';

const stockSetSchema = z.object({ branchId: z.number().int(), bookId: z.number().int(), quantity: z.number().int(), note: z.string().max(200).optional() });
// Any price omitted is left as it was; an explicit null clears it back to the
// catalogue value. That distinction matters - the till page sends only `price`.
const priceSetSchema = z.object({
  branchId: z.number().int(),
  bookId: z.number().int(),
  price: z.number().nonnegative().nullable().optional(),
  priceWholesale: z.number().nonnegative().nullable().optional(),
  priceSchool: z.number().nonnegative().nullable().optional(),
  costPrice: z.number().nonnegative().nullable().optional(),
});
const intakeSchema = z.object({ branchId: z.number().int(), bookId: z.number().int(), quantity: z.number().int().positive() });
const transferSchema = z.object({
  fromBranchId: z.number().int(),
  toBranchId: z.number().int(),
  bookId: z.number().int(),
  quantity: z.number().int().positive(),
  note: z.string().max(200).optional(),
});
const stockTakeSchema = z.object({
  branchId: z.number().int(),
  note: z.string().max(200).optional(),
  items: z
    .array(z.object({ sku: z.string().min(1), counted: z.number().int().min(0) }))
    .min(1)
    .max(5000),
});
const scheduleSchema = z.object({
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY']),
  /** The next count's date, YYYY-MM-DD. */
  nextDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-01'),
  active: z.boolean().default(true),
});
/** A price in a grid cell: positive, or null to clear it (blank cell). */
const gridPrice = z.number().positive().max(10_000_000).nullable().optional();
const gridSchema = z.object({
  /** null edits the catalogue (admins only); a branch id edits that branch. */
  branchId: z.number().int().nullable(),
  rows: z
    .array(z.object({
      bookId: z.number().int(),
      /** New product name. Shared by every branch; at most 190 so it still fits an invoice line. */
      title: z.string().trim().min(1, 'A product needs a name').max(190).optional(),
      price: gridPrice,
      priceWholesale: gridPrice,
      priceSchool: gridPrice,
      /** Purchase cost. Catalogue: what the goods cost. Branch: this branch's own cost; null falls back to the catalogue's. */
      costPrice: gridPrice,
      quantity: z.number().int().min(0).max(10_000_000).optional(),
      /** Units received: added to what is on hand, as a stock intake. */
      add: z.number().int().positive().max(1_000_000).optional(),
    }))
    .min(1)
    .max(2000),
});
// A filter value that is not a number is ignored, as the table itself does, rather than refusing the page.
const optNum = z.preprocess((v) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : undefined;
}, z.number().optional());
const word = z.string().default('').transform((s) => s.slice(0, 200));
const pageQuerySchema = z.object({
  /** A branch, or "all" (admins). */
  branchId: z.union([z.literal('all'), z.coerce.number().int().positive()]),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(12),
  q: word,
  level: word,
  category: word,
  branch: word,
  qty_min: optNum,
  qty_max: optNum,
  sort: word,
  dir: z.enum(['asc', 'desc']).default('asc'),
});
const LOW = 5;
/// Window used to rank best sellers at the till.
const POPULAR_DAYS = 60;
/**
 * How many times a cashier may correct one product's quantity in a day.
 * Repeatedly adjusting the same line is how stock loss gets papered over, so
 * past this they have to involve a manager. Managers and admins are exempt.
 */
const CASHIER_ADJUST_LIMIT = 3;

export async function stockRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);

  const startOfToday = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  };

  /** How many quantity corrections this user has already made to a product today. */
  async function adjustmentsToday(userId: number, branchId: number, bookId: number): Promise<number> {
    return app.prisma.stockMovement.count({
      where: { userId, branchId, bookId, type: 'ADJUST', createdAt: { gte: startOfToday() } },
    });
  }

  /** Null when the change is allowed, otherwise the reason to refuse it. */
  async function adjustBlockedReason(req: FastifyRequest, branchId: number, bookId: number): Promise<string | null> {
    if (req.user.role !== 'CASHIER') return null;
    const used = await adjustmentsToday(req.user.id, branchId, bookId);
    if (used < CASHIER_ADJUST_LIMIT) return null;
    return `You have already corrected this product ${used} times today. Ask a manager to make any further change.`;
  }

  // Full catalogue for a branch: every product is returned, merged with this
  // branch's stock rows. Items not yet stocked here come back with quantity 0
  // and no price override — so every store item is available in every branch.
  app.get('/branch/:branchId', async (req, reply) => {
    const { branchId } = req.params as { branchId: string };
    const scoped = branchScope(req, reply, Number(branchId));
    const since = new Date();
    since.setDate(since.getDate() - POPULAR_DAYS);
    const [{ books }, stock, sold, adjusted] = await Promise.all([
      liveCatalogue(app.prisma),
      app.prisma.stock.findMany({ where: { branchId: scoped } }),
      // Units moved at this branch recently — drives the "top sellers first"
      // ordering at the till. Voided sales must not count towards popularity.
      app.prisma.saleItem.groupBy({
        by: ['bookId'],
        where: { sale: { branchId: scoped, voidedAt: null, createdAt: { gte: since } } },
        _sum: { quantity: true },
      }),
      // Corrections this user has already made today, so the till can show what
      // is left of their allowance before they hit the limit.
      app.prisma.stockMovement.groupBy({
        by: ['bookId'],
        where: { branchId: scoped, userId: req.user.id, type: 'ADJUST', createdAt: { gte: startOfToday() } },
        _count: true,
      }),
    ]);
    const byBook = new Map(stock.map((s) => [s.bookId, s]));
    const soldBy = new Map(sold.map((r) => [r.bookId, r._sum.quantity ?? 0]));
    const adjustedBy = new Map(adjusted.map((r) => [r.bookId, r._count]));
    // The catalogue's categories are already in their standard spelling.
    const list = books.map((book) => {
      const existing = byBook.get(book.id);
      const base = existing
        ? { ...existing, book }
        : { id: -book.id, branchId: scoped, bookId: book.id, quantity: 0, price: null, book };
      return { ...base, sold: soldBy.get(book.id) ?? 0, adjustedToday: adjustedBy.get(book.id) ?? 0 };
    });
    // About 600 KB even compressed: a till holding the same list gets "not modified" instead.
    const body = JSON.stringify(list);
    const etag = `"shelf-${createHash('sha1').update(body).digest('base64url')}"`;
    reply.header('ETag', etag).header('Cache-Control', 'private, no-cache');
    // nginx marks the ETag weak (W/) when it compresses the reply.
    const sent = String(req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (sent.includes(etag)) return reply.code(304).send();
    return reply.type('application/json; charset=utf-8').send(body);
  });

  // One page of the Stock levels table, with its totals (see lib/stockPage.ts).
  app.get('/page', async (req, reply) => {
    const p = pageQuerySchema.parse(req.query);
    const scoped = branchScope(req, reply, p.branchId === 'all' ? undefined : p.branchId);
    const [{ books }, branches, stock] = await Promise.all([
      liveCatalogue(app.prisma),
      app.prisma.branch.findMany({ where: { id: scoped }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      app.prisma.stock.findMany({ where: { branchId: scoped }, select: { branchId: true, bookId: true, quantity: true, price: true } }),
    ]);
    const shelves = branches.map((b) => ({ branchId: b.id, name: b.name, stock: new Map<number, Held>() }));
    const byBranch = new Map(shelves.map((s) => [s.branchId, s.stock]));
    for (const s of stock) byBranch.get(s.branchId)?.set(s.bookId, s);
    const page = stockPage(books, shelves, {
      offset: p.offset, limit: p.limit, q: p.q, sort: p.sort, dir: p.dir,
      level: p.level, category: p.category, branch: p.branch, qtyMin: p.qty_min, qtyMax: p.qty_max,
    });
    const bookIds = [...new Set(page.rows.map((r) => r.book.id))];
    const full = await app.prisma.stock.findMany({ where: { branchId: scoped, bookId: { in: bookIds } } });
    const rowOf = new Map(full.map((s) => [`${s.branchId}:${s.bookId}`, s]));
    // Corrections this user has already made today, so a cashier sees what is left of the allowance.
    const adjusted = scoped == null || bookIds.length === 0 ? [] : await app.prisma.stockMovement.groupBy({
      by: ['bookId'],
      where: { branchId: scoped, userId: req.user.id, type: 'ADJUST', createdAt: { gte: startOfToday() }, bookId: { in: bookIds } },
      _count: true,
    });
    const adjustedBy = new Map(adjusted.map((r) => [r.bookId, r._count]));
    const rows = page.rows.map(({ branchId, book }) => ({
      // A product never held here has a negative id, as in the branch's full list.
      ...(rowOf.get(`${branchId}:${book.id}`) ?? { id: -book.id, branchId, bookId: book.id, quantity: 0, price: null }),
      book,
      adjustedToday: adjustedBy.get(book.id) ?? 0,
    }));
    return { ...page, rows, branchId: scoped ?? 'all' };
  });

  // Per-branch stock for ONE product, so the product editor can show and set it
  // without pulling the whole catalogue for every branch.
  app.get('/book/:bookId', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const bookId = Number((req.params as { bookId: string }).bookId);
    if (!Number.isInteger(bookId)) return reply.code(400).send({ error: 'Invalid product id' });
    const mine = branchScope(req, reply, undefined);
    const branches = await app.prisma.branch.findMany({
      where: { deletedAt: null, ...(mine ? { id: mine } : {}) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true },
    });
    const rows = await app.prisma.stock.findMany({ where: { bookId, branchId: mine ?? undefined } });
    const byBranch = new Map(rows.map((s) => [s.branchId, s]));
    return branches.map((b) => ({
      branchId: b.id,
      branchName: b.name,
      branchCode: b.code,
      quantity: byBranch.get(b.id)?.quantity ?? 0,
      price: byBranch.get(b.id)?.price ?? null,
      priceWholesale: byBranch.get(b.id)?.priceWholesale ?? null,
      priceSchool: byBranch.get(b.id)?.priceSchool ?? null,
      costPrice: byBranch.get(b.id)?.costPrice ?? null,
    }));
  });

  // Per-branch valuation summary (retail + cost value, low/out counts).
  app.get('/valuation', async (req, reply) => {
    const scoped = branchScope(req, reply, undefined);
    const branchWhere = scoped == null ? {} : { id: scoped };
    const branches = await app.prisma.branch.findMany({ where: branchWhere, orderBy: { name: 'asc' }, select: { id: true, name: true } });
    const perBranch = await Promise.all(
      branches.map(async (b) => {
        const rows = await app.prisma.stock.findMany({ where: { branchId: b.id, book: { deletedAt: null } }, include: { book: { select: { unitPrice: true, costPrice: true } } } });
        let units = 0, retailValue = 0, costValue = 0, lowCount = 0, outCount = 0;
        for (const r of rows) {
          units += r.quantity;
          retailValue += r.quantity * Number(r.price ?? r.book.unitPrice);
          costValue += r.quantity * Number(r.costPrice ?? r.book.costPrice);
          if (r.quantity <= 0) outCount += 1;
          else if (r.quantity < LOW) lowCount += 1;
        }
        return { branchId: b.id, name: b.name, skuCount: rows.length, units, retailValue, costValue, lowCount, outCount };
      }),
    );
    const totals = perBranch.reduce(
      (a, b) => ({ skuCount: a.skuCount + b.skuCount, units: a.units + b.units, retailValue: a.retailValue + b.retailValue, costValue: a.costValue + b.costValue, lowCount: a.lowCount + b.lowCount, outCount: a.outCount + b.outCount }),
      { skuCount: 0, units: 0, retailValue: 0, costValue: 0, lowCount: 0, outCount: 0 },
    );
    return { totals, branches: perBranch.sort((a, b) => b.retailValue - a.retailValue) };
  });

  // Set absolute quantity (stock take). Logs the difference as an attributable ADJUST movement.
  app.put('/', { preHandler: requireCapability('stock.quantity.edit') }, async (req, reply) => {
    const body = stockSetSchema.parse(req.body);
    const branchId = enforceWriteBranch(req, reply, body.branchId);
    const mergedProblem = await mergedProductProblem(app.prisma, [body.bookId]);
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });

    const blocked = await adjustBlockedReason(req, branchId, body.bookId);
    if (blocked) {
      await auditRequest(app.prisma, req, {
        branchId, entity: 'stock.quantity', entityId: body.bookId, action: 'ADJUST_BLOCKED',
        details: { attempted: body.quantity, limit: CASHIER_ADJUST_LIMIT },
      });
      return reply.code(403).send({ error: blocked });
    }

    return app.prisma.$transaction(async (tx) => {
      const existing = await tx.stock.findUnique({ where: { branchId_bookId: { branchId, bookId: body.bookId } } });
      const before = existing?.quantity ?? 0;
      const delta = body.quantity - before;
      const updated = await tx.stock.upsert({
        where: { branchId_bookId: { branchId, bookId: body.bookId } },
        create: { branchId, bookId: body.bookId, quantity: body.quantity },
        update: { quantity: body.quantity },
      });
      if (delta !== 0) {
        await recordMovement(tx, {
          branchId,
          bookId: body.bookId,
          delta,
          type: 'ADJUST',
          note: body.note?.trim() || `Stock take: ${before} -> ${body.quantity}`,
          userId: req.user.id,
        });
        await writeAudit(tx, {
          ...actor(req),
          branchId,
          entity: 'stock.quantity',
          entityId: body.bookId,
          action: 'STOCK_TAKE',
          details: { from: before, to: body.quantity, delta, note: body.note?.trim() || null },
        });
      }
      return updated;
    });
  });

  // Set a per-branch selling price override. Pass price=null to clear it (falls back to the catalogue price).
  app.put('/price', { preHandler: [requireCapability('price.edit'), mainSiteOnly] }, async (req, reply) => {
    const body = priceSetSchema.parse(req.body);
    const branchId = enforceWriteBranch(req, reply, body.branchId);
    const book = await app.prisma.book.findUnique({ where: { id: body.bookId }, select: { unitPrice: true, title: true } });
    if (!book) return reply.code(404).send({ error: 'Product not found' });

    // The branch price is what the till's floor is measured against, so a cashier
    // who could lower it could also sell below the price the admin set.
    if (req.user.role === 'CASHIER') {
      if (body.priceWholesale !== undefined || body.priceSchool !== undefined || body.costPrice !== undefined) {
        return reply.code(403).send({ error: 'Only a manager can set wholesale, school or cost prices.' });
      }
      if (body.price != null && body.price < Number(book.unitPrice) - 0.01) {
        await auditRequest(app.prisma, req, {
          branchId, entity: 'stock.price', entityId: body.bookId, action: 'SET_PRICE_BLOCKED',
          details: { attempted: body.price, catalogue: Number(book.unitPrice) },
        });
        return reply.code(403).send({
          error: `${book.title} cannot be priced below the catalogue price of ${Number(book.unitPrice).toFixed(2)}. Ask a manager.`,
        });
      }
      if (body.price === null) {
        return reply.code(403).send({ error: 'Only a manager can clear a branch price.' });
      }
    }

    const existing = await app.prisma.stock.findUnique({ where: { branchId_bookId: { branchId, bookId: body.bookId } } });

    const patch: Record<string, unknown> = {};
    if (body.price !== undefined) patch.price = body.price;
    if (body.priceWholesale !== undefined) patch.priceWholesale = body.priceWholesale;
    if (body.priceSchool !== undefined) patch.priceSchool = body.priceSchool;
    if (body.costPrice !== undefined) patch.costPrice = body.costPrice;

    const updated = await app.prisma.stock.upsert({
      where: { branchId_bookId: { branchId, bookId: body.bookId } },
      create: { branchId, bookId: body.bookId, quantity: 0, ...patch },
      update: patch,
    });
    const money = (v: unknown) => (v == null ? null : Number(v));
    await writeAudit(app.prisma, {
      ...actor(req),
      branchId,
      entity: 'stock.price',
      entityId: body.bookId,
      action: body.price === null && Object.keys(patch).length === 1 ? 'CLEAR_PRICE' : 'SET_PRICE',
      details: {
        from: { retail: money(existing?.price), wholesale: money(existing?.priceWholesale), school: money(existing?.priceSchool), cost: money(existing?.costPrice) },
        to: { retail: money(updated.price), wholesale: money(updated.priceWholesale), school: money(updated.priceSchool), cost: money(updated.costPrice) },
      },
    });
    return updated;
  });

  // Receive stock (increment) as a movement event. Syncs idempotently to the cloud.
  app.post('/intake', { preHandler: requireCapability('stock.intake') }, async (req, reply) => {
    const body = intakeSchema.parse(req.body);
    const branchId = enforceWriteBranch(req, reply, body.branchId);
    const mergedProblem = await mergedProductProblem(app.prisma, [body.bookId]);
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });
    const result = await app.prisma.$transaction(async (tx) => {
      await recordMovement(tx, { branchId, bookId: body.bookId, delta: body.quantity, type: 'INTAKE', userId: req.user.id });
      const stock = await tx.stock.upsert({
        where: { branchId_bookId: { branchId, bookId: body.bookId } },
        create: { branchId, bookId: body.bookId, quantity: body.quantity },
        update: { quantity: { increment: body.quantity } },
      });
      return stock;
    });
    await auditRequest(app.prisma, req, {
      branchId,
      entity: 'stock.quantity',
      entityId: body.bookId,
      action: 'INTAKE',
      details: { quantity: body.quantity },
    });
    return result;
  });

  // Sheet for a monthly count: every stocked product with its system quantity.
  app.get('/take-sheet', { preHandler: requireRole('ADMIN', 'MANAGER', 'CASHIER') }, async (req, reply) => {
    const { branchId } = req.query as { branchId?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    if (scoped == null) return reply.code(400).send({ error: 'Choose a branch to count.' });
    const [books, stock] = await Promise.all([
      app.prisma.book.findMany({ where: { deletedAt: null }, orderBy: { title: 'asc' } }),
      app.prisma.stock.findMany({ where: { branchId: scoped } }),
    ]);
    const qty = new Map(stock.map((s) => [s.bookId, s.quantity]));
    return books.map((b) => ({
      sku: b.sku,
      title: b.title,
      category: standardCategory(b.category) ?? '',
      unit: b.unit,
      systemQty: qty.get(b.id) ?? 0,
    }));
  });

  /**
   * Apply a counted stock take. Each difference becomes an attributable ADJUST
   * movement, so the count is fully explained in the stock history.
   */
  app.post('/take', { preHandler: requireCapability('stock.quantity.edit') }, async (req, reply) => {
    const body = stockTakeSchema.parse(req.body);
    const branchId = enforceWriteBranch(req, reply, body.branchId);

    const skus = body.items.map((i) => i.sku.trim());
    // A sheet printed before a merge can still list the duplicate's SKU: its count belongs on
    // the product kept, which the sheet lists too, so the old line is reported, not applied.
    const books = await app.prisma.book.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true, mergedIntoId: true } });
    const keptSku = new Map(
      (await app.prisma.book.findMany({ where: { id: { in: books.flatMap((b) => (b.mergedIntoId == null ? [] : [b.mergedIntoId])) } }, select: { id: true, sku: true } })).map((b) => [b.id, b.sku]),
    );
    const mergedNote = new Map(books.filter((b) => b.mergedIntoId != null).map((b) => [b.sku, `${b.sku} (merged into ${keptSku.get(b.mergedIntoId!) ?? 'another product'}: count it there)`]));
    const bookBySku = new Map(books.filter((b) => b.mergedIntoId == null).map((b) => [b.sku, b.id]));

    const note = body.note?.trim() || `Stock take ${new Date().toISOString().slice(0, 10)}`;
    const results = {
      counted: 0, adjusted: 0, unchanged: 0, unknown: [] as string[], blocked: [] as string[], netUnits: 0,
      schedule: null as null | { completed: boolean; coverage: number; nextDue: Date; reason?: string },
    };

    // What the branch held before this count: a full count has to cover nearly all of it.
    const heldBefore = await app.prisma.stock.findMany({
      where: { branchId, quantity: { not: 0 }, book: { deletedAt: null } },
      select: { bookId: true },
    });
    const countedIds = new Set<number>();

    for (const item of body.items) {
      const sku = item.sku.trim();
      const bookId = bookBySku.get(sku);
      if (!bookId) {
        results.unknown.push(mergedNote.get(sku) ?? sku);
        continue;
      }
      results.counted += 1;
      countedIds.add(bookId);
      const existing = await app.prisma.stock.findUnique({ where: { branchId_bookId: { branchId, bookId } } });
      const before = existing?.quantity ?? 0;
      const delta = item.counted - before;
      if (delta === 0) {
        results.unchanged += 1;
        continue;
      }
      // A take is the legitimate periodic correction, but it must not be a way
      // around the daily limit on a product a cashier keeps revisiting.
      if (await adjustBlockedReason(req, branchId, bookId)) {
        results.blocked.push(sku);
        continue;
      }
      await app.prisma.$transaction(async (tx) => {
        await tx.stock.upsert({
          where: { branchId_bookId: { branchId, bookId } },
          create: { branchId, bookId, quantity: item.counted },
          update: { quantity: item.counted },
        });
        await recordMovement(tx, {
          branchId,
          bookId,
          delta,
          type: 'ADJUST',
          note: `${note}: ${before} -> ${item.counted}`,
          userId: req.user.id,
        });
      });
      results.adjusted += 1;
      results.netUnits += delta;
    }

    await writeAudit(app.prisma, {
      ...actor(req),
      branchId,
      entity: 'stock.quantity',
      action: 'STOCK_TAKE_BULK',
      details: { note, counted: results.counted, adjusted: results.adjusted, netUnits: results.netUnits, unknown: results.unknown.length, blocked: results.blocked.length },
    });

    // A full count while the branch's scheduled take is due completes it.
    const schedule = await app.prisma.stockTakeSchedule.findUnique({ where: { branchId } });
    if (schedule?.active) {
      const covered = heldBefore.filter((r) => countedIds.has(r.bookId)).length;
      const coverage = heldBefore.length === 0 ? (results.counted > 0 ? 1 : 0) : covered / heldBefore.length;
      const now = new Date();
      const opensAt = new Date(startOfDay(schedule.nextDue).getTime() - DUE_WINDOW_DAYS * 864e5);
      if (now < opensAt) {
        results.schedule = { completed: false, coverage, nextDue: schedule.nextDue, reason: 'not yet due' };
      } else if (coverage < FULL_COUNT_SHARE) {
        results.schedule = { completed: false, coverage, nextDue: schedule.nextDue, reason: 'not a full count' };
      } else {
        // A plain string on the SQLite (laptop) client, the enum on MySQL: same three values.
        const nextDue = nextDueAfter(schedule.nextDue, schedule.frequency as Frequency, now);
        await app.prisma.stockTakeSchedule.update({
          where: { branchId },
          data: { lastDoneAt: now, lastDoneById: req.user.id, nextDue },
        });
        await writeAudit(app.prisma, {
          ...actor(req), branchId, entity: 'stock.takeSchedule', entityId: schedule.id, action: 'COMPLETE',
          details: { wasDue: schedule.nextDue, nextDue, coverage: Math.round(coverage * 1000) / 10, counted: results.counted },
        });
        results.schedule = { completed: true, coverage, nextDue };
      }
    }
    return results;
  });

  // Every branch's stock take schedule (non-admins: their own), with how it stands today.
  app.get('/take-schedules', async (req, reply) => {
    const mine = branchScope(req, reply, undefined);
    const branches = await app.prisma.branch.findMany({
      where: { deletedAt: null, ...(mine ? { id: mine } : {}) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, stockTakeSchedule: true },
    });
    const doneBy = await app.prisma.user.findMany({
      where: { id: { in: branches.map((b) => b.stockTakeSchedule?.lastDoneById).filter((x): x is number => x != null) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(doneBy.map((u) => [u.id, u.name]));
    return branches.map((b) => {
      const s = b.stockTakeSchedule;
      return {
        branchId: b.id,
        branchName: b.name,
        frequency: s?.frequency ?? null,
        nextDue: s?.nextDue ?? null,
        active: s?.active ?? false,
        lastDoneAt: s?.lastDoneAt ?? null,
        lastDoneBy: s?.lastDoneById != null ? nameOf.get(s.lastDoneById) ?? null : null,
        status: scheduleStatus(s),
        daysUntilDue: s ? daysUntil(s.nextDue) : null,
      };
    });
  });

  // Set or change a branch's schedule. Admin only: it decides when every branch counts.
  app.put('/take-schedules/:branchId', { preHandler: requireRole('ADMIN') }, async (req, reply) => {
    const branchId = Number((req.params as { branchId: string }).branchId);
    if (!Number.isInteger(branchId)) return reply.code(400).send({ error: 'Invalid branch' });
    const body = scheduleSchema.parse(req.body);
    const branch = await app.prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, name: true } });
    if (!branch) return reply.code(404).send({ error: 'Branch not found' });
    const nextDue = new Date(`${body.nextDue}T00:00:00`);
    if (Number.isNaN(nextDue.getTime())) return reply.code(400).send({ error: 'Invalid date' });
    const before = await app.prisma.stockTakeSchedule.findUnique({ where: { branchId } });
    const saved = await app.prisma.stockTakeSchedule.upsert({
      where: { branchId },
      create: { branchId, frequency: body.frequency, nextDue, active: body.active },
      update: { frequency: body.frequency, nextDue, active: body.active },
    });
    await auditRequest(app.prisma, req, {
      branchId, entity: 'stock.takeSchedule', entityId: saved.id, action: before ? 'UPDATE' : 'CREATE',
      details: {
        branch: branch.name,
        from: before ? { frequency: before.frequency, nextDue: before.nextDue, active: before.active } : null,
        to: { frequency: saved.frequency, nextDue: saved.nextDue, active: saved.active },
      },
    });
    return saved;
  });

  // Stock movement history — the audit trail behind every quantity change.
  app.get('/movements', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { branchId, bookId, from, to, limit } = req.query as {
      branchId?: string; bookId?: string; from?: string; to?: string; limit?: string;
    };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const rows = await app.prisma.stockMovement.findMany({
      where: {
        branchId: scoped,
        bookId: bookId ? Number(bookId) : undefined,
        createdAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined },
      },
      include: {
        book: { select: { title: true, sku: true } },
        branch: { select: { name: true } },
        user: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Number(limit) || 500, 2000),
    });
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      branch: r.branch.name,
      title: r.book.title,
      sku: r.book.sku,
      delta: r.delta,
      type: r.type,
      note: r.note,
      user: r.user?.name ?? 'System',
    }));
  });

  /**
   * Save a batch of edits from the products grid: purchase cost, retail, wholesale and
   * school prices, and quantities. With a branch, prices are that branch's own (blank clears them back
   * to the catalogue) and quantities are set like a stock take. Without one, the
   * catalogue prices are edited — admins only, since they apply to every branch.
   * All or nothing: a batch that fails part-way changes nothing.
   */
  app.post('/grid', { preHandler: requireCapability('product.gridEdit') }, async (req, reply) => {
    const body = gridSchema.parse(req.body);
    // Quantities sync from a laptop; names and prices do not.
    if (onLaptop && body.rows.some((r) => [r.title, r.price, r.priceWholesale, r.priceSchool, r.costPrice].some((v) => v !== undefined))) {
      return reply.code(409).send({ error: PRODUCTS_ON_MAIN_SITE });
    }
    const mergedProblem = await mergedProductProblem(app.prisma, body.rows.map((r) => r.bookId));
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });
    const catalogue = body.branchId == null;
    if (catalogue && !isAdmin(req)) {
      return reply.code(403).send({ error: 'Catalogue prices apply to every branch, so only an administrator can change them. Choose your branch.' });
    }
    const branchId = catalogue ? null : enforceWriteBranch(req, reply, body.branchId);
    if (catalogue && body.rows.some((r) => r.quantity !== undefined || r.add !== undefined)) {
      return reply.code(400).send({ error: 'Quantities belong to a branch. Choose a branch to edit them.' });
    }
    // A name is the catalogue's, shown at every branch: an administrator's change, as catalogue prices are.
    if (body.rows.some((r) => r.title !== undefined) && !isAdmin(req)) {
      return reply.code(403).send({ error: 'Product names are shared by every branch, so only an administrator can rename products.' });
    }
    if (body.rows.some((r) => r.quantity !== undefined && r.add !== undefined)) {
      return reply.code(400).send({ error: 'A product can have its quantity set or stock added in one save, not both.' });
    }
    // Adding stock is receiving goods: the same right as the stock intake page.
    if (body.rows.some((r) => r.add !== undefined) && !(await can(app.prisma, req.user, 'stock.intake'))) {
      return reply.code(403).send({ error: 'You do not have permission to receive stock.' });
    }
    if (catalogue && body.rows.some((r) => r.price === null)) {
      return reply.code(400).send({ error: 'Every product needs a retail price in the catalogue.' });
    }
    if (catalogue && body.rows.some((r) => r.costPrice === null)) {
      return reply.code(400).send({ error: 'A catalogue cost cannot be cleared. Enter what the product costs.' });
    }
    // Same rule as the stock page: cost drives COGS and profit, so it is a manager's figure.
    if (req.user.role === 'CASHIER' && body.rows.some((r) => r.costPrice !== undefined)) {
      return reply.code(403).send({ error: 'Only a manager can set cost prices.' });
    }

    const ids = [...new Set(body.rows.map((r) => r.bookId))];
    const books = await app.prisma.book.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, sku: true, title: true, unitPrice: true, priceWholesale: true, priceSchool: true, costPrice: true },
    });
    const bookById = new Map(books.map((b) => [b.id, b]));
    const missing = ids.filter((id) => !bookById.has(id));
    if (missing.length) return reply.code(400).send({ error: `Unknown or archived product(s): ${missing.join(', ')}` });

    const money = (v: unknown) => (v == null ? null : Number(v));
    const same = (a: unknown, b: unknown) => money(a) === money(b);
    const summary = { products: 0, prices: 0, costs: 0, quantities: 0, netUnits: 0, received: 0, receivedUnits: 0, renamed: 0 };

    await app.prisma.$transaction(async (tx) => {
      const shelf = branchId == null ? [] : await tx.stock.findMany({ where: { branchId, bookId: { in: ids } } });
      const shelfByBook = new Map(shelf.map((s) => [s.bookId, s]));

      for (const sent of body.rows) {
        // Round the prices now (see lib/priceRounding.ts) so the change check and the audit trail
        // use what is stored. A tier is capped by the retail price it sits under: the row's own,
        // else the branch price, else the catalogue's. Cost is not rounded.
        const bk = bookById.get(sent.bookId);
        const shelfPrice = catalogue || sent.price === null ? null : shelfByBook.get(sent.bookId)?.price;
        const row = bk ? roundCatalogue('Stock', sent, { retail: Number(shelfPrice ?? bk.unitPrice) }) : sent;
        let touched = false;
        // The name lives on the product itself, whichever branch the grid is showing.
        const book = bookById.get(row.bookId)!;
        if (row.title !== undefined && row.title !== book.title) {
          await tx.book.update({ where: { id: book.id }, data: { title: row.title } });
          await writeAudit(tx, {
            ...actor(req), entity: 'book', entityId: book.id, action: 'GRID_RENAME',
            details: { sku: book.sku, from: book.title, to: row.title },
          });
          summary.renamed += 1;
          touched = true;
        }
        if (catalogue) {
          const b = bookById.get(row.bookId)!;
          const patch: Record<string, number | null> = {};
          if (row.price !== undefined && !same(row.price, b.unitPrice)) patch.unitPrice = row.price;
          if (row.priceWholesale !== undefined && !same(row.priceWholesale, b.priceWholesale)) patch.priceWholesale = row.priceWholesale;
          if (row.priceSchool !== undefined && !same(row.priceSchool, b.priceSchool)) patch.priceSchool = row.priceSchool;
          const costChanges = row.costPrice != null && !same(row.costPrice, b.costPrice);
          if (costChanges) patch.costPrice = row.costPrice!;
          // A tier that sat under the old retail price follows a lower one down (lib/priceRounding.ts).
          if ('unitPrice' in patch) settleTiers(patch, b, Number(b.unitPrice), patch.unitPrice);
          if (Object.keys(patch).length) {
            await tx.book.update({ where: { id: b.id }, data: patch });
            await writeAudit(tx, {
              ...actor(req), entity: 'book', entityId: b.id, action: 'GRID_SET_PRICE',
              details: {
                sku: b.sku,
                from: { cost: money(b.costPrice), retail: money(b.unitPrice), wholesale: money(b.priceWholesale), school: money(b.priceSchool) },
                to: {
                  cost: money(patch.costPrice ?? b.costPrice),
                  retail: money(patch.unitPrice ?? b.unitPrice),
                  wholesale: money('priceWholesale' in patch ? patch.priceWholesale : b.priceWholesale),
                  school: money('priceSchool' in patch ? patch.priceSchool : b.priceSchool),
                },
              },
            });
            if (costChanges) summary.costs += 1;
            if (Object.keys(patch).some((k) => k !== 'costPrice')) summary.prices += 1;
            touched = true;
          }
        } else {
          const existing = shelfByBook.get(row.bookId);
          const patch: Record<string, number | null> = {};
          if (row.price !== undefined && !same(row.price, existing?.price)) patch.price = row.price;
          if (row.priceWholesale !== undefined && !same(row.priceWholesale, existing?.priceWholesale)) patch.priceWholesale = row.priceWholesale;
          if (row.priceSchool !== undefined && !same(row.priceSchool, existing?.priceSchool)) patch.priceSchool = row.priceSchool;
          const costChanges = row.costPrice !== undefined && !same(row.costPrice, existing?.costPrice);
          if (costChanges) patch.costPrice = row.costPrice ?? null;
          if ('price' in patch && existing) {
            const cat = Number(bookById.get(row.bookId)!.unitPrice);
            settleTiers(patch, existing, existing.price != null ? Number(existing.price) : cat, patch.price ?? cat);
          }
          const before = existing?.quantity ?? 0;
          const qtyChanges = row.quantity !== undefined && row.quantity !== before;
          const adds = row.add ?? 0;
          if (!Object.keys(patch).length && !qtyChanges && adds === 0) {
            if (touched) summary.products += 1; // a rename only
            continue;
          }

          const saved = await tx.stock.upsert({
            where: { branchId_bookId: { branchId: branchId!, bookId: row.bookId } },
            create: { branchId: branchId!, bookId: row.bookId, quantity: qtyChanges ? row.quantity! : adds, ...patch },
            update: {
              ...patch,
              ...(qtyChanges ? { quantity: row.quantity } : adds > 0 ? { quantity: { increment: adds } } : {}),
            },
          });
          if (adds > 0) {
            // Read back from the increment itself, so a sale landing meanwhile cannot make the note wrong.
            const after = saved.quantity;
            await recordMovement(tx, {
              branchId: branchId!, bookId: row.bookId, delta: adds, type: 'INTAKE',
              note: `Grid intake: ${after - adds} + ${adds}`, userId: req.user.id,
            });
            await writeAudit(tx, {
              ...actor(req), branchId, entity: 'stock.quantity', entityId: row.bookId, action: 'INTAKE',
              details: { sku: bookById.get(row.bookId)!.sku, quantity: adds, from: after - adds, to: after, via: 'grid' },
            });
            summary.received += 1;
            summary.receivedUnits += adds;
          }
          if (Object.keys(patch).length) {
            await writeAudit(tx, {
              ...actor(req), branchId, entity: 'stock.price', entityId: row.bookId, action: 'GRID_SET_PRICE',
              details: {
                sku: bookById.get(row.bookId)!.sku,
                from: { cost: money(existing?.costPrice), retail: money(existing?.price), wholesale: money(existing?.priceWholesale), school: money(existing?.priceSchool) },
                to: {
                  cost: money('costPrice' in patch ? patch.costPrice : existing?.costPrice),
                  retail: money('price' in patch ? patch.price : existing?.price),
                  wholesale: money('priceWholesale' in patch ? patch.priceWholesale : existing?.priceWholesale),
                  school: money('priceSchool' in patch ? patch.priceSchool : existing?.priceSchool),
                },
              },
            });
            if (costChanges) summary.costs += 1;
            if (Object.keys(patch).some((k) => k !== 'costPrice')) summary.prices += 1;
          }
          if (qtyChanges) {
            const delta = row.quantity! - before;
            await recordMovement(tx, {
              branchId: branchId!, bookId: row.bookId, delta, type: 'ADJUST',
              note: `Grid edit: ${before} -> ${row.quantity}`, userId: req.user.id,
            });
            await writeAudit(tx, {
              ...actor(req), branchId, entity: 'stock.quantity', entityId: row.bookId, action: 'GRID_SET_QTY',
              details: { sku: bookById.get(row.bookId)!.sku, from: before, to: row.quantity, delta },
            });
            summary.quantities += 1;
            summary.netUnits += delta;
          }
          touched = true;
        }
        if (touched) summary.products += 1;
      }
    }, { timeout: 120_000 });
    // Names and catalogue prices may have changed in that transaction.
    invalidateCatalogue();

    return summary;
  });

  // Move stock between branches. Recorded as a paired OUT/IN movement.
  app.post('/transfer', { preHandler: [requireRole('ADMIN', 'MANAGER'), transfersNotOnBranchLaptop] }, async (req, reply) => {
    const body = transferSchema.parse(req.body);
    const mergedProblem = await mergedProductProblem(app.prisma, [body.bookId]);
    if (mergedProblem) return reply.code(409).send({ error: mergedProblem });
    if (body.fromBranchId === body.toBranchId) return reply.code(400).send({ error: 'Choose two different branches.' });
    // Managers may only send stock out of their own branch; admins may move any.
    const fromBranchId = enforceWriteBranch(req, reply, body.fromBranchId);

    const source = await app.prisma.stock.findUnique({ where: { branchId_bookId: { branchId: fromBranchId, bookId: body.bookId } } });
    if (!source || source.quantity < body.quantity) {
      return reply.code(400).send({ error: `Not enough stock to transfer. On hand: ${source?.quantity ?? 0}.` });
    }
    const target = await app.prisma.branch.findUnique({ where: { id: body.toBranchId }, select: { id: true } });
    if (!target) return reply.code(404).send({ error: 'Destination branch not found' });

    return app.prisma.$transaction(async (tx) => {
      const out = await tx.stock.update({
        where: { branchId_bookId: { branchId: fromBranchId, bookId: body.bookId } },
        data: { quantity: { decrement: body.quantity } },
      });
      await tx.stock.upsert({
        where: { branchId_bookId: { branchId: body.toBranchId, bookId: body.bookId } },
        create: { branchId: body.toBranchId, bookId: body.bookId, quantity: body.quantity },
        update: { quantity: { increment: body.quantity } },
      });
      const note = body.note?.trim() || 'Branch transfer';
      await recordMovement(tx, {
        branchId: fromBranchId, bookId: body.bookId, delta: -body.quantity, type: 'TRANSFER_OUT', note, userId: req.user.id, originBranchId: fromBranchId,
      });
      await recordMovement(tx, {
        branchId: body.toBranchId, bookId: body.bookId, delta: body.quantity, type: 'TRANSFER_IN', note, userId: req.user.id, originBranchId: fromBranchId,
      });
      await writeAudit(tx, {
        ...actor(req),
        branchId: fromBranchId,
        entity: 'stock.transfer',
        entityId: body.bookId,
        action: 'TRANSFER',
        details: { from: fromBranchId, to: body.toBranchId, quantity: body.quantity, note },
      });
      return { ok: true, remaining: out.quantity };
    });
  });
}
