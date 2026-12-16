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
  'Products and prices are changed on the main website, www.booklabbookshop.co.ke. The change then reaches this laptop by itself.';

export const LAPTOP_UNITS = 'Units are changed on the main website, www.booklabbookshop.co.ke. The change then reaches this laptop by itself.';

export const useLaptop = () => useSyncExternalStore(subscribe, () => laptop);
