-- Supabase lock-down (2026-12-22).
--
-- Production Postgres is a Supabase project. Supabase's Data API (REST and GraphQL) serves
-- the public schema to its `anon` and `authenticated` roles, and Supabase's default
-- privileges give those roles every right on each table created there. The API never uses
-- the Data API: it connects straight to Postgres as the role that owns every table (the
-- same role runs `prisma migrate deploy`). So, in one statement:
--
--   1. Row level security on for every table in public, with no policies: a role that is not
--      the owner sees and changes nothing. The owner is not subject to it (no FORCE), so the
--      API and migrations are unaffected.
--   2. `anon` and `authenticated` lose every right on public's tables, views, sequences and
--      functions, and on what the owner creates there later. Skipped where those roles do
--      not exist (local and CI Postgres). Supabase's own default privileges for
--      `supabase_admin` are changed only if this role may change them.
--   3. The two Project type functions get a fixed search_path.
--
-- Objects that belong to an extension (pg_trgm) are left alone, as are objects this role
-- does not own (a warning names them).
--
-- A new model's migration must turn row level security on for its table too:
--   ALTER TABLE "NewModel" ENABLE ROW LEVEL SECURITY;
-- test/integration/database-lockdown.spec.ts fails while a table in public has it off.
--
-- Lock waits stay short: a table that is busy for more than 2 s is tried again a few times,
-- then the migration fails (and the deploy stops) rather than holding the API up.

DO $lockdown$
DECLARE
  obj record;
  api_role text;
  attempt int;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);

  -- 1. Row level security on.
  FOR obj IN
    SELECT c.relname, c.relowner
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
    ORDER BY c.relname
  LOOP
    IF NOT pg_has_role(obj.relowner, 'USAGE') THEN
      RAISE WARNING 'public.% has another owner: row level security left off', obj.relname;
      CONTINUE;
    END IF;
    attempt := 1;
    LOOP
      BEGIN
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', obj.relname);
        EXIT;
      EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
        IF attempt >= 5 THEN
          RAISE;
        END IF;
        attempt := attempt + 1;
        PERFORM pg_sleep(0.5);
      END;
    END LOOP;
  END LOOP;

  -- 2. No rights for the Data API's roles.
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);

    FOR obj IN
      SELECT c.relname, c.relkind
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND pg_has_role(c.relowner, 'USAGE')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
        )
    LOOP
      IF obj.relkind = 'S' THEN
        EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %I', obj.relname, api_role);
      ELSE
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', obj.relname, api_role);
      END IF;
    END LOOP;

    FOR obj IN
      SELECT p.oid::regprocedure AS routine
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND pg_has_role(p.proowner, 'USAGE')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
        )
    LOOP
      EXECUTE format('REVOKE ALL ON ROUTINE %s FROM %I', obj.routine, api_role);
    END LOOP;

    -- What this role creates in public from now on.
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', api_role);

    -- Supabase's own role: only where this role may change its defaults.
    BEGIN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', api_role);
    EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
      RAISE NOTICE 'supabase_admin default privileges left as they are for %', api_role;
    END;
  END LOOP;

  -- 3. A fixed search_path for the Project type functions (20261216110000_project_types).
  ALTER FUNCTION public."project_type_legacy_key"(public."ProjectType") SET search_path = public;
  ALTER FUNCTION public."project_type_key_sync"() SET search_path = public;
END
$lockdown$;
