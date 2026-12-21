-- UX phase B2: messages — per-side pin, reply link, inbox search index.
-- (docs/ux-phase/B2-messages.md)
--
-- Additive only: new nullable columns, indexes, a self foreign key and the
-- pg_trgm extension. No value mapping: existing threads read as unpinned on
-- both sides and existing messages as non-replies.

-- 1. Per-side pin. Null = not pinned.
ALTER TABLE "Thread" ADD COLUMN "producerPinnedAt" TIMESTAMP(3),
ADD COLUMN "talentPinnedAt" TIMESTAMP(3);

CREATE INDEX "Thread_talentId_talentPinnedAt_idx" ON "Thread"("talentId", "talentPinnedAt");

CREATE INDEX "Thread_producerId_producerPinnedAt_idx" ON "Thread"("producerId", "producerPinnedAt");

-- 2. Reply link to a message of the same thread (checked by the API).
ALTER TABLE "Message" ADD COLUMN "replyToId" TEXT;

CREATE INDEX "Message_replyToId_idx" ON "Message"("replyToId");

ALTER TABLE "Message" ADD CONSTRAINT "Message_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. Trigram index for the inbox's ?q= over message text (ILIKE '%term%').
-- pg_trgm ships with Postgres (contrib) and is a trusted extension, so the
-- migration role can create it; Supabase allows it. Where it is already
-- installed in another schema (Supabase's dashboard puts extensions in
-- "extensions", which is not on Prisma's search_path), the operator class
-- is named through the schema the extension actually lives in.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$
DECLARE
  trgm_schema text;
BEGIN
  SELECT n.nspname INTO STRICT trgm_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';
  EXECUTE format(
    'CREATE INDEX "Message_body_idx" ON "Message" USING GIN ("body" %I.gin_trgm_ops)',
    trgm_schema
  );
END
$$;
