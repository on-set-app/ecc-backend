-- ON-SET Phase 2 backfill (hand-written, idempotent).
-- Runs in its own migration so the TalentCategory values added by
-- 20260804090000_onset_p2_additive are committed before use (PG cannot
-- use a new enum value inside the transaction that added it).
--
-- Locked category mapping (user decision 2026-08-02):
--   DANCER, SINGER       -> COMMERCIAL_TALENT
--   PRESENTER, PROMOTER  -> CONTENT_CREATOR
-- The pre-remap identity is preserved as a skill tag (LEGACY_CATEGORY_SKILL_TAGS
-- in src/shared/taxonomy/skills.ts): DANCER->'رقص', SINGER->'غناء',
-- PRESENTER/PROMOTER->'تقديم'.

-- 1. Preserve legacy category as skill tag (before the remap destroys the signal)
UPDATE "TalentProfile" SET "skills" = array_append("skills", 'رقص')
  WHERE 'DANCER' = ANY("categories") AND NOT ('رقص' = ANY("skills"));
UPDATE "TalentProfile" SET "skills" = array_append("skills", 'غناء')
  WHERE 'SINGER' = ANY("categories") AND NOT ('غناء' = ANY("skills"));
UPDATE "TalentProfile" SET "skills" = array_append("skills", 'تقديم')
  WHERE ('PRESENTER' = ANY("categories") OR 'PROMOTER' = ANY("categories"))
    AND NOT ('تقديم' = ANY("skills"));

-- 2. Remap + dedupe talent categories (array order is not semantic)
UPDATE "TalentProfile" SET "categories" = (
  SELECT COALESCE(array_agg(DISTINCT m), '{}') FROM (
    SELECT CASE c
      WHEN 'DANCER'    THEN 'COMMERCIAL_TALENT'::"TalentCategory"
      WHEN 'SINGER'    THEN 'COMMERCIAL_TALENT'::"TalentCategory"
      WHEN 'PRESENTER' THEN 'CONTENT_CREATOR'::"TalentCategory"
      WHEN 'PROMOTER'  THEN 'CONTENT_CREATOR'::"TalentCategory"
      ELSE c END AS m
    FROM unnest("categories") AS c) s)
WHERE "categories" && ARRAY['DANCER','SINGER','PRESENTER','PROMOTER']::"TalentCategory"[];

-- 3. Remap the role scalar, then backfill categories[] from it (all rows)
UPDATE "Role" SET "category" = CASE "category"
  WHEN 'DANCER'    THEN 'COMMERCIAL_TALENT'::"TalentCategory"
  WHEN 'SINGER'    THEN 'COMMERCIAL_TALENT'::"TalentCategory"
  WHEN 'PRESENTER' THEN 'CONTENT_CREATOR'::"TalentCategory"
  WHEN 'PROMOTER'  THEN 'CONTENT_CREATOR'::"TalentCategory"
  ELSE "category" END
WHERE "category" IN ('DANCER','SINGER','PRESENTER','PROMOTER');

UPDATE "Role" SET "categories" = ARRAY["category"] WHERE "categories" = '{}';

-- 4. Account types from UserRole + minor flag (ADMIN stays NULL)
UPDATE "User" SET "accountType" = 'ADULT_TALENT'
  WHERE "role" = 'TALENT' AND "accountType" IS NULL;
UPDATE "User" SET "accountType" = 'AGENT_CLIENT'
  WHERE "role" = 'PRODUCER' AND "accountType" IS NULL;
UPDATE "User" u SET "accountType" = 'KID_TALENT'
  FROM "TalentProfile" tp
  WHERE tp."userId" = u.id AND tp."isMinor" = true;

-- 5. Thread archival/confirmation from the LATEST booking per application
--    (latest = max issuedAt). Completed/cancelled archive the thread;
--    an accepted latest booking confirms it (contact reveal unlocked).
WITH latest AS (
  SELECT DISTINCT ON ("applicationId")
    "applicationId", "status", "completedAt", "cancelledAt"
  FROM "Booking"
  ORDER BY "applicationId", "issuedAt" DESC
)
UPDATE "Thread" t
SET "conversationStatus" = 'ARCHIVED',
    "closedAt" = COALESCE(t."closedAt", l."completedAt", l."cancelledAt", now())
FROM latest l
WHERE l."applicationId" = t."applicationId"
  AND l."status" IN ('COMPLETED', 'CANCELLED');

WITH latest AS (
  SELECT DISTINCT ON ("applicationId") "applicationId", "status"
  FROM "Booking"
  ORDER BY "applicationId", "issuedAt" DESC
)
UPDATE "Thread" t
SET "conversationStatus" = 'CONFIRMED'
FROM latest l
WHERE l."applicationId" = t."applicationId"
  AND l."status" = 'ACCEPTED'
  AND t."closedAt" IS NULL;

-- 6. Anything already closed (application rejected/withdrawn paths) is ARCHIVED
UPDATE "Thread" SET "conversationStatus" = 'ARCHIVED'
  WHERE "closedAt" IS NOT NULL AND "conversationStatus" = 'PENDING';
