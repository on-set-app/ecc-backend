-- =============================================================================
-- UX phase B2: messages (docs/ux-phase/B2-messages.md), step 1 of 3.
--   * Thread.talentPinnedAt / producerPinnedAt: the per-side pin (null = not
--     pinned), each with an index on (owner, pin time)
--   * Message.replyToId: the message a reply answers (same thread, checked by
--     the API), as a self foreign key ON DELETE SET NULL
--   * the pg_trgm extension, for the trigram index of step 3
-- Additive only, no value mapping: existing threads read as unpinned on both
-- sides and existing messages as non-replies.
--
-- Prisma runs each migration file as one transaction, so every lock taken
-- here is held until the file ends. The work is therefore split in three:
-- this step only changes the catalog and builds the two small "Thread"
-- indexes; the foreign key is added NOT VALID (no scan of "Message") and is
-- validated in step 2; the slow trigram build on "Message" is step 3 on its
-- own. The lock timeout makes a busy table fail the deploy fast instead of
-- queueing every query behind it.
-- =============================================================================

SET lock_timeout = '5s';

ALTER TABLE "Thread" ADD COLUMN "producerPinnedAt" TIMESTAMP(3),
ADD COLUMN "talentPinnedAt" TIMESTAMP(3);

CREATE INDEX "Thread_talentId_talentPinnedAt_idx" ON "Thread"("talentId", "talentPinnedAt");

CREATE INDEX "Thread_producerId_producerPinnedAt_idx" ON "Thread"("producerId", "producerPinnedAt");

ALTER TABLE "Message" ADD COLUMN "replyToId" TEXT;

ALTER TABLE "Message" ADD CONSTRAINT "Message_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- pg_trgm ships with Postgres (contrib) and is a trusted extension, so the
-- migration role can create it; Supabase allows it. A no-op where it is
-- already installed (step 3 finds the schema it lives in).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
