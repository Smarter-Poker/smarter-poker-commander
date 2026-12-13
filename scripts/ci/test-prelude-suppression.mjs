// Real PostgreSQL, independent connections, disposable fixture only. No SMS.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import net from 'node:net';
const bin=process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.ok(process.env.TMPDIR,'TMPDIR must be task-owned scratch');
const dir=mkdtempSync(join(process.env.TMPDIR,'prelude-refusal-'));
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
  await file('tests/fixtures/prelude-suppression-schema.sql');
  await assert.rejects(sql("insert into smarter_private.sms_suppressed_numbers(number_hash,error_code) values(fn_sms_number_hash('+15125550000'),NULL)"),/null value/,'legacy non-null numeric contract cannot represent a Prelude reason');
  await file('supabase/migrations/20261213063000_commander_prelude_suppression.sql');
  const record=(phone,reason,message='evt_test')=>sql(`select commander_record_prelude_suppression('${phone}','${reason}','${message}')`).then(JSON.parse);
  const receipt=e=>sql(`select commander_record_prelude_receipt('${JSON.stringify(e)}'::jsonb)`).then(JSON.parse);
  const seed=async phone=>{
    for(const table of ['profiles','sp_relaunch_awards','sp_player_announcement_recipients','sp_signup_welcome_back_awards','sms_otp_codes','phone_verification_receipts','commander_members','commander_home_members','commander_staff','commander_onboarding_leads']) await sql(`insert into ${table}(phone) values('${phone}')`);
    await sql(`insert into commander_waitlist(player_phone) values('${phone}'); insert into commander_tournament_entries(player_phone) values('${phone}'); insert into newsletter_subscribers(email) values('sms:${phone}')`);
  };
  const suppressed=phone=>sql(`select fn_sms_number_is_suppressed('${phone}')`);
  const event=(kind,id,message,extra={},stamp='2026-12-13T01:00:00Z')=>({id,type:'transactional.message.'+kind,created_at:stamp,payload:{...(kind==='created'?{id:message}:{message_id:message}),...extra}});
  await sql("create table fixture_scrub_audit(id serial); create function fixture_track_scrub() returns trigger language plpgsql as $$ begin insert into fixture_scrub_audit default values; return null; end $$; create trigger fixture_track_scrub after update on profiles for each statement execute function fixture_track_scrub()");
  const phone='+15125550100';await seed(phone);
  const race=await Promise.all([record(phone,'opt_out'),record(phone,'opt_out')]);
  assert.equal(race.filter(r=>r.changed).length,1,'concurrent repeated refusal has one scrub winner');
  assert.equal(await sql('select count(*) from fixture_scrub_audit'),'1');
  assert.equal(await suppressed(phone),'t');
  assert.equal(await sql("select error_code is null and source='prelude' and provider_reason='opt_out' and failures=1 from smarter_private.sms_suppressed_numbers where number_hash=fn_sms_number_hash('"+phone+"')"),'t','no legacy code fabricated or failure count replayed');
  assert.equal(await sql("select count(*) from commander_members where phone='"+phone+"'"),'0');
  assert.equal(await sql("select count(*) from commander_waitlist where player_phone='"+phone+"'"),'0');
  assert.equal(await sql("select count(*) from sms_otp_codes where phone='"+phone+"'"),'0');
  assert.equal(await sql("select count(*) from newsletter_subscribers where email='sms:"+phone+"'"),'0');
  await record(phone,'opt_out');assert.equal(await sql('select count(*) from fixture_scrub_audit'),'1','duplicate cannot replay scrubbing');
  await record(phone,'carrier_disconnect','evt_disconnect');await record(phone,'opt_out','evt_old_stop');
  assert.equal(await sql("select provider_reason from smarter_private.sms_suppressed_numbers where number_hash=fn_sms_number_hash('"+phone+"')"),'carrier_disconnect','weaker late opt-out cannot erase a carrier refusal');
  assert.equal(await sql('select count(*) from fixture_scrub_audit'),'2');
  assert.equal((await record('+15125550101','carrier_rejected')).success,false);
  assert.equal((await record('bad','opt_out')).success,false);
  assert.equal(await suppressed('+15125550101'),'f');
  await sql("insert into sms_delivery_receipts(sid,to_number,status,error_code) values('legacy-real-refusal','+15125550102','failed',30005)");
  await record('+15125550102','opt_out','evt_optout');
  assert.equal(await sql("select error_code=30005 and source='legacy' from smarter_private.sms_suppressed_numbers where number_hash=fn_sms_number_hash('+15125550102')"),'t','preserve real legacy numeric evidence');
  await sql("insert into sms_delivery_receipts(sid,to_number,status) values('legacy-late-delivery','+15125550102','delivered')");
  assert.equal(await suppressed('+15125550102'),'t','late legacy delivery cannot erase independent opt-out');
  await sql("insert into sms_delivery_receipts(sid,to_number,status,error_code) values('legacy-only-refusal','+15125550103','failed',30005); insert into sms_delivery_receipts(sid,to_number,status) values('legacy-only-delivery','+15125550103','delivered')");
  assert.equal(await suppressed('+15125550103'),'f','unchanged legacy-only delivered behavior');
  await assert.rejects(sql("insert into smarter_private.sms_suppressed_numbers(number_hash,error_code,source) values(fn_sms_number_hash('+15125550104'),NULL,'legacy')"),/check constraint/);
  await assert.rejects(sql("insert into smarter_private.sms_suppressed_numbers(number_hash,error_code,source,provider_reason) values(fn_sms_number_hash('+15125550104'),NULL,'prelude','carrier_rejected')"),/check constraint/);
  for(const [index,order] of ['created-first','failed-first','concurrent'].entries()) {
    const target='+1512555020'+index;await seed(target);const message='tx_order_'+index;
    const created=event('created','evt_created_'+index,message,{to:target});
    const failed=event('failed','evt_failed_'+index,message,{reason:'unknown_recipient'},'2026-12-13T01:01:00Z');
    if(order==='created-first'){await receipt(created);await receipt(failed);}
    else if(order==='failed-first'){await receipt(failed);await receipt(created);}
    else await Promise.all([receipt(created),receipt(failed)]);
    assert.equal(await suppressed(target),'t',order+' final unknown recipient is globally suppressed');
    assert.equal(await sql(`select status='failed' and to_number is null and provider_reason='unknown_recipient' and error_code is null from sms_delivery_receipts where sid='${message}'`),'t');
    await receipt(created);await receipt(failed);
    assert.equal(await sql(`select to_number is null from sms_delivery_receipts where sid='${message}'`),'t','repeated CREATED cannot reintroduce scrubbed raw number');
    assert.equal(await sql(`select count(*) from commander_members where phone='${target}'`),'0');
  }
  await receipt(event('unknown','evt_unknown','tx_unknown',{},'2026-12-13T01:01:00Z'));
  await receipt(event('created','evt_unknown_created','tx_unknown',{to:'+15125550302'}));
  assert.equal(await suppressed('+15125550302'),'f','unknown acknowledgment is not a permanent refusal');
  assert.equal(await sql("select status from sms_delivery_receipts where sid='tx_unknown'"),'unknown');
  const observed=await receipt(event('submitted','evt_equal_submit','tx_order_0',{},'2026-12-13T01:01:00Z'));
  assert.equal(observed.recorded,true);assert.equal(await sql("select status from sms_delivery_receipts where sid='tx_order_0'"),'failed','equal-time submitted cannot erase terminal refusal');
  await receipt(event('created','evt_actual_unknown_created','tx_actual_unknown',{to:'+15125550303'}));
  await receipt(event('failed','evt_actual_unknown','tx_actual_unknown',{reason:'unknown'},'2026-12-13T01:01:00Z'));
  assert.equal(await suppressed('+15125550303'),'f','real failed/unknown reason is not a permanent refusal');
  assert.equal(await sql("select status from sms_delivery_receipts where sid='tx_actual_unknown'"),'unknown','undetermined carrier delivery cannot enable a blind retry');
  const priorStamp=await sql("select updated_at from sms_delivery_receipts where sid='tx_order_0'");
  const stale=await receipt(event('submitted','evt_stale_again','tx_order_0',{},'2026-12-13T00:00:00Z'));
  assert.equal(stale.changed,false);assert.equal(await sql("select updated_at from sms_delivery_receipts where sid='tx_order_0'"),priorStamp,'stale nonterminal event cannot replay receipt writes');
  const pending='+15125550300';await seed(pending);
  await receipt(event('created','evt_retry_created','tx_retry',{to:pending}));
  await receipt(event('failed','evt_retry_fail','tx_retry',{reason:'unknown_recipient',next_retry_at:'2026-12-13T01:02:00Z'},'2026-12-13T01:01:00Z'));
  assert.equal(await suppressed(pending),'f','provider-owned scheduled retry is not a permanent refusal');
  await receipt(event('delivered','evt_retry_delivered','tx_retry',{},'2026-12-13T01:03:00Z'));
  await receipt(event('failed','evt_retry_old','tx_retry',{reason:'unknown_recipient'},'2026-12-13T01:01:00Z'));
  assert.equal(await sql("select status from sms_delivery_receipts where sid='tx_retry'"),'delivered');assert.equal(await suppressed(pending),'f');
  await receipt(event('created','evt_generic_created','tx_generic',{to:'+15125550301'}));
  await receipt(event('failed','evt_generic_fail','tx_generic',{reason:'carrier_rejected'},'2026-12-13T01:01:00Z'));
  assert.equal(await suppressed('+15125550301'),'f','generic rejection never becomes permanent number suppression');
  await sql("create function fixture_fail_scrub() returns trigger language plpgsql as $$ begin raise exception 'Injected scrub failure'; end $$; create trigger fixture_fail_scrub before update on profiles for each row execute function fixture_fail_scrub()");
  const rollback='+15125550400';await seed(rollback);await receipt(event('created','evt_rollback_created','tx_rollback',{to:rollback}));
  const refusal=event('failed','evt_rollback_fail','tx_rollback',{reason:'unknown_recipient'},'2026-12-13T01:01:00Z');
  await assert.rejects(receipt(refusal),/Injected scrub failure/);
  assert.equal(await suppressed(rollback),'f','failed scrub rolls back suppression and callback state');
  assert.equal(await sql("select provider_event_id from sms_delivery_receipts where sid='tx_rollback'"),'evt_rollback_created');
  await sql('drop trigger fixture_fail_scrub on profiles');await receipt(refusal);assert.equal(await suppressed(rollback),'t');
  for(const signature of ['commander_record_prelude_suppression(text,text,text)','commander_record_prelude_receipt(jsonb)']) {
    assert.equal(await sql(`select has_function_privilege('service_role','${signature}','EXECUTE') and not has_function_privilege('anon','${signature}','EXECUTE') and not has_function_privilege('authenticated','${signature}','EXECUTE')`),'t');
  }
  await assert.rejects(sql("set role anon; select commander_record_prelude_suppression('+15125550900','opt_out','evt_denied')"),/permission denied/);
  await assert.rejects(sql("set role service_role; insert into smarter_private.sms_suppressed_numbers(number_hash,error_code) values(fn_sms_number_hash('+15125550900'),30005)"),/permission denied/);
  assert.equal(JSON.parse(await sql("set role service_role; select commander_record_prelude_suppression('+15125550901','opt_out','evt_service')")).success,true);
  const proof=readFileSync('supabase/migrations/20261213063000_commander_prelude_suppression.sql','utf8').split('\n')[0].replace('-- @live-proof: ','');
  assert.equal(await sql('select '+proof),'t');
  console.log('Prelude canonical suppression/receipts: no fake codes; exact legacy parity; concurrent idempotent scrub; severity preservation; all CREATED/FAILED orders; delivery latch; retry/unknown/generic non-suppression; atomic rollback; service-only grants; canonical proof PASS');
} finally {
  if(started)execFileSync(join(bin,'pg_ctl'),['-D',pgdata,'-m','immediate','-w','stop'],{stdio:'pipe'});
  // Local task cleanup uses the owner guarded-delete tool, not a folder delete.
}
