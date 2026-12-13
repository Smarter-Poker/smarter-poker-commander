// Real PostgreSQL, independent connections, disposable fixture only. No SMS.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import net from 'node:net';
const bin=process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.ok(process.env.TMPDIR,'TMPDIR must be task-owned scratch');
const dir=mkdtempSync(join(process.env.TMPDIR,'seat-call-'));
const pgdata=join(dir,'data');
const listener=net.createServer();
await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const args=['-XAtq','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres'];
const exec=promisify(execFile);
const sql=async q=>(await exec(join(bin,'psql'),[...args,'-c',q])).stdout.trim();
const file=async path=>exec(join(bin,'psql'),[...args,'-f',path]);
const call=(seat,key)=>sql(`select commander_claim_seat_open_call(7,1,${seat},'${key}')`).then(JSON.parse);
const reset=async()=>sql(`update poker_venues set auto_text_enabled=true; truncate commander_seat_open_calls,commander_waitlist,commander_table_sessions; delete from commander_games where id<>'00000000-0000-0000-0000-000000000002'; delete from commander_seats where game_id<>'00000000-0000-0000-0000-000000000002'; delete from commander_venue_settings; update commander_tables set mode='cash',status='in_use'; truncate commander_table_seats; insert into commander_table_seats(venue_id,table_number,seat_number,status,vacancy_key) values(7,1,1,'empty','a'),(7,1,2,'empty','b'); insert into commander_waitlist(venue_id,position,status,game_type,stakes,player_name,player_phone) values(7,1,'waiting','nlh','1/2','First',null),(7,2,'waiting','nlh','1/2','Second','15555550123'),(8,1,'waiting','nlh','1/2','Other Room','15555550124');`);
let started=false;
try {
  execFileSync(join(bin,'initdb'),['-D',pgdata,'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'],{stdio:'pipe'});
  execFileSync(join(bin,'pg_ctl'),['-D',pgdata,'-l',join(dir,'server.log'),'-o',`-c listen_addresses=127.0.0.1 -c port=${port} -c unix_socket_directories=''`,'-w','start']);started=true;
  await file('tests/fixtures/seat-open-call-schema.sql');
  await sql('ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO service_role');
  await file('supabase/migrations/20261213043000_commander_seat_open_calls.sql');
  await file('supabase/migrations/20261213044000_commander_automatic_seat_call_sms_opt_in.sql');
  assert.equal(await sql("select has_table_privilege('service_role','commander_seat_open_calls','DELETE')"),'t','fixture reproduces inherited broad service grants before forward correction');
  await file('supabase/migrations/20261213053000_commander_seat_open_call_privileges.sql');
  await file('supabase/migrations/20261213060000_commander_seat_open_sms_readiness.sql');
  assert.equal(await sql("select string_agg(privilege_type,',' order by privilege_type) from information_schema.role_table_grants where table_name='commander_seat_open_calls' and grantee='service_role'"),'INSERT,SELECT,UPDATE','effective service role has exactly the required operations');
  for(const role of ['anon','authenticated']) assert.equal(await sql("select count(*) from information_schema.role_table_grants where table_name='commander_seat_open_calls' and grantee='"+role+"'"),'0');
  await reset();
  const raced=await Promise.all([call(1,'a'),call(1,'a')]);
  assert.equal(raced.filter(x=>x.claimed).length,1,'same vacancy has one claimant');
  assert.equal(raced.find(x=>x.claimed).entry.player_name,'First','no-phone priority preserved');
  assert.equal((await call(1,'a')).reason,'replayed');
  await reset();
  const two=await Promise.all([call(1,'a'),call(2,'b')]);
  assert.equal(new Set(two.filter(x=>x.claimed).map(x=>x.entry.id)).size,2,'independent seats call distinct FIFO players');
  assert.equal(await sql("select status from commander_waitlist where venue_id=8"),'waiting');
  await reset();await sql("update commander_table_seats set status='occupied' where seat_number=1");
  assert.equal((await call(1,'a')).reason,'vacancy_changed');
  await reset();await sql("update commander_table_seats set vacancy_key='new-occupancy' where seat_number=1");
  assert.equal((await call(1,'a')).reason,'vacancy_changed');
  await reset();await sql("update commander_tables set mode='tournament'");
  assert.equal((await call(1,'a')).reason,'not_live_cash');
  await reset();await sql("update commander_waitlist set hold_expires_at=now()-interval '1 minute' where player_name='First'");
  assert.equal((await call(1,'a')).entry.player_name,'Second');
  await reset();await sql("update commander_waitlist set status='called',last_called_at=now() where venue_id=7");
  assert.equal((await call(1,'a')).reason,'capacity_reserved');
  await reset();await sql("update commander_waitlist set notes='[TC:any]' where player_name='First'");
  assert.equal((await call(1,'a')).reason,'table_change_priority');
  await reset();await sql("insert into commander_table_seats(venue_id,table_number,seat_number,status,player_name) values(7,2,1,'occupied','Changer')");await sql(`insert into commander_venue_settings values(7,5,'{"tc_config":{"table_changes":[{"status":"waiting","target_table":1,"seat_preference":"end_seats","from_table":2,"from_seat":1,"player_name":"Changer","game_type":"nlh","stakes":"1/2"}]}}')`);
  assert.equal((await call(1,'a')).reason,'table_change_priority');
  assert.equal((await call(2,'b')).claimed,true,'nonmatching TC seat remains available');
  await reset();await sql("insert into commander_games(id,venue_id,game_type,stakes,status,is_must_move,parent_game_id) values('00000000-0000-0000-0000-000000000003',7,'nlh','1/2','running',true,'00000000-0000-0000-0000-000000000002'); insert into commander_seats(game_id,seat_number,status) values('00000000-0000-0000-0000-000000000003',1,'occupied')");
  assert.equal((await call(1,'a')).reason,'must_move_priority');
  await reset();await sql("update commander_waitlist set group_id=gen_random_uuid(),prefer_same_table=true,accept_split=false where player_name='First'");
  assert.equal((await call(1,'a')).reason,'group_priority');
  // Release uses the snapshot from before billing ended. A refill while the
  // request was pending must leave BOTH mirrors and the new session intact.
  await reset();
  await sql("update commander_table_seats set status='occupied',member_id='00000000-0000-0000-0000-000000000010',player_name='New Player',seated_at='2026-12-13T04:00:00Z' where seat_number=1; update commander_seats set status='occupied',player_name='New Player' where seat_number=1");
  const release=expected=>sql(`select commander_release_seat_occupancy(7,1,1,'release-key','${JSON.stringify(expected)}')`).then(JSON.parse);
  assert.equal((await release({member_id:null,player_name:'Old Player',seated_at:'2026-12-13T03:00:00Z'})).released,false);
  assert.equal(await sql("select player_name from commander_table_seats where table_number=1 and seat_number=1"),'New Player');
  assert.equal(await sql("select player_name from commander_seats where seat_number=1"),'New Player');
  const expected={sms_ready:true,member_id:'00000000-0000-0000-0000-000000000010',player_name:'New Player',seated_at:'2026-12-13T04:00:00Z'};
  const releases=await Promise.all([release(expected),release(expected)]);
  assert.equal(releases.filter(x=>x.released).length,1);
  assert.equal(await sql("select status from commander_table_seats where table_number=1 and seat_number=1"),'empty');
  assert.equal(await sql("select status from commander_seats where seat_number=1"),'empty');
  await reset();
  const sid='00000000-0000-0000-0000-000000000020';
  const original={sms_ready:true,member_id:null,player_name:'Original',seated_at:'2026-12-13T02:00:00Z'};
  await sql(`insert into commander_table_sessions(id,venue_id,table_number,seat_number,status,player_name) values('${sid}',7,1,1,'active','Original'); update commander_table_seats set status='occupied',player_name='Original',seated_at='${original.seated_at}' where seat_number=1; update commander_seats set status='occupied',player_name='Original' where seat_number=1; create function fixture_reject_release() returns trigger language plpgsql as $$ begin raise exception 'Injected release failure'; end $$; create trigger fixture_reject_release before update on commander_table_seats for each row execute function fixture_reject_release();`);
  const ending=()=>sql(`select commander_end_session_with_seat('${sid}','tablet',7,'${JSON.stringify(original)}')`).then(JSON.parse);
  await assert.rejects(ending(),/Injected release failure/);
  assert.equal(await sql(`select status from commander_table_sessions where id='${sid}'`),'active','release failure rolls back the original session end');
  assert.equal(await sql("select status from commander_seats where seat_number=1"),'occupied');
  await sql('drop trigger fixture_reject_release on commander_table_seats');
  const ended=await ending();assert.equal(ended.ended_session.status,'ended');assert.equal(ended.seat_release.released,true);
  assert.equal(ended.seat_release.seat_call_claim.claimed,true,'call receipt commits with session and release');
  assert.equal((await ending()).ended_session,null,'duplicate cannot replay billing winner');
  assert.equal(await sql(`select count(*) from commander_seat_open_calls where vacancy_key='${sid}'`),'1');
  const called=ended.seat_release.seat_call_claim.updated_entry;
  const intent={message:'Fixture only',metadata:{waitlist_id:called.id,called_at:called.last_called_at,call_count:called.call_count,attempt:'fixed-fixture-attempt',sms_outcome:'pending'}};
  const own=()=>sql(`select commander_claim_seat_open_sms(7,'${sid}','${called.id}','${called.last_called_at}',${called.call_count},'${JSON.stringify(intent)}')`).then(JSON.parse);
  await sql("create function fixture_reject_notice() returns trigger language plpgsql as $$ begin raise exception 'Injected SMS intent failure'; end $$; create trigger fixture_reject_notice before insert on commander_notifications for each row execute function fixture_reject_notice();");
  await assert.rejects(own(),/Injected SMS intent failure/);
  assert.equal(await sql(`select delivery_started_at is null and notification_id is null from commander_seat_open_calls where vacancy_key='${sid}'`),'t','failed notice insert cannot consume dispatch ownership');
  await sql('drop trigger fixture_reject_notice on commander_notifications');
  const owners=await Promise.all([own(),own()]);
  assert.equal(owners.filter(x=>x.claimed).length,1,'original and explicit retry share one canonical SMS intent');
  assert.equal(await sql('select count(*) from commander_notifications'),'1');
  assert.equal(owners[0].notice.id,owners[1].notice.id);
  assert.equal((await own()).claimed,false,'a pending or unknown notice is never resent');
  for(const signature of ['commander_claim_seat_open_call(integer,integer,integer,text)','commander_release_seat_occupancy(integer,integer,integer,text,jsonb)','commander_end_session_with_seat(uuid,text,integer,jsonb)','commander_claim_seat_open_sms(integer,text,uuid,timestamptz,integer,jsonb)']) {
    assert.equal(await sql(`select has_function_privilege('service_role','${signature}','EXECUTE') and not has_function_privilege('anon','${signature}','EXECUTE') and not has_function_privilege('authenticated','${signature}','EXECUTE')`),'t');
  }
  // A waiting game still owns its physical/game mirrors. Releasing a chair
  // must clear both, while automatic seat calls remain running-game only.
  await reset();
  await sql("update commander_games set status='waiting',current_players=1 where id='00000000-0000-0000-0000-000000000002'; update commander_table_seats set status='occupied',player_name='Waiting Player',seated_at='2026-12-13T02:00:00Z' where table_number=1 and seat_number=1; update commander_seats set status='occupied',player_name='Waiting Player' where game_id='00000000-0000-0000-0000-000000000002' and seat_number=1");
  const waitingRelease=JSON.parse(await sql(`select commander_release_seat_occupancy(7,1,1,'waiting-vacancy','{"sms_ready":true,"member_id":null,"player_name":"Waiting Player","seated_at":"2026-12-13T02:00:00Z"}')`));
  assert.equal(waitingRelease.released,true);
  assert.equal(waitingRelease.seat_call_claim.claimed,false);
  assert.equal(waitingRelease.seat_call_claim.reason,'no_running_game');
  assert.equal(await sql("select status from commander_table_seats where table_number=1 and seat_number=1"),'empty');
  assert.equal(await sql("select status from commander_seats where game_id='00000000-0000-0000-0000-000000000002' and seat_number=1"),'empty');
  assert.equal(await sql("select current_players from commander_games where id='00000000-0000-0000-0000-000000000002'"),'0');
  assert.equal(await sql("select count(*) from commander_waitlist where status='called'"),'0');
  assert.equal(await sql('select count(*) from commander_seat_open_calls'),'0');
  await reset();await sql("update commander_games set status='running'; update poker_venues set auto_text_enabled=false where id=7");
  assert.equal((await call(1,'a')).reason,'automatic_sms_disabled');
  assert.equal(await sql("select count(*) from commander_waitlist where venue_id=7 and status='waiting'"),'2');
  assert.equal(await sql('select count(*) from commander_seat_open_calls'),'0');
  await reset();await sql("insert into commander_venue_settings(venue_id,sms_notifications_enabled) values(7,false)");
  assert.equal((await call(1,'a')).reason,'automatic_sms_disabled');
  assert.equal(await sql("select count(*) from commander_waitlist where venue_id=7 and status='waiting'"),'2');
  assert.equal(await sql('select count(*) from commander_seat_open_calls'),'0');
  await reset();await sql("insert into commander_venue_settings(venue_id,sms_notifications_enabled) values(7,true)");
  assert.equal((await call(1,'a')).entry.player_name,'First','explicit enabled flags preserve FIFO');
  // Server readiness is separate from room opt-in. Both missing and false
  // must free the real chair without moving anybody's queue position/status.
  for (const smsReady of [undefined,false]) {
    await reset();
    await sql("update commander_games set status='running',current_players=1; update commander_table_seats set status='occupied',player_name='Not Ready',seated_at='2026-12-13T02:00:00Z' where table_number=1 and seat_number=1; update commander_seats set status='occupied',player_name='Not Ready' where seat_number=1");
    const snapshot={member_id:null,player_name:'Not Ready',seated_at:'2026-12-13T02:00:00Z',sms_ready:smsReady};
    let released;
    if(smsReady === undefined) {
      await sql(`insert into commander_table_sessions(id,venue_id,table_number,seat_number,status,player_name) values('${sid}',7,1,1,'active','Not Ready')`);
      const result=JSON.parse(await sql(`select commander_end_session_with_seat('${sid}','tablet',7,'${JSON.stringify(snapshot)}')`));
      assert.equal(result.ended_session.status,'ended','missing readiness cannot block the original session end');
      released=result.seat_release;
    } else released=JSON.parse(await sql(`select commander_release_seat_occupancy(7,1,1,'not-ready','${JSON.stringify(snapshot)}')`));
    assert.equal(released.released,true);
    assert.deepEqual(released.seat_call_claim,{claimed:false,reason:'sms_provider_unconfigured'});
    assert.equal(await sql("select status from commander_table_seats where table_number=1 and seat_number=1"),'empty');
    assert.equal(await sql("select status from commander_seats where game_id='00000000-0000-0000-0000-000000000002' and seat_number=1"),'empty');
    assert.equal(await sql("select current_players from commander_games where id='00000000-0000-0000-0000-000000000002'"),'0');
    assert.equal(await sql("select count(*) from commander_waitlist where venue_id=7 and status='waiting'"),'2');
    assert.equal(await sql('select count(*) from commander_seat_open_calls'),'0');
  }
  for(const migration of ['20261213043000_commander_seat_open_calls.sql','20261213044000_commander_automatic_seat_call_sms_opt_in.sql','20261213053000_commander_seat_open_call_privileges.sql','20261213060000_commander_seat_open_sms_readiness.sql']) {
    const liveProof=readFileSync('supabase/migrations/'+migration,'utf8').split('\n')[0].replace('-- @live-proof: ','');
    assert.equal(await sql('select '+liveProof),'t','the maintained canonical migration proof passes: '+migration);
  }
  console.log('Seat-open calls: concurrent duplicate/independent vacancies, FIFO, no-phone priority, changed occupancy, venue, tournament, expiry, capacity, must-move, table-change, group, waiting-mirror release without a call, SMS opt-in flags and grants PASS');
} finally {
  if(started)execFileSync(join(bin,'pg_ctl'),['-D',pgdata,'-m','immediate','-w','stop'],{stdio:'pipe'});
  // CI removes runner.temp; local cleanup uses the owner's guarded-delete tool.
}
