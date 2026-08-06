-- ON-SET Phase 5: self-tape privacy + slate.
--
-- Sprint 11 stored submitted tapes as durable, unauthenticated public R2
-- URLs (tape.service.ts wrote r2.publicUrlFor(tapeKey) straight into
-- videoUrl). Anyone who ever obtained that link could replay the audition
-- forever, with no auth check and no revocation — including tapes from
-- minors. This migration moves the source of truth to object-storage KEYS
-- so the read path can mint short-lived signed URLs instead.
--
-- Every statement is guarded so re-running is a no-op.

ALTER TABLE "TapeRequest" ADD COLUMN IF NOT EXISTS "videoKey" TEXT;
ALTER TABLE "TapeRequest" ADD COLUMN IF NOT EXISTS "thumbKey" TEXT;
ALTER TABLE "TapeRequest" ADD COLUMN IF NOT EXISTS "expiredAt" TIMESTAMP(3);

-- Retention sweep predicate: SUBMITTED, not yet expired, older than cutoff.
CREATE INDEX IF NOT EXISTS "TapeRequest_status_submittedAt_expiredAt_idx"
  ON "TapeRequest"("status", "submittedAt", "expiredAt");

-- Key backfill -------------------------------------------------------------
-- Deliberately base-agnostic: rather than hardcoding a CDN hostname that
-- differs per environment (and would silently no-op in the wrong one), we
-- extract the key by its known prefix. Tape keys are always
--   talent/{talentId}/tape/{ulid}.{ext}
-- and their posters are
--   talent/{talentId}/thumb/{ulid}.jpg
-- so everything from the first "talent/" onward IS the key, whatever the
-- base in front of it.
--
-- R2Service.publicUrlFor() has two shapes: production concatenates the key
-- raw, while dev-stub mode percent-encodes it (encodeURIComponent turns the
-- slashes into %2F) so the local stub controller sees one path segment.
-- Handle both; anything matching neither is left NULL and falls back to the
-- legacy videoUrl on read.

UPDATE "TapeRequest"
SET "videoKey" = CASE
      WHEN "videoUrl" LIKE '%talent/%' THEN substring("videoUrl" from 'talent/.*$')
      WHEN "videoUrl" LIKE '%talent%2F%' THEN replace(substring("videoUrl" from 'talent%2F.*$'), '%2F', '/')
      ELSE NULL
    END
WHERE "videoUrl" IS NOT NULL AND "videoKey" IS NULL;

UPDATE "TapeRequest"
SET "thumbKey" = CASE
      WHEN "thumbUrl" LIKE '%talent/%' THEN substring("thumbUrl" from 'talent/.*$')
      WHEN "thumbUrl" LIKE '%talent%2F%' THEN replace(substring("thumbUrl" from 'talent%2F.*$'), '%2F', '/')
      ELSE NULL
    END
WHERE "thumbUrl" IS NOT NULL AND "thumbKey" IS NULL;

-- A key that did not come out under the expected prefix is a data problem,
-- not something to paper over: null it so the read path uses the legacy URL
-- and the fallback counter surfaces it, rather than minting a signed URL
-- for an object that isn't there.
UPDATE "TapeRequest" SET "videoKey" = NULL
  WHERE "videoKey" IS NOT NULL AND "videoKey" NOT LIKE 'talent/%/tape/%';
UPDATE "TapeRequest" SET "thumbKey" = NULL
  WHERE "thumbKey" IS NOT NULL AND "thumbKey" NOT LIKE 'talent/%/thumb/%';
