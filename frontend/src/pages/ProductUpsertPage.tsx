import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Plus, Save } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { BOOK_CATEGORIES, PRODUCT_CATEGORIES } from '../lib/categories';
import { useUnits } from '../lib/units';
import { num } from '../lib/format';
import type { Book } from '../types';
import { Alert, Button, Card, FormField, Input, Loading, PageHeader, Select } from '../components/ui';
import { Select2 } from '../components/Select2';
import { UnitModal } from '../components/UnitModal';

interface BranchStock {
  branchId: number;
  branchName: string;
  branchCode: string;
  quantity: number;
  price: string | number | null;
  priceWholesale: string | number | null;
  priceSchool: string | number | null;
  costPrice: string | number | null;
}

/** A SKU series and its next free code, from GET /api/books/sku-series. */
interface SkuSeries {
  prefix: string;
  separator: string;
  count: number;
  next: string;
  categories: Array<{ category: string; count: number }>;
}

/** Where the known series came from; any other series shows its prefix only. */
const SERIES_NAMES: Record<string, string> = {
  PL: 'brochure price list',
  BS: 'Bhavinn stationery',
  ST: 'older ST codes',
};
const OWN_CODE = '';

/** The series most used for a category, else the largest one. */
function seriesFor(series: SkuSeries[], category: string): SkuSeries | undefined {
  let best: SkuSeries | undefined;
  let bestCount = 0;
  for (const s of series) {
    const n = s.categories.find((c) => c.category === category)?.count ?? 0;
    if (n > bestCount) {
      best = s;
      bestCount = n;
    }
  }
  return best ?? series[0];
}

type PriceField = 'price' | 'priceWholesale' | 'priceSchool' | 'costPrice';
const PRICE_FIELDS: { key: PriceField; label: string }[] = [
  { key: 'costPrice', label: 'Cost' },
  { key: 'price', label: 'Retail' },
  { key: 'priceWholesale', label: 'Wholesale' },
  { key: 'priceSchool', label: 'School' },
];

interface FormState {
  title: string;
  category: string;
  unit: string;
  vatRate: string;
  author: string;
  isbn: string;
  sku: string;
  unitPrice: string;
  priceWholesale: string;
  priceSchool: string;
  costPrice: string;
}

const empty: FormState = { title: '', category: 'Textbook', unit: 'Piece', vatRate: '16', author: '', isbn: '', sku: '', unitPrice: '', priceWholesale: '', priceSchool: '', costPrice: '' };

export default function ProductUpsertPage() {
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  const navigate = useNavigate();

  // No single-book endpoint on the backend, so load the catalogue and pick one.
  const { data: books, loading } = useApi<Book[]>(isEdit ? '/api/books' : null);
  const existing = useMemo(() => books?.find((b) => String(b.id) === id) ?? null, [books, id]);

  const units = useUnits();
  const [addingUnit, setAddingUnit] = useState(false);

  const [form, setForm] = useState<FormState>(empty);
  // New products: suggest the next free code in a series. Typing a code of your own
  // stops the suggestion following the category.
  const { data: series, refresh: refreshSeries } = useApi<SkuSeries[]>(isEdit ? null : '/api/books/sku-series');
  const [seriesKey, setSeriesKey] = useState<string | null>(null);
  const [ownSku, setOwnSku] = useState(false);
  const keyOf = (s: SkuSeries) => s.prefix + s.separator;
  const chosenSeries = series?.find((s) => keyOf(s) === seriesKey);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { canManage, isAdmin } = useAuth();
  // Catalogue prices apply to every branch, so once a product exists only an admin
  // changes them. A manager sets their own branch's prices in the section below.
  const lockPrices = isEdit && !isAdmin;
  const { data: branchStock, refresh: refreshStock } = useApi<BranchStock[]>(
    isEdit && canManage ? `/api/stock/book/${id}` : null,
  );
  // Keyed by branch so an untouched branch is never written back.
  const [qty, setQty] = useState<Record<number, string>>({});
  const [bPrice, setBPrice] = useState<Record<string, string>>({});
  const pk = (branchId: number, f: PriceField) => `${branchId}:${f}`;

  useEffect(() => {
    if (!branchStock) return;
    setQty(Object.fromEntries(branchStock.map((s) => [s.branchId, String(s.quantity)])));
    const next: Record<string, string> = {};
    for (const s of branchStock) {
      for (const f of PRICE_FIELDS) {
        const v = s[f.key];
        next[pk(s.branchId, f.key)] = v == null ? '' : String(num(v));
      }
    }
    setBPrice(next);
  }, [branchStock]);

  useEffect(() => {
    if (existing) {
      setForm({
        title: existing.title,
        category: existing.category ?? 'Other',
        unit: existing.unit || 'Piece',
        vatRate: String(num(existing.vatRate)),
        author: existing.author ?? '',
        isbn: existing.isbn ?? '',
        sku: existing.sku,
        unitPrice: String(num(existing.unitPrice)),
        priceWholesale: existing.priceWholesale != null ? String(num(existing.priceWholesale)) : '',
        priceSchool: existing.priceSchool != null ? String(num(existing.priceSchool)) : '',
        costPrice: String(num(existing.costPrice)),
      });
    }
  }, [existing]);

  const set = (k: keyof FormState, v: string) => setForm((f) => ({ ...f, [k]: v }));

  // Follow the category until a series is picked by hand or a code is typed.
  const [seriesPicked, setSeriesPicked] = useState(false);
  useEffect(() => {
    if (isEdit || !series?.length || ownSku) return;
    const s = seriesPicked ? chosenSeries : seriesFor(series, form.category);
    if (!s) return;
    setSeriesKey(keyOf(s));
    setForm((f) => ({ ...f, sku: s.next }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, form.category, seriesPicked, ownSku, isEdit]);

  const pickSeries = (key: string) => {
    if (key === OWN_CODE) {
      setOwnSku(true);
      setSeriesKey(null);
      setForm((f) => ({ ...f, sku: '' }));
      return;
    }
    const s = series?.find((x) => keyOf(x) === key);
    if (!s) return;
    setOwnSku(false);
    setSeriesPicked(true);
    setSeriesKey(key);
    setForm((f) => ({ ...f, sku: s.next }));
  };
  const showBookFields = BOOK_CATEGORIES.has(form.category);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.title.trim() || !form.sku.trim()) {
      setError('Title and SKU are required.');
      return;
    }
    const unitPrice = num(form.unitPrice);
    const costPrice = num(form.costPrice);
    if (unitPrice < 0 || costPrice < 0) {
      setError('Prices cannot be negative.');
      return;
    }

    // Omit empty optional fields — ISBN is unique, so never send an empty string.
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      sku: form.sku.trim(),
      category: form.category || undefined,
      unit: form.unit || 'Piece',
      vatRate: num(form.vatRate),
      author: form.author.trim() || undefined,
      isbn: form.isbn.trim() || undefined,
      unitPrice,
      costPrice,
      priceWholesale: form.priceWholesale.trim() === '' ? null : num(form.priceWholesale),
      priceSchool: form.priceSchool.trim() === '' ? null : num(form.priceSchool),
    };

    setSaving(true);
    try {
      if (isEdit) await api.patch(`/api/books/${id}`, payload);
      else await api.post('/api/books', payload);

      // Only branches the user actually changed are written, so this never
      // records a stock movement for a field nobody touched.
      if (isEdit && branchStock) {
        for (const s of branchStock) {
          const newQty = Math.round(num(qty[s.branchId]));
          if (String(newQty) !== String(s.quantity)) {
            await api.put('/api/stock', { branchId: s.branchId, bookId: Number(id), quantity: newQty, note: 'Set from the product page' });
          }
          // Send only the tiers that actually moved, so an untouched column is
          // left alone rather than being cleared back to the catalogue.
          const patch: Record<string, number | null> = {};
          for (const f of PRICE_FIELDS) {
            const raw = (bPrice[pk(s.branchId, f.key)] ?? '').trim();
            const wanted = raw === '' ? null : num(raw);
            const current = s[f.key] == null ? null : num(s[f.key]);
            if (wanted !== current) patch[f.key] = wanted;
          }
          if (Object.keys(patch).length > 0) {
            await api.put('/api/stock/price', { branchId: s.branchId, bookId: Number(id), ...patch });
          }
        }
        refreshStock();
      }
      navigate('/products');
    } catch (err) {
      // Someone else took the suggested code meanwhile: fetch the next one.
      if (!isEdit && err instanceof ApiError && err.status === 409 && !ownSku) {
        refreshSeries();
        setError('That code was just taken. The next free code is filled in; save again.');
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not save the product.');
      }
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && loading) return <Loading />;

  return (
    <div className="space-y-5">
      <PageHeader
        title={isEdit ? 'Edit product' : 'New product'}
        subtitle="Books, textbooks, exercise books, story books, stationery and more."
        right={
          <Button variant="outline" onClick={() => navigate('/products')}>
            <ArrowLeft className="h-4 w-4" /> Back
          </Button>
        }
      />

      <Card className="p-5">
        <form onSubmit={submit} noValidate className="space-y-4">
          {error && <Alert tone="red">{error}</Alert>}

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <FormField label="Title / name *" hint="e.g. “Blossoms of the Savannah”, “KB A4 Exercise Book 200pg”, “Bic Ballpoint Pen”.">
                <Input value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Product name" autoFocus />
              </FormField>
            </div>
            <FormField label="Category *">
              <Select2
                value={form.category}
                onChange={(v) => set('category', v)}
                options={PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c }))}
              />
            </FormField>
            {isEdit || !series?.length ? (
              <FormField label="SKU / product code *" hint="Unique internal code used at the till.">
                <Input value={form.sku} onChange={(e) => set('sku', e.target.value)} placeholder="BK-0001" className="font-mono" />
              </FormField>
            ) : (
              <FormField
                label="SKU / product code *"
                hint={
                  chosenSeries && !ownSku
                    ? `Next free code in the ${chosenSeries.prefix} series${SERIES_NAMES[chosenSeries.prefix] ? ` (${SERIES_NAMES[chosenSeries.prefix]})` : ''}, ${chosenSeries.count} products.`
                    : 'Your own code. It must not be in use already.'
                }
              >
                <div className="flex gap-2">
                  <div className="w-28 shrink-0">
                    <Select
                      value={ownSku ? OWN_CODE : seriesKey ?? OWN_CODE}
                      onChange={(e) => pickSeries(e.target.value)}
                      aria-label="SKU series"
                    >
                      {series.map((s) => (
                        <option key={keyOf(s)} value={keyOf(s)}>{s.prefix}{s.separator}…</option>
                      ))}
                      <option value={OWN_CODE}>Own code</option>
                    </Select>
                  </div>
                  <div className="min-w-0 flex-1">
                    <Input
                      value={form.sku}
                      onChange={(e) => {
                        set('sku', e.target.value);
                        if (chosenSeries && e.target.value !== chosenSeries.next) setOwnSku(true);
                      }}
                      placeholder="BK-0001"
                      className="font-mono"
                      aria-label="SKU"
                    />
                  </div>
                </div>
              </FormField>
            )}
            <FormField label="Sold in" hint="Pieces, dozens, reams, cartons, metres, litres…">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <Select2 value={form.unit} onChange={(v) => set('unit', v)} options={units.options(form.unit)} ariaLabel="Sold in" />
                </div>
                <Button type="button" variant="outline" onClick={() => setAddingUnit(true)} aria-label="Add a unit" title="Add a unit">
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            </FormField>
            <FormField label="VAT rate (%)" hint="Printed books are usually zero-rated; stationery is 16%.">
              <Input type="number" min="0" max="100" step="0.5" value={form.vatRate} onChange={(e) => set('vatRate', e.target.value)} className="font-mono" />
            </FormField>
          </div>

          <div className="rounded-lg border border-dashed border-border p-4">
            <p className="text-xs font-medium text-muted-foreground mb-3">
              Book details {showBookFields ? '' : '(optional — mainly for books)'}
            </p>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="lg:col-span-2">
                <FormField label="Author / publisher">
                  <Input value={form.author} onChange={(e) => set('author', e.target.value)} placeholder="e.g. Chinua Achebe" />
                </FormField>
              </div>
              <div className="lg:col-span-2">
                <FormField label="ISBN">
                  <Input value={form.isbn} onChange={(e) => set('isbn', e.target.value)} placeholder="9780000000000" className="font-mono" />
                </FormField>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-dashed border-border p-4">
            <p className="text-xs font-medium text-muted-foreground mb-3">
              {lockPrices
                ? 'Catalogue pricing applies to every branch and only an admin can change it. Set your branch prices below.'
                : 'Pricing — leave wholesale and school blank to charge the retail price'}
            </p>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <FormField label="Cost price (KES) *" hint="What you pay the supplier — used for profit/COGS.">
                <Input type="number" min="0" step="0.01" value={form.costPrice} onChange={(e) => set('costPrice', e.target.value)} disabled={lockPrices} placeholder="0" className="font-mono" />
              </FormField>
              <FormField label="Retail price (KES) *" hint="Default walk-in selling price.">
                <Input type="number" min="0" step="0.01" value={form.unitPrice} onChange={(e) => set('unitPrice', e.target.value)} disabled={lockPrices} placeholder="0" className="font-mono" />
              </FormField>
              <FormField label="Wholesale price (KES)">
                <Input type="number" min="0" step="0.01" value={form.priceWholesale} onChange={(e) => set('priceWholesale', e.target.value)} disabled={lockPrices} placeholder={form.unitPrice || '0'} className="font-mono" />
              </FormField>
              <FormField label="School price (KES)">
                <Input type="number" min="0" step="0.01" value={form.priceSchool} onChange={(e) => set('priceSchool', e.target.value)} disabled={lockPrices} placeholder={form.unitPrice || '0'} className="font-mono" />
              </FormField>
            </div>
          </div>

          {isEdit && canManage && branchStock && branchStock.length > 0 && (
            <div className="rounded-lg border border-dashed border-border p-4">
              <p className="text-xs font-medium text-muted-foreground mb-1">Stock and prices by branch</p>
              <p className="text-[11px] text-muted-foreground mb-4">
                A branch can buy and sell at its own prices. Leave a box blank to use the catalogue price above.
                Changing a quantity records a stock take against your name, exactly as the stock page does.
              </p>
              <div className="space-y-5">
                {branchStock.map((s) => (
                  <div key={s.branchId} className="rounded-md border border-border/60 p-3">
                    <div className="text-sm mb-3">
                      <span className="font-medium text-foreground">{s.branchName}</span>
                      <span className="text-muted-foreground text-xs ml-2 font-mono">{s.branchCode}</span>
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                      <FormField label="Quantity">
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          value={qty[s.branchId] ?? ''}
                          onChange={(e) => setQty((q) => ({ ...q, [s.branchId]: e.target.value }))}
                          className="font-mono"
                        />
                      </FormField>
                      {PRICE_FIELDS.map((f) => (
                        <FormField key={f.key} label={f.label}>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            value={bPrice[pk(s.branchId, f.key)] ?? ''}
                            onChange={(e) => setBPrice((p) => ({ ...p, [pk(s.branchId, f.key)]: e.target.value }))}
                            placeholder={
                              f.key === 'costPrice' ? form.costPrice || '0'
                              : f.key === 'price' ? form.unitPrice || '0'
                              : f.key === 'priceWholesale' ? form.priceWholesale || form.unitPrice || '0'
                              : form.priceSchool || form.unitPrice || '0'
                            }
                            className="font-mono"
                          />
                        </FormField>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => navigate('/products')}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              <Save className="h-4 w-4" /> {isEdit ? 'Save changes' : 'Create product'}
            </Button>
          </div>
        </form>
      </Card>

      <UnitModal
        open={addingUnit}
        onClose={() => setAddingUnit(false)}
        onSaved={(name) => {
          set('unit', name);
          setAddingUnit(false);
          units.refresh();
        }}
      />
    </div>
  );
}
