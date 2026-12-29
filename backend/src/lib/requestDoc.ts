import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Customer, CustomerRequest, CustomerRequestItem } from '@prisma/client';
import { z } from 'zod';
import { isAdmin } from '../middleware/authGuard.js';
import { can } from '../middleware/permissions.js';
import { auditRequest } from './audit.js';
import { queueCustomer } from './customerSync.js';
import { newRef } from './docNumber.js';

/**
 * Shared by "make a quotation" and "make an invoice" from a website request: who the document
 * is for, which branch, and the request's lines at that customer's price tier.
 */

export const requestDocSchema = z.object({
  customerId: z.number().int().optional(),
  createCustomer: z.boolean().optional(),
  branchId: z.number().int().nullable().optional(),
  priceTier: z.enum(['RETAIL', 'WHOLESALE', 'SCHOOL']).default('SCHOOL'),
});
export type RequestDocBody = z.infer<typeof requestDocSchema>;

/**
 * The customer chosen for the request, or a new one made from its details. Sends the error and
 * returns null when neither is possible.
 */
export async function requestCustomer(
  app: FastifyInstance, req: FastifyRequest, reply: FastifyReply, request: CustomerRequest, body: RequestDocBody,
): Promise<Customer | null> {
  if (body.customerId) {
    const customer = await app.prisma.customer.findUnique({ where: { id: body.customerId } });
    if (!customer || customer.deletedAt) { reply.code(400).send({ error: 'Choose a valid customer.' }); return null; }
    return customer;
  }
  if (!body.createCustomer) { reply.code(400).send({ error: 'Choose the customer, or create one from the request.' }); return null; }
  if (!(await can(app.prisma, req.user, 'customer.manage'))) {
    reply.code(403).send({ error: 'You do not have permission to add customers. Choose an existing customer.' });
    return null;
  }
  const customer = await app.prisma.customer.create({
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
  return customer;
}

/** As with any document, a manager works for their own branch; only an admin picks another. */
export function requestBranch(req: FastifyRequest, body: RequestDocBody): number | null {
  return isAdmin(req) ? body.branchId ?? req.user.branchId ?? null : req.user.branchId ?? null;
}

/** The request's lines at the tier's price (the branch's own price where it has one). */
export async function requestLines(app: FastifyInstance, items: CustomerRequestItem[], branchId: number | null, tier: RequestDocBody['priceTier']) {
  const ids = items.map((i) => i.bookId);
  const [books, shelf] = await Promise.all([
    app.prisma.book.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, unit: true, vatRate: true, unitPrice: true, priceWholesale: true, priceSchool: true } }),
    branchId == null ? Promise.resolve([]) : app.prisma.stock.findMany({ where: { branchId, bookId: { in: ids } }, select: { bookId: true, price: true, priceWholesale: true, priceSchool: true } }),
  ]);
  const bookById = new Map(books.map((b) => [b.id, b]));
  const shelfById = new Map(shelf.map((x) => [x.bookId, x]));
  const priceOf = (bookId: number) => {
    const b = bookById.get(bookId)!;
    const sh = shelfById.get(bookId);
    const retail = Number(sh?.price ?? b.unitPrice);
    if (tier === 'WHOLESALE') return Number(sh?.priceWholesale ?? b.priceWholesale ?? retail);
    if (tier === 'SCHOOL') return Number(sh?.priceSchool ?? b.priceSchool ?? retail);
    return retail;
  };
  const lines = items.filter((i) => bookById.has(i.bookId)).map((i) => {
    const b = bookById.get(i.bookId)!;
    return { bookId: i.bookId, description: b.title, unit: b.unit || 'Piece', packSize: 1, quantity: i.quantity, unitPrice: priceOf(i.bookId), vatRate: Number(b.vatRate) };
  });
  const unpriced = lines.filter((l) => l.unitPrice <= 0).map((l) => l.description);
  return { lines, unpriced };
}

/** The request's details, kept on the document's notes. */
export function requestNotes(request: CustomerRequest): string {
  return [
    `Website request ${request.number} — deliver to: ${request.location}`,
    request.preferredBranch ? `Preferred branch: ${request.preferredBranch}` : null,
    request.listText ? `Requested list:\n${request.listText}` : null,
    request.note ? `Customer note: ${request.note}` : null,
  ].filter(Boolean).join('\n');
}
