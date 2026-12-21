-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md). Step 3 of 3:
-- every stored old value moves to its new value.
--
-- Mapping (never widens who can see a person, never invents a fact; the
-- closest value otherwise):
--   TalentProfile.gender        OTHER             -> PREFER_NOT_TO_SAY
--   Role.gender                 OTHER             -> NON_BINARY
--   TalentProfile.visibility    APPLICATIONS_ONLY -> HIDDEN
--   availabilityStatus          BUSY, busyUntil D >= today (Cairo)
--                                                 -> NOT_AVAILABLE, availableFrom D + 1
--                               BUSY, D < today   -> OPEN (what it reads today)
--                               NOT_LOOKING       -> NOT_AVAILABLE, no date
--   travelReadiness             INTERNATIONAL     -> ALL_EGYPT (openToTravel stays true)
-- busyUntil is cleared with BUSY (the day lives on as availableFrom), so the
-- B1 CHECK "busyUntil exactly while BUSY" keeps holding. Skill levels are not
-- rewritten: a stored level never changes (LEGACY_SKILL_LEVELS ranks the
-- ones that left a ladder). Eye and hair colours and clothing sizes keep
-- every value.
--
-- Idempotent: a second run finds no old value and changes nothing, so it
-- can be run again on its own to map rows the previous API revision wrote
-- with old values while the deploy rolled out. One DO block, so it also runs
-- as a single statement (test/integration/ux-b3a-value-lists-migration.spec.ts
-- re-runs this file).
DO $ux_b3a_mapping$
DECLARE
  -- The Cairo calendar day, as the API reads it.
  today CONSTANT date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  moved integer;
BEGIN
  UPDATE "TalentProfile" SET "gender" = 'PREFER_NOT_TO_SAY'
  WHERE "gender" = 'OTHER';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: talent gender OTHER -> PREFER_NOT_TO_SAY: % rows', moved;

  UPDATE "Role" SET "gender" = 'NON_BINARY' WHERE "gender" = 'OTHER';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: role gender OTHER -> NON_BINARY: % rows', moved;

  UPDATE "TalentProfile" SET "visibility" = 'HIDDEN'
  WHERE "visibility" = 'APPLICATIONS_ONLY';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: visibility APPLICATIONS_ONLY -> HIDDEN: % rows', moved;

  UPDATE "TalentProfile"
  SET "availabilityStatus" = 'NOT_AVAILABLE',
      "availableFrom" = "busyUntil" + 1,
      "busyUntil" = NULL
  WHERE "availabilityStatus" = 'BUSY' AND "busyUntil" >= today;
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: availability BUSY -> NOT_AVAILABLE with a date: % rows', moved;

  UPDATE "TalentProfile"
  SET "availabilityStatus" = 'OPEN', "busyUntil" = NULL
  WHERE "availabilityStatus" = 'BUSY';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: availability BUSY (day passed) -> OPEN: % rows', moved;

  UPDATE "TalentProfile"
  SET "availabilityStatus" = 'NOT_AVAILABLE', "availableFrom" = NULL
  WHERE "availabilityStatus" = 'NOT_LOOKING';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: availability NOT_LOOKING -> NOT_AVAILABLE: % rows', moved;

  UPDATE "TalentProfile" SET "travelReadiness" = 'ALL_EGYPT'
  WHERE "travelReadiness" = 'INTERNATIONAL';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'ux_b3a: travel INTERNATIONAL -> ALL_EGYPT: % rows', moved;
END
$ux_b3a_mapping$;
