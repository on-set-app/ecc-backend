-- ON-SET Phase 2 correction (review finding, 2026-08-04).
-- The Phase 2 backfill archived every thread whose LATEST booking was
-- CANCELLED. That is only correct for cancel-after-accept (raw contact
-- details flowed while CONFIRMED). A booking cancelled straight from
-- ISSUED — the booking module's prescribed correct-and-reissue step —
-- must leave the thread open and PENDING like a decline does.
--
-- Reopen exactly those threads: latest booking CANCELLED, never
-- accepted, and the application still SHORTLISTED (an active
-- engagement). Application-terminal closes (rejected/withdrawn) are
-- untouched — their applications are no longer SHORTLISTED. Idempotent.
UPDATE "Thread" t
SET "conversationStatus" = 'PENDING',
    "closedAt" = NULL
FROM "Application" a
WHERE a."id" = t."applicationId"
  AND a."status" = 'SHORTLISTED'
  AND t."closedAt" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM (
      SELECT b."status", b."acceptedAt"
      FROM "Booking" b
      WHERE b."applicationId" = t."applicationId"
      ORDER BY b."issuedAt" DESC
      LIMIT 1
    ) latest
    WHERE latest."status" = 'CANCELLED' AND latest."acceptedAt" IS NULL
  );
