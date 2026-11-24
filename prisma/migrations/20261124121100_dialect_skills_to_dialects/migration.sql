-- Production round 2 (decision 12): the dialect "skills" leave the skills
-- taxonomy and become dialects. Stored picks move with this map
-- (shared/taxonomy/skills.ts LEGACY_DIALECT_SKILL_VALUES):
--
--   صعيدي → SAIDI           إسكندراني → ALEXANDRIAN   بورسعيدي → CANAL
--   نوبي → NUBIAN           بدوي → BEDOUIN            خليجي → KHALEEJI
--   شامي → LEVANTINE        مغربي → MAGHREBI          عربي فصحى سليم → MSA
--
-- Separate from 20261124121000_dialect_values on purpose: Postgres cannot use
-- an enum value inside the transaction that added it.
--
-- What moves:
--   1. TalentProfile.skills and TalentProfile.skillsDetailed ([{skill, level?}],
--      the level is dropped — dialects have none) → TalentProfile.dialects.
--   2. Role.requiredSkills and Role.preferredSkills → Role.dialects, up to the
--      role maximum of 5 dialects (AddRoleInput). Existing dialects are always
--      kept; new ones are appended in the map's order until the role holds 5,
--      then it stops. A value whose dialect did not fit STAYS in the skill list
--      as text (the legacy bucket renders it as stored), so nothing is lost;
--      the number of such roles is logged.
--   3. Live applications (SUBMITTED / SHORTLISTED = LIVE_APPLICATION_STATUSES)
--      on a touched role or by a touched talent get their skill-hit sort keys
--      re-scored, the same rule as ApplicationRepository.recomputeSkillHits*.
--
-- Dialects are de-duplicated (a value already present is not added twice) and
-- existing order is preserved. Idempotent: a second run finds no movable value
-- and changes nothing. One DO block, so it also runs as a single statement
-- (test/integration/dialect-skill-migration.spec.ts re-runs this file).
DO $dialect_skills$
DECLARE
  legacy_skills CONSTANT text[] := ARRAY[
    'صعيدي', 'إسكندراني', 'بورسعيدي', 'نوبي', 'بدوي',
    'خليجي', 'شامي', 'مغربي', 'عربي فصحى سليم'
  ];
  legacy_dialects CONSTANT "Dialect"[] := ARRAY[
    'SAIDI', 'ALEXANDRIAN', 'CANAL', 'NUBIAN', 'BEDOUIN',
    'KHALEEJI', 'LEVANTINE', 'MAGHREBI', 'MSA'
  ]::"Dialect"[];
  role_dialects_max CONSTANT integer := 5;
  skills_for_completeness CONSTANT integer := 3;

  touched_talents text[] := '{}';
  touched_roles text[] := '{}';
  talents_below_skill_mark integer := 0;
  roles_over_cap integer := 0;
  rescored integer := 0;

  ro record;
  wanted "Dialect"[];
  accepted "Dialect"[];
  kept "Dialect"[];
  movable text[];
  room integer;
BEGIN
  -- 1. Talents ---------------------------------------------------------------
  WITH before AS (
    SELECT tp."id", COALESCE(tp."skills", '{}') AS old_skills
    FROM "TalentProfile" tp
  ),
  moved AS (
    UPDATE "TalentProfile" t
    SET
      "dialects" = COALESCE(t."dialects", '{}') || ARRAY(
        SELECT legacy_dialects[i]
        FROM generate_subscripts(legacy_skills, 1) AS i
        WHERE (
            legacy_skills[i] = ANY (COALESCE(t."skills", '{}'))
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(t."skillsDetailed") = 'array'
                     THEN t."skillsDetailed" ELSE '[]'::jsonb END
              ) AS e(pick)
              WHERE e.pick ->> 'skill' = legacy_skills[i]
            )
          )
          AND NOT (legacy_dialects[i] = ANY (COALESCE(t."dialects", '{}')))
        ORDER BY i
      ),
      "skills" = ARRAY(
        SELECT x.s
        FROM unnest(COALESCE(t."skills", '{}')) WITH ORDINALITY AS x(s, n)
        WHERE NOT (x.s = ANY (legacy_skills))
        ORDER BY x.n
      ),
      "skillsDetailed" = CASE
        WHEN jsonb_typeof(t."skillsDetailed") = 'array' THEN COALESCE(
          (
            SELECT jsonb_agg(e.pick ORDER BY e.n)
            FROM jsonb_array_elements(t."skillsDetailed")
              WITH ORDINALITY AS e(pick, n)
            WHERE NOT (COALESCE(e.pick ->> 'skill', '') = ANY (legacy_skills))
          ),
          '[]'::jsonb
        )
        ELSE t."skillsDetailed"
      END
    FROM before b
    WHERE b."id" = t."id"
      AND (
        COALESCE(t."skills", '{}') && legacy_skills
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(t."skillsDetailed") = 'array'
                 THEN t."skillsDetailed" ELSE '[]'::jsonb END
          ) AS e(pick)
          WHERE e.pick ->> 'skill' = ANY (legacy_skills)
        )
      )
    RETURNING t."id", cardinality(b.old_skills) AS old_count,
      cardinality(t."skills") AS new_count
  )
  SELECT
    COALESCE(array_agg(m."id"), '{}'),
    count(*) FILTER (
      WHERE m.old_count >= skills_for_completeness
        AND m.new_count < skills_for_completeness
    )
  INTO touched_talents, talents_below_skill_mark
  FROM moved m;

  -- 2. Roles (bounded by role_dialects_max, so row by row) ---------------------
  FOR ro IN
    SELECT
      r."id",
      COALESCE(r."dialects", '{}') AS dialects,
      COALESCE(r."requiredSkills", '{}') AS required,
      COALESCE(r."preferredSkills", '{}') AS preferred
    FROM "Role" r
    WHERE COALESCE(r."requiredSkills", '{}') && legacy_skills
       OR COALESCE(r."preferredSkills", '{}') && legacy_skills
  LOOP
    wanted := ARRAY(
      SELECT legacy_dialects[i]
      FROM generate_subscripts(legacy_skills, 1) AS i
      WHERE legacy_skills[i] = ANY (ro.required || ro.preferred)
        AND NOT (legacy_dialects[i] = ANY (ro.dialects))
      ORDER BY i
    );
    room := GREATEST(role_dialects_max - cardinality(ro.dialects), 0);
    accepted := COALESCE(wanted[1:room], '{}');
    IF cardinality(wanted) > room THEN
      roles_over_cap := roles_over_cap + 1;
    END IF;
    kept := ro.dialects || accepted;
    -- A skill leaves the lists only once its dialect is on the role.
    movable := ARRAY(
      SELECT legacy_skills[i]
      FROM generate_subscripts(legacy_skills, 1) AS i
      WHERE legacy_dialects[i] = ANY (kept)
    );
    CONTINUE WHEN cardinality(accepted) = 0
      AND NOT (ro.required && movable)
      AND NOT (ro.preferred && movable);

    UPDATE "Role"
    SET
      "dialects" = kept,
      "requiredSkills" = ARRAY(
        SELECT x.s FROM unnest(ro.required) WITH ORDINALITY AS x(s, n)
        WHERE NOT (x.s = ANY (movable)) ORDER BY x.n
      ),
      "preferredSkills" = ARRAY(
        SELECT x.s FROM unnest(ro.preferred) WITH ORDINALITY AS x(s, n)
        WHERE NOT (x.s = ANY (movable)) ORDER BY x.n
      )
    WHERE "id" = ro."id";
    touched_roles := touched_roles || ro."id";
  END LOOP;

  -- 3. Re-score live applications touched by either side ----------------------
  WITH hits AS (
    SELECT
      a."id",
      (
        SELECT count(DISTINCT s)::integer FROM unnest(r."requiredSkills") AS s
        WHERE s = ANY (t."skills")
      ) AS required_hits,
      (
        SELECT count(DISTINCT s)::integer FROM unnest(r."preferredSkills") AS s
        WHERE s = ANY (t."skills")
      ) AS preferred_hits
    FROM "Application" a
    JOIN "Role" r ON r."id" = a."roleId"
    JOIN "TalentProfile" t ON t."id" = a."talentId"
    WHERE a."status" IN ('SUBMITTED', 'SHORTLISTED')
      AND (a."roleId" = ANY (touched_roles) OR a."talentId" = ANY (touched_talents))
  ),
  rescore AS (
    UPDATE "Application" a
    SET "requiredSkillHits" = h.required_hits,
        "preferredSkillHits" = h.preferred_hits
    FROM hits h
    WHERE a."id" = h."id"
      AND (
        a."requiredSkillHits" <> h.required_hits
        OR a."preferredSkillHits" <> h.preferred_hits
      )
    RETURNING a."id"
  )
  SELECT count(*) INTO rescored FROM rescore;

  RAISE NOTICE
    'dialect skills → dialects: % talents moved (% now list fewer than % skills), % roles moved, % roles kept a dialect skill as text (already at % dialects), % live applications re-scored',
    cardinality(touched_talents), talents_below_skill_mark, skills_for_completeness,
    cardinality(touched_roles), roles_over_cap, role_dialects_max, rescored;
END
$dialect_skills$;
