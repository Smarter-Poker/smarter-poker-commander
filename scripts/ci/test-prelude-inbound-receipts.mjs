// Disposable real PostgreSQL proof; no provider request, production data or SMS.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import net from 'node:net';
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.ok(process.env.TMPDIR, 'Task-owned TMPDIR required');
const dir = mkdtempSync(join(process.env.TMPDIR, 'prelude-inbound-'));
const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
const exec = promisify(execFile);
const args = ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres'];
const sql = async q => (await exec(join(bin, 'psql'), [...args, '-c', q])).stdout.trim();
const migration = 'supabase/migrations/20261213061000_commander_prelude_inbound_receipts.sql';
const insert = id => sql(`INSERT INTO commander_sms_inbound_receipts(message_id,event_id,venue_id,state) VALUES('${id}','evt_test',7,'processing')`);
let started = false;
try {
  execFileSync(join(bin, 'initdb'), ['-D', join(dir, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync', '--encoding=UTF8'], { stdio: 'pipe' });
  execFileSync(join(bin, 'pg_ctl'), ['-D', join(dir, 'data'), '-l', join(dir, 'server.log'), '-o', `-c listen_addresses=127.0.0.1 -c port=${port} -c unix_socket_directories=''`, '-w', 'start']); started = true;
  await sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE poker_venues(id integer PRIMARY KEY); INSERT INTO poker_venues VALUES(7),(8); ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO service_role');
  await sql(`CREATE TABLE commander_games(id uuid PRIMARY KEY,venue_id integer,game_type text,stakes text,status text);
    CREATE TABLE commander_venue_settings(venue_id integer PRIMARY KEY,max_waitlist_size integer,room_open boolean);
    CREATE TABLE commander_waitlist(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),venue_id integer,game_type text,stakes text,player_name text,player_phone text,status text,signup_method text,notes text,hold_expires_at timestamptz,call_expires_at timestamptz);
    INSERT INTO commander_games VALUES('00000000-0000-0000-0000-000000000001',7,'nlh','1/2','running');
    INSERT INTO commander_venue_settings VALUES(7,1,true),(8,5,true)`);
  await exec(join(bin, 'psql'), [...args, '-f', migration]);
  assert.equal(await sql("SELECT relrowsecurity FROM pg_class WHERE oid='commander_sms_inbound_receipts'::regclass"), 't');
  assert.equal(await sql("SELECT string_agg(privilege_type,',' ORDER BY privilege_type) FROM information_schema.role_table_grants WHERE table_name='commander_sms_inbound_receipts' AND grantee='service_role'"), 'INSERT,SELECT,UPDATE');
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await sql(`SELECT count(*) FROM information_schema.role_table_grants WHERE table_name='commander_sms_inbound_receipts' AND grantee='${role}'`), '0');
    await assert.rejects(sql(`SET ROLE ${role}; SELECT * FROM commander_sms_inbound_receipts`), /permission denied/);
  }
  const raced = await Promise.allSettled([insert('im_same'), insert('im_same')]);
  assert.equal(raced.filter(x => x.status === 'fulfilled').length, 1, 'same inbound message has exactly one owner across concurrent callbacks');
  await insert('im_different');
  await sql("UPDATE commander_sms_inbound_receipts SET state='action_unknown' WHERE message_id='im_same'");
  await insert('im_status_after_unknown');
  await assert.rejects(insert('im_same'), /duplicate key/, 'the original unknown message cannot replay');
  await sql("UPDATE commander_sms_inbound_receipts SET state='replied' WHERE message_id='im_same'");
  await assert.rejects(insert('im_same'), /duplicate key/, 'a terminal message cannot be replayed through a different room or sender key');
  await assert.rejects(sql("SET ROLE service_role; DELETE FROM commander_sms_inbound_receipts"), /permission denied/);
  await assert.rejects(sql("UPDATE commander_sms_inbound_receipts SET state='invented'"), /check constraint/);
  await assert.rejects(sql("INSERT INTO commander_sms_inbound_receipts(message_id,event_id,venue_id,state) VALUES('im_unknown_room','evt',99,'processing')"), /foreign key/);
  const joinCommand = phone => sql(`SELECT commander_sms_join_waitlist(7,'00000000-0000-0000-0000-000000000001','${phone}','Player')`).then(JSON.parse);
  const same = await Promise.all([joinCommand('+15125550100'),joinCommand('+15125550100')]);
  assert.equal(same.filter(x=>x.joined).length,1,'concurrent JOIN of same full identity inserts once');
  assert.equal(same.find(x=>!x.joined).reason,'already_waiting');
  await sql('TRUNCATE commander_waitlist');
  const capacity = await Promise.all([joinCommand('+15125550100'),joinCommand('+15125550101')]);
  assert.equal(capacity.filter(x=>x.joined).length,1,'current capacity is checked inside the JOIN transaction');
  assert.equal(capacity.find(x=>!x.joined).reason,'full');
  assert.equal(JSON.parse(await sql("SELECT commander_sms_join_waitlist(8,'00000000-0000-0000-0000-000000000001','+15125550100','Other')")).reason,'game_unavailable');
  await sql('TRUNCATE commander_waitlist; UPDATE commander_venue_settings SET room_open=false WHERE venue_id=7');
  assert.equal((await joinCommand('+15125550100')).reason,'room_closed');
  await sql(`UPDATE commander_venue_settings SET room_open=true WHERE venue_id=7;
    INSERT INTO commander_waitlist(venue_id,game_type,stakes,player_phone,status,hold_expires_at,call_expires_at) VALUES
    (7,'nlh','1/2','+15125550100','waiting',now()-interval '1 minute',null),
    (7,'nlh','1/2','+15125550101','called',null,now()-interval '1 minute')`);
  assert.equal((await joinCommand('+15125550100')).joined,true,'expired same-phone and expired calls neither duplicate nor consume capacity');
  await sql('UPDATE commander_venue_settings SET max_waitlist_size=5');
  assert.equal((await joinCommand('+445125550100')).joined,true,'matching local digits in another country stay distinct');
  for(const role of ['anon','authenticated']) await assert.rejects(sql(`SET ROLE ${role}; SELECT commander_sms_join_waitlist(7,'00000000-0000-0000-0000-000000000001','+15125550199','Denied')`),/permission denied/);
  assert.equal(await sql("SELECT has_function_privilege('service_role','commander_sms_join_waitlist(integer,uuid,text,text)','EXECUTE')"),'t');
  const proof = readFileSync(migration, 'utf8').match(/-- @live-proof: (.+)/)?.[1];
  assert.equal(await sql(proof), 't');
  console.log('PASS Prelude inbound PostgreSQL ownership, concurrent duplicate/capacity JOIN, unresolved boundary, tenant FK, RLS/grants and canonical proof');
} finally {
  if (started) execFileSync(join(bin, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
}
