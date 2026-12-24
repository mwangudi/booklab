import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, FileText, Trophy } from 'lucide-react';
import { useApi } from '../../lib/useApi';
import { useAuth } from '../../lib/auth';
import { fmt, isoDate, money, num, pct, startOfMonth, today } from '../../lib/format';
import { downloadCsv, downloadPdfReport } from '../../lib/reportExport';
import { cn } from '../../lib/utils';
import type { TopSellersReport } from '../../types';
import { BranchSelect, useBranches } from '../../components/BranchSelect';
import { DataTable, type Column } from '../../components/DataTable';
import { Button, Card, FormField, Input, KpiCard, Loading, PageHeader, Pill, SectionTitle, Table, Td, Th } from '../../components/ui';

type Row = TopSellersReport['rows'][number];

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDate(d);
};
const startOfYear = () => `${new Date().getFullYear()}-01-01`;

const PRESETS: Array<{ label: string; from: () => string }> = [
  { label: 'This month', from: startOfMonth },
  { label: 'Last 30 days', from: () => daysAgo(29) },
  { label: 'Last 90 days', from: () => daysAgo(89) },
  { label: 'This year', from: startOfYear },
];

/** Pieces go without a word; other units (pairs, reams, dozens) are named. */
const unitWord = (unit: string) => (/^pieces?$/i.test(unit) ? '' : unit.toLowerCase());

const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

export default function TopSellersReportPage() {
  const { isAdmin } = useAuth();
  const [params] = useSearchParams();
  const [branchId, setBranchId] = useState<number | null>(null);
  const [from, setFrom] = useState(isDate(params.get('from')) ? params.get('from')! : startOfMonth());
  const [to, setTo] = useState(isDate(params.get('to')) ? params.get('to')! : today());
  const [sort, setSort] = useState<'qty' | 'revenue'>(params.get('sort') === 'revenue' ? 'revenue' : 'qty');

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (isAdmin && branchId) p.set('branchId', String(branchId));
    if (from) p.set('from', from);
    if (to) p.set('to', `${to}T23:59:59`);
    p.set('sort', sort);
    return `/api/reports/top-sellers?${p.toString()}`;
  }, [isAdmin, branchId, from, to, sort]);

  const { data, loading, error } = useApi<TopSellersReport>(query, [query]);
  const rows = data?.rows ?? [];
  const byLabel = sort === 'revenue' ? 'sales value' : 'units sold';
  const { data: branches } = useBranches();
  const { user } = useAuth();
  // A manager's report is always their own branch; an admin's is the one picked, or all.
  const branchName = isAdmin
    ? branchId ? branches?.find((b) => b.id === branchId)?.name ?? 'Selected branch' : 'All branches'
    : user?.branchName ?? branches?.find((b) => b.id === user?.branchId)?.name ?? 'Your branch';
  const fileTag = `${branchName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${from}-to-${to}`;

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      `best-sellers-${fileTag}.csv`,
      ['Rank', 'Product', 'Code', 'Category', 'Unit', 'Units sold', 'Times sold', 'Sales value (KES)', 'Profit (KES)', 'Margin %', 'On hand', 'Branch', 'From', 'To'],
      rows.map((r) => [r.rank, r.title, r.sku, r.category, r.unit, r.qty, r.salesCount, num(r.revenue), num(r.profit), (r.margin * 100).toFixed(1), r.onHand, branchName, from, to]),
    );
  };

  const exportPdf = () => {
    if (!data) return;
    downloadPdfReport({
      title: 'Best Sellers',
      meta: [
        `Branch: ${branchName} · Period: ${from} to ${to} · ranked by ${byLabel}`,
        `${fmt(data.summary.products)} products · ${fmt(data.summary.units)} units in ${fmt(data.summary.txns)} sales · ${money(data.summary.revenue)} sales value · ${money(data.summary.profit)} gross profit`,
        ...(data.summary.otherCharges > 0 ? [`Not in the list: ${money(data.summary.otherCharges)} of invoice service charges (no product).`] : []),
      ],
      filename: `best-sellers-${fileTag}.pdf`,
      sections: [
        {
          heading: rows.length < data.summary.products ? `Top ${fmt(rows.length)} products` : 'Products',
          headers: ['#', 'Product', 'Code', 'Units', 'Sold in', 'Sales value', 'Profit', 'On hand'],
          numeric: [0, 3, 4, 5, 6, 7],
          rows: rows.map((r) => [r.rank, r.title, r.sku, fmt(r.qty), fmt(r.salesCount), money(r.revenue), money(r.profit), fmt(r.onHand)]),
        },
        {
          heading: 'By category',
          headers: ['Category', 'Products', 'Units', 'Sales value'],
          numeric: [1, 2, 3],
          rows: data.byCategory.map((c) => [c.category, c.products, fmt(c.qty), money(c.revenue)]),
        },
      ],
    });
  };

  const columns: Column<Row>[] = [
    { key: 'rank', header: '#', align: 'right', accessor: (r) => r.rank, sortable: true, render: (r) => <span className="font-mono text-xs text-muted-foreground">{r.rank}</span> },
    {
      key: 'title',
      header: 'Product',
      accessor: (r) => r.title,
      sortable: true,
      render: (r) => (
        <div>
          <div className="font-medium text-foreground">{r.title}</div>
          <div className="text-[11px] text-muted-foreground font-mono">{r.sku}</div>
        </div>
      ),
    },
    { key: 'category', filter: 'select', header: 'Category', accessor: (r) => r.category, render: (r) => <Pill tone="blue">{r.category}</Pill> },
    {
      key: 'qty',
      header: 'Units sold',
      align: 'right',
      accessor: (r) => r.qty,
      sortable: true,
      render: (r) => (
        <span className="font-mono font-semibold">
          {fmt(r.qty)} <span className="font-sans font-normal text-[11px] text-muted-foreground">{unitWord(r.unit)}</span>
        </span>
      ),
    },
    { key: 'sales', header: 'Times sold', align: 'right', accessor: (r) => r.salesCount, sortable: true, render: (r) => <span className="font-mono">{fmt(r.salesCount)}</span> },
    { key: 'revenue', filter: 'range', header: 'Sales value', align: 'right', accessor: (r) => r.revenue, sortable: true, render: (r) => <span className="font-mono">{money(r.revenue)}</span> },
    {
      key: 'profit',
      header: 'Profit',
      align: 'right',
      accessor: (r) => r.profit,
      sortable: true,
      render: (r) => (
        <span className="font-mono">
          {money(r.profit)} <span className="text-[11px] text-muted-foreground">{pct(r.margin, 0)}</span>
        </span>
      ),
    },
    {
      key: 'onHand',
      header: 'On hand',
      align: 'right',
      accessor: (r) => r.onHand,
      sortable: true,
      render: (r) => (r.onHand <= 0 ? <Pill tone="red">Out</Pill> : <span className="font-mono">{fmt(r.onHand)}</span>),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Best sellers"
        subtitle="The products that sell most, at the till and on delivered invoices. Voided sales are left out."
        right={
          <>
            <Button variant="outline" onClick={exportCsv} disabled={!data || loading || !!error}>
              <Download className="h-4 w-4" /> CSV
            </Button>
            <Button variant="outline" onClick={exportPdf} disabled={!data || loading || !!error}>
              <FileText className="h-4 w-4" /> PDF
            </Button>
          </>
        }
      />

      <Card className="p-4 space-y-3">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {isAdmin && (
            <FormField label="Branch">
              <BranchSelect value={branchId} onChange={setBranchId} includeAll />
            </FormField>
          )}
          <FormField label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </FormField>
          <FormField label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </FormField>
          <FormField label="Rank by">
            <div className="flex rounded-lg border border-border overflow-hidden h-10" role="group" aria-label="Rank by">
              {(['qty', 'revenue'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={sort === k}
                  onClick={() => setSort(k)}
                  className={cn('flex-1 text-sm transition', sort === k ? 'bg-primary text-primary-foreground font-medium' : 'bg-white hover:bg-muted')}
                >
                  {k === 'qty' ? 'Units sold' : 'Sales value'}
                </button>
              ))}
            </div>
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p, n) => {
            // Two presets can share a start date (1 January): light only the first.
            const active = from === p.from() && to === today() && PRESETS.findIndex((q) => q.from() === from) === n;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => { setFrom(p.from()); setTo(today()); }}
                className={cn('px-3 py-1 rounded-full text-xs border transition', active ? 'bg-primary text-primary-foreground border-primary' : 'border-border hover:bg-muted')}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </Card>

      {error && !loading ? (
        <Card className="p-5 text-sm text-[#9b2626]">Could not load the report: {error}</Card>
      ) : loading || !data ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard label="Products sold" value={fmt(data.summary.products)} sub={`in ${fmt(data.summary.txns)} sales`} tone="blue" icon={<Trophy className="h-4 w-4" />} />
            <KpiCard label="Units sold" value={fmt(data.summary.units)} tone="purple" />
            <KpiCard
              label="Sales value"
              value={money(data.summary.revenue)}
              sub={data.summary.otherCharges > 0 ? `+ ${money(data.summary.otherCharges)} invoice service charges` : undefined}
              tone="green"
              filled
            />
            <KpiCard label="Gross profit" value={money(data.summary.profit)} sub={data.summary.revenue > 0 ? `${pct(data.summary.profit / data.summary.revenue)} margin` : undefined} tone="amber" />
          </div>

          {rows.length > 0 && (
            <Card className="p-5">
              <SectionTitle>Top 10 by {byLabel}</SectionTitle>
              <TopBars rows={rows.slice(0, 10)} sort={sort} />
            </Card>
          )}

          <Card className="p-4">
            <DataTable
              data={rows}
              columns={columns}
              searchable={(r) => `${r.title} ${r.sku} ${r.category}`}
              searchPlaceholder="Search product, code, category…"
              initialSort={{ key: 'rank', dir: 'asc' }}
              emptyText="No sales in this period."
              pageSize={20}
              rowKey={(r) => r.bookId}
            />
          </Card>

          {data.byCategory.length > 0 && (
            <Card className="p-5">
              <SectionTitle>By category</SectionTitle>
              <Table>
                <thead>
                  <tr>
                    <Th>Category</Th>
                    <Th num>Products</Th>
                    <Th num>Units</Th>
                    <Th num>Sales value</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCategory.map((c) => (
                    <tr key={c.category}>
                      <Td>{c.category}</Td>
                      <Td num>{fmt(c.products)}</Td>
                      <Td num>{fmt(c.qty)}</Td>
                      <Td num>{money(c.revenue)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

/** Horizontal bars: each product's share of the best seller's figure. Shared with the dashboard card. */
export function TopBars({ rows, sort, compact = false }: { rows: Row[]; sort: 'qty' | 'revenue'; compact?: boolean }) {
  const value = (r: Row) => (sort === 'revenue' ? r.revenue : r.qty);
  const max = Math.max(...rows.map(value), 1);
  return (
    <ol className={cn('space-y-2', compact && 'space-y-2.5')}>
      {rows.map((r) => (
        <li key={r.bookId} className="grid grid-cols-[1.5rem_1fr_auto] items-center gap-x-3 gap-y-1 text-sm">
          <span className={cn('h-6 w-6 rounded-full grid place-items-center text-[11px] font-semibold', r.rank <= 3 ? 'bg-[#fdf3e0] text-[#8a5a00]' : 'bg-muted text-muted-foreground')}>
            {r.rank}
          </span>
          <span className="truncate text-foreground" title={r.title}>{r.title}</span>
          <span className="font-mono text-xs text-right whitespace-nowrap">
            {sort === 'revenue' ? money(r.revenue) : `${fmt(r.qty)} ${unitWord(r.unit)}`.trim()}
          </span>
          <span />
          <span className="col-span-2 h-1.5 rounded-full bg-muted overflow-hidden">
            <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max((value(r) / max) * 100, 2)}%` }} />
          </span>
        </li>
      ))}
    </ol>
  );
}
