import type { FastifyInstance } from 'fastify';
import { roundCatalogue, settlePackTiers, settleTiers } from '../lib/priceRounding.js';
import { z } from 'zod';
import type { Book } from '@prisma/client';
import { authGuard, requireRole, isAdmin, branchScope } from '../middleware/authGuard.js';
import { requireCapability } from '../middleware/permissions.js';
import { auditRequest, diff } from '../lib/audit.js';
import { skuSeries, format as formatSku } from '../lib/skuSeries.js';
import { standardCategory } from '../lib/productCategories.js';
import { invalidateCatalogue, liveCatalogue, warmCatalogue } from '../lib/catalogueCache.js';
import { catalogueSummary, duplicatesOf, productPage, type Shelf } from '../lib/productPage.js';
import { mainSiteOnly } from '../lib/mainSite.js';
import { SYNC_ROLE } from '../lib/outbox.js';
import { PACK_FIELDS, packsByBook, sameUnit } from '../lib/packs.js';

const packAmount = z.number().positive().max(10_000_000).nullable().default(null);
const packSchema = z.object({
  unit: z.string().trim().min(1, 'Choose the unit of each pack.').max(40),
  size: z.number().int('A pack holds a whole number.').min(2, 'A pack holds 2 or more.').max(10_000, 'A pack holds at most 10,000.'),
  price: packAmount,
  priceWholesale: packAmount,
  priceSchool: packAmount,
});

const bookSchema = z.object({
  title: z.string().min(1),
  author: z.string().optional(),
  isbn: z.string().optional(),
  sku: z.string().min(1),
  category: z.string().transform((c) => standardCategory(c) ?? undefined).optional(),
  unit: z.string().min(1).max(40).default('Piece'),
  unitPrice: z.number().nonnegative(),
  priceWholesale: z.number().nonnegative().nullable().optional(),
  priceSchool: z.number().nonnegative().nullable().optional(),
  costPrice: z.number().nonnegative(),
  vatRate: z.number().min(0).max(100).optional(),
  /** The packs it is also sold in; sent whole, and left alone when absent. */
  packs: z.array(packSchema).max(10).optional(),
});
const bookUpdateSchema = bookSchema.partial();

/** Catalogue prices apply to every branch. A manager sets their own branch's on the stock page. */
const CATALOGUE_PRICES = ['unitPrice', 'priceWholesale', 'priceSchool', 'costPrice'] as const;

type PackInput = z.infer<typeof packSchema>;
/** Why these packs cannot go on a product sold in `unit`, or null. */
function packProblem(unit: string, packs: PackInput[]): string | null {
  for (const [i, p] of packs.entries()) {
    if (sameUnit(p.unit, unit)) return `This product is already counted in ${unit}, so ${p.unit} cannot also be a pack of it.`;
    if (packs.findIndex((q) => sameUnit(q.unit, p.unit)) !== i) return `${p.unit} is listed twice. Keep one.`;
  }
  return null;
}
/** Packs in one spelling, to tell whether a save changes any. */
const packKey = (packs: Array<Record<keyof PackInput, unknown>>) =>
  JSON.stringify(
    packs
      .map((p) => [p.unit, Number(p.size), ...[p.price, p.priceWholesale, p.priceSchool].map((v) => (v == null ? null : Number(v)))])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );

const importItemSchema = z.object({
  title: z.string().min(1),
  category: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
  unit: z.string().max(40).nullable().optional(),
  author: z.string().nullable().optional(),
  isbn: z.string().nullable().optional(),
  unitPrice: z.number().nonnegative().optional(),
  costPrice: z.number().nonnegative().optional(),
  priceWholesale: z.number().nonnegative().nullable().optional(),
  priceSchool: z.number().nonnegative().nullable().optional(),
});
const importSchema = z.object({ items: z.array(importItemSchema).min(1).max(5000) });
// A filter value that is not a number is ignored, as the table itself does, rather than refusing the page.
const optNum = z.preprocess((v) => {
  const n = v === '' || v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : undefined;
}, z.number().optional());
const pageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(12),
  q: z.string().default('').transform((s) => s.slice(0, 200)),
  category: z.string().default('').transform((s) => s.slice(0, 100)),
  archived: z.enum(['only', '']).default(''),
  dups: z.enum(['1', '']).default(''),
  branchId: z.coerce.number().int().positive().optional(),
  sort: z.string().default('').transform((s) => s.slice(0, 20)),
  dir: z.enum(['asc', 'desc']).default('asc'),
  cost_min: optNum,
  cost_max: optNum,
  price_min: optNum,
  price_max: optNum,
});
const mergeSchema = z.object({ intoId: z.number().int().positive() });

/** A merge refused part-way: the transaction is rolled back and the message shown as is. */
class MergeRefused extends Error {}

export async function bookRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);
  app.addHook('onResponse', async (req, reply) => {
    if (req.method !== 'GET' && reply.statusCode < 300) warmCatalogue(app.prisma);
  });

  // Archived (soft-deleted) products stay in the database so historical sales
  // keep their detail, but they are hidden unless explicitly requested.
  app.get('/', async (req, reply) => {
    const { q, archived } = req.query as { q?: string; archived?: string };
    // The usual call, the whole live catalogue, comes from the in-memory copy. Its version is
    // the ETag, so a browser holding the same list gets "not modified" and downloads nothing.
    if (!q && archived !== 'only' && archived !== 'all') {
      const { etag: hash, books } = await liveCatalogue(app.prisma);
      const etag = `"books-${hash}"`;
      reply.header('ETag', etag).header('Cache-Control', 'private, no-cache');
      // nginx marks the ETag weak (W/) when it compresses the reply.
      const sent = String(req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
      if (sent.includes(etag)) return reply.code(304).send();
      return books;
    }
    const scope = archived === 'only' ? { NOT: { deletedAt: null } } : archived === 'all' ? {} : { deletedAt: null };
    const found = await app.prisma.book.findMany({
      where: {
        ...scope,
        ...(q
          ? { OR: [{ title: { contains: q } }, { author: { contains: q } }, { sku: { contains: q } }, { isbn: { contains: q } }] }
          : {}),
      },
      orderBy: { title: 'asc' },
      // No cap: the Products page shows the catalogue whole, and a cap (500, then 5,000)
      // silently hid products each time the catalogue outgrew it.
    });
    const books = found.map((b) => ({ ...b, category: standardCategory(b.category) }));
    // Merged duplicates say which product they were folded into.
    const intoIds = [...new Set(books.map((b) => b.mergedIntoId).filter((v): v is number => v != null))];
    if (intoIds.length === 0) return books;
    const into = new Map(
      (await app.prisma.book.findMany({ where: { id: { in: intoIds } }, select: { id: true, sku: true, title: true } })).map((b) => [b.id, b]),
    );
    return books.map((b) => (b.mergedIntoId == null ? b : { ...b, mergedInto: into.get(b.mergedIntoId) ?? null }));
  });

  // One page of the Products table: search, filters and sort over the whole catalogue on the
  // server, and only the rows shown sent back, with the figures for the cards above the table.
  app.get('/page', async (req, reply) => {
    const p = pageQuerySchema.parse(req.query);
    const archived = p.archived === 'only';
    let books: Book[];
    if (archived) {
      const found = await app.prisma.book.findMany({ where: { NOT: { deletedAt: null } }, orderBy: { title: 'asc' } });
      const intoIds = [...new Set(found.map((b) => b.mergedIntoId).filter((v): v is number => v != null))];
      const into = new Map(
        (await app.prisma.book.findMany({ where: { id: { in: intoIds } }, select: { id: true, sku: true, title: true } })).map((b) => [b.id, b]),
      );
      books = found.map((b) => ({ ...b, category: standardCategory(b.category), mergedInto: b.mergedIntoId == null ? null : into.get(b.mergedIntoId) ?? null }));
    } else {
      books = (await liveCatalogue(app.prisma)).books;
    }
    // Duplicates are looked for among live products only.
    const dups = archived ? undefined : duplicatesOf(books);
    let shelf: Map<number, Shelf> | undefined;
    if (p.branchId != null && !archived) {
      const branchId = branchScope(req, reply, p.branchId);
      const rows = await app.prisma.stock.findMany({ where: { branchId }, select: { bookId: true, quantity: true, price: true } });
      shelf = new Map(rows.map((s) => [s.bookId, s]));
    }
    const page = productPage(books, {
      offset: p.offset,
      limit: p.limit,
      q: p.q,
      category: p.category,
      dupsOnly: p.dups === '1' && !archived,
      sort: p.sort,
      dir: p.dir,
      ranges: { cost: { min: p.cost_min, max: p.cost_max }, price: { min: p.price_min, max: p.price_max } },
    }, { shelf, dups });
    return { ...page, summary: catalogueSummary(books, dups) };
  });

  // The SKU series in use and the next free code in each, for the new-product form.
  app.get('/sku-series', { preHandler: requireCapability('product.create') }, async () => {
    const rows = await app.prisma.book.findMany({ select: { sku: true, category: true, deletedAt: true } });
    return skuSeries(rows);
  });

  // A product on sale, by its exact code: a laptop's "Edit on website" names the code, because
  // its product ids are not the website's.
  app.get('/by-sku/:sku', async (req, reply) => {
    const sku = String((req.params as { sku: string }).sku).trim();
    const book = sku ? await app.prisma.book.findFirst({ where: { sku, deletedAt: null }, select: { id: true } }) : null;
    if (!book) return reply.code(404).send({ error: `No product with the code ${sku} is on sale on the website. It may have been archived or merged into another.` });
    return book;
  });

  // One product, for its edit form, which used to download the whole catalogue to find it.
  app.get('/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid book id' });
    const book = await app.prisma.book.findUnique({ where: { id } });
    if (!book || book.deletedAt) return reply.code(404).send({ error: 'Product not found. It may have been archived.' });
    const packs = (await packsByBook(app.prisma, [id])).get(id);
    return { ...book, category: standardCategory(book.category), ...(packs ? { packs } : {}) };
  });

  app.post('/', { preHandler: [requireCapability('product.create'), mainSiteOnly] }, async (req, reply) => {
    const parsed = bookSchema.parse(req.body);
    // Round before saving so the audit trail shows the stored prices (see lib/priceRounding.ts).
    const { packs: rawPacks, ...body } = roundCatalogue('Book', parsed);
    const packs = rawPacks && roundCatalogue('ProductPack', rawPacks, { piece: Number(body.unitPrice) });
    if (packs?.length) {
      const problem = packProblem(body.unit, packs);
      if (problem) return reply.code(400).send({ error: problem });
    }
    try {
      const created = await app.prisma.book.create({ data: { ...body, ...(packs?.length ? { packs: { create: packs } } : {}) } });
      if (packs?.length) invalidateCatalogue();
      await auditRequest(app.prisma, req, {
        entity: 'book',
        entityId: created.id,
        action: 'CREATE',
        details: { sku: created.sku, title: created.title, ...(packs?.length ? { packs } : {}) },
      });
      reply.code(201).send(created);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return reply.code(409).send({ error: 'SKU or ISBN already in use' });
      throw e;
    }
  });

  app.patch('/:id', { preHandler: [requireCapability('product.create'), mainSiteOnly] }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid book id' });
    const parsed = bookUpdateSchema.parse(req.body);
    const before = await app.prisma.book.findUnique({ where: { id } });
    if (!before) return reply.code(404).send({ error: 'Book not found' });
    const oldPacks = await app.prisma.productPack.findMany({ where: { bookId: id }, select: PACK_FIELDS });
    // Round as the save will (lib/priceRounding.ts), so the change checks and the audit trail see
    // the stored prices: tiers sent back unchanged stay as they are, tiers are capped by retail.
    const oldRetail = Number(before.unitPrice);
    const { packs: rawSent, ...sentBody } = parsed;
    settleTiers(sentBody as Record<string, unknown>, before, oldRetail, sentBody.unitPrice != null ? Number(sentBody.unitPrice) : oldRetail);
    const body = roundCatalogue('Book', sentBody, { retail: oldRetail });
    const newPiece = body.unitPrice != null ? Number(body.unitPrice) : oldRetail;
    const sentPacks = rawSent && settlePackTiers(roundCatalogue('ProductPack', rawSent, { piece: newPiece }), oldPacks, rawSent, oldRetail, newPiece);
    const packs = sentPacks && packKey(sentPacks) !== packKey(oldPacks) ? sentPacks : undefined;
    if (packs) {
      if (!isAdmin(req)) return reply.code(403).send({ error: 'Packs and their prices apply to every branch, so only an admin can change them.' });
    }
    if (packs || body.unit !== undefined) {
      const problem = packProblem(body.unit ?? before.unit, packs ?? oldPacks.map((p) => ({ ...p, price: null, priceWholesale: null, priceSchool: null })));
      if (problem) return reply.code(400).send({ error: problem });
    }
    // The product form sends every field, so refuse only a price that actually changes.
    if (!isAdmin(req)) {
      const changed = CATALOGUE_PRICES.filter((k) => {
        const v = body[k];
        if (v === undefined) return false;
        const was = before[k];
        return (v == null ? null : Number(v)) !== (was == null ? null : Number(was));
      });
      if (changed.length > 0) {
        return reply.code(403).send({ error: 'Catalogue prices apply to every branch, so only an admin can change them. Set your branch price on the stock page.' });
      }
    }
    try {
      const updated = await app.prisma.book.update({
        where: { id },
        data: { ...body, ...(packs ? { updatedAt: new Date(), packs: { deleteMany: {}, create: packs } } : {}) },
      });
      if (packs) invalidateCatalogue();
      await auditRequest(app.prisma, req, {
        entity: 'book',
        entityId: id,
        action: 'UPDATE',
        details: { sku: before.sku, changes: diff(before as unknown as Record<string, unknown>, body as Record<string, unknown>), ...(packs ? { packs: { from: oldPacks, to: packs } } : {}) },
      });
      return updated;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return reply.code(409).send({ error: 'SKU or ISBN already in use' });
      return reply.code(404).send({ error: 'Book not found' });
    }
  });

  // Archive a product (soft delete). Admin only: it takes the product off every branch's till. Sales history and stock rows are preserved.
  app.delete('/:id', { preHandler: [requireRole('ADMIN'), mainSiteOnly] }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid book id' });
    const book = await app.prisma.book.findUnique({ where: { id } });
    if (!book) return reply.code(404).send({ error: 'Book not found' });
    if (book.deletedAt) return reply.code(409).send({ error: 'This product is already archived.' });

    const onHand = await app.prisma.stock.aggregate({ where: { bookId: id }, _sum: { quantity: true } });
    const remaining = onHand._sum.quantity ?? 0;
    const archived = await app.prisma.book.update({ where: { id }, data: { deletedAt: new Date() } });
    await auditRequest(app.prisma, req, {
      entity: 'book',
      entityId: id,
      action: 'ARCHIVE',
      details: { sku: book.sku, title: book.title, stockOnHand: remaining },
    });
    return { ...archived, stockOnHand: remaining };
  });

  // Bring an archived product back into the live catalogue.
  app.post('/:id/restore', { preHandler: [requireRole('ADMIN'), mainSiteOnly] }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid book id' });
    const book = await app.prisma.book.findUnique({ where: { id } });
    if (!book) return reply.code(404).send({ error: 'Book not found' });
    if (!book.deletedAt) return reply.code(409).send({ error: 'This product is not archived.' });
    // Its stock and history now live on the product it was merged into.
    if (book.mergedIntoId != null) return reply.code(409).send({ error: 'This product was merged into another, so it cannot be restored. Use the product it was merged into.' });
    const restored = await app.prisma.book.update({ where: { id }, data: { deletedAt: null } });
    await auditRequest(app.prisma, req, {
      entity: 'book',
      entityId: id,
      action: 'RESTORE',
      details: { sku: book.sku, title: book.title },
    });
    return restored;
  });

  /**
   * Merge a duplicate (`:id`) into the product kept (`intoId`). In one transaction:
   * - each branch's stock of the duplicate is added to the kept product's, and the duplicate's set to 0;
   * - its sales, stock movements, invoice, quotation, goods-received and request lines move to the
   *   kept product, so reports show one product with the whole history;
   * - the duplicate is archived and remembers where it went (`mergedIntoId`), so a laptop that
   *   still sells it offline has the sale booked to the kept product when it syncs.
   * The kept product's name, catalogue prices and category are unchanged. Where only the
   * duplicate was stocked, the kept product takes its branch prices; the branch cost becomes the
   * average of the two by quantity. Cannot be undone.
   */
  app.post('/:id/merge', { preHandler: requireCapability('product.merge') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid product id' });
    const { intoId } = mergeSchema.parse(req.body ?? {});
    if (intoId === id) return reply.code(400).send({ error: 'Choose a different product to merge into.' });
    // A laptop's catalogue is the cloud's copy: a merge made there would be overwritten.
    if (SYNC_ROLE === 'branch') return reply.code(409).send({ error: 'Merge products on the main website, not on a branch laptop.' });

    type Shelf = {
      id: number; branchId: number; bookId: number; quantity: number;
      price: unknown; priceWholesale: unknown; priceSchool: unknown; costPrice: unknown;
    };
    const asNum = (v: unknown) => (v == null ? null : Number(v));
    const runMerge = () =>
      app.prisma.$transaction(async (tx) => {
        const now = new Date();
        // Shelves first, read and locked in one step, so a sale at this moment either
        // finishes before the merge reads them or waits for it.
        const shelves = await tx.$queryRaw<Shelf[]>`
          SELECT id, branchId, bookId, quantity, price, priceWholesale, priceSchool, costPrice
          FROM Stock WHERE bookId IN (${id}, ${intoId}) ORDER BY id FOR UPDATE`;

        // Claim the duplicate: a second merge of it at the same moment finds nothing to claim.
        const { count } = await tx.book.updateMany({
          where: { id, deletedAt: null },
          data: { deletedAt: now, mergedIntoId: intoId },
        });
        if (count === 0) throw new MergeRefused('This product is archived or already merged. Refresh the list.');
        const dup = await tx.book.findUniqueOrThrow({ where: { id }, select: { id: true, sku: true, title: true, costPrice: true } });
        const keep = await tx.book.findFirst({ where: { id: intoId, deletedAt: null }, select: { id: true, sku: true, title: true, costPrice: true } });
        if (!keep) throw new MergeRefused('The product to keep is archived or no longer exists. Choose another.');
        // Touch the kept product (locks its row, and tells laptops it changed).
        await tx.book.update({ where: { id: keep.id }, data: { updatedAt: now } });

        const branchNames = new Map((await tx.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));
        const keptShelf = new Map(shelves.filter((s) => s.bookId === keep.id).map((s) => [s.branchId, s]));
        const stockMoved: Array<{ branch: string; quantity: number; costPrice?: number }> = [];
        for (const s of shelves.filter((x) => x.bookId === id)) {
          const qty = Number(s.quantity);
          const kept = keptShelf.get(s.branchId);
          // What the units on each shelf cost, so profit on later sales stays right.
          const dupCost = asNum(s.costPrice) ?? Number(dup.costPrice);
          const keptCost = asNum(kept?.costPrice) ?? Number(keep.costPrice);
          const keptQty = Math.max(Number(kept?.quantity ?? 0), 0);
          const blended =
            qty > 0 && dupCost !== keptCost ? Math.round(((keptQty * keptCost + qty * dupCost) / (keptQty + qty)) * 100) / 100 : null;
          if (!kept) {
            // The kept product was never stocked here: it takes the duplicate's shelf, prices included.
            await tx.stock.create({
              data: {
                branchId: s.branchId, bookId: keep.id, quantity: qty,
                price: asNum(s.price), priceWholesale: asNum(s.priceWholesale), priceSchool: asNum(s.priceSchool),
                costPrice: blended ?? asNum(s.costPrice),
              },
            });
          } else if (qty !== 0 || blended != null) {
            await tx.stock.update({
              where: { id: kept.id },
              data: { quantity: { increment: qty }, ...(blended != null ? { costPrice: blended } : {}) },
            });
          }
          if (qty !== 0) await tx.stock.update({ where: { id: s.id }, data: { quantity: 0 } });
          stockMoved.push({ branch: branchNames.get(s.branchId) ?? String(s.branchId), quantity: qty, ...(blended != null ? { costPrice: blended } : {}) });
        }

        // Their lines move to the kept product: mark them changed, so the head-office laptop's copies follow.
        const holding = { where: { items: { some: { bookId: id } } }, data: { updatedAt: now } };
        await tx.sale.updateMany(holding);
        await tx.invoice.updateMany(holding);
        await tx.quotation.updateMany(holding);
        await tx.goodsReceipt.updateMany(holding);
        const move = { where: { bookId: id }, data: { bookId: keep.id } };
        const [sales, movements, invoiceLines, quotationLines, receiptLines, requestLines] = [
          (await tx.saleItem.updateMany(move)).count,
          (await tx.stockMovement.updateMany(move)).count,
          (await tx.invoiceItem.updateMany(move)).count,
          (await tx.quotationItem.updateMany(move)).count,
          (await tx.goodsReceiptItem.updateMany(move)).count,
          (await tx.customerRequestItem.updateMany(move)).count,
        ];
        // Products merged into the duplicate earlier now point straight at the kept one.
        await tx.book.updateMany({ where: { mergedIntoId: id }, data: { mergedIntoId: keep.id } });

        const moved = { sales, movements, invoiceLines, quotationLines, receiptLines, requestLines };
        const merged = { id: dup.id, sku: dup.sku, title: dup.title };
        const into = { id: keep.id, sku: keep.sku, title: keep.title };
        await auditRequest(tx, req, {
          entity: 'book',
          entityId: id,
          action: 'MERGE',
          details: { sku: dup.sku, title: dup.title, into, stockMoved, moved },
        });
        return { merged, into, stockMoved, moved };
      });

    try {
      // A sale landing at the same instant can make MySQL pick the merge as a deadlock
      // victim; nothing was written, so it is simply run again.
      let result;
      for (let attempt = 1; ; attempt++) {
        try {
          result = await runMerge();
          invalidateCatalogue();
          break;
        } catch (e) {
          const deadlock = (e as { code?: string }).code === 'P2034' || /deadlock/i.test((e as Error).message ?? '');
          if (!deadlock || attempt >= 3) throw e;
        }
      }
      return result;
    } catch (e) {
      if (e instanceof MergeRefused) return reply.code(409).send({ error: e.message });
      throw e;
    }
  });

  // Bulk import/update the catalogue (e.g. from a CSV). Admin only: it rewrites catalogue
  // prices for every branch. Upserts by SKU when
  // provided, otherwise matches an existing product by title.
  //
  // A new product needs a full row, so anything absent starts at 0. An UPDATE is
  // treated as a patch: a column the sheet does not carry is left alone. Without
  // that split, importing a supplier's cost-only price list would set the selling
  // price of every product in it to zero.
  app.post('/import', { preHandler: [requireRole('ADMIN'), mainSiteOnly] }, async (req, reply) => {
    const { items } = importSchema.parse(req.body);
    let created = 0;
    let updated = 0;
    const errors: { row: number; error: string }[] = [];
    // A sheet's "PACKET" is the listed "Packet"; a unit not on the list is kept as written.
    const units = new Map((await app.prisma.unit.findMany({ select: { name: true } })).map((u) => [u.name.toLowerCase(), u.name]));

    // A new product with no SKU takes the next free code in the series its category already
    // uses (textbooks: BS-…), as the new-product form suggests; a category not seen yet takes
    // the largest series. Codes handed out in this import are remembered so none repeats.
    const catalogue = await app.prisma.book.findMany({ select: { sku: true, category: true, deletedAt: true } });
    const series = skuSeries(catalogue);
    const taken = new Set(catalogue.map((b) => b.sku.trim().toUpperCase()));
    // Codes typed in the sheet are reserved too, whichever row they are on, so a blank row
    // is never handed a code that a later row of the same file names.
    for (const it of items) if (it.sku?.trim()) taken.add(it.sku.trim().toUpperCase());
    const lastUsed = new Map<string, number>();
    const assigned: string[] = [];
    const nextSku = (category: string | null): string | null => {
      const wanted = standardCategory(category)?.toLowerCase();
      const forCategory = (s: (typeof series)[number]) =>
        s.categories.filter((c) => c.category.toLowerCase() === wanted).reduce((n, c) => n + c.count, 0);
      const pick = wanted ? [...series].sort((a, b) => forCategory(b) - forCategory(a))[0] : undefined;
      const s = pick && forCategory(pick) > 0 ? pick : series[0];
      if (!s) return null;
      const key = s.prefix + s.separator;
      let n = lastUsed.get(key) ?? s.last;
      let code: string;
      do code = formatSku(s.prefix, s.separator, ++n, s.digits);
      while (taken.has(code.toUpperCase()));
      lastUsed.set(key, n);
      taken.add(code.toUpperCase());
      return code;
    };

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      try {
        const createData = {
          title: it.title.trim(),
          category: standardCategory(it.category),
          unit: units.get(it.unit?.trim().toLowerCase() ?? '') ?? (it.unit?.trim() || 'Piece'),
          author: it.author?.trim() || null,
          isbn: it.isbn?.trim() || null,
          unitPrice: it.unitPrice ?? 0,
          costPrice: it.costPrice ?? 0,
          priceWholesale: it.priceWholesale ?? null,
          priceSchool: it.priceSchool ?? null,
          deletedAt: null,
        };

        // Only the columns the sheet actually supplied.
        const patch: Record<string, unknown> = { title: createData.title, deletedAt: null };
        if (it.category !== undefined) patch.category = createData.category;
        if (it.unit !== undefined) patch.unit = createData.unit;
        if (it.author !== undefined) patch.author = createData.author;
        if (it.isbn !== undefined) patch.isbn = createData.isbn;
        if (it.unitPrice !== undefined) patch.unitPrice = it.unitPrice;
        if (it.costPrice !== undefined) patch.costPrice = it.costPrice;
        if (it.priceWholesale !== undefined) patch.priceWholesale = it.priceWholesale;
        if (it.priceSchool !== undefined) patch.priceSchool = it.priceSchool;

        const sku = it.sku?.trim();
        if (sku) {
          const existing = await app.prisma.book.findUnique({ where: { sku } });
          if (existing?.mergedIntoId != null) {
            const into = await app.prisma.book.findUnique({ where: { id: existing.mergedIntoId }, select: { sku: true } });
            errors.push({ row: i + 1, error: `SKU ${sku} was merged into ${into?.sku ?? 'another product'}. Use that SKU.` });
            continue;
          }
          if (existing) {
            await app.prisma.book.update({ where: { sku }, data: patch });
            updated += 1;
          } else {
            await app.prisma.book.create({ data: { ...createData, sku } });
            created += 1;
          }
        } else {
          // Never a merged duplicate: it shares its name with the product it went into.
          const existing = await app.prisma.book.findFirst({ where: { title: createData.title, mergedIntoId: null } });
          if (existing) {
            await app.prisma.book.update({ where: { id: existing.id }, data: patch });
            updated += 1;
          } else {
            // If the code was taken meanwhile (another import, a product added by hand), take the next.
            for (let attempt = 1; ; attempt++) {
              const gen = nextSku(createData.category) ?? `IMP-${Date.now().toString(36)}-${i}`.toUpperCase();
              try {
                await app.prisma.book.create({ data: { ...createData, sku: gen } });
                assigned.push(gen);
                created += 1;
                break;
              } catch (e) {
                const target = String((e as { meta?: { target?: unknown } }).meta?.target ?? '');
                if ((e as { code?: string }).code !== 'P2002' || !/sku/i.test(target) || attempt >= 5) throw e;
              }
            }
          }
        }
      } catch (e) {
        const msg = (e as { code?: string }).code === 'P2002' ? 'Duplicate SKU or ISBN' : (e as Error).message;
        errors.push({ row: i + 1, error: msg });
      }
    }

    await auditRequest(app.prisma, req, {
      entity: 'book',
      action: 'IMPORT',
      details: { total: items.length, created, updated, errors: errors.length, skusAssigned: assigned.length },
    });
    return { total: items.length, created, updated, errors, assigned };
  });
}
