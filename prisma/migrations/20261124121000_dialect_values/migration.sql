-- Production round 2 (decision 12): the Dialect enum grows from five values to
-- fourteen. ADD VALUE only — no rebuild, no rename — so every stored row and
-- every shipped client keeps working. EGYPTIAN stays the Cairene / general
-- Egyptian dialect.
--
-- A value added here cannot be used in the transaction that adds it, so the
-- data migration that writes these values is the next, separate migration
-- (20261124121100_dialect_skills_to_dialects).

-- AlterEnum
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'SAIDI';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'ALEXANDRIAN';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'CANAL';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'FELLAHI';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'BEDOUIN';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'NUBIAN';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'IRAQI';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'MAGHREBI';
ALTER TYPE "Dialect" ADD VALUE IF NOT EXISTS 'SUDANESE';
