import type { PrismaClient } from '@prisma/client';
import { LAPTOP_DOC_CODE, isRef } from '../lib/docNumber.js';

/** Branch-side sync runner: drains the Outbox to the cloud (push) and applies cloud
 *  master-data changes locally (pull). Both take a branch PrismaClient + cloud URL + token. */

type Json = Record<string, any>;

export async function pushOutbox(branch: PrismaClient, cloudBase: string, token: string, batchSize = 200) {
  let pushed = 0, applied = 0, updated = 0, duplicates = 0, errors = 0;
  for (;;) {
    const pending = await branch.outbox.findMany({ where: { syncedAt: null }, orderBy: { id: 'asc' }, take: batchSize });
    if (pending.length === 0) break;
    const events = pending.map((o) => ({ entity: o.entity, uuid: o.entityUuid, op: o.op, data: JSON.parse(o.payload) as Json }));
    const res = await fetch(`${cloudBase}/api/sync/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) throw new Error(`push failed: ${res.status} ${await res.text()}`);
    const out = (await res.json()) as { results: Array<{ uuid: string; status: string; error?: string }> };
    const byUuid = new Map(out.results.map((r) => [r.uuid, r]));
    const now = new Date();
    let progressed = 0;
    for (const o of pending) {
      const r = byUuid.get(o.entityUuid);
      if (r && (r.status === 'applied' || r.status === 'updated' || r.status === 'duplicate')) {
        await branch.outbox.update({ where: { id: o.id }, data: { syncedAt: now } });
        progressed += 1;
        if (r.status === 'applied') applied += 1;
        else if (r.status === 'updated') updated += 1;
        else duplicates += 1;
      } else {
        errors += 1;
        await branch.outbox.update({ where: { id: o.id }, data: { attempts: { increment: 1 }, lastError: r?.error ?? 'unknown error' } });
      }
    }
    pushed += pending.length;
    if (progressed === 0 || pending.length < batchSize) break;
  }
  return { pushed, applied, updated, duplicates, errors };
}

/** SyncState row set once this laptop has had every customer with all their details. */
const CUSTOMERS_WHOLE = 'customers:whole';

const toDate = (v: unknown): Date | null => (v ? new Date(v as string) : null);

/**
 * `applyStock` writes the cloud's on-hand figures down onto the branch. Only safe
 * once the outbox has drained — until the cloud has seen this branch's sales, its
 * numbers are stale and would silently undo them.
 */
export async function pullMaster(branch: PrismaClient, cloudBase: string, token: string, applyStock = false) {
  const state = await branch.syncState.findUnique({ where: { entity: 'master' } });
  const since = state?.lastPulledAt?.toISOString();
  const url = new URL(`${cloudBase}/api/sync/pull`);
  if (since) url.searchParams.set('since', since);
  // Ask for the high-water marks of this laptop's own number series (see /pull).
  if (LAPTOP_DOC_CODE) url.searchParams.set('code', LAPTOP_DOC_CODE);
  // Laptops did not always get a customer's notes, opening balance date and active flag, and an
  // edit here is compared with them: ask for every customer once.
  const fullCustomers = !(await branch.syncState.findUnique({ where: { entity: CUSTOMERS_WHOLE } }));
  if (fullCustomers) url.searchParams.set('allCustomers', '1');
  const res = await fetch(url.toString(), { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`pull failed: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { serverTime: string; complete?: boolean; series?: Record<string, number>; entities: Record<string, Json[]> };
  const counts: Record<string, number> = {};

  for (const b of data.entities.branch ?? []) {
    await branch.branch.upsert({
      where: { uuid: b.uuid },
      create: { uuid: b.uuid, name: b.name, code: b.code, location: b.location, createdAt: toDate(b.createdAt)!, updatedAt: toDate(b.updatedAt)!, deletedAt: toDate(b.deletedAt) },
      update: { name: b.name, code: b.code, location: b.location, updatedAt: toDate(b.updatedAt)!, deletedAt: toDate(b.deletedAt) },
    });
  }
  counts.branch = (data.entities.branch ?? []).length;

  for (const b of data.entities.book ?? []) {
    const fields = {
      title: b.title, author: b.author, isbn: b.isbn, sku: b.sku, category: b.category,
      unit: b.unit ?? 'Piece', vatRate: b.vatRate ?? 16,
      unitPrice: b.unitPrice, priceWholesale: b.priceWholesale ?? null, priceSchool: b.priceSchool ?? null,
      costPrice: b.costPrice,
      updatedAt: toDate(b.updatedAt)!, deletedAt: toDate(b.deletedAt),
    };
    await branch.book.upsert({
      where: { uuid: b.uuid },
      create: { uuid: b.uuid, createdAt: toDate(b.createdAt)!, ...fields },
      update: fields,
    });
  }
  counts.book = (data.entities.book ?? []).length;

  for (const u of data.entities.user ?? []) {
    const branchId = u.branchUuid ? (await branch.branch.findUnique({ where: { uuid: u.branchUuid }, select: { id: true } }))?.id ?? null : null;
    await branch.user.upsert({
      where: { uuid: u.uuid },
      create: { uuid: u.uuid, email: u.email, username: u.username ?? null, name: u.name, role: u.role, active: u.active, passwordHash: u.passwordHash, branchId, createdAt: toDate(u.createdAt)!, updatedAt: toDate(u.updatedAt)!, deletedAt: toDate(u.deletedAt) },
      update: { email: u.email, username: u.username ?? null, name: u.name, role: u.role, active: u.active, passwordHash: u.passwordHash, branchId, updatedAt: toDate(u.updatedAt)!, deletedAt: toDate(u.deletedAt) },
    });
  }
  counts.user = (data.entities.user ?? []).length;

  // Permission exceptions arrive whole for this branch's people; replace them so a
  // removal on the cloud is a removal here too. Older servers send none: keep ours.
  if (Array.isArray(data.entities.permission)) {
    const rows: Array<{ userId: number; capability: string; allowed: boolean; expiresAt: Date | null }> = [];
    for (const p of data.entities.permission) {
      const u = await branch.user.findUnique({ where: { uuid: p.userUuid }, select: { id: true } });
      if (u) rows.push({ userId: u.id, capability: p.capability, allowed: p.allowed, expiresAt: toDate(p.expiresAt) });
    }
    await branch.$transaction([branch.userPermission.deleteMany({}), ...rows.map((r) => branch.userPermission.create({ data: r }))]);
    counts.permission = rows.length;
  }

  // Units of measure arrive whole too. Older servers send none, and the list is never empty.
  if (data.entities.unit?.length) {
    await branch.$transaction([branch.unit.deleteMany({}), ...data.entities.unit.map((u) => branch.unit.create({ data: { name: u.name } }))]);
    counts.unit = data.entities.unit.length;
  }

  // Packs arrive whole as well (an empty list means none); older servers send nothing: keep ours.
  if (Array.isArray(data.entities.pack)) {
    const ids = new Map((await branch.book.findMany({ select: { id: true, uuid: true } })).map((b) => [b.uuid, b.id]));
    const rows = data.entities.pack.flatMap((p) => {
      const bookId = ids.get(p.bookUuid);
      return bookId == null ? [] : [{ bookId, unit: p.unit, size: p.size, price: p.price, priceWholesale: p.priceWholesale, priceSchool: p.priceSchool }];
    });
    await branch.$transaction([branch.productPack.deleteMany({}), ...rows.map((r) => branch.productPack.create({ data: r }))]);
    counts.pack = rows.length;
  }

  for (const c of data.entities.customer ?? []) {
    // The cloud's link code, unless a different local customer already holds it.
    const refHolder = isRef(c.ref) ? await branch.customer.findUnique({ where: { ref: c.ref }, select: { uuid: true } }) : null;
    const fields = {
      ...(isRef(c.ref) && (!refHolder || refHolder.uuid === c.uuid) ? { ref: c.ref } : {}),
      name: c.name, type: c.type, contactPerson: c.contactPerson, phone: c.phone, email: c.email,
      address: c.address, kraPin: c.kraPin, paymentTermsDays: c.paymentTermsDays, openingBalance: c.openingBalance,
      chargeVat: c.chargeVat, vatMode: c.vatMode,
      // Older servers do not send these: undefined keeps what is here.
      notes: c.notes, active: c.active, openingBalanceDate: c.openingBalanceDate === undefined ? undefined : toDate(c.openingBalanceDate),
      updatedAt: toDate(c.updatedAt)!, deletedAt: toDate(c.deletedAt),
    };
    await branch.customer.upsert({
      where: { uuid: c.uuid },
      create: { uuid: c.uuid, createdAt: toDate(c.createdAt)!, ...fields },
      update: fields,
    });
  }
  counts.customer = (data.entities.customer ?? []).length;

  for (const s of data.entities.supplier ?? []) {
    const refHolder = isRef(s.ref) ? await branch.supplier.findUnique({ where: { ref: s.ref }, select: { uuid: true } }) : null;
    const fields = {
      ...(isRef(s.ref) && (!refHolder || refHolder.uuid === s.uuid) ? { ref: s.ref } : {}),
      name: s.name, contactPerson: s.contactPerson, phone: s.phone, email: s.email,
      address: s.address, kraPin: s.kraPin, paymentTermsDays: s.paymentTermsDays, openingBalance: s.openingBalance,
      updatedAt: toDate(s.updatedAt)!, deletedAt: toDate(s.deletedAt),
    };
    await branch.supplier.upsert({
      where: { uuid: s.uuid },
      create: { uuid: s.uuid, createdAt: toDate(s.createdAt)!, ...fields },
      update: fields,
    });
  }
  counts.supplier = (data.entities.supplier ?? []).length;

  counts.stock = 0;
  for (const s of data.entities.stock ?? []) {
    const [b, bk] = await Promise.all([
      branch.branch.findUnique({ where: { uuid: s.branchUuid }, select: { id: true } }),
      branch.book.findUnique({ where: { uuid: s.bookUuid }, select: { id: true } }),
    ]);
    if (!b || !bk) continue;
    const prices = {
      price: s.price ?? null,
      priceWholesale: s.priceWholesale ?? null,
      priceSchool: s.priceSchool ?? null,
      costPrice: s.costPrice ?? null,
    };
    const existing = await branch.stock.findUnique({ where: { branchId_bookId: { branchId: b.id, bookId: bk.id } }, select: { id: true } });
    if (!existing) {
      await branch.stock.create({ data: { branchId: b.id, bookId: bk.id, quantity: s.quantity, ...prices } });
      counts.stock += 1;
    } else if (applyStock) {
      await branch.stock.update({ where: { id: existing.id }, data: { quantity: s.quantity, ...prices } });
      counts.stock += 1;
    }
  }

  // Remember the highest numbers the cloud already holds in this laptop's series, so a
  // rebuilt laptop numbers above them instead of starting again at 0001.
  for (const [stem, max] of Object.entries(data.series ?? {})) {
    if (!Number.isInteger(max) || max < 0) continue;
    const entity = `series:${stem}`;
    await branch.syncState.upsert({ where: { entity }, create: { entity, cursor: String(max) }, update: { cursor: String(max) } });
  }

  // Move the cursor only when the cloud sent everything; otherwise the rest would be skipped.
  if (data.complete === false) {
    console.error('[sync] the cloud sent only part of the changes (row cap reached); keeping the old cursor');
    return { counts, complete: false, serverTime: data.serverTime };
  }
  // Only from a server that sends those details (an older one leaves `active` out).
  if (fullCustomers && data.entities.customer?.some((c) => c.active !== undefined)) {
    await branch.syncState.create({ data: { entity: CUSTOMERS_WHOLE, cursor: 'done' } });
  }
  await branch.syncState.upsert({
    where: { entity: 'master' },
    create: { entity: 'master', lastPulledAt: new Date(data.serverTime) },
    update: { lastPulledAt: new Date(data.serverTime) },
  });
  return { counts, complete: true, serverTime: data.serverTime };
}
