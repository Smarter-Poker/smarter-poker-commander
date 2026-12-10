#!/usr/bin/env node
// Execute the exact migration and transitions in a disposable PostgreSQL 17
// single-user backend. No network listener, production URL or credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixtures } from '../qualification/room-opening-constraint.mjs';

const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(parent, 'TMPDIR must name task-owned scratch or runner temp');
assert.match(execFileSync(join(bin, 'postgres'), ['--version'], { encoding: 'utf8' }), /PostgreSQL\) 17\./);
const dir = mkdtempSync(join(parent, 'room-opening-pg-'));
const run = (name, args, input) => execFileSync(join(bin, name), args, {
  encoding: 'utf8', input, stdio: 'pipe', timeout: 60000,
});
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const values = fixtures.map(([name, open, desk, expected]) =>
  `(${literal(name)},${open === null ? 'NULL' : open},${literal(JSON.stringify(desk))}::jsonb,${expected})`).join(',\n');
const migration = readFileSync(new URL('../../supabase/migrations/20261210155300_commander_room_open_requires_recorded_opening.sql', import.meta.url), 'utf8');
const atomicMigration = readFileSync(new URL('../../supabase/migrations/20261210155200_commander_open_day_uses_atomic_desk_owner.sql', import.meta.url), 'utf8');
const ownerPreimages = readFileSync(new URL('../../tests/fixtures/commander-room-opening-owner-preimages.sql', import.meta.url), 'utf8');
const sql = `
CREATE SCHEMA smarter_private;
CREATE SCHEMA auth;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.commander_venue_settings (
  venue_id bigint PRIMARY KEY, room_open boolean, desk_customization jsonb,
  updated_at timestamptz, updated_by uuid
);
INSERT INTO public.commander_venue_settings(venue_id,room_open,desk_customization)
VALUES(1,false,'{}'),(2,NULL,'{}'),(4,NULL,'{}'),(5,false,'{}');

${ownerPreimages}

${atomicMigration}

${migration}

CREATE FUNCTION public.fixture_refuse_final_open() RETURNS trigger LANGUAGE plpgsql AS $failure$
BEGIN
  IF NEW.room_open IS TRUE AND current_setting('fixture.refuse_final_open',true)='yes' THEN
    RAISE EXCEPTION 'Injected failure in final opening flag write' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$failure$;
CREATE TRIGGER fixture_refuse_final_open BEFORE UPDATE OF room_open ON public.commander_venue_settings
FOR EACH ROW EXECUTE FUNCTION public.fixture_refuse_final_open();

DO $proof$
DECLARE
  f record;
  accepted boolean;
  saved jsonb;
  venue bigint;
  version_before timestamptz;
  good jsonb := jsonb_build_object('business_date','2026-12-10',
    'opened_at','2026-12-10T08:00:00-06:00','opening_bank',1250);
  future_record jsonb := jsonb_build_object('business_date','2026-12-10',
    'opened_at',clock_timestamp()+interval '1 day','opening_bank',0);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='commander_room_open_requires_recorded_opening' AND convalidated) THEN
    RAISE EXCEPTION 'Opening constraint was not installed and validated';
  END IF;
  FOR f IN SELECT * FROM (VALUES ${values}) v(name,room_open,desk,expected) LOOP
    accepted := false;
    BEGIN
      INSERT INTO public.commander_venue_settings(venue_id,room_open,desk_customization) VALUES(100,f.room_open,f.desk);
      accepted := true;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    IF accepted IS DISTINCT FROM f.expected THEN
      RAISE EXCEPTION 'Unexpected acceptance for %: %',f.name,accepted;
    END IF;
    DELETE FROM public.commander_venue_settings WHERE venue_id=100;
    IF f.room_open IS TRUE THEN
      accepted := false;
      BEGIN
        PERFORM public.fn_commander_open_day(101,f.desk #> '{tc_config,last_open_day}',NULL);
        accepted := true;
      EXCEPTION WHEN check_violation THEN NULL;
      END;
      IF accepted IS DISTINCT FROM f.expected THEN
        RAISE EXCEPTION 'Unexpected RPC acceptance for %: %',f.name,accepted;
      END IF;
      DELETE FROM public.commander_venue_settings WHERE venue_id=101;
    END IF;
  END LOOP;

  -- Reproduce the old first-opening order: the alias alone must fail and
  -- leave the prior row intact. The corrected sequence is accepted.
  BEGIN
    UPDATE public.commander_venue_settings SET desk_customization='{"tc_config":{"room_status":"open"}}' WHERE venue_id=2;
    RAISE EXCEPTION 'Missing opening record was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT desk_customization FROM public.commander_venue_settings WHERE venue_id=2) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Rejected opening changed the row';
  END IF;
  UPDATE public.commander_venue_settings SET desk_customization=jsonb_build_object('accent','keep',
    'tc_config',jsonb_build_object('vault_state',jsonb_build_object('cash',8000))) WHERE venue_id=2;
  PERFORM public.fn_commander_open_day(2,good,NULL);
  PERFORM public.fn_commander_open_day(1,good,NULL);
  IF NOT (SELECT room_open FROM public.commander_venue_settings WHERE venue_id=2)
     OR NOT (SELECT room_open FROM public.commander_venue_settings WHERE venue_id=1) THEN
    RAISE EXCEPTION 'Atomic opening did not open null/false rooms';
  END IF;
  SELECT desk_customization INTO saved FROM public.commander_venue_settings WHERE venue_id=2;
  IF saved #>> '{tc_config,vault_state,cash}' <> '8000' OR saved->>'accent' <> 'keep' THEN
    RAISE EXCEPTION 'Opening lost unrelated desk state';
  END IF;

  -- Inject a failure at the last write, after both real desk-owner calls.
  -- Existing null/false rows and a newly created settings row all roll back.
  PERFORM set_config('fixture.refuse_final_open','yes',true);
  FOREACH venue IN ARRAY ARRAY[4,5,6]::bigint[] LOOP
    SELECT to_jsonb(s) INTO saved FROM public.commander_venue_settings s WHERE venue_id=venue;
    BEGIN
      PERFORM public.fn_commander_open_day(venue,good,NULL);
      RAISE EXCEPTION 'Injected final-write failure was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    IF (SELECT to_jsonb(s) FROM public.commander_venue_settings s WHERE venue_id=venue) IS DISTINCT FROM saved THEN
      RAISE EXCEPTION 'Atomic opening partially persisted after failure for %',venue;
    END IF;
  END LOOP;
  PERFORM set_config('fixture.refuse_final_open','no',true);
  PERFORM public.fn_commander_open_day(6,good,NULL);
  IF NOT (SELECT room_open FROM public.commander_venue_settings WHERE venue_id=6) THEN
    RAISE EXCEPTION 'First opening did not create its settings row';
  END IF;
  SELECT updated_at INTO version_before FROM public.commander_venue_settings WHERE venue_id=2;
  UPDATE public.commander_venue_settings SET room_open=false WHERE venue_id=2;
  PERFORM public.fn_commander_open_day(2,good,NULL);
  IF (SELECT updated_at FROM public.commander_venue_settings WHERE venue_id=2) <= version_before THEN
    RAISE EXCEPTION 'Reopening did not retain the desk owner version';
  END IF;
  SELECT desk_customization INTO saved FROM public.commander_venue_settings WHERE venue_id=2;

  IF has_function_privilege('anon','public.fn_commander_open_day(bigint,jsonb,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.fn_commander_open_day(bigint,jsonb,uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.fn_commander_open_day(bigint,jsonb,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Opening RPC grants are incorrect';
  END IF;
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  BEGIN
    PERFORM public.fn_commander_open_day(5,good,NULL);
    RAISE EXCEPTION 'Browser claim bypassed the opening owner';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  BEGIN
    PERFORM public.fn_commander_open_day(5,future_record,NULL);
    RAISE EXCEPTION 'Opening RPC accepted a future record';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT room_open FROM public.commander_venue_settings WHERE venue_id=5) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Rejected RPC changed the closed flag';
  END IF;

  -- Neither an update to an open row nor a legacy-alias insert can claim a
  -- future opening. Both errors must be check violations, without writes.
  BEGIN
    UPDATE public.commander_venue_settings SET desk_customization=jsonb_set(desk_customization,'{tc_config,last_open_day}',future_record) WHERE venue_id=2;
    RAISE EXCEPTION 'Future opening update was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT desk_customization FROM public.commander_venue_settings WHERE venue_id=2) IS DISTINCT FROM saved THEN
    RAISE EXCEPTION 'Rejected future opening changed the record';
  END IF;
  BEGIN
    INSERT INTO public.commander_venue_settings(venue_id,room_open,desk_customization) VALUES(3,NULL,jsonb_build_object('tc_config',
      jsonb_build_object('room_status','open','last_open_day',future_record)));
    RAISE EXCEPTION 'Future legacy opening insert was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS(SELECT 1 FROM public.commander_venue_settings WHERE venue_id=3) THEN
    RAISE EXCEPTION 'Rejected future opening inserted a row';
  END IF;
  UPDATE public.commander_venue_settings SET room_open=false WHERE venue_id=2;
  UPDATE public.commander_venue_settings SET desk_customization=jsonb_set(desk_customization,'{tc_config,last_open_day}',future_record) WHERE venue_id=2;
  BEGIN
    UPDATE public.commander_venue_settings SET room_open=true WHERE venue_id=2;
    RAISE EXCEPTION 'Reopen accepted a future prior record';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT room_open FROM public.commander_venue_settings WHERE venue_id=2) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Rejected reopen lost the closed flag';
  END IF;
END;
$proof$;
SELECT 'commander_room_opening_proof_passed' AS result;
`;

try {
  run('initdb', ['-D', dir, '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync', '--encoding=UTF8']);
  // A private standalone backend never binds a TCP socket. Keep PostgreSQL's
  // normal ERROR behavior so PL/pgSQL can catch expected check violations.
  // Standalone -j uses a blank line as a request delimiter. Remove only those
  // delimiters inside dollar-quoted blocks; the SQL statements stay unchanged.
  const request = sql.replace(/\n(?:[ \t]*\n)+/g, '\n');
  const output = run('postgres', ['--single', '-j', '-D', dir, 'postgres'], `${request}\n\n`);
  // An uncaught error aborts this single request before its final marker.
  // Standalone PostgreSQL can exit zero after an SQL error, so exit code alone
  // is deliberately insufficient proof of success.
  assert.match(output, /result = "commander_room_opening_proof_passed"/, output);
  // Simulate a lost acknowledgment: commit the real owning RPC, deliberately
  // discard its result, then confirm the exact intent in a separate backend.
  const intent = { operation_id: 'f9073d00-c494-47c1-bbd1-a26ce8cf93b6', business_date: '2026-12-10', opened_at: '2026-12-10T14:00:00.000Z', opening_bank: 1250 };
  const encodedIntent = `${literal(JSON.stringify(intent))}::jsonb`;
  run('postgres', ['--single', '-j', '-D', dir, 'postgres'], `BEGIN; SELECT public.fn_commander_open_day(7,${encodedIntent},NULL); COMMIT;\n\n`);
  const readback = run('postgres', ['--single', '-j', '-D', dir, 'postgres'], `SELECT CASE WHEN room_open IS TRUE AND desk_customization #> '{tc_config,last_open_day}' = ${encodedIntent} THEN 'commander_opening_lost_reply_confirmed' ELSE 'unconfirmed' END AS result FROM public.commander_venue_settings WHERE venue_id=7;\n\n`);
  assert.match(readback, /result = "commander_opening_lost_reply_confirmed"/, readback);
  console.log(`Recorded opening PostgreSQL proof passed: ${fixtures.length} boundaries, both real migrations, existing desk owner, null/false/new opening, final-write rollback, future timestamps, grants, close/reopen and committed lost-reply readback.`);
} catch (error) {
  if (error.stdout) process.stderr.write(String(error.stdout));
  if (error.stderr) process.stderr.write(String(error.stderr));
  console.error('Recorded opening PostgreSQL proof failed');
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
