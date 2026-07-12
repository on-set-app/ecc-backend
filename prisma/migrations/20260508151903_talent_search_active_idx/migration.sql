-- Talent Search Phase 2 — recency-of-activity sort index.
-- The producer search query is sorted by (lastActiveAt DESC, id DESC) and
-- filtered by (deletedAt IS NULL, visibility='PUBLIC', ...). Full B-tree
-- index covering all rows; the planner uses it for the deletedAt IS NULL
-- predicate via the leading column. Could become a partial index in a
-- follow-up migration if the table grows large enough that indexing
-- soft-deleted rows wastes meaningful disk.

-- CreateIndex
CREATE INDEX "TalentProfile_deletedAt_lastActiveAt_id_idx"
  ON "TalentProfile"("deletedAt", "lastActiveAt", "id");

-- Backfill stale lastActiveAt values so older profiles don't sink to the
-- bottom of the search list just because the column was added later.
-- Idempotent: only updates rows where lastActiveAt is NULL.
UPDATE "TalentProfile"
SET "lastActiveAt" = "createdAt"
WHERE "lastActiveAt" IS NULL;
