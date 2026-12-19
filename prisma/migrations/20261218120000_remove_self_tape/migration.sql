-- =============================================================================
-- Simplification — remove self-tape with all its data
-- (docs/round-4/SIMPLIFICATION.md).
--   * chat narration lines of the tape events (Message kind SYSTEM,
--     systemEventType 'tape_request.*') are deleted, not kept with a neutral
--     fallback: nothing renders them any more and they point at requests that
--     no longer exist. Threads whose latest line was one of them get their
--     lastMessageAt recomputed first, so the inbox order stays honest. Unread
--     counts are derived from Message.createdAt against the read markers, so
--     they shrink with the rows and need no fix-up.
--   * the TAPE_* notification rows are deleted, then NotificationType is
--     recreated without the four TAPE_* values (what `prisma migrate diff`
--     generates for a removed enum value). The USING cast would fail on any
--     row still holding a TAPE_* value, hence the delete first.
--   * TapeRequest (its indexes, partial unique index and foreign keys go with
--     it) and the TapeRequestStatus enum are dropped
--   * Application.hasTape and its (roleId, hasTape) index are dropped
--   * ClientLink.includeTapes is dropped
-- The stored tape videos and posters in R2 are deleted BEFORE this migration
-- by the purge-tape-objects Cloud Run job (src/ops/purge-tape-objects.ts),
-- which reads their keys from TapeRequest; deploy.yml runs it first.
-- Generated with `prisma migrate diff`, then the data steps added in front.
-- The lock timeout makes a busy table fail the deploy fast instead of queueing
-- every query behind it. Recreating the enum rewrites "Notification" under an
-- exclusive lock; the table is small enough for that to take moments.
-- =============================================================================

SET lock_timeout = '5s';

-- Data: chat threads whose latest line is a tape narration fall back to their
-- latest remaining message (or their creation time when none is left). A
-- separate statement before the delete: one statement sees one snapshot.
UPDATE "Thread" t
SET "lastMessageAt" = COALESCE(
  (
    SELECT max(m."createdAt")
    FROM "Message" m
    WHERE m."threadId" = t."id"
      AND NOT (
        m."kind" = 'SYSTEM'
        AND m."systemEventType" IN (
          'tape_request.created',
          'tape_request.submitted',
          'tape_request.declined',
          'tape_request.cancelled'
        )
      )
  ),
  t."createdAt"
)
WHERE EXISTS (
  SELECT 1
  FROM "Message" m
  WHERE m."threadId" = t."id"
    AND m."kind" = 'SYSTEM'
    AND m."systemEventType" IN (
      'tape_request.created',
      'tape_request.submitted',
      'tape_request.declined',
      'tape_request.cancelled'
    )
    AND m."createdAt" >= t."lastMessageAt"
);

-- Data: the tape narration lines themselves.
DELETE FROM "Message"
WHERE "kind" = 'SYSTEM'
  AND "systemEventType" IN (
    'tape_request.created',
    'tape_request.submitted',
    'tape_request.declined',
    'tape_request.cancelled'
  );

-- Data: the tape notifications, before their enum values go.
DELETE FROM "Notification"
WHERE "type" IN ('TAPE_REQUESTED', 'TAPE_SUBMITTED', 'TAPE_DECLINED', 'TAPE_CANCELLED');

-- AlterEnum
BEGIN;
CREATE TYPE "NotificationType_new" AS ENUM ('APPLICATION_SHORTLISTED', 'APPLICATION_REJECTED', 'APPLICATION_WITHDRAWN', 'BOOKING_ISSUED', 'BOOKING_ACCEPTED', 'BOOKING_DECLINED', 'BOOKING_CANCELLED', 'BOOKING_COMPLETED', 'MESSAGE_RECEIVED', 'REVIEW_RECEIVED', 'INVITE_RECEIVED', 'ROLE_MATCHED', 'PROJECT_DATES_CHANGED', 'VERIFICATION_APPROVED', 'VERIFICATION_REJECTED', 'SAVED_ROLE_DEADLINE', 'SHOOT_REMINDER', 'SHOOT_TODAY', 'RATING_REMINDER', 'PROJECT_APPROVED', 'PROJECT_REJECTED', 'MODERATION_WARNING', 'CONTENT_HIDDEN', 'CONTENT_RESTORED', 'REPORT_RESOLVED', 'SAVED_SEARCH_MATCH', 'CLIENT_PICKS_RECEIVED', 'PRODUCER_VERIFICATION_EXPIRING', 'PRODUCER_VERIFICATION_EXPIRED', 'REFERRAL_SEAT_EARNED', 'TALENT_UNAVAILABLE');
ALTER TABLE "Notification" ALTER COLUMN "type" TYPE "NotificationType_new" USING ("type"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "NotificationType_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "TapeRequest" DROP CONSTRAINT "TapeRequest_applicationId_fkey";

-- DropForeignKey
ALTER TABLE "TapeRequest" DROP CONSTRAINT "TapeRequest_producerId_fkey";

-- DropForeignKey
ALTER TABLE "TapeRequest" DROP CONSTRAINT "TapeRequest_talentId_fkey";

-- DropIndex
DROP INDEX "Application_roleId_hasTape_idx";

-- AlterTable
ALTER TABLE "Application" DROP COLUMN "hasTape";

-- AlterTable
ALTER TABLE "ClientLink" DROP COLUMN "includeTapes";

-- DropTable
DROP TABLE "TapeRequest";

-- DropEnum
DROP TYPE "TapeRequestStatus";
