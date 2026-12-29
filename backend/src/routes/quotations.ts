import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authGuard, branchScope, isAdmin, ownsBranchRecord } from '../middleware/authGuard.js';
import { can, requireAnyCapability, requireCapability } from '../middleware/permissions.js';
import { auditRequest } from '../lib/audit.js';
import { asVatMode } from '../lib/enums.js';
import { refuseCopy } from '../lib/copies.js';
import { SYNC_ROLE, queueQuotation } from '../lib/outbox.js';
import { HEAD_OFFICE_CODE, LAPTOP_DOC_CODE, assertLaptopNumbering, cloudSeriesFloor, idFromParam, newRef, nextInSeries } from '../lib/docNumber.js';
import { cashierPriceProblem, itemFields, linesToPriceCheck, kenyaYear, lineTotalFits, priceLines, withFreshNumber } from './invoices.js';
import { mergedProductProblem } from '../lib/mergedProducts.js';
import { withPackSizes } from '../lib/packs.js';
import { requestBranch, requestCustomer, requestDocSchema, requestLines, requestNotes } from '../lib/requestDoc.js';

/**
 * Quotations: a price offer to a customer, made on its own (not from an invoice).
 * A quotation moves no stock and owes nothing; it is numbered QTN-2026-0001.
 * A laptop may make them too: each change is queued and the main system takes it in
 * by uuid when the laptop next syncs, as with invoices.
 */
/** A date the server can read ("2026-11-24"); anything else is a 400, not a crash. */
const dateString = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date.');

const quotationSchema = z.object({
  customerId: z.number().int(),
  branchId: z.number().int().nullable().optional(),
  priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).default('SCHOOL'),
  status: z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED']).optional(),
  chargeVat: z.boolean().optional(),
  vatMode: z.enum(['EXCLUSIVE', 'INCLUSIVE']).optional(),
  issueDate: dateString.optional(),
  validDays: z.number().int().min(1).max(365).optional(),
  // Room for a school's typed booklist carried from a website request (up to 7,000 characters).
  notes: z.string().max(10000).nullable().optional(),
  items: z.array(itemFields.omit({ id: true }).refine(...lineTotalFits)).default([]),
});
const quotationUpdateSchema = quotationSchema.partial();
const listQuerySchema = z.object({
  status: z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED']).optional(),
  customerId: z.coerce.number().int().positive().optional(),
  branchId: z.coerce.number().int().positive().optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});

const n = (v: unknown) => Number(v ?? 0);

/** Why the products or branch named are not usable, or null when they are. */
async function referenceProblem(
  prisma: FastifyInstance['prisma'],
  items: Array<{ bookId?: number | null }> | undefined,
  branchId: number | null | undefined,
): Promise<string | null> {
  const ids = [...new Set((items ?? []).map((i) => i.bookId).filter((x): x is number => x != null))];
  if (ids.length) {
    const found = await prisma.book.count({ where: { id: { in: ids } } });
    if (found !== ids.length) return 'One of the products is no longer in the catalogue. Pick it again.';
    const merged = await mergedProductProblem(prisma, ids);
    if (merged) return merged;
  }
  if (branchId != null && !(await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } }))) {
    return 'Choose a valid branch.';
  }
  return null;
}


export async function quotationRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);

  const withItems = {
    customer: true,
    branch: { select: { id: true, name: true, location: true } },
    items: { orderBy: { sortOrder: 'asc' as const } },
    // The invoice made from it (Make invoice), if any is still standing.
    invoices: { where: { deletedAt: null }, select: { id: true, ref: true, number: true, status: true }, orderBy: { id: 'asc' as const }, take: 1 },
  };

  const quotationIdFrom = (param: string) =>
    idFromParam(param, (ref) => app.prisma.quotation.findUnique({ where: { ref }, select: { id: true } }));

  /**
   * Next number in this year's series: QTN-2026-0001 on the main system. A laptop puts its
   * own code (SYNC_DOC_CODE, else its branch's) inside the number, QTN-2026-ADM-0001, so
   * what it makes offline can never take a number the main system has used.
   */
  async function nextNumber(branchId: number | null): Promise<string> {
    await assertLaptopNumbering(app.prisma);
    const year = kenyaYear();
    let code = year;
    if (SYNC_ROLE === 'branch') {
      const own = LAPTOP_DOC_CODE
        ?? (branchId == null ? null : (await app.prisma.branch.findUnique({ where: { id: branchId }, select: { code: true } }))?.code)
        ?? HEAD_OFFICE_CODE;
      code = `${year}-${own}`;
    }
    const stem = `QTN-${code}-`;
    const rows = await app.prisma.quotation.findMany({ where: { number: { startsWith: stem } }, select: { number: true } });
    return nextInSeries('QTN', code, [...rows.map((r) => r.number), ...(await cloudSeriesFloor(app.prisma, stem))]);
  }

  /** The quotation a URL names, if this user may see it; replies 404 otherwise. */
  async function load(req: Parameters<typeof ownsBranchRecord>[0], param: string) {
    const id = await quotationIdFrom(param);
    if (id == null) return null;
    const q = await app.prisma.quotation.findUnique({ where: { id }, include: withItems });
    if (!q || q.deletedAt || !ownsBranchRecord(req, q.branchId)) return null;
    return q;
  }

  app.get('/', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req, reply) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Check the list filters: status, customer, branch or dates.' });
    const { status, customerId, from, to, branchId } = parsed.data;
    const scoped = branchScope(req, reply, branchId);
    return app.prisma.quotation.findMany({
      where: {
        deletedAt: null,
        ...(scoped == null ? {} : { OR: [{ branchId: scoped }, { branchId: null }] }),
        ...(status ? { status } : {}),
        ...(customerId ? { customerId } : {}),
        issueDate: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined },
      },
      include: { customer: true, branch: { select: { name: true } }, _count: { select: { items: true } } },
      orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
      take: 500,
    });
  });

  app.get('/:id', { preHandler: requireAnyCapability('customer.view', 'invoice.create') }, async (req, reply) => {
    const q = await load(req, (req.params as { id: string }).id);
    if (!q) return reply.code(404).send({ error: 'Quotation not found' });
    return q;
  });

  app.post('/', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const body = quotationSchema.parse(req.body);
    const customer = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
    if (!customer || customer.deletedAt) return reply.code(400).send({ error: 'Choose a valid customer.' });
    if (body.items.length === 0) return reply.code(400).send({ error: 'Add at least one item.' });
    const refs = await referenceProblem(app.prisma, body.items, isAdmin(req) ? body.branchId : null);
    if (refs) return reply.code(400).send({ error: refs });

    const items = await withPackSizes(app.prisma, body.items);
    // VAT is off unless asked for: the customer's own setting is not applied by itself, as most
    // customers are set to charge VAT while the shop rarely quotes with it.
    const chargeVat = body.chargeVat ?? false;
    const vatMode = asVatMode(body.vatMode ?? customer.vatMode);
    const priced = priceLines(items, vatMode, chargeVat);
    // As with invoices, a manager quotes for their own branch; only an admin picks another.
    const branchId = isAdmin(req) ? body.branchId ?? req.user.branchId ?? null : req.user.branchId ?? null;
    if (req.user.role === 'CASHIER') {
      const problem = await cashierPriceProblem(app.prisma, branchId, body.priceTier, items, await can(app.prisma, req.user, 'sale.belowPrice'));
      if (problem) return reply.code(400).send({ error: problem });
    }

    // Created and queued for upload together, so a crash cannot leave one never sent.
    const created = await withFreshNumber(async () => app.prisma.$transaction(async (tx) => {
      const q = await tx.quotation.create({
        data: {
          number: await nextNumber(branchId),
          ref: newRef(),
          customerId: body.customerId,
          branchId,
          status: body.status ?? 'DRAFT',
          priceTier: body.priceTier,
          chargeVat,
          vatMode,
          issueDate: body.issueDate ? new Date(body.issueDate) : new Date(),
          validDays: body.validDays ?? 30,
          notes: body.notes ?? null,
          subtotal: priced.subtotal,
          vatTotal: priced.vatTotal,
          total: priced.total,
          createdById: req.user.id,
          items: { create: priced.lines },
        },
        include: withItems,
      });
      await queueQuotation(tx, q.id);
      return q;
    }));
    await auditRequest(app.prisma, req, {
      entity: 'quotation', entityId: created.id, branchId: created.branchId, action: 'CREATE',
      details: { number: created.number, customer: customer.name, total: priced.total, vat: priced.vatTotal, lines: priced.lines.length },
    });
    return reply.code(201).send(created);
  });

  /**
   * Answer a website request with a draft quotation for the school (December 2026): its lines at
   * the price tier chosen (school by default), VAT off as for any quotation, the request's
   * details in the notes. The request is marked quoted and linked; a request that already has a
   * quotation gets that one back. When the school accepts, Make invoice on the quotation.
   */
  app.post('/from-request/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const id = await idFromParam((req.params as { id: string }).id, (ref) => app.prisma.customerRequest.findUnique({ where: { ref }, select: { id: true } }));
    if (id == null) return reply.code(404).send({ error: 'Request not found' });
    const body = requestDocSchema.parse(req.body ?? {});
    const request = await app.prisma.customerRequest.findUnique({ where: { id }, include: { items: true } });
    if (!request) return reply.code(404).send({ error: 'Request not found' });
    if (request.quotationId != null) {
      const existing = await app.prisma.quotation.findFirst({ where: { id: request.quotationId, deletedAt: null }, select: { id: true, ref: true, number: true } });
      if (existing) return reply.code(200).send({ quotation: existing, existing: true, unpriced: [] });
    }
    if (request.status === 'INVOICED' && request.invoiceId) return reply.code(409).send({ error: 'This request already has an invoice.' });

    const customer = await requestCustomer(app, req, reply, request, body);
    if (!customer) return reply;
    const branchId = requestBranch(req, body);
    const { lines, unpriced } = await requestLines(app, request.items, branchId, body.priceTier);
    const vatMode = asVatMode(customer.vatMode);
    const priced = priceLines(lines, vatMode, false);

    const created = await withFreshNumber(() => app.prisma.$transaction(async (tx) => {
      const q = await tx.quotation.create({
        data: {
          number: await nextNumber(branchId),
          ref: newRef(),
          customerId: customer.id,
          branchId,
          status: 'DRAFT',
          priceTier: body.priceTier,
          chargeVat: false,
          vatMode,
          notes: requestNotes(request),
          subtotal: priced.subtotal,
          vatTotal: priced.vatTotal,
          total: priced.total,
          createdById: req.user.id,
          items: { create: priced.lines },
        },
        include: withItems,
      });
      // Claimed in the same transaction, so two people cannot answer one request twice.
      const { count } = await tx.customerRequest.updateMany({
        where: { id, quotationId: request.quotationId, status: { not: 'INVOICED' } },
        data: { status: 'QUOTED', quotationId: q.id, handledById: req.user.id },
      });
      if (count === 0) throw Object.assign(new Error('Someone else has just answered this request. Refresh the page.'), { statusCode: 409 });
      await queueQuotation(tx, q.id);
      return q;
    }));
    await auditRequest(app.prisma, req, {
      entity: 'quotation', entityId: created.id, branchId: created.branchId, action: 'CREATE',
      details: { number: created.number, customer: customer.name, fromRequest: request.number, total: priced.total, lines: priced.lines.length, unpriced: unpriced.length },
    });
    return reply.code(201).send({ quotation: { id: created.id, ref: created.ref, number: created.number }, existing: false, unpriced });
  });

  app.patch('/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const before = await load(req, (req.params as { id: string }).id);
    if (!before) return reply.code(404).send({ error: 'Quotation not found' });
    if (refuseCopy(reply, before.id)) return reply;
    const body = quotationUpdateSchema.parse(req.body);

    if (body.customerId !== undefined && body.customerId !== before.customerId) {
      const c = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
      if (!c || c.deletedAt) return reply.code(400).send({ error: 'Choose a valid customer.' });
    }
    if (body.items !== undefined && body.items.length === 0) return reply.code(400).send({ error: 'Add at least one item.' });
    // A page opened before quotations had VAT sends its lines without any; saving them would drop the VAT.
    if (before.chargeVat && body.items && body.chargeVat === undefined) {
      return reply.code(409).send({ error: 'This quotation has VAT, which this page is too old to show. Refresh the page and try again.' });
    }
    // Lines saved without VAT hold no rate to turn it on with.
    if (body.chargeVat && !before.chargeVat && !body.items) {
      return reply.code(400).send({ error: 'Send the items with their VAT rates to charge VAT.' });
    }
    const refs = await referenceProblem(app.prisma, body.items, isAdmin(req) ? body.branchId : null);
    if (refs) return reply.code(400).send({ error: refs });

    const chargeVat = body.chargeVat ?? before.chargeVat;
    const vatMode = asVatMode(body.vatMode ?? before.vatMode);
    const branchId = body.branchId !== undefined && isAdmin(req) ? body.branchId : before.branchId;
    const priceTier = body.priceTier ?? before.priceTier;
    const items = body.items ? await withPackSizes(app.prisma, body.items, before.items) : undefined;
    // Changing the VAT terms reprices the saved lines even when the lines are not resent.
    const source = items ?? (chargeVat !== before.chargeVat || vatMode !== before.vatMode
      ? before.items.map((i) => ({ bookId: i.bookId, description: i.description, unit: i.unit, packSize: i.packSize, quantity: n(i.quantity), unitPrice: n(i.unitPrice), vatRate: n(i.vatRate) }))
      : null);
    // A cashier's prices are checked against the tier whenever the lines or the tier change.
    const toCheck = items ?? (body.priceTier !== undefined
      ? before.items.map((i) => ({ bookId: i.bookId, description: i.description, unit: i.unit, packSize: i.packSize, unitPrice: n(i.unitPrice) }))
      : null);
    if (toCheck && req.user.role === 'CASHIER') {
      const fresh = linesToPriceCheck(toCheck, before.items, priceTier === before.priceTier && (body.customerId ?? before.customerId) === before.customerId);
      const problem = await cashierPriceProblem(app.prisma, branchId, priceTier, fresh, await can(app.prisma, req.user, 'sale.belowPrice'));
      if (problem) return reply.code(400).send({ error: problem });
    }
    const priced = source ? priceLines(source, vatMode, chargeVat) : null;

    const updated = await app.prisma.$transaction(async (tx) => {
      if (priced) {
        await tx.quotationItem.deleteMany({ where: { quotationId: before.id } });
        await tx.quotationItem.createMany({ data: priced.lines.map((l) => ({ ...l, quotationId: before.id })) });
      }
      await tx.quotation.update({
        where: { id: before.id },
        data: {
          ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
          ...(body.branchId !== undefined && isAdmin(req) ? { branchId: body.branchId } : {}),
          ...(body.priceTier !== undefined ? { priceTier: body.priceTier } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          chargeVat,
          vatMode,
          ...(body.issueDate !== undefined ? { issueDate: new Date(body.issueDate) } : {}),
          ...(body.validDays !== undefined ? { validDays: body.validDays } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(priced ? { subtotal: priced.subtotal, vatTotal: priced.vatTotal, total: priced.total } : {}),
        },
      });
      await queueQuotation(tx, before.id);
      return tx.quotation.findUniqueOrThrow({ where: { id: before.id }, include: withItems });
    });
    await auditRequest(app.prisma, req, {
      entity: 'quotation', entityId: before.id, branchId: updated.branchId, action: 'UPDATE',
      details: { number: updated.number, status: updated.status, total: n(updated.total), totalBefore: n(before.total), vat: n(updated.vatTotal) },
    });
    return updated;
  });

  app.delete('/:id', { preHandler: requireCapability('invoice.create') }, async (req, reply) => {
    const q = await load(req, (req.params as { id: string }).id);
    if (!q) return reply.code(404).send({ error: 'Quotation not found' });
    if (refuseCopy(reply, q.id)) return reply;
    // A quotation the customer has seen is a record of what was offered: a manager removes it.
    if (q.status !== 'DRAFT' && req.user.role === 'CASHIER') {
      return reply.code(403).send({ error: 'Only a manager can delete a quotation that has been sent.' });
    }
    await app.prisma.$transaction(async (tx) => {
      await tx.quotation.update({ where: { id: q.id }, data: { deletedAt: new Date() } });
      await queueQuotation(tx, q.id);
    });
    await auditRequest(app.prisma, req, {
      entity: 'quotation', entityId: q.id, branchId: q.branchId, action: 'DELETE', details: { number: q.number },
    });
    return { ok: true };
  });
}
