-- UX phase B8 (3 of 4, see 20261221180000_ux_b8_settings): the account's
-- push switch. A constant default: a catalog change, no rewrite, no backfill;
-- every account reads true.

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "pushEnabled" BOOLEAN NOT NULL DEFAULT true;
