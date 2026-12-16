-- =============================================================================
-- Round 4 set 3 (D, decision 7) — blocking with a reason.
--   * TalentProducerBlock: the reason and note behind each entry of
--     TalentProfile.blockedProducers, keyed by the pair (admin only)
--   * Report.source (DIRECT | BLOCK, existing rows DIRECT) and
--     Report.blockReason, so moderation sees a block's report and its reason
--   * notification type TALENT_UNAVAILABLE (the producer's neutral notice)
-- Schema part generated with `prisma migrate diff`; backfill appended by hand.
-- Nothing existing is changed or removed: blockedProducers stays the block
-- list every reader uses, and the new table only rides alongside it.
-- =============================================================================

-- CreateEnum
CREATE TYPE "ReportSource" AS ENUM ('DIRECT', 'BLOCK');

-- AlterEnum (the new value is not used inside this migration)
ALTER TYPE "NotificationType" ADD VALUE 'TALENT_UNAVAILABLE';

-- AlterTable
ALTER TABLE "Report" ADD COLUMN     "blockReason" TEXT,
ADD COLUMN     "source" "ReportSource" NOT NULL DEFAULT 'DIRECT';

-- CreateTable
CREATE TABLE "TalentProducerBlock" (
    "talentId" TEXT NOT NULL,
    "producerId" TEXT NOT NULL,
    "reason" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TalentProducerBlock_pkey" PRIMARY KEY ("talentId","producerId")
);

-- CreateIndex
CREATE INDEX "TalentProducerBlock_producerId_createdAt_idx" ON "TalentProducerBlock"("producerId", "createdAt");

-- CreateIndex
CREATE INDEX "TalentProducerBlock_createdAt_idx" ON "TalentProducerBlock"("createdAt");

-- AddForeignKey
ALTER TABLE "TalentProducerBlock" ADD CONSTRAINT "TalentProducerBlock_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TalentProducerBlock" ADD CONSTRAINT "TalentProducerBlock_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "ProducerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---- Backfill (re-runnable; test/integration/talent-block-migration runs
-- ---- everything below this line again) -----------------------------------

-- One row per block already in force, with no reason and no note (none was
-- ever asked for). The block time was never recorded, so createdAt is the
-- migration time. Ids of producers that no longer exist are skipped (the
-- foreign key would refuse them); the array keeps them, as before.
INSERT INTO "TalentProducerBlock" ("talentId", "producerId", "createdAt", "updatedAt")
SELECT DISTINCT t."id", p."id", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "TalentProfile" t
CROSS JOIN LATERAL unnest(t."blockedProducers") AS b("producerId")
JOIN "ProducerProfile" p ON p."id" = b."producerId"
ON CONFLICT ("talentId", "producerId") DO NOTHING;
