-- Drop the legacy Sprint 11 durable tape URLs.
--
-- These were a read-only fallback for rows the Phase 5 object-key backfill
-- could not parse. The platform has never run in production, so no such row
-- has ever existed anywhere — the backfill only ever ran against dev, where
-- TapeRequest is empty. Confirmed with the product owner 2026-08-08.
--
-- Dropping them also removes the last code path that could serve a durable,
-- unauthenticated URL to someone's audition. Keys are now the only source of
-- truth and every stream URL is signed per read.
ALTER TABLE "TapeRequest" DROP COLUMN "videoUrl";
ALTER TABLE "TapeRequest" DROP COLUMN "thumbUrl";
