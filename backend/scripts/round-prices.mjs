// Round catalogue prices once to the PM's rules (December 2026): retail and wholesale with cents up
// to the next 10 shillings (264.48 → 270; whole prices like 412 not touched); every school price up
// to the next 100 (264.48 → 300, 412 → 500).
//
// Rounds products (archived ones too), their pack prices and branch price overrides. Cost
// prices and documents already written are left alone. From now on the server rounds every
// price it saves (src/lib/priceRounding.ts), so this is needed only once.
//
//   node scripts/round-prices.mjs out.csv        report only: write the changes to out.csv
//   node scripts/round-prices.mjs out.csv GO     make the changes as well
//
// Run it on the website (MySQL). Changed products get a fresh updatedAt, so branch laptops pull
// the new prices on their next sync. Restart the API afterwards: it caches the catalogue.

import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const [out, go] = process.argv.slice(2);
if (!out) { console.error('Usage: node scripts/round-prices.mjs <changes.csv> [GO]'); process.exit(1); }
if (!/^mysql:/.test(process.env.DATABASE_URL ?? '')) { console.error('Run this on the website database (MySQL) only.'); process.exit(1); }
const GO = go === 'GO';
const db = new PrismaClient();

// The same rule as src/lib/priceRounding.ts.
const roundUp = (v, step, centsOnly) => {
  if (v == null || !(v > 0)) return v;
  const cents = Math.round(v * 100);
  return centsOnly && cents % 100 === 0 ? cents / 100 : Math.ceil(cents / (step * 100)) * step;
};
const n = (v) => (v == null ? null : Number(v));

const books = await db.book.findMany({ select: { id: true, sku: true, title: true, unitPrice: true, priceWholesale: true, priceSchool: true } });
const packs = await db.productPack.findMany({ select: { id: true, bookId: true, unit: true, price: true, priceWholesale: true, priceSchool: true } });
const stock = await db.stock.findMany({
  where: { OR: [{ price: { not: null } }, { priceWholesale: { not: null } }, { priceSchool: { not: null } }] },
  select: { id: true, bookId: true, price: true, priceWholesale: true, priceSchool: true, branch: { select: { name: true } } },
});
const bookById = new Map(books.map((b) => [b.id, b]));

const csv = [['what', 'sku', 'title', 'branch_or_pack', 'field', 'before', 'after']];
const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const plan = { Book: [], ProductPack: [], Stock: [] };

function consider(model, label, row, book, place, retailField) {
  const data = {};
  for (const [f, field, step, centsOnly] of [['retail', retailField, 10, true], ['wholesale', 'priceWholesale', 10, true], ['school', 'priceSchool', 100, false]]) {
    const a = n(row[field]);
    const b = roundUp(a, step, centsOnly);
    if (a != null && a !== b) { data[field] = b; csv.push([label, book.sku, book.title, place, f, a.toFixed(2), b.toFixed(2)]); }
  }
  if (Object.keys(data).length) plan[model].push({ id: row.id, bookId: book.id, data });
}
for (const b of books) consider('Book', 'product', b, b, '', 'unitPrice');
for (const p of packs) { const b = bookById.get(p.bookId); if (b) consider('ProductPack', 'pack', p, b, p.unit, 'price'); }
for (const st of stock) { const b = bookById.get(st.bookId); if (b) consider('Stock', 'branch price', st, b, st.branch.name, 'price'); }
writeFileSync(out, csv.map((r) => r.map(q).join(',')).join('\n') + '\n');
const counts = { products: plan.Book.length, packs: plan.ProductPack.length, branchPrices: plan.Stock.length, prices: csv.length - 1 };
console.log(`To round: ${JSON.stringify(counts)}. Changes written to ${out}.`);

if (!GO) { console.log('Report only. Run again with GO to make the changes.'); await db.$disconnect(); process.exit(0); }

// Products whose own or pack prices change are pulled again by the laptops, packs and all.
const ids = [...new Set([...plan.Book.map((x) => x.id), ...plan.ProductPack.map((x) => x.bookId)])];
await db.$transaction(async (tx) => {
  const now = new Date();
  for (const x of plan.Book) await tx.book.update({ where: { id: x.id }, data: { ...x.data, updatedAt: now } });
  for (const x of plan.ProductPack) await tx.productPack.update({ where: { id: x.id }, data: x.data });
  for (const x of plan.Stock) await tx.stock.update({ where: { id: x.id }, data: x.data });
  if (ids.length) await tx.book.updateMany({ where: { id: { in: ids } }, data: { updatedAt: now } });
  await tx.auditLog.create({ data: { entity: 'book', action: 'ROUND_PRICES', details: JSON.stringify({ rule: 'retail and wholesale with cents up to the next 10; every school price up to the next 100', ...counts }) } });
}, { timeout: 600_000, maxWait: 20_000 });
// A laptop that pulled while the transaction ran may have moved its cursor past the first
// updatedAt without seeing the new prices: mark the same products changed once more, after commit.
if (ids.length) await db.book.updateMany({ where: { id: { in: ids } }, data: { updatedAt: new Date() } });
console.log(`Rounded: ${JSON.stringify(counts)}.`);
await db.$disconnect();
