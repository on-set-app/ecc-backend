import type { Prisma } from "@prisma/client";

import { ConversationStatuses } from "@shared";

// =============================================================================
// Close every open thread between a talent and a producer (block).
// -----------------------------------------------------------------------------
// The same write as MessagingRepository.closeThread (ARCHIVED and closedAt
// stamped together, first close wins), for every open thread of the pair in
// one statement. Takes a transaction client so the block cascade
// (TalentBlockRepository) closes the threads inside its own transaction;
// MessagingRepository.closeOpenBetween runs it on its own.
//
// Cache invalidation is NOT here: it must run after commit, so the caller's
// event (talent.blocked_producer) does it through MessagingService.
// =============================================================================

export async function closeOpenThreadsBetween(
  db: Prisma.TransactionClient,
  talentId: string,
  producerId: string,
  now: Date = new Date(),
): Promise<number> {
  const { count } = await db.thread.updateMany({
    where: { talentId, producerId, closedAt: null },
    data: { closedAt: now, conversationStatus: ConversationStatuses.Archived },
  });
  return count;
}
