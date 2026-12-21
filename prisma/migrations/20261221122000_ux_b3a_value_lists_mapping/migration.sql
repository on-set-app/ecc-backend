-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md), the stored
-- value mapping. Ships only once a mobile build that knows the new values is
-- the minimum version: until then shipped builds still send and read the old
-- values, and the API accepts both.
--
-- Mapping (never widens who can see a person, never invents a fact; the
-- closest value otherwise):
--   TalentProfile.gender        OTHER             -> PREFER_NOT_TO_SAY
--   Role.gender                 OTHER             -> NON_BINARY
--   SavedSearch.filters.gender  OTHER             -> NON_BINARY (it finds roles)
--   TalentProfile.visibility    APPLICATIONS_ONLY -> HIDDEN
--   availabilityStatus          BUSY, busyUntil D >= today (Cairo)
--                                                 -> NOT_AVAILABLE, availableFrom D + 1
--                               BUSY, D < today   -> OPEN (what it reads today)
--                               NOT_LOOKING       -> NOT_AVAILABLE, no date
--   travelReadiness             INTERNATIONAL     -> ALL_EGYPT (openToTravel stays true)
-- busyUntil is cleared with BUSY (the day lives on as availableFrom), so the
-- B1 CHECK "busyUntil exactly while BUSY" keeps holding. Skill levels are not
-- rewritten: a stored level never changes. Eye and hair colours and clothing
-- sizes keep every value.
--
-- Before any row changes, every column value that changes is copied into
-- "ValueMappingBackup" (table, row id, column, old value, new value, when),
-- so scripts/ux-b3a-value-mapping-undo.sql can put each one back. The three
-- tables are locked against writes (reads go on) for the copy and the
-- update, so the copy matches exactly what changes.
--
-- Idempotent: a second run finds no old value, copies nothing and changes
-- nothing, so it can be re-run by hand (the same file) to map rows written
-- with old values later. The lock timeout makes a busy table fail fast
-- instead of queueing queries behind it.

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "ValueMappingBackup" (
    "id" SERIAL NOT NULL,
    "mapping" TEXT NOT NULL,
    "tableName" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "column" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "mappedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ValueMappingBackup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ValueMappingBackup_mapping_tableName_rowId_idx" ON "ValueMappingBackup"("mapping", "tableName", "rowId");

DO $ux_b3a_mapping$
DECLARE
  -- The Cairo calendar day, as the API reads it.
  today CONSTANT date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  moved integer;
BEGIN
  LOCK TABLE "TalentProfile", "Role", "SavedSearch" IN SHARE ROW EXCLUSIVE MODE;

  -- 1. The backup: one row per column value that changes below.
  INSERT INTO "ValueMappingBackup"
    ("mapping", "tableName", "rowId", "column", "oldValue", "newValue")
  SELECT 'ux_b3a', 'TalentProfile', "id", 'gender', 'OTHER', 'PREFER_NOT_TO_SAY'
  FROM "TalentProfile" WHERE "gender" = 'OTHER'
  UNION ALL
  SELECT 'ux_b3a', 'Role', "id", 'gender', 'OTHER', 'NON_BINARY'
  FROM "Role" WHERE "gender" = 'OTHER'
  UNION ALL
  SELECT 'ux_b3a', 'SavedSearch', "id", 'filters.gender', 'OTHER', 'NON_BINARY'
  FROM "SavedSearch" WHERE "filters" ->> 'gender' = 'OTHER'
  UNION ALL
  SELECT 'ux_b3a', 'TalentProfile', "id", 'visibility', 'APPLICATIONS_ONLY', 'HIDDEN'
  FROM "TalentProfile" WHERE "visibility" = 'APPLICATIONS_ONLY'
  UNION ALL
  SELECT 'ux_b3a', 'TalentProfile', "id", 'travelReadiness', 'INTERNATIONAL', 'ALL_EGYPT'
  FROM "TalentProfile" WHERE "travelReadiness" = 'INTERNATIONAL'
  UNION ALL
  -- Availability: the three columns of each row, together.
  SELECT 'ux_b3a', 'TalentProfile', p."id", v."column", v."oldValue", v."newValue"
  FROM "TalentProfile" p
  CROSS JOIN LATERAL (VALUES
    ('availabilityStatus', p."availabilityStatus"::text,
      CASE WHEN p."availabilityStatus" = 'BUSY' AND p."busyUntil" < today
        THEN 'OPEN' ELSE 'NOT_AVAILABLE' END),
    ('busyUntil', to_char(p."busyUntil", 'YYYY-MM-DD'), NULL),
    ('availableFrom', to_char(p."availableFrom", 'YYYY-MM-DD'),
      CASE WHEN p."availabilityStatus" = 'BUSY' AND p."busyUntil" >= today
        THEN to_char(p."busyUntil" + 1, 'YYYY-MM-DD') END)
  ) AS v("column", "oldValue", "newValue")
  WHERE p."availabilityStatus" IN ('BUSY', 'NOT_LOOKING');
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: % column values copied to "ValueMappingBackup"', moved;

  -- 2. The mapping.
  UPDATE "TalentProfile" SET "gender" = 'PREFER_NOT_TO_SAY'
  WHERE "gender" = 'OTHER';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: talent gender OTHER -> PREFER_NOT_TO_SAY: % rows', moved;

  UPDATE "Role" SET "gender" = 'NON_BINARY' WHERE "gender" = 'OTHER';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: role gender OTHER -> NON_BINARY: % rows', moved;

  UPDATE "SavedSearch"
  SET "filters" = jsonb_set("filters", '{gender}', '"NON_BINARY"')
  WHERE "filters" ->> 'gender' = 'OTHER';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: saved search gender OTHER -> NON_BINARY: % rows', moved;

  UPDATE "TalentProfile" SET "visibility" = 'HIDDEN'
  WHERE "visibility" = 'APPLICATIONS_ONLY';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: visibility APPLICATIONS_ONLY -> HIDDEN: % rows', moved;

  UPDATE "TalentProfile"
  SET "availabilityStatus" = CASE
        WHEN "availabilityStatus" = 'BUSY' AND "busyUntil" < today
          THEN 'OPEN'::"AvailabilityStatus"
        ELSE 'NOT_AVAILABLE'::"AvailabilityStatus" END,
      "availableFrom" = CASE
        WHEN "availabilityStatus" = 'BUSY' AND "busyUntil" >= today
          THEN "busyUntil" + 1 END,
      "busyUntil" = NULL
  WHERE "availabilityStatus" IN ('BUSY', 'NOT_LOOKING');
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: availability BUSY / NOT_LOOKING mapped: % rows', moved;

  UPDATE "TalentProfile" SET "travelReadiness" = 'ALL_EGYPT'
  WHERE "travelReadiness" = 'INTERNATIONAL';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: travel INTERNATIONAL -> ALL_EGYPT: % rows', moved;
END
$ux_b3a_mapping$;
