-- UX phase B5: stored tick boxes (docs/ux-phase/B5-consents.md).
--
-- Additive only. The tick boxes the app shows on apply, project submit, send
-- offer, report and plan confirmation are stored in the existing UserConsent
-- table, next to the Terms / Privacy acceptances:
--   1. ConsentDoc gains one value per tick kind (ADD VALUE, appended; nothing
--      below uses them, so they can be added inside this migration).
--   2. ConsentContextType (new) and two nullable columns say what a tick was
--      given for. Existing rows (Terms / Privacy) keep NULL in both: there is
--      nothing to map.
--   3. A CHECK keeps the two columns set together.
--   4. An index for the owner's newest-first list.
--
-- Reverse: DROP INDEX "UserConsent_userId_acceptedAt_id_idx"; ALTER TABLE
-- "UserConsent" DROP CONSTRAINT "UserConsent_context_pair_check", DROP COLUMN
-- "contextType", DROP COLUMN "contextId"; DROP TYPE "ConsentContextType".
-- Postgres cannot drop an enum value; unused values are harmless.
--
-- The lock timeout makes a busy "UserConsent" (written on every sign-up; the
-- CHECK and the index briefly lock it) fail the deploy fast instead of
-- queueing every query behind it.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ConsentContextType" AS ENUM ('APPLICATION', 'PROJECT', 'BOOKING', 'REPORT');

-- AlterEnum (the new values are not used inside this migration)
ALTER TYPE "ConsentDoc" ADD VALUE 'APPLY_AVAILABLE_FOR_DATES';
ALTER TYPE "ConsentDoc" ADD VALUE 'APPLY_SHARE_PROFILE';
ALTER TYPE "ConsentDoc" ADD VALUE 'PROJECT_LEGITIMATE_CASTING';
ALTER TYPE "ConsentDoc" ADD VALUE 'OFFER_NO_PAYMENTS_OR_CONTRACTS';
ALTER TYPE "ConsentDoc" ADD VALUE 'REPORT_GOOD_FAITH';
ALTER TYPE "ConsentDoc" ADD VALUE 'PLAN_CONFIRMATION';

-- AlterTable
ALTER TABLE "UserConsent" ADD COLUMN     "contextId" TEXT,
ADD COLUMN     "contextType" "ConsentContextType";

-- Hand-written (Prisma has no CHECK constraints): a context is a type and an
-- id, or nothing.
ALTER TABLE "UserConsent" ADD CONSTRAINT "UserConsent_context_pair_check"
  CHECK (("contextType" IS NULL) = ("contextId" IS NULL));

-- CreateIndex
CREATE INDEX "UserConsent_userId_acceptedAt_id_idx" ON "UserConsent"("userId", "acceptedAt" DESC, "id" DESC);
