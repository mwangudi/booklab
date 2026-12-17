import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Plus, Save, Search, Trash2 } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { COPY_NOTE, isCopy } from '../../lib/laptop';
import { useApi } from '../../lib/useApi';
import { money, num, today } from '../../lib/format';
import { useUnits } from '../../lib/units';
import type { Book, GoodsReceipt, Supplier } from '../../types';
import { BranchSelect, useBranches } from '../../components/BranchSelect';
import { Alert, Button, Card, FormField, Input, Loading, Modal, PageHeader, Pill, SectionTitle, Textarea } from '../../components/ui';
import { Select2 } from '../../components/Select2';
import { LinePackNote } from '../../components/LinePackNote';
import { lineUnitOptions, packOf } from '../../lib/packs';
import { recordKey, useCanonicalAddress } from '../../lib/recordLink';
import { useAuth } from '../../lib/auth';
import { makeMatcher } from '../../lib/search';

interface Line {
  bookId: string;
  description: string;
  unit: string;
  /** Pieces of the product in one of `unit`: 50 for a box of 50, 1 when the unit is not a pack of it. */
  packSize: number;
  quantity: string;
  unitCost: string;
}

const blankLine = (): Line => ({ bookId: '', description: '', unit: 'Piece', packSize: 1, quantity: '1', unitCost: '0' });

export default function GoodsReceiptEditorPage() {
  const units = useUnits();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id && id !== 'new';
  const navigate = useNavigate();

  const { data: grn, loading, refresh } = useApi<GoodsReceipt>(isEdit ? `/api/goods-receipts/${id}` : null, [id]);
  useCanonicalAddress(isEdit ? id : undefined, grn);
  const { data: suppliers } = useApi<Supplier[]>('/api/goods-receipts/suppliers');
  const { data: books } = useApi<Book[]>('/api/books');
  const { data: branches } = useBranches();

  const { branchId: myBranch } = useAuth();
  const [supplierId, setSupplierId] = useState<number | null>(null);
  // A new delivery is received at the person's own branch unless they pick another.
  const [branchId, setBranchId] = useState<number | null>(isEdit ? null : myBranch);
  const [find, setFind] = useState('');
  const [findActive, setFindActive] = useState(0);
  const [deliveryNoteNo, setDeliveryNoteNo] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [receivedAt, setReceivedAt] = useState(today());
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [postOpen, setPostOpen] = useState(false);

  const readOnly = grn?.status === 'POSTED' || isCopy(grn);

  useEffect(() => {
    if (!grn) return;
    setSupplierId(grn.supplierId);
    setBranchId(grn.branchId);
    setDeliveryNoteNo(grn.deliveryNoteNo ?? '');
    setInvoiceNo(grn.invoiceNo ?? '');
    setReceivedAt(grn.receivedAt.slice(0, 10));
    setNotes(grn.notes ?? '');
    setLines(
      (grn.items ?? []).map((i) => ({
        bookId: String(i.bookId),
        description: i.description,
        unit: i.unit,
        packSize: i.packSize ?? 1,
        quantity: String(i.quantity),
        unitCost: String(num(i.unitCost)),
      })),
    );
  }, [grn]);

  const setLine = (i: number, patch: Partial<Line>) => setLines((p) => p.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const bookOf = (bookId: string) => books?.find((x) => String(x.id) === bookId);

  /** Changing the unit to or from a pack keeps the cost of one piece: 17 each is 850 a box of 50. */
  const chooseUnit = (i: number, unit: string) => {
    const l = lines[i];
    const size = packOf(bookOf(l.bookId), unit)?.size ?? 1;
    const cost = Math.round((num(l.unitCost) / l.packSize) * size * 100) / 100;
    setLine(i, { unit, packSize: size, ...(size !== l.packSize ? { unitCost: String(cost) } : {}) });
  };

  /** Choosing a product carries its description, unit and last known cost across. */
  const chooseBook = (i: number, v: string) => {
    const b = books?.find((x) => String(x.id) === v);
    if (!b) return setLine(i, { bookId: '' });
    setLine(i, { bookId: v, description: b.title, unit: b.unit || 'Piece', packSize: 1, unitCost: String(num(b.costPrice)) });
  };

  /** The top matches for the quick-add box, exact text first. */
  const matches = useMemo(() => {
    const m = makeMatcher(find);
    if (m.empty || !books) return [];
    const hits = books.filter((b) => m.test(`${b.title} ${b.sku} ${b.isbn ?? ''} ${b.author ?? ''}`));
    hits.sort((a, b) => Number(m.exact(b.title) || m.exact(b.sku)) - Number(m.exact(a.title) || m.exact(a.sku)));
    return hits.slice(0, 8);
  }, [find, books]);

  /** Add a product from the quick-add box: a product already on the note gets one more. */
  const quickAdd = (b: Book) => {
    setLines((prev) => {
      const at = prev.findIndex((l) => l.bookId === String(b.id));
      if (at >= 0) return prev.map((l, i) => (i === at ? { ...l, quantity: String(Math.round(num(l.quantity)) + 1) } : l));
      const line = { bookId: String(b.id), description: b.title, unit: b.unit || 'Piece', packSize: 1, quantity: '1', unitCost: String(num(b.costPrice)) };
      // Fill an untouched blank first line rather than leave it behind.
      const blank = prev.length === 1 && !prev[0].bookId;
      return blank ? [line] : [...prev, line];
    });
    setFind('');
    setFindActive(0);
  };

  const total = useMemo(() => lines.reduce((s, l) => s + num(l.quantity) * num(l.unitCost), 0), [lines]);

  /** The receipt as the server wants it, or null (with the reason shown) if it is not ready. */
  const buildBody = () => {
    setError(null);
    if (!supplierId) return void setError('Choose the supplier.');
    if (!branchId) return void setError('Choose the branch receiving the goods.');
    const items = lines
      .filter((l) => l.bookId && num(l.quantity) > 0)
      .map((l) => ({
        bookId: Number(l.bookId),
        description: l.description.trim(),
        unit: l.unit,
        packSize: l.packSize,
        quantity: Math.round(num(l.quantity)),
        unitCost: num(l.unitCost),
      }));
    if (items.length === 0) return void setError('Add at least one product with a quantity.');
    return { supplierId, branchId, deliveryNoteNo: deliveryNoteNo.trim() || null, invoiceNo: invoiceNo.trim() || null, receivedAt, notes: notes.trim() || null, items };
  };

  const save = async () => {
    const body = buildBody();
    if (!body) return;
    setSaving(true);
    try {
      if (isEdit) {
        await api.patch(`/api/goods-receipts/${id}`, body);
        refresh();
      } else {
        const created = await api.post<GoodsReceipt>('/api/goods-receipts', body);
        navigate(`/goods-receipts/${recordKey(created)}`, { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the goods receipt.');
    } finally {
      setSaving(false);
    }
  };

  /** Post to stock. A delivery keyed in fresh is saved first, so it takes one step, not three. */
  const post = async () => {
    setSaving(true);
    setError(null);
    let savedKey: string | null = null;
    try {
      if (isEdit) {
        // Post what is on screen, not the last saved draft.
        const body = buildBody();
        if (!body) return setPostOpen(false);
        await api.patch(`/api/goods-receipts/${id}`, body);
        await api.post(`/api/goods-receipts/${id}/post`);
        setPostOpen(false);
        refresh();
      } else {
        const body = buildBody();
        if (!body) return setPostOpen(false);
        const created = await api.post<GoodsReceipt>('/api/goods-receipts', body);
        savedKey = recordKey(created);
        await api.post(`/api/goods-receipts/${created.id}/post`);
        setPostOpen(false);
        navigate(`/goods-receipts/${savedKey}`, { replace: true });
      }
    } catch (err) {
      setPostOpen(false);
      setError(err instanceof ApiError ? err.message : 'Could not post the goods receipt.');
      // Saved but not posted: open the draft so nothing typed is lost.
      if (savedKey) navigate(`/goods-receipts/${savedKey}`, { replace: true });
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && loading) return <Loading />;

  const bookOptions = [
    { value: '', label: 'Choose a product…' },
    ...(books ?? []).map((b) => ({ value: String(b.id), label: `${b.title} — ${b.sku}` })),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={isEdit ? `Goods receipt ${grn?.number ?? ''}` : 'Receive goods'}
        subtitle="Key in the supplier's delivery note. Posting adds the quantities to branch stock."
        right={
          <>
            <Button variant="outline" onClick={() => navigate('/goods-receipts')}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            {!readOnly && (
              <Button onClick={save} loading={saving}>
                <Save className="h-4 w-4" /> {isEdit ? 'Save draft' : 'Create draft'}
              </Button>
            )}
            {!readOnly && (
              <Button onClick={() => buildBody() && setPostOpen(true)}>
                <CheckCircle2 className="h-4 w-4" /> {isEdit ? 'Post to stock' : 'Receive into stock'}
              </Button>
            )}
          </>
        }
      />

      {error && <Alert tone="red">{error}</Alert>}
      {isCopy(grn) && <Alert tone="blue">{COPY_NOTE}</Alert>}
      {grn?.status === 'POSTED' ? (
        <Alert tone="green">
          Posted{grn?.postedAt ? ` on ${grn.postedAt.slice(0, 10)}` : ''}. The quantities are now in {grn?.branch?.name} stock
          and appear in the stock history as intake.
        </Alert>
      ) : isCopy(grn) ? null : (
        <Alert tone="amber">This is a draft. Nothing reaches stock until you post it.</Alert>
      )}

      <Card className="p-4 space-y-4">
        <SectionTitle>Delivery</SectionTitle>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-2">
            <FormField label="Supplier *">
              <Select2
                value={supplierId == null ? '' : String(supplierId)}
                onChange={(v) => setSupplierId(v ? Number(v) : null)}
                options={[{ value: '', label: 'Choose a supplier…' }, ...(suppliers ?? []).map((s) => ({ value: String(s.id), label: s.name }))]}
                disabled={readOnly}
              />
            </FormField>
          </div>
          <FormField label="Receiving branch *">
            <BranchSelect value={branchId} onChange={setBranchId} />
          </FormField>
          <FormField label="Date received">
            <Input type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} disabled={readOnly} />
          </FormField>
          <FormField label="Their delivery note no." hint="As printed on the supplier's note.">
            <Input value={deliveryNoteNo} onChange={(e) => setDeliveryNoteNo(e.target.value)} className="font-mono" disabled={readOnly} />
          </FormField>
          <FormField label="Their invoice no." hint="Used to reconcile their statement.">
            <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} className="font-mono" disabled={readOnly} />
          </FormField>
        </div>
      </Card>

      <Card className="p-4 space-y-3">
        <SectionTitle
          right={
            !readOnly ? (
              <Button size="sm" variant="outline" onClick={() => setLines((p) => [...p, blankLine()])}>
                <Plus className="h-3.5 w-3.5" /> Add line
              </Button>
            ) : undefined
          }
        >
          Items received
        </SectionTitle>

        {!readOnly && (
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={find}
              onChange={(e) => {
                setFind(e.target.value);
                setFindActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setFindActive((a) => Math.min(a + 1, matches.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setFindActive((a) => Math.max(a - 1, 0));
                } else if (e.key === 'Enter' && matches[findActive]) {
                  e.preventDefault();
                  quickAdd(matches[findActive]);
                } else if (e.key === 'Escape') {
                  setFind('');
                }
              }}
              placeholder="Type a product name, code or ISBN, then Enter to add it (again adds one more)"
              className="pl-9"
              aria-label="Add a product to this delivery"
            />
            {matches.length > 0 && (
              <ul className="absolute z-20 mt-1 w-full rounded-lg border border-border bg-background shadow-lg max-h-72 overflow-auto" role="listbox">
                {matches.map((b, i) => (
                  <li key={b.id} role="option" aria-selected={i === findActive}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => quickAdd(b)}
                      onMouseEnter={() => setFindActive(i)}
                      className={`w-full text-left px-3 py-2 text-sm flex justify-between gap-3 ${i === findActive ? 'bg-muted' : ''}`}
                    >
                      <span className="text-foreground">{b.title}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {b.sku} · cost {money(num(b.costPrice))}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 items-end rounded-lg border border-border p-2.5">
              <div className="col-span-12 lg:col-span-3">
                <FormField label={i === 0 ? 'Product' : ''}>
                  <Select2 value={l.bookId} onChange={(v) => chooseBook(i, v)} options={bookOptions} disabled={readOnly} />
                </FormField>
              </div>
              <div className="col-span-12 lg:col-span-3">
                <FormField label={i === 0 ? 'Description on the note' : ''}>
                  <Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} disabled={readOnly} />
                </FormField>
              </div>
              <div className="col-span-4 lg:col-span-1">
                <FormField label={i === 0 ? 'Qty' : ''}>
                  <Input type="number" min="1" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} className="font-mono" disabled={readOnly} />
                </FormField>
              </div>
              <div className="col-span-4 lg:col-span-2">
                <FormField label={i === 0 ? 'Unit' : ''}>
                  <Select2
                    value={l.unit}
                    onChange={(v) => chooseUnit(i, v)}
                    options={lineUnitOptions(bookOf(l.bookId), units.options(l.unit))}
                    ariaLabel={`Unit, line ${i + 1}`}
                    searchable={false}
                    disabled={readOnly}
                  />
                </FormField>
              </div>
              <div className="col-span-4 lg:col-span-1">
                <FormField label={i === 0 ? 'Unit cost' : ''}>
                  <Input type="number" min="0" step="0.01" value={l.unitCost} onChange={(e) => setLine(i, { unitCost: e.target.value })} className="font-mono" disabled={readOnly} />
                </FormField>
              </div>
              <div className="col-span-10 lg:col-span-1 text-right">
                <div className="text-[11px] text-muted-foreground">Total</div>
                <div className="font-mono text-sm font-semibold">{money(num(l.quantity) * num(l.unitCost))}</div>
              </div>
              <div className="col-span-2 lg:col-span-1 text-right">
                {!readOnly && lines.length > 1 && (
                  <button
                    onClick={() => setLines((p) => p.filter((_, idx) => idx !== i))}
                    className="inline-grid h-8 w-8 place-items-center rounded-lg text-[#9b2626] hover:bg-[#9b2626]/10"
                    title="Remove line"
                    aria-label="Remove line"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              {l.bookId && (
                <div className="col-span-12">
                  <LinePackNote book={bookOf(l.bookId)} unit={l.unit} size={l.packSize} quantity={l.quantity} locked={readOnly} onUseCurrent={() => chooseUnit(i, l.unit)} />
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <div className="w-full sm:w-72 flex justify-between border-t border-border pt-3 text-base font-semibold">
            <span>Total cost</span>
            <span className="font-mono">{money(total)}</span>
          </div>
        </div>
      </Card>

      <Card className="p-4 space-y-4">
        <SectionTitle>Notes</SectionTitle>
        <FormField label="Internal notes">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Damaged cartons, short delivery, anything worth recording." disabled={readOnly} />
        </FormField>
        {grn && <Pill tone={grn.status === 'POSTED' ? 'green' : 'amber'}>{grn.status.toLowerCase()}</Pill>}
      </Card>

      <Modal
        open={postOpen}
        onClose={() => setPostOpen(false)}
        title="Post goods to stock"
        footer={
          <>
            <Button variant="outline" onClick={() => setPostOpen(false)}>
              Cancel
            </Button>
            <Button onClick={post} loading={saving}>
              <CheckCircle2 className="h-4 w-4" /> Post to stock
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Alert tone="amber">
            This adds every line ({lines.filter((l) => l.bookId && num(l.quantity) > 0).reduce((s, l) => s + Math.round(num(l.quantity)) * l.packSize, 0)} pieces) to{' '}
            <b>{grn?.branch?.name ?? branches?.find((b) => b.id === branchId)?.name ?? 'the branch'}</b> stock as an attributable intake movement and books{' '}
            <b>{money(total)}</b> as owed to {grn?.supplier?.name ?? suppliers?.find((x) => x.id === supplierId)?.name ?? 'the supplier'}. It cannot be edited afterwards.
          </Alert>
          <p className="text-xs text-muted-foreground">
            Product cost prices are updated to the costs on this delivery, so margins stay accurate.
          </p>
        </div>
      </Modal>
    </div>
  );
}
