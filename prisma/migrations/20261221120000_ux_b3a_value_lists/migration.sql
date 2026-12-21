-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md). Step 1 of 3:
-- enum values only.
--
-- Postgres cannot use an enum value inside the transaction that added it, so
-- the columns and CHECKs (20261221121000_ux_b3a_value_lists_columns) and the
-- mapping of old values (20261221122000_ux_b3a_value_lists_mapping) follow.
-- No value is dropped: the old ones (Gender OTHER, ProfileVisibility
-- APPLICATIONS_ONLY, AvailabilityStatus BUSY / NOT_LOOKING, TravelReadiness
-- INTERNATIONAL) stay in the types for the previous API revision during
-- rollout; the API maps them on input and read.
-- IF NOT EXISTS keeps a re-run harmless.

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
