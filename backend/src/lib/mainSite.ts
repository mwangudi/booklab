import type { FastifyReply, FastifyRequest } from 'fastify';
import { SYNC_ROLE } from './outbox.js';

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
