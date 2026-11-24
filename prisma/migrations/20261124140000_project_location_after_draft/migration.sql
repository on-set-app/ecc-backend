-- Production round 2 (decision 6), hardening from review: a project may have
-- no city / governorate only while it is a DRAFT. ProjectService.submit is the
-- app's rule (PROJECT_LOCATION_REQUIRED); this is the database's backstop for
-- any write path that skips it (an admin tool, a seed, a restore), so every
-- talent-facing read of a non-draft project can trust its location
-- (src/modules/project/published-location.ts).
--
-- Every existing row has both values (they were NOT NULL until
-- 20261124120000), so validation cannot fail. NOT VALID + VALIDATE keeps the
-- strong lock to the instant it takes to add the definition; the scan runs
-- under SHARE UPDATE EXCLUSIVE, which does not block reads or writes.
-- Prisma does not model CHECK constraints, so schema.prisma is unchanged and
-- this does not show up as drift.
ALTER TABLE "Project"
  ADD CONSTRAINT "project_location_after_draft"
  CHECK ("status" = 'DRAFT' OR ("city" IS NOT NULL AND "governorate" IS NOT NULL))
  NOT VALID;

ALTER TABLE "Project" VALIDATE CONSTRAINT "project_location_after_draft";
