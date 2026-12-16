import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { setLaptop } from '../lib/laptop';
import { cn } from '../lib/utils';

/** GET /api/sync/status. The website answers only `laptop: false`. */
interface LaptopStatus {
  laptop: true;
  lastSuccessAt: string | null;
  lastRoundAt: string | null;
  problem: 'offline' | 'refused' | 'failed' | null;
  waiting: boolean;
  pending: number;
  refused: { entity: string; error: string } | null;
}
type Status = LaptopStatus | { laptop: false };

/** How long to wait for the sync service before saying it is not answering. */
const GIVE_UP_MS = 60_000;

const items = (n: number) => `${n} item${n === 1 ? '' : 's'}`;

/** "16 Dec 2026, 15:55", in the laptop's own time. */
function when(iso: string | null): string {
  if (!iso) return 'Never synced';
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${date}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

function outcome(s: LaptopStatus, canManage: boolean): { tone: 'good' | 'bad'; text: string } {
  const held = s.pending > 0 ? ` ${items(s.pending)} waiting on this laptop; nothing is lost.` : '';
  if (s.problem === 'offline') return { tone: 'bad', text: `Could not reach the main system. Check the internet.${held} It will sync by itself when the connection is back.` };
  if (s.problem === 'refused') return { tone: 'bad', text: `The main system refused this laptop's sync token. An admin needs to issue a new one on the website, under Branch sync.${held}` };
  if (s.problem === 'failed') return { tone: 'bad', text: `The sync did not finish. It will try again in a minute.${held}` };
  if (s.refused) {
    const why = canManage && s.refused.error ? ` Reason for the first (${s.refused.entity}): ${s.refused.error}` : ' Tell a manager.';
    return { tone: 'bad', text: `The main system did not accept everything${s.pending > 0 ? `: ${items(s.pending)} still waiting` : ''}, so stock was not updated.${why}` };
  }
  if (s.pending > 0) return { tone: 'good', text: `Synced. ${items(s.pending)} recorded since will go in the next minute.` };
  return { tone: 'good', text: 'Synced. All sales, stock changes and documents here have been sent, and the latest products, prices and stock received. Reopen a page to see new figures.' };
}

/**
 * Branch laptops only: when this laptop last exchanged data with the main system, how much is
 * waiting, and a button to do it now rather than at the next minute.
 */
export function SyncButton() {
  const { canManage } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const alive = useRef(true);

  const read = useCallback(async () => {
    const s = await api.get<Status>('/api/sync/status');
    setLaptop(s.laptop);
    if (alive.current) setStatus(s);
    return s;
  }, []);

  useEffect(() => {
    alive.current = true;
    void read().catch(() => undefined);
    return () => {
      alive.current = false;
    };
  }, [read]);

  // The website is told once that it is not a laptop, and does not ask again. No answer yet
  // (the laptop may still be starting up): ask again sooner.
  const every = status === null ? 5_000 : status.laptop ? 30_000 : null;
  useEffect(() => {
    if (every === null) return;
    const t = window.setInterval(() => void read().catch(() => undefined), every);
    return () => window.clearInterval(t);
  }, [every, read]);

  // Good news goes away by itself; a problem stays until closed.
  useEffect(() => {
    if (message?.tone !== 'good') return;
    const t = window.setTimeout(() => setMessage(null), 10_000);
    return () => window.clearTimeout(t);
  }, [message]);

  const sync = async () => {
    setSyncing(true);
    setMessage(null);
    try {
      await api.post('/api/sync/now');
      const until = performance.now() + GIVE_UP_MS;
      while (alive.current && performance.now() < until) {
        await new Promise((r) => setTimeout(r, 1000));
        // One check that fails is no news about the sync itself: ask again.
        const s = await read().catch(() => null);
        if (s?.laptop && !s.waiting) {
          if (alive.current) setMessage(outcome(s, canManage));
          return;
        }
      }
      if (alive.current) setMessage({ tone: 'bad', text: 'The sync has not finished after a minute. The internet may be very slow, or the sync service on this laptop has stopped: restart the laptop, and if it happens again tell an admin.' });
    } catch (err) {
      if (alive.current) setMessage({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not start the sync. Try again.' });
    } finally {
      if (alive.current) setSyncing(false);
    }
  };

  if (!status?.laptop) return null;
  const trouble = !!status.problem || !!status.refused;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={sync}
        disabled={syncing}
        aria-label="Sync now"
        title={`Last synced: ${when(status.lastSuccessAt)}${status.pending ? `, ${items(status.pending)} waiting` : ''}. Press to sync now.`}
        className={cn(
          'flex h-10 items-center gap-2 rounded-lg border px-2.5 text-left hover:bg-muted disabled:cursor-wait',
          trouble ? 'border-[#8a5a00]/40 text-[#8a5a00]' : 'border-border text-muted-foreground hover:text-foreground',
        )}
      >
        <RefreshCw className={cn('h-4 w-4 shrink-0', syncing && 'animate-spin')} />
        <span className="hidden md:flex flex-col leading-tight">
          <span className="text-xs font-medium text-foreground">{syncing ? 'Syncing…' : 'Sync now'}</span>
          <span className="text-[11px] whitespace-nowrap">{status.lastSuccessAt ? `Last: ${when(status.lastSuccessAt)}` : 'Never synced'}</span>
        </span>
        {status.pending > 0 && (
          <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#8a5a00] px-1.5 text-[11px] font-semibold text-white">{status.pending}</span>
        )}
      </button>
      {message && (
        <div
          role="status"
          className={cn(
            'fixed inset-x-3 top-16 z-40 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-80',
            message.tone === 'good' ? 'border-[#1a7a4a]/30 bg-[#e8f5ee] text-[#1a7a4a]' : 'border-[#8a5a00]/30 bg-[#fdf3e0] text-[#8a5a00]',
          )}
        >
          <span className="min-w-0 flex-1 break-words">
            {message.text}
            <span className="mt-1 block text-xs font-medium">Last synced: {when(status.lastSuccessAt)}</span>
          </span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Close" className="shrink-0 rounded p-0.5 hover:bg-black/5">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
