-- Round 4 set 3 (B2): two new skill level scales.
--   BACKGROUND — professional background sections: على دراية / اشتغلت فيه / مؤهل
--   LICENCE    — driving sections: بتعلم / معايا رخصة / محترف
-- (stored level values live in src/shared/taxonomy/skills.ts SKILL_LEVELS).
--
-- Enum values only: no section uses them yet, so no row changes. The skills
-- content import that puts sections on these scales is a later migration —
-- Postgres cannot use an enum value inside the transaction that added it.
-- IF NOT EXISTS keeps a re-run harmless.
ALTER TYPE "SkillLevelScale" ADD VALUE IF NOT EXISTS 'BACKGROUND';
ALTER TYPE "SkillLevelScale" ADD VALUE IF NOT EXISTS 'LICENCE';
