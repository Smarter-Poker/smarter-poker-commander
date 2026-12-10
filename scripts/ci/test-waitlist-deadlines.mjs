// Exercise the exact deployed SQL with independent, concurrent PostgreSQL sessions.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(parent, 'Set TMPDIR to task-owned workspace or runner temp');
const dir = mkdtempSync(join(parent, 'wl-'));
const pgdata = join(dir, 'data');
const dbArgs = ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-U', 'postgres', '-d', 'postgres'];
const exec = promisify(execFile);
const sql = async (q) => (await exec(join(bin,'psql'), [...dbArgs, '-c', q])).stdout.trim();
const file = async (f) => exec(join(bin,'psql'), [...dbArgs, '-f', f]);
function uuid(i) { return "'00000000-0000-0000-0000-" + String(i).padStart(12,'0') + "'"; }
const seat = (id, n, status = 'waiting', previous = 'NULL') =>
  'select commander_seat_waitlist_atomic(7,' + uuid(id) + ',' + uuid(20) + ',' + uuid(7) + ',' + n + ',150.25,null,null,' + "'" + status + "'," + previous + ')';
let started = false;
try {
  execFileSync(join(bin,'initdb'), ['-D',pgdata,'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'], {stdio:'pipe'});
  execFileSync(join(bin,'pg_ctl'), ['-D',pgdata,'-l',join(dir,'server.log'),'-o',"-c listen_addresses='' -k '" + dir + "'",'-w','start']);
  started = true;
  await file('tests/fixtures/waitlist-deadlines-schema.sql');
  await file('supabase/migrations/20261210233000_commander_waitlist_deadlines.sql');
  await file('supabase/migrations/20261210233100_commander_waitlist_sms_retry.sql');
  await file('tests/fixtures/waitlist-sms-retry.sql');
  assert.equal(await sql("select call_expires_at-last_called_at from commander_waitlist where id="+uuid(1)),'00:08:00');
  assert.equal(await sql("select last_called_at is null and call_expires_at is null from commander_waitlist where id="+uuid(8)), 't');
  await sql("update commander_waitlist set notes='Desk reviewed' where id="+uuid(8));
  assert.equal(await sql("select call_expires_at is null from commander_waitlist where id="+uuid(8)), 't');
  await sql("update commander_waitlist set last_called_at=clock_timestamp(),call_count=1 where id="+uuid(8));
  assert.equal(await sql("select call_expires_at-last_called_at from commander_waitlist where id="+uuid(8)), '00:08:00');
  assert.equal(await sql("select has_function_privilege('authenticated','commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamptz)','EXECUTE')"),'f');
  await assert.rejects(sql(seat(1,1,'called',"(select last_called_at from commander_waitlist where id="+uuid(1)+")")), /WAITLIST_CHANGED/);
  assert.equal(await sql('select count(*) from commander_seats'),'0');
  await sql("insert into commander_waitlist(id,venue_id,player_name,status,signup_method) values("+uuid(2)+",7,'Caller','waiting','phone'),("+uuid(3)+",7,'Walk-in','waiting','walk_in')");
  assert.equal(await sql("select hold_expires_at-created_at from commander_waitlist where id="+uuid(2)), '00:30:00');
  const values = await sql("update commander_waitlist set status='called',last_called_at=clock_timestamp() where id="+uuid(2)+" returning call_expires_at::text");
  await sql("update commander_waitlist set call_expires_at=call_expires_at+interval '5 minutes' where id="+uuid(2));
  assert.equal(await sql("select call_expires_at-last_called_at from commander_waitlist where id="+uuid(2)), '00:13:00');
  assert.equal(await sql("select count(*) from commander_waitlist where id="+uuid(2)+" and call_expires_at='"+values+"'"), '0');

  // Bring the old deadline close enough that a recall will extend beyond
  // it. Use that observed cutoff to deterministically model the next sweep.
  const cutoff = await sql("update commander_waitlist set call_expires_at=clock_timestamp()+interval '1 minute' where id="+uuid(2)+" returning call_expires_at::text");
  // Hold an actual row lock in one backend while another tries to expire that
  // observed generation. After recall commits, PostgreSQL must recheck its predicate.
  const holder = spawn(join(bin,'psql'),dbArgs,{stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:holder.stdout});
  const ready = once(lines,'line');
  holder.stdin.write("begin; update commander_waitlist set last_called_at=clock_timestamp() where id="+uuid(2)+";\n\\echo locked\n");
  assert.equal((await ready)[0],'locked');
  const stale = sql("update commander_waitlist set status='passed' where id="+uuid(2)+" and status='called' and call_expires_at <= '"+cutoff+"'::timestamptz returning status");
  // The statement must actually block on the uncommitted old matching version.
  let waiting = false;
  for (let i=0;i<100;i++) {
    waiting = await sql("select exists(select from pg_stat_activity where wait_event_type='Lock' and query like 'update commander_waitlist set status=%')") === 't';
    if (waiting) break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  holder.stdin.end('commit;\n');
  assert.equal(await stale,'');
  assert.ok(waiting,'expiry competed for the locked row');
  assert.equal(await sql("select arrival_extension_used,hold_expires_at-created_at from commander_waitlist where id="+uuid(5)), 't|00:45:00');
  const results = await Promise.allSettled([sql(seat(3,2)),sql(seat(3,3))]);
  assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal(await sql("select count(*),sum(buyin_amount) from commander_seats where status='occupied'"),'1|150.25');
  assert.equal(await sql("select count(*) from commander_table_seats where status='occupied'"),'1');
  assert.equal(await sql("select current_players from commander_games"),'1');
  assert.equal(await sql("select count(*) from commander_waitlist_history"),'1');
  await sql("insert into commander_waitlist(id,venue_id,player_name,status) values("+uuid(4)+",7,'Other','waiting'); insert into commander_table_seats values(7,7,4,'occupied','Claimed',null,now())");
  await assert.rejects(sql(seat(4,4)),/SEAT_TAKEN/);
  assert.equal(await sql("select count(*) from commander_seats where seat_number=4"),'0');
  assert.equal(await sql("select status from commander_waitlist where id="+uuid(4)),'waiting');
  // The selected seat was filled exactly once; exercise transfer of that
  // player and a billing-session refusal before releasing either old mirror.
  const formerSeat = Number(await sql("select seat_number from commander_seats where status='occupied'"));
  await sql("insert into commander_waitlist(id,venue_id,player_name,status) values("+uuid(6)+",7,'Walk-in','waiting')");
  const move = "select commander_seat_waitlist_atomic(7,"+uuid(6)+","+uuid(20)+","+uuid(7)+",6,240,7,"+formerSeat+",'waiting',null)";
  await sql("insert into commander_table_sessions values(7,7,"+formerSeat+",'active')");
  await assert.rejects(sql(move),/TIMED_SEAT/);
  assert.equal(await sql("select status from commander_seats where seat_number="+formerSeat),'occupied');
  await sql("update commander_table_sessions set status='closed'");
  await sql(move);
  assert.equal(await sql("select status from commander_seats where seat_number="+formerSeat),'empty');
  assert.equal(await sql("select status from commander_table_seats where seat_number="+formerSeat),'empty');
  assert.equal(await sql("select buyin_amount from commander_seats where seat_number=6"),'240');
  assert.equal(await sql("select current_players from commander_games"),'1');
  console.log('Passed real waitlist deadline, stale recall, concurrent seating, buy-in, both mirrors, capacity, grants and rollback checks');
} finally {
  if (started) execFileSync(join(bin,'pg_ctl'),['-D',pgdata,'-m','immediate','-w','stop'],{stdio:'pipe'});
  // CI removes runner.temp; local cleanup uses the owner’s guarded-delete tool.
}
