-- =============================================================================
-- Talent search phase: indexes for the producer talent search
-- (src/modules/talent/search/search-sql.ts). Indexes only: no table or column
-- is added and no stored value changes.
--   * GIN on skills, languages and dialects, for the new filters
--     (`skills @> ARRAY[…]`, `languages && ARRAY[…]`, `dialects @> ARRAY[…]`).
--     Declared in schema.prisma too.
--   * trigram GIN on the folded display name and stage name, for the name
--     search. It treats Arabic spelling variants as one letter (alef forms
--     أ إ آ ٱ → ا, ى → ي, ة → ه), so the indexes are on
--     translate(column, 'أإآٱىة', 'اااايه'), the expression the query uses
--     (src/modules/messaging/arabic-fold.ts, as message search does).
--     Prisma's schema cannot declare an expression index; it leaves these
--     alone.
-- The operator class is named through the schema pg_trgm actually lives in:
-- Supabase's dashboard installs extensions in "extensions", which is not on
-- Prisma's search_path. The lock timeout makes a busy table fail the deploy
-- fast instead of queueing every query behind it. Building them blocks
-- writes to "TalentProfile" (a profile save waits), not reads, for well under
-- a second at today's size.
-- =============================================================================

SET lock_timeout = '5s';

CREATE INDEX "TalentProfile_skills_idx" ON "TalentProfile" USING GIN ("skills");
CREATE INDEX "TalentProfile_languages_idx" ON "TalentProfile" USING GIN ("languages");
CREATE INDEX "TalentProfile_dialects_idx" ON "TalentProfile" USING GIN ("dialects");

DO $$
DECLARE
  trgm_schema text;
BEGIN
  SELECT n.nspname INTO STRICT trgm_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';
  EXECUTE format(
    'CREATE INDEX "TalentProfile_displayName_fold_trgm_idx" ON "TalentProfile" USING GIN '
    '(translate("displayName", ''أإآٱىة'', ''اااايه'') %I.gin_trgm_ops)',
    trgm_schema
  );
  EXECUTE format(
    'CREATE INDEX "TalentProfile_stageName_fold_trgm_idx" ON "TalentProfile" USING GIN '
    '(translate("stageName", ''أإآٱىة'', ''اااايه'') %I.gin_trgm_ops)',
    trgm_schema
  );
END
$$;
