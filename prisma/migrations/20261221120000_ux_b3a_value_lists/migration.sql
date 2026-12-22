-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md). Step 1 of 2:
-- enum values only.
--
-- Postgres cannot use an enum value inside the transaction that added it, so
-- the columns and CHECKs follow in 20261221121000_ux_b3a_value_lists_columns.
-- No value is dropped and no stored value is rewritten: the old ones
-- (Gender OTHER, ProfileVisibility APPLICATIONS_ONLY, AvailabilityStatus BUSY
-- / NOT_LOOKING, TravelReadiness INTERNATIONAL) stay valid, because shipped
-- app builds still send and read them. Moving stored values to the new list
-- is a separate, later migration (feat/ux-b3a-value-mapping).
-- IF NOT EXISTS keeps a re-run harmless. The lock timeout makes a busy type
-- fail the deploy fast instead of queueing queries behind it.

SET lock_timeout = '5s';

ALTER TYPE "Gender" ADD VALUE IF NOT EXISTS 'NON_BINARY';
ALTER TYPE "Gender" ADD VALUE IF NOT EXISTS 'PREFER_NOT_TO_SAY';

ALTER TYPE "ProfileVisibility" ADD VALUE IF NOT EXISTS 'VERIFIED_PRODUCERS';

ALTER TYPE "AvailabilityStatus" ADD VALUE IF NOT EXISTS 'LIMITED';
ALTER TYPE "AvailabilityStatus" ADD VALUE IF NOT EXISTS 'NOT_AVAILABLE';

ALTER TYPE "TravelReadiness" ADD VALUE IF NOT EXISTS 'SELECTED_GOVERNORATES';

ALTER TYPE "HairColor" ADD VALUE IF NOT EXISTS 'DARK_BROWN';
ALTER TYPE "HairColor" ADD VALUE IF NOT EXISTS 'BALD';

ALTER TYPE "EyeColor" ADD VALUE IF NOT EXISTS 'BLACK';

ALTER TYPE "SkillLevelScale" ADD VALUE IF NOT EXISTS 'STUNT';
ALTER TYPE "SkillLevelScale" ADD VALUE IF NOT EXISTS 'ACCENT';
