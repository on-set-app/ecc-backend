-- UX phase B3a: undo of migration 20261221122000_ux_b3a_value_lists_mapping
-- (docs/ux-phase/B3a-value-lists.md).
--
-- Puts back every value the mapping changed, from "ValueMappingBackup". A
-- row is restored only while it still holds what the mapping wrote: a value
-- someone changed since is kept, and its backup row stays. The backup rows
-- of everything restored are removed, so running this again changes
-- nothing, and the mapping can be run again afterwards.
--
-- Run by hand, in one transaction:
--   psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f scripts/ux-b3a-value-mapping-undo.sql
-- The API accepts and reads the old values as long as the old-value
-- compatibility of UX phase B3a is in place; do not run this after it is
-- removed.

SET lock_timeout = '5s';

DO $ux_b3a_undo$
DECLARE
  restored integer;
BEGIN
  LOCK TABLE "TalentProfile", "Role", "SavedSearch" IN SHARE ROW EXCLUSIVE MODE;

  WITH done AS (
    UPDATE "TalentProfile" t SET "gender" = b."oldValue"::"Gender"
    FROM "ValueMappingBackup" b
    WHERE b."mapping" = 'ux_b3a' AND b."tableName" = 'TalentProfile'
      AND b."column" = 'gender' AND b."rowId" = t."id"
      AND t."gender"::text = b."newValue"
    RETURNING b."id"
  )
  DELETE FROM "ValueMappingBackup" WHERE "id" IN (SELECT "id" FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: talent gender: % rows', restored;

  WITH done AS (
    UPDATE "Role" r SET "gender" = b."oldValue"::"Gender"
    FROM "ValueMappingBackup" b
    WHERE b."mapping" = 'ux_b3a' AND b."tableName" = 'Role'
      AND b."column" = 'gender' AND b."rowId" = r."id"
      AND r."gender"::text = b."newValue"
    RETURNING b."id"
  )
  DELETE FROM "ValueMappingBackup" WHERE "id" IN (SELECT "id" FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: role gender: % rows', restored;

  WITH done AS (
    UPDATE "SavedSearch" s
    SET "filters" = jsonb_set(s."filters", '{gender}', to_jsonb(b."oldValue"))
    FROM "ValueMappingBackup" b
    WHERE b."mapping" = 'ux_b3a' AND b."tableName" = 'SavedSearch'
      AND b."column" = 'filters.gender' AND b."rowId" = s."id"
      AND s."filters" ->> 'gender' = b."newValue"
    RETURNING b."id"
  )
  DELETE FROM "ValueMappingBackup" WHERE "id" IN (SELECT "id" FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: saved search gender: % rows', restored;

  WITH done AS (
    UPDATE "TalentProfile" t
    SET "visibility" = b."oldValue"::"ProfileVisibility"
    FROM "ValueMappingBackup" b
    WHERE b."mapping" = 'ux_b3a' AND b."tableName" = 'TalentProfile'
      AND b."column" = 'visibility' AND b."rowId" = t."id"
      AND t."visibility"::text = b."newValue"
    RETURNING b."id"
  )
  DELETE FROM "ValueMappingBackup" WHERE "id" IN (SELECT "id" FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: visibility: % rows', restored;

  WITH done AS (
    UPDATE "TalentProfile" t
    SET "travelReadiness" = b."oldValue"::"TravelReadiness"
    FROM "ValueMappingBackup" b
    WHERE b."mapping" = 'ux_b3a' AND b."tableName" = 'TalentProfile'
      AND b."column" = 'travelReadiness' AND b."rowId" = t."id"
      AND t."travelReadiness"::text = b."newValue"
    RETURNING b."id"
  )
  DELETE FROM "ValueMappingBackup" WHERE "id" IN (SELECT "id" FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: travel: % rows', restored;

  -- Availability: the three columns of a row together, from the same run.
  WITH backup AS (
    SELECT s."rowId",
           s."oldValue" AS old_status, s."newValue" AS new_status,
           u."oldValue" AS old_busy, u."newValue" AS new_busy,
           f."oldValue" AS old_from, f."newValue" AS new_from,
           ARRAY[s."id", u."id", f."id"] AS ids
    FROM "ValueMappingBackup" s
    JOIN "ValueMappingBackup" u
      ON u."mapping" = s."mapping" AND u."tableName" = s."tableName"
     AND u."rowId" = s."rowId" AND u."mappedAt" = s."mappedAt"
     AND u."column" = 'busyUntil'
    JOIN "ValueMappingBackup" f
      ON f."mapping" = s."mapping" AND f."tableName" = s."tableName"
     AND f."rowId" = s."rowId" AND f."mappedAt" = s."mappedAt"
     AND f."column" = 'availableFrom'
    WHERE s."mapping" = 'ux_b3a' AND s."tableName" = 'TalentProfile'
      AND s."column" = 'availabilityStatus'
  ), done AS (
    UPDATE "TalentProfile" t
    SET "availabilityStatus" = b.old_status::"AvailabilityStatus",
        "busyUntil" = b.old_busy::date,
        "availableFrom" = b.old_from::date
    FROM backup b
    WHERE t."id" = b."rowId"
      AND t."availabilityStatus"::text = b.new_status
      AND to_char(t."busyUntil", 'YYYY-MM-DD') IS NOT DISTINCT FROM b.new_busy
      AND to_char(t."availableFrom", 'YYYY-MM-DD') IS NOT DISTINCT FROM b.new_from
    RETURNING b.ids
  )
  DELETE FROM "ValueMappingBackup"
  WHERE "id" IN (SELECT unnest(ids) FROM done);
  GET DIAGNOSTICS restored = ROW_COUNT;
  RAISE NOTICE 'ux_b3a undo: availability: % column values', restored;
END
$ux_b3a_undo$;
