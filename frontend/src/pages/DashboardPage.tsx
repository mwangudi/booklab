import { Link } from 'react-router-dom';
import { Boxes, PackagePlus, Plus, ReceiptText, ShoppingCart, TrendingUp, Trophy, Wallet } from 'lucide-react';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { useLaptop } from '../lib/laptop';
import { useCan } from '../lib/permissions';
import { dateShort, fmt, money, startOfMonth, today } from '../lib/format';
import type { PnlReport, StockValuation, TodayByBranch, TopSellersReport } from '../types';
import { TopBars } from './reports/TopSellersReportPage';
import { Button, Card, KpiCard, Loading, PageHeader, Pill, SectionTitle, Table, Td, Th } from '../components/ui';
import { DueStockTakes } from '../components/StockTakeSchedule';
import { invoicePath } from '../lib/invoiceLink';
import { FileClock, Inbox } from 'lucide-react';

interface FollowUp {
  owed: number;
  owingCount: number;
  overdueTotal: number;
  overdueCount: number;
  overdue: Array<{ id: number; ref: string | null; number: string; customer: string; dueDate: string; balance: number }>;
  draftDays: number;
  oldDraftCount: number;
  oldDraftTotal: number;
  oldDrafts: Array<{ id: number; ref: string | null; number: string; customer: string; total: number; updatedAt: string }>;
}

/** Invoices that need chasing: money owed, past due, and drafts never issued. */
function InvoiceFollowUp() {
  const { data } = useApi<FollowUp>('/api/invoices/follow-up');
  if (!data || (data.owingCount === 0 && data.oldDraftCount === 0)) return null;
  return (
    <Card className="p-5">
      <SectionTitle right={<Link to="/invoices" className="text-xs text-primary hover:underline">Invoices</Link>}>
        <span className="flex items-center gap-2">
          <FileClock className="h-4 w-4" /> Invoices to follow up
        </span>
      </SectionTitle>
      <div className="grid sm:grid-cols-3 gap-4 mt-3">
        <KpiCard label="Customers owe" value={money(data.owed)} sub={`${data.owingCount} invoice${data.owingCount === 1 ? '' : 's'}`} tone={data.owed > 0 ? 'amber' : 'green'} />
        <KpiCard label="Overdue" value={money(data.overdueTotal)} sub={`${data.overdueCount} past the due date`} tone={data.overdueCount > 0 ? 'red' : 'green'} />
        <KpiCard
          label={`Drafts waiting ${data.draftDays}+ days`}
          value={fmt(data.oldDraftCount)}
          sub={data.oldDraftCount > 0 ? `${money(data.oldDraftTotal)} not yet issued` : 'None'}
          tone={data.oldDraftCount > 0 ? 'amber' : 'green'}
        />
      </div>
      {(data.overdue.length > 0 || data.oldDrafts.length > 0) && (
        <div className="grid lg:grid-cols-2 gap-4 mt-4 text-sm">
          {data.overdue.length > 0 && (
            <div>
              <div className="text-[11px] uppercase text-muted-foreground mb-1">Overdue</div>
              <ul className="space-y-1">
                {data.overdue.map((i) => (
                  <li key={i.id} className="flex justify-between gap-3">
                    <Link to={invoicePath(i)} className="text-primary hover:underline truncate">
                      {i.number} · {i.customer}
                    </Link>
                    <span className="shrink-0 text-muted-foreground">
                      due {dateShort(i.dueDate)} · <span className="font-mono text-foreground">{money(i.balance)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.oldDrafts.length > 0 && (
            <div>
              <div className="text-[11px] uppercase text-muted-foreground mb-1">Drafts not issued</div>
              <ul className="space-y-1">
                {data.oldDrafts.map((d) => (
                  <li key={d.id} className="flex justify-between gap-3">
                    <Link to={invoicePath(d)} className="text-primary hover:underline truncate">
                      {d.number} · {d.customer}
                    </Link>
                    <span className="shrink-0 text-muted-foreground">
                      last edited {dateShort(d.updatedAt)} · <span className="font-mono text-foreground">{money(d.total)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/** This month's five best sellers by units, opening the full report. */
function BestSellersCard() {
  const from = startOfMonth();
  const { data, error } = useApi<TopSellersReport>(`/api/reports/top-sellers?from=${from}&to=${today()}T23:59:59&sort=qty&limit=5`);
  const month = new Date().toLocaleDateString('en-KE', { month: 'long' });
  return (
    <Card className="p-5 flex flex-col">
      <SectionTitle right={<Link to="/reports/top-sellers" className="text-xs text-primary hover:underline">Full report</Link>}>
        <span className="flex items-center gap-2">
          <Trophy className="h-4 w-4 text-[#b7791f]" /> Best sellers in {month}
        </span>
      </SectionTitle>
      {!data ? (
        <p className="text-sm text-muted-foreground py-6 text-center">{error ? 'Could not load best sellers.' : 'Loading…'}</p>
      ) : data.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">No sales yet this month.</p>
      ) : (
        <>
          <TopBars rows={data.rows} sort="qty" compact />
          <div className="mt-4 pt-3 border-t border-border flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {fmt(data.summary.products)} products · {fmt(data.summary.units)} units · {money(data.summary.revenue)}
            </span>
            <Link to="/reports/top-sellers" className="shrink-0 font-medium text-primary hover:underline">
              See all →
            </Link>
          </div>
        </>
      )}
    </Card>
  );
}

export default function DashboardPage() {
  const { user, canManage, isAdmin } = useAuth();
  // The stock page filtered to what the alerts count. An admin's totals cover every branch.
  const stockLink = (level: 'attention' | 'low' | 'out', branchId?: number) =>
    `/stock?level=${level}${branchId != null ? `&branchId=${branchId}` : isAdmin ? '&branchId=all' : ''}`;
  const can = useCan();
  const laptop = useLaptop();
  const { data: reqSummary } = useApi<{ new: number }>(can('customer.view', 'invoice.create') ? '/api/requests/summary' : null);
  const newRequests = reqSummary?.new ?? 0;
  const { data: todayRows, loading: l1 } = useApi<TodayByBranch[]>('/api/sales/today-by-branch');
  const { data: valuation, loading: l2 } = useApi<StockValuation>('/api/stock/valuation');
  const pnlPath = canManage ? `/api/reports/pnl?from=${startOfMonth()}&to=${today()}T23:59:59` : null;
  const { data: pnl } = useApi<PnlReport>(pnlPath);

  const todaysRevenue = (todayRows ?? []).reduce((s, r) => s + r.net, 0);
  const todaysTxns = (todayRows ?? []).reduce((s, r) => s + r.txn, 0);
  const totals = valuation?.totals;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Good day, ${user?.name?.split(' ')[0] ?? 'there'}`}
        subtitle="Here’s how the shop is doing today."
        right={
          <>
            <Link to="/pos">
              <Button>
                <ShoppingCart className="h-4 w-4" /> New sale
              </Button>
            </Link>
            <Link to="/stock/intake">
              <Button variant="outline">
                <PackagePlus className="h-4 w-4" /> Add stock
              </Button>
            </Link>
          </>
        }
      />

      <DueStockTakes />
      {can('customer.view', 'invoice.create') && newRequests > 0 && (
        <Link to="/requests" className="block">
          <Card className="p-4 flex items-center justify-between gap-3 border-[#d9a441] bg-[#fdf3e0] hover:bg-[#fbeccc]">
            <span className="flex items-center gap-2 text-sm text-[#8a5a00]">
              <Inbox className="h-4 w-4" />
              <b>{newRequests}</b> new website request{newRequests === 1 ? '' : 's'} waiting for a call back
            </span>
            <span className="text-sm font-medium text-[#8a5a00]">Open →</span>
          </Card>
        </Link>
      )}

      {l1 || l2 ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard
              label="Today’s sales"
              value={money(todaysRevenue)}
              sub={`${todaysTxns} transaction${todaysTxns === 1 ? '' : 's'}`}
              tone="green"
              icon={<ReceiptText className="h-4 w-4" />}
              filled
            />
            <KpiCard
              label="Stock value (retail)"
              value={money(totals?.retailValue ?? 0)}
              sub={`${fmt(totals?.units ?? 0)} units · ${fmt(totals?.skuCount ?? 0)} SKUs`}
              tone="blue"
              icon={<Boxes className="h-4 w-4" />}
            />
            <KpiCard
              label="Stock at cost"
              value={money(totals?.costValue ?? 0)}
              sub="Inventory cost value"
              tone="purple"
              icon={<Wallet className="h-4 w-4" />}
            />
            <Link
              to={stockLink('attention')}
              className="block rounded-xl transition hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-primary/40"
              title="Show the products that are low or out of stock"
            >
              <KpiCard
                label="Low / out of stock"
                value={`${fmt(totals?.lowCount ?? 0)} / ${fmt(totals?.outCount ?? 0)}`}
                sub="Items needing a reorder · View →"
                tone={(totals?.outCount ?? 0) > 0 ? 'red' : 'amber'}
                icon={<TrendingUp className="h-4 w-4" />}
              />
            </Link>
          </div>

          {canManage && pnl && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard label="Revenue (MTD)" value={money(pnl.summary.revenue)} tone="blue" />
              <KpiCard label="Gross profit (MTD)" value={money(pnl.summary.grossProfit)} tone="green" />
              <KpiCard label="Expenses (MTD)" value={money(pnl.summary.expenses)} tone="amber" />
              <KpiCard
                label="Net profit (MTD)"
                value={money(pnl.summary.netProfit)}
                tone={pnl.summary.netProfit >= 0 ? 'green' : 'red'}
              />
            </div>
          )}

          {can('customer.view', 'invoice.create') && <InvoiceFollowUp />}

          <div className="grid lg:grid-cols-2 gap-6">
            {canManage && <BestSellersCard />}
            <Card className="p-5">
              <SectionTitle right={<Link to="/sales" className="text-xs text-primary hover:underline">View all</Link>}>
                Today’s sales by branch
              </SectionTitle>
              {(todayRows?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No sales recorded yet today.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Branch</Th>
                      <Th num>Txns</Th>
                      <Th num>Net sales</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {todayRows!.map((r) => (
                      <tr key={r.branchId}>
                        <Td>{r.name}</Td>
                        <Td num>{fmt(r.txn)}</Td>
                        <Td num>{money(r.net)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>

            {/* With the best-sellers card beside today's sales, this one takes the full row. */}
            <Card className={canManage ? 'p-5 lg:col-span-2' : 'p-5'}>
              <SectionTitle right={<Link to="/stock" className="text-xs text-primary hover:underline">Manage stock</Link>}>
                Stock valuation by branch
              </SectionTitle>
              {(valuation?.branches?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No stock recorded yet.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Branch</Th>
                      <Th num>SKUs</Th>
                      <Th num>Retail value</Th>
                      <Th>Alerts</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {valuation!.branches.map((b) => (
                      <tr key={b.branchId}>
                        <Td>{b.name}</Td>
                        <Td num>{fmt(b.skuCount)}</Td>
                        <Td num>{money(b.retailValue)}</Td>
                        <Td>
                          <div className="flex gap-1">
                            {b.lowCount > 0 && (
                              <Link to={stockLink('low', b.branchId)} className="hover:opacity-80" title={`Show the low-stock products at ${b.name}`}>
                                <Pill tone="amber">{b.lowCount} low</Pill>
                              </Link>
                            )}
                            {b.outCount > 0 && (
                              <Link to={stockLink('out', b.branchId)} className="hover:opacity-80" title={`Show the products that ran out at ${b.name}`}>
                                <Pill tone="red">{b.outCount} out</Pill>
                              </Link>
                            )}
                            {b.lowCount === 0 && b.outCount === 0 && <Pill tone="green">OK</Pill>}
                          </div>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          </div>

          <Card className="p-5">
            <SectionTitle>Quick actions</SectionTitle>
            <div className="flex flex-wrap gap-3">
              <Link to="/pos"><Button variant="outline"><ShoppingCart className="h-4 w-4" /> Sell items</Button></Link>
              {!laptop && <Link to="/products/new"><Button variant="outline"><Plus className="h-4 w-4" /> New product</Button></Link>}
              <Link to="/stock/intake"><Button variant="outline"><PackagePlus className="h-4 w-4" /> Receive stock</Button></Link>
              {can('expense.manage') && <Link to="/expenses/new"><Button variant="outline"><Wallet className="h-4 w-4" /> Record expense</Button></Link>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
