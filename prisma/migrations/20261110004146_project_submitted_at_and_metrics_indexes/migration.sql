-- Control Room (2026-11-10): Project.submittedAt and the metrics indexes.
-- Additive only: one nullable column, eight plain B-tree indexes, one backfill.
--
-- submittedAt = when the project last entered PENDING_REVIEW (first submit,
-- or a live edit sent back to review). Written by the application from now on.

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Application_createdAt_idx" ON "Application"("createdAt");

-- CreateIndex
CREATE INDEX "Booking_acceptedAt_idx" ON "Booking"("acceptedAt");

-- CreateIndex
CREATE INDEX "Booking_issuedAt_idx" ON "Booking"("issuedAt");

-- CreateIndex
CREATE INDEX "Booking_declinedAt_idx" ON "Booking"("declinedAt");

-- CreateIndex
CREATE INDEX "Project_firstPublishedAt_idx" ON "Project"("firstPublishedAt");

-- CreateIndex
CREATE INDEX "Project_status_submittedAt_idx" ON "Project"("status", "submittedAt");

-- CreateIndex
CREATE INDEX "Report_createdAt_idx" ON "Report"("createdAt");

-- CreateIndex
CREATE INDEX "Verification_createdAt_idx" ON "Verification"("createdAt");


-- Backfill. Projects waiting in review now: their updatedAt is the best
-- available submit time, and it is what the queue already sorted by.
--
-- Every other project stays NULL on purpose. Nothing records when a decided
-- project was submitted: the only audit rows are the approve/reject decisions
-- (decision time, not submit time), and updatedAt has moved since. A NULL
-- keeps those projects out of team decision speed rather than inventing a
-- wait; the queue falls back to updatedAt when submittedAt is NULL.
UPDATE "Project"
SET "submittedAt" = "updatedAt"
WHERE "status" = 'PENDING_REVIEW' AND "submittedAt" IS NULL;
