-- UX phase B8: the settings screens and the offer additions
-- (docs/ux-phase/B8-settings.md).
--
-- What changes (additive only; the app revision still serving while this runs
-- never writes or reads any of it):
--   1. SupportRequest (new table and enum): "Contact support" from settings.
--   2. Report: ReportSubjectType gains GENERAL (a report about no particular
--      subject), ReportReason gains SUSPICIOUS_CASTING and PRIVACY_CONCERN
--      (ADD VALUE, appended), and subjectId becomes nullable, NULL exactly for
--      GENERAL (a CHECK, below).
--   3. User.pushEnabled, the account's push switch. A constant default, so
--      adding it is a catalog change: no table rewrite, no backfill.
--   4. Booking gains replyBy (a DATE), usageTerms and the talent's two stamps
--      (attendance confirmed, shoot done). Nullable, catalog-only.
-- No stored value is rewritten: every existing Report keeps its subject, every
-- User reads pushEnabled = true, every Booking reads NULL in the new columns.
--
-- Hand-written (Prisma models no CHECK constraints, so schema.prisma carries a
-- comment and this is not drift): Report_subject_general_check. Every
-- existing row has a subject and none is GENERAL, so it validates. It compares
-- "subjectType"::text, not the enum: GENERAL is added in this same transaction
-- and Postgres refuses an enum literal before its ADD VALUE commits ("unsafe
-- use of new value"); the text comparison never parses it as the enum. NOT
-- VALID + VALIDATE saves no lock time here (the DROP NOT NULL above already
-- holds ACCESS EXCLUSIVE on "Report" until this migration commits); it follows
-- the repo's pattern for CHECKs. The report table is small.
--
-- Old code during the rollout: the previous revision writes subjectId on
-- every report (its four types), so the CHECK holds for its writes; it never
-- sets pushEnabled (the default applies) and never touches the new columns.
-- No GENERAL report and no new reason exists until a new app build sends one.
--
-- The lock timeout makes a busy "User", "Report" or "Booking" fail the deploy
-- fast instead of queueing every query behind this migration.
--
-- Reverse: DROP TABLE "SupportRequest"; DROP TYPE "SupportRequestStatus";
-- ALTER TABLE "Report" DROP CONSTRAINT "Report_subject_general_check" (and SET
-- NOT NULL only once no GENERAL row is left); ALTER TABLE "User" DROP COLUMN
-- "pushEnabled"; ALTER TABLE "Booking" DROP COLUMN "replyBy", DROP COLUMN
-- "usageTerms", DROP COLUMN "talentAttendanceConfirmedAt", DROP COLUMN
-- "talentCompletedAt". Postgres cannot drop an enum value; unused values are
-- harmless.
--
-- UX phase B8 is four migration files, one per existing table touched, so each
-- holds its table's lock only for its own short transaction (one transaction
-- holding Booking, Report and User together could also deadlock with an
-- account deletion, which locks User and then reads Booking):
--   20261221180000_ux_b8_settings          SupportRequest (new table)
--   20261221180100_ux_b8_report_general    Report: GENERAL, two reasons, CHECK
--   20261221180200_ux_b8_push_enabled      User.pushEnabled
--   20261221180300_ux_b8_booking_extras    Booking: offer and talent columns
-- A failure stops the deploy at that file; the files before it are additive
-- and harmless to the previous app revision.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "SupportRequestStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateTable
CREATE TABLE "SupportRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "status" "SupportRequestStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "SupportRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportRequest_status_createdAt_idx" ON "SupportRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "SupportRequest_userId_createdAt_idx" ON "SupportRequest"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "SupportRequest" ADD CONSTRAINT "SupportRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRequest" ADD CONSTRAINT "SupportRequest_resolvedBy_fkey" FOREIGN KEY ("resolvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
