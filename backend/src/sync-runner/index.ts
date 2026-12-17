import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { pushOutbox, pullMaster } from './runner.js';
import { pressCount, problemOf, recordRound, waitForNextRound, type SyncProblem } from '../lib/syncStatus.js';
import { pullHistory } from './history.js';
import { queueMissedCustomers } from '../lib/customerSync.js';
import { queueMissedReversals } from '../lib/outbox.js';
import { isHeadOfficeToken, LAPTOP_DOC_CODE } from '../lib/docNumber.js';

/** Branch sync daemon. Env: CLOUD_URL, SYNC_TOKEN, BRANCH_DATABASE_URL, SYNC_LOOP=1, SYNC_INTERVAL_MS. */
const CLOUD = process.env.CLOUD_URL ?? 'http://127.0.0.1:4000';
const TOKEN = process.env.SYNC_TOKEN ?? '';
const BRANCH_URL = process.env.BRANCH_DATABASE_URL ?? process.env.DATABASE_URL;
const LOOP = process.env.SYNC_LOOP === '1';
const INTERVAL = Number(process.env.SYNC_INTERVAL_MS ?? 60000);

async function cycle(branch: PrismaClient, caughtUp: boolean) {
  // Push first: the cloud's stock figures are only trustworthy once it has seen
  // everything this branch sold offline.
  const push = await pushOutbox(branch, CLOUD, TOKEN);
  const pending = await branch.outbox.count({ where: { syncedAt: null } });
  const pull = await pullMaster(branch, CLOUD, TOKEN, pending === 0);
  // After the pull, and only a whole one: it brings the products and customers these records name.
  // Not before earlier reversals are queued, or the main system's copy would undo them here.
  const history = caughtUp && isHeadOfficeToken(TOKEN) && pull.complete ? await pullHistory(branch, CLOUD, TOKEN) : undefined;
  return { push, pull, pending, history };
}

async function main() {
  if (!TOKEN) throw new Error('SYNC_TOKEN is required');
  // A head-office laptop without its own number code would mint numbers that clash with a
  // till's; refuse to sync at all until it is set, so the mistake shows at install time.
  if (isHeadOfficeToken(TOKEN) && !LAPTOP_DOC_CODE) {
    throw new Error('Head-office token but no SYNC_DOC_CODE: add SYNC_DOC_CODE=ADM to backend/.env, then restart the services.');
  }
  const branch = new PrismaClient(BRANCH_URL ? { datasources: { db: { url: BRANCH_URL } } } : undefined);
  let answered = 0;
  let caughtUp = false;
  try {
    do {
      // Read before the round starts: a press during it is answered by the next one.
      answered = await pressCount(branch).catch(() => answered);
      let problem: SyncProblem | null = null;
      if (!caughtUp) {
        try {
          const n = await queueMissedCustomers(branch);
          if (n > 0) console.log(`queued ${n} customer(s) added here before laptops sent them`);
          const r = await queueMissedReversals(branch);
          if (r > 0) console.log(`queued ${r} payment reversal(s) made here before laptops sent them`);
          caughtUp = true;
        } catch (e) {
          // Tried again next round; never a reason for the syncing itself to stop.
          console.error('earlier changes made here not queued:', (e as Error).message);
        }
      }
      try {
        const round = await cycle(branch, caughtUp);
        console.log(new Date().toISOString(), JSON.stringify(round));
        // Only part of the changes came down: the next round carries on.
        if (!round.pull.complete) problem = 'failed';
      } catch (e) {
        console.error(new Date().toISOString(), 'sync error:', (e as Error).message);
        problem = problemOf(e);
      }
      // For the Sync now button; never a reason for the syncing itself to stop.
      await recordRound(branch, answered, problem).catch((e) => console.error('sync status not saved:', (e as Error).message));
      if (LOOP) await waitForNextRound(branch, answered, INTERVAL);
    } while (LOOP);
  } finally {
    await branch.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
