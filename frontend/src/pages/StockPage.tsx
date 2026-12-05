import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeftRight, Boxes, Grid3x3, History, PackagePlus, SlidersHorizontal, Tag } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { useCan } from '../lib/permissions';
import { PRODUCT_CATEGORIES } from '../lib/categories';
import { BranchSelect, useBranches } from '../components/BranchSelect';
import { fmt, money, num } from '../lib/format';
import type { Stock } from '../types';
import { DataTable, type Column, type PresetFilter } from '../components/DataTable';
import { Alert, Button, Card, FormField, Input, KpiCard, Loading, Modal, PageHeader, Pill, RowAction, RowActions } from '../components/ui';
import { Select2 } from '../components/Select2';
import { ProductGrid } from '../components/ProductGrid';

const LOW = 5;
/// Mirrors CASHIER_ADJUST_LIMIT on the server; shown so a cashier is not
/// surprised by a refusal halfway through a count.
const CASHIER_ADJUST_LIMIT = 3;
/** A product this branch has never held: the catalogue row the API adds with a negative id. */
const neverStocked = (r: Stock) => r.id < 0;
/** Stocked here before and now at nothing — what the dashboard counts as "out". */
const ranOut = (r: Stock) => !neverStocked(r) && r.quantity <= 0;
const isLow = (r: Stock) => r.quantity > 0 && r.quantity < LOW;

/**
 * Stock level filter. "Low or out" is exactly what the dashboard's low-stock alert counts,
 * so its links (/stock?level=attention) open the same products.
 */
const LEVEL_FILTER: PresetFilter<Stock> = {
  key: 'level',
  label: 'Stock level',
  options: [
    { value: 'attention', label: 'Low or out', test: (r) => isLow(r) || ranOut(r) },
    { value: 'low', label: `Low (under ${LOW})`, test: isLow },
    { value: 'out', label: 'Ran out', test: ranOut },
    { value: 'ok', label: 'In stock', test: (r) => r.quantity >= LOW },
    { value: 'never', label: 'Never stocked here', test: neverStocked },
  ],
};

const statusOfRow = (r: Stock) =>
  neverStocked(r) ? { label: 'Never stocked', tone: 'gray' as const } : statusOf(r.quantity);
const statusOf = (q: number) => (q <= 0 ? { label: 'Out of stock', tone: 'red' as const } : q < LOW ? { label: 'Low stock', tone: 'amber' as const } : { label: 'OK', tone: 'green' as const });

export default function StockPage() {
  const { isAdmin, canManage, role, branchId: myBranch } = useAuth();
  const isCashier = role === 'CASHIER';
  const { data: branches } = useBranches();
  // An admin can be sent to a branch (or all of them) by a link: /stock?branchId=2 or ?branchId=all.
  // (Not `branch`: that is the Branch column's filter in the all-branches view.)
  const [params, setParams] = useSearchParams();
  // Only "all" or a positive whole number counts as a link; anything else is ignored.
  const raw = isAdmin ? params.get('branchId') : null;
  const linkedBranch = raw === 'all' || (raw != null && /^[1-9]\d*$/.test(raw)) ? raw : null;
  const branchFromLink = (v: string) => (v === 'all' ? null : Number(v));
  const [branchId, setBranchIdState] = useState<number | null>(linkedBranch != null ? branchFromLink(linkedBranch) : myBranch);
  // Follow the address when it changes after the page has opened (Back/Forward, another link).
  useEffect(() => {
    if (linkedBranch != null) setBranchIdState(branchFromLink(linkedBranch));
  }, [linkedBranch]);
  const setBranchId = (id: number | null) => {
    setBranchIdState(id);
    if (isAdmin) {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('branchId', id == null ? 'all' : String(id));
        return next;
      }, { replace: true });
    }
  };
  const [editRow, setEditRow] = useState<Stock | null>(null);
  const [qty, setQty] = useState('');
  const [priceRow, setPriceRow] = useState<Stock | null>(null);
  const [priceVal, setPriceVal] = useState('');
  const [xferRow, setXferRow] = useState<Stock | null>(null);
  const [xferTo, setXferTo] = useState<number | null>(null);
  const [xferQty, setXferQty] = useState('');
  const [xferNote, setXferNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The same spreadsheet-style editor as Products → Edit in grid, for one branch at a time.
  const canGridEdit = useCan()('product.gridEdit');
  const [gridMode, setGridMode] = useState(false);
  const [gridDirty, setGridDirty] = useState(0);
  const [gridCategory, setGridCategory] = useState('');
  const discardOk = () =>
    gridDirty === 0 || window.confirm(`Discard ${gridDirty} unsaved change${gridDirty === 1 ? '' : 's'}?`);
  const closeGrid = () => {
    setGridMode(false);
    setGridDirty(0);
    setGridCategory('');
  };

  // Default admins to the first branch, but only once — otherwise choosing
  // "All branches" (which is null) would immediately snap back to a branch.
  const defaulted = useRef(linkedBranch != null);
  useEffect(() => {
    if (!defaulted.current && branchId == null && branches && branches.length > 0) {
      defaulted.current = true;
      setBranchId(branches[0].id);
    }
  }, [branches, branchId]);

  const showingAll = isAdmin && branchId == null && defaulted.current;
  const path = branchId ? `/api/stock/branch/${branchId}` : null;
  const { data: stock, loading, refresh } = useApi<Stock[]>(path, [branchId]);

  // "All branches" has no endpoint of its own, so gather each branch and label
  // the rows. Admin only, because everyone else is scoped to one branch anyway.
  const [allRows, setAllRows] = useState<Stock[] | null>(null);
  const [allLoading, setAllLoading] = useState(false);

  useEffect(() => {
    if (!showingAll || !branches?.length) {
      setAllRows(null);
      return;
    }
    let cancelled = false;
    setAllLoading(true);
    Promise.all(branches.map((b) => api.get<Stock[]>(`/api/stock/branch/${b.id}`)))
      .then((lists) => {
        if (!cancelled) setAllRows(lists.flatMap((list, i) => list.map((r) => ({ ...r, branchId: branches[i].id }))));
      })
      .catch(() => {
        if (!cancelled) setAllRows([]);
      })
      .finally(() => {
        if (!cancelled) setAllLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showingAll, branches]);

  const rows = showingAll ? allRows ?? [] : stock ?? [];
  // The grid edits one branch; "All branches" has nothing to edit, so it closes the grid.
  const gridOn = gridMode && !showingAll && branchId != null;
  // A link or Back to "All branches" also closes it (the grid unmounts without reporting).
  useEffect(() => {
    if (showingAll && gridMode) closeGrid();
  }, [showingAll, gridMode]);
  // Right after a branch switch the old branch's rows are still loaded; the grid waits for
  // the new ones, so nothing typed is ever compared with (or saved over) another branch's stock.
  const stockFresh = !!stock && (stock.length === 0 || stock[0].branchId === branchId);
  const shelf = useMemo(() => new Map((stock ?? []).map((s) => [s.bookId, s])), [stock]);
  const gridBooks = useMemo(
    () => (stock ?? []).map((r) => r.book).filter((b) => !gridCategory || b.category === gridCategory),
    [stock, gridCategory],
  );

  const totals = useMemo(() => {
    let units = 0, retail = 0, cost = 0, low = 0, out = 0;
    for (const r of rows) {
      units += r.quantity;
      retail += r.quantity * num(r.price ?? r.book.unitPrice);
      cost += r.quantity * num(r.book.costPrice);
      // Counted as the dashboard does: "out" is a product that ran out here, not one never stocked.
      if (ranOut(r)) out += 1;
      else if (isLow(r)) low += 1;
    }
    return { units, retail, cost, low, out };
  }, [rows]);

  const openEdit = (row: Stock) => {
    setEditRow(row);
    setQty(String(row.quantity));
    setError(null);
  };

  const saveQty = async () => {
    if (!editRow || !branchId) return;
    setSaving(true);
    setError(null);
    try {
      await api.put('/api/stock', { branchId, bookId: editRow.bookId, quantity: Number(qty) || 0 });
      setEditRow(null);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update stock.');
    } finally {
      setSaving(false);
    }
  };

  const openPrice = (row: Stock) => {
    setPriceRow(row);
    setPriceVal(row.price != null ? String(num(row.price)) : '');
    setError(null);
  };

  const openXfer = (row: Stock) => {
    setXferRow(row);
    setXferTo(null);
    setXferQty('');
    setXferNote('');
    setError(null);
  };

  const saveXfer = async () => {
    if (!xferRow || !branchId || !xferTo) {
      setError('Choose a destination branch.');
      return;
    }
    const qty = Number(xferQty);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Enter a whole quantity greater than zero.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.post('/api/stock/transfer', {
        fromBranchId: branchId,
        toBranchId: xferTo,
        bookId: xferRow.bookId,
        quantity: qty,
        note: xferNote.trim() || undefined,
      });
      setXferRow(null);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not transfer stock.');
    } finally {
      setSaving(false);
    }
  };

  const savePrice = async (clear = false) => {
    if (!priceRow || !branchId) return;
    setSaving(true);
    setError(null);
    try {
      const price = clear || priceVal.trim() === '' ? null : Number(priceVal);
      await api.put('/api/stock/price', { branchId, bookId: priceRow.bookId, price });
      setPriceRow(null);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update price.');
    } finally {
      setSaving(false);
    }
  };

  const columns: Column<Stock>[] = [
    ...(showingAll
      ? [{
          key: 'branch',
          header: 'Branch',
          accessor: (r: Stock) => branches?.find((b) => b.id === r.branchId)?.name ?? '',
          sortable: true,
          filter: 'select',
          render: (r: Stock) => (
            <span className="text-xs text-muted-foreground">{branches?.find((b) => b.id === r.branchId)?.name ?? '—'}</span>
          ),
        } as Column<Stock>]
      : []),
    {
      key: 'title',
      header: 'Product',
      accessor: (r) => r.book.title,
      sortable: true,
      render: (r) => (
        <div>
          <div className="font-medium text-foreground">{r.book.title}</div>
          <div className="text-[11px] text-muted-foreground font-mono">{r.book.sku}</div>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      accessor: (r) => r.book.category ?? '',
      filter: 'select',
      render: (r) => (r.book.category ? <Pill tone="blue">{r.book.category}</Pill> : <span className="text-muted-foreground">—</span>),
    },
    { key: 'qty', header: 'On hand', align: 'right', accessor: (r) => r.quantity, sortable: true, filter: 'range', render: (r) => <span className="font-mono font-semibold">{fmt(r.quantity)}</span> },
    {
      key: 'status',
      header: 'Status',
      accessor: (r) => r.quantity,
      render: (r) => {
        const s = statusOfRow(r);
        return <Pill tone={s.tone}>{s.label}</Pill>;
      },
    },
    {
      key: 'price',
      header: 'Unit price',
      align: 'right',
      accessor: (r) => num(r.price ?? r.book.unitPrice),
      sortable: true,
      render: (r) => (
        <div className="flex items-center justify-end gap-1.5">
          <span className="font-mono">{money(r.price ?? r.book.unitPrice)}</span>
          {r.price != null && <Pill tone="amber">custom</Pill>}
        </div>
      ),
    },
    { key: 'value', header: 'Value', align: 'right', accessor: (r) => r.quantity * num(r.price ?? r.book.unitPrice), sortable: true, render: (r) => <span className="font-mono">{money(r.quantity * num(r.price ?? r.book.unitPrice))}</span> },
  ];

  if (canManage && !showingAll) {
    columns.push({
      key: 'actions',
      header: '',
      align: 'right',
      render: (r) => (
        <RowActions>
          <RowAction onClick={() => openEdit(r)} icon={<SlidersHorizontal className="h-4 w-4" />} label="Set quantity (stock take)" />
          <RowAction onClick={() => openPrice(r)} icon={<Tag className="h-4 w-4" />} label="Set branch price" />
          {r.quantity > 0 && (branches?.length ?? 0) > 1 && (
            <RowAction onClick={() => openXfer(r)} icon={<ArrowLeftRight className="h-4 w-4" />} label="Transfer to another branch" />
          )}
        </RowActions>
      ),
    });
  } else if (isCashier && !showingAll) {
    columns.push({
      key: 'actions',
      header: '',
      align: 'right',
      render: (r) => {
        const used = r.adjustedToday ?? 0;
        const spent = used >= CASHIER_ADJUST_LIMIT;
        return (
          <RowActions>
            <RowAction
              onClick={() => openEdit(r)}
              icon={<SlidersHorizontal className="h-4 w-4" />}
              label={spent ? `Corrected ${used} times today — ask a manager` : `Set quantity (${CASHIER_ADJUST_LIMIT - used} of ${CASHIER_ADJUST_LIMIT} left today)`}
              disabled={spent}
            />
            <RowAction onClick={() => openPrice(r)} icon={<Tag className="h-4 w-4" />} label="Set branch price" />
          </RowActions>
        );
      },
    });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Stock"
        subtitle="On-hand quantities and inventory value."
        right={
          <div className="flex items-center gap-2">
            {isAdmin && branches && branches.length > 0 && (
              <BranchSelect
                value={branchId}
                onChange={(id) => {
                  // The grid edits one branch at a time; switching would drop what is typed.
                  if (gridOn && !discardOk()) return;
                  if (id == null) closeGrid();
                  else setGridDirty(0);
                  setBranchId(id);
                }}
                includeAll
                allLabel="All branches"
                className="w-48"
              />
            )}
            {canGridEdit && !showingAll && branchId != null && !gridOn && (
              <Button variant="outline" onClick={() => setGridMode(true)}>
                <Grid3x3 className="h-4 w-4" /> Edit in grid
              </Button>
            )}
            {canManage && (
              <Link to="/stock/movements">
                <Button variant="outline">
                  <History className="h-4 w-4" /> History
                </Button>
              </Link>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label="Units on hand" value={fmt(totals.units)} tone="blue" icon={<Boxes className="h-4 w-4" />} />
        <KpiCard label="Retail value" value={money(totals.retail)} tone="green" />
        <KpiCard label="Cost value" value={money(totals.cost)} tone="purple" />
        <KpiCard label="Low / out" value={`${fmt(totals.low)} / ${fmt(totals.out)}`} tone={totals.out > 0 ? 'red' : 'amber'} />
      </div>

      <Card className="p-4">
        {/* Until the rows are in, show Loading rather than an empty, filtered table. */}
        {/* Loading only until the first rows arrive; a refresh keeps the table (and any open
            Filters pop-up) on screen. */}
        {(!showingAll && loading && !stock) || (showingAll && allRows == null) || (isAdmin && linkedBranch === 'all' && !branches) ? (
          <Loading />
        ) : gridOn && !stockFresh ? (
          loading ? (
            <Loading />
          ) : (
            <Alert tone="red">
              Could not load this branch's stock.{' '}
              <button type="button" className="underline font-medium" onClick={refresh}>
                Try again
              </button>
            </Alert>
          )
        ) : gridOn ? (
          <div className="space-y-3">
            <Select2
              className="sm:w-56"
              value={gridCategory}
              onChange={(v) => {
                if (!discardOk()) return;
                setGridCategory(v);
              }}
              options={[{ value: '', label: 'All categories' }, ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c }))]}
            />
            <ProductGrid
              books={gridBooks}
              branchId={branchId}
              branchName={branches?.find((b) => b.id === branchId)?.name ?? 'this branch'}
              shelf={shelf}
              onSaved={refresh}
              onClose={closeGrid}
              onDirty={setGridDirty}
              resetKey={`${branchId}:${gridCategory}`}
            />
          </div>
        ) : (
          <DataTable
            data={rows}
            columns={columns}
            searchable={(r) => `${r.book.title} ${r.book.sku} ${r.book.category ?? ''}`}
            filters={[LEVEL_FILTER]}
            depsKey={branches?.map((b) => `${b.id}:${b.name}`).join(',') ?? ''}
            searchPlaceholder="Search stock…"
            initialSort={{ key: 'qty', dir: 'asc' }}
            emptyText={showingAll ? 'No stock recorded yet.' : 'No stock recorded for this branch yet.'}
            pageSize={12}
            rowKey={(r) => `${r.branchId}-${r.bookId}`}
            actionSlot={
              <Link to="/stock/intake">
                <Button>
                  <PackagePlus className="h-4 w-4" /> Receive stock
                </Button>
              </Link>
            }
          />
        )}
      </Card>

      <Modal
        open={!!editRow}
        onClose={() => setEditRow(null)}
        title="Stock take"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditRow(null)}>
              Cancel
            </Button>
            <Button onClick={saveQty} loading={saving}>
              Save quantity
            </Button>
          </>
        }
      >
        {editRow && (
          <div className="space-y-4">
            <div>
              <div className="text-sm font-medium text-foreground">{editRow.book.title}</div>
              <div className="text-[11px] text-muted-foreground font-mono">{editRow.book.sku}</div>
            </div>
            {error && <Alert tone="red">{error}</Alert>}
            <FormField label="Counted quantity" hint="Sets the absolute on-hand quantity for this branch.">
              <Input type="number" min="0" value={qty} onChange={(e) => setQty(e.target.value)} className="font-mono" autoFocus />
            </FormField>
          </div>
        )}
      </Modal>

      <Modal
        open={!!priceRow}
        onClose={() => setPriceRow(null)}
        title="Branch price"
        footer={
          <>
            {priceRow?.price != null && (
              <Button variant="outline" onClick={() => savePrice(true)} loading={saving}>
                Reset to catalogue
              </Button>
            )}
            <Button variant="outline" onClick={() => setPriceRow(null)}>
              Cancel
            </Button>
            <Button onClick={() => savePrice(false)} loading={saving}>
              Save price
            </Button>
          </>
        }
      >
        {priceRow && (
          <div className="space-y-4">
            <div>
              <div className="text-sm font-medium text-foreground">{priceRow.book.title}</div>
              <div className="text-[11px] text-muted-foreground font-mono">{priceRow.book.sku}</div>
            </div>
            {error && <Alert tone="red">{error}</Alert>}
            <FormField
              label="Selling price at this branch (KES)"
              hint={`Catalogue price is ${money(priceRow.book.unitPrice)}. Leave blank to use the catalogue price.`}
            >
              <Input
                type="number"
                min="0"
                step="0.01"
                value={priceVal}
                onChange={(e) => setPriceVal(e.target.value)}
                className="font-mono"
                autoFocus
                placeholder={String(num(priceRow.book.unitPrice))}
              />
            </FormField>
          </div>
        )}
      </Modal>

      <Modal
        open={!!xferRow}
        onClose={() => setXferRow(null)}
        title="Transfer stock to another branch"
        footer={
          <>
            <Button variant="outline" onClick={() => setXferRow(null)}>
              Cancel
            </Button>
            <Button onClick={saveXfer} loading={saving}>
              <ArrowLeftRight className="h-4 w-4" /> Transfer
            </Button>
          </>
        }
      >
        {xferRow && (
          <div className="space-y-4">
            <div>
              <div className="text-sm font-medium text-foreground">{xferRow.book.title}</div>
              <div className="text-[11px] text-muted-foreground font-mono">{xferRow.book.sku}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                On hand at {branches?.find((b) => b.id === branchId)?.name ?? 'this branch'}: <b>{fmt(xferRow.quantity)}</b>
              </div>
            </div>
            {error && <Alert tone="red">{error}</Alert>}
            <FormField label="Send to">
              <Select2
                value={xferTo == null ? '' : String(xferTo)}
                onChange={(v) => setXferTo(v ? Number(v) : null)}
                options={[
                  { value: '', label: 'Select a branch…' },
                  ...(branches ?? []).filter((b) => b.id !== branchId).map((b) => ({ value: String(b.id), label: b.name })),
                ]}
              />
            </FormField>
            <FormField label="Quantity" hint={`Maximum ${fmt(xferRow.quantity)}.`}>
              <Input
                type="number"
                min="1"
                max={xferRow.quantity}
                value={xferQty}
                onChange={(e) => setXferQty(e.target.value)}
                className="font-mono"
              />
            </FormField>
            <FormField label="Note (optional)">
              <Input value={xferNote} onChange={(e) => setXferNote(e.target.value)} placeholder="e.g. Restocking Kapsabet for term opening" maxLength={200} />
            </FormField>
          </div>
        )}
      </Modal>
    </div>
  );
}
