-- UX phase B7: guardian-managed minors (docs/ux-phase/B7-guardian-minors.md).
--
-- Additive only; no stored value is read or rewritten:
--   1. ConsentDoc gains GUARDIAN_CONSENT (the guardian's tick at setup) and
--      ConsentContextType gains TALENT_PROFILE (the child profile it was given
--      for). ADD VALUE, appended; nothing below uses them.
--   2. TalentProfile gains a nullable "guardianSetupAt", set only by the new
--      guardian setup. Every existing row keeps NULL: none was made by it, so
--      there is nothing to map, and today's minor rules keep applying to them.
--
-- Reverse: ALTER TABLE "TalentProfile" DROP COLUMN "guardianSetupAt".
-- Postgres cannot drop an enum value; unused values are harmless.
--
-- The lock timeout makes a busy "TalentProfile" fail the deploy fast instead
-- of queueing every query behind the ALTER (adding a nullable column without
-- a default is a catalog-only change).

SET lock_timeout = '5s';

-- AlterEnum (the new values are not used inside this migration)
ALTER TYPE "ConsentDoc" ADD VALUE 'GUARDIAN_CONSENT';
ALTER TYPE "ConsentContextType" ADD VALUE 'TALENT_PROFILE';

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "guardianSetupAt" TIMESTAMP(3);
