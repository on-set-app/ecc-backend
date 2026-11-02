-- QA 2026-11-02 (moderation slice): reversible takedown ("hide the subject")
-- replaces the deletedAt soft-delete, plus the approved snapshot that powers
-- the re-review diff. Additive only.

-- AlterTable
ALTER TABLE "ProducerProfile" ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenBy" TEXT,
ADD COLUMN     "hiddenReason" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "approvedSnapshot" JSONB,
ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenBy" TEXT,
ADD COLUMN     "hiddenReason" TEXT;

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenBy" TEXT,
ADD COLUMN     "hiddenReason" TEXT;

-- CreateIndex
CREATE INDEX "ProducerProfile_hiddenAt_idx" ON "ProducerProfile"("hiddenAt");

-- CreateIndex
CREATE INDEX "Project_hiddenAt_idx" ON "Project"("hiddenAt");

-- CreateIndex
CREATE INDEX "TalentProfile_hiddenAt_idx" ON "TalentProfile"("hiddenAt");
