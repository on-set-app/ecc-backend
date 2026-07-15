-- blockedProducers was created without a default, so rows inserted outside
-- Prisma (seeds, raw SQL) hold NULL. Prisma's `NOT: { has: ... }` filter
-- compiles to `NOT (x = ANY(col))`, which is NULL (not TRUE) for NULL
-- arrays — silently excluding those talents from producer search.
-- Backfill NULLs to empty and default the column so it can't recur.
ALTER TABLE "TalentProfile" ALTER COLUMN "blockedProducers" SET DEFAULT ARRAY[]::TEXT[];

UPDATE "TalentProfile" SET "blockedProducers" = ARRAY[]::TEXT[] WHERE "blockedProducers" IS NULL;
