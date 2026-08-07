-- ON-SET Phase 8 — Hub, Calendar & Notification Intelligence.
--
-- Every statement is idempotent. A partially-applied migration must be
-- re-runnable without manual repair, because the alternative is someone
-- editing production by hand at the worst possible moment.
--
-- Note on error codes: a missing INDEX raises undefined_table (42P01), not
-- undefined_object — learned the hard way in Phase 6. All index creation
-- below uses IF NOT EXISTS rather than exception guards.
--
-- NOT in this migration: TalentUnavailableDay. It already exists — it was
-- plumbed into the schema in Phase 2 with no code behind it, and Phase 8
-- only adds read/write paths. Its @@unique([talentId, date]) already serves
-- the calendar's range scan, so it needs no new index either.

-- ---------------------------------------------------------------------------
-- 1. NotificationType — the scheduled family
-- ---------------------------------------------------------------------------
-- Enum values cannot be added inside a transaction block on older
-- PostgreSQL, hence IF NOT EXISTS rather than an exception guard.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SHOOT_REMINDER';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SHOOT_TODAY';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'RATING_REMINDER';

-- ---------------------------------------------------------------------------
-- 2. NotificationPriority — the delivery tier
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  CREATE TYPE "NotificationPriority" AS ENUM ('INSTANT', 'STANDARD', 'SILENT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- Existing rows default to STANDARD: push, but do not shout. It is the only
-- safe assumption about a notification nobody classified — INSTANT would
-- retroactively promote months of noise, SILENT would retroactively claim we
-- suppressed pushes we in fact sent.
ALTER TABLE "Notification"
  ADD COLUMN IF NOT EXISTS "priority" "NotificationPriority" NOT NULL DEFAULT 'STANDARD';

-- ---------------------------------------------------------------------------
-- 3. Project.addressLine — the one non-public project field
-- ---------------------------------------------------------------------------
-- City and governorate are casting information. A street address is where a
-- named person will physically be on a known date, which is why it is absent
-- from every public and discovery read and gated behind an ACCEPTED booking.

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "addressLine" TEXT;

-- ---------------------------------------------------------------------------
-- 4. Project(shootStart) — conflict detection + the shoot sweeps
-- ---------------------------------------------------------------------------
-- Both scheduled sweeps drive from "projects whose shootStart falls in this
-- window", and conflict detection joins through here to find a talent's
-- committed dates. Without this each is a sequential scan.

CREATE INDEX IF NOT EXISTS "Project_shootStart_idx" ON "Project"("shootStart");

-- ---------------------------------------------------------------------------
-- 5. Booking dedup stamps
-- ---------------------------------------------------------------------------
-- One column per sweep rather than a shared "lastNotifiedAt": the three fire
-- on different schedules against the same booking, and a single stamp would
-- let the T-2 reminder suppress the shoot-day one.
--
-- Deliberately NOT backfilled. Leaving them NULL on existing rows means the
-- first sweep after deploy considers historical bookings — which is correct,
-- because the sweeps also bound on the shoot/completion window, so only
-- genuinely upcoming or recently-completed work is eligible. Backfilling a
-- stamp would instead permanently suppress the first real reminder for every
-- booking already in flight.

ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "shootReminderSentAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "shootDayNotifiedAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "ratingReminderSentAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Booking_status_shootReminderSentAt_idx"
  ON "Booking"("status", "shootReminderSentAt");

CREATE INDEX IF NOT EXISTS "Booking_status_shootDayNotifiedAt_idx"
  ON "Booking"("status", "shootDayNotifiedAt");

-- The rating nudge scans (status = COMPLETED, completedAt in window) across
-- ALL parties. The existing (talentId, status, completedAt) and
-- (producerId, status, completedAt) indexes are both party-scoped and cannot
-- serve it.
CREATE INDEX IF NOT EXISTS "Booking_status_completedAt_idx"
  ON "Booking"("status", "completedAt");
