-- ON-SET Phase 6 — Trust & Verification.
--
-- Four independent slices, all additive:
--   1. Verification: private document keys, retention stamp, reference number
--   2. TalentProfile.idVerifiedAt        (denormalised sort key)
--   3. Application.hasTape               (denormalised sort key, backfilled)
--   4. Booking paid-on-time attestation + cached producer aggregates
--
-- Written by hand and idempotent throughout: every statement can be replayed
-- against a database that already has the object. Note the house gotcha —
-- a missing INDEX raises undefined_table (42P01), not undefined_object.

-- 1 ---------------------------------------------------------------------------
-- Evidence channel split. documentUrl becomes nullable so document kinds can
-- omit it entirely; existing rows keep whatever URL was pasted into them.

ALTER TABLE "Verification" ALTER COLUMN "documentUrl" DROP NOT NULL;

ALTER TABLE "Verification" ADD COLUMN IF NOT EXISTS "documentKey" TEXT;
ALTER TABLE "Verification" ADD COLUMN IF NOT EXISTS "backKey" TEXT;
ALTER TABLE "Verification" ADD COLUMN IF NOT EXISTS "documentDeletedAt" TIMESTAMP(3);
ALTER TABLE "Verification" ADD COLUMN IF NOT EXISTS "referenceNumber" TEXT;

-- Retention sweep: decided rows whose stored document still exists.
CREATE INDEX IF NOT EXISTS "Verification_status_documentDeletedAt_idx"
  ON "Verification" ("status", "documentDeletedAt");

-- No backfill for documentKey. Rows predating this migration hold a URL the
-- user pasted; there are no bytes of ours behind them, so inventing a key
-- would produce a reviewer link that 404s. They stay link-shaped and the
-- mapper reports hasDocument = false for them.

-- 2 ---------------------------------------------------------------------------
-- Government-ID verification timestamp, denormalised onto the talent because
-- it is the primary sort key of the trust-first applicant order.

ALTER TABLE "TalentProfile" ADD COLUMN IF NOT EXISTS "idVerifiedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "TalentProfile_idVerifiedAt_idx"
  ON "TalentProfile" ("idVerifiedAt");

-- Deliberately NOT backfilled from the existing `verified` boolean. That flag
-- is producer licence verification; treating it as a government-ID check
-- would publish a trust claim nobody made.

-- 3 ---------------------------------------------------------------------------
-- Self-tape flag, denormalised for the same reason.

ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "hasTape" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "Application_roleId_hasTape_idx"
  ON "Application" ("roleId", "hasTape");

-- Backfill from tape history. SUBMITTED is the only status that means bytes
-- were actually delivered; a REQUESTED or DECLINED tape is not a tape.
UPDATE "Application" a
SET "hasTape" = true
WHERE a."hasTape" = false
  AND EXISTS (
    SELECT 1 FROM "TapeRequest" t
    WHERE t."applicationId" = a."id"
      AND t."status" = 'SUBMITTED'
  );

-- 4 ---------------------------------------------------------------------------
-- Paid-on-time attestation. NULL = unanswered, which is NOT the same as
-- "not paid" — every read path has to preserve that distinction.

ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "paidOnTime" BOOLEAN;
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "paidOnTimeAt" TIMESTAMP(3);

ALTER TABLE "ProducerProfile" ADD COLUMN IF NOT EXISTS "paidOnTimeCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ProducerProfile" ADD COLUMN IF NOT EXISTS "paidAttestationCount" INTEGER NOT NULL DEFAULT 0;

-- 5 ---------------------------------------------------------------------------
-- Notification types for the review decision. Enum values cannot be added
-- inside a transaction block on older PostgreSQL, hence IF NOT EXISTS rather
-- than an exception guard.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'VERIFICATION_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'VERIFICATION_REJECTED';
