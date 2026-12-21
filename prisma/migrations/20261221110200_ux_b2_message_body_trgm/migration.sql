-- =============================================================================
-- UX phase B2: messages (docs/ux-phase/B2-messages.md), step 3 of 3.
--   * the trigram GIN index that serves the inbox search's message-text
--     match. Search treats Arabic spelling variants as one letter (alef forms
--     أ إ آ ٱ → ا, ى → ي, ة → ه), so the index is on the folded text,
--     translate("body", 'أإآٱىة', 'اااايه'), and the query
--     folds both sides with the same two strings (src/modules/messaging/
--     arabic-fold.ts). Only USER messages are indexed: the search never
--     matches SYSTEM lines, so they add nothing to the build or the index.
--     Prisma's schema cannot declare an expression index; it leaves this one
--     alone.
-- The build blocks writes to "Message" (sending a message waits), not reads,
-- while it runs: about 23 s per million USER messages of ~70 characters on
-- a local Postgres 16 (SYSTEM lines are only read past). It has a file of
-- its own so that no other lock is held meanwhile.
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
    'CREATE INDEX "Message_body_fold_trgm_idx" ON "Message" USING GIN '
    '(translate("body", ''أإآٱىة'', ''اااايه'') %I.gin_trgm_ops) '
    'WHERE "kind" = ''USER''',
    trgm_schema
  );
END
$$;
