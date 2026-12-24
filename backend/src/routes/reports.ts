import type { FastifyInstance } from 'fastify';
import { authGuard, requireRole, branchScope } from '../middleware/authGuard.js';
import { standardCategory } from '../lib/productCategories.js';

/**
 * Reporting endpoints — server-side aggregates that respect branch scoping.
 *   GET /pnl?from=&to=&branchId=    profit & loss (revenue, COGS, gross, expenses, net)
 *   GET /sales?from=&to=&branchId=  sales summary + consolidated by branch + detail rows
 *   GET /stock?branchId=            current stock valuation snapshot
 *   GET /top-sellers?from=&to=&branchId=&sort=qty|revenue&limit=  best-selling products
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
}
