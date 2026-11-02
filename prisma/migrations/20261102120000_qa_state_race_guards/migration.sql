-- QA 2026-11-02: state-machine races.
--
-- Each guard below was a read-then-write in the service, so N parallel
-- requests all passed the check. A partial unique index makes the database
-- the arbiter; the services map the resulting P2002 to a 409.
--
-- Prisma's schema language cannot express a partial unique index, so these
-- are hand-written and intentionally absent from schema.prisma (same as
-- MediaAsset_talentId_showreel_key). Do not "clean them up" with a db pull.
--
-- Each index is preceded by a repair of the duplicates the races already
-- produced (the QA run left some in ecc_dev), otherwise the index build
-- would fail. The repair keeps one row per group and closes the rest; it
-- never deletes.

-- -----------------------------------------------------------------------------
-- 1. One live offer (ISSUED or ACCEPTED) per application.
--    Keep an ACCEPTED one if any (earliest accepted), else the newest ISSUED.
-- -----------------------------------------------------------------------------
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "applicationId"
           ORDER BY ("status" = 'ACCEPTED') DESC,
                    "acceptedAt" ASC NULLS LAST,
                    "issuedAt" DESC,
                    "id" ASC
         ) AS rn
  FROM "Booking"
  WHERE "status" IN ('ISSUED', 'ACCEPTED')
)
UPDATE "Booking" b
SET "status" = 'CANCELLED',
    "cancelledAt" = NOW(),
    "cancellationReason" = 'Duplicate offer closed by data repair'
FROM ranked
WHERE b."id" = ranked."id" AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "Booking_applicationId_active_key"
  ON "Booking"("applicationId")
  WHERE "status" IN ('ISSUED', 'ACCEPTED');

-- -----------------------------------------------------------------------------
-- 2. One open (REQUESTED) self-tape request per application. Keep the oldest.
-- -----------------------------------------------------------------------------
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "applicationId" ORDER BY "createdAt" ASC, "id" ASC
         ) AS rn
  FROM "TapeRequest"
  WHERE "status" = 'REQUESTED'
)
UPDATE "TapeRequest" t
SET "status" = 'CANCELLED',
    "cancelledAt" = NOW()
FROM ranked
WHERE t."id" = ranked."id" AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "TapeRequest_applicationId_requested_key"
  ON "TapeRequest"("applicationId")
  WHERE "status" = 'REQUESTED';

-- -----------------------------------------------------------------------------
-- 3. One PENDING verification per user. Keep the oldest; the rest are
--    rejected with a reason the user can read.
-- -----------------------------------------------------------------------------
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "userId" ORDER BY "createdAt" ASC, "id" ASC
         ) AS rn
  FROM "Verification"
  WHERE "status" = 'PENDING'
)
UPDATE "Verification" v
SET "status" = 'REJECTED',
    "reviewedAt" = NOW(),
    "rejectionReason" = 'Duplicate submission; your first request is still under review.'
FROM ranked
WHERE v."id" = ranked."id" AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "Verification_userId_pending_key"
  ON "Verification"("userId")
  WHERE "status" = 'PENDING';

-- -----------------------------------------------------------------------------
-- 4. One open (OPEN or REVIEWING) report per reporter and subject. Keep the
--    oldest; dismiss the rest as duplicates.
-- -----------------------------------------------------------------------------
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "reporterId", "subjectType", "subjectId"
           ORDER BY "createdAt" ASC, "id" ASC
         ) AS rn
  FROM "Report"
  WHERE "status" IN ('OPEN', 'REVIEWING')
)
UPDATE "Report" r
SET "status" = 'DISMISSED',
    "resolvedAt" = NOW(),
    "resolutionNote" = 'Duplicate report closed by data repair'
FROM ranked
WHERE r."id" = ranked."id" AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "Report_reporter_subject_open_key"
  ON "Report"("reporterId", "subjectType", "subjectId")
  WHERE "status" IN ('OPEN', 'REVIEWING');
