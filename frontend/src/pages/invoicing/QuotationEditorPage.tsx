import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FileText, Plus, Save, Send, Trash2 } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { COPY_NOTE, isCopy } from '../../lib/laptop';
import { useApi } from '../../lib/useApi';
import { useCan } from '../../lib/permissions';
import { useAuth } from '../../lib/auth';
import { money, num, today } from '../../lib/format';
import { useUnits } from '../../lib/units';
import { buildQuotation, canShareFiles, deliverPdf, quotationInput, type PdfOutcome } from '../../lib/documents';
import { quotationPath } from '../../lib/quotationLink';
import { invoicePath } from '../../lib/invoiceLink';
import type { Book, Customer, Quotation, QuotationStatus, Stock } from '../../types';
import { BranchSelect } from '../../components/BranchSelect';
import { Alert, Button, Card, FormField, Input, Loading, PageHeader, SectionTitle, Textarea } from '../../components/ui';
import { Select2 } from '../../components/Select2';
import { LinePackNote } from '../../components/LinePackNote';
import { lineUnitOptions, packOf, unitPriceOf } from '../../lib/packs';

interface Line {
  /** Kept on screen only: a stable key, so removing a line doesn't hand its picker to the next. */
  uid: number;
  /** A free-text line (a service, a delivery charge) rather than a catalogue product. */
  free?: boolean;
  bookId: number | null;
  description: string;
  unit: string;
  /** Pieces of the product in one of `unit`: 12 for a dozen, 1 when the unit is not a pack of it. */
  packSize: number;
  quantity: string;
  unitPrice: string;
  /** VAT % typed or saved on this line; null follows the product's own rate. */
  vatRate: string | null;
}

/** The picker's "type your own" choice. */
const FREE_TEXT = '__free__';
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
let lastUid = 0;
const nextUid = () => ++lastUid;
const blankLine = (): Line => ({ uid: nextUid(), bookId: null, description: '', unit: 'Piece', packSize: 1, quantity: '1', unitPrice: '0', vatRate: null });

export const QUOTATION_STATUS_LABEL: Record<QuotationStatus, string> = {
  DRAFT: 'Draft',
  SENT: 'Sent to the customer',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
};

/** A PDF ready to share, kept when the phone refused to share it without a fresh tap. */
interface PendingShare {
  blob: Blob;
  fileName: string;
  title: string;
  text: string;
}

/** Messages carried to the quotation's own page after it is first created. */
interface Carried {
  error?: string;
  notice?: string;
  pendingShare?: PendingShare;
}

/** A quotation made on its own: pick the customer and items, then download or send it. */
export default function QuotationEditorPage() {
  const units = useUnits();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id && id !== 'new';
  const navigate = useNavigate();
  const here = useLocation();
  const fromRequest = (here.state as { fromRequest?: { number: string; unpriced: string[] } } | null)?.fromRequest;
  const can = useCan();
  const { user, isAdmin } = useAuth();

  const { data: quotation, loading, refresh } = useApi<Quotation>(isEdit ? `/api/quotations/${id}` : null, [id]);
  const readOnly = !can('invoice.create') || isCopy(quotation);
  // An old link (/quotations/4) or a lower-case code moves to the quotation's own address.
  useEffect(() => {
    if (quotation?.ref && id !== quotation.ref) navigate(quotationPath(quotation), { replace: true, state: here.state });
  }, [quotation, id, navigate, here.state]);
  const { data: customers } = useApi<Customer[]>('/api/invoices/customers');

  const [customerId, setCustomerId] = useState<number | null>(null);
  const [branchId, setBranchId] = useState<number | null>(null);

  // A cashier's new quotation is raised from their own branch (their only choice). An admin
  // starts with an empty box and must choose; there is no "all branches" option.
  useEffect(() => {
    if (!isEdit && !isAdmin && branchId == null && user?.branchId != null) setBranchId(user.branchId);
  }, [isEdit, isAdmin, branchId, user?.branchId]);
  const [issueDate, setIssueDate] = useState(today());
  const [validDays, setValidDays] = useState('30');
  const [status, setStatus] = useState<QuotationStatus>('DRAFT');
  // Off until ticked, whatever the customer is set to: the shop mostly quotes without VAT.
  const [chargeVat, setChargeVat] = useState(false);
  const [vatMode, setVatMode] = useState<'EXCLUSIVE' | 'INCLUSIVE'>('EXCLUSIVE');
  /** Chosen by hand, so picking another customer no longer changes it. */
  const [vatModeChosen, setVatModeChosen] = useState(false);
  const [priceTier, setPriceTier] = useState('SCHOOL');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const carried = (here.state as Carried | null) ?? {};
  const [error, setError] = useState<string | null>(carried.error ?? null);
  /** Saved with the button under the items: the outcome is shown there too, not only at the top of the page. */
  const [footSave, setFootSave] = useState<'asked' | 'saved' | null>(null);
  useEffect(() => {
    if (footSave !== 'saved') return;
    const t = window.setTimeout(() => setFootSave(null), 6000);
    return () => window.clearTimeout(t);
  }, [footSave]);
  const [notice, setNotice] = useState<string | null>(carried.notice ?? null);
  /**
   * A product picked again is added to its existing line: that line glows for a moment and is
   * scrolled to, with a note under it, so the picker that vanished doesn't look like nothing happened.
   */
  const [merged, setMerged] = useState<{
    uid: number;
    text: string;
    glow: boolean;
    /** It went onto a line by the pack: how many, so they can be moved to a line of single pieces. */
    byPack?: number;
  } | null>(null);
  useEffect(() => {
    if (!merged) return;
    if (merged.glow) document.querySelector(`[data-line="${merged.uid}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // The glow fades after 2 s; the note stays a little longer, then goes.
    // One that offers a choice stays until it is answered or the lines change.
    if (!merged.glow && merged.byPack) return;
    const t = window.setTimeout(() => setMerged((m) => (m !== merged ? m : m.glow ? { ...m, glow: false } : null)), merged.glow ? 2000 : 6000);
    return () => window.clearTimeout(t);
  }, [merged]);
  const [pendingShare, setPendingShare] = useState<PendingShare | null>(carried.pendingShare ?? null);
  const [saving, setSaving] = useState(false);
  /** Set by the first save attempt: from then on missing fields are marked too, and clear as they are filled. */
  const [attempted, setAttempted] = useState(false);
  const shareable = useMemo(() => canShareFiles(), []);

  // Prices (and stock levels, for information) come from the quoting branch.
  // An admin's new document shows no branch's stock until a branch is chosen.
  const stockBranch = branchId ?? (isAdmin && !isEdit ? null : user?.branchId ?? null);
  /** A new document picks its items only once its branch is set, so lines get that branch's prices. */
  const needsBranch = !isEdit && branchId == null;
  const { data: shelf } = useApi<Stock[]>(stockBranch != null ? `/api/stock/branch/${stockBranch}` : null, [stockBranch]);
  const { data: catalogueBooks } = useApi<Book[]>(stockBranch == null ? '/api/books' : null, [stockBranch]);
  const shelfByBook = useMemo(() => new Map((shelf ?? []).map((s) => [s.bookId, s])), [shelf]);

  const customer = useMemo(() => customers?.find((c) => c.id === customerId) ?? null, [customers, customerId]);

  useEffect(() => {
    if (!quotation) return;
    setCustomerId(quotation.customerId);
    setBranchId(quotation.branchId);
    setIssueDate(quotation.issueDate.slice(0, 10));
    setValidDays(String(quotation.validDays));
    setStatus(quotation.status);
    setChargeVat(quotation.chargeVat);
    setVatMode(quotation.vatMode);
    setPriceTier(quotation.priceTier);
    setNotes(quotation.notes ?? '');
    setLines(
      (quotation.items ?? []).map((i) => ({
        uid: nextUid(),
        free: i.bookId == null,
        bookId: i.bookId,
        description: i.description,
        unit: i.unit,
        packSize: i.packSize ?? 1,
        quantity: String(num(i.quantity)),
        unitPrice: String(num(i.unitPrice)),
        // Lines saved without VAT hold 0%, which says nothing about the product's rate.
        vatRate: quotation.chargeVat ? String(num(i.vatRate)) : null,
      })),
    );
  }, [quotation]);

  // A new quotation takes how the customer's prices are quoted (VAT on top, or included).
  useEffect(() => {
    if (!isEdit && customer && !vatModeChosen) setVatMode(customer.vatMode);
  }, [customer, isEdit, vatModeChosen]);

  const setLine = (i: number, patch: Partial<Line>) => setLines((p) => p.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  /** A product as this branch sells it, or from the catalogue when no branch is chosen. */
  const rowOf = (bookId: number | null): Stock | undefined => {
    if (bookId == null) return undefined;
    const b = shelfByBook.get(bookId) ? undefined : catalogueBooks?.find((x) => x.id === bookId);
    return shelfByBook.get(bookId) ?? (b ? ({ bookId: b.id, quantity: 0, price: null, book: b } as unknown as Stock) : undefined);
  };

  /**
   * A line's VAT %: its own, else the product's; 16 for free text. Blank while the product is not
   * loaded (or is archived): it must be known or typed before saving, never guessed at 16.
   */
  const rateOf = (l: Line): string => {
    if (l.vatRate != null) return l.vatRate;
    if (l.bookId == null) return '16';
    const rate = rowOf(l.bookId)?.book.vatRate;
    return rate == null ? '' : String(num(rate));
  };

  /** Changing the unit brings its pack size and price, when the product is sold by it. */
  const chooseUnit = (i: number, unit: string) => {
    const s = rowOf(lines[i].bookId);
    const pack = packOf(s?.book, unit);
    const priced = s && (pack || lines[i].packSize > 1 || packOf(s.book, lines[i].unit));
    setMerged(null);
    // Now sold the same way, at the same price, as another line of this product: the two become one.
    const next: Line = { ...lines[i], unit, packSize: pack?.size ?? 1, ...(priced ? { unitPrice: String(unitPriceOf(s, priceTier, unit)) } : {}) };
    const other = s && lines[i].unit !== unit ? lines.findIndex((l, j) => j !== i && l.bookId === s.bookId && sameTerms(l, next)) : -1;
    if (s && other >= 0) {
      const newQty = r2(num(lines[other].quantity) + num(next.quantity));
      setLines((p) => p.map((l, idx) => (idx === other ? { ...l, quantity: String(newQty) } : l)).filter((_, idx) => idx !== i));
      setMerged({ uid: lines[other].uid, text: `${s.book.title} was already on this quotation by the ${unit}, so the two lines were joined (${num(next.quantity)} more): quantity is now ${newQty}.`, glow: true });
      return;
    }
    setLine(i, { unit, packSize: pack?.size ?? 1, ...(priced ? { unitPrice: String(unitPriceOf(s, priceTier, unit)) } : {}) });
  };

  /** Just added to a line by the pack, but single pieces were meant: take them off it and give them their own line. */
  const moveToPieces = () => {
    const at = lines.findIndex((l) => l.uid === merged?.uid);
    const s = rowOf(lines[at]?.bookId ?? null);
    const n = merged?.byPack;
    setMerged(null);
    if (!s || !n) return;
    const b = s.book;
    const loose: Line = { ...blankLine(), bookId: b.id, description: b.title, unit: b.unit || 'Piece', packSize: 1, quantity: String(n), unitPrice: String(unitPriceOf(s, priceTier, null)), vatRate: null };
    setLines((p) => p.flatMap((l, idx) => (idx === at ? [{ ...l, quantity: String(r2(num(l.quantity) - n)) }, loose] : [l])));
  };

  /** Picking a product fills its description, unit and price; picking one already listed adds to that line. */
  const chooseBook = (i: number, value: string) => {
    if (value === FREE_TEXT) return setLine(i, { bookId: null, free: true, description: '', vatRate: null });
    if (!value) return setLine(i, { bookId: null, free: false, description: '' });
    const s = rowOf(Number(value));
    if (!s) return;
    const b = s.book;
    // A line of single pieces comes first; on a line by the pack it adds packs, and offers pieces instead.
    const on = (want: (l: Line) => boolean) => lines.findIndex((l, j) => j !== i && l.bookId === b.id && want(l));
    const other = on((l) => l.packSize === 1) >= 0 ? on((l) => l.packSize === 1) : on(() => true);
    if (other >= 0) {
      const add = Math.max(1, num(lines[i].quantity) || 1);
      const newQty = r2(num(lines[other].quantity) + add);
      setLines((p) => p.map((l, idx) => (idx === other ? { ...l, quantity: String(newQty) } : l)).filter((_, idx) => idx !== i));
      setNotice(null);
      const by = lines[other].packSize > 1 ? `${lines[other].unit} of ${lines[other].packSize}` : null;
      setMerged({
        uid: lines[other].uid,
        text: by
          ? `${b.title} is already on this quotation by the ${by}, so ${add} more ${lines[other].unit} (${r2(add * lines[other].packSize)} ${b.unit || 'Piece'}) went on this line: quantity is now ${newQty}.`
          : `${b.title} is already on this quotation, so it was added to this line: quantity is now ${newQty}.`,
        glow: true,
        byPack: by ? add : undefined,
      });
      return;
    }
    setNotice(null);
    setMerged(null);
    setLine(i, { bookId: b.id, free: false, description: b.title, unit: b.unit || 'Piece', packSize: 1, unitPrice: String(unitPriceOf(s, priceTier, null)), vatRate: null });
  };

  /** Products on more than one line at the same price and unit, which can become one line. */
  const sameTerms = (a: Line, b: Line) => num(a.unitPrice) === num(b.unitPrice) && a.unit === b.unit && a.packSize === b.packSize && (!chargeVat || num(rateOf(a)) === num(rateOf(b)));
  const groups = (() => {
    const byBook = new Map<number, number[]>();
    lines.forEach((l, idx) => l.bookId != null && byBook.set(l.bookId, [...(byBook.get(l.bookId) ?? []), idx]));
    return [...byBook.values()].filter((g) => g.length > 1).map((g) => ({
      keep: g[0],
      merge: g.slice(1).filter((idx) => sameTerms(lines[idx], lines[g[0]])),
      differs: g.slice(1).some((idx) => !sameTerms(lines[idx], lines[g[0]])),
      name: lines[g[0]].description,
      count: g.length,
    }));
  })();
  const mergeable = groups.filter((g) => g.merge.length > 0);
  const differing = groups.filter((g) => g.differs);
  const combineDuplicates = () => {
    const drop = new Set(mergeable.flatMap((g) => g.merge));
    const extra = new Map(mergeable.map((g) => [g.keep, g.merge.reduce((t, idx) => t + num(lines[idx].quantity), 0)]));
    setLines((p) => p.map((l, idx) => (extra.has(idx) ? { ...l, quantity: String(r2(num(l.quantity) + extra.get(idx)!)) } : l)).filter((_, idx) => !drop.has(idx)));
    setNotice(`Combined ${drop.size} duplicate line${drop.size === 1 ? '' : 's'}. Save to keep the change.`);
  };

  // Rounded line by line, as the server does, so the total shown is the total saved.
  const computed = (() => {
    let net = 0;
    let vat = 0;
    for (const l of lines) {
      const rate = chargeVat ? num(rateOf(l)) : 0;
      const raw = r2(num(l.quantity) * num(l.unitPrice));
      const lineNet = rate > 0 && vatMode === 'INCLUSIVE' ? r2(raw / (1 + rate / 100)) : raw;
      net += lineNet;
      vat += rate === 0 ? 0 : vatMode === 'INCLUSIVE' ? r2(raw - lineNet) : r2(lineNet * (rate / 100));
    }
    return { net, vat, total: net + vat };
  })();

  const payload = (nextStatus: QuotationStatus) => ({
    customerId,
    branchId,
    priceTier,
    status: nextStatus,
    chargeVat,
    vatMode,
    issueDate,
    validDays: Math.min(365, Math.max(1, Math.round(num(validDays)) || 30)),
    notes: notes.trim() || null,
    items: lines
      .filter((l) => l.description.trim() && num(l.quantity) > 0)
      .map((l) => ({
        bookId: l.bookId,
        description: l.description.trim(),
        unit: l.unit,
        packSize: l.packSize,
        quantity: num(l.quantity),
        unitPrice: num(l.unitPrice),
        vatRate: chargeVat ? num(rateOf(l)) : 0,
      })),
  });

  /**
   * Problems shown under each field. Values that are plainly wrong (a negative price, a
   * validity outside 1–365 days) show at once; missing ones only after a save attempt.
   */
  const validate = (strict: boolean) => {
    const isNum = (v: string) => v.trim() !== '' && Number.isFinite(Number(v));
    const days = Number(validDays);
    const fields: Record<'customer' | 'branch' | 'issueDate' | 'validDays', string | null> = {
      customer: strict && !customerId ? 'Choose the customer the quotation is for.' : null,
      branch: strict && !isEdit && branchId == null ? 'Choose the branch this quotation is from.' : null,
      issueDate: strict && (!issueDate || Number.isNaN(Date.parse(issueDate))) ? 'Enter the quotation date.' : null,
      validDays: (!isNum(validDays) ? strict : !Number.isInteger(days) || days < 1 || days > 365) ? 'A whole number from 1 to 365.' : null,
    };
    const anyDescribed = lines.some((l) => l.description.trim());
    const items = lines.map((l, i) => {
      const e: { description?: string; quantity?: string; unitPrice?: string; vatRate?: string } = {};
      if (!l.description.trim()) {
        // A blank line is left out when saving, unless there is nothing else on the quotation.
        if (strict && !anyDescribed && i === 0) e.description = 'Pick a product or type a description.';
        return e;
      }
      if (!isNum(l.quantity) ? strict : num(l.quantity) <= 0) e.quantity = 'More than 0';
      if (!isNum(l.unitPrice) ? strict : num(l.unitPrice) < 0) e.unitPrice = '0 or more';
      const rate = rateOf(l);
      if (chargeVat && (!isNum(rate) ? strict : num(rate) < 0 || num(rate) > 100)) e.vatRate = '0 to 100';
      return e;
    });
    const any = Object.values(fields).some(Boolean) || items.some((e) => Object.keys(e).length > 0);
    return { fields, items, any };
  };
  const shown = readOnly ? null : validate(attempted);

  /** Save what is on screen; returns the saved quotation, or null (with the reason shown). */
  const persist = async (nextStatus: QuotationStatus): Promise<Quotation | null> => {
    setError(null);
    setAttempted(true);
    if (validate(true).any) {
      // Bring the first marked field into view once it has rendered.
      window.setTimeout(() => document.querySelector('[data-invalid]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
      return null;
    }
    if (!customerId) {
      setError('Choose the customer the quotation is for.');
      return null;
    }
    if (!isEdit && branchId == null) {
      setError('Choose the branch this quotation is from.');
      return null;
    }
    const body = payload(nextStatus);
    if (body.items.length === 0) {
      setError('Add at least one item with a description and quantity.');
      return null;
    }
    try {
      const saved = isEdit
        ? await api.patch<Quotation>(`/api/quotations/${quotation?.id ?? id}`, body)
        : await api.post<Quotation>('/api/quotations', body);
      setStatus(saved.status);
      setAttempted(false);
      return saved;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the quotation.');
      return null;
    }
  };

  const save = async (fromFoot = false) => {
    setFootSave(fromFoot ? 'asked' : null);
    setNotice(null);
    setSaving(true);
    const saved = await persist(status);
    setSaving(false);
    if (!saved) return;
    if (fromFoot) setFootSave('saved');
    afterSave(saved, {});
  };

  /** Where to go after a save: a new quotation moves to its own page, carrying any message. */
  const afterSave = (saved: Quotation, carry: Carried) => {
    if (isEdit) refresh();
    else navigate(quotationPath(saved), { replace: true, state: carry });
  };

  /** Save, then download the PDF (or share it on a phone). Handing it over marks a draft as sent. */
  const send = async (mode: 'download' | 'share') => {
    setFootSave(null);
    setNotice(null);
    setPendingShare(null);
    setSaving(true);
    const saved = await persist(status === 'DRAFT' ? 'SENT' : status);
    if (!saved) return setSaving(false);
    const carry: Carried = {};
    try {
      const { blob, fileName } = await buildQuotation(quotationInput(saved, user?.name));
      const share = { title: `Quotation ${saved.number}`, text: `Quotation ${saved.number} from Booklab Bookshop for ${saved.customer?.name ?? ''}.` };
      const outcome: PdfOutcome = await deliverPdf(blob, fileName, mode === 'share' ? share : undefined);
      // The phone wants a fresh tap to share: keep the PDF and offer one.
      if (outcome === 'blocked') carry.pendingShare = { blob, fileName, ...share };
    } catch {
      carry.error = 'The quotation was saved, but its PDF could not be made. Try again.';
    } finally {
      setSaving(false);
    }
    if (carry.error) setError(carry.error);
    if (carry.pendingShare) setPendingShare(carry.pendingShare);
    afterSave(saved, carry);
  };

  /** Save any edits, then make a draft invoice from this quotation at its quoted prices and open it. */
  const [invoicing, setInvoicing] = useState(false);
  const makeInvoice = async () => {
    if (!quotation) return;
    setNotice(null);
    setError(null);
    setInvoicing(true);
    try {
      const saved = readOnly ? quotation : await persist(status);
      if (!saved) return;
      const res = await api.post<{ invoice: { id: number; ref?: string | null; number: string }; existing: boolean; changed: string[] }>(
        `/api/invoices/from-quotation/${saved.ref ?? saved.id}`,
      );
      navigate(invoicePath(res.invoice), { state: res.existing ? {} : { fromQuotation: saved.number, changed: res.changed } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not make the invoice.');
    } finally {
      setInvoicing(false);
    }
  };
  const madeInvoice = quotation?.invoices?.[0];

  const shareNow = async () => {
    if (!pendingShare) return;
    const { blob, fileName, title, text } = pendingShare;
    const outcome = await deliverPdf(blob, fileName, { title, text });
    if (outcome !== 'blocked') setPendingShare(null);
  };

  /** For someone who may only look: the saved quotation's PDF, without saving anything. */
  const downloadSaved = async () => {
    if (!quotation) return;
    setError(null);
    try {
      const { blob, fileName } = await buildQuotation(quotationInput(quotation, user?.name));
      await deliverPdf(blob, fileName);
    } catch {
      setError('Could not make the quotation PDF. Try again.');
    }
  };

  if (isEdit && loading) return <Loading />;
  if (isEdit && !loading && !quotation) return <Alert tone="red">Quotation not found.</Alert>;

  const customerOptions = [
    { value: '', label: 'Select a customer…' },
    ...(customers ?? []).map((c) => ({ value: String(c.id), label: c.name })),
  ];
  const qtyListed = new Map<number, number>();
  for (const l of lines) if (l.bookId != null) qtyListed.set(l.bookId, r2((qtyListed.get(l.bookId) ?? 0) + num(l.quantity) * l.packSize));
  const listed = (bookId: number) => (qtyListed.has(bookId) ? ` · on this quotation (qty ${qtyListed.get(bookId)})` : '');
  const bookOptions = [
    { value: FREE_TEXT, label: 'Free text — type your own description (a service, delivery…)' },
    ...(stockBranch == null
      ? [...(catalogueBooks ?? [])]
          .sort((a, b) => a.title.localeCompare(b.title))
          .map((b) => ({ value: String(b.id), label: `${b.title} — ${b.sku}${listed(b.id)}` }))
      : [...(shelf ?? [])]
          .sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0) || a.book.title.localeCompare(b.book.title))
          .map((s) => ({
            value: String(s.bookId),
            last: s.quantity <= 0,
            label: `${s.book.title} — ${s.book.sku} · ${s.quantity > 0 ? `${s.quantity} in stock` : 'out of stock'}${listed(s.bookId)}`,
          }))),
  ];
  return (
    <div className="space-y-5">
      <PageHeader
        title={isEdit ? `Quotation ${quotation?.number ?? ''}` : 'New quotation'}
        subtitle={isEdit ? QUOTATION_STATUS_LABEL[status].toLowerCase() : 'Offer a school or customer prices before they order.'}
        right={
          <>
            <Button variant="outline" onClick={() => navigate('/quotations')}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            {isEdit && quotation && !isCopy(quotation) && (madeInvoice ? (
              <Button variant="outline" onClick={() => navigate(invoicePath(madeInvoice))} title="The invoice made from this quotation">
                <FileText className="h-4 w-4" /> Open invoice {madeInvoice.number}
              </Button>
            ) : can('invoice.create') && status !== 'DECLINED' && quotation.status !== 'DECLINED' ? (
              <Button variant={readOnly ? 'primary' : 'outline'} onClick={makeInvoice} loading={invoicing} disabled={saving} title="Save, then make a draft invoice with these items at the quoted prices">
                <FileText className="h-4 w-4" /> Make invoice
              </Button>
            ) : null)}
            {readOnly && quotation && (
              <Button variant="outline" onClick={downloadSaved}>
                <Download className="h-4 w-4" /> Download PDF
              </Button>
            )}
            {!readOnly && (
              <>
                <Button variant="outline" onClick={() => send('download')} loading={saving} title="Save, then download the quotation PDF">
                  <Download className="h-4 w-4" /> Download PDF
                </Button>
                {shareable && (
                  <Button variant="outline" onClick={() => send('share')} loading={saving} title="Save, then send the PDF by WhatsApp, email…">
                    <Send className="h-4 w-4" /> Send
                  </Button>
                )}
                <Button onClick={() => save()} loading={saving}>
                  <Save className="h-4 w-4" /> {isEdit ? 'Save changes' : 'Create quotation'}
                </Button>
              </>
            )}
          </>
        }
      />

      {error && <Alert tone="red">{error}</Alert>}
      {attempted && shown?.any && <Alert tone="red">Some details need attention. They are marked in red below.</Alert>}
      {notice && <Alert tone="blue">{notice}</Alert>}
      {fromRequest && quotation?.status === 'DRAFT' && (
        <Alert tone={fromRequest.unpriced.length ? 'amber' : 'blue'}>
          Made from website request {fromRequest.number}. Check the items and prices, add anything from the typed list in the notes,
          then send it to the school.
          {fromRequest.unpriced.length > 0 && <> These items have no price yet and came in at 0: {fromRequest.unpriced.join('; ')}.</>}
        </Alert>
      )}
      {isCopy(quotation) && <Alert tone="blue">{COPY_NOTE}</Alert>}
      {pendingShare && (
        <Alert tone="blue">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>The quotation is saved and ready. Tap Share now to send it by WhatsApp, email or another app.</span>
            <Button size="sm" onClick={shareNow}>
              <Send className="h-4 w-4" /> Share now
            </Button>
          </div>
        </Alert>
      )}
      {!readOnly && mergeable.length > 0 && (
        <Alert tone="amber">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              <b>The same product is on more than one line:</b> {mergeable.map((g) => `${g.name} (${g.count} lines)`).join('; ')}.
              Combine them into one line each, with the quantities added up.
            </span>
            <Button size="sm" onClick={combineDuplicates}>
              Combine duplicates
            </Button>
          </div>
        </Alert>
      )}
      {!readOnly && differing.length > 0 && (
        <Alert tone="amber">
          <b>Check these repeated products:</b> {differing.map((g) => g.name).join('; ')}: they are on more than one line at a different
          price or unit, so they are not combined automatically.
        </Alert>
      )}

      <Card className="p-4 space-y-4">
        <SectionTitle>Details</SectionTitle>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-2">
            <FormField label="Customer *" error={shown?.fields.customer}>
              <Select2 value={customerId == null ? '' : String(customerId)} onChange={(v) => setCustomerId(v ? Number(v) : null)} options={customerOptions} disabled={readOnly} />
            </FormField>
          </div>
          <FormField label={isEdit ? 'Branch' : 'Branch *'} error={shown?.fields.branch}>
            <BranchSelect value={branchId} onChange={setBranchId} disabled={readOnly} />
          </FormField>
          <FormField label="Price tier">
            <Select2
              value={priceTier}
              onChange={setPriceTier}
              options={[
                { value: 'SCHOOL', label: 'School price' },
                { value: 'WHOLESALE', label: 'Wholesale price' },
                { value: 'RETAIL', label: 'Retail price' },
              ]}
              searchable={false}
              disabled={readOnly}
            />
          </FormField>
          <FormField label="Quotation date" error={shown?.fields.issueDate}>
            <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={readOnly} />
          </FormField>
          <FormField label="Valid for (days)" error={shown?.fields.validDays}>
            <Input type="number" min="1" max="365" step="1" value={validDays} onChange={(e) => setValidDays(e.target.value)} className="font-mono" disabled={readOnly} />
          </FormField>
          <FormField label="Status">
            <Select2
              value={status}
              onChange={(v) => setStatus(v as QuotationStatus)}
              options={(Object.keys(QUOTATION_STATUS_LABEL) as QuotationStatus[]).map((s) => ({ value: s, label: QUOTATION_STATUS_LABEL[s] }))}
              searchable={false}
              disabled={readOnly}
            />
          </FormField>
        </div>
      </Card>

      <Card className="p-4 space-y-4">
        <SectionTitle>VAT</SectionTitle>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
          <label className="flex items-start gap-2 text-sm text-foreground">
            <input type="checkbox" checked={chargeVat} onChange={(e) => setChargeVat(e.target.checked)} disabled={readOnly} className="h-4 w-4 mt-0.5 rounded border-border" />
            <span>
              Charge VAT on this quotation
              <span className="block text-xs text-muted-foreground">
                {customer ? `${customer.name} is set to ${customer.chargeVat ? 'charge' : 'not charge'} VAT. ` : ''}Off unless you tick it.
              </span>
            </span>
          </label>
          <FormField label="Prices are">
            <Select2
              value={vatMode}
              onChange={(v) => {
                setVatModeChosen(true);
                setVatMode(v as 'EXCLUSIVE' | 'INCLUSIVE');
              }}
              options={[
                { value: 'EXCLUSIVE', label: 'Exclusive of VAT (add on top)' },
                { value: 'INCLUSIVE', label: 'Inclusive of VAT' },
              ]}
              searchable={false}
              disabled={readOnly || !chargeVat}
            />
          </FormField>
          <div className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-2">
            The rate is per item, so zero-rated goods such as printed books can sit on the same quotation as
            standard-rated stationery. Set an item&apos;s VAT to 0 to exempt just that line.
          </div>
        </div>
      </Card>

      {needsBranch ? (
        <Card className="p-4">
          <Alert tone="blue">Choose the branch first. Items are priced from that branch&apos;s stock.</Alert>
        </Card>
      ) : (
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
            Items
          </SectionTitle>

          <div className="space-y-2">
            {lines.map((l, i) => {
              const le = shown?.items[i] ?? {};
              const glow = merged?.uid === l.uid && merged.glow;
              return (
              <div
                key={l.uid}
                data-line={l.uid}
                className={`grid grid-cols-12 gap-2 items-start rounded-lg border p-2.5 transition-[background-color,border-color,box-shadow] duration-700 ${glow ? 'border-primary bg-primary/10 ring-2 ring-primary/60' : 'border-border'}`}
              >
                <div className={`col-span-12 ${chargeVat ? 'lg:col-span-4 xl:col-span-5' : 'lg:col-span-5 xl:col-span-6'}`}>
                  <FormField label={i === 0 ? 'Item description' : ''} error={le.description}>
                    {l.bookId == null && l.free ? (
                      <div className="flex items-center gap-2">
                        <Input
                          value={l.description}
                          onChange={(e) => setLine(i, { description: e.target.value })}
                          placeholder="Type the item description, e.g. Delivery charge"
                          aria-label={`Item description, line ${i + 1}`}
                          className="flex-1"
                          autoFocus={!l.description}
                          disabled={readOnly}
                        />
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => {
                              if (l.description.trim() && !window.confirm(`Replace "${l.description.trim()}" with a product from the list?`)) return;
                              setLine(i, { free: false, description: '' });
                            }}
                            className="whitespace-nowrap text-xs font-medium text-primary hover:underline"
                          >
                            Pick a product
                          </button>
                        )}
                      </div>
                    ) : (
                      <Select2
                        value={l.bookId == null ? '' : String(l.bookId)}
                        onChange={(v) => chooseBook(i, v)}
                        options={bookOptions}
                        placeholder="Search for a product…"
                        ariaLabel={`Product, line ${i + 1}`}
                        displayLabel={l.bookId != null && l.description ? l.description : undefined}
                        wrap
                        disabled={readOnly}
                      />
                    )}
                  </FormField>
                </div>
                <div className="col-span-4 lg:col-span-1">
                  <FormField label={i === 0 ? 'Qty' : ''} error={le.quantity}>
                    <Input type="number" min="0" step="0.01" value={l.quantity} onChange={(e) => { if (merged?.uid === l.uid) setMerged(null); setLine(i, { quantity: e.target.value }); }} className="font-mono" disabled={readOnly} aria-label={`Quantity, line ${i + 1}`} />
                  </FormField>
                </div>
                <div className="col-span-4 lg:col-span-2">
                  <FormField label={i === 0 ? 'Unit' : ''}>
                    <Select2 value={l.unit} onChange={(v) => chooseUnit(i, v)} options={lineUnitOptions(rowOf(l.bookId)?.book, units.options(l.unit))} searchable={false} disabled={readOnly} ariaLabel={`Unit, line ${i + 1}`} />
                  </FormField>
                  {l.bookId != null && (
                    <LinePackNote book={rowOf(l.bookId)?.book} unit={l.unit} size={l.packSize} quantity={l.quantity} locked={readOnly} onUseCurrent={() => chooseUnit(i, l.unit)} />
                  )}
                </div>
                <div className="col-span-4 lg:col-span-1">
                  <FormField label={i === 0 ? 'Unit price' : ''} error={le.unitPrice}>
                    <Input type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} className="font-mono" disabled={readOnly} aria-label={`Unit price, line ${i + 1}`} />
                  </FormField>
                </div>
                {chargeVat && (
                  <div className="col-span-4 lg:col-span-1">
                    <FormField label={i === 0 ? 'VAT %' : ''} error={le.vatRate}>
                      <Input type="number" min="0" max="100" step="0.5" value={rateOf(l)} onChange={(e) => setLine(i, { vatRate: e.target.value })} className="font-mono" disabled={readOnly} aria-label={`VAT %, line ${i + 1}`} />
                    </FormField>
                  </div>
                )}
                {/* Same label + input-height box as the fields, so these line up with the inputs. */}
                <div className="col-span-8 lg:col-span-3 xl:col-span-2 flex items-start gap-2">
                <div className="flex-1 min-w-0 text-right">
                  <FormField label={i === 0 ? 'Total' : ''}>
                    <div className="h-[38px] flex items-center justify-end leading-tight font-mono text-sm font-semibold">{money(num(l.quantity) * num(l.unitPrice))}</div>
                  </FormField>
                </div>
                <div className="w-8 shrink-0">
                  <FormField label={i === 0 ? '\u00a0' : ''}>
                  <div className="h-[38px] flex items-center justify-end">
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
                  </FormField>
                </div>
                </div>
                {merged?.uid === l.uid && (
                  <div role="status" className="col-span-12 text-xs font-medium text-primary">
                    {merged.text}
                    {merged.byPack && (
                      <button type="button" onClick={moveToPieces} className="ml-2 rounded-md border border-primary px-2 py-1 font-semibold hover:bg-primary hover:text-primary-foreground">
                        No, put {merged.byPack} {rowOf(l.bookId)?.book.unit || 'Piece'} on a separate line
                      </button>
                    )}
                  </div>
                )}
              </div>
              );
            })}
          </div>

          {/* Also at the foot of the list, so a long quotation needs no scrolling back up. */}
          {!readOnly && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button size="sm" variant="outline" onClick={() => setLines((p) => [...p, blankLine()])}>
                  <Plus className="h-3.5 w-3.5" /> Add line
                </Button>
                <div className="flex items-center gap-3">
                  {footSave === 'saved' && <span role="status" className="text-sm font-medium text-[#1a7a4a]">Saved</span>}
                  <Button size="sm" onClick={() => save(true)} loading={saving}>
                    <Save className="h-3.5 w-3.5" /> {isEdit ? 'Save changes' : 'Create quotation'}
                  </Button>
                </div>
              </div>
              {footSave === 'asked' && error && <Alert tone="red">{error}</Alert>}
            </div>
          )}

          <div className="flex justify-end">
            <div className="w-full sm:w-72 space-y-1 border-t border-border pt-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal (net)</span>
                <span className="font-mono">{money(computed.net)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">VAT</span>
                <span className="font-mono">{chargeVat ? money(computed.vat) : 'Not charged'}</span>
              </div>
              <div className="flex justify-between text-base font-semibold border-t border-border pt-2">
                <span>Total</span>
                <span className="font-mono">{money(computed.total)}</span>
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card className="p-4 space-y-4">
        <SectionTitle>Notes</SectionTitle>
        <FormField label="For the shop's records (not printed on the quotation)">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Who asked, follow-up date…" disabled={readOnly} />
        </FormField>
      </Card>
    </div>
  );
}
