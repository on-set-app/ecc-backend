-- Talent profile phase (B5): a producer's saved talent.
-- Additive only: one new table, three indexes, two cascading foreign keys.
-- Generated with `prisma migrate diff`.
--
-- One row per (producer, talent) pair. Rows are never filtered out here: the
-- list leaves out a talent the producer cannot open right now (block, hide,
-- visibility, soft delete) and shows it again once they can. The talent never
-- reads this table.

-- CreateTable
CREATE TABLE "SavedTalent" (
    "id" TEXT NOT NULL,
    "producerId" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedTalent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SavedTalent_producerId_createdAt_id_idx" ON "SavedTalent"("producerId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "SavedTalent_talentId_idx" ON "SavedTalent"("talentId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedTalent_producerId_talentId_key" ON "SavedTalent"("producerId", "talentId");

-- AddForeignKey
ALTER TABLE "SavedTalent" ADD CONSTRAINT "SavedTalent_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "ProducerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedTalent" ADD CONSTRAINT "SavedTalent_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
