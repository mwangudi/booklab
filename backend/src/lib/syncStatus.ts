import type { PrismaClient } from '@prisma/client';
import { isHeadOfficeToken } from './docNumber.js';

/**
 * How the app on a branch laptop and its sync service talk: two rows in SyncState.
 * The service is a separate program, and only it ever syncs, so "Sync now" can never run
 * beside the every-minute sync. The button leaves a request; the service, between rounds,
 * looks for one each second.
 *
 * - `sync:request`: cursor = how many times Sync now has been pressed.
 * - `sync:status`:  cursor = `<presses the last round answered>:<problem, or blank>`,
 *                   lastPushedAt = when that round ended, lastPulledAt = end of the last good one.
 *
 * Presses are counted, not timed, because a laptop's clock can be wrong and then be corrected.
 */
type Db = Pick<PrismaClient, 'syncState' | 'outbox'>;
const REQUEST = 'sync:request';
const STATUS = 'sync:status';

/** Why a round failed: no connection, this laptop's token refused, or anything else. */
export type SyncProblem = 'offline' | 'refused' | 'failed';

export function problemOf(e: unknown): SyncProblem {
  const message = e instanceof Error ? e.message : String(e);
  const status = Number(/failed: (\d{3})\b/.exec(message)?.[1]);
  if (status === 401 || status === 403) return 'refused';
  // fetch() throws a TypeError with a cause when nothing answers or the line drops; a gateway
  // error is the server being down.
  const noAnswer = e instanceof TypeError && (message === 'fetch failed' || e.cause !== undefined);
  if (noAnswer || status === 502 || status === 503 || status === 504) return 'offline';
  return 'failed';
}

/** How many times Sync now has been pressed. */
export async function pressCount(db: Db): Promise<number> {
  return Number((await db.syncState.findUnique({ where: { entity: REQUEST } }))?.cursor ?? 0) || 0;
}

/** Ask the service to sync now. However many presses come during a round, one more round answers them all. */
export async function requestSync(db: Db): Promise<void> {
  const cursor = String((await pressCount(db)) + 1);
  await db.syncState.upsert({ where: { entity: REQUEST }, create: { entity: REQUEST, cursor }, update: { cursor } });
}

export async function recordRound(db: Db, answered: number, problem: SyncProblem | null): Promise<void> {
  const now = new Date();
  const fields = { cursor: `${answered}:${problem ?? ''}`, lastPushedAt: now, ...(problem ? {} : { lastPulledAt: now }) };
  await db.syncState.upsert({ where: { entity: STATUS }, create: { entity: STATUS, ...fields }, update: fields });
}

async function readStatus(db: Db) {
  const row = await db.syncState.findUnique({ where: { entity: STATUS } });
  const [answered, problem] = (row?.cursor ?? '').split(':');
  return {
    answered: Number(answered) || 0,
    problem: (problem || null) as SyncProblem | null,
    endedAt: row?.lastPushedAt ?? null,
    lastSuccessAt: row?.lastPulledAt ?? null,
  };
}

/** What the Sync now button shows. */
export async function syncStatus(db: Db) {
  const [pressed, status, pending, refused, loaded, left, from] = await Promise.all([
    pressCount(db),
    readStatus(db),
    // Sales, stock and documents. The activity log travels too, but a sign-in is not work waiting.
    db.outbox.count({ where: { syncedAt: null, NOT: { entity: 'auditLog' } } }),
    // Sent, but turned down by the main system; these are tried again every round.
    db.outbox.findFirst({ where: { syncedAt: null, attempts: { gt: 0 } }, orderBy: { id: 'asc' }, select: { entity: true, lastError: true } }),
    db.syncState.findUnique({ where: { entity: 'history:loaded' } }),
    db.syncState.findUnique({ where: { entity: 'history:left-out' } }),
    db.syncState.findUnique({ where: { entity: 'history:from' } }),
  ]);
  return {
    laptop: true as const,
    /**
     * What its lists hold. Head office: every branch's records, once loaded. A branch laptop: its
     * own records, and once loaded (`branch`) its branch's website sales and expenses too.
     */
    holds: isHeadOfficeToken() ? (loaded ? ('all' as const) : ('loading' as const)) : loaded ? ('branch' as const) : ('own' as const),
    /** `branch` only: website records from before this are not here. */
    recordsFrom: from?.cursor ?? null,
    /** When records made elsewhere were last brought up to date, and how many could not be stored here. */
    recordsAt: loaded?.lastPulledAt ?? null,
    leftOut: Object.values(JSON.parse(left?.cursor || '{}') as Record<string, { uuids: string[] }>).reduce((n, l) => n + l.uuids.length, 0),
    lastSuccessAt: status.lastSuccessAt,
    lastRoundAt: status.endedAt,
    problem: status.problem,
    /** Pressed, and no round has begun and ended since. */
    waiting: pressed > status.answered,
    pending,
    refused: refused ? { entity: refused.entity, error: (refused.lastError ?? '').slice(0, 200) } : null,
  };
}

/** Between rounds: wait out the interval, or less when Sync now is pressed. */
export async function waitForNextRound(db: Db, answered: number, intervalMs: number, pollMs = 1000): Promise<void> {
  // performance.now() keeps counting evenly when the laptop's clock is corrected; Date.now() does not.
  const until = performance.now() + intervalMs;
  while (performance.now() < until) {
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, until - performance.now()))));
    // A busy database is no reason to stop: look again next time.
    const pressed = await pressCount(db).catch(() => 0);
    if (pressed > answered) return;
  }
}
