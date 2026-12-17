import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authGuard, requireRole, branchScope, enforceWriteBranch } from '../middleware/authGuard.js';
import { refuseCopy, saleNo } from '../lib/copies.js';
import { SYNC_ROLE, enqueueOutbox } from '../lib/outbox.js';
import { actor, writeAudit } from '../lib/audit.js';
import { CASHIER_TIERS, cashierMaxDiscountPct } from '../lib/salesPolicy.js';
import { can } from '../middleware/permissions.js';
import { isMockMode } from '../lib/mpesa.js';
import { packPrice, packsByBook, recentPack, round2, sameUnit } from '../lib/packs.js';

/**
 * `quantity` is always in the product's own unit, the one stock is counted in. A line sold by
 * the pack says so in `pack`: 2 dozen is quantity 24 with a pack of 12 at the price of one
 * dozen, and the line costs 2 x that price, to the cent.
 */
const saleItemSchema = z
  .object({
    bookId: z.number().int(),
    quantity: z.number().int().positive(),
    unitPrice: z.number().nonnegative(),
    pack: z.object({ unit: z.string().min(1).max(40), size: z.number().int().min(2).max(10_000), price: z.number().nonnegative().max(100_000_000) }).optional(),
  })
  .refine((i) => !i.pack || i.quantity % i.pack.size === 0, { message: 'A line sold by the pack must be whole packs.' })
  .transform((i) => (i.pack ? { ...i, unitPrice: round2(i.pack.price / i.pack.size) } : i));
type SaleItemInput = z.infer<typeof saleItemSchema>;
const lineAmount = (i: SaleItemInput) => (i.pack ? (i.quantity / i.pack.size) * i.pack.price : i.quantity * i.unitPrice);

const saleSchema = z.object({
  branchId: z.number().int().optional(),
  paymentMethod: z.enum(['CASH', 'MPESA', 'CARD']).default('CASH'),
  priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).default('RETAIL'),
  mpesaRef: z.string().optional(),
  discount: z.number().nonnegative().default(0),
  discountReason: z.string().max(190).optional(),
  items: z.array(saleItemSchema).min(1),
  /**
   * Supplied by a till that recorded this sale offline. Replaying the same id
   * returns the sale that already exists instead of ringing it up again, so a
   * retry on a flaky connection cannot charge the customer twice.
   */
  uuid: z.string().uuid().optional(),
  /**
   * Set by the till on a sale it queued while offline. The goods have already
   * left the shop, so a stock shortfall is recorded rather than refused — the
   * till drops a refused sale, and the takings would vanish with it.
   */
  recordedOffline: z.boolean().optional(),
  /** The sale this one replaces, when it was reopened in the till to be corrected. */
  correctionOf: z.number().int().positive().optional(),
});

/** Raised inside the sale transaction when a line's stock ran out after the pre-check. */
class StockRaceError extends Error {}

const voidSchema = z.object({ reason: z.string().trim().min(3).max(200) });

const paymentFixSchema = z.object({
  paymentMethod: z.enum(['CASH', 'MPESA', 'CARD']),
  mpesaRef: z.string().optional(),
  reason: z.string().trim().min(3).max(150),
});

/** Who rang a sale up. Never `user: true` — that would send the password hash. */
const SALE_USER = { select: { id: true, name: true } } as const;

/** How long after ringing a sale up a cashier may reopen it in the till. */
const REOPEN_WINDOW_MIN = 30;

/** Same calendar day on this machine's clock (the shop's time zone). */
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

type Tx = Prisma.TransactionClient;

/**
 * Void a sale inside a transaction: claim it, return its stock, tell the cloud when on a
 * laptop, and audit. Returns false when someone else voided it first.
 */
async function voidSaleTx(
  tx: Tx,
  sale: { id: number; uuid: string; branchId: number; total: Prisma.Decimal; items: Array<{ bookId: number; quantity: number }> },
  userId: number,
  reason: string,
  auditAction: 'VOID' | 'REOPEN' = 'VOID',
): Promise<boolean> {
  // Claim the void inside the transaction. Two managers voiding at once would
  // otherwise both pass the caller's check and return the stock twice.
  const voidedAt = new Date();
  const { count } = await tx.sale.updateMany({
    where: { id: sale.id, voidedAt: null },
    data: { voidedAt, voidedById: userId, voidReason: reason },
  });
  if (count === 0) return false;
  for (const item of sale.items) {
    await tx.stock.upsert({
      where: { branchId_bookId: { branchId: sale.branchId, bookId: item.bookId } },
      create: { branchId: sale.branchId, bookId: item.bookId, quantity: item.quantity },
      update: { quantity: { increment: item.quantity } },
    });
    await tx.stockMovement.create({
      data: {
        branchId: sale.branchId,
        bookId: item.bookId,
        delta: item.quantity,
        type: 'VOID',
        note: `Void of sale #${sale.id}: ${reason}`,
        userId,
        originBranchId: sale.branchId,
      },
    });
  }
  // On a branch, tell the cloud: without this a void made on the laptop stayed
  // there, and the cloud kept the revenue and never returned the stock. The event
  // has its own id because the runner matches results by uuid and the sale's own
  // event may be in the same batch.
  if (SYNC_ROLE === 'branch') {
    const voider = await tx.user.findUnique({ where: { id: userId }, select: { uuid: true } });
    await enqueueOutbox(tx, 'saleVoid', randomUUID(), {
      saleUuid: sale.uuid,
      voidedByUuid: voider?.uuid ?? null,
      reason,
      voidedAt,
    });
  }
  await writeAudit(tx, {
    userId,
    branchId: sale.branchId,
    entity: 'sale',
    entityId: sale.id,
    action: auditAction,
    details: { reason, total: Number(sale.total), items: sale.items.length },
  });
  return true;
}

/**
 * Check an M-Pesa code typed at the till: until Daraja STK is live it is the only proof
 * of payment, so it must look like a Safaricom code and must not pay for another sale.
 * Returns the cleaned code, or an error for the cashier.
 */
async function checkMpesaRef(
  prisma: FastifyInstance['prisma'],
  raw: string | undefined,
  exceptSaleId?: number,
): Promise<{ ref: string | undefined; error?: string; status?: number; otherSaleId?: number }> {
  const ref = raw?.replace(/\s+/g, '').toUpperCase() || undefined;
  if (isMockMode() && !(ref && /^[A-Z0-9]{10}$/.test(ref))) {
    return { ref, error: 'Enter the 10-character M-Pesa transaction code.', status: 400 };
  }
  if (ref) {
    const used = await prisma.sale.findFirst({
      where: { mpesaRef: ref, voidedAt: null, ...(exceptSaleId ? { id: { not: exceptSaleId } } : {}) },
      select: { id: true },
    });
    if (used) return { ref, error: `That M-Pesa code is already on sale ${saleNo(used.id)}.`, status: 409, otherSaleId: used.id };
  }
  return { ref };
}

export async function saleRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);

  app.get('/', async (req, reply) => {
    const { branchId, from, to } = req.query as { branchId?: string; from?: string; to?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    return app.prisma.sale.findMany({
      where: { branchId: scoped, createdAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined } },
      include: { items: { include: { book: true } }, branch: true, user: SALE_USER, voidedBy: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  });

  app.post('/', async (req, reply) => {
    const body = saleSchema.parse(req.body);
    const branchId = enforceWriteBranch(req, reply, body.branchId);

    if (body.uuid) {
      const already = await app.prisma.sale.findUnique({
        where: { uuid: body.uuid },
        include: { items: { include: { book: true } }, branch: true, user: SALE_USER },
      });
      // Replay only into the same branch; a uuid must not reveal another branch's sale.
      if (already && already.branchId !== branchId) return reply.code(409).send({ error: 'Sale id already used' });
      if (already) return reply.code(200).send(already);
    }

    // Until Daraja STK is live the customer pays the till themselves and the cashier
    // types the code from their SMS, so the code is the only proof of payment: it must
    // look like a Safaricom code and must not already pay for another sale. A sale the
    // till recorded offline is kept regardless (the goods are gone and a refusal would
    // drop it from the till's queue); a bad or reused code there is audited instead.
    const offline = body.recordedOffline === true;
    let mpesaRef = body.mpesaRef;
    let mpesaFlag: { mpesaRef: string | null; problem: string; otherSaleId?: number } | null = null;
    if (body.paymentMethod === 'MPESA') {
      const check = await checkMpesaRef(app.prisma, body.mpesaRef);
      mpesaRef = check.ref;
      if (check.error) {
        if (!offline) return reply.code(check.status ?? 400).send({ error: check.error });
        mpesaFlag = check.otherSaleId
          ? { mpesaRef: mpesaRef ?? null, problem: 'duplicate', otherSaleId: check.otherSaleId }
          : { mpesaRef: mpesaRef ?? null, problem: 'invalid' };
      }
    }

    const subtotal = round2(body.items.reduce((s, i) => s + lineAmount(i), 0));
    const discount = round2(Math.min(body.discount, subtotal));
    if (body.discount > subtotal + 0.01) {
      return reply.code(400).send({ error: 'The discount cannot be more than the sale total.' });
    }
    const total = round2(subtotal - discount);

    // Lower price tiers and discounts past the cap are capabilities: managers hold both
    // by default, and an admin can grant either to a person (Administration → Permissions).
    if (!(CASHIER_TIERS as readonly string[]).includes(body.priceTier) && !(await can(app.prisma, req.user, 'sale.tierPrice'))) {
      await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', action: 'TIER_BLOCKED', details: { priceTier: body.priceTier, subtotal } });
      return reply.code(403).send({ error: 'Wholesale and school prices need permission. Sell at retail, or ask a manager.' });
    }
    if (discount > 0 && !(await can(app.prisma, req.user, 'sale.discount'))) {
      const maxPct = cashierMaxDiscountPct();
      if (discount > round2((subtotal * maxPct) / 100) + 0.01) {
        await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', action: 'DISCOUNT_BLOCKED', details: { discount, subtotal, maxPct } });
        return reply.code(403).send({ error: `You can discount at most ${maxPct}% of the sale (${round2((subtotal * maxPct) / 100).toFixed(2)}). Ask a manager for more.` });
      }
    }

    // A sale the till recorded offline may name a product merged since: book it to the
    // product kept rather than refuse it (the goods are already gone).
    if (offline) {
      for (const item of body.items) {
        let row = await app.prisma.book.findUnique({ where: { id: item.bookId }, select: { id: true, mergedIntoId: true } });
        for (let hops = 0; row?.mergedIntoId != null && hops < 10; hops++) {
          row = await app.prisma.book.findUnique({ where: { id: row.mergedIntoId }, select: { id: true, mergedIntoId: true } });
        }
        if (row) item.bookId = row.id;
      }
    }

    // Snapshot each book's current cost for accurate historical P&L.
    const books = await app.prisma.book.findMany({
      where: { id: { in: body.items.map((i) => i.bookId) } },
      select: { id: true, uuid: true, title: true, costPrice: true, unitPrice: true, priceWholesale: true, priceSchool: true, mergedIntoId: true },
    });
    const bookById = new Map(books.map((b) => [b.id, b]));
    // A till opened before a merge can still hold the duplicate: point the cashier at the product kept.
    const merged = books.find((b) => b.mergedIntoId != null);
    if (merged) {
      const into = await app.prisma.book.findUnique({ where: { id: merged.mergedIntoId! }, select: { title: true, sku: true } });
      return reply.code(409).send({
        error: `${merged.title} was merged into ${into ? `${into.title} (${into.sku})` : 'another product'}. Remove it from the cart and add that product instead.`,
      });
    }

    // The till may charge above the configured price. Going below it needs `sale.belowPrice`:
    // admins have it, and an admin can grant it to a person (Administration → Permissions).
    const overrides = await app.prisma.stock.findMany({
      where: { branchId, bookId: { in: body.items.map((i) => i.bookId) } },
      select: { bookId: true, quantity: true, price: true, priceWholesale: true, priceSchool: true, costPrice: true },
    });
    const overrideByBook = new Map(overrides.map((o) => [o.bookId, o]));
    const packs = body.items.some((i) => i.pack) ? await packsByBook(app.prisma, body.items.map((i) => i.bookId)) : null;
    const packsChanged: Array<{ bookId: number; unit: string; size: number; price: number }> = [];
    const underpriced: Array<{ bookId: number; title: string; unit?: string; price: number; setPrice: number; quantity: number }> = [];
    const unpriced: string[] = [];
    /** Offline lines sold by a pack nobody has a record of: never taken below their pieces' price. */
    let unknownPackBelow = false;
    for (const item of body.items) {
      const book = bookById.get(item.bookId);
      if (!book) return reply.code(400).send({ error: `Unknown product in the sale (id ${item.bookId}).` });
      const branchPrices = overrideByBook.get(item.bookId);
      // A branch price beats the catalogue at every tier; anything the branch has
      // not set falls back to the catalogue, and the tiers fall back to retail.
      const retail = Number(branchPrices?.price ?? book.unitPrice);
      const pieceFloor =
        body.priceTier === 'WHOLESALE' ? Number(branchPrices?.priceWholesale ?? book.priceWholesale ?? retail)
        : body.priceTier === 'SCHOOL' ? Number(branchPrices?.priceSchool ?? book.priceSchool ?? retail)
        : retail;
      let floor = pieceFloor;
      let unknownPack = false;
      if (item.pack) {
        const sold = item.pack;
        const now = packs?.get(item.bookId) ?? [];
        // An offline sale may name the unit as it was before it was renamed: the size finds it.
        const pack = now.find((p) => sameUnit(p.unit, sold.unit) && p.size === sold.size) ?? (offline ? now.find((p) => p.size === sold.size) : undefined);
        if (pack) floor = packPrice(pack, body.priceTier, pieceFloor);
        else if (!offline) {
          return reply.code(409).send({ error: `${book.title} is no longer sold as ${sold.unit} of ${sold.size}. Remove it from the cart, refresh the till and add it again.` });
        } else {
          // Sold while offline by a pack changed since: the goods are gone, so it is kept at the price
          // that pack had, and flagged. A pack there is no record of is held to its pieces' price.
          const old = await recentPack(app.prisma, item.bookId, sold.size);
          floor = old ? packPrice(old, body.priceTier, pieceFloor) : round2(pieceFloor * sold.size);
          unknownPack = !old;
          packsChanged.push({ bookId: item.bookId, ...sold });
        }
      }
      // A floor of zero means nobody has priced this product, and the check
      // below would wave anything through — including giving it away.
      if (floor <= 0) {
        unpriced.push(book.title);
        continue;
      }
      // Tolerate rounding noise from the client, but nothing more.
      const price = item.pack?.price ?? item.unitPrice;
      if (price < floor - 0.01) {
        if (unknownPack) unknownPackBelow = true;
        underpriced.push({
          bookId: item.bookId, title: book.title, unit: item.pack?.unit, price, setPrice: round2(floor),
          quantity: item.pack ? item.quantity / item.pack.size : item.quantity,
        });
      }
    }
    if (unpriced.length > 0) {
      return reply.code(400).send({
        error: `No price is set for: ${unpriced.join('; ')}. Set a price before selling.`,
      });
    }
    let belowAllowed = true;
    if (underpriced.length > 0) {
      belowAllowed = await can(app.prisma, req.user, 'sale.belowPrice');
      // The till applied the rule when it sold offline, but the price or the permission may have
      // changed since, or someone else may be signed in as it is sent. The goods are gone and a
      // refusal would drop the sale and its takings, so it is kept and marked for the owner.
      if (!belowAllowed && (!offline || unknownPackBelow)) {
        const list = underpriced.map((u) => `${u.title} (minimum ${u.setPrice.toFixed(2)}${u.unit ? ` per ${u.unit}` : ''})`).join('; ');
        return reply.code(400).send({ error: `These items are priced below the set price: ${list}. An administrator can give you permission to sell below it.` });
      }
      // Below the set price is a decision; nothing at all is a price left out.
      const free = underpriced.filter((u) => round2(u.price) <= 0);
      if (free.length > 0) return reply.code(400).send({ error: `Enter a price for: ${free.map((u) => u.title).join('; ')}.` });
    }

    // Never sell what the branch does not have. The till already limits the basket
    // to what it last saw on the shelf; this catches a stale screen, and the
    // conditional decrement below catches two tills selling the last copy at once.
    const wanted = new Map<number, number>();
    for (const i of body.items) wanted.set(i.bookId, (wanted.get(i.bookId) ?? 0) + i.quantity);
    const short = [...wanted].filter(([bookId, qty]) => (overrideByBook.get(bookId)?.quantity ?? 0) < qty);
    if (short.length > 0 && !offline) {
      const detail = short
        .map(([bookId, qty]) => `${bookById.get(bookId)?.title ?? `#${bookId}`} (asked ${qty}, on hand ${overrideByBook.get(bookId)?.quantity ?? 0})`)
        .join('; ');
      return reply.code(400).send({ error: `Not enough stock — ${detail}. Refresh the till.` });
    }
    const oversold: Array<{ bookId: number; quantity: number }> = [];

    let alreadyExisted = false;
    const sale = await app.prisma
      .$transaction(async (tx) => {
        const created = await tx.sale.create({
        data: {
          uuid: body.uuid,
          branchId,
          userId: req.user.id,
          originBranchId: branchId,
          paymentMethod: body.paymentMethod,
          priceTier: body.priceTier,
          mpesaRef,
          subtotal,
          discount,
          discountReason: discount > 0 ? body.discountReason?.trim() || null : null,
          total,
          items: {
            create: body.items.map((i) => ({
              bookId: i.bookId,
              quantity: i.quantity,
              unitPrice: i.unitPrice,
              ...(i.pack ? { packUnit: i.pack.unit, packSize: i.pack.size, packPrice: i.pack.price } : {}),
              // What this branch paid, when it has its own cost.
              costPrice: Number(overrideByBook.get(i.bookId)?.costPrice ?? bookById.get(i.bookId)?.costPrice ?? 0),
            })),
          },
        },
        include: { items: true },
      });

      for (const item of body.items) {
        const { count } = await tx.stock.updateMany({
          where: { branchId, bookId: item.bookId, quantity: { gte: item.quantity } },
          data: { quantity: { decrement: item.quantity } },
        });
        if (count === 0) {
          if (!offline) throw new StockRaceError();
          // Already handed over while offline: record it, and let the shortfall show.
          await tx.stock.upsert({
            where: { branchId_bookId: { branchId, bookId: item.bookId } },
            create: { branchId, bookId: item.bookId, quantity: -item.quantity },
            update: { quantity: { decrement: item.quantity } },
          });
          oversold.push({ bookId: item.bookId, quantity: item.quantity });
        }
        // Audit trail: every stock change is an explicit, attributable event.
        await tx.stockMovement.create({
          data: {
            branchId,
            bookId: item.bookId,
            delta: -item.quantity,
            type: 'SALE',
            note: `Sale #${created.id}`,
            userId: req.user.id,
            originBranchId: branchId,
          },
        });
      }

      if (SYNC_ROLE === 'branch') {
        const [branch, user] = await Promise.all([
          tx.branch.findUnique({ where: { id: branchId }, select: { uuid: true } }),
          tx.user.findUnique({ where: { id: req.user.id }, select: { uuid: true } }),
        ]);
        await enqueueOutbox(tx, 'sale', created.uuid, {
          branchUuid: branch?.uuid,
          userUuid: user?.uuid,
          subtotal,
          discount,
          discountReason: created.discountReason,
          total,
          paymentMethod: created.paymentMethod,
          priceTier: created.priceTier,
          mpesaRef: created.mpesaRef,
          createdAt: created.createdAt,
          items: created.items.map((i) => ({
            uuid: i.uuid,
            bookUuid: bookById.get(i.bookId)?.uuid,
            quantity: i.quantity,
            unitPrice: Number(i.unitPrice),
            costPrice: Number(i.costPrice),
            ...(i.packUnit ? { packUnit: i.packUnit, packSize: i.packSize, packPrice: Number(i.packPrice) } : {}),
          })),
        });
      }
      return created;
      })
      .catch(async (e) => {
        // Two replays of the same offline sale can both pass the existence check
        // above and race to here. The unique index is the real arbiter: whichever
        // loses returns the sale the winner created rather than failing.
        if (body.uuid && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          const existing = await app.prisma.sale.findUnique({
            where: { uuid: body.uuid },
            include: { items: { include: { book: true } }, branch: true, user: SALE_USER },
          });
          if (existing && existing.branchId === branchId) {
            alreadyExisted = true;
            return existing;
          }
        }
        throw e;
      })
      .catch((e) => {
        if (e instanceof StockRaceError) return null;
        throw e;
      });
    if (!sale) {
      return reply.code(400).send({ error: 'Not enough stock — another sale took the last units. Refresh the till.' });
    }

    // A replay must not be audited or counted a second time.
    if (alreadyExisted) return reply.code(200).send(sale);

    await writeAudit(app.prisma, {
      ...actor(req),
      branchId,
      entity: 'sale',
      entityId: sale.id,
      action: 'CREATE',
      details: {
        total, subtotal, discount, discountReason: body.discountReason ?? null, paymentMethod: body.paymentMethod, priceTier: body.priceTier, lines: body.items.length,
        ...(offline ? { recordedOffline: true } : {}),
        ...(body.correctionOf ? { correctionOf: body.correctionOf } : {}),
      },
    });
    if (mpesaFlag) {
      await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', entityId: sale.id, action: 'MPESA_REF_FLAGGED', details: { ...mpesaFlag, recordedOffline: true } });
    }
    // Who sold what for less than its set price, for the owner to look back on.
    if (underpriced.length > 0) {
      await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', entityId: sale.id, action: 'BELOW_SET_PRICE', details: { lines: underpriced, ...(offline ? { recordedOffline: true } : {}), ...(belowAllowed ? {} : { withoutPermission: true }) } });
    }
    if (packsChanged.length > 0) {
      await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', entityId: sale.id, action: 'PACK_CHANGED_OFFLINE', details: { lines: packsChanged } });
    }
    if (oversold.length > 0) {
      await writeAudit(app.prisma, { ...actor(req), branchId, entity: 'sale', entityId: sale.id, action: 'OVERSOLD_OFFLINE', details: { lines: oversold } });
    }
    reply.code(201).send(sale);
  });

  // Reprint a receipt. Any cashier may reprint a sale from their own branch —
  // customers lose receipts — but every copy is counted and audited, and the
  // paper is marked as a duplicate so it cannot pass as an original.
  app.post('/:id/reprint', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid sale id' });
    if (refuseCopy(reply, id)) return reply;

    const sale = await app.prisma.sale.findUnique({ where: { id }, select: { id: true, branchId: true, total: true } });
    if (!sale) return reply.code(404).send({ error: 'Sale not found' });
    branchScope(req, reply, sale.branchId);

    const updated = await app.prisma.sale.update({
      where: { id },
      data: { reprintCount: { increment: 1 } },
      include: {
        items: { include: { book: true } },
        branch: true,
        user: SALE_USER,
        voidedBy: { select: { id: true, name: true } },
      },
    });

    await writeAudit(app.prisma, {
      ...actor(req),
      branchId: sale.branchId,
      entity: 'sale',
      entityId: id,
      action: 'REPRINT',
      details: { copy: updated.reprintCount, total: Number(sale.total) },
    });

    return updated;
  });

  // Reverse a sale: restores stock, keeps the record, and excludes it from revenue.
  app.post('/:id/void', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid sale id' });
    if (refuseCopy(reply, id)) return reply;
    const { reason } = voidSchema.parse(req.body ?? {});

    const sale = await app.prisma.sale.findUnique({ where: { id }, include: { items: true } });
    if (!sale) return reply.code(404).send({ error: 'Sale not found' });
    // Managers may only void sales made at their own branch.
    branchScope(req, reply, sale.branchId);
    if (sale.voidedAt) return reply.code(409).send({ error: 'This sale has already been voided.' });

    const voided = await app.prisma.$transaction(async (tx) => {
      if (!(await voidSaleTx(tx, sale, req.user.id, reason))) return null;
      return tx.sale.findUniqueOrThrow({
        where: { id },
        include: { items: true, branch: true, user: SALE_USER, voidedBy: { select: { id: true, name: true } } },
      });
    });
    if (!voided) return reply.code(409).send({ error: 'This sale has already been voided.' });

    return voided;
  });

  // Correct how a sale was paid (rung up as cash but paid by M-Pesa, or the reverse)
  // without voiding it. Nothing about the goods or the amount changes, so the person who
  // rang it up may fix it the same day; managers and admins any sale in their reach.
  app.patch('/:id/payment', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid sale id' });
    if (refuseCopy(reply, id)) return reply;
    const parsed = paymentFixSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Choose a payment method and give a reason of at least 3 characters.' });
    const body = parsed.data;

    const sale = await app.prisma.sale.findUnique({ where: { id }, select: { id: true, uuid: true, branchId: true, userId: true, createdAt: true, voidedAt: true, paymentMethod: true, mpesaRef: true, total: true } });
    if (!sale) return reply.code(404).send({ error: 'Sale not found' });
    branchScope(req, reply, sale.branchId);
    if (sale.voidedAt) return reply.code(409).send({ error: 'This sale was voided; its payment cannot be changed.' });
    const manager = req.user.role === 'ADMIN' || req.user.role === 'MANAGER';
    if (!manager && !(sale.userId === req.user.id && sameDay(sale.createdAt, new Date()))) {
      return reply.code(403).send({ error: 'You can only correct the payment on your own sales from today. Ask a manager.' });
    }

    let mpesaRef: string | null = null;
    if (body.paymentMethod === 'MPESA') {
      // A correction is typed in by hand whether or not STK is live, so the code is checked always.
      if (!/^[A-Z0-9]{10}$/.test(body.mpesaRef?.replace(/\s+/g, '').toUpperCase() ?? '')) {
        return reply.code(400).send({ error: 'Enter the 10-character M-Pesa transaction code.' });
      }
      const check = await checkMpesaRef(app.prisma, body.mpesaRef, sale.id);
      if (check.error) return reply.code(check.status ?? 400).send({ error: check.error });
      mpesaRef = check.ref ?? null;
    }
    if (body.paymentMethod === sale.paymentMethod && mpesaRef === (sale.mpesaRef ?? null)) {
      return reply.code(400).send({ error: 'That is already how this sale was paid.' });
    }

    const updated = await app.prisma.$transaction(async (tx) => {
      const { count } = await tx.sale.updateMany({
        where: { id, voidedAt: null },
        data: { paymentMethod: body.paymentMethod, mpesaRef },
      });
      if (count === 0) return null;
      if (SYNC_ROLE === 'branch') {
        const by = await tx.user.findUnique({ where: { id: req.user.id }, select: { uuid: true } });
        await enqueueOutbox(tx, 'salePayment', randomUUID(), {
          saleUuid: sale.uuid,
          paymentMethod: body.paymentMethod,
          mpesaRef,
          reason: body.reason,
          byUuid: by?.uuid ?? null,
        });
      }
      await writeAudit(tx, {
        ...actor(req),
        branchId: sale.branchId,
        entity: 'sale',
        entityId: id,
        action: 'PAYMENT_CORRECTED',
        details: {
          reason: body.reason,
          total: Number(sale.total),
          paymentMethod: { from: sale.paymentMethod, to: body.paymentMethod },
          mpesaRef: { from: sale.mpesaRef, to: mpesaRef },
        },
      });
      return tx.sale.findUniqueOrThrow({
        where: { id },
        include: { items: { include: { book: true } }, branch: true, user: SALE_USER, voidedBy: { select: { id: true, name: true } } },
      });
    });
    if (!updated) return reply.code(409).send({ error: 'This sale was voided; its payment cannot be changed.' });
    return updated;
  });

  // Reopen a sale in the till to correct it (items missed, wrong quantity): the sale is
  // voided — stock back, out of revenue — and its basket is returned so the till can load
  // it, ready for the cashier to fix and record again as a new sale. Managers and admins
  // may reopen any sale in their reach; a cashier granted `sale.reopen`, only their own
  // sale from the last few minutes.
  app.post('/:id/reopen', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid sale id' });
    if (refuseCopy(reply, id)) return reply;
    const parsed = voidSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Give a reason of at least 3 characters.' });
    const { reason } = parsed.data;

    const sale = await app.prisma.sale.findUnique({ where: { id }, include: { items: { include: { book: { select: { title: true, sku: true } } } } } });
    if (!sale) return reply.code(404).send({ error: 'Sale not found' });
    branchScope(req, reply, sale.branchId);
    if (sale.voidedAt) return reply.code(409).send({ error: 'This sale has already been voided.' });
    const manager = req.user.role === 'ADMIN' || req.user.role === 'MANAGER';
    if (!manager) {
      if (!(await can(app.prisma, req.user, 'sale.reopen'))) {
        return reply.code(403).send({ error: 'Reopening a sale needs permission. Ask a manager.' });
      }
      const ageMin = (Date.now() - sale.createdAt.getTime()) / 60_000;
      if (sale.userId !== req.user.id || ageMin > REOPEN_WINDOW_MIN) {
        return reply.code(403).send({ error: `You can reopen only your own sales, within ${REOPEN_WINDOW_MIN} minutes. Ask a manager.` });
      }
    }

    const ok = await app.prisma.$transaction((tx) => voidSaleTx(tx, sale, req.user.id, `Reopened in the till: ${reason}`.slice(0, 200), 'REOPEN'));
    if (!ok) return reply.code(409).send({ error: 'This sale has already been voided.' });

    return {
      saleId: sale.id,
      branchId: sale.branchId,
      paymentMethod: sale.paymentMethod,
      priceTier: sale.priceTier,
      mpesaRef: sale.mpesaRef,
      discount: Number(sale.discount),
      discountReason: sale.discountReason,
      items: sale.items.map((i) => ({ bookId: i.bookId, title: i.book?.title ?? `#${i.bookId}`, sku: i.book?.sku ?? '', quantity: i.quantity, unitPrice: Number(i.unitPrice),
        ...(i.packUnit ? { pack: { unit: i.packUnit, size: i.packSize, price: Number(i.packPrice) } } : {}),
      })),
    };
  });

  // Today's sales by branch (admin = all, others = own). Voided sales are excluded.
  app.get('/today-by-branch', async (req, reply) => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const scoped = branchScope(req, reply, undefined);
    const branchWhere = scoped == null ? {} : { id: scoped };
    const branches = await app.prisma.branch.findMany({ where: branchWhere, orderBy: { name: 'asc' }, select: { id: true, name: true } });
    return Promise.all(
      branches.map(async (b) => {
        const agg = await app.prisma.sale.aggregate({ where: { branchId: b.id, createdAt: { gte: startOfDay }, voidedAt: null }, _sum: { total: true }, _count: { _all: true } });
        return { branchId: b.id, name: b.name, txn: agg._count._all, net: Number(agg._sum.total ?? 0) };
      }),
    );
  });
}
