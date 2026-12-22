import { useSyncExternalStore } from 'react';

/**
 * Whether this app runs on a branch laptop. The Sync now button, on every page, asks the
 * server and says so here. The answer is remembered in this browser, so later visits know from
 * the start and a form never disappears under someone typing. Before the first answer: not a
 * laptop (the server refuses anyway).
 */
const KEY = 'bookshop_laptop';
const remembered = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};
let laptop = remembered();
const listeners = new Set<() => void>();

export function setLaptop(is: boolean) {
  if (is === laptop) return;
  laptop = is;
  try {
    if (is) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: asked again next visit */
  }
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** Shown wherever a laptop leaves out editing products or prices. */
export const LAPTOP_PRODUCTS =
  'Products and prices are changed on the main website, www.booklabbookshop.co.ke. The change then reaches this laptop by itself at its next sync.';

/** Beside the "on website" buttons, for those who have them. */
export const LAPTOP_ON_WEBSITE =
  'The buttons marked "on website" open it in a new tab; sign in there if asked. Close that tab (Ctrl+W) to come back here.';

export const LAPTOP_SUPPLIERS = 'Suppliers are added and changed on the main website, www.booklabbookshop.co.ke. Then press Sync now here.';

/**
 * The same page on the main website, where products and prices are changed. A product is found
 * there by its code: its id on a laptop is not the website's.
 */
export const MAIN_SITE = 'https://www.booklabbookshop.co.ke';
export const onWebsite = (path: string) => `${MAIN_SITE}${path}`;
export const productOnWebsite = (sku: string) => onWebsite(`/products/sku/${encodeURIComponent(sku)}/edit`);

export const LAPTOP_UNITS = 'Units are changed on the main website, www.booklabbookshop.co.ke. The change then reaches this laptop by itself.';

export const useLaptop = () => useSyncExternalStore(subscribe, () => laptop);

/**
 * What a laptop's lists hold: its own records only; those and its branch's website sales and
 * expenses; every branch's (the head-office laptop); or every branch's but still arriving. Null on
 * the website and until the server has answered.
 */
export type Holds = 'own' | 'branch' | 'loading' | 'all';
export interface Coverage {
  holds: Holds;
  /** Records made elsewhere: as of when, from when (`branch` only), and how many could not be copied. */
  recordsAt: string | null;
  recordsFrom?: string | null;
  leftOut: number;
}
let coverage: Coverage | null = null;
export function setCoverage(c: Coverage | null) {
  if (c?.holds === coverage?.holds && c?.recordsAt === coverage?.recordsAt && c?.recordsFrom === coverage?.recordsFrom && c?.leftOut === coverage?.leftOut) return;
  coverage = c && { holds: c.holds, recordsAt: c.recordsAt, recordsFrom: c.recordsFrom, leftOut: c.leftOut };
  listeners.forEach((f) => f());
}
export const useCoverage = () => useSyncExternalStore(subscribe, () => coverage);

/** A laptop that belongs to one branch, not the head-office one. Until it has said which, taken as a branch's. */
export const useBranchLaptop = () => {
  const holds = useCoverage()?.holds;
  return useLaptop() && holds !== 'all' && holds !== 'loading';
};

/** "16 Dec 2026, 15:55", in the laptop's own time. */
export function syncedWhen(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${date}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** On a laptop, a record made elsewhere has a negative id: the website's, negated. It can only be viewed. */
export const isCopy = (r: { id: number } | null | undefined) => !!r && r.id < 0;
export const COPY_NOTE = 'This was recorded on the website or at another branch, so it can only be viewed here. Change it on www.booklabbookshop.co.ke.';

/** "#12", or "Web #59" for the website's sale 59, which is not this laptop's sale 59. */
export const saleNo = (id: number) => (id < 0 ? `Web #${-id}` : `#${id}`);

/** To sort by: the website's numbers in order, then this laptop's. */
export const saleOrder = (id: number) => (id < 0 ? -id - 1e10 : id);
