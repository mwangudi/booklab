import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../lib/audit.js';
import { newRef } from '../lib/docNumber.js';
import { liveCatalogue } from '../lib/catalogueCache.js';
import { makeMatcher } from '../lib/search.js';

/**
 * The website's catalogue and order requests. PUBLIC — no sign-in.
 *
 * Every active product (December 2026: schools order anything on the list and Booklab quotes),
 * by name, code, category and unit, with whether some branch holds it. No prices, no
 * quantities, no branches. Searched and paged here, so a phone only loads one page.
 */

const requestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(40).regex(/^[0-9+()\-\s]+$/, 'Enter a phone number'),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  organisation: z.string().trim().max(160).optional(),
  location: z.string().trim().min(2).max(200),
  note: z.string().trim().max(2000).optional(),
  /** The quotation form's free-text list (a booklist, reagents, page counts…). */
  listText: z.string().trim().max(5000).optional(),
  preferredBranch: z.enum(['Luanda', 'Kapsabet', 'Mumias']).optional(),
  items: z.array(z.object({ bookId: z.number().int(), quantity: z.number().int().min(1).max(100_000) })).max(200).default([]),
  /** Left empty by people; bots fill every field they see. */
  website: z.string().max(0).optional(),
}).refine((b) => b.items.length > 0 || (b.listText ?? '').length >= 3, {
  message: 'Add items from the catalogue, or type what you need.',
  path: ['items'],
});

/** Products with stock on hand somewhere. Worked out at most once a minute. */
let held: { at: number; ids: Set<number> } | null = null;
async function inStockIds(app: FastifyInstance): Promise<Set<number>> {
  if (held && Date.now() - held.at < 60_000) return held.ids;
  const rows = await app.prisma.stock.groupBy({ by: ['bookId'], where: { quantity: { gt: 0 } }, _sum: { quantity: true } });
  held = { at: Date.now(), ids: new Set(rows.filter((r) => (r._sum.quantity ?? 0) > 0).map((r) => r.bookId)) };
  return held.ids;
}

export const PUBLIC_PAGE = 48;

const pageQuery = z.object({
  q: z.string().max(200).optional().default(''),
  category: z.string().max(80).optional().default(''),
  inStock: z.enum(['1', 'true']).optional(),
  page: z.coerce.number().int().min(0).max(10_000).optional().default(0),
  // Phones ask for fewer a page, so a page is a short scroll.
  size: z.coerce.number().int().min(10).max(PUBLIC_PAGE).optional().default(PUBLIC_PAGE),
});

export async function publicCatalogueRoutes(app: FastifyInstance) {
  app.get('/catalogue', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = pageQuery.parse(req.query ?? {});
    const [{ books }, stocked] = await Promise.all([liveCatalogue(app.prisma), inStockIds(app)]);
    const categoryCounts = new Map<string, number>();
    for (const b of books) if (b.category) categoryCounts.set(b.category, (categoryCounts.get(b.category) ?? 0) + 1);

    let rows = books;
    if (p.category) rows = rows.filter((b) => b.category === p.category);
    if (p.inStock) rows = rows.filter((b) => stocked.has(b.id));
    // One letter matches nearly everything; a long query is cut to its first eight words.
    const q = p.q.trim().split(/\s+/).slice(0, 8).join(' ');
    if (q.length >= 2) {
      const m = makeMatcher(q);
      rows = rows.filter((b) => m.test(`${b.title} ${b.author ?? ''} ${b.sku} ${b.isbn ?? ''} ${b.category ?? ''}`));
      // Best first: the title or code itself, then what is in stock; otherwise the catalogue's title order.
      const rank = (b: (typeof rows)[number]) => (m.exact(b.title) || m.exact(b.sku) ? 0 : 2) + (stocked.has(b.id) ? 0 : 1);
      rows = rows.map((b, i) => ({ b, i, r: rank(b) })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.b);
    }
    const total = rows.length;
    const size = p.size;
    const pages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(p.page, pages - 1);
    const items = rows.slice(page * size, page * size + size).map((b) => ({
      id: b.id, sku: b.sku, title: b.title, author: b.author, category: b.category, unit: b.unit, inStock: stocked.has(b.id),
    }));
    // Stock changes all day; a minute's caching is plenty for a catalogue.
    reply.header('Cache-Control', 'public, max-age=60');
    return {
      items, total, page, pages, pageSize: size, all: books.length,
      categories: [...categoryCounts].map(([category, count]) => ({ category, count })).sort((a, b) => a.category.localeCompare(b.category)),
    };
  });

  app.post('/requests', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const body = requestSchema.parse(req.body);
    if (body.website) return reply.code(400).send({ error: 'Request not accepted.' });

    // One line per product, however the basket was built.
    const qty = new Map<number, number>();
    for (const it of body.items) qty.set(it.bookId, (qty.get(it.bookId) ?? 0) + it.quantity);

    const ok = await app.prisma.book.findMany({
      where: { id: { in: [...qty.keys()] }, deletedAt: null },
      select: { id: true, title: true },
    });
    if (ok.length !== qty.size) {
      return reply.code(400).send({ error: 'Some items are no longer on our list. Remove them from your request and try again.' });
    }

    // Numbers run REQ-0001, REQ-0002, …; a clash from two requests at once just retries.
    for (let attempt = 0; attempt < 5; attempt++) {
      const last = await app.prisma.customerRequest.findFirst({ orderBy: { id: 'desc' }, select: { number: true } });
      const next = (Number(last?.number.replace(/\D/g, '') ?? 0) || 0) + 1 + attempt;
      const number = `REQ-${String(next).padStart(4, '0')}`;
      try {
        const created = await app.prisma.customerRequest.create({
          data: {
            number,
            ref: newRef(),
            name: body.name,
            phone: body.phone,
            email: body.email || null,
            organisation: body.organisation || null,
            location: body.location,
            note: body.note || null,
            listText: body.listText || null,
            preferredBranch: body.preferredBranch ?? null,
            ip: req.ip,
            items: { create: ok.map((b) => ({ bookId: b.id, title: b.title, quantity: qty.get(b.id)! })) },
          },
          select: { id: true, number: true },
        });
        await writeAudit(app.prisma, {
          entity: 'customerRequest', entityId: created.id, action: 'CREATE', ip: req.ip,
          details: { number, name: body.name, organisation: body.organisation ?? null, lines: ok.length, typedList: !!body.listText },
        });
        return reply.code(201).send({ number: created.number });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e;
      }
    }
    return reply.code(503).send({ error: 'Please try again in a moment.' });
  });
}
