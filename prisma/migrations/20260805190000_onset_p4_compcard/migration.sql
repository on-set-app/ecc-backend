-- ON-SET Phase 4: comp-card depth — skin tone, showreel designation,
-- share-slug backfill, typed-slot vocabulary backfill, external-credit
-- client line, recommendation %.

-- Spec-grid skin tone (the prototype shows it but never collects it).
CREATE TYPE "SkinTone" AS ENUM ('FAIR', 'WHEAT', 'TAN', 'BROWN', 'DEEP');

ALTER TABLE "TalentProfile" ADD COLUMN "skinTone" "SkinTone";
ALTER TABLE "TalentProfile" ADD COLUMN "ratingRecommendPct" INTEGER;
ALTER TABLE "ExternalCredit" ADD COLUMN "client" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "isShowreel" BOOLEAN NOT NULL DEFAULT false;

-- Backfill ① — typed-slot vocabulary: every untyped active photo becomes
-- OTHER (the portfolio bucket) so the typed slots read as genuinely empty.
UPDATE "MediaAsset"
SET "shotType" = 'OTHER'
WHERE "kind" = 'IMAGE' AND "shotType" IS NULL AND "deletedAt" IS NULL;

-- Backfill ② — showreel: the oldest active video per talent becomes the
-- designated showreel. Guarded so a re-run (or a talent that already has
-- one) never creates a second.
UPDATE "MediaAsset" m
SET "isShowreel" = true
WHERE m."id" IN (
  SELECT DISTINCT ON ("talentId") "id"
  FROM "MediaAsset"
  WHERE "kind" = 'VIDEO' AND "deletedAt" IS NULL
  ORDER BY "talentId", "createdAt" ASC, "id" ASC
)
AND NOT EXISTS (
  SELECT 1 FROM "MediaAsset" s
  WHERE s."talentId" = m."talentId"
    AND s."isShowreel" = true
    AND s."deletedAt" IS NULL
);

-- Backfill ③ — share slug: lowercased displayName, whitespace → '-',
-- keep Arabic/Latin letters, digits and hyphens only, collapse/trim
-- hyphens, fall back to 'talent' when almost nothing survives, then
-- always suffix the last 6 chars of the profile cuid (collision-proof,
-- deterministic — the service generates the same shape on create).
UPDATE "TalentProfile" t
SET "slug" = sub."slug"
FROM (
  SELECT "id",
    (CASE WHEN length("base") < 2 THEN 'talent' ELSE "base" END)
      || '-' || right("id", 6) AS "slug"
  FROM (
    SELECT "id",
      trim(BOTH '-' FROM
        regexp_replace(
          regexp_replace(
            regexp_replace(lower("displayName"), '\s+', '-', 'g'),
            '[^a-z0-9؀-ۿ-]', '', 'g'),
          '-{2,}', '-', 'g')
      ) AS "base"
    FROM "TalentProfile"
    WHERE "slug" IS NULL
  ) raw
) sub
WHERE t."id" = sub."id" AND t."slug" IS NULL;

-- Backfill ④ — recommendation %: share of producer→talent ratings scoring
-- ≥4, only where the sample is big enough (RATING_RECOMMEND_MIN_COUNT = 3).
UPDATE "TalentProfile" t
SET "ratingRecommendPct" = sub."pct"
FROM (
  SELECT "talentId",
    round(100.0 * count(*) FILTER (WHERE "score" >= 4) / count(*))::int AS "pct",
    count(*) AS "cnt"
  FROM "Rating"
  WHERE "direction" = 'PRODUCER_RATES_TALENT'
  GROUP BY "talentId"
) sub
WHERE t."id" = sub."talentId"
  AND sub."cnt" >= 3
  AND t."ratingRecommendPct" IS NULL;
