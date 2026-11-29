import { useCallback, useEffect, useRef, useState } from 'react';

/** Sign out after this long without any mouse, keyboard or touch activity. */
export const IDLE_LIMIT_MS = 15 * 60 * 1000;
/** Show a "still there?" warning this long before signing out. */
export const IDLE_WARNING_MS = 60 * 1000;

/** Shared across tabs, so working in one tab keeps the others signed in too. */
const ACTIVITY_KEY = 'bookshop_last_activity';
/** Read by the login page to explain why the person is there. */
export const IDLE_FLAG_KEY = 'bookshop_idle_logout';

const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'touchstart', 'wheel', 'scroll'] as const;

const readActivity = (): number => {
  try {
    const v = Number(localStorage.getItem(ACTIVITY_KEY));
    return Number.isFinite(v) && v > 0 ? v : Date.now();
  } catch {
    return Date.now();
  }
};

const writeActivity = (at: number) => {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    /* private mode: the in-memory value still works for this tab */
  }
};

/**
 * Tracks inactivity for a signed-in person. Returns the seconds left while the warning is
 * showing (null otherwise; 0 while a due sign-out waits for the connection) and `stayActive` to dismiss it. Calls `onTimeout` once the limit
 * is reached. Times are compared against the clock, so a laptop that slept past the limit
 * signs out as soon as it wakes.
 *
 * While the browser is offline the sign-out is held back: a cloud till could not sign in
 * again until the connection returns, and would be unable to sell meanwhile.
 */
export function useIdleLogout(onTimeout: () => void): { secondsLeft: number | null; stayActive: () => void } {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const lastRef = useRef(Date.now());
  const lastWriteRef = useRef(0);
  const warningRef = useRef(false);
  const firedRef = useRef(false);
  const timeoutRef = useRef(onTimeout);
  timeoutRef.current = onTimeout;

  const touch = useCallback(() => {
    const now = Date.now();
    lastRef.current = now;
    // Share it with other tabs at most every 5s; activity fires many times a second.
    if (now - lastWriteRef.current > 5000) {
      lastWriteRef.current = now;
      writeActivity(now);
    }
  }, []);

  const stayActive = useCallback(() => {
    const now = Date.now();
    lastRef.current = now;
    lastWriteRef.current = now;
    writeActivity(now);
    warningRef.current = false;
    setSecondsLeft(null);
  }, []);

  useEffect(() => {
    const now = Date.now();
    lastRef.current = now;
    lastWriteRef.current = now;
    writeActivity(now);

    const onActivity = () => {
      // Once the warning is up, only its button counts, so a stray scroll doesn't hide it.
      if (!warningRef.current) touch();
    };
    // Capture phase, so a page that stops an event from bubbling still counts as activity.
    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, onActivity, { passive: true, capture: true });

    const tick = () => {
      if (firedRef.current) return;
      const now = Date.now();
      // Never later than now: if the clock was put back, a "future" time would postpone the sign-out.
      const last = Math.min(Math.max(lastRef.current, readActivity()), now);
      lastRef.current = last;
      const left = IDLE_LIMIT_MS - (now - last);
      if (left <= 0) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          // Held back until the connection returns; the warning says so.
          warningRef.current = true;
          setSecondsLeft(0);
          return;
        }
        warningRef.current = false;
        firedRef.current = true;
        setSecondsLeft(null);
        timeoutRef.current();
        return;
      }
      if (left <= IDLE_WARNING_MS) {
        warningRef.current = true;
        setSecondsLeft(Math.ceil(left / 1000));
      } else if (warningRef.current) {
        // Activity in another tab pushed the deadline back.
        warningRef.current = false;
        setSecondsLeft(null);
      }
    };
    const id = window.setInterval(tick, 1000);
    const onVisible = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', tick);

    return () => {
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity, { capture: true });
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', tick);
    };
  }, [touch]);

  return { secondsLeft, stayActive };
}
