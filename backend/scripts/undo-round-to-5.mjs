// One-off, 29 December 2026: undo the first price rounding (retail to the next 5, wholesale and
// school to the next 10), which also changed whole-shilling prices. Reads the change list that run
// wrote and sets each changed price back to exactly its old value (415 → 412, 265 → 264.48).
// Then run round-prices.mjs, which rounds only the prices with cents. Run this once, before that:
// afterwards it would undo the new rounding of prices that happen to match the old list.
//
// A price that is no longer what that run saved (edited since) is left alone and listed.
//
//   node scripts/undo-round-to-5.mjs applied.csv out.csv        report only
//   node scripts/undo-round-to-5.mjs applied.csv out.csv GO     make the changes as well

import { readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const [inFile, out, go] = process.argv.slice(2);
if (!inFile || !out) { console.error('Usage: node scripts/undo-round-to-5.mjs <applied.csv> <out.csv> [GO]'); process.exit(1); }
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

const FIELD = { product: { retail: 'unitPrice', wholesale: 'priceWholesale', school: 'priceSchool' }, 'branch price': { retail: 'price', wholesale: 'priceWholesale', school: 'priceSchool' } };

const [header, ...lines] = parseCsv(readFileSync(inFile, 'utf8'));
if (header.join(',') !== 'what,sku,title,branch_or_pack,field,before,after') { console.error('Not a round-prices change list.'); process.exit(1); }

const books = new Map((await db.book.findMany({ select: { id: true, sku: true, unitPrice: true, priceWholesale: true, priceSchool: true } })).map((b) => [b.sku, b]));
const branches = new Map((await db.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.name, b.id]));

const plan = new Map(); // key → { model, where, data, bookId }
const report = [['what', 'sku', 'branch', 'field', 'was_before', 'rounded_to', 'now', 'set_to', 'note']];
const skipped = [];
for (const [what, sku, , place, field, before, after] of lines) {
  const col = FIELD[what]?.[field];
  const book = books.get(sku);
  if (!col || !book) { skipped.push([what, sku, place, field, 'unknown row']); continue; }
  const target = Number(before);
  let current; let key; let where; let model;
  if (what === 'product') {
    current = book[col]; key = `b${book.id}`; where = { id: book.id }; model = 'book';
  } else {
    const branchId = branches.get(place);
    const st = branchId ? await db.stock.findUnique({ where: { branchId_bookId: { branchId, bookId: book.id } }, select: { id: true, [col]: true } }) : null;
    if (!st) { skipped.push([what, sku, place, field, 'branch row missing']); continue; }
    current = st[col]; key = `s${st.id}`; where = { id: st.id }; model = 'stock';
  }
  const now = current == null ? null : Number(current);
  if (now != null && Math.abs(now - target) < 0.005) continue; // already back
  if (now == null || Math.abs(now - Number(after)) > 0.005) { report.push([what, sku, place, field, before, after, now ?? '', '', 'changed since, left alone']); continue; }
  const p = plan.get(key) ?? { model, where, data: {}, bookId: book.id };
  p.data[col] = target; plan.set(key, p);
  report.push([what, sku, place, field, before, after, now, target, '']);
}
const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
writeFileSync(out, report.map((r) => r.map(q).join(',')).join('\n') + '\n');
const fields = [...plan.values()].reduce((t, p) => t + Object.keys(p.data).length, 0);
const counts = { rows: plan.size, prices: fields, leftAlone: report.filter((r) => r[8]).length, skipped: skipped.length };
console.log(`To restore: ${JSON.stringify(counts)}. Written to ${out}.`);
if (skipped.length) console.log('Skipped:', JSON.stringify(skipped.slice(0, 10)));
if (!GO) { console.log('Report only. Run again with GO to make the changes.'); await db.$disconnect(); process.exit(0); }

const ids = [...new Set([...plan.values()].filter((p) => p.model === 'book').map((p) => p.bookId))];
await db.$transaction(async (tx) => {
  const now = new Date();
  for (const p of plan.values()) {
    if (p.model === 'book') await tx.book.update({ where: p.where, data: { ...p.data, updatedAt: now } });
    else await tx.stock.update({ where: p.where, data: p.data });
  }
  await tx.auditLog.create({ data: { entity: 'book', action: 'UNDO_ROUND_PRICES', details: JSON.stringify({ rule: 'back to the exact price before the 29 Dec rounding', ...counts }) } });
}, { timeout: 600_000, maxWait: 20_000 });
// As in round-prices.mjs: mark the products changed again after commit, for laptops mid-pull.
if (ids.length) await db.book.updateMany({ where: { id: { in: ids } }, data: { updatedAt: new Date() } });
console.log(`Restored: ${JSON.stringify(counts)}.`);
await db.$disconnect();
