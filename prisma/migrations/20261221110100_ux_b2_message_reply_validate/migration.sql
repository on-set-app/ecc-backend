-- =============================================================================
-- UX phase B2: messages (docs/ux-phase/B2-messages.md), step 2 of 3.
--   * validates Message_replyToId_fkey, added NOT VALID in step 1. VALIDATE
--     takes SHARE UPDATE EXCLUSIVE on "Message": reads and writes go on while
--     it scans (every replyToId is still null, so nothing can fail)
--   * the index on Message.replyToId (its foreign key's lookups). Building it
--     blocks writes to "Message", not reads, for the length of one pass over
--     the table
-- The lock timeout makes a busy table fail the deploy fast instead of
-- queueing every query behind it.
-- =============================================================================

SET lock_timeout = '5s';

ALTER TABLE "Message" VALIDATE CONSTRAINT "Message_replyToId_fkey";

CREATE INDEX "Message_replyToId_idx" ON "Message"("replyToId");
