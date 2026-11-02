-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "firstPublishedAt" TIMESTAMP(3);

-- Backfill: a project counts as having been published when
--   1. it is PUBLISHED or CLOSED now (moderatedAt is the approval; fall back
--      to updatedAt for rows that predate moderation metadata),
--   2. an admin approval is on the audit log for it, or
--   3. any of its roles ever received an application (only live roles accept
--      them).
-- The earliest of the three wins.
WITH evidence AS (
  SELECT p."id", COALESCE(p."moderatedAt", p."updatedAt") AS at
  FROM "Project" p
  WHERE p."status" IN ('PUBLISHED', 'CLOSED')
  UNION ALL
  SELECT a."subjectId", a."createdAt"
  FROM "AuditLog" a
  WHERE a."action" = 'admin.project_approve' AND a."subjectId" IS NOT NULL
  UNION ALL
  SELECT r."projectId", app."createdAt"
  FROM "Application" app
  JOIN "Role" r ON r."id" = app."roleId"
)
UPDATE "Project" p
SET "firstPublishedAt" = e.first_at
FROM (SELECT "id", MIN(at) AS first_at FROM evidence GROUP BY "id") e
WHERE p."id" = e."id" AND p."firstPublishedAt" IS NULL;
