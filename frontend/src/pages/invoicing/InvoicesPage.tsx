import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, FileText, Plus, Receipt, Trash2, Truck, Wallet } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { isCopy } from '../../lib/laptop';
import { useApi } from '../../lib/useApi';
import { useAuth } from '../../lib/auth';
import { useCan } from '../../lib/permissions';
import { dateShort, fmt, money, num, today } from '../../lib/format';
import { printDeliveryNote, printInvoice } from '../../lib/documents';
import type { Invoice } from '../../types';
import { DataTable, type Column } from '../../components/DataTable';
import { Alert, Button, Card, FormField, Input, KpiCard, Loading, PageHeader, Pill, RowAction, RowActions } from '../../components/ui';
import { Select2 } from '../../components/Select2';
import { invoicePath } from '../../lib/invoiceLink';
import { RecordPaymentModal, type PayableInvoice } from '../../components/RecordPaymentModal';

const STATUS_TONE: Record<string, 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'gray'> = {
  DRAFT: 'gray',
  ISSUED: 'amber',
  DELIVERED: 'blue',
  PAID: 'green',
  CANCELLED: 'red',
};

/** Days a draft may sit before the list calls it out. */
const DRAFT_DAYS = 3;
const startOfToday = () => new Date(new Date().toDateString());
const isOverdue = (r: Invoice) => !!r.dueDate && (r.balance ?? 0) > 0 && new Date(r.dueDate) < startOfToday();
const isOldDraft = (r: Invoice) => r.status === 'DRAFT' && Date.now() - new Date(r.updatedAt ?? r.issueDate).getTime() > DRAFT_DAYS * 86_400_000;

// School supply is termly, so year-to-date is a more useful default than this month.
const startOfYear = () => `${new Date().getFullYear()}-01-01`;

export default function InvoicesPage() {
  const can = useCan();
  const { role } = useAuth();
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState(startOfYear());
  const [to, setTo] = useState(today());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [paying, setPaying] = useState<PayableInvoice | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (status) p.set('status', status);
    if (from) p.set('from', from);
    if (to) p.set('to', `${to}T23:59:59`);
    const s = p.toString();
    return `/api/invoices${s ? `?${s}` : ''}`;
  }, [status, from, to]);

  const { data, loading, refresh } = useApi<Invoice[]>(query, [query]);
  const rows = data ?? [];

  const billed = rows.filter((r) => r.status !== 'DRAFT' && r.status !== 'CANCELLED').reduce((s, r) => s + num(r.total), 0);
  // What is actually still owed: part payments come off.
  const unpaid = rows.reduce((s, r) => s + (r.balance ?? 0), 0);
  const overdue = rows.filter(isOverdue);
  const oldDrafts = rows.filter(isOldDraft);

  /** The list is summary-only, so fetch the full invoice before printing. */
  const printDoc = async (id: number, kind: 'invoice' | 'delivery') => {
    setBusy(id);
    setError(null);
    try {
      const full = await api.get<Invoice>(`/api/invoices/${id}`);
      if (kind === 'invoice') printInvoice(full);
      else printDeliveryNote(full);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the document.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: number) => {
    setBusy(id);
    setError(null);
    try {
      await api.delete(`/api/invoices/${id}`);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel the invoice.');
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<Invoice>[] = [
    {
      key: 'number',
      header: 'Invoice',
      accessor: (r) => r.number,
      sortable: true,
      render: (r) => (
        <div>
          <Link to={invoicePath(r)} className="font-medium text-primary hover:underline">
            {r.number}
          </Link>
          {r.deliveryNoteNo && <div className="text-[11px] text-muted-foreground font-mono">{r.deliveryNoteNo}</div>}
        </div>
      ),
    },
    { key: 'customer', filter: 'select', header: 'Customer', accessor: (r) => r.customer?.name ?? '', sortable: true, render: (r) => r.customer?.name ?? '—' },
    { key: 'date', header: 'Date', accessor: (r) => r.issueDate, sortable: true, render: (r) => dateShort(r.issueDate) },
    { key: 'due', header: 'Due', render: (r) => (r.dueDate ? dateShort(r.dueDate) : '—') },
    { key: 'items', header: 'Items', align: 'right', render: (r) => fmt(r._count?.items ?? 0) },
    {
      key: 'total', filter: 'range', header: 'Total', align: 'right', accessor: (r) => num(r.total), sortable: true,
      // What is still owed sits under the total, so the table keeps its width on a laptop.
      render: (r) => (
        <div>
          <div className="font-mono font-semibold">{money(r.total)}</div>
          {(r.balance ?? 0) > 0 && (r.balance ?? 0) < num(r.total) - 0.005 && (
            <div className="text-[11px] text-[#8a5a00] font-mono">owed {money(r.balance ?? 0)}</div>
          )}
          {(r.balance ?? 0) > 0 && (r.balance ?? 0) >= num(r.total) - 0.005 && <div className="text-[11px] text-muted-foreground">nothing paid</div>}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      accessor: (r) => r.status,
      filter: 'select',
      filterValue: (r) => (isOverdue(r) ? 'Overdue' : isOldDraft(r) ? 'Draft (waiting)' : r.status.charAt(0) + r.status.slice(1).toLowerCase()),
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          <Pill tone={STATUS_TONE[r.status] ?? 'gray'}>{r.status.toLowerCase()}</Pill>
          {isOverdue(r) && <Pill tone="red">overdue</Pill>}
          {isOldDraft(r) && <Pill tone="amber">not issued</Pill>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (r) => (
        <RowActions>
          <RowAction to={invoicePath(r)} icon={<Eye className="h-4 w-4" />} label={r.status === 'DRAFT' && !isCopy(r) ? 'Edit invoice' : 'View invoice'} />
          {(r.balance ?? 0) > 0 && !isCopy(r) && can('payment.record') && (
            <RowAction
              onClick={() => setPaying({ id: r.id, number: r.number, customerId: r.customerId, customerName: r.customer?.name, total: num(r.total), balance: r.balance ?? 0 })}
              icon={<Wallet className="h-4 w-4" />}
              label="Record payment"
            />
          )}
          <RowAction onClick={() => printDoc(r.id, 'invoice')} disabled={busy === r.id} icon={<Receipt className="h-4 w-4" />} label="Print invoice" />
          <RowAction onClick={() => printDoc(r.id, 'delivery')} disabled={busy === r.id} icon={<Truck className="h-4 w-4" />} label="Print delivery note" />
          {/* Drafts can be thrown away by whoever raises invoices; cancelling an issued one is a manager's call. */}
          {can('invoice.create') && !isCopy(r) && (r.status === 'DRAFT' || (r.status === 'ISSUED' && role !== 'CASHIER')) && (
            <RowAction onClick={() => remove(r.id)} disabled={busy === r.id} icon={<Trash2 className="h-4 w-4" />} label="Cancel invoice" tone="danger" />
          )}
        </RowActions>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Invoices"
        subtitle="Supply schools and institutions on credit, then print their invoice and delivery note."
        right={
          <Link to="/customers">
            <Button variant="outline">
              <Wallet className="h-4 w-4" /> Customers
            </Button>
          </Link>
        }
      />

      {error && <Alert tone="red">{error}</Alert>}

      <Card className="p-4">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="Status">
            <Select2
              value={status}
              onChange={setStatus}
              options={[
                { value: '', label: 'All statuses' },
                { value: 'DRAFT', label: 'Draft' },
                { value: 'ISSUED', label: 'Issued' },
                { value: 'DELIVERED', label: 'Delivered' },
                { value: 'PAID', label: 'Paid' },
                { value: 'CANCELLED', label: 'Cancelled' },
              ]}
              searchable={false}
            />
          </FormField>
          <FormField label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </FormField>
          <FormField label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </FormField>
        </div>
      </Card>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label="Invoices" value={fmt(rows.length)} tone="blue" icon={<FileText className="h-4 w-4" />} />
        <KpiCard label="Billed in period" value={money(billed)} tone="purple" />
        <KpiCard label="Still owed" value={money(unpaid)} tone={unpaid > 0 ? 'amber' : 'green'} sub={overdue.length > 0 ? `${overdue.length} overdue` : undefined} />
        <KpiCard
          label={`Drafts waiting ${DRAFT_DAYS}+ days`}
          value={fmt(oldDrafts.length)}
          tone={oldDrafts.length > 0 ? 'amber' : 'green'}
          sub={oldDrafts.length > 0 ? `${money(oldDrafts.reduce((s, r) => s + num(r.total), 0))} not yet issued` : undefined}
        />
      </div>

      {(overdue.length > 0 || oldDrafts.length > 0) && (
        <Alert tone="amber">
          {overdue.length > 0 && (
            <>
              <b>{overdue.length} overdue</b> ({money(overdue.reduce((s, r) => s + (r.balance ?? 0), 0))}): record payments as they come in, or chase
              the customers.{' '}
            </>
          )}
          {oldDrafts.length > 0 && (
            <>
              <b>{oldDrafts.length} draft{oldDrafts.length === 1 ? '' : 's'}</b> untouched for {DRAFT_DAYS}+ days: issue{' '}
              {oldDrafts.length === 1 ? 'it' : 'them'} or cancel {oldDrafts.length === 1 ? 'it' : 'them'}. Filter the Status column to find them.
            </>
          )}
        </Alert>
      )}

      <Card className="p-4">
        {loading ? (
          <Loading />
        ) : (
          <DataTable
            data={rows}
            columns={columns}
            searchable={(r) => `${r.number} ${r.customer?.name ?? ''} ${r.deliveryNoteNo ?? ''}`}
            searchPlaceholder="Search invoice number or customer…"
            initialSort={{ key: 'date', dir: 'desc' }}
            emptyText="No invoices in this period."
            pageSize={12}
            rowKey={(r) => r.id}
            actionSlot={
              can('invoice.create') && (
                <Link to="/invoices/new">
                  <Button>
                    <Plus className="h-4 w-4" /> New invoice
                  </Button>
                </Link>
              )
            }
          />
        )}
      </Card>

      <RecordPaymentModal
        invoice={paying}
        onClose={() => setPaying(null)}
        onSaved={() => {
          setPaying(null);
          refresh();
        }}
      />
    </div>
  );
}
