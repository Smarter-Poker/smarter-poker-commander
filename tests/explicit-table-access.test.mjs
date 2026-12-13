import test from 'node:test';
import assert from 'node:assert/strict';
import { auditMigration, auditMigrationBundle } from '../scripts/ci/check-explicit-table-access.mjs';
const boundary = `REVOKE ALL ON TABLE public.example FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.example ENABLE ROW LEVEL SECURITY;`;
test('implicit grants fail even when an RLS policy exists', () => {
  assert.equal(auditMigration('CREATE TABLE public.example(id integer); CREATE POLICY own ON public.example USING (true);').length, 5);
});
test('explicit service-only, browser-read-only and RPC-only boundaries pass', () => {
  for (const grant of ['', 'GRANT INSERT ON public.example TO service_role;', 'GRANT SELECT(id) ON public.example TO authenticated;'])
    assert.deepEqual(auditMigration(`CREATE TABLE public.example(id integer); ${boundary} ${grant}`), []);
});
test('PUBLIC revoke alone never substitutes for the three named roles', () => {
  assert.equal(auditMigration('CREATE TABLE example(id integer); REVOKE ALL ON example FROM PUBLIC; ALTER TABLE example ENABLE ROW LEVEL SECURITY;').length, 3);
});
test('comments, strings and temporary tables cannot create false findings', () => {
  assert.deepEqual(auditMigration(`-- CREATE TABLE public.fake(id int);
/* nested /* CREATE TABLE public.fake2(id int); */ ignored */
SELECT 'CREATE TABLE public.fake3(id int);';

CREATE TEMP TABLE public.temporary(id int); CREATE TABLE private.hidden(id int);`), []);
});
test('quoted names, multiple relations and split revoke statements are recognized', () => {
  assert.deepEqual(auditMigration(`CREATE TABLE "public"."example"(id int);
REVOKE ALL PRIVILEGES ON TABLE public.other, "public"."example" FROM PUBLIC;
REVOKE ALL ON example FROM anon, authenticated, service_role;
ALTER TABLE "public"."example" ENABLE ROW LEVEL SECURITY;`), []);
});
test('every created table needs its own boundary', () => {
  assert.equal(auditMigration(`CREATE TABLE example(id int); CREATE TABLE missed(id int); ${boundary}`).length, 5);
});

test('executable table DDL inside DO bodies is checked', () => {
  assert.equal(auditMigration('DO $body$ BEGIN CREATE TABLE public.dynamic(id int); END $body$;').length, 5);
});

test('an uncalled stored function cannot supply a table boundary', () => {
  assert.equal(auditMigration(`CREATE TABLE public.example(id int);
CREATE FUNCTION later() RETURNS void LANGUAGE sql AS $$ ${boundary} $$;`).length, 5);
});

test('views and materialized views declare explicit access without table RLS', () => {
  for (const ddl of ['CREATE VIEW', 'CREATE OR REPLACE VIEW', 'CREATE MATERIALIZED VIEW']) {
    assert.equal(auditMigration(`${ddl} public.example AS SELECT 1 AS id;`).length, 4);
    assert.deepEqual(auditMigration(`${ddl} public.example AS SELECT 1 AS id; REVOKE ALL ON public.example FROM PUBLIC, anon, authenticated, service_role; GRANT SELECT ON public.example TO service_role;`), []);
  }
});
test('temporary views and non-public relations do not need API exposure declarations', () => {
  assert.deepEqual(auditMigration('CREATE TEMP VIEW example AS SELECT 1; CREATE VIEW private.example AS SELECT 1;'), []);
});

test('forward release boundary preserves immutable creation and every named role requirement', () => {
  const creation = { path: '001.sql', sql: 'CREATE TABLE example(id int); ALTER TABLE example ENABLE ROW LEVEL SECURITY; REVOKE ALL ON example FROM PUBLIC,anon,authenticated;' };
  assert.equal(auditMigration(creation.sql).length, 1, 'single migration remains strict');
  const correction = { path: '002.sql', sql: 'REVOKE ALL ON example FROM service_role; GRANT SELECT,INSERT,UPDATE ON example TO service_role;' };
  assert.deepEqual(auditMigrationBundle([correction,creation]), []);
  for (const sql of ['', '-- REVOKE ALL ON example FROM service_role;', 'REVOKE ALL ON other FROM service_role;', 'CREATE FUNCTION never_called() RETURNS void LANGUAGE sql AS $$ REVOKE ALL ON example FROM service_role; $$;']) {
    assert.equal(auditMigrationBundle([creation,{path:'002.sql',sql}]).length, 1, 'missing, unrelated or inert correction cannot pass');
  }
});
