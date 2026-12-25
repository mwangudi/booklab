import type { FastifyInstance } from 'fastify';
import { authGuard, requireRole, branchScope } from '../middleware/authGuard.js';
import { standardCategory } from '../lib/productCategories.js';
import { onLaptop } from '../lib/mainSite.js';

/**
 * Reporting endpoints — server-side aggregates that respect branch scoping.
 *   GET /pnl?from=&to=&branchId=    profit & loss (revenue, COGS, gross, expenses, net)
 *   GET /sales?from=&to=&branchId=  sales summary + consolidated by branch + detail rows
 *   GET /stock?branchId=            current stock valuation snapshot
 *   GET /top-sellers?from=&to=&branchId=&sort=qty|revenue&limit=  best-selling products
 *   GET /balance-sheet               assets, liabilities and equity as at now (admin, main website)
 */
export async function reportRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard);

  app.get('/pnl', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { from, to, branchId } = req.query as { from?: string; to?: string; branchId?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const dateFilter = { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined };

    const sales = await app.prisma.sale.findMany({
      where: { branchId: scoped, createdAt: dateFilter, voidedAt: null },
      include: { items: true, branch: { select: { id: true, name: true } } },
      take: 20000,
    });
    const expenses = await app.prisma.expense.findMany({
      where: { branchId: scoped, incurredAt: dateFilter },
      include: { branch: { select: { id: true, name: true } } },
      take: 20000,
    });

    type Agg = { branchId: number | null; name: string; revenue: number; cogs: number; expenses: number };
    const byBranch = new Map<number | null, Agg>();
    const ensure = (id: number | null, name: string) => {
      let a = byBranch.get(id);
      if (!a) { a = { branchId: id, name, revenue: 0, cogs: 0, expenses: 0 }; byBranch.set(id, a); }
      return a;
    };

    let revenue = 0, cogs = 0, expenseTotal = 0;
    for (const s of sales) {
      const rev = Number(s.total);
      const cost = s.items.reduce((a, i) => a + i.quantity * Number(i.costPrice), 0);
      revenue += rev; cogs += cost;
      const a = ensure(s.branch.id, s.branch.name);
      a.revenue += rev; a.cogs += cost;
    }
    for (const e of expenses) {
      const amt = Number(e.amount);
      expenseTotal += amt;
      const a = ensure(e.branch?.id ?? null, e.branch?.name ?? 'HQ / unassigned');
      a.expenses += amt;
    }

    const byCategory = new Map<string, number>();
    for (const e of expenses) byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + Number(e.amount));

    const grossProfit = revenue - cogs;
    const netProfit = grossProfit - expenseTotal;

    return {
      summary: {
        revenue,
        cogs,
        grossProfit,
        grossMargin: revenue ? grossProfit / revenue : 0,
        expenses: expenseTotal,
        netProfit,
        netMargin: revenue ? netProfit / revenue : 0,
      },
      byBranch: [...byBranch.values()].map((a) => ({ ...a, grossProfit: a.revenue - a.cogs, netProfit: a.revenue - a.cogs - a.expenses })).sort((x, y) => y.netProfit - x.netProfit),
      byCategory: [...byCategory.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
    };
  });

  app.get('/sales', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { from, to, branchId } = req.query as { from?: string; to?: string; branchId?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const where = { branchId: scoped, createdAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined }, voidedAt: null };
    // Totals come from the database over every sale in the range; only the detail list
    // is capped. Reading at most 5,000 sales used to cut revenue short on long periods.
    const [sales, perBranch, items, branches] = await Promise.all([
      app.prisma.sale.findMany({
        where,
        include: { items: { select: { quantity: true } }, branch: { select: { id: true, name: true } }, user: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      }),
      app.prisma.sale.groupBy({ by: ['branchId'], where, _count: { _all: true }, _sum: { total: true } }),
      app.prisma.saleItem.aggregate({ where: { sale: where }, _sum: { quantity: true } }),
      app.prisma.branch.findMany({ select: { id: true, name: true } }),
    ]);
    const nameOf = new Map(branches.map((b) => [b.id, b.name]));
    const byBranch = perBranch.map((g) => ({ branchId: g.branchId, name: nameOf.get(g.branchId) ?? `Branch #${g.branchId}`, txns: g._count._all, revenue: Number(g._sum.total ?? 0) }));
    const revenue = byBranch.reduce((a, b) => a + b.revenue, 0);
    const txns = byBranch.reduce((a, b) => a + b.txns, 0);
    const rows = sales.map((s) => ({
      id: s.id, date: s.createdAt, branch: s.branch.name, cashier: s.user?.name ?? '—', payment: s.paymentMethod,
      items: s.items.reduce((a, i) => a + i.quantity, 0), total: Number(s.total),
    }));
    return {
      summary: { revenue, txns, itemsSold: items._sum.quantity ?? 0, avgBasket: txns ? revenue / txns : 0 },
      byBranch: byBranch.sort((a, b) => b.revenue - a.revenue),
      rows,
    };
  });

  app.get('/stock', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { branchId } = req.query as { branchId?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const branchWhere = scoped == null ? {} : { id: scoped };
    const branches = await app.prisma.branch.findMany({ where: branchWhere, orderBy: { name: 'asc' }, select: { id: true, name: true } });
    const stock = await app.prisma.stock.findMany({
      where: { branchId: { in: branches.map((b) => b.id) }, book: { deletedAt: null } },
      include: { book: { select: { title: true, sku: true, unitPrice: true, costPrice: true } }, branch: { select: { name: true } } },
      orderBy: [{ branch: { name: 'asc' } }, { book: { title: 'asc' } }],
    });
    const LOW = 5;
    let retailValue = 0, costValue = 0, units = 0;
    const rows = stock.map((r) => {
      const unitPrice = Number(r.price ?? r.book.unitPrice);
      const value = r.quantity * unitPrice;
      // What this branch paid when it has its own cost — the same figure its sales use for COGS.
      retailValue += value; costValue += r.quantity * Number(r.costPrice ?? r.book.costPrice); units += r.quantity;
      return { branch: r.branch.name, title: r.book.title, sku: r.book.sku, quantity: r.quantity, unitPrice, value, status: r.quantity <= 0 ? 'Out of stock' : r.quantity < LOW ? 'Low stock' : 'OK' };
    });
    return { summary: { skuCount: stock.length, units, retailValue, costValue }, rows: rows.slice(0, 5000) };
  });

  // Daily cash-up (Z-report): what each payment method and cashier took at a branch on one day.
  app.get('/zreport', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { date, branchId } = req.query as { date?: string; branchId?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const day = date ? new Date(`${date}T00:00:00`) : new Date();
    const start = new Date(day); start.setHours(0, 0, 0, 0);
    const end = new Date(day); end.setHours(23, 59, 59, 999);

    const [sales, voided, expenses] = await Promise.all([
      app.prisma.sale.findMany({
        where: { branchId: scoped, createdAt: { gte: start, lte: end }, voidedAt: null },
        include: { items: true, user: { select: { id: true, name: true } }, branch: { select: { name: true } } },
      }),
      app.prisma.sale.findMany({
        where: { branchId: scoped, createdAt: { gte: start, lte: end }, NOT: { voidedAt: null } },
        include: { voidedBy: { select: { name: true } } },
      }),
      // Payroll posts its cost on the last day of the month; it is paid by bank, not
      // out of the till, so it must not come off the cash the drawer should hold.
      app.prisma.expense.findMany({ where: { branchId: scoped, incurredAt: { gte: start, lte: end }, payrollRunId: null } }),
    ]);

    // A delivered invoice is booked as a sale so stock and COGS flow, but the school
    // pays on account — none of that money is in the drawer. Report it on its own line.
    const onAccount = new Set(
      (await app.prisma.invoice.findMany({ where: { saleId: { in: sales.map((s) => s.id) } }, select: { saleId: true } }))
        .map((i) => i.saleId),
    );

    const byMethod = new Map<string, { method: string; txns: number; amount: number }>();
    const byCashier = new Map<number, { name: string; txns: number; amount: number }>();
    let revenue = 0, cogs = 0, itemsSold = 0, discounts = 0;

    for (const s of sales) {
      const amt = Number(s.total);
      revenue += amt;
      discounts += Number(s.discount ?? 0);
      cogs += s.items.reduce((a, i) => a + i.quantity * Number(i.costPrice), 0);
      itemsSold += s.items.reduce((a, i) => a + i.quantity, 0);
      const method = onAccount.has(s.id) ? 'INVOICE' : s.paymentMethod;
      const m = byMethod.get(method) ?? { method, txns: 0, amount: 0 };
      m.txns += 1; m.amount += amt; byMethod.set(method, m);
      const c = byCashier.get(s.userId) ?? { name: s.user?.name ?? `User #${s.userId}`, txns: 0, amount: 0 };
      c.txns += 1; c.amount += amt; byCashier.set(s.userId, c);
    }

    const cashTaken = byMethod.get('CASH')?.amount ?? 0;
    const cashExpenses = expenses.reduce((a, e) => a + Number(e.amount), 0);

    return {
      date: start.toISOString().slice(0, 10),
      branch: sales[0]?.branch?.name ?? null,
      summary: {
        revenue,
        cogs,
        grossProfit: revenue - cogs,
        txns: sales.length,
        itemsSold,
        avgBasket: sales.length ? revenue / sales.length : 0,
        discounts,
        voidedCount: voided.length,
        voidedAmount: voided.reduce((a, s) => a + Number(s.total), 0),
        expenses: cashExpenses,
        expectedCash: cashTaken - cashExpenses,
      },
      byMethod: [...byMethod.values()].sort((a, b) => b.amount - a.amount),
      byCashier: [...byCashier.values()].sort((a, b) => b.amount - a.amount),
      voids: voided.map((s) => ({ id: s.id, total: Number(s.total), reason: s.voidReason, by: s.voidedBy?.name ?? '—', at: s.voidedAt })),
    };
  });

  // Best sellers: products ranked by units sold or by money taken over a period.
  // Delivered invoices are booked as sales, so school orders count here too.
  app.get('/top-sellers', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { from, to, branchId, sort, limit } = req.query as { from?: string; to?: string; branchId?: string; sort?: string; limit?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const by: 'qty' | 'revenue' = sort === 'revenue' ? 'revenue' : 'qty';
    // Every product by default; the dashboard card asks for just the top few.
    const cap = limit ? Math.min(Math.max(Number(limit) || 5, 1), 1000) : Infinity;

    const sales = await app.prisma.sale.findMany({
      where: { branchId: scoped, createdAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined }, voidedAt: null },
      select: {
        id: true,
        total: true,
        items: { select: { bookId: true, quantity: true, unitPrice: true, costPrice: true, packSize: true, packPrice: true } },
      },
    });

    // A product merged into another keeps its old sale lines; count them under the one kept.
    const merged = new Map(
      (await app.prisma.book.findMany({ where: { mergedIntoId: { not: null } }, select: { id: true, mergedIntoId: true } }))
        .map((b) => [b.id, b.mergedIntoId as number]),
    );
    const keptId = (id: number) => {
      let cur = id;
      for (let hops = 0; merged.has(cur) && hops < 10; hops++) cur = merged.get(cur)!;
      return cur;
    };

    type Agg = { bookId: number; qty: number; revenue: number; cost: number; sales: Set<number> };
    const byBook = new Map<number, Agg>();
    let units = 0, revenue = 0, cost = 0, salesTotal = 0;
    for (const s of sales) {
      // The line's money as rung up: a pack line is priced per pack, not per piece.
      const lines = s.items.map((i) => ({
        i,
        amount: i.packPrice != null && i.packSize > 1 ? Number(i.packPrice) * (i.quantity / i.packSize) : Number(i.unitPrice) * i.quantity,
      }));
      const gross = lines.reduce((a, l) => a + l.amount, 0);
      salesTotal += Number(s.total);
      // Share a till discount across the lines. Never scale up: a delivered invoice's total
      // can include service lines that are no product, and those stay under "other charges".
      // A gap of a few cents is only the per-piece price having been rounded: scale over it.
      const pieces = s.items.reduce((n, i) => n + i.quantity, 0);
      const gap = Number(s.total) - gross;
      const factor = gross > 0 ? (gap <= 0.005 * pieces + 0.01 ? Number(s.total) / gross : 1) : 0;
      for (const { i, amount } of lines) {
        const id = keptId(i.bookId);
        const a = byBook.get(id) ?? { bookId: id, qty: 0, revenue: 0, cost: 0, sales: new Set<number>() };
        const net = amount * factor;
        const c = i.quantity * Number(i.costPrice);
        a.qty += i.quantity; a.revenue += net; a.cost += c; a.sales.add(s.id);
        byBook.set(id, a);
        units += i.quantity; revenue += net; cost += c;
      }
    }

    const ids = [...byBook.keys()];
    const [books, stock] = await Promise.all([
      app.prisma.book.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, sku: true, category: true, unit: true } }),
      app.prisma.stock.groupBy({ by: ['bookId'], where: { bookId: { in: ids }, branchId: scoped }, _sum: { quantity: true } }),
    ]);
    const bookOf = new Map(books.map((b) => [b.id, b]));
    const onHandOf = new Map(stock.map((s) => [s.bookId, s._sum.quantity ?? 0]));

    const all = [...byBook.values()].map((a) => {
      const b = bookOf.get(a.bookId);
      const profit = a.revenue - a.cost;
      return {
        bookId: a.bookId,
        title: b?.title ?? `Product #${a.bookId}`,
        sku: b?.sku ?? '',
        category: standardCategory(b?.category) ?? '—',
        unit: b?.unit ?? 'Piece',
        qty: a.qty,
        salesCount: a.sales.size,
        revenue: Math.round(a.revenue * 100) / 100,
        profit: Math.round(profit * 100) / 100,
        margin: a.revenue > 0 ? profit / a.revenue : 0,
        onHand: onHandOf.get(a.bookId) ?? 0,
      };
    });
    all.sort((x, y) => (by === 'revenue' ? y.revenue - x.revenue || y.qty - x.qty : y.qty - x.qty || y.revenue - x.revenue));

    const byCategory = new Map<string, { category: string; products: number; qty: number; revenue: number }>();
    for (const r of all) {
      const c = byCategory.get(r.category) ?? { category: r.category, products: 0, qty: 0, revenue: 0 };
      c.products += 1; c.qty += r.qty; c.revenue += r.revenue;
      byCategory.set(r.category, c);
    }

    return {
      sort: by,
      summary: {
        products: all.length,
        units,
        revenue,
        profit: revenue - cost,
        txns: sales.length,
        // Money on the same sales that belongs to no product (invoice service lines).
        // Products plus this equals the sales report's revenue.
        otherCharges: Math.max(Math.round((salesTotal - revenue) * 100) / 100, 0),
      },
      byCategory: [...byCategory.values()].sort((a, b) => b.revenue - a.revenue),
      rows: all.slice(0, cap).map((r, n) => ({ rank: n + 1, ...r })),
    };
  });

  // Re-order list: everything at or below the low-stock threshold.
  app.get('/low-stock', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req, reply) => {
    const { branchId, threshold } = req.query as { branchId?: string; threshold?: string };
    const scoped = branchScope(req, reply, branchId ? Number(branchId) : undefined);
    const limit = Math.max(0, Number(threshold ?? 5) || 5);
    const rows = await app.prisma.stock.findMany({
      where: { branchId: scoped, quantity: { lte: limit }, book: { deletedAt: null } },
      include: {
        book: { select: { title: true, sku: true, category: true, unitPrice: true, costPrice: true } },
        branch: { select: { name: true } },
      },
      orderBy: [{ quantity: 'asc' }],
      // One row per product per branch, so this has to clear catalogue x branches.
      take: 20000,
    });
    const mapped = rows.map((r) => ({
      branch: r.branch.name,
      title: r.book.title,
      sku: r.book.sku,
      category: standardCategory(r.book.category) ?? '—',
      quantity: r.quantity,
      unitPrice: Number(r.price ?? r.book.unitPrice),
      costPrice: Number(r.costPrice ?? r.book.costPrice),
      suggestedOrder: Math.max(limit * 2 - r.quantity, 0),
      status: r.quantity <= 0 ? 'Out of stock' : 'Low stock',
    }));
    return {
      threshold: limit,
      summary: {
        skuCount: mapped.length,
        outCount: mapped.filter((r) => r.quantity <= 0).length,
        lowCount: mapped.filter((r) => r.quantity > 0).length,
        reorderCost: mapped.reduce((a, r) => a + r.suggestedOrder * r.costPrice, 0),
      },
      rows: mapped,
    };
  });

  /**
   * Balance sheet as at now, for the whole business, from what Booklab records. There is no
   * ledger: stock is valued at cost, debtors and creditors come from invoices, supplier bills
   * and their payments (with opening balances), and cash is money in less money out since
   * records began. Equity is what is left: profit to date, plus the rest (capital put in or
   * taken out, and anything Booklab does not record). Main website only: a laptop holds only
   * part of the records.
   */
  app.get('/balance-sheet', { preHandler: requireRole('ADMIN') }, async (_req, reply) => {
    if (onLaptop) return reply.code(409).send({ error: 'Open the balance sheet on www.booklabbookshop.co.ke: a laptop holds only part of the records, so its figures would be wrong.' });
    const n = (v: unknown) => Number(v ?? 0);
    const r2 = (v: number) => Math.round(v * 100) / 100;

    const [branches, stock, invoices, allocated, unallocated, customers, suppliers, posted, supplierPaid, expenseSum] = await Promise.all([
      app.prisma.branch.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      app.prisma.stock.findMany({ where: { book: { deletedAt: null } }, select: { branchId: true, quantity: true, costPrice: true, book: { select: { costPrice: true } } } }),
      app.prisma.invoice.findMany({ where: { OR: [{ deletedAt: null, status: { in: ['ISSUED', 'DELIVERED', 'PAID'] } }, { status: 'CANCELLED' }] }, select: { id: true, customerId: true, status: true, total: true, subtotal: true, saleId: true, deliveredAt: true } }),
      app.prisma.customerPayment.groupBy({ by: ['invoiceId'], where: { deletedAt: null, invoiceId: { not: null } }, _sum: { amount: true } }),
      app.prisma.customerPayment.groupBy({ by: ['customerId'], where: { deletedAt: null, invoiceId: null }, _sum: { amount: true } }),
      app.prisma.customer.findMany({ select: { id: true, openingBalance: true } }),
      app.prisma.supplier.findMany({ select: { id: true, openingBalance: true } }),
      app.prisma.goodsReceipt.groupBy({ by: ['supplierId'], where: { deletedAt: null, status: 'POSTED' }, _sum: { totalCost: true } }),
      app.prisma.supplierPayment.groupBy({ by: ['supplierId'], where: { deletedAt: null }, _sum: { amount: true } }),
      app.prisma.expense.aggregate({ where: { deletedAt: null }, _sum: { amount: true } }),
    ]);

    // Stock at cost, as the dashboard values it.
    const stockBy = new Map<number, number>();
    for (const s of stock) stockBy.set(s.branchId, (stockBy.get(s.branchId) ?? 0) + s.quantity * n(s.costPrice ?? s.book.costPrice));
    const stockByBranch = branches.map((b) => ({ branchId: b.id, name: b.name, value: r2(stockBy.get(b.id) ?? 0) })).filter((b) => b.value !== 0);
    const stockValue = r2([...stockBy.values()].reduce((a, v) => a + v, 0));

    // Debtors: each customer's opening balance plus what is left on invoices whose goods have gone
    // out. Money paid on an invoice not delivered yet, on a cancelled one, or beyond an invoice's
    // total is the customer's credit (paid in advance). An invoice marked paid with no payment row
    // uses up the customer's payments not tied to an invoice first; only what is still uncovered
    // is taken as money received without a payment row.
    const paidOn = new Map(allocated.map((p) => [p.invoiceId as number, n(p._sum.amount)]));
    const owedBy = new Map<number, number>(customers.map((c) => [c.id, n(c.openingBalance)]));
    const add = (id: number, v: number) => owedBy.set(id, (owedBy.get(id) ?? 0) + v);
    const markedPaid = new Map<number, number>();
    // A delivery makes a sale only when it moves stock, so invoices with no product lines never
    // made one. A sale voided at the till has already left the sales total.
    const [withGoods, voided] = await Promise.all([
      app.prisma.invoiceItem.groupBy({ by: ['invoiceId'], where: { bookId: { not: null }, invoiceId: { in: invoices.map((i) => i.id) } } }),
      app.prisma.sale.findMany({ where: { voidedAt: { not: null }, id: { in: invoices.map((i) => i.saleId).filter((v): v is number => v != null) } }, select: { id: true, total: true } }),
    ]);
    const hasGoods = new Set(withGoods.map((g) => g.invoiceId));
    const voidedTotal = new Map(voided.map((v) => [v.id, n(v.total)]));
    let invoiceSales = 0;
    for (const i of invoices) {
      const paid = paidOn.get(i.id) ?? 0;
      const delivered = i.deliveredAt != null || i.saleId != null;
      if (i.status === 'CANCELLED') { add(i.customerId, -paid); continue; }
      // All of a delivered invoice's sales together come to its subtotal (before VAT), however many deliveries.
      // Less its first sale if that was voided: later deliveries' sales still stand.
      if (delivered && hasGoods.has(i.id)) invoiceSales += Math.max(0, n(i.subtotal) - (i.saleId != null ? voidedTotal.get(i.saleId) ?? 0 : 0));
      const left = n(i.total) - paid;
      if (i.status === 'PAID') {
        if (left > 0) markedPaid.set(i.customerId, (markedPaid.get(i.customerId) ?? 0) + left);
        else add(i.customerId, left);
      } else if (delivered) add(i.customerId, left);
      else add(i.customerId, -paid);
    }
    let settledWithoutPayment = 0;
    const pool = new Map(unallocated.map((p) => [p.customerId, n(p._sum.amount)]));
    for (const id of new Set([...pool.keys(), ...markedPaid.keys()])) {
      const free = pool.get(id) ?? 0, due = markedPaid.get(id) ?? 0, used = Math.min(free, due);
      settledWithoutPayment += due - used;
      add(id, -(free - used));
    }
    let receivables = 0, customerCredit = 0, debtors = 0;
    for (const v of owedBy.values()) {
      if (v > 0.005) { receivables += v; debtors += 1; } else if (v < -0.005) customerCredit += -v;
    }

    // Creditors: each supplier's opening balance plus posted bills less payments.
    const billed = new Map(posted.map((g) => [g.supplierId, n(g._sum.totalCost)]));
    const paidTo = new Map(supplierPaid.map((p) => [p.supplierId, n(p._sum.amount)]));
    let payables = 0, supplierAdvances = 0, creditors = 0;
    for (const s of suppliers) {
      const v = n(s.openingBalance) + (billed.get(s.id) ?? 0) - (paidTo.get(s.id) ?? 0);
      if (v > 0.005) { payables += v; creditors += 1; } else if (v < -0.005) supplierAdvances += -v;
    }

    // Cash, M-Pesa and bank: money in less money out. Sales made from an invoice are not cash
    // received; their money arrives as the customer's payments.
    const [customerPaid, allSales, items] = await Promise.all([
      app.prisma.customerPayment.aggregate({ where: { deletedAt: null }, _sum: { amount: true } }),
      app.prisma.sale.aggregate({ where: { voidedAt: null }, _sum: { total: true } }),
      app.prisma.saleItem.findMany({ where: { sale: { voidedAt: null } }, select: { quantity: true, costPrice: true } }),
    ]);
    const tillSales = Math.max(0, n(allSales._sum.total) - invoiceSales);
    const cashIn = { sales: tillSales, customerPayments: n(customerPaid._sum.amount), settledInvoices: settledWithoutPayment };
    const cashOut = { expenses: n(expenseSum._sum.amount), supplierPayments: [...paidTo.values()].reduce((a, v) => a + v, 0) };
    const cash = cashIn.sales + cashIn.customerPayments + cashIn.settledInvoices - cashOut.expenses - cashOut.supplierPayments;

    // Profit to date, worked out as the profit & loss report does.
    const revenue = n(allSales._sum.total);
    const cogs = items.reduce((a, i) => a + i.quantity * n(i.costPrice), 0);
    const profitToDate = revenue - cogs - cashOut.expenses;

    const assetsTotal = stockValue + receivables + supplierAdvances + cash;
    const liabilitiesTotal = payables + customerCredit;
    const equityTotal = assetsTotal - liabilitiesTotal;
    return {
      asAt: new Date().toISOString(),
      assets: { stock: stockValue, stockByBranch, receivables: r2(receivables), debtors, supplierAdvances: r2(supplierAdvances), cash: r2(cash), total: r2(assetsTotal) },
      liabilities: { payables: r2(payables), creditors, customerCredit: r2(customerCredit), total: r2(liabilitiesTotal) },
      equity: { profitToDate: r2(profitToDate), other: r2(equityTotal - profitToDate), total: r2(equityTotal) },
      cashIn: { sales: r2(cashIn.sales), customerPayments: r2(cashIn.customerPayments), settledInvoices: r2(cashIn.settledInvoices) },
      cashOut: { expenses: r2(cashOut.expenses), supplierPayments: r2(cashOut.supplierPayments) },
      profit: { revenue: r2(revenue), cogs: r2(cogs), expenses: r2(cashOut.expenses) },
    };
  });
}
