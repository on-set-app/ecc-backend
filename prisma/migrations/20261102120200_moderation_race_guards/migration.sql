-- QA 2026-11-02 (moderation slice): parallel submits of a verification or a
-- report each passed the read-then-insert dedup and created duplicates.
-- Prisma cannot express partial unique indexes, so they are hand-written.
--
-- Existing duplicates (the QA run created some) are folded first, keeping
-- the oldest row of each group, so the index can be built.

-- One PENDING verification per user.
UPDATE "Verification" v
SET status = 'EXPIRED'
WHERE v.status = 'PENDING'
  AND EXISTS (
    SELECT 1 FROM "Verification" o
    WHERE o."userId" = v."userId"
      AND o.status = 'PENDING'
      AND (o."createdAt", o.id) < (v."createdAt", v.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS "Verification_userId_pending_key"
  ON "Verification"("userId")
  WHERE status = 'PENDING';

-- One OPEN report per (reporter, subject).
UPDATE "Report" r
SET status = 'DISMISSED',
    "resolvedAt" = now(),
    "resolutionNote" = 'Duplicate of an earlier open report (auto-folded).'
WHERE r.status = 'OPEN'
  AND EXISTS (
    SELECT 1 FROM "Report" o
    WHERE o."reporterId" = r."reporterId"
      AND o."subjectType" = r."subjectType"
      AND o."subjectId" = r."subjectId"
      AND o.status = 'OPEN'
      AND (o."createdAt", o.id) < (r."createdAt", r.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS "Report_reporter_subject_open_key"
  ON "Report"("reporterId", "subjectType", "subjectId")
  WHERE status = 'OPEN';
