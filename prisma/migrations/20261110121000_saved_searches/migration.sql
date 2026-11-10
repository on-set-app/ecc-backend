-- ON-SET 2 (T-05): a talent's saved searches and their alert sweeps.
-- Additive only: one enum, one enum value, one new table, two indexes, one
-- cascading foreign key.
--
-- `filters` is the role feed's own facet object (SavedSearchFilters); the
-- application validates it on write and on read. `lastAlertedAt` is the sweep
-- cursor; NULL means "never swept", and the cursor is then `createdAt`.

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'SAVED_SEARCH_MATCH';

-- CreateEnum
CREATE TYPE "SavedSearchFrequency" AS ENUM ('INSTANT', 'DAILY', 'OFF');

-- CreateTable
CREATE TABLE "SavedSearch" (
    "id" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "frequency" "SavedSearchFrequency" NOT NULL DEFAULT 'DAILY',
    "lastAlertedAt" TIMESTAMP(3),
    "newMatchCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedSearch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SavedSearch_frequency_lastAlertedAt_idx" ON "SavedSearch"("frequency", "lastAlertedAt");

-- CreateIndex
CREATE INDEX "SavedSearch_talentId_createdAt_idx" ON "SavedSearch"("talentId", "createdAt");

-- AddForeignKey
ALTER TABLE "SavedSearch" ADD CONSTRAINT "SavedSearch_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
