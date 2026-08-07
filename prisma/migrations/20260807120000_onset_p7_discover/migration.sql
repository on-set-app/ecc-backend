-- ON-SET Phase 7 — Discover Intelligence.
--
-- Every statement is idempotent. A partially-applied migration must be
-- re-runnable without manual repair, because the alternative is someone
-- editing production by hand at the worst possible moment.
--
-- Note on error codes: a missing INDEX raises undefined_table (42P01), not
-- undefined_object — learned the hard way in Phase 6. All index creation
-- below uses IF NOT EXISTS rather than exception guards.

-- ---------------------------------------------------------------------------
-- 1. PayStatus.BARTER
-- ---------------------------------------------------------------------------
-- Enum values cannot be added inside a transaction block on older
-- PostgreSQL, hence IF NOT EXISTS rather than an exception guard.

ALTER TYPE "PayStatus" ADD VALUE IF NOT EXISTS 'BARTER';

-- ---------------------------------------------------------------------------
-- 2. NotificationType.SAVED_ROLE_DEADLINE
-- ---------------------------------------------------------------------------

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SAVED_ROLE_DEADLINE';

-- ---------------------------------------------------------------------------
-- 3. Role.autoClosedAt — the marker that makes reopen safe
-- ---------------------------------------------------------------------------
-- Written ONLY by the apply-deadline cron, always alongside closedAt. A role
-- closed deliberately by a producer carries closedAt with this left NULL, so
-- POST /projects/:id/reopen-applications can never resurrect it.
--
-- Deliberately NOT backfilled. Nothing has ever written Role.closedAt in this
-- codebase's history (verified: application.service.ts reads it, no route or
-- service writes it), so there are no historical closures to classify — and
-- if any existed, marking them auto-closed would make them reopenable, which
-- is exactly the mistake this column exists to prevent.

ALTER TABLE "Role" ADD COLUMN IF NOT EXISTS "autoClosedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Role_autoClosedAt_idx" ON "Role"("autoClosedAt");

-- ---------------------------------------------------------------------------
-- 4. SavedRole.deadlineNotifiedAt — one reminder per save
-- ---------------------------------------------------------------------------

ALTER TABLE "SavedRole" ADD COLUMN IF NOT EXISTS "deadlineNotifiedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "SavedRole_talentId_createdAt_idx"
  ON "SavedRole"("talentId", "createdAt");

CREATE INDEX IF NOT EXISTS "SavedRole_deadlineNotifiedAt_idx"
  ON "SavedRole"("deadlineNotifiedAt");

-- ---------------------------------------------------------------------------
-- 5. Project(status, applyDeadline) — the hourly auto-close sweep's access path
-- ---------------------------------------------------------------------------
-- Without this the sweep sequentially scans every project once an hour.

CREATE INDEX IF NOT EXISTS "Project_status_applyDeadline_idx"
  ON "Project"("status", "applyDeadline");
