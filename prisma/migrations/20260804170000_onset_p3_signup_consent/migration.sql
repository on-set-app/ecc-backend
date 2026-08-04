-- ON-SET Phase 3: signup funnel + structured skills storage.

-- Structured skill picks [{skill, level?}] (canonical Arabic values from
-- shared/taxonomy/skills.ts). Existing profiles start empty — their
-- free-form `skills` strings remain the source of truth until the talent
-- next edits skills through the new accordion.
ALTER TABLE "TalentProfile" ADD COLUMN "skillsDetailed" JSONB NOT NULL DEFAULT '[]';

-- Idempotent accountType backfill (gap-auth-onboarding prescription):
-- role-confirmed users get the only account type their role can mean today.
-- ADMIN and never-confirmed rows stay NULL — defensive reads required.
UPDATE "User" SET "accountType" = 'ADULT_TALENT'
WHERE "role" = 'TALENT' AND "roleConfirmedAt" IS NOT NULL AND "accountType" IS NULL;

UPDATE "User" SET "accountType" = 'AGENT_CLIENT'
WHERE "role" = 'PRODUCER' AND "roleConfirmedAt" IS NOT NULL AND "accountType" IS NULL;
