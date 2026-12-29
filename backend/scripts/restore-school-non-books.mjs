// One-off, 29 December 2026: the PM wants school prices rounded up to the next 100 only for
// textbooks and story books. Reads the change list round-prices.mjs wrote when it rounded every
// school price to 100, and puts the school price of every OTHER product (its own, its packs' and
// its branch prices) back to exactly what it was before that run. A price no longer what that
// run saved (edited since) is left alone and listed.
//
//   node scripts/restore-school-non-books.mjs applied.csv out.csv        report only
//   node scripts/restore-school-non-books.mjs applied.csv out.csv GO     make the changes as well

import { readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const [inFile, out, go] = process.argv.slice(2);
if (!inFile || !out) { console.error('Usage: node scripts/restore-school-non-books.mjs <applied.csv> <out.csv> [GO]'); process.exit(1); }
if (!/^mysql:/.test(process.env.DATABASE_URL ?? '')) { console.error('Run this on the website database (MySQL) only.'); process.exit(1); }
const GO = go === 'GO';
const db = new PrismaClient();

/** RFC 4180 rows: quoted fields may hold commas, quotes ("") and newlines. */
function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') quoted = false; else f += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// As standardCategory in src/lib/productCategories.ts.
const schoolBook = (c) => ['textbook', 'storybook'].includes(String(c ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '').replace(/s$/, ''));

const [header, ...lines] = parseCsv(readFileSync(inFile, 'utf8'));
if (header.join(',') !== 'what,sku,title,branch_or_pack,field,before,after') { console.error('Not a round-prices change list.'); process.exit(1); }

const books = new Map((await db.book.findMany({ select: { id: true, sku: true, category: true, priceSchool: true } })).map((b) => [b.sku, b]));
const branches = new Map((await db.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.name, b.id]));

const plan = []; // { model, id, bookId, value }
const report = [['what', 'sku', 'category', 'branch_or_pack', 'school_before', 'rounded_to', 'now', 'set_to', 'note']];
const skipped = [];
for (const [what, sku, , place, field, before, after] of lines) {
  if (field !== 'school') continue;
  const book = books.get(sku);
  if (!book) { skipped.push([what, sku, place, 'product missing']); continue; }
  if (schoolBook(book.category)) continue; // textbooks and story books keep the 100s
  let current; let model; let id;
  if (what === 'product') { current = book.priceSchool; model = 'book'; id = book.id; }
  else if (what === 'pack') {
    const p = await db.productPack.findUnique({ where: { bookId_unit: { bookId: book.id, unit: place } }, select: { id: true, priceSchool: true } });
    if (!p) { skipped.push([what, sku, place, 'pack missing']); continue; }
    current = p.priceSchool; model = 'pack'; id = p.id;
  } else if (what === 'branch price') {
    const branchId = branches.get(place);
    const st = branchId ? await db.stock.findUnique({ where: { branchId_bookId: { branchId, bookId: book.id } }, select: { id: true, priceSchool: true } }) : null;
    if (!st) { skipped.push([what, sku, place, 'branch row missing']); continue; }
    current = st.priceSchool; model = 'stock'; id = st.id;
  } else { skipped.push([what, sku, place, 'unknown row']); continue; }
  const now = current == null ? null : Number(current);
  const target = Number(before);
  if (now != null && Math.abs(now - target) < 0.005) continue; // already back
  if (now == null || Math.abs(now - Number(after)) > 0.005) { report.push([what, sku, book.category, place, before, after, now ?? '', '', 'changed since, left alone']); continue; }
  plan.push({ model, id, bookId: book.id, value: target });
  report.push([what, sku, book.category, place, before, after, now, target, '']);
}
const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
writeFileSync(out, report.map((r) => r.map(q).join(',')).join('\n') + '\n');
const counts = {
  products: plan.filter((p) => p.model === 'book').length, packs: plan.filter((p) => p.model === 'pack').length,
  branchPrices: plan.filter((p) => p.model === 'stock').length, leftAlone: report.slice(1).filter((r) => r[8]).length, skipped: skipped.length,
};
console.log(`To restore: ${JSON.stringify(counts)}. Written to ${out}.`);
if (skipped.length) console.log('Skipped:', JSON.stringify(skipped.slice(0, 20)));
if (!GO) { console.log('Report only. Run again with GO to make the changes.'); await db.$disconnect(); process.exit(0); }

// Products whose own or pack prices change are pulled again by the laptops.
const ids = [...new Set(plan.filter((p) => p.model !== 'stock').map((p) => p.bookId))];
await db.$transaction(async (tx) => {
  const now = new Date();
  for (const p of plan) {
    if (p.model === 'book') await tx.book.update({ where: { id: p.id }, data: { priceSchool: p.value, updatedAt: now } });
    else if (p.model === 'pack') await tx.productPack.update({ where: { id: p.id }, data: { priceSchool: p.value } });
    else await tx.stock.update({ where: { id: p.id }, data: { priceSchool: p.value } });
  }
  if (ids.length) await tx.book.updateMany({ where: { id: { in: ids } }, data: { updatedAt: now } });
  await tx.auditLog.create({ data: { entity: 'book', action: 'RESTORE_SCHOOL_PRICES', details: JSON.stringify({ rule: 'school to 100 only for textbooks and story books; others back to before', ...counts }) } });
}, { timeout: 600_000, maxWait: 20_000 });
// Mark the products changed again after commit, for laptops that pulled meanwhile.
if (ids.length) await db.book.updateMany({ where: { id: { in: ids } }, data: { updatedAt: new Date() } });
console.log(`Restored: ${JSON.stringify(counts)}.`);
await db.$disconnect();
