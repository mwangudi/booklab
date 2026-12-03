import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * A page opened before a duplicate was merged can still send the old product. Its stock
 * and history now live on the product kept, so writing to it would put stock where no
 * list or report shows it. Returns the message to show, or null when none is merged.
 */
export async function mergedProductProblem(db: Db, ids: Array<number | null | undefined>): Promise<string | null> {
  const wanted = [...new Set(ids.filter((x): x is number => x != null))];
  if (wanted.length === 0) return null;
  const merged = await db.book.findFirst({ where: { id: { in: wanted }, mergedIntoId: { not: null } }, select: { title: true, mergedIntoId: true } });
  if (!merged) return null;
  const into = await db.book.findUnique({ where: { id: merged.mergedIntoId! }, select: { title: true, sku: true } });
  return `${merged.title} was merged into ${into ? `${into.title} (${into.sku})` : 'another product'}. Refresh the page and use that product instead.`;
}
