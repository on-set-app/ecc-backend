-- =============================================================================
-- UX phase B2: messages (docs/ux-phase/B2-messages.md), step 3 of 3.
--   * the trigram GIN index on Message.body that serves the inbox search's
--     message-text match (ILIKE '%term%')
-- The build blocks writes to "Message" (sending a message waits), not reads,
-- while it runs: about 20 s per million messages of ~70 characters on a
-- local Postgres 16. It has a file of its own so that no other lock is held
-- meanwhile.
--
-- The operator class is named through the schema pg_trgm actually lives in:
-- Supabase's dashboard installs extensions in "extensions", which is not on
-- Prisma's search_path.
-- The lock timeout makes a busy table fail the deploy fast instead of
-- queueing every query behind it.
-- =============================================================================

SET lock_timeout = '5s';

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
