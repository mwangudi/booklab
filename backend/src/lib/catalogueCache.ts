import { createHash } from 'node:crypto';
import type { Book, PrismaClient } from '@prisma/client';
import { standardCategory } from './productCategories.js';
import { packsByBook } from './packs.js';

/**
 * The live catalogue (not archived), title order, categories in their standard
 * spelling, kept in memory between requests.
 *
 * Reading ~8,500 products through Prisma takes over half a second, and the till,
 * Stock levels and Products pages all start with it. The copy is used while the number of
 * products and the latest `updatedAt` are unchanged (one small query), and no write in this
 * process has called `invalidateCatalogue()` since.
 *
 * Some changes that check cannot see: a slow transaction committing an older `updatedAt`, a
 * laptop syncing a cloud edit stamped earlier than its own latest, or SQL run by hand. So a
 * copy over a minute old is still used, but read again in the background for the next
 * request: nobody waits for it.
 *
 * `etag` is a hash of the list itself, so it changes exactly when what is sent changes.
 * Callers must not change the returned objects: they are shared between requests.
 */
const MAX_AGE_MS = 60_000;

interface Copy {
  key: string;
  at: number;
  books: Book[];
  etag: string;
}
let cached: Copy | null = null;
let loading: { key: string; promise: Promise<Copy> } | null = null;
let generation = 0;

/** Drop the copy after a product write, so the next read sees it straight away. */
export function invalidateCatalogue() {
  generation += 1;
  cached = null;
  loading = null;
}

/**
 * Prices as the text they are sent as. Prisma's Decimal objects are slow to turn into JSON,
 * thousands at a time; everything here reads prices with Number(), which takes either.
 */
const text = (v: unknown) => (v == null ? null : String(v));
const plain = (b: Book) =>
  ({
    ...b,
    unitPrice: text(b.unitPrice), priceWholesale: text(b.priceWholesale), priceSchool: text(b.priceSchool),
    costPrice: text(b.costPrice), vatRate: text(b.vatRate),
  }) as unknown as Book;

async function version(prisma: PrismaClient): Promise<string> {
  const a = await prisma.book.aggregate({ _count: { _all: true }, _max: { updatedAt: true } });
  return `${a._count._all}-${a._max.updatedAt?.getTime() ?? 0}`;
}

export async function liveCatalogue(prisma: PrismaClient): Promise<{ books: Book[]; etag: string }> {
  const key = await version(prisma);
  if (cached && cached.key === key) {
    const copy = cached;
    if (Date.now() - copy.at >= MAX_AGE_MS) void load(prisma, key).catch(() => undefined);
    return copy;
  }
  return load(prisma, key);
}

/** After a product write: read the list again now, so the next page to ask has it ready. */
export function warmCatalogue(prisma: PrismaClient): void {
  void liveCatalogue(prisma).catch(() => undefined);
}

function load(prisma: PrismaClient, key: string): Promise<Copy> {
  // Requests arriving together while it loads share one read.
  if (!loading || loading.key !== key) {
    const gen = generation;
    const promise = Promise.all([prisma.book.findMany({ where: { deletedAt: null }, orderBy: { title: 'asc' } }), packsByBook(prisma)])
      .then(([rows, packs]): Copy => {
        // Only products sold by the pack carry `packs`.
        const books = rows.map((b) => ({ ...plain(b), category: standardCategory(b.category), ...(packs.has(b.id) ? { packs: packs.get(b.id) } : {}) }));
        const etag = createHash('sha1').update(JSON.stringify(books)).digest('base64url');
        // Nothing changed: keep the same list, and what was worked out from it (duplicates).
        return { key, at: Date.now(), books: cached?.etag === etag ? cached.books : books, etag };
      });
    const entry = { key, promise };
    loading = entry;
    promise.then(
      (copy) => {
        // Only the newest read, and only if nothing was written meanwhile, becomes the copy.
        if (loading === entry) {
          loading = null;
          if (gen === generation) cached = copy;
        }
      },
      () => {
        if (loading === entry) loading = null;
      },
    );
  }
  return loading.promise;
}
