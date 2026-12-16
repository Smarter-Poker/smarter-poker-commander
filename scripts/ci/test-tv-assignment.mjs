// Exercise the exact deployed SQL with independent, concurrent PostgreSQL sessions.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(parent, 'Set TMPDIR to task-owned workspace or runner temp');
const dir = mkdtempSync(join(parent, 'tv-'));
const pgdata = join(dir, 'data');
const dbArgs = ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-U', 'postgres', '-d', 'postgres'];
const exec = promisify(execFile);
const sql = async (q) => (await exec(join(bin,'psql'), [...dbArgs, '-c', q])).stdout.trim();
const file = async (f) => exec(join(bin,'psql'), [...dbArgs, '-f', f]);
function uuid(i) { return "'00000000-0000-0000-0000-" + String(i).padStart(12,'0') + "'"; }
let started = false;
try {
  execFileSync(join(bin,'initdb'), ['-D',pgdata,'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'], {stdio:'pipe'});
  execFileSync(join(bin,'pg_ctl'), ['-D',pgdata,'-l',join(dir,'server.log'),'-o',"-c listen_addresses='' -k '" + dir + "'",'-w','start']);
  started = true;
  await sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE events(id uuid primary key); INSERT INTO events VALUES (${uuid(8)});
    CREATE TABLE commander_table_displays(id uuid PRIMARY KEY, venue_id integer, device_type text default 'tv',
      device_id text, display_mode text, rotation_screens text[], rotation_interval integer,
      clock_tournament_id uuid references events(id) on delete set null, config jsonb, last_heartbeat timestamptz);
    GRANT SELECT,UPDATE ON commander_table_displays TO service_role;
    INSERT INTO commander_table_displays(id,venue_id,display_mode,clock_tournament_id,config)
      VALUES (${uuid(1)},7,'clock',${uuid(8)},'{"zone":"A"}'), (${uuid(2)},7,'waitlist',null,'{"zone":"B"}'),
             (${uuid(3)},8,'clock',null,'{}');`);
  await sql("update commander_table_displays set device_id='wall' where config->>'zone'='A'");
  const migration='supabase/migrations/20261216195200_commander_tv_assignment.sql';
  await file(migration);
  await file(migration);
  const swap = (a=1,b=2,v=0) => sql(`SET ROLE service_role; select commander_swap_tv_screens(7,${uuid(a)},${uuid(b)},${v},${v})`);
  assert.equal(await swap(1,3),'f');
  assert.equal(await swap(1,1),'f');
  assert.deepEqual((await Promise.all([swap(),swap(2,1)])).sort(),['f','t']);
  assert.equal(await swap(),'f');
  assert.equal(await sql(`select display_mode||':'||(config->>'zone') from commander_table_displays where venue_id=7 order by id`),'waitlist:A\nclock:B');
  assert.equal(await sql(`select clock_tournament_id = ${uuid(8)} from commander_table_displays where id=${uuid(2)}`),'t');
  await sql(`update commander_table_displays set assignment_locked=true where venue_id=7`);
  await sql(`update commander_table_displays set last_heartbeat=now() where venue_id=7`);
  assert.equal(await swap(1,2,2),'f');
  await assert.rejects(sql(`update commander_table_displays set display_mode='live_clock' where venue_id=7`),/Unlock TV/);
  await assert.rejects(sql(`SET ROLE authenticated; select commander_swap_tv_screens(7,${uuid(1)},${uuid(2)},2,2)`),/permission denied/);
  assert.equal(await sql('select sum(assignment_version) from commander_table_displays'), '4');
  await assert.rejects(sql('update commander_table_displays set clock_tournament_id=null where venue_id=7'), /Unlock TV/);
  await sql('delete from events');
  assert.equal(await sql('select count(clock_tournament_id) from commander_table_displays'), '0');
  const obs = (delta,venue=7) => sql(`SET ROLE service_role; select commander_update_tv_observations(${venue},'wall','{"zone":"A"}','${JSON.stringify(delta)}')`);
  assert.equal(await obs({tv_schedule:{}}),'f');
  assert.equal(await obs({drift_ms:10},8),'f');
  assert.deepEqual((await Promise.all([obs({drift_ms:1}),obs({drift_ms:2})])).sort(),['f','t']);
  assert.equal(await sql("select config->>'zone' from commander_table_displays where device_id='wall'"),'A');
  await assert.rejects(sql("SET ROLE anon; select commander_update_tv_observations(7,'wall',null,'{}')"),/permission denied/);
  console.log('TV assignment isolation, swap, stale replay, grants and locks passed');
} finally {
  if (started) execFileSync(join(bin,'pg_ctl'),['-D',pgdata,'-m','immediate','-w','stop'],{stdio:'pipe'});
}
