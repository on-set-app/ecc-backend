-- ON-SET Phase 9 (D) — skills rank applicants, they never block them.
--
-- `Role.skillRequirements` is dropped. It has existed since Phase 2 carrying
-- a comment describing a structured { required, preferred } design validated
-- by a "shared RoleSkillRequirements zod schema" — a schema that was never
-- written, for a column nothing ever read or wrote. All 25 rows are NULL.
-- The live `requiredSkills String[]` won that argument years ago; it is what
-- role-match and discovery already read. Leaving the Json column would leave
-- a comment that tells the next reader something untrue about the system.
ALTER TABLE "Role" DROP COLUMN "skillRequirements";

-- The softer half of the ask, beside the list it complements.
ALTER TABLE "Role" ADD COLUMN "preferredSkills" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Denormalised sort keys for the trust-first applicant order, which is a
-- Prisma orderBy and so cannot count an array intersection at read time.
-- Existing rows start at 0 and are corrected the next time either side's
-- skill lists change; 0 is also the honest answer for a role that asked for
-- no skills at all.
ALTER TABLE "Application" ADD COLUMN "requiredSkillHits" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Application" ADD COLUMN "preferredSkillHits" INTEGER NOT NULL DEFAULT 0;

-- Backfill from the lists as they stand, so shipped applications rank
-- correctly on day one rather than all tying at zero.
UPDATE "Application" a
SET "requiredSkillHits" = sub.required_hits,
    "preferredSkillHits" = sub.preferred_hits
FROM (
  SELECT a2.id,
         cardinality(ARRAY(SELECT unnest(r."requiredSkills") INTERSECT SELECT unnest(t."skills"))) AS required_hits,
         cardinality(ARRAY(SELECT unnest(COALESCE(r."preferredSkills", ARRAY[]::TEXT[])) INTERSECT SELECT unnest(t."skills"))) AS preferred_hits
  FROM "Application" a2
  JOIN "Role" r ON r.id = a2."roleId"
  JOIN "TalentProfile" t ON t.id = a2."talentId"
) sub
WHERE a.id = sub.id
  AND (sub.required_hits > 0 OR sub.preferred_hits > 0);

CREATE INDEX "Application_roleId_requiredSkillHits_preferredSkillHits_idx"
  ON "Application" ("roleId", "requiredSkillHits", "preferredSkillHits");
