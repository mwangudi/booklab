import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Plus, Receipt, Save, Trash2, Truck, Wallet } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { COPY_NOTE, isCopy, saleNo } from '../../lib/laptop';
import { useApi } from '../../lib/useApi';
import { useLocation } from 'react-router-dom';
import { useCan } from '../../lib/permissions';
import { useAuth } from '../../lib/auth';
import { dateShort, money, num, today } from '../../lib/format';
import { titleCase } from '../../lib/categories';
import { useUnits } from '../../lib/units';
import { printDeliveryNote, printInvoice } from '../../lib/documents';
import type { Book, Customer, Invoice, Stock } from '../../types';
import { BranchSelect, useBranches } from '../../components/BranchSelect';
import { Alert, Button, Card, FormField, Input, Loading, Modal, PageHeader, Pill, SectionTitle, Textarea } from '../../components/ui';
import { Select2 } from '../../components/Select2';
import { LinePackNote } from '../../components/LinePackNote';
import { lineUnitOptions, packOf, unitPriceOf } from '../../lib/packs';
import { invoicePath } from '../../lib/invoiceLink';
import { quotationPath } from '../../lib/quotationLink';
import { RecordPaymentModal, type PayableInvoice } from '../../components/RecordPaymentModal';

interface Line {
  /** Kept on screen only: a stable key, so removing a line doesn't hand its picker to the next. */
  uid: number;
  /** The saved line this is; absent on a line added since the last save. */
  id?: number;
  /** Units of this line that have already left the shelf. */
  delivered: number;
  /** A free-text line (a service, a delivery charge) rather than a catalogue product. */
  free?: boolean;
  bookId: number | null;
  description: string;
  unit: string;
  /** Pieces of the product in one of `unit`: 12 for a dozen, 1 when the unit is not a pack of it. */
  packSize: number;
  quantity: string;
  unitPrice: string;
  vatRate: string;
}

/** The picker's "type your own" choice. */
const FREE_TEXT = '__free__';

/** Quantities to 2 decimals, so adding 0.1 + 0.2 shows 0.3. */
const r2q = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

let lastUid = 0;
const nextUid = () => ++lastUid;
const blankLine = (): Line => ({ uid: nextUid(), delivered: 0, bookId: null, description: '', unit: 'Piece', packSize: 1, quantity: '1', unitPrice: '0', vatRate: '16' });

export default function InvoiceEditorPage() {
  const units = useUnits();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id && id !== 'new';
  const navigate = useNavigate();
  // Set when this draft was just made from a website request.
  const carriedState = useLocation().state as { unpriced?: string[]; fromQuotation?: string; changed?: string[] } | null;
  const unpriced = carriedState?.unpriced ?? [];
  // Set when this invoice was just made from a quotation (Make invoice).
  const fromQuotation = carriedState?.fromQuotation ?? null;
  const changedSinceQuote = carriedState?.changed ?? [];
  const can = useCan();

  const { data: invoice, loading, refresh } = useApi<Invoice>(isEdit ? `/api/invoices/${id}` : null, [id]);
  // An old link (/invoices/4) or a lower-case code moves to the invoice's own address.
  const here = useLocation();
  useEffect(() => {
    if (invoice?.ref && id !== invoice.ref) navigate(invoicePath(invoice), { replace: true, state: here.state });
  }, [invoice, id, navigate, here.state]);
  const { data: customers } = useApi<Customer[]>('/api/invoices/customers');
  const { user, isAdmin } = useAuth();

  const [customerId, setCustomerId] = useState<number | null>(null);
  const [branchId, setBranchId] = useState<number | null>(null);

  // A cashier's new invoice is raised from their own branch (their only choice). An admin
  // starts with an empty box and must choose; there is no "all branches" option.
  useEffect(() => {
    if (!isEdit && !isAdmin && branchId == null && user?.branchId != null) setBranchId(user.branchId);
  }, [isEdit, isAdmin, branchId, user?.branchId]);
  const [issueDate, setIssueDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [chargeVat, setChargeVat] = useState(true);
  const [vatMode, setVatMode] = useState<'EXCLUSIVE' | 'INCLUSIVE'>('EXCLUSIVE');
  const [priceTier, setPriceTier] = useState('SCHOOL');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);
  /** Saved with the button under the items: the outcome is shown there too, not only at the top of the page. */
  const [footSave, setFootSave] = useState<'asked' | 'saved' | null>(null);
  useEffect(() => {
    if (footSave !== 'saved') return;
    const t = window.setTimeout(() => setFootSave(null), 6000);
    return () => window.clearTimeout(t);
  }, [footSave]);
  /** Set by the first save attempt: from then on missing fields are marked too, and clear as they are filled. */
  const [attempted, setAttempted] = useState(false);
  /** Told when duplicate lines were combined. */
  const [lineNotice, setLineNotice] = useState<string | null>(null);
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
  const [saving, setSaving] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [paying, setPaying] = useState<PayableInvoice | null>(null);
  const [received, setReceived] = useState({ receivedBy: '', receivedIdNo: '', receivedDesignation: '' });

  // Items are picked from what the invoicing branch has on its shelf.
  // An admin's new document shows no branch's stock until a branch is chosen.
  const stockBranch = branchId ?? (isAdmin && !isEdit ? null : user?.branchId ?? null);
  /** A new document picks its items only once its branch is set, so lines get that branch's prices. */
  const needsBranch = !isEdit && branchId == null;
  const { data: shelf, refresh: refreshShelf } = useApi<Stock[]>(stockBranch != null ? `/api/stock/branch/${stockBranch}` : null, [stockBranch]);
  // With no branch (head office) there is no shelf to read, but every product can still be invoiced.
  const { data: catalogueBooks } = useApi<Book[]>(stockBranch == null ? '/api/books' : null, [stockBranch]);
  const shelfByBook = useMemo(() => new Map((shelf ?? []).map((s) => [s.bookId, s])), [shelf]);
  const { data: branches } = useBranches();
  const branchName = branches?.find((b) => b.id === stockBranch)?.name ?? 'this branch';

  const customer = useMemo(() => customers?.find((c) => c.id === customerId) ?? null, [customers, customerId]);
  // A delivered invoice stays open until it is paid: customers keep collecting against
  // it, and whatever is added leaves the shelf when it is saved.
  const delivered = invoice?.status === 'DELIVERED';
  // The number carries the year of the invoice date (an old invoice keyed in now is INV-2025-…).
  const dateYear = /^\d{4}-/.test(issueDate) ? issueDate.slice(0, 4) : null;
  const numberYearHint = !dateYear
    ? undefined
    : !isEdit
      ? dateYear !== String(new Date().getFullYear())
        ? `It will be numbered in the ${dateYear} series (INV-${dateYear}-…).`
        : undefined
      : invoice?.status === 'DRAFT' && invoice.number && !invoice.number.startsWith(`INV-${dateYear}-`)
        ? `Saving moves it to the ${dateYear} series (INV-${dateYear}-…).`
        : undefined;
  const readOnly =
    !!invoice && (isCopy(invoice) || invoice.status === 'PAID' || invoice.status === 'CANCELLED' || (delivered && !can('invoice.deliver')));
  // Who the invoice is for and how it is priced are fixed once goods have gone out.
  const termsLocked = readOnly || delivered;

  useEffect(() => {
    if (!invoice) return;
    setCustomerId(invoice.customerId);
    setBranchId(invoice.branchId);
    setIssueDate(invoice.issueDate.slice(0, 10));
    setDueDate(invoice.dueDate ? invoice.dueDate.slice(0, 10) : '');
    setChargeVat(invoice.chargeVat);
    setVatMode(invoice.vatMode);
    setPriceTier(invoice.priceTier);
    setNotes(invoice.notes ?? '');
    setLineNotice(null);
    // Delivered before lines tracked it, every line reads 0 delivered: the server treats such
    // an invoice as delivered in full, so the editor must too (no merging those lines away).
    const legacyDelivered =
      (invoice.status === 'DELIVERED' || invoice.status === 'PAID') && (invoice.items ?? []).every((i) => num(i.deliveredQty) === 0);
    setLines(
      (invoice.items ?? []).map((i) => ({
        uid: nextUid(),
        id: i.id,
        delivered: legacyDelivered ? num(i.quantity) : num(i.deliveredQty),
        free: i.bookId == null,
        bookId: i.bookId,
        description: i.description,
        unit: i.unit,
        packSize: i.packSize ?? 1,
        quantity: String(num(i.quantity)),
        unitPrice: String(num(i.unitPrice)),
        vatRate: String(num(i.vatRate)),
      })),
    );
  }, [invoice]);

  // A new invoice inherits the customer's VAT arrangement.
  useEffect(() => {
    if (isEdit || !customer) return;
    setChargeVat(customer.chargeVat);
    setVatMode(customer.vatMode);
    if (customer.paymentTermsDays && issueDate) {
      const d = new Date(issueDate);
      d.setDate(d.getDate() + customer.paymentTermsDays);
      setDueDate(d.toISOString().slice(0, 10));
    }
  }, [customer, isEdit, issueDate]);

  const setLine = (i: number, patch: Partial<Line>) => setLines((p) => p.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  /** A product as this branch sells it, or from the catalogue when no branch is chosen. */
  const rowOf = (bookId: number | null): Stock | undefined => {
    if (bookId == null) return undefined;
    const b = shelfByBook.get(bookId) ? undefined : catalogueBooks?.find((x) => x.id === bookId);
    return shelfByBook.get(bookId) ?? (b ? ({ bookId: b.id, quantity: 0, price: null, book: b } as unknown as Stock) : undefined);
  };

  /** Changing the unit brings its pack size and price, when the product is sold by it. */
  const chooseUnit = (i: number, unit: string) => {
    const s = rowOf(lines[i].bookId);
    const pack = packOf(s?.book, unit);
    const priced = s && (pack || lines[i].packSize > 1 || packOf(s.book, lines[i].unit));
    setMerged(null);
    // Now sold the same way, at the same price, as another line of this product: the two become one.
    const next: Line = { ...lines[i], unit, packSize: pack?.size ?? 1, ...(priced ? { unitPrice: String(unitPriceOf(s, priceTier, unit)) } : {}) };
    const other = s && lines[i].unit !== unit && lines[i].delivered === 0 ? lines.findIndex((l, j) => j !== i && l.bookId === s.bookId && sameTerms(l, next)) : -1;
    if (s && other >= 0) {
      const newQty = r2q(num(lines[other].quantity) + num(next.quantity));
      setLines((p) => p.map((l, idx) => (idx === other ? { ...l, quantity: String(newQty) } : l)).filter((_, idx) => idx !== i));
      setMerged({ uid: lines[other].uid, text: `${s.book.title} was already on this invoice by the ${unit}, so the two lines were joined (${num(next.quantity)} more): quantity is now ${newQty}.`, glow: true });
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
    const loose: Line = { ...blankLine(), bookId: b.id, description: b.title, unit: b.unit || 'Piece', packSize: 1, quantity: String(n), unitPrice: String(unitPriceOf(s, priceTier, null)), vatRate: String(num(b.vatRate)) };
    setLines((p) => p.flatMap((l, idx) => (idx === at ? [{ ...l, quantity: String(r2q(num(l.quantity) - n)) }, loose] : [l])));
  };

  /** Picking a product fills the description, unit, price and VAT rate. */
  const chooseBook = (i: number, bookIdStr: string) => {
    if (bookIdStr === FREE_TEXT) return setLine(i, { bookId: null, free: true, description: '' });
    if (!bookIdStr) return setLine(i, { bookId: null, free: false, description: '' });
    const s = rowOf(Number(bookIdStr));
    if (!s) return;
    const b = s.book;
    // Already on the invoice: add to that line rather than start a second one. A line of
    // single pieces comes first; on a line by the pack it adds packs, and offers pieces instead.
    const on = (want: (l: Line) => boolean) => lines.findIndex((l, j) => j !== i && l.bookId === b.id && want(l));
    const other = on((l) => l.packSize === 1) >= 0 ? on((l) => l.packSize === 1) : on(() => true);
    if (other >= 0 && lines[i].delivered === 0) {
      const add = Math.max(1, num(lines[i].quantity) || 1);
      const newQty = r2q(num(lines[other].quantity) + add);
      setLines((p) => p.map((l, idx) => (idx === other ? { ...l, quantity: String(newQty) } : l)).filter((_, idx) => idx !== i));
      setLineNotice(null);
      const by = lines[other].packSize > 1 ? `${lines[other].unit} of ${lines[other].packSize}` : null;
      setMerged({
        uid: lines[other].uid,
        text: by
          ? `${b.title} is already on this invoice by the ${by}, so ${add} more ${lines[other].unit} (${r2q(add * lines[other].packSize)} ${b.unit || 'Piece'}) went on this line: quantity is now ${newQty}.`
          : `${b.title} is already on this invoice, so it was added to this line: quantity is now ${newQty}.`,
        glow: true,
        byPack: by ? add : undefined,
      });
      return;
    }
    setLineNotice(null);
    setMerged(null);
    setLine(i, { bookId: b.id, free: false, description: b.title, unit: b.unit || 'Piece', packSize: 1, unitPrice: String(unitPriceOf(s, priceTier, null)), vatRate: String(num(b.vatRate)) });
  };

  /**
   * Products on more than one line. Lines with the same price, VAT and unit can be combined
   * into one; a line already delivered is never removed (it can only grow), so extra
   * delivered lines and lines at a different price are left for a person to look at.
   */
  const sameTerms = (a: Line, b: Line) =>
    num(a.unitPrice) === num(b.unitPrice) && num(a.vatRate) === num(b.vatRate) && a.unit === b.unit && a.packSize === b.packSize;
  const duplicates = (() => {
    const byBook = new Map<number, number[]>();
    lines.forEach((l, idx) => {
      if (l.bookId != null) byBook.set(l.bookId, [...(byBook.get(l.bookId) ?? []), idx]);
    });
    return [...byBook.values()]
      .filter((g) => g.length > 1)
      .map((g) => {
        // Keep the delivered line if there is one, else the first.
        const keep = g.reduce((best, idx) => (lines[idx].delivered > lines[best].delivered ? idx : best), g[0]);
        const merge = g.filter((idx) => idx !== keep && lines[idx].delivered === 0 && sameTerms(lines[idx], lines[keep]));
        return { name: lines[keep].description || `#${lines[keep].bookId}`, count: g.length, keep, merge, leftover: g.length - 1 - merge.length };
      });
  })();
  const mergeable = duplicates.filter((d) => d.merge.length > 0);
  const unmergeable = duplicates.filter((d) => d.leftover > 0);
  const combineDuplicates = () => {
    const drop = new Set(mergeable.flatMap((d) => d.merge));
    const extra = new Map(mergeable.map((d) => [d.keep, d.merge.reduce((t, idx) => t + num(lines[idx].quantity), 0)]));
    setLines((p) =>
      p
        .map((l, idx) => (extra.has(idx) ? { ...l, quantity: String(r2q(num(l.quantity) + extra.get(idx)!)) } : l))
        .filter((_, idx) => !drop.has(idx)),
    );
    setLineNotice(`Combined ${drop.size} duplicate line${drop.size === 1 ? '' : 's'}. Save to keep the change.`);
  };

  // Pieces each product still needs from the shelf: what is on the lines less what has gone out.
  const needed = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of lines) {
      if (l.bookId == null) continue;
      m.set(l.bookId, (m.get(l.bookId) ?? 0) + Math.max(0, Math.round(num(l.quantity) * l.packSize) - Math.round(l.delivered * l.packSize)));
    }
    return m;
  }, [lines]);
  const shortOf = (bookId: number | null) => {
    if (bookId == null || !shelf) return null;
    const onHand = shelfByBook.get(bookId)?.quantity ?? 0;
    return (needed.get(bookId) ?? 0) > onHand ? onHand : null;
  };
  const anyShort = lines.some((l) => shortOf(l.bookId) != null);

  /**
   * Problems shown under each field. Values that are plainly wrong (a negative price, VAT over
   * 100, a due date before the invoice date) show at once; missing ones only after a save attempt.
   */
  const validate = (strict: boolean) => {
    const isNum = (v: string) => v.trim() !== '' && Number.isFinite(Number(v));
    const fields: Record<'customer' | 'branch' | 'issueDate' | 'dueDate', string | null> = {
      customer: strict && !customerId ? 'Choose a customer.' : null,
      branch: strict && !isEdit && branchId == null ? 'Choose the branch this invoice is from.' : null,
      issueDate: strict && (!issueDate || Number.isNaN(Date.parse(issueDate))) ? 'Enter the invoice date.' : null,
      // Only when set now: an older invoice saved that way can still be edited.
      dueDate:
        dueDate && issueDate && dueDate < issueDate && dueDate !== (invoice?.dueDate?.slice(0, 10) ?? '')
          ? 'The due date can’t be before the invoice date.'
          : null,
    };
    const anyDescribed = lines.some((l) => l.description.trim());
    const items = lines.map((l, i) => {
      const e: { description?: string; quantity?: string; unitPrice?: string; vatRate?: string } = {};
      if (!l.description.trim()) {
        // A blank line is left out when saving, unless there is nothing else on the invoice.
        if (strict && !anyDescribed && i === 0) e.description = 'Pick a product or type a description.';
        return e;
      }
      const qtyBad = !isNum(l.quantity);
      if (l.delivered > 0) {
        if (qtyBad || num(l.quantity) < l.delivered) e.quantity = `At least ${l.delivered} (delivered)`;
        return e;
      }
      if (qtyBad ? strict : num(l.quantity) <= 0) e.quantity = 'More than 0';
      if (!isNum(l.unitPrice) ? strict : num(l.unitPrice) < 0) e.unitPrice = '0 or more';
      if (chargeVat && (!isNum(l.vatRate) ? strict : num(l.vatRate) < 0 || num(l.vatRate) > 100)) e.vatRate = '0 to 100';
      return e;
    });
    const any = Object.values(fields).some(Boolean) || items.some((e) => Object.keys(e).length > 0);
    return { fields, items, any };
  };
  const shown = readOnly ? null : validate(attempted);
  // Lines asking for more than the shelf holds — named in the notice, once each.
  const shortLines = [...new Map(
    lines
      .filter((l) => l.bookId != null && shortOf(l.bookId) != null)
      .map((l) => [l.bookId!, { name: l.description || `#${l.bookId}`, onHand: shortOf(l.bookId)!, need: needed.get(l.bookId!) ?? 0 }]),
  ).values()];
  // Goods that will leave the shelf when a delivered invoice is saved.
  const toBookOut = delivered ? [...needed.values()].reduce((a, b) => a + b, 0) : 0;

  const computed = useMemo(() => {
    let net = 0;
    let vat = 0;
    for (const l of lines) {
      const rate = chargeVat ? num(l.vatRate) : 0;
      const raw = num(l.quantity) * num(l.unitPrice);
      const lineNet = rate > 0 && vatMode === 'INCLUSIVE' ? raw / (1 + rate / 100) : raw;
      net += lineNet;
      vat += rate === 0 ? 0 : vatMode === 'INCLUSIVE' ? raw - lineNet : lineNet * (rate / 100);
    }
    return { net, vat, total: net + vat };
  }, [lines, chargeVat, vatMode]);

  const payload = () => ({
    customerId,
    branchId,
    priceTier,
    chargeVat,
    vatMode,
    issueDate,
    dueDate: dueDate || null,
    notes: notes.trim() || null,
    items: lines
      .filter((l) => l.description.trim() && (num(l.quantity) > 0 || l.delivered > 0))
      .map((l) => ({
        ...(l.id != null ? { id: l.id } : {}),
        bookId: l.bookId,
        description: l.description.trim(),
        unit: l.unit,
        packSize: l.packSize,
        quantity: num(l.quantity),
        unitPrice: num(l.unitPrice),
        vatRate: num(l.vatRate),
      })),
  });

  const save = async (fromFoot = false) => {
    setFootSave(fromFoot ? 'asked' : null);
    setError(null);
    setLineNotice(null);
    setAttempted(true);
    if (validate(true).any) {
      // Bring the first marked field into view once it has rendered.
      window.setTimeout(() => document.querySelector('[data-invalid]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
      return;
    }
    if (!customerId) return setError('Choose a customer.');
    if (!isEdit && branchId == null) return setError('Choose the branch this invoice is from.');
    const body = payload();
    if (body.items.length === 0) return setError('Add at least one item with a description and quantity.');
    const below = lines.find((l) => l.delivered > 0 && num(l.quantity) < l.delivered);
    if (below) return setError(`${below.description}: ${below.delivered} already delivered, so the quantity cannot go below that.`);
    // Only a delivered invoice moves stock when saved; any other is just a notice until delivery.
    if (anyShort && delivered) return setError('Some items need more than the branch has in stock, and saving a delivered invoice books them out now. Lower the quantity or receive the stock first.');
    if (
      delivered &&
      toBookOut > 0 &&
      !window.confirm(`This invoice has been delivered. Saving books ${toBookOut} more unit${toBookOut === 1 ? '' : 's'} out of stock now. Continue?`)
    ) return;
    setSaving(true);
    try {
      if (isEdit) {
        await api.patch(`/api/invoices/${id}`, body);
        setAttempted(false);
        if (fromFoot) setFootSave('saved');
        refresh();
        refreshShelf();
      } else {
        const created = await api.post<Invoice>('/api/invoices', body);
        setAttempted(false);
        if (fromFoot) setFootSave('saved');
        navigate(invoicePath(created), { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the invoice.');
    } finally {
      setSaving(false);
    }
  };

  const act = async (path: string, fail: string, body?: unknown) => {
    setFootSave(null);
    setSaving(true);
    setError(null);
    try {
      await api.post(path, body);
      setDeliverOpen(false);
      refresh();
      refreshShelf();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fail);
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && loading) return <Loading />;

  const customerOptions = [
    { value: '', label: 'Select a customer…' },
    ...(customers ?? []).map((c) => ({ value: String(c.id), label: c.name })),
  ];
  // The whole catalogue, what the branch has on its shelf first. Out-of-stock items are
  // flagged, not hidden: they can be invoiced, and need stock only to be delivered.
  const qtyOnInvoice = new Map<number, number>();
  for (const l of lines) if (l.bookId != null) qtyOnInvoice.set(l.bookId, r2q((qtyOnInvoice.get(l.bookId) ?? 0) + num(l.quantity) * l.packSize));
  const onInvoice = (bookId: number) => (qtyOnInvoice.has(bookId) ? ` · on this invoice (qty ${qtyOnInvoice.get(bookId)})` : '');
  const bookOptions = [
    { value: FREE_TEXT, label: 'Free text — type your own description (a service, delivery…)' },
    ...(stockBranch == null
      ? [...(catalogueBooks ?? [])]
          .sort((a, b) => a.title.localeCompare(b.title))
          .map((b) => ({ value: String(b.id), label: `${b.title} — ${b.sku}${onInvoice(b.id)}` }))
      : [...(shelf ?? [])]
          .sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0) || a.book.title.localeCompare(b.book.title))
          .map((s) => ({
            value: String(s.bookId),
            last: s.quantity <= 0,
            label: `${s.book.title} — ${s.book.sku} · ${s.quantity > 0 ? `${s.quantity} in stock` : 'OUT OF STOCK'}${onInvoice(s.bookId)}`,
          }))),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={isEdit ? `Invoice ${invoice?.number ?? ''}` : 'New invoice'}
        subtitle={
          invoice
            ? `${invoice.status.toLowerCase()}${invoice.deliveryNoteNo ? ` · delivery note ${invoice.deliveryNoteNo}` : ''}`
            : 'Supply a school or institution on credit.'
        }
        right={
          <>
            <Button variant="outline" onClick={() => navigate('/invoices')}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            {invoice && (
              <>
                <Button variant="outline" onClick={() => printInvoice(invoice)}>
                  <Receipt className="h-4 w-4" /> Invoice
                </Button>
                <Button variant="outline" onClick={() => printDeliveryNote(invoice)}>
                  <Truck className="h-4 w-4" /> Delivery note
                </Button>
              </>
            )}
            {!readOnly && (
              <Button onClick={() => save()} loading={saving}>
                <Save className="h-4 w-4" /> {isEdit ? 'Save changes' : 'Create invoice'}
              </Button>
            )}
          </>
        }
      />

      {error && <Alert tone="red">{error}</Alert>}
      {attempted && shown?.any && <Alert tone="red">Some details need attention. They are marked in red below.</Alert>}
      {lineNotice && <Alert tone="blue">{lineNotice}</Alert>}
      {!readOnly && mergeable.length > 0 && (
        <Alert tone="amber">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              <b>The same product is on more than one line:</b>{' '}
              {mergeable.map((d) => `${d.name} (${d.count} lines)`).join('; ')}. Combine them into one line each, with the
              quantities added up.
            </span>
            <Button size="sm" onClick={combineDuplicates}>
              Combine duplicates
            </Button>
          </div>
        </Alert>
      )}
      {!readOnly && unmergeable.length > 0 && (
        <Alert tone="amber">
          <b>Check these repeated products:</b> {unmergeable.map((d) => d.name).join('; ')}: they are on more than one line at a
          different price or unit, or already delivered on each, so they are not combined automatically.
        </Alert>
      )}
      {!readOnly && shortLines.length > 0 && (
        <Alert tone="amber">
          <b>Not enough stock at {branchName}:</b>{' '}
          {shortLines.map((x) => `${x.name} (${x.onHand <= 0 ? 'out of stock' : `${x.onHand} on hand`}, needs ${x.need})`).join('; ')}.{' '}
          {delivered
            ? 'This invoice is delivered, so saving would book them out now: receive the stock first or lower the quantity.'
            : 'You can still save and issue the invoice; the stock must be received before it is delivered.'}
        </Alert>
      )}
      {fromQuotation && invoice?.status === 'DRAFT' && (
        <Alert tone={changedSinceQuote.length ? 'amber' : 'blue'}>
          Made from quotation {fromQuotation} at the quoted prices. Check it, then issue it.
          {changedSinceQuote.length > 0 && (
            <>
              {' '}These prices have changed since the quotation: {changedSinceQuote.join('; ')}. The quoted price is kept; change a line if
              you want today's price.
            </>
          )}
        </Alert>
      )}
      {invoice?.quotation && !invoice.quotation.deletedAt && !fromQuotation && (
        <p className="text-sm text-muted-foreground -mt-2">
          From quotation{' '}
          <Link className="text-primary underline" to={quotationPath(invoice.quotation)}>
            {invoice.quotation.number}
          </Link>
        </p>
      )}
      {unpriced.length > 0 && invoice?.status === 'DRAFT' && (
        <Alert tone="amber">
          Made from a website request. These items have no selling price yet, so they came in at 0. Enter their prices
          before issuing: {unpriced.join('; ')}.
        </Alert>
      )}
      {readOnly && (
        <Alert tone="blue">
          {isCopy(invoice)
            ? COPY_NOTE
            : delivered
            ? 'This invoice has been delivered. Adding goods to it needs the right to confirm deliveries.'
            : `This invoice is ${invoice?.status.toLowerCase()} and can no longer be edited.`}{' '}
          It remains available to print.
        </Alert>
      )}
      {delivered && !readOnly && (
        <Alert tone="amber">
          Delivered, not yet paid: the customer can keep collecting against this invoice. New lines and extra quantities
          are booked out of {invoice?.branch?.name ?? 'the branch'}&apos;s stock when you save. Lines already delivered keep
          their price and cannot go below what has gone out.
        </Alert>
      )}
      {!readOnly && !needsBranch && stockBranch == null && (
        <Alert tone="blue">No branch chosen: every product is listed, without stock levels. Choose a branch to see what it has on hand.</Alert>
      )}

      <Card className="p-4 space-y-4">
        <SectionTitle>Details</SectionTitle>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-2">
            <FormField label="Customer *" error={shown?.fields.customer}>
              <Select2
                value={customerId == null ? '' : String(customerId)}
                onChange={(v) => setCustomerId(v ? Number(v) : null)}
                options={customerOptions}
                disabled={termsLocked}
              />
            </FormField>
          </div>
          <FormField label={isEdit ? 'Branch' : 'Branch *'} error={shown?.fields.branch}>
            <BranchSelect value={branchId} onChange={setBranchId} disabled={termsLocked} />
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
              disabled={termsLocked}
            />
          </FormField>
          <FormField label="Invoice date" hint={numberYearHint} error={shown?.fields.issueDate}>
            <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={readOnly} />
          </FormField>
          <FormField label="Due date" error={shown?.fields.dueDate}>
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={readOnly} />
          </FormField>
        </div>
      </Card>

      <Card className="p-4 space-y-4">
        <SectionTitle>VAT</SectionTitle>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
          <label className="flex items-start gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={chargeVat}
              onChange={(e) => setChargeVat(e.target.checked)}
              disabled={termsLocked}
              className="h-4 w-4 mt-0.5 rounded border-border"
            />
            <span>
              Charge VAT on this invoice
              <span className="block text-xs text-muted-foreground">
                {customer ? `${customer.name} is set to ${customer.chargeVat ? 'charge' : 'not charge'} VAT.` : 'Defaults to the customer’s setting.'}
              </span>
            </span>
          </label>
          <FormField label="Prices are">
            <Select2
              value={vatMode}
              onChange={(v) => setVatMode(v as 'EXCLUSIVE' | 'INCLUSIVE')}
              options={[
                { value: 'EXCLUSIVE', label: 'Exclusive of VAT (add on top)' },
                { value: 'INCLUSIVE', label: 'Inclusive of VAT' },
              ]}
              searchable={false}
              disabled={termsLocked || !chargeVat}
            />
          </FormField>
          <div className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-2">
            The rate is per item, so zero-rated goods such as printed books can sit on the same invoice as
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
              const raw = num(l.quantity) * num(l.unitPrice);
              // What has already gone out is fixed: its product, price and VAT, and the quantity's floor.
              const fixed = readOnly || l.delivered > 0;
              const short = readOnly ? null : shortOf(l.bookId);
              const onHand = l.bookId != null ? shelfByBook.get(l.bookId)?.quantity : undefined;
              const le = shown?.items[i] ?? {};
              const glow = merged?.uid === l.uid && merged.glow;
              return (
                <div
                  key={l.uid}
                  data-line={l.uid}
                  className={`grid grid-cols-12 gap-2 items-start rounded-lg border p-2.5 transition-[background-color,border-color,box-shadow] duration-700 ${glow ? 'border-primary bg-primary/10 ring-2 ring-primary/60' : 'border-border'}`}
                >
                  {/* One column: pick a product (its full name is shown) or type a free-text line. */}
                  <div className="col-span-12 lg:col-span-4 xl:col-span-5">
                    <FormField label={i === 0 ? 'Item description' : ''} error={le.description}>
                      {l.bookId == null && l.free ? (
                        <div className="flex items-center gap-2">
                          <Input
                            value={l.description}
                            onChange={(e) => setLine(i, { description: e.target.value })}
                            placeholder="Type the item description, e.g. Delivery charge"
                            className="flex-1"
                            autoFocus={!l.description}
                            disabled={fixed}
                          />
                          {!fixed && (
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
                          disabled={fixed}
                        />
                      )}
                    </FormField>
                  </div>
                  <div className="col-span-4 lg:col-span-1">
                    <FormField label={i === 0 ? 'Qty' : ''} error={le.quantity}>
                      <Input
                        type="number"
                        min={l.delivered > 0 ? String(l.delivered) : '0'}
                        step="0.01"
                        value={l.quantity}
                        onChange={(e) => {
                          if (merged?.uid === l.uid) setMerged(null);
                          setLine(i, { quantity: e.target.value });
                        }}
                        aria-label={`Quantity, line ${i + 1}`}
                        className={`font-mono ${short != null ? 'border-[#9b2626]' : ''}`}
                        disabled={readOnly}
                      />
                    </FormField>
                    {le.quantity ? null : short != null ? (
                      <div className="mt-0.5 text-[11px] font-medium text-[#9b2626]">{short <= 0 ? 'No stock' : `Only ${short} in stock`}</div>
                    ) : l.delivered > 0 ? (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{l.delivered} delivered</div>
                    ) : !readOnly && onHand != null ? (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{onHand} in stock</div>
                    ) : null}
                  </div>
                  <div className="col-span-4 lg:col-span-2">
                    <FormField label={i === 0 ? 'Unit' : ''}>
                      <Select2
                        value={l.unit}
                        onChange={(v) => chooseUnit(i, v)}
                        options={lineUnitOptions(rowOf(l.bookId)?.book, units.options(l.unit))}
                        searchable={false}
                        disabled={fixed}
                        ariaLabel={`Unit, line ${i + 1}`}
                      />
                    </FormField>
                    {l.bookId != null && (
                      <LinePackNote book={rowOf(l.bookId)?.book} unit={l.unit} size={l.packSize} quantity={l.quantity} locked={fixed} onUseCurrent={() => chooseUnit(i, l.unit)} />
                    )}
                  </div>
                  <div className="col-span-4 lg:col-span-1">
                    <FormField label={i === 0 ? 'Unit cost' : ''} error={le.unitPrice}>
                      <Input type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} className="font-mono" disabled={fixed} />
                    </FormField>
                  </div>
                  <div className="col-span-4 lg:col-span-1">
                    <FormField label={i === 0 ? 'VAT %' : ''} error={le.vatRate}>
                      <Input type="number" min="0" max="100" step="0.5" value={l.vatRate} onChange={(e) => setLine(i, { vatRate: e.target.value })} className="font-mono" disabled={fixed || !chargeVat} />
                    </FormField>
                  </div>
                  {/* Same label + input-height box as the fields, so these line up with the inputs. */}
                  <div className="col-span-8 lg:col-span-3 xl:col-span-2 flex items-start gap-2">
                  <div className="flex-1 min-w-0 text-right">
                    <FormField label={i === 0 ? 'Total' : ''}>
                      <div className="h-[38px] flex items-center justify-end leading-tight font-mono text-sm font-semibold">{money(raw)}</div>
                    </FormField>
                  </div>
                  <div className="w-8 shrink-0">
                    <FormField label={i === 0 ? '\u00a0' : ''}>
                    <div className="h-[38px] flex items-center justify-end">
                    {!fixed && lines.length > 1 && (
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

          {/* Also at the foot of the list, so a long invoice needs no scrolling back up. */}
          {!readOnly && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button size="sm" variant="outline" onClick={() => setLines((p) => [...p, blankLine()])}>
                  <Plus className="h-3.5 w-3.5" /> Add line
                </Button>
                <div className="flex items-center gap-3">
                  {footSave === 'saved' && <span role="status" className="text-sm font-medium text-[#1a7a4a]">Saved</span>}
                  <Button size="sm" onClick={() => save(true)} loading={saving}>
                    <Save className="h-3.5 w-3.5" /> {isEdit ? 'Save changes' : 'Create invoice'}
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
        <FormField label="Printed on the invoice">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery instructions, order reference, payment details…" disabled={readOnly} />
        </FormField>
      </Card>

      {invoice && (
        <Card className="p-4">
          <SectionTitle>Workflow</SectionTitle>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <Pill tone={invoice.status === 'PAID' ? 'green' : invoice.status === 'DRAFT' ? 'gray' : 'amber'}>{invoice.status.toLowerCase()}</Pill>
            {invoice.status === 'DRAFT' && !isCopy(invoice) && can('invoice.create') && (
              <Button variant="outline" onClick={() => act(`/api/invoices/${invoice.id}/issue`, 'Could not issue.')} loading={saving}>
                Issue invoice
              </Button>
            )}
            {(invoice.status === 'ISSUED' || invoice.status === 'DRAFT') && !isCopy(invoice) && can('invoice.deliver') && (
              <Button variant="outline" onClick={() => setDeliverOpen(true)}>
                <Truck className="h-4 w-4" /> Confirm delivery
              </Button>
            )}
            {(invoice.status === 'ISSUED' || invoice.status === 'DELIVERED') && !isCopy(invoice) && can('payment.record') && (invoice.balance ?? 0) > 0 && (
              <Button
                variant="outline"
                onClick={() =>
                  setPaying({
                    id: invoice.id,
                    number: invoice.number,
                    customerId: invoice.customerId,
                    customerName: invoice.customer?.name,
                    total: num(invoice.total),
                    balance: invoice.balance ?? 0,
                  })
                }
              >
                <Wallet className="h-4 w-4" /> Record payment
              </Button>
            )}
          </div>
          {invoice.status !== 'DRAFT' && invoice.status !== 'CANCELLED' && (
            <div className="mt-4 space-y-2">
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>
                  <span className="text-muted-foreground">Received </span>
                  <span className="font-mono">{money(invoice.paid ?? 0)}</span>
                </span>
                <span>
                  <span className="text-muted-foreground">Still owed </span>
                  <span className={(invoice.balance ?? 0) > 0 ? 'font-mono font-semibold text-foreground' : 'font-mono text-muted-foreground'}>
                    {money(invoice.balance ?? 0)}
                  </span>
                </span>
                {invoice.dueDate && (invoice.balance ?? 0) > 0 && new Date(invoice.dueDate) < new Date(new Date().toDateString()) && (
                  <Pill tone="red">overdue since {dateShort(invoice.dueDate)}</Pill>
                )}
              </div>
              {(invoice.payments?.length ?? 0) > 0 && (
                <ul className="text-xs text-muted-foreground space-y-0.5">
                  {invoice.payments!.map((p) => (
                    <li key={p.id}>
                      {dateShort(p.paidAt)} · {titleCase(p.method.replace('_', ' '))} · <span className="font-mono text-foreground">{money(p.amount)}</span>
                      {p.reference ? <> · ref <span className="font-mono">{p.reference}</span></> : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {invoice.saleId && (
            <p className="mt-3 text-xs text-muted-foreground">
              Delivered goods were booked out as sale {saleNo(invoice.saleId)}
              {delivered ? ' (goods added later go out as further sales)' : ''}, so stock and profit already reflect this
              invoice.
            </p>
          )}
        </Card>
      )}

      <RecordPaymentModal
        invoice={paying}
        onClose={() => setPaying(null)}
        onSaved={() => {
          setPaying(null);
          refresh();
        }}
      />

      <Modal
        open={deliverOpen}
        onClose={() => setDeliverOpen(false)}
        title="Confirm delivery"
        footer={
          <>
            <Button variant="outline" onClick={() => setDeliverOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => act(`/api/invoices/${invoice?.id}/deliver`, 'Could not confirm delivery.', received)} loading={saving}>
              <Truck className="h-4 w-4" /> Confirm delivery
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {shortLines.length > 0 && (
            <Alert tone="red">
              Not enough stock to deliver yet: {shortLines.map((x) => `${x.name} (${x.onHand} on hand, needs ${x.need})`).join('; ')}. Receive
              the stock first — delivery will be refused until it is on the shelf.
            </Alert>
          )}
          <Alert tone="amber">
            Catalogue items will be booked out of {invoice?.branch?.name ?? 'the selected branch'} as a sale, so stock,
            cost of goods and profit all update. Until it is paid, more goods can still be added to the invoice; they
            leave the shelf when it is saved.
          </Alert>
          <FormField label="Received by">
            <Input value={received.receivedBy} onChange={(e) => setReceived((p) => ({ ...p, receivedBy: e.target.value }))} placeholder="Name of the person receiving" />
          </FormField>
          <div className="grid sm:grid-cols-2 gap-4">
            <FormField label="ID number">
              <Input value={received.receivedIdNo} onChange={(e) => setReceived((p) => ({ ...p, receivedIdNo: e.target.value }))} className="font-mono" />
            </FormField>
            <FormField label="Designation">
              <Input value={received.receivedDesignation} onChange={(e) => setReceived((p) => ({ ...p, receivedDesignation: e.target.value }))} placeholder="e.g. Bursar" />
            </FormField>
          </div>
        </div>
      </Modal>
    </div>
  );
}
