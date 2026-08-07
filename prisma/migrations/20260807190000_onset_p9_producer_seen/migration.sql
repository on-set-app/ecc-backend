-- ON-SET Phase 9 (B) — "N new" on the producer dashboard.
--
-- Deliberately NOT backfilled. Every existing application reads as unseen,
-- which is the honest answer: we have never recorded whether a producer
-- looked at any of them. Stamping them all as seen would silently tell a
-- producer they are caught up on a backlog they have not read, and that is
-- the one wrong answer a "new" counter can give.
ALTER TABLE "Application" ADD COLUMN "producerSeenAt" TIMESTAMP(3);

-- The dashboard counts unseen applications per role. Without this the count
-- is a scan of every application on the role.
CREATE INDEX "Application_roleId_producerSeenAt_idx"
  ON "Application" ("roleId", "producerSeenAt");
