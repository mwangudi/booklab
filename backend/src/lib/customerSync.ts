import { randomUUID } from 'node:crypto';
import type { Customer, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { SYNC_ROLE, enqueueOutbox } from './outbox.js';
import { isRef, newRef } from './docNumber.js';
import { writeAudit } from './audit.js';
import { round2 } from './packs.js';

/**
 * Customers go both ways: they come down from the main system, and one added or edited on a
 * branch laptop goes up, so the laptop's invoices, quotations and payments find them there.
 *
 * - `customer`: one added on a laptop, whole. Already there (by uuid): left alone.
 * - `customerEdit`: only the fields changed, each with the value it had. Customers are shared, so
 *   a field the main system has changed meanwhile keeps the main system's value.
 */
type Tx = Prisma.TransactionClient | PrismaClient;

const FIELDS = [
  'name', 'type', 'contactPerson', 'phone', 'email', 'address', 'kraPin', 'notes', 'chargeVat', 'vatMode',
  'openingBalance', 'openingBalanceDate', 'paymentTermsDays', 'active', 'deletedAt',
] as const;
type Field = (typeof FIELDS)[number];
type Plain = string | number | boolean | null;

/** A value as it is sent and compared: money as a number, a date as ISO text, blank as null. */
function plain(field: Field, v: unknown): Plain {
  if (v == null || v === '') return null;
  if (field === 'openingBalance') return round2(Number(v)); // the column keeps cents; SQLite keeps more
  if (v instanceof Date) return v.toISOString();
  return v as Plain;
}

const whole = (c: Customer) => ({ ref: c.ref, createdAt: c.createdAt, ...Object.fromEntries(FIELDS.map((f) => [f, plain(f, c[f])])) });

/** Queue a customer added on this laptop, as it stands now. */
export async function queueCustomer(tx: Tx, c: Customer): Promise<void> {
  await enqueueOutbox(tx, 'customer', c.uuid, whole(c));
}

/** Queue what an edit on this laptop changed. */
export async function queueCustomerEdit(tx: Tx, before: Customer, after: Customer): Promise<void> {
  if (SYNC_ROLE !== 'branch') return;
  const changes = Object.fromEntries(
    FIELDS.map((f) => [f, { from: plain(f, before[f]), to: plain(f, after[f]) }] as const).filter(([, c]) => c.from !== c.to),
  );
  if (Object.keys(changes).length === 0) return;
  // Its own id, not the customer's: every edit must arrive, not only the last.
  await enqueueOutbox(tx, 'customerEdit', randomUUID(), { customerUuid: before.uuid, changes });
}

/**
 * Customers added here before laptops sent them: queue each once. The laptop's own log says
 * which were added here; one the main system already has is left alone there.
 */
export async function queueMissedCustomers(db: PrismaClient): Promise<number> {
  const added = await db.auditLog.findMany({ where: { entity: 'customer', action: 'CREATE', entityId: { not: null } }, select: { entityId: true } });
  if (added.length === 0) return 0;
  const queued = new Set((await db.outbox.findMany({ where: { entity: 'customer' }, select: { entityUuid: true } })).map((o) => o.entityUuid));
  const ids = new Set(added.map((a) => a.entityId!));
  let n = 0;
  for (const id of ids) {
    const c = await db.customer.findUnique({ where: { id } });
    if (!c || queued.has(c.uuid)) continue;
    // Not enqueueOutbox: the sync service runs only on laptops, but may not have SYNC_ROLE set.
    await db.outbox.create({ data: { entity: 'customer', entityUuid: c.uuid, op: 'upsert', payload: JSON.stringify(whole(c)) } });
    n += 1;
  }
  return n;
}

// SQLite on a laptop does not limit length; the main system's columns do. Cut rather than refuse,
// because a refused event holds up the laptop's stock figures.
// By whole characters, so an emoji is never cut in half.
const cut = (n: number) => (s: string) => (s.length <= n ? s : [...s].slice(0, n).join(''));
const text = z.string().transform(cut(190)).nullable();
const date = z.string().datetime().transform((s) => new Date(s)).nullable();
const values = {
  name: z.string().min(1).transform(cut(160)),
  type: z.enum(['SCHOOL', 'INSTITUTION', 'BUSINESS', 'INDIVIDUAL']),
  contactPerson: text, phone: text, email: text, address: text, kraPin: text,
  notes: z.string().transform(cut(16_000)).nullable(),
  chargeVat: z.boolean(),
  vatMode: z.enum(['EXCLUSIVE', 'INCLUSIVE']),
  openingBalance: z.number().min(-9_999_999_999).max(9_999_999_999).nullable().transform((v) => v ?? 0),
  openingBalanceDate: date,
  paymentTermsDays: z.number().int().min(0).max(365),
  active: z.boolean(),
  deletedAt: date,
} satisfies Record<Field, z.ZodTypeAny>;
const newCustomer = z.object({ ...values, ref: z.string().nullish(), createdAt: z.coerce.date().optional() });
const customerEdit = z.object({
  customerUuid: z.string().min(1),
  changes: z.record(z.enum(FIELDS), z.object({ from: z.unknown(), to: z.unknown() })),
});

function checked<T extends z.ZodTypeAny>(schema: T, data: unknown, what: string): z.output<T> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  throw new Error(`Invalid ${what}: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
}

/** Main system: a customer added on a laptop. */
export async function ingestCustomer(tx: Tx, uuid: string, data: unknown): Promise<'applied' | 'duplicate'> {
  if (await tx.customer.findUnique({ where: { uuid }, select: { id: true } })) return 'duplicate';
  const { ref, createdAt, ...fields } = checked(newCustomer, data, 'customer');
  // The laptop's link code if no other customer has it, else a new one.
  const free = isRef(ref) && !(await tx.customer.findUnique({ where: { ref }, select: { id: true } }));
  await tx.customer.create({ data: { uuid, ...fields, ref: free ? ref : newRef(), createdAt } });
  return 'applied';
}

/** Main system: an edit made on a laptop. Harmless to receive twice. */
export async function ingestCustomerEdit(tx: Tx, data: unknown): Promise<'updated' | 'duplicate'> {
  const { customerUuid, changes } = checked(customerEdit, data, 'customer edit');
  const now = await tx.customer.findUnique({ where: { uuid: customerUuid } });
  // Its own event is queued first; until it lands, fail so the laptop retries.
  if (!now) throw new Error('Unknown customerUuid');
  const patch: Partial<Record<Field, unknown>> = {};
  const kept: Record<string, unknown> = {};
  for (const [field, change] of Object.entries(changes) as Array<[Field, { from?: unknown; to?: unknown }]>) {
    const to = checked(values[field], change.to ?? null, `customer ${field}`);
    const here = plain(field, now[field]);
    if (here === plain(field, to)) continue;
    if (here === plain(field, change.from)) patch[field] = to;
    else kept[field] = { website: here, laptop: plain(field, to) };
  }
  if (Object.keys(kept).length > 0) {
    await writeAudit(tx, { entity: 'customer', entityId: now.id, action: 'LAPTOP_EDIT_KEPT_WEBSITE', details: { name: now.name, kept } });
  }
  if (Object.keys(patch).length === 0 && Object.keys(kept).length === 0) return 'duplicate';
  // updatedAt moves even when nothing was taken, so the laptop is sent what stands here.
  const { count } = await tx.customer.updateMany({
    where: { id: now.id, updatedAt: now.updatedAt },
    data: { ...(patch as Prisma.CustomerUpdateManyMutationInput), updatedAt: new Date() },
  });
  // Saved on the website since it was read just above: compare afresh when the laptop retries.
  if (count === 0) throw new Error('The customer was being changed on the website. It will be tried again.');
  return 'updated';
}
