-- =============================================================================
-- Round 4 set 2 (S2-B) — producer sign-up and business verification.
--   * ProducerProfile.entityType (COMPANY | INDIVIDUAL), verifiedAt,
--     verificationExpiresAt, verifiedEntityType and the two "expires soon"
--     reminder stamps
--   * Verification.taxIdNumber (TAX_ID rows)
--   * two notification types for the expiry cron
--   * one PENDING verification per user AND KIND (was: per user), so a
--     company can file its three documents at once
-- Schema part generated with `prisma migrate diff`; backfill appended by hand.
-- =============================================================================

-- CreateEnum
CREATE TYPE "ProducerEntityType" AS ENUM ('COMPANY', 'INDIVIDUAL');

-- AlterEnum (new values are not used inside this migration)
ALTER TYPE "NotificationType" ADD VALUE 'PRODUCER_VERIFICATION_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'PRODUCER_VERIFICATION_EXPIRED';

-- AlterTable
ALTER TABLE "ProducerProfile" ADD COLUMN     "entityType" "ProducerEntityType" NOT NULL DEFAULT 'COMPANY',
ADD COLUMN     "verificationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "verificationReminder30SentAt" TIMESTAMP(3),
ADD COLUMN     "verificationReminder7SentAt" TIMESTAMP(3),
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "verifiedEntityType" "ProducerEntityType";

-- AlterTable
ALTER TABLE "Verification" ADD COLUMN     "taxIdNumber" TEXT;

-- CreateIndex
CREATE INDEX "ProducerProfile_verified_verificationExpiresAt_idx" ON "ProducerProfile"("verified", "verificationExpiresAt");

-- -----------------------------------------------------------------------------
-- One PENDING verification per user and kind. Prisma cannot express a partial
-- index (see the note on model Verification). Every existing PENDING row is
-- the only one for its user, so the new, looser index cannot fail to build.
-- -----------------------------------------------------------------------------
DROP INDEX IF EXISTS "Verification_userId_pending_key";

CREATE UNIQUE INDEX IF NOT EXISTS "Verification_userId_kind_pending_key"
  ON "Verification"("userId", "kind")
  WHERE "status" = 'PENDING';

-- ---- Backfill (re-runnable; test/integration/producer-verification-migration
-- ---- runs everything below this line again) ---------------------------------

-- entityType follows the account group: an independent professional
-- ('freelance') verifies as a person, every other group as a company.
UPDATE "ProducerProfile"
SET "entityType" = 'INDIVIDUAL'
WHERE "companyType" = 'freelance';

-- Owner Q7: producers verified today stay verified until their approval date
-- + 12 months. The approval date is the latest decision on an APPROVED
-- producer-kind verification (only legacy kinds existed before this set);
-- with none on file, the profile's updatedAt.
UPDATE "ProducerProfile" p
SET "verifiedAt" = COALESCE(
      (SELECT MAX(COALESCE(v."reviewedAt", v."createdAt"))
       FROM "Verification" v
       WHERE v."userId" = p."userId"
         AND v."status" = 'APPROVED'
         AND v."kind" IN ('FILM_SYNDICATE', 'COMMERCIAL_REGISTRY',
                          'PORTFOLIO_URL', 'REFERENCE')),
      p."updatedAt")
WHERE p."verified" = true
  AND p."verifiedAt" IS NULL;

UPDATE "ProducerProfile"
SET "verificationExpiresAt" = "verifiedAt" + interval '12 months'
WHERE "verified" = true
  AND "verifiedAt" IS NOT NULL
  AND "verificationExpiresAt" IS NULL;

-- The grandfathered approval covers the entity type the profile has now
-- (set by the first statement above): changing away from it takes the badge
-- off, changing back gives it back while the approval runs.
UPDATE "ProducerProfile"
SET "verifiedEntityType" = "entityType"
WHERE "verified" = true
  AND "verifiedEntityType" IS NULL;

-- The approved rows behind a grandfathered approval carry its end date, as
-- rows granted from now on do.
UPDATE "Verification" v
SET "expiresAt" = p."verificationExpiresAt"
FROM "ProducerProfile" p
WHERE v."userId" = p."userId"
  AND p."verified" = true
  AND p."verificationExpiresAt" IS NOT NULL
  AND v."status" = 'APPROVED'
  AND v."expiresAt" IS NULL
  AND v."kind" IN ('FILM_SYNDICATE', 'COMMERCIAL_REGISTRY',
                   'PORTFOLIO_URL', 'REFERENCE');
