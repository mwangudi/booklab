import { useEffect, useMemo, useState } from 'react';
import { GitMerge } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { fmt, money, num } from '../lib/format';
import { useAuth } from '../lib/auth';
import type { Book } from '../types';
import { Alert, Button, Modal, Td, Th } from './ui';
import { Select2 } from './Select2';

type Shelf = { branchId: number; branchName: string; quantity: number };
type MergeResult = {
  into: { sku: string; title: string };
  moved: { sales: number; movements: number; invoiceLines: number; quotationLines: number; receiptLines: number; requestLines: number };
};

/**
 * Merge a duplicate product into the one kept. Shows each branch's stock before and after,
 * and what moves, then asks once more: a merge cannot be undone.
 */
export function MergeProductModal({
  source,
  books,
  suggested,
  onClose,
  onMerged,
}: {
  /** The duplicate: archived after the merge. */
  source: Book | null;
  /** Live products to choose the one kept from. */
  books: Book[];
  /** Likely matches, listed first and the first one preselected. */
  suggested?: Book[];
  onClose: () => void;
  onMerged: (message: string) => void;
}) {
  const [intoId, setIntoId] = useState('');
  const [shelves, setShelves] = useState<{ from: Shelf[]; into: Shelf[] } | null>(null);
  const [loadingStock, setLoadingStock] = useState(false);
  const [stockError, setStockError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  // A fresh choice each time the window opens for a product.
  useEffect(() => {
    setIntoId(suggested?.[0] ? String(suggested[0].id) : '');
    setError(null);
    setShelves(null);
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const into = books.find((b) => String(b.id) === intoId) ?? null;
  const { isAdmin } = useAuth();

  useEffect(() => {
    setShelves(null);
    setStockError(false);
    if (!source || !into) return;
    let live = true;
    setLoadingStock(true);
    Promise.all([api.get<Shelf[]>(`/api/stock/book/${source.id}`), api.get<Shelf[]>(`/api/stock/book/${into.id}`)])
      .then(([from, to]) => live && setShelves({ from, into: to }))
      // Without the figures the person can't see what they are merging: no merge until they load.
      .catch(() => live && setStockError(true))
      .finally(() => live && setLoadingStock(false));
    return () => {
      live = false;
    };
  }, [source?.id, into?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => {
    if (!source) return [];
    const first = new Set((suggested ?? []).map((b) => b.id));
    const label = (b: Book) => `${b.title} · ${b.sku}`;
    return [
      ...(suggested ?? []).filter((b) => b.id !== source.id).map((b) => ({ value: String(b.id), label: `${label(b)} (likely match)` })),
      ...books.filter((b) => b.id !== source.id && !first.has(b.id) && !b.deletedAt).map((b) => ({ value: String(b.id), label: label(b) })),
    ];
  }, [books, suggested, source]);

  const rows = useMemo(() => {
    if (!shelves) return [];
    const ids = new Set([...shelves.from, ...shelves.into].map((s) => s.branchId));
    return [...ids].map((id) => {
      const f = shelves.from.find((s) => s.branchId === id);
      const t = shelves.into.find((s) => s.branchId === id);
      const a = f?.quantity ?? 0;
      const b = t?.quantity ?? 0;
      return { id, name: f?.branchName ?? t?.branchName ?? '', from: a, into: b, after: a + b };
    }).filter((r) => r.from !== 0 || r.into !== 0);
  }, [shelves]);

  const differences = useMemo(() => {
    if (!source || !into) return [];
    const out: string[] = [];
    const unit = (b: Book) => b.unit || 'Piece';
    if (unit(source) !== unit(into)) {
      out.push(`Unit: this one is counted in ${unit(source)} and the one kept in ${unit(into)}. Quantities are added as they are, so 1 ${unit(source)} becomes 1 ${unit(into)}`);
    }
    if (source.packs?.length) {
      out.push(`Packs: only the kept product's packs stay (this one had ${source.packs.map((p) => `${p.unit} of ${p.size}`).join(', ')}). Add them to the kept product if they are needed`);
    }
    const price = (label: string, a: unknown, b: unknown) => {
      if (num(a as number) !== num(b as number)) out.push(`${label}: ${money(b as number)} stays (this one had ${money(a as number)})`);
    };
    price('Retail price', source.unitPrice, into.unitPrice);
    price('Cost', source.costPrice, into.costPrice);
    if ((source.priceWholesale ?? null) !== null || (into.priceWholesale ?? null) !== null) price('Wholesale price', source.priceWholesale ?? 0, into.priceWholesale ?? 0);
    if ((source.priceSchool ?? null) !== null || (into.priceSchool ?? null) !== null) price('School price', source.priceSchool ?? 0, into.priceSchool ?? 0);
    if ((source.category ?? '') !== (into.category ?? '')) out.push(`Category: ${into.category || 'none'} stays (this one had ${source.category || 'none'})`);
    return out;
  }, [source, into]);

  const merge = async () => {
    if (!source || !into) return;
    setMerging(true);
    setError(null);
    try {
      const r = await api.post<MergeResult>(`/api/books/${source.id}/merge`, { intoId: into.id });
      const m = r.moved;
      const history = m.sales + m.invoiceLines + m.quotationLines + m.receiptLines + m.requestLines;
      onMerged(
        `${source.title} (${source.sku}) was merged into ${r.into.title} (${r.into.sku}).` +
          (history > 0 ? ` ${fmt(history)} past sale, invoice, quotation, delivery and request line${history === 1 ? '' : 's'} moved with it.` : ''),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not merge these products.');
    } finally {
      setMerging(false);
    }
  };

  return (
    <Modal
      open={!!source}
      onClose={onClose}
      title="Merge duplicate product"
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={merge} loading={merging} disabled={!into || loadingStock || !shelves}>
            <GitMerge className="h-4 w-4" /> {into ? `Merge into ${into.sku}` : 'Merge'}
          </Button>
        </>
      }
    >
      {source && (
        <div className="space-y-4">
          <div>
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Duplicate (will be archived)</div>
            <div className="text-sm font-medium text-foreground">{source.title}</div>
            <div className="text-[11px] text-muted-foreground font-mono">{source.sku}</div>
          </div>

          <div>
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1">Keep this product</div>
            <Select2 value={intoId} onChange={setIntoId} options={options} placeholder="Choose the product to keep…" searchable ariaLabel="Product to keep" wrap />
          </div>

          {into && (
            <>
              {loadingStock ? (
                <div className="text-sm text-muted-foreground">Checking stock at each branch…</div>
              ) : stockError ? (
                <Alert tone="red">Could not load the stock of these products, so they can’t be merged yet. Close this window and try again.</Alert>
              ) : rows.length > 0 ? (
                <div className="rounded-lg border border-border overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50">
                      <tr>
                        <Th>Branch</Th>
                        <Th num>{source.sku}</Th>
                        <Th num>{into.sku}</Th>
                        <Th num>After merge</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.id} className="border-t border-border">
                          <Td>{r.name}</Td>
                          <Td num>{fmt(r.from)}</Td>
                          <Td num>{fmt(r.into)}</Td>
                          <Td num>
                            <b>{fmt(r.after)}</b>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-sm text-muted-foreground">Neither product has stock at any branch.</div>
              )}

              {!isAdmin && shelves && (
                <div className="text-xs text-muted-foreground">Only your branch is shown. Stock at every branch is added together.</div>
              )}
              <Alert tone="amber">
                <div className="space-y-1">
                  <div>
                    The stock above is added together, and {source.sku}’s past sales, invoices, quotations and deliveries move to{' '}
                    <b>{into.title}</b>. {source.sku} is archived and can’t be sold or restored. <b>This cannot be undone.</b>
                  </div>
                  {differences.length > 0 && (
                    <ul className="list-disc pl-5 text-xs">
                      {differences.map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </Alert>
            </>
          )}
          {error && <Alert tone="red">{error}</Alert>}
        </div>
      )}
    </Modal>
  );
}
