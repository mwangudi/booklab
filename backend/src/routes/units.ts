import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authGuard, requireRole } from '../middleware/authGuard.js';
import { requireCapability } from '../middleware/permissions.js';
import { auditRequest } from '../lib/audit.js';
import { invalidateCatalogue } from '../lib/catalogueCache.js';
import { SYNC_ROLE } from '../lib/outbox.js';

/**
 * Units of measure: the list offered wherever a unit is picked. Products and document
 * lines hold the unit's name, not a link, so an issued invoice never changes.
 */

/** What a product or a line gets when no unit is given, so it must always exist. */
const DEFAULT_UNIT = 'Piece';

const bodySchema = z.object({
  name: z
    .string()
    .transform((s) => s.trim().replace(/\s+/g, ' '))
    .pipe(z.string().min(1, 'Enter the name of the unit.').max(40, 'Use at most 40 characters.')),
});

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const taken = (reply: FastifyReply, name: string) => reply.code(409).send({ error: `“${name}” is already on the list.` });
const isDuplicate = (e: unknown) => (e as { code?: string }).code === 'P2002';

export async function unitRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);

  // The list comes down to a laptop from the main system; a change made there would be lost.
  const mainSiteOnly = async (_req: unknown, reply: FastifyReply) => {
    if (SYNC_ROLE === 'branch') return reply.code(409).send({ error: 'Change units on the main website, not on a branch laptop.' });
  };
  const findUnit = async (params: unknown) => {
    const id = Number((params as { id: string }).id);
    return Number.isInteger(id) ? app.prisma.unit.findUnique({ where: { id } }) : null;
  };

  // ?usage=1 adds how many live products are sold in each unit.
  app.get('/', async (req) => {
    const units = await app.prisma.unit.findMany({ orderBy: { id: 'asc' }, select: { id: true, name: true } });
    if ((req.query as { usage?: string }).usage !== '1') return units;
    // Sold in the unit itself, or by a pack of that name; a product is never both.
    const [own, packs] = await Promise.all([
      app.prisma.book.groupBy({ by: ['unit'], where: { deletedAt: null }, _count: { _all: true } }),
      app.prisma.productPack.groupBy({ by: ['unit'], where: { book: { deletedAt: null } }, _count: { _all: true } }),
    ]);
    const used = [...own, ...packs];
    return units.map((u) => ({
      ...u,
      products: used.filter((r) => same(r.unit, u.name)).reduce((n, r) => n + r._count._all, 0),
      isDefault: same(u.name, DEFAULT_UNIT),
    }));
  });

  app.post('/', { preHandler: [requireCapability('product.create'), mainSiteOnly] }, async (req, reply) => {
    const { name } = bodySchema.parse(req.body);
    try {
      const unit = await app.prisma.unit.create({ data: { name }, select: { id: true, name: true } });
      await auditRequest(app.prisma, req, { entity: 'unit', entityId: unit.id, action: 'CREATE', details: { name } });
      return reply.code(201).send(unit);
    } catch (e) {
      if (isDuplicate(e)) return taken(reply, name);
      throw e;
    }
  });

  // Renaming carries every product sold in the unit along, so it is for admins.
  app.patch('/:id', { preHandler: [requireRole('ADMIN'), mainSiteOnly] }, async (req, reply) => {
    const { name } = bodySchema.parse(req.body);
    const unit = await findUnit(req.params);
    if (!unit) return reply.code(404).send({ error: 'Unit not found' });
    if (same(unit.name, DEFAULT_UNIT)) return reply.code(409).send({ error: `${DEFAULT_UNIT} is the standard unit and cannot be renamed.` });
    if (unit.name === name) return { id: unit.id, name, products: 0 };
    try {
      const products = await app.prisma.$transaction(async (tx) => {
        await tx.unit.update({ where: { id: unit.id }, data: { name } });
        const own = await tx.book.updateMany({ where: { unit: unit.name }, data: { unit: name } });
        const packs = await tx.productPack.updateMany({ where: { unit: unit.name }, data: { unit: name } });
        return own.count + packs.count;
      });
      invalidateCatalogue();
      await auditRequest(app.prisma, req, { entity: 'unit', entityId: unit.id, action: 'UPDATE', details: { from: unit.name, to: name, products } });
      return { id: unit.id, name, products };
    } catch (e) {
      if (isDuplicate(e)) return taken(reply, name);
      throw e;
    }
  });

  app.delete('/:id', { preHandler: [requireRole('ADMIN'), mainSiteOnly] }, async (req, reply) => {
    const unit = await findUnit(req.params);
    if (!unit) return reply.code(404).send({ error: 'Unit not found' });
    if (same(unit.name, DEFAULT_UNIT)) return reply.code(409).send({ error: `${DEFAULT_UNIT} is the standard unit and cannot be removed.` });
    const products = await app.prisma.book.count({ where: { deletedAt: null, OR: [{ unit: unit.name }, { packs: { some: { unit: unit.name } } }] } });
    if (products > 0) {
      return reply.code(409).send({ error: `${products} product${products === 1 ? ' is' : 's are'} sold in ${unit.name}. Change ${products === 1 ? 'its' : 'their'} unit or packs first.` });
    }
    await app.prisma.unit.delete({ where: { id: unit.id } });
    await auditRequest(app.prisma, req, { entity: 'unit', entityId: unit.id, action: 'DELETE', details: { name: unit.name } });
    return { ok: true };
  });
}
