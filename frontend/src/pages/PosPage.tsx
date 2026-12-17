import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, History, LayoutGrid, List, Loader2, Minus, Plus, Printer, Search, ShoppingCart, Smartphone, Trash2, XCircle } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { useBranches } from '../components/BranchSelect';
import { dateTime, fmt, money, num } from '../lib/format';
import { PAYMENT_METHODS, PRICE_TIERS, type PaymentMethod, type PriceTier } from '../lib/categories';
import { printReceipt, type ReceiptData } from '../lib/printReceipt';
import { getReceiptSettings } from '../lib/receiptSettings';
import { reprintSale } from '../lib/reprint';
import { useOffline } from '../lib/useOffline';
import { queueSale } from '../lib/offlineQueue';
import { useCan } from '../lib/permissions';
import type { Sale, Stock } from '../types';
import { BranchSelect } from '../components/BranchSelect';
import { Alert, Button, Card, EmptyState, FormField, Input, Modal, Pill } from '../components/ui';
import { Select2 } from '../components/Select2';
import { cn } from '../lib/utils';
import { makeMatcher, matchesAny } from '../lib/search';
import { packOf, unitPriceOf } from '../lib/packs';

/** Products drawn at a time in the till's list. */
const SHOW_STEP = 60;

interface CartLine {
  /** The product and what it is sold by: a dozen and loose pieces of it are two lines. */
  key: string;
  bookId: number;
  /** The pack it is sold by, or null for the product's own unit. */
  unit: string | null;
  /** Pieces in one of what is sold: 1, or the pack's size. */
  size: number;
  title: string;
  sku: string;
  unitPrice: number;
  /** Admin-set price for the selected tier; charging less needs the `sale.belowPrice` permission. */
  minPrice: number;
  /** How many of the unit: 2 dozen is 2. */
  quantity: number;
  /** Pieces of the product on the shelf, for all its lines together. */
  available: number;
}
const lineKey = (bookId: number, unit: string | null) => `${bookId}:${unit ?? ''}`;
const piecesOf = (lines: CartLine[], bookId: number, exceptKey?: string) =>
  lines.reduce((n, l) => (l.bookId === bookId && l.key !== exceptKey ? n + l.quantity * l.size : n), 0);
/** The most of a line's unit its shelf allows, after the product's other lines. */
const maxQty = (lines: CartLine[], l: CartLine) => Math.max(0, Math.floor((l.available - piecesOf(lines, l.bookId, l.key)) / l.size));

/** A sale reopened from the Sales page to be corrected: its basket comes back into the till. */
export interface ReopenedSale {
  saleId: number;
  branchId: number;
  paymentMethod: PaymentMethod;
  priceTier: PriceTier;
  mpesaRef: string | null;
  discount: number;
  discountReason: string | null;
  items: Array<{ bookId: number; title: string; sku: string; quantity: number; unitPrice: number; pack?: { unit: string; size: number; price: number } }>;
}

/**
 * A reopened sale is already voided, so its basket is kept on this device until it is
 * recorded again or deliberately discarded: a refresh, a closed tab or a lost connection
 * must not lose the sale.
 */
const REOPEN_KEY = 'pos.reopen';
const storeReopen = (userId: number | undefined, r: ReopenedSale | null) => {
  try {
    if (r) localStorage.setItem(REOPEN_KEY, JSON.stringify({ userId, reopen: r }));
    else localStorage.removeItem(REOPEN_KEY);
  } catch {
    /* storage unavailable: the basket still loads this once */
  }
};
const storedReopen = (userId: number | undefined): ReopenedSale | null => {
  try {
    const v = JSON.parse(localStorage.getItem(REOPEN_KEY) ?? 'null');
    return v && v.userId === userId ? (v.reopen as ReopenedSale) : null;
  } catch {
    return null;
  }
};

/**
 * A cart line's price. What is typed is kept as typed until the box is left, so clearing it to
 * type another price does not snap back; the cart takes each usable price as it is typed.
 */
function PriceInput({ value, min, label, title, className, onPrice, onRefused }: {
  value: number;
  /** The lowest price this person may charge. */
  min: number;
  label: string;
  title: string;
  className: string;
  onPrice: (price: number) => void;
  onRefused: (price: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (s: string) => Math.round(Number(s) * 100) / 100;
  const usable = (n: number) => Number.isFinite(n) && n > 0 && n >= min;
  return (
    <input
      value={draft ?? value}
      inputMode="decimal"
      aria-label={label}
      title={title}
      className={className}
      onFocus={() => setDraft(String(value))}
      onChange={(e) => {
        const s = e.target.value.replace(',', '.');
        if (!/^\d*\.?\d*$/.test(s)) return;
        setDraft(s);
        if (s && usable(parse(s))) onPrice(parse(s));
      }}
      onBlur={() => {
        // Nothing typed, or a price this person may not charge: the set price again.
        if (draft != null && !usable(parse(draft || '0'))) onRefused(parse(draft || '0'));
        setDraft(null);
      }}
    />
  );
}

type MpesaStage = 'idle' | 'pushing' | 'waiting' | 'success' | 'failed';
interface MpesaState {
  stage: MpesaStage;
  message?: string;
  checkoutRequestId?: string;
  mock?: boolean;
}

const TIER_OPTIONS: Array<{ value: PriceTier; label: string }> = [
  { value: 'RETAIL', label: 'Retail' },
  { value: 'WHOLESALE', label: 'Wholesale' },
  { value: 'SCHOOL', label: 'School' },
];

export default function PosPage() {
  const { isAdmin, branchId: myBranch, user } = useAuth();
  const can = useCan();
  // Lower price tiers and discounts past the cap are permissions (managers by default);
  // the server enforces both. An older session has no cap stored, so assume the default.
  const canUseTiers = can('sale.tierPrice');
  const canSellBelow = can('sale.belowPrice');
  const maxDiscountPct = can('sale.discount') ? null : (user?.maxDiscountPct ?? 10);
  const { data: branches } = useBranches();
  const location = useLocation();
  const navigate = useNavigate();
  // Read once: a reopened sale arrives in the page's navigation state, or is still waiting
  // on this device from before a refresh.
  const [initialReopen] = useState<ReopenedSale | null>(() => {
    const fromNav = (location.state as { reopen?: ReopenedSale } | null)?.reopen ?? null;
    if (fromNav) storeReopen(user?.id, fromNav);
    return fromNav ?? storedReopen(user?.id);
  });
  const pendingReopen = useRef<ReopenedSale | null>(initialReopen);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [branchId, setBranchId] = useState<number | null>(isAdmin ? (pendingReopen.current?.branchId ?? null) : myBranch);
  const [search, setSearch] = useState('');
  // The list follows the typing a moment behind, so the box never waits for ~8,500 products.
  const query = useDeferredValue(search);
  // Products as a list (full names, one per row) or as cards. The till remembers the choice.
  const [view, setView] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem('pos.productView') === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const changeView = (v: 'list' | 'grid') => {
    setView(v);
    try {
      localStorage.setItem('pos.productView', v);
    } catch {
      /* the choice just isn't remembered */
    }
  };
  const viewToggle = (
    <div className="inline-flex shrink-0 rounded-lg border border-border bg-muted/40 p-0.5" role="group" aria-label="Product view">
      {([['list', List, 'List'], ['grid', LayoutGrid, 'Grid']] as const).map(([v, Icon, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => changeView(v)}
          aria-pressed={view === v}
          title={`${label} view`}
          aria-label={`${label} view`}
          className={cn(
            // Big enough to tap on a touch till.
            'h-9 w-9 inline-flex items-center justify-center rounded-md transition-colors',
            view === v ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground hover:bg-background',
          )}
        >
          <Icon className="h-4 w-4" />
        </button>
      ))}
    </div>
  );
  const [cart, setCart] = useState<CartLine[]>([]);
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [tier, setTier] = useState<PriceTier>('RETAIL');
  const [phone, setPhone] = useState('');
  const [mpesaCode, setMpesaCode] = useState('');
  const [codeTried, setCodeTried] = useState(false);
  const [cashGiven, setCashGiven] = useState('');
  /** A sale is only recorded after this second, deliberate click, so a stray tap can't ring one up. */
  const [confirming, setConfirming] = useState(false);
  /** The discount as typed: a percentage of the basket or shillings off it. The sale records the shillings. */
  const [discount, setDiscount] = useState('');
  // The till remembers which of the two it was last set to.
  const [discountMode, setDiscountMode] = useState<'pct' | 'amount'>(() => {
    try {
      return localStorage.getItem('pos.discountMode') === 'amount' ? 'amount' : 'pct';
    } catch {
      return 'pct';
    }
  });
  /** A reopened sale's discount in exact shillings, used while the box and basket are as restored. */
  const [restoredDiscount, setRestoredDiscount] = useState<{ pct: string; amount: number; subtotal: number } | null>(null);
  const [discountReason, setDiscountReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: number | string; total: number; receipt: ReceiptData } | null>(null);
  const [mpesa, setMpesa] = useState<MpesaState>({ stage: 'idle' });

  const stockPath = branchId ? `/api/stock/branch/${branchId}` : null;
  const { data: stock, loading, refresh } = useApi<Stock[]>(stockPath, [branchId]);
  const { data: mpesaCfg } = useApi<{ mock: boolean; env: string }>('/api/mpesa/config');
  // No Daraja STK yet: the customer pays the till themselves and the cashier types the
  // code from their SMS. Only a server that says STK is live gets the phone + push flow.
  const stkLive = mpesaCfg != null && !mpesaCfg.mock;
  // Safaricom transaction codes are 10 letters/digits, e.g. SLK4H7XY2Q.
  const codeValid = /^[A-Z0-9]{10}$/.test(mpesaCode);
  const codeError =
    !mpesaCode ? (codeTried ? 'Enter the M-Pesa transaction code.' : null)
    : codeValid ? null
    : 'An M-Pesa code is 10 letters and digits.';

  const branch = branches?.find((b) => b.id === branchId) ?? null;
  const offline = useOffline();

  const pollRef = useRef<number | null>(null);
  const triesRef = useRef(0);
  const stopPolling = () => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = null;
    triesRef.current = 0;
  };

  // Reset when the branch changes; clean up any in-flight M-Pesa poll on unmount.
  useEffect(() => {
    setCart([]);
    setCorrecting(null);
    setConfirming(false);
    setDone(null);
    stopPolling();
    setMpesa({ stage: 'idle' });
  }, [branchId]);
  useEffect(() => () => stopPolling(), []);

  // Load a reopened sale's basket once this branch's shelf is known, so each line gets
  // today's floor price and what is on hand (its own units are back after the void).
  useEffect(() => {
    const r = pendingReopen.current;
    if (!r || !stock || branchId !== r.branchId) return;
    pendingReopen.current = null;
    // Drop the state so a page refresh does not load the basket a second time.
    navigate(location.pathname, { replace: true, state: null });
    const lines: CartLine[] = r.items.map((it) => {
      const row = stock.find((s) => s.bookId === it.bookId);
      // Back by the pack it was sold by, unless the product is no longer sold that way: then in pieces.
      const pack = it.pack && packOf(row?.book, it.pack.unit)?.size === it.pack.size ? it.pack : null;
      const was = pack ? pack.price : it.unitPrice;
      const floor = row ? unitPriceOf(row, r.priceTier, pack?.unit ?? null) : was;
      const size = pack?.size ?? 1;
      const sold = r.items.reduce((n, x) => (x.bookId === it.bookId ? n + x.quantity : n), 0);
      return {
        key: lineKey(it.bookId, pack?.unit ?? null),
        bookId: it.bookId,
        unit: pack?.unit ?? null,
        size,
        title: row?.book.title ?? it.title,
        sku: row?.book.sku ?? it.sku,
        unitPrice: canSellBelow && was > 0 ? was : Math.max(was, floor),
        minPrice: floor,
        quantity: it.quantity / size,
        available: Math.max(row?.quantity ?? 0, sold),
      };
    });
    // Two lines of one product in the same unit (an old sale) must still be told apart.
    setCart(lines.map((l, i) => (lines.findIndex((x) => x.key === l.key) === i ? l : { ...l, key: `${l.key}#${i}` })));
    setTier(r.priceTier);
    setMethod(r.paymentMethod);
    setMpesaCode(r.paymentMethod === 'MPESA' ? (r.mpesaRef ?? '') : '');
    // The sale kept shillings; show them again as the percentage of this basket.
    const restoredSubtotal = lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
    const restoredPct = r.discount > 0 && restoredSubtotal > 0 ? String(Math.round((r.discount / restoredSubtotal) * 10000) / 100) : '';
    setDiscount(restoredPct);
    if (restoredPct) setDiscountMode('pct');
    // The rounded percentage can be a few cents off the original; keep the original shillings
    // until the cashier changes the discount or the basket.
    setRestoredDiscount(restoredPct ? { pct: restoredPct, amount: r.discount, subtotal: restoredSubtotal } : null);
    setDiscountReason(r.discountReason ?? '');
    setDone(null);
    setCorrecting(r.saleId);
  }, [stock, branchId, navigate, location.pathname, canSellBelow]);

  const filtered = useMemo(() => {
    const rows = stock ?? [];
    const byTitle = (a: Stock, b: Stock) => a.book.title.localeCompare(b.book.title);
    const q = query.trim();
    // Nothing typed: fast movers first, then anything never sold by name.
    if (!q) return [...rows].sort((a, b) => (b.sold ?? 0) - (a.sold ?? 0) || byTitle(a, b));
    // Searching: what is on the shelf first, then names containing the text as typed, then
    // by name. Past sales play no part; out-of-stock matches come last.
    const { exact } = makeMatcher(q);
    return rows
      .filter((r) => matchesAny([r.book.title, r.book.sku, r.book.author, r.book.isbn, r.book.category], q))
      .map((r) => ({ r, inStock: r.quantity > 0 ? 1 : 0, asTyped: exact(r.book.title) || exact(r.book.sku) || exact(r.book.isbn) ? 1 : 0 }))
      .sort((a, b) => b.inStock - a.inStock || b.asTyped - a.asTyped || byTitle(a.r, b.r))
      .map((x) => x.r);
  }, [stock, query]);

  // Drawing every product made the till slow to open and to search, so only the first
  // matches are drawn; the rest come with "Show more" or a narrower search.
  const [showCount, setShowCount] = useState(SHOW_STEP);
  useEffect(() => setShowCount(SHOW_STEP), [query, branchId]);

  // A discount belongs to one basket: when the last line is removed it goes too, so a
  // percentage typed for one customer never lands on the next one's basket.
  useEffect(() => {
    if (cart.length === 0) {
      setDiscount('');
      setDiscountReason('');
      setRestoredDiscount(null);
    }
  }, [cart.length]);

  // A discount belongs to one basket, so it never carries over to the next customer.
  const clearCart = () => {
    setCart([]);
    setConfirming(false);
    setDiscount('');
    setDiscountReason('');
  };

  const inCart = (bookId: number) => piecesOf(cart, bookId);

  const addToCart = (row: Stock) => {
    setDone(null);
    // A tap adds one of the product's own unit; the cart line offers its packs.
    const key = lineKey(row.bookId, null);
    setCart((prev) => {
      if (piecesOf(prev, row.bookId) >= row.quantity) return prev;
      if (prev.some((l) => l.key === key)) return prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l));
      const price = unitPriceOf(row, tier, null);
      return [
        ...prev,
        { key, bookId: row.bookId, unit: null, size: 1, title: row.book.title, sku: row.book.sku, unitPrice: price, minPrice: price, quantity: 1, available: row.quantity },
      ];
    });
  };

  /**
   * Sell a line by another unit: the same goods where they divide evenly (24 Piece is 2 Dozen,
   * 1 Dozen is 12 Piece), else the whole packs in them and at least one. The price becomes that
   * unit's. If the cart already has that unit, the two join.
   */
  const changeUnit = (l: CartLine, unit: string | null) => {
    const row = (stock ?? []).find((s) => s.bookId === l.bookId);
    if (!row || unit === l.unit) return;
    const price = unitPriceOf(row, tier, unit);
    setError(null);
    setCart((prev) => {
      const next: CartLine = { ...l, key: lineKey(l.bookId, unit), unit, size: packOf(row.book, unit)?.size ?? 1, unitPrice: price, minPrice: price };
      const other = prev.find((x) => x.key === next.key);
      const rest = prev.filter((x) => x.key !== next.key || x.key === l.key);
      const others = rest.filter((x) => x.key !== l.key);
      const converted = Math.max(1, Math.floor((l.quantity * l.size) / next.size));
      const quantity = Math.min(converted + (other?.quantity ?? 0), maxQty(others, next));
      if (quantity < 1) return prev;
      return rest.map((x) => (x.key === l.key ? { ...next, quantity, ...(other ? { unitPrice: other.unitPrice } : {}) } : x));
    });
  };

  const setQty = (key: string, qty: number) =>
    setCart((prev) =>
      prev.flatMap((l) => {
        if (l.key !== key) return [l];
        const clamped = Math.max(0, Math.min(Math.floor(qty), maxQty(prev, l)));
        return clamped === 0 ? [] : [{ ...l, quantity: clamped }];
      }),
    );

  // Prices may be raised at the till; below the set price only with permission.
  const setPrice = (key: string, price: number) => {
    setError(null);
    setCart((prev) => prev.map((l) => (l.key === key ? { ...l, unitPrice: price } : l)));
  };
  const refusePrice = (l: CartLine, price: number) => {
    setPrice(l.key, l.minPrice);
    if (price > 0) setError(`${l.title} cannot be sold below ${money(l.minPrice)}${l.unit ? ` per ${l.unit}` : ''}. An administrator can give you permission.`);
  };

  const removeLine = (key: string) => setCart((prev) => prev.filter((l) => l.key !== key));

  // Switching customer tier re-prices every line from the current stock data.
  const changeTier = (t: PriceTier) => {
    setTier(t);
    setCart((prev) =>
      prev.map((l) => {
        const row = (stock ?? []).find((s) => s.bookId === l.bookId);
        const price = row ? unitPriceOf(row, t, l.unit) : 0;
        return row ? { ...l, unitPrice: price, minPrice: price } : l;
      }),
    );
  };

  const subtotal = cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  // The discount is typed as a percentage of the basket or as shillings, at most the whole
  // basket and at most the person's own limit; the shillings are what the sale records.
  const byAmount = discountMode === 'amount';
  const discountTyped = Math.max(0, num(discount));
  const cents = (v: number) => Math.round(v * 100) / 100;
  // More than the whole basket is a typing slip: nothing is applied and the sale waits until it is corrected.
  const discountInvalid = cart.length > 0 && (byAmount ? discountTyped > subtotal + 0.005 : discountTyped > 100);
  const maxDiscountAmount = maxDiscountPct == null ? subtotal : Math.min(Math.round(subtotal * maxDiscountPct) / 100, subtotal);
  const keepRestored =
    !byAmount && restoredDiscount != null && discount === restoredDiscount.pct && Math.abs(subtotal - restoredDiscount.subtotal) < 0.005;
  const discountAmount = keepRestored
    ? Math.min(restoredDiscount.amount, maxDiscountAmount)
    : discountInvalid ? 0
    : Math.min(byAmount ? cents(discountTyped) : Math.round(subtotal * discountTyped) / 100, maxDiscountAmount);
  const discountPct = byAmount ? (subtotal > 0 ? (discountAmount / subtotal) * 100 : 0) : discountInvalid ? 0 : Math.min(discountTyped, maxDiscountPct ?? 100);
  // More than half off is allowed but unusual: flagged in the cart and again before recording.
  const discountLarge = discountPct > 50;
  const discountCapped = maxDiscountPct != null && !discountInvalid && !(keepRestored && restoredDiscount.amount <= maxDiscountAmount + 0.005) && (byAmount ? discountTyped > maxDiscountAmount + 0.005 : discountTyped > maxDiscountPct);
  /** Switch between % and shillings, keeping the discount already given. */
  const changeDiscountMode = (m: 'pct' | 'amount') => {
    if (m === discountMode) return;
    if (discountAmount <= 0) setDiscount('');
    else if (m === 'amount') setDiscount(String(discountAmount));
    else {
      // Two decimals of a percent can miss the shillings by a little, so those are kept as they are.
      const pct = String(cents((discountAmount / subtotal) * 100));
      setDiscount(pct);
      setRestoredDiscount({ pct, amount: discountAmount, subtotal });
    }
    setDiscountMode(m);
    try {
      localStorage.setItem('pos.discountMode', m);
    } catch {
      /* the choice just isn't remembered */
    }
  };
  /** Lines going for less than their set price, and by how much in all. */
  const belowLines = cart.filter((l) => l.unitPrice < l.minPrice - 0.005);
  const belowBy = belowLines.reduce((s, l) => s + (l.minPrice - l.unitPrice) * l.quantity, 0);
  const pctLabel = (v: number) => v.toLocaleString('en-KE', { maximumFractionDigits: 2 });
  const total = subtotal - discountAmount;
  const change = method === 'CASH' && cashGiven ? num(cashGiven) - total : 0;

  const finalizeSale = async (mpesaRef?: string | null) => {
    setSubmitting(true);
    setError(null);
    // Snapshot the cart before it is cleared, so the receipt reflects the sale.
    const lines = cart.map((l) => ({ title: l.title, qty: l.quantity, unit: l.unit, unitPrice: l.unitPrice }));
    const paidCash = method === 'CASH' && cashGiven ? num(cashGiven) : undefined;
    const totalNow = total;
    // The till decides the id, so a sale sent twice on a flaky line is only
    // ever rung up once.
    const saleUuid = crypto.randomUUID();
    const payload = {
      uuid: saleUuid,
      branchId: isAdmin ? branchId : undefined,
      paymentMethod: method,
      priceTier: tier,
      discount: discountAmount,
      discountReason: discountAmount > 0 ? discountReason.trim() || undefined : undefined,
      mpesaRef: method === 'MPESA' ? mpesaRef ?? undefined : undefined,
      // The quantity sent is always pieces, what stock is counted in; `pack` says how they were sold.
      items: cart.map((l) => ({
        bookId: l.bookId,
        quantity: l.quantity * l.size,
        unitPrice: l.unitPrice / l.size,
        ...(l.unit ? { pack: { unit: l.unit, size: l.size, price: l.unitPrice } } : {}),
      })),
      correctionOf: correcting ?? undefined,
    };

    const finish = (receiptNo: string | number, saleTotal: number) => {
      const receipt: ReceiptData = {
        receiptNo,
        dateTime: dateTime(new Date().toISOString()),
        branchName: branch?.name,
        branchLocation: branch?.location,
        cashier: user?.name,
        paymentMethod: method,
        mpesaRef: mpesaRef ?? undefined,
        items: lines,
        subtotal: totalNow + discountAmount,
        discount: discountAmount,
        total: saleTotal,
        cashGiven: paidCash,
        change: paidCash != null ? paidCash - totalNow : undefined,
      };
      setDone({ id: receiptNo, total: saleTotal, receipt });
      if (getReceiptSettings().autoPrint) printReceipt(receipt);
      setCart([]);
      setPhone('');
      setMpesaCode('');
      setCodeTried(false);
      setCashGiven('');
      setDiscount('');
      setDiscountReason('');
      setCorrecting(null);
      storeReopen(user?.id, null);
    };

    // No connection: keep the sale on the device and send it on reconnect. The
    // receipt is stamped with the local reference until the shop assigns a number.
    if (!navigator.onLine) {
      try {
        await queueSale({
          uuid: saleUuid,
          payload: { ...payload, recordedOffline: true },
          branchId: branchId ?? 0,
          total: totalNow,
          createdAt: Date.now(),
          attempts: 0,
        });
        finish(`OFFLINE-${saleUuid.slice(0, 8).toUpperCase()}`, totalNow);
        offline.refreshPending();
      } catch {
        setError('Could not save the sale on this device. Do not hand over the goods.');
        throw new Error('offline queue failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      const sale = await api.post<Sale>('/api/sales', payload);
      finish(sale.id, num(sale.total));
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not complete the sale.');
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const startPolling = (id: string) => {
    stopPolling();
    pollRef.current = window.setInterval(async () => {
      triesRef.current += 1;
      try {
        const s = await api.get<{ status: string; mpesaReceipt?: string | null; resultDesc?: string | null }>(
          `/api/mpesa/status?checkoutRequestId=${encodeURIComponent(id)}`,
        );
        if (s.status === 'SUCCESS') {
          stopPolling();
          setMpesa({ stage: 'success', message: s.mpesaReceipt ?? undefined });
          try {
            await finalizeSale(s.mpesaReceipt ?? null);
          } finally {
            setMpesa({ stage: 'idle' });
          }
        } else if (s.status === 'FAILED' || s.status === 'CANCELLED') {
          stopPolling();
          setMpesa({ stage: 'failed', message: s.resultDesc || `Payment ${s.status.toLowerCase()}.` });
        }
      } catch {
        /* transient network error — keep polling */
      }
      if (triesRef.current >= 40) {
        stopPolling();
        setMpesa({ stage: 'failed', message: 'Timed out waiting for payment confirmation.' });
      }
    }, 3000);
  };

  const startMpesa = async () => {
    setError(null);
    if (!phone.trim()) {
      setError("Enter the customer's M-Pesa phone number.");
      return;
    }
    setMpesa({ stage: 'pushing' });
    try {
      const res = await api.post<{ checkoutRequestId: string; customerMessage: string; mock: boolean }>('/api/mpesa/stk', {
        amount: total,
        phone: phone.trim(),
        accountRef: 'Booklab',
        branchId: isAdmin ? branchId ?? undefined : undefined,
      });
      setMpesa({ stage: 'waiting', checkoutRequestId: res.checkoutRequestId, message: res.customerMessage, mock: res.mock });
      startPolling(res.checkoutRequestId);
    } catch (err) {
      setMpesa({ stage: 'failed', message: err instanceof ApiError ? err.message : 'Could not start the M-Pesa payment.' });
    }
  };

  const checkout = async () => {
    if (cart.length === 0) return;
    if (isAdmin && !branchId) {
      setError('Select a branch first.');
      return;
    }
    if (offline.expired) {
      setError('This device has been offline too long. Reconnect to the shop before selling again.');
      return;
    }
    // A typed code needs no connection (the queued sale carries it); a push does.
    if (method === 'MPESA' && stkLive && !offline.online) {
      setError('M-Pesa needs a connection. Take cash, or wait until you are back online.');
      return;
    }
    if (method === 'MPESA' && !stkLive && !codeValid) {
      setCodeTried(true);
      return;
    }
    setConfirming(true);
  };

  /** The cashier confirmed: push the M-Pesa prompt, or record the sale. */
  const confirmSale = async () => {
    // A second quick click must not ring the sale up twice.
    if (submitting || cart.length === 0) return setConfirming(false);
    setConfirming(false);
    if (method === 'MPESA' && stkLive) {
      startMpesa();
      return;
    }
    try {
      await finalizeSale(method === 'MPESA' ? mpesaCode : undefined);
    } catch {
      /* error already surfaced */
    }
  };

  const cancelMpesa = () => {
    stopPolling();
    setMpesa({ stage: 'idle' });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">Point of Sale</h1>
          <p className="text-sm text-muted-foreground">Sell books, stationery and more.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
          {isAdmin && (
            <div className="sm:w-56">
              <BranchSelect value={branchId} onChange={setBranchId} />
            </div>
          )}
        </div>
      </div>

      {correcting != null && (
        <Alert tone="amber">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <span className="flex items-start gap-2">
              <History className="h-4 w-4 mt-0.5 shrink-0" />
              <span>
                <b>Correcting sale #{correcting}.</b> It has been voided and its items are back in the basket. Add what was missed or fix the
                quantities and payment, then record the sale.
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (!window.confirm(`Sale #${correcting} stays voided and these items are not sold. Discard the correction?`)) return;
                clearCart();
                setCorrecting(null);
                storeReopen(user?.id, null);
              }}
            >
              Discard
            </Button>
          </div>
        </Alert>
      )}

      {isAdmin && !branchId ? (
        <Card className="p-10">
          <EmptyState
            icon={<ShoppingCart className="h-10 w-10" />}
            title="Choose a branch to start selling"
            hint="Pick the branch whose stock you want to sell from."
          />
        </Card>
      ) : (
        <div className="grid lg:grid-cols-[1fr_380px] gap-5 items-start">
          {/* Catalogue */}
          <Card className="p-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                autoFocus
                placeholder="Search by title, SKU, author, ISBN or category…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>

            {/* Tier sits with the catalogue because it re-prices what is on screen. */}
            {canUseTiers ? (
            <div className="mt-3 mb-4 flex items-center gap-2">
              <span className="text-xs text-muted-foreground shrink-0">Price</span>
              <div className="inline-flex flex-1 sm:flex-none rounded-lg border border-border bg-muted/40 p-0.5" role="tablist" aria-label="Price tier">
                {TIER_OPTIONS.map((t) => (
                  <button
                    key={t.value}
                    role="tab"
                    aria-selected={tier === t.value}
                    onClick={() => changeTier(t.value)}
                    className={cn(
                      'flex-1 sm:flex-none px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap',
                      tier === t.value
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground hover:bg-background',
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="ml-auto">{viewToggle}</div>
            </div>
            ) : (
              <div className="mt-3 mb-4 flex justify-end">{viewToggle}</div>
            )}

            {loading ? (
              <p className="text-sm text-muted-foreground py-10 text-center">Loading catalogue…</p>
            ) : filtered.length === 0 ? (
              <EmptyState icon={<Search className="h-8 w-8" />} title="No matching products" hint="Try a different search, or add the product to your catalogue." />
            ) : (
              <div
                className={cn(
                  'max-h-[calc(100vh-260px)] overflow-y-auto pr-1',
                  view === 'grid' ? 'grid sm:grid-cols-2 xl:grid-cols-3 gap-2.5' : 'flex flex-col gap-1.5',
                )}
              >
                {filtered.slice(0, showCount).map((row, i) => {
                  const remaining = row.quantity - inCart(row.bookId);
                  const soldOut = remaining <= 0;
                  const topSeller = !query.trim() && i < 6 && (row.sold ?? 0) > 0;
                  const tag = topSeller ? <Pill tone="amber">Top seller</Pill> : row.book.category && <Pill tone="blue">{row.book.category}</Pill>;
                  const stock = (
                    <span className={cn('text-[11px] whitespace-nowrap', soldOut ? 'text-[#9b2626]' : 'text-muted-foreground')}>
                      {soldOut ? 'Out of stock' : `${fmt(remaining)} in stock`}
                    </span>
                  );
                  const price = <span className="text-sm font-semibold font-mono text-foreground whitespace-nowrap">{money(unitPriceOf(row, tier, null))}</span>;
                  const packs = row.book.packs?.length ? (
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {row.book.packs.map((p) => `${p.unit} of ${p.size}: ${money(unitPriceOf(row, tier, p.unit))}`).join(' · ')}
                    </div>
                  ) : null;
                  return (
                    <button
                      key={row.bookId}
                      onClick={() => addToCart(row)}
                      disabled={soldOut}
                      title={row.book.title}
                      className={cn(
                        'text-left rounded-lg border transition-colors',
                        view === 'grid' ? 'p-3 flex flex-col' : 'px-3 py-2 flex items-center gap-3',
                        soldOut ? 'border-border bg-muted/40 opacity-60 cursor-not-allowed' : 'border-border bg-card hover:border-primary hover:shadow-sm',
                      )}
                    >
                      {view === 'grid' ? (
                        <>
                          {/* The name has the card's whole width and is shown in full. */}
                          <div className="text-sm font-medium text-foreground break-words">{row.book.title}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-[11px] text-muted-foreground font-mono">{row.book.sku}</span>
                            {tag}
                          </div>
                          {packs}
                          {/* Pinned to the bottom so prices line up across a row whatever the name's length. */}
                          <div className="mt-auto pt-2 flex items-center justify-between gap-2">
                            {price}
                            {stock}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-foreground break-words">{row.book.title}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-[11px] text-muted-foreground font-mono">{row.book.sku}</span>
                              {tag}
                            </div>
                            {packs}
                          </div>
                          <div className="shrink-0 flex flex-col items-end gap-0.5">
                            {price}
                            {stock}
                          </div>
                        </>
                      )}
                    </button>
                  );
                })}
                {filtered.length > showCount && (
                  <div className={cn('py-2 text-center text-xs text-muted-foreground', view === 'grid' && 'col-span-full')}>
                    Showing {fmt(showCount)} of {fmt(filtered.length)}. Type more of the name or code to narrow it, or{' '}
                    <button type="button" onClick={() => setShowCount((n) => n + SHOW_STEP)} className="font-medium text-primary hover:underline">
                      show more
                    </button>
                    .
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* Cart */}
          <Card className="p-4 lg:sticky lg:top-20">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <ShoppingCart className="h-4 w-4" /> Cart
                {cart.length > 0 && <Pill tone="blue">{cart.length}</Pill>}
              </h3>
              {cart.length > 0 && (
                <button onClick={clearCart} className="text-xs text-muted-foreground hover:text-[#9b2626]">
                  Clear
                </button>
              )}
            </div>

            {done && (
              <div className="mb-3 rounded-lg border border-[#1a7a4a]/20 bg-[#e8f5ee] px-3 py-2.5 text-sm text-[#1a7a4a]">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                  <span>
                    Sale #{done.id} completed — <b>{money(done.total)}</b>.
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-4">
                  <button
                    onClick={() => printReceipt(done.receipt)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1a7a4a] hover:underline"
                  >
                    <Printer className="h-3.5 w-3.5" /> Print receipt
                  </button>
                  {/* A sale still queued on the device has no shop reference to reprint against. */}
                  {typeof done.id === 'number' && (
                    <button
                      onClick={() => reprintSale(done.id as number, user?.name)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1a7a4a] hover:underline"
                      title="Prints a copy stamped DUPLICATE and records it in the audit log"
                    >
                      <Printer className="h-3.5 w-3.5" /> Duplicate copy
                    </button>
                  )}
                </div>
              </div>
            )}

            {error && (
              <div className="mb-3">
                <Alert tone="red">{error}</Alert>
              </div>
            )}

            {cart.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">No items yet. Tap a product to add it.</p>
            ) : (
              <div className="space-y-2 max-h-[34vh] overflow-y-auto pr-1">
                {cart.map((l) => {
                  const book = (stock ?? []).find((s) => s.bookId === l.bookId)?.book;
                  const base = book?.unit || 'Piece';
                  return (
                  <div key={l.key} className="rounded-lg border border-border p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground truncate">{l.title}</div>
                        <div className="text-[11px] text-muted-foreground font-mono">{l.sku}</div>
                      </div>
                      <button onClick={() => removeLine(l.key)} aria-label="Remove line" title="Remove line" className="text-muted-foreground hover:text-[#9b2626]">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    {!!book?.packs?.length && (
                      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={`Sell ${l.title} by`}>
                        {[{ unit: null as string | null, size: 1 }, ...book.packs].map((u) => {
                          const on = l.unit === u.unit;
                          // The shelf must hold one whole pack besides the product's other lines.
                          const fits = l.available - piecesOf(cart, l.bookId, l.key) >= u.size;
                          return (
                            <button
                              key={u.unit ?? ''}
                              type="button"
                              onClick={() => changeUnit(l, u.unit)}
                              disabled={!on && !fits}
                              aria-pressed={on}
                              title={!on && !fits ? `Fewer than ${u.size} left` : undefined}
                              className={cn(
                                'rounded-md border px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
                                on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-foreground hover:border-primary',
                              )}
                            >
                              {u.unit ? `${u.unit} (${u.size})` : base}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="inline-flex items-center rounded-lg border border-border">
                        <button className="p-1.5 hover:bg-muted" onClick={() => setQty(l.key, l.quantity - 1)}>
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <input
                          value={l.quantity}
                          onChange={(e) => setQty(l.key, Number(e.target.value) || 0)}
                          className="w-10 text-center text-sm bg-transparent outline-none"
                        />
                        <button className="p-1.5 hover:bg-muted disabled:opacity-40" disabled={l.quantity >= maxQty(cart, l)} onClick={() => setQty(l.key, l.quantity + 1)}>
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span>@</span>
                        <PriceInput
                          value={l.unitPrice}
                          min={canSellBelow ? 0 : l.minPrice}
                          label={`Price of ${l.title}`}
                          title={canSellBelow ? `Set price ${money(l.minPrice)}` : `Minimum ${money(l.minPrice)}`}
                          onPrice={(p) => setPrice(l.key, p)}
                          onRefused={(p) => refusePrice(l, p)}
                          className={cn(
                            'w-20 text-right rounded-md border bg-background px-1.5 py-1 text-sm font-mono outline-none focus:border-primary',
                            l.unitPrice > l.minPrice ? 'border-[#1a7a4a]' : l.unitPrice < l.minPrice ? 'border-[#c98a1b]' : 'border-input',
                          )}
                        />
                      </div>
                    </div>
                    {l.unitPrice > l.minPrice && (
                      <div className="mt-1 text-right text-[11px] text-muted-foreground">Set price {money(l.minPrice)}</div>
                    )}
                    {l.unitPrice < l.minPrice && (
                      <div className="mt-1 text-right text-[11px] font-medium text-[#8a5a00]">Below the set price {money(l.minPrice)}</div>
                    )}
                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">{l.unit ? `${fmt(l.quantity)} ${l.unit} = ${fmt(l.quantity * l.size)} ${base}` : ''}</span>
                      <span className="text-sm font-semibold font-mono text-foreground">{money(l.quantity * l.unitPrice)}</span>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}

            <div className="mt-4 space-y-3 border-t border-border pt-4">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">Payment method</label>
                <Select2
                  value={method}
                  onChange={(v) => setMethod(v as PaymentMethod)}
                  options={PAYMENT_METHODS.map((m) => ({ value: m, label: m }))}
                  searchable={false}
                />
              </div>

              {method === 'MPESA' && !stkLive && (
                <FormField label="M-Pesa transaction code" hint="Ask the customer for the M-Pesa message and type its code." error={codeError}>
                  <Input
                    placeholder="e.g. SLK4H7XY2Q"
                    value={mpesaCode}
                    onChange={(e) => setMpesaCode(e.target.value.replace(/\s+/g, '').toUpperCase())}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono tracking-wider"
                  />
                </FormField>
              )}

              {method === 'MPESA' && stkLive && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Customer M-Pesa number</label>
                  <Input inputMode="tel" placeholder="07XX XXX XXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
              )}

              {method === 'CASH' && cart.length > 0 && (
                <div className="flex items-center gap-2">
                  <Input type="number" placeholder="Cash received" value={cashGiven} onChange={(e) => setCashGiven(e.target.value)} />
                  <div className="text-right text-xs text-muted-foreground w-28 shrink-0">
                    Change
                    <div className={cn('text-sm font-semibold font-mono', change < 0 ? 'text-[#9b2626]' : 'text-foreground')}>{money(Math.max(0, change))}</div>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <label htmlFor="pos-discount" className="text-xs font-medium text-muted-foreground shrink-0 w-20">Discount</label>
                  <div className="relative flex-1">
                    <Input
                      id="pos-discount"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      max={byAmount ? maxDiscountAmount : (maxDiscountPct ?? 100)}
                      step={byAmount ? 'any' : '0.5'}
                      placeholder="0"
                      value={discount}
                      onChange={(e) => setDiscount(e.target.value)}
                      disabled={cart.length === 0}
                      className="font-mono text-right"
                    />
                  </div>
                  <div className="inline-flex shrink-0 rounded-lg border border-border bg-muted/40 p-0.5" role="group" aria-label="Discount as">
                    {([['pct', '%', 'Percentage'], ['amount', 'KES', 'Amount in shillings']] as const).map(([m, text, name]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => changeDiscountMode(m)}
                        aria-pressed={discountMode === m}
                        aria-label={name}
                        title={name}
                        className={cn(
                          'h-9 min-w-[2.75rem] px-2 rounded-md text-sm font-medium transition-colors',
                          discountMode === m ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground hover:bg-background',
                        )}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
                {discountCapped ? (
                  <p className="text-xs text-[#9b2626]">
                    You can discount at most {maxDiscountPct}%{byAmount ? ` (${money(maxDiscountAmount)})` : ''}. {money(discountAmount)} is applied. Ask a manager for more.
                  </p>
                ) : discountInvalid ? (
                  <p className="text-xs text-[#9b2626]">{byAmount ? `The discount is more than the sale (${money(subtotal)}).` : 'A discount can be at most 100%.'} Correct it to complete the sale.</p>
                ) : discountAmount > 0 ? (
                  <p className="text-xs text-muted-foreground text-right">{pctLabel(discountPct)}% of {money(subtotal)} = {money(discountAmount)}</p>
                ) : null}
                {discountLarge && (
                  <p role="alert" className="text-xs font-medium text-[#8a5a00] bg-[#fdf3e0] border border-[#e8c98a] rounded-md px-2 py-1.5">
                    That is more than half off ({pctLabel(discountPct)}%). Check the discount before completing the sale.
                  </p>
                )}
                {discountAmount > 0 && (
                  <Input
                    placeholder="Reason for the discount"
                    value={discountReason}
                    onChange={(e) => setDiscountReason(e.target.value)}
                    maxLength={190}
                    className="text-xs"
                  />
                )}
              </div>

              {discountAmount > 0 && (
                <div className="space-y-1 text-sm">
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span>Subtotal</span>
                    <span className="font-mono">{money(subtotal)}</span>
                  </div>
                  <div className="flex items-center justify-between text-[#9b2626]">
                    <span>Discount ({pctLabel(discountPct)}%)</span>
                    <span className="font-mono">−{money(discountAmount)}</span>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between text-base font-semibold">
                <span>Total</span>
                <span className="font-mono">{money(total)}</span>
              </div>

              <Button className="w-full" size="md" onClick={checkout} loading={submitting} disabled={cart.length === 0 || offline.expired || mpesa.stage !== 'idle' || discountInvalid}>
                {method === 'MPESA' && !stkLive ? (
                  'Record M-Pesa sale'
                ) : method === 'MPESA' ? (
                  <>
                    <Smartphone className="h-4 w-4" /> Charge via M-Pesa
                  </>
                ) : (
                  'Complete sale'
                )}
              </Button>
              <Link to="/sales" className="block text-center text-xs text-muted-foreground hover:text-foreground">
                View recent sales
              </Link>
            </div>
          </Card>
        </div>
      )}

      {/* Second, deliberate click before anything is recorded. */}
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Record this sale?"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Go back
            </Button>
            <Button onClick={confirmSale} loading={submitting}>
              {method === 'MPESA' && stkLive ? 'Yes, send M-Pesa prompt' : 'Yes, record sale'}
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Total</span>
            <span className="font-mono text-base font-semibold">{money(total)}</span>
          </div>
          {discountAmount > 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Discount</span>
              <span className="font-mono text-[#9b2626]">
                {pctLabel(discountPct)}% · −{money(discountAmount)}
              </span>
            </div>
          )}
          {discountLarge && (
            <Alert tone="amber">This sale has a discount of more than 50%. Make sure that is intended.</Alert>
          )}
          {belowLines.length > 0 && (
            <Alert tone="amber">
              {belowLines.length === 1 ? `${belowLines[0].title} is` : `${belowLines.length} items are`} below the set price, {money(belowBy)} less in all. This is recorded in the activity log.
            </Alert>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">Items</span>
            <span>{cart.reduce((n, l) => n + l.quantity * l.size, 0)} ({cart.length} line{cart.length === 1 ? '' : 's'})</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Payment</span>
            <span>{method === 'MPESA' ? 'M-Pesa' : method === 'CASH' ? 'Cash' : 'Card'}</span>
          </div>
          {method === 'MPESA' && !stkLive && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">M-Pesa code</span>
              <span className="font-mono">{mpesaCode}</span>
            </div>
          )}
          {method === 'CASH' && cashGiven && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Cash received · change</span>
              <span className="font-mono">{money(num(cashGiven))} · {money(Math.max(0, change))}</span>
            </div>
          )}
          {branch && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Branch</span>
              <span>{branch.name}</span>
            </div>
          )}
        </div>
      </Modal>

      {/* M-Pesa STK push status */}
      <Modal
        open={mpesa.stage !== 'idle'}
        onClose={mpesa.stage === 'waiting' || mpesa.stage === 'pushing' ? cancelMpesa : () => setMpesa({ stage: 'idle' })}
        title="M-Pesa payment"
        footer={
          mpesa.stage === 'failed' ? (
            <>
              <Button variant="outline" onClick={() => setMpesa({ stage: 'idle' })}>
                Close
              </Button>
              <Button onClick={startMpesa}>Try again</Button>
            </>
          ) : mpesa.stage === 'waiting' || mpesa.stage === 'pushing' ? (
            <Button variant="outline" onClick={cancelMpesa}>
              Cancel
            </Button>
          ) : undefined
        }
      >
        <div className="flex flex-col items-center text-center gap-3 py-4">
          {(mpesa.stage === 'pushing' || mpesa.stage === 'waiting') && <Loader2 className="h-10 w-10 animate-spin text-primary" />}
          {mpesa.stage === 'success' && <CheckCircle2 className="h-10 w-10 text-[#1a7a4a]" />}
          {mpesa.stage === 'failed' && <XCircle className="h-10 w-10 text-[#9b2626]" />}

          <div className="text-sm text-foreground">
            {mpesa.stage === 'pushing' && 'Sending payment request…'}
            {mpesa.stage === 'waiting' && (mpesa.message || 'Waiting for the customer to enter their M-Pesa PIN…')}
            {mpesa.stage === 'success' && 'Payment received. Finalising sale…'}
            {mpesa.stage === 'failed' && (mpesa.message || 'Payment failed.')}
          </div>

          {mpesa.stage === 'waiting' && (
            <div className="text-xs text-muted-foreground">
              <div>
                <b className="font-mono">{money(total)}</b> to {phone}
              </div>
              {mpesa.mock && <div className="text-[#8a5a00] mt-1">Simulated payment — confirming automatically…</div>}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
