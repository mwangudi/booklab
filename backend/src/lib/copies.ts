import type { FastifyReply } from 'fastify';

/**
 * On the head-office laptop, records made elsewhere are copies with a negative id (see
 * sync-runner/history.ts). Changing one there would disagree with the main system, or send a
 * stale version over it; so it is refused. Every other install has only positive ids.
 */
export const isCopy = (id: number | null | undefined): boolean => id != null && id < 0;

/** Sends the refusal and returns true when the record is a copy. */
export function refuseCopy(reply: FastifyReply, id: number | null | undefined): boolean {
  if (!isCopy(id)) return false;
  reply.code(409).send({ error: 'This was recorded on the website or at another branch, so it can only be viewed here. Change it on www.booklabbookshop.co.ke.' });
  return true;
}

/** "#12", or "Web #59" for a copy of the website's sale 59. */
export const saleNo = (id: number): string => (id < 0 ? `Web #${-id}` : `#${id}`);
