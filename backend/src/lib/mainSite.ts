import type { FastifyReply, FastifyRequest } from 'fastify';
import { SYNC_ROLE } from './outbox.js';
import { isHeadOfficeToken } from './docNumber.js';

/**
 * Products and prices, the catalogue's and each branch's own, come down to a laptop from the
 * main system and are never sent up. A change made on a laptop would look saved, reach nobody
 * else, and be overwritten by the next change from the main system; so it is refused.
 */
export const onLaptop = SYNC_ROLE === 'branch';
export const PRODUCTS_ON_MAIN_SITE =
  'Change products and prices on the main website, not on a branch laptop: a change made here would not reach the website or the other branches. Laptops receive it by themselves.';

export async function mainSiteOnly(_req: FastifyRequest, reply: FastifyReply) {
  if (onLaptop) return reply.code(409).send({ error: PRODUCTS_ON_MAIN_SITE });
}

/**
 * Suppliers come down only, like products. One added on a laptop is unknown to the main system,
 * which then refuses its goods receipts, and the laptop's stock figures stop updating.
 */
export async function suppliersOnMainSite(_req: FastifyRequest, reply: FastifyReply) {
  if (onLaptop) return reply.code(409).send({ error: 'Add or change suppliers on www.booklabbookshop.co.ke, then press Sync now here. A change made on a laptop would not reach the website.' });
}

/**
 * A transfer changes two branches, and a branch laptop may send only its own: the main system
 * would refuse the other half. The head-office laptop may send both.
 */
export async function transfersNotOnBranchLaptop(_req: FastifyRequest, reply: FastifyReply) {
  if (onLaptop && !isHeadOfficeToken()) {
    return reply.code(409).send({ error: 'Transfer stock on www.booklabbookshop.co.ke, not on a branch laptop: a laptop cannot add stock to another branch. This laptop shows the new quantity after its next sync.' });
  }
}
