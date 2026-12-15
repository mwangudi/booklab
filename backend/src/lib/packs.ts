import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Packs: a product is stocked and counted in its own unit (Piece) and may also be sold or
 * received by the pack: Dozen of 12, Box of 50. Stock, costs and reports always stay in the
 * product's own unit. A document line keeps its own copy of the pack size, so changing a
 * product's packs later never changes a document already written.
 */
export interface Pack {
  unit: string;
  size: number;
  price: unknown;
  priceWholesale: unknown;
  priceSchool: unknown;
}

export const PACK_FIELDS = { unit: true, size: true, price: true, priceWholesale: true, priceSchool: true } as const;
export const sameUnit = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * What one pack costs at a tier. `piecePrice` is the product's price for one at that tier.
 * A price not set is the pieces' price times the pieces; a wholesale or school customer never
 * pays more for a pack than its retail price. (frontend/src/lib/packs.ts does the same sum.)
 */
export function packPrice(pack: Pack, tier: string, piecePrice: number): number {
  const set = tier === 'WHOLESALE' ? pack.priceWholesale : tier === 'SCHOOL' ? pack.priceSchool : pack.price;
  if (set != null) return Number(set);
  const pieces = round2(piecePrice * pack.size);
  return tier !== 'RETAIL' && pack.price != null ? Math.min(pieces, Number(pack.price)) : pieces;
}

type Db = PrismaClient | Prisma.TransactionClient;

/** Each product's packs, by product id. Products with none are absent. */
export async function packsByBook(db: Db, bookIds?: number[]): Promise<Map<number, Pack[]>> {
  const rows = await db.productPack.findMany({
    where: bookIds ? { bookId: { in: bookIds } } : {},
    orderBy: [{ size: 'asc' }, { id: 'asc' }],
    select: { bookId: true, ...PACK_FIELDS },
  });
  const map = new Map<number, Pack[]>();
  for (const { bookId, ...pack } of rows) map.set(bookId, [...(map.get(bookId) ?? []), pack]);
  return map;
}

/**
 * A pack of this size the product had until a change in the last week, from the change log. A
 * till that was offline meanwhile may have sold by it. Undefined when there was none, so a sale
 * cannot simply claim a pack.
 */
export async function recentPack(db: Db, bookId: number, size: number): Promise<Pack | undefined> {
  const rows = await db.auditLog.findMany({
    where: { entity: 'book', entityId: bookId, action: 'UPDATE', createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) }, details: { contains: '"packs"' } },
    orderBy: { id: 'desc' },
    take: 50,
    select: { details: true },
  });
  for (const r of rows) {
    try {
      const from = (JSON.parse(r.details ?? '{}') as { packs?: { from?: Pack[] } }).packs?.from;
      const hit = from?.find((p) => Number(p.size) === size);
      if (hit) return hit;
    } catch {
      /* not a readable entry */
    }
  }
  return undefined;
}

type Line = { bookId?: number | null; unit: string; packSize?: number; description?: string };

/**
 * Settle how many of the product one of each line's unit is. The product's own packs decide;
 * a line already saved may keep the size it was saved with, even if the product's pack has
 * changed or gone since. A size that is neither means the page is out of date, and its price
 * was for that other size, so the save is refused. With no size sent (a page opened before packs
 * existed) a saved line keeps its own and a new one counts as 1, as that page showed it.
 */
export async function withPackSizes<L extends Line>(
  db: Db,
  lines: L[],
  saved: Array<{ bookId: number | null; unit: string; packSize: number }> = [],
): Promise<Array<L & { packSize: number }>> {
  const ids = [...new Set(lines.map((l) => l.bookId).filter((x): x is number => x != null))];
  const packs = ids.length ? await packsByBook(db, ids) : new Map<number, Pack[]>();
  return lines.map((l) => {
    if (l.bookId == null) return { ...l, packSize: 1 };
    const current = packs.get(l.bookId)?.find((p) => sameUnit(p.unit, l.unit))?.size ?? 1;
    const kept = saved.filter((s) => s.bookId === l.bookId && sameUnit(s.unit, l.unit)).map((s) => s.packSize);
    if (l.packSize == null) return { ...l, packSize: kept[0] ?? 1 };
    if (l.packSize !== current && !kept.includes(l.packSize)) {
      const now = current > 1 ? `now holds ${current}` : 'is no longer a pack of it';
      throw Object.assign(new Error(`${l.description || 'A product'}: ${l.unit} ${now}, so its price may be wrong. Refresh the page and choose the unit again.`), { statusCode: 409 });
    }
    return { ...l, packSize: l.packSize };
  });
}
