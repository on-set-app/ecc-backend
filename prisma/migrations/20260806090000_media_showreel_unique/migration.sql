-- "At most one active showreel per talent" was enforced only by application
-- transactions running at READ COMMITTED, so two concurrent registrations of
-- a talent's first videos could each observe zero showreels and both set the
-- flag — after which the self-heal on delete short-circuits and never
-- reconciles. Prisma cannot express a partial unique index, so it is
-- hand-written here.
CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_talentId_showreel_key"
  ON "MediaAsset"("talentId")
  WHERE "isShowreel" AND "deletedAt" IS NULL;
