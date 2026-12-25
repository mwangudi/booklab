import { useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { useApi } from '../../lib/useApi';
import { dateShort, dateTime, fmt, isoDate, money, num, today } from '../../lib/format';
import { downloadCsv, downloadPdfReport } from '../../lib/reportExport';
import { cn } from '../../lib/utils';
import type { BalanceSheet } from '../../types';
import { Button, Card, FormField, Input, KpiCard, Loading, PageHeader, SectionTitle, Table, Td, Th } from '../../components/ui';

/** The last day of the week before this one (weeks end on Sunday). */
const endOfLastWeek = () => {
  const d = new Date();
  d.setDate(d.getDate() - (d.getDay() === 0 ? 7 : d.getDay()));
  return isoDate(d);
};
/** The last day of the month `back` months ago (1 = last month). */
const endOfMonth = (back: number) => {
  const d = new Date();
  return isoDate(new Date(d.getFullYear(), d.getMonth() - back + 1, 0));
};
const endOfLastQuarter = () => {
  const d = new Date();
  return isoDate(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 0));
};
const endOfLastYear = () => `${new Date().getFullYear() - 1}-12-31`;

const PRESETS: Array<{ label: string; day: () => string }> = [
  { label: 'Today', day: today },
  { label: 'End of last week', day: endOfLastWeek },
  { label: 'End of last month', day: () => endOfMonth(1) },
  { label: 'End of last quarter', day: endOfLastQuarter },
  { label: 'End of last year', day: endOfLastYear },
];

type Line = { label: string; note?: string; amount: number; total?: boolean };

/** An amount taken away, without printing "-0.00" when it is nothing. */
const less = (v: number) => money(v ? -v : 0);

/** The statement's three parts, shared by the page, the CSV and the PDF. */
function statement(d: BalanceSheet) {
  const a = d.assets, l = d.liabilities, e = d.equity;
  const assets: Line[] = [
    { label: 'Stock at cost', note: d.today ? 'what the stock on hand cost, all branches' : 'stock held that day, all branches, at today\'s cost prices', amount: a.stock },
    { label: 'Customers owe us', note: `${fmt(a.debtors)} customers, unpaid invoices already delivered`, amount: a.receivables },
    ...(a.supplierAdvances ? [{ label: 'Paid to suppliers in advance', amount: a.supplierAdvances }] : []),
    { label: 'Cash, M-Pesa and bank', note: 'money in less money out recorded in Booklab', amount: a.cash },
    { label: 'Total assets', amount: a.total, total: true },
  ];
  const liabilities: Line[] = [
    { label: 'We owe suppliers', note: `${fmt(l.creditors)} suppliers, unpaid deliveries`, amount: l.payables },
    ...(l.customerCredit ? [{ label: 'Customers paid in advance', amount: l.customerCredit }] : []),
    { label: 'Total liabilities', amount: l.total, total: true },
  ];
  const equity: Line[] = [
    { label: 'Profit to date', note: d.today ? 'sales less cost of goods and expenses, since records began' : 'sales less cost of goods and expenses, from when records began to that day', amount: e.profitToDate },
    { label: 'Capital and other', note: 'money put in or taken out, and anything Booklab does not record', amount: e.other },
    { label: 'Total equity (assets less liabilities)', amount: e.total, total: true },
  ];
  return { assets, liabilities, equity };
}

function Part({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <Card className="p-5">
      <SectionTitle>{title}</SectionTitle>
      <Table>
        <tbody>
          {lines.map((x) => (
            <tr key={x.label} className={x.total ? 'border-t-2 border-foreground/20' : ''}>
              <Td className={x.total ? 'font-semibold' : ''}>
                {x.label}
                {x.note && <div className="text-xs text-muted-foreground">{x.note}</div>}
              </Td>
              <Td num className={`whitespace-nowrap ${x.total ? 'font-semibold' : ''} ${x.amount < 0 ? 'text-[#9b2626]' : ''}`}>{money(x.amount)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

export default function BalanceSheetPage() {
  const [day, setDay] = useState(today());
  const isToday = day >= today();
  // The end of the chosen day, in this computer's time; today means now.
  const query = isToday || !/^\d{4}-\d{2}-\d{2}$/.test(day) ? '' : `?asAt=${encodeURIComponent(new Date(`${day}T23:59:59.999`).toISOString())}`;
  const { data, loading, error } = useApi<BalanceSheet>(`/api/reports/balance-sheet${query}`, [query]);
  const asAt = data ? (data.today ? dateTime(data.asAt) : `the end of ${dateShort(data.asAt)}`) : '';
  const fileDay = data && !data.today ? day : today();
  const parts = data ? statement(data) : null;
  const ready = !!data && !loading && !error;

  const exportCsv = () => {
    if (!data || !parts) return;
    const rows: Array<Array<string | number>> = [];
    for (const [name, lines] of [['Assets', parts.assets], ['Liabilities', parts.liabilities], ['Equity', parts.equity]] as const) {
      for (const x of lines) rows.push([name, x.label, num(x.amount)]);
    }
    for (const b of data.assets.stockByBranch) rows.push(['Stock by branch', b.name, num(b.value)]);
    downloadCsv(`balance-sheet-${fileDay}.csv`, ['Part', 'Item', 'Amount (KES)'], rows);
  };

  const exportPdf = () => {
    if (!data || !parts) return;
    const sec = (heading: string, lines: Line[]) => ({ heading, headers: ['Item', 'Amount'], numeric: [1], rows: lines.map((x) => [x.label, money(x.amount)]), bold: lines.flatMap((x, i) => (x.total ? [i] : [])) });
    downloadPdfReport({
      title: 'Balance Sheet',
      meta: [`As at: ${data.today ? asAt : `end of ${dateShort(data.asAt)}`}`, 'Scope: whole business, all branches'],
      filename: `balance-sheet-${fileDay}.pdf`,
      sections: [
        sec('Assets', parts.assets),
        sec('Liabilities', parts.liabilities),
        sec('Equity', parts.equity),
        {
          heading: 'How cash is worked out',
          headers: ['Money in or out', 'Amount'],
          numeric: [1],
          rows: [
            ['Till sales', money(data.cashIn.sales)],
            ['Customer payments on invoices', money(data.cashIn.customerPayments)],
            ...(data.cashIn.settledInvoices ? [['Invoices marked paid without a payment', money(data.cashIn.settledInvoices)]] : []),
            ['Less expenses (salaries included)', less(data.cashOut.expenses)],
            ['Less payments to suppliers', less(data.cashOut.supplierPayments)],
            ['Cash, M-Pesa and bank', money(data.assets.cash)],
          ],
          bold: [data.cashIn.settledInvoices ? 5 : 4],
        },
        { heading: 'Stock at cost by branch', headers: ['Branch', 'Amount'], numeric: [1], rows: data.assets.stockByBranch.map((b) => [b.name, money(b.value)]) },
      ],
    });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Balance sheet"
        subtitle={asAt ? `What the business owns and owes, as at ${asAt}.` : 'What the business owns and owes.'}
        right={
          <>
            <Button variant="outline" onClick={exportCsv} disabled={!ready}>
              <Download className="h-4 w-4" /> CSV
            </Button>
            <Button variant="outline" onClick={exportPdf} disabled={!ready}>
              <FileText className="h-4 w-4" /> PDF
            </Button>
          </>
        }
      />

      <Card className="p-4 space-y-3">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="As at the end of">
            <Input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value || today())} />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p, n) => {
            // Two presets can land on the same day: light only the first.
            const active = day === p.day() && PRESETS.findIndex((q) => q.day() === day) === n;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => setDay(p.day())}
                className={cn('px-3 py-1 rounded-full text-xs border transition', active ? 'bg-primary text-primary-foreground border-primary' : 'border-border hover:bg-muted')}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </Card>

      {error ? (
        <Card className="p-5 text-sm text-[#9b2626]">{error}</Card>
      ) : loading || !data || !parts ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <KpiCard label="Total assets" value={money(data.assets.total)} tone="blue" filled />
            <KpiCard label="Total liabilities" value={money(data.liabilities.total)} tone="amber" />
            <KpiCard label="Equity (net worth)" value={money(data.equity.total)} tone={data.equity.total >= 0 ? 'green' : 'red'} />
          </div>

          <div className="grid lg:grid-cols-2 gap-6 items-start">
            <Part title="Assets: what the business owns" lines={parts.assets} />
            <div className="space-y-6">
              <Part title="Liabilities: what the business owes" lines={parts.liabilities} />
              <Part title="Equity" lines={parts.equity} />
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-6 items-start">
            <Card className="p-5">
              <SectionTitle>How cash is worked out</SectionTitle>
              <Table>
                <tbody>
                  <tr><Td>Till sales</Td><Td num>{money(data.cashIn.sales)}</Td></tr>
                  <tr><Td>Customer payments on invoices</Td><Td num>{money(data.cashIn.customerPayments)}</Td></tr>
                  {data.cashIn.settledInvoices > 0 && <tr><Td>Invoices marked paid without a payment</Td><Td num>{money(data.cashIn.settledInvoices)}</Td></tr>}
                  <tr><Td>Less expenses (salaries included)</Td><Td num>{less(data.cashOut.expenses)}</Td></tr>
                  <tr><Td>Less payments to suppliers</Td><Td num>{less(data.cashOut.supplierPayments)}</Td></tr>
                  <tr className="border-t-2 border-foreground/20"><Td className="font-semibold">Cash, M-Pesa and bank</Td><Td num className="font-semibold">{money(data.assets.cash)}</Td></tr>
                </tbody>
              </Table>
              <p className="text-xs text-muted-foreground mt-3">
                Booklab has no opening cash figure and does not record bank deposits, loans, equipment or money the owner puts in or takes out. Those
                show up in "Capital and other". So does VAT charged on invoices: it is in cash and in what customers owe, and Booklab does not record
                what is paid to KRA.
              </p>
            </Card>
            <Card className="p-5">
              <SectionTitle>Stock at cost by branch</SectionTitle>
              <Table>
                <thead>
                  <tr><Th>Branch</Th><Th num>Amount</Th></tr>
                </thead>
                <tbody>
                  {data.assets.stockByBranch.map((b) => (
                    <tr key={b.branchId}><Td>{b.name}</Td><Td num>{money(b.value)}</Td></tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
