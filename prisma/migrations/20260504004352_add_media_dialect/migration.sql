-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "dialect" TEXT;

-- CreateIndex
CREATE INDEX "MediaAsset_talentId_kind_dialect_idx" ON "MediaAsset"("talentId", "kind", "dialect");
