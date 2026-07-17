-- Talent profile redesign: social links storage + talent-controlled
-- gallery ordering.

ALTER TABLE "TalentProfile" ADD COLUMN "socialLinks" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "MediaAsset" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

-- Backfill: preserve today's display order (isPrimary DESC, createdAt ASC)
-- for active gallery assets. AUDIO (voice samples) stays at 0 — it is
-- keyed by dialect, never rendered by position.
UPDATE "MediaAsset" m
SET "position" = sub.rn - 1
FROM (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "talentId"
           ORDER BY "isPrimary" DESC, "createdAt" ASC
         ) AS rn
  FROM "MediaAsset"
  WHERE "deletedAt" IS NULL AND "kind" IN ('IMAGE', 'VIDEO')
) sub
WHERE m.id = sub.id;

CREATE INDEX "MediaAsset_talentId_position_idx" ON "MediaAsset"("talentId", "position");
