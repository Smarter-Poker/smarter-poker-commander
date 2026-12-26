import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  checkMigrationLaws,
  collectMigrationsToCheck,
} from '../../scripts/ci/check-sql-migration-laws.mjs';
import {
  DEFAULT_SUPABASE_FETCH_TIMEOUT_MS,
  MAX_SUPABASE_FETCH_TIMEOUT_MS,
  resolveSupabaseFetchTimeoutMs,
  withSupabaseFetchTimeout,
} from '../../src/lib/supabaseFetchTimeout.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

test('SQL law gate rejects PostgREST 40001 / serialization_failure raises', () => {
  const bad = `
    BEGIN;
    SET LOCAL lock_timeout = '3s';
    SET LOCAL statement_timeout = '8s';
    CREATE OR REPLACE FUNCTION public.fn_bad_clock()
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
    BEGIN
      RAISE EXCEPTION 'clock_conflict' USING ERRCODE = '40001';
    END;
    $$;
    REVOKE ALL ON FUNCTION public.fn_bad_clock() FROM PUBLIC;
    COMMIT;
  `;
  const findings = checkMigrationLaws(bad);
  assert.ok(findings.some((f) => f.rule === 'postgrest-rerun-40001'));
});

test('SQL law gate enforces bounded lock_timeout (<=5s) and statement_timeout (<=12s)', () => {
  const noTimeouts = `
    BEGIN;
    ALTER TABLE public.commander_tables ADD COLUMN IF NOT EXISTS note text;
    COMMIT;
  `;
  const f1 = checkMigrationLaws(noTimeouts);
  assert.ok(f1.some((f) => f.rule === 'missing-statement-timeout'));
  assert.ok(f1.some((f) => f.rule === 'missing-lock-timeout'));

  const tooSlow = `
    BEGIN;
    SET LOCAL lock_timeout = '10s';
    SET LOCAL statement_timeout = '30s';
    SELECT 1;
    COMMIT;
  `;
  const f2 = checkMigrationLaws(tooSlow);
  assert.ok(f2.some((f) => f.rule === 'excessive-statement-timeout'));
  assert.ok(f2.some((f) => f.rule === 'excessive-lock-timeout'));
});

test('SQL law gate requires SET search_path and REVOKE FROM PUBLIC on SECURITY DEFINER functions', () => {
  const unguarded = `
    BEGIN;
    SET LOCAL lock_timeout = '2s';
    SET LOCAL statement_timeout = '8s';
    CREATE OR REPLACE FUNCTION public.fn_leaky_definer()
    RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1; $$;
    COMMIT;
  `;
  const findings = checkMigrationLaws(unguarded);
  assert.ok(findings.some((f) => f.rule === 'definer-without-search-path'));
  assert.ok(findings.some((f) => f.rule === 'definer-missing-revoke-public'));

  const clean = `
    BEGIN;
    SET LOCAL lock_timeout = '2s';
    SET LOCAL statement_timeout = '8s';
    CREATE OR REPLACE FUNCTION public.fn_safe_definer()
    RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$ SELECT 1; $$;
    REVOKE ALL ON FUNCTION public.fn_safe_definer() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.fn_safe_definer() TO service_role;
    COMMIT;
  `;
  assert.deepEqual(checkMigrationLaws(clean), []);
});

test('SQL law gate protects union-oversight policies, RLS, and triggers against silent drops', () => {
  const dropPolicy = `
    BEGIN;
    SET LOCAL lock_timeout = '2s';
    SET LOCAL statement_timeout = '8s';
    DROP POLICY IF EXISTS union_overseer_read ON public.club_members;
    ALTER TABLE public.tables DISABLE ROW LEVEL SECURITY;
    DROP TRIGGER IF EXISTS trg_tables_union_ownership ON public.tables;
    COMMIT;
  `;
  const findings = checkMigrationLaws(dropPolicy);
  assert.ok(findings.some((f) => f.rule === 'union-oversight-policy-dropped'));
  assert.ok(findings.some((f) => f.rule === 'union-oversight-rls-disabled'));
  assert.ok(findings.some((f) => f.rule === 'union-oversight-trigger-dropped'));
});

test('every post-cutoff or changed migration in Commander satisfies checkMigrationLaws', () => {
  const paths = collectMigrationsToCheck({ repoRoot: ROOT });
  for (const rel of paths) {
    const sql = readFileSync(join(ROOT, rel), 'utf8');
    assert.deepEqual(checkMigrationLaws(sql), [], `${rel} violated SQL migration laws`);
  }
});

test('withSupabaseFetchTimeout aborts hung PostgREST calls and preserves caller aborts', async () => {
  assert.equal(resolveSupabaseFetchTimeoutMs(undefined, {}), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
  assert.equal(resolveSupabaseFetchTimeoutMs(999_999, {}), MAX_SUPABASE_FETCH_TIMEOUT_MS);

  const hungFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const e = new Error('The operation was aborted');
        e.name = 'AbortError';
        reject(e);
      });
    });

  const timed = withSupabaseFetchTimeout(hungFetch, 1_000);
  await assert.rejects(
    () => timed('https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/tables?select=*'),
    (err) => err.code === 'SUPABASE_FETCH_TIMEOUT' && /exceeded 1000ms/i.test(err.message)
  );

  const clientShim = readFileSync(join(ROOT, 'src/lib/supabaseServerClient.js'), 'utf8');
  assert.match(clientShim, /withSupabaseFetchTimeout\(restOptions\.global\?\.fetch,\s*timeoutMs\)/);
});

test('SQL law gate refuses a banned dash inside a function body, comments included', () => {
  const body = (dash) => `
    BEGIN;
    -- Outside a body a dash is never installed \u2014 this one is allowed.
    SET LOCAL lock_timeout = '3s';
    SET LOCAL statement_timeout = '8s';
    CREATE OR REPLACE FUNCTION public.fn_ok() RETURNS int LANGUAGE sql AS $body$
      -- Phase 2${dash}6
      SELECT 1
    $body$;
    COMMIT;
  `;
  // 2026-12-22: this exact comment kept the nightly job check red for days.
  for (const dash of ['\u2012', '\u2013', '\u2014', '\u2015']) {
    const found = checkMigrationLaws(body(dash)).filter((f) => f.rule === 'banned-dash-in-function');
    assert.equal(found.length, 1);
    assert.equal(found[0].line, 7);
  }
  assert.deepEqual(checkMigrationLaws(body('-')), []);
});

test('SQL law gate requires a dropped function to have no caller left (2026-12-23, seven months of failed checkouts)', () => {
  const wrap = (body) => `BEGIN;\nSET LOCAL lock_timeout = '3s';\nSET LOCAL statement_timeout = '8s';\n${body}\nCOMMIT;`;
  const rules = (body) => checkMigrationLaws(wrap(body)).map((f) => f.rule);
  const drop = 'DROP FUNCTION IF EXISTS public.calculate_session_comps(uuid);';
  const ask = (name) => `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_proc WHERE prosrc ~ '\\m${name}\\s*\\(') THEN RAISE EXCEPTION 'still called'; END IF; END $$;`;
  // The drop as it was installed on 2026-05-13: only proved the function was gone.
  assert.deepEqual(rules(`${drop}\nDO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'calculate_session_comps') THEN RAISE EXCEPTION 'still exists'; END IF; END $$;`), ['dropped-function-callers-unchecked']);
  assert.deepEqual(rules(`${drop}\n${ask('some_other_function')}`), ['dropped-function-callers-unchecked']);
  assert.deepEqual(rules(`${drop}\n${ask('calculate_session_comps')}`), []);
  // Two in one statement are two questions; a drop that is recreated here is a replacement.
  assert.equal(rules('DROP FUNCTION public.a_one(uuid, text), b_two(integer);').length, 2);
  assert.deepEqual(rules(`DROP FUNCTION public.f_x(integer);\nCREATE FUNCTION public.f_x(p bigint) RETURNS bigint LANGUAGE sql SET search_path = public AS $$ SELECT p $$;`), []);
});

test('SQL law gate requires a policy that calls our function to prove its roles may run it (2026-12-26, signed-out freerolls)', () => {
  const rules = (body) => checkMigrationLaws(`BEGIN;\nSET LOCAL lock_timeout = '3s';\nSET LOCAL statement_timeout = '8s';\n${body}\nCOMMIT;`).map((f) => f.rule);
  // The policy as it was installed: every signed-out read of the table was refused.
  const policy = 'CREATE POLICY commander_freerolls_read ON public.commander_freerolls FOR SELECT TO anon, authenticated USING (is_public = true OR public.fn_user_is_active_staff_at_venue(venue_id));';
  const ask = "DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps() g WHERE g.table_name = 'commander_freerolls') THEN RAISE EXCEPTION 'gap'; END IF; END $$;";
  assert.deepEqual(rules(policy), ['policy-function-grant-unchecked']);
  assert.deepEqual(rules(`${policy}\nDO $$ BEGIN PERFORM public.fn_policy_function_grant_gaps(); END $$;`), ['policy-function-grant-unchecked'], 'reading without refusing proves nothing');
  assert.deepEqual(rules(`${policy}\n${ask}`), []);
  assert.deepEqual(rules('CREATE POLICY p ON public.commander_freerolls FOR SELECT TO anon USING (is_public = true);'), []);
  assert.deepEqual(rules('CREATE POLICY p ON public.t FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()) AND id IN (SELECT t_id FROM public.u));'), []);
});
