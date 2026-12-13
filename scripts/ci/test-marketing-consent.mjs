// Disposable PostgreSQL 17; real RLS roles and JSON writes, no provider or production data.
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import net from 'node:net';
const bin=process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.ok(process.env.TMPDIR,'Task-owned TMPDIR required');
const dir=mkdtempSync(join(process.env.TMPDIR,'marketing-consent-'));
const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
const exec=promisify(execFile);
const args=['-XAtq','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres'];
const sql=async query=>(await exec(join(bin,'psql'),[...args,'-c',query])).stdout.trim();
const file=path=>exec(join(bin,'psql'),[...args,'-f',path]);
const migration='supabase/migrations/20261213064000_commander_marketing_consent_guard.sql';
const alice='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',bob='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const receipt={version:'commander-marketing-sms-v1',source:'authenticated_player_preferences',accepted:true,phone_verified:true,
 recorded_at:'2026-12-13T06:00:00Z',player_id:alice,venue_id:12,phone:'+15125550101'};
const consent={marketing_sms:true,marketing_sms_consent:receipt,sms:true,promotions:true};
const json=value=>"'"+JSON.stringify(value).replaceAll("'","''")+"'::jsonb";
const as=(role,user,query)=>sql(`SET ROLE ${role}; SET request.jwt.claim.sub='${user}'; ${query}`);
const update=value=>`UPDATE commander_player_preferences SET notification_preferences=${json(value)} WHERE player_id='${alice}'`;
const stored=()=>sql(`SELECT notification_preferences FROM commander_player_preferences WHERE player_id='${alice}'`).then(JSON.parse);
let started=false;
try {
 execFileSync(join(bin,'initdb'),['-D',join(dir,'data'),'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'],{stdio:'pipe'});
 execFileSync(join(bin,'pg_ctl'),['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-c listen_addresses=127.0.0.1 -c port=${port} -c unix_socket_directories=''`,'-w','start']);started=true;
 await file('tests/fixtures/marketing-consent-schema.sql');
 // Actual vulnerable baseline: own-row RLS authorizes a wholly forged receipt.
 await as('authenticated',alice,`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences,notes) VALUES('${alice}',12,${json(consent)},'legacy note')`);
 assert.equal((await stored()).marketing_sms,true,'baseline permits forged authenticated insert');
 await as('authenticated',alice,update({sms:false,promotions:false}));
 await as('authenticated',alice,update(consent));
 assert.equal((await stored()).marketing_sms_consent.accepted,true,'baseline permits forged update and replay');
 if (!process.argv.includes('--before')) await file(migration);
 // The security assertions below fail against that exact old baseline.
 await assert.rejects(as('authenticated',bob,`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences) VALUES('${bob}',12,${json(consent)})`),/consent.*service|opt-in requires/i,'forged insert denied');
 const cleaned=await stored();
 assert.equal(cleaned.sms,true);assert.equal(cleaned.promotions,true);
 assert.equal(cleaned.marketing_sms,undefined);assert.equal(cleaned.marketing_sms_consent,undefined);
 assert.equal(await sql(`SELECT notes FROM commander_player_preferences WHERE player_id='${alice}'`),'legacy note','first install preserves legacy data');
 await assert.rejects(as('authenticated',alice,update(consent)),/consent.*service|opt-in requires/i,'forged update denied');
 await assert.rejects(as('authenticated',alice,`SET request.jwt.claim.role='service_role'; SET request.jwt.claims='{"role":"service_role"}'; ${update(consent)}`),/consent.*service|opt-in requires/i,'caller settings cannot impersonate actual service role');
 await assert.rejects(as('anon',alice,update(consent)),/consent.*service|opt-in requires/i,'column-granted anon cannot forge even with spoofed sub');
 await as('service_role',alice,update(consent));
 assert.deepEqual(await stored(),consent,'canonical service producer positive');
 await as('authenticated',alice,update({email:false,phone:'+15125550101'}));
 assert.deepEqual((await stored()).marketing_sms_consent,receipt,'ordinary full-document replacement preserves reserved receipt');
 assert.equal((await stored()).marketing_sms,true);
 await as('authenticated',alice,`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences) VALUES('${alice}',12,${json({email:true})}) ON CONFLICT(player_id,venue_id) DO UPDATE SET notification_preferences=EXCLUDED.notification_preferences`);
 assert.deepEqual((await stored()).marketing_sms_consent,receipt,'profile-style upsert with omitted reserved keys preserves receipt');
 await as('authenticated',alice,update({...consent,email:true}));
 assert.deepEqual((await stored()).marketing_sms_consent,receipt,'unchanged receipt is not a forgery');
 await as('authenticated',alice,update({marketing_sms:false}));
 const withdrawn=await stored();
 assert.equal(withdrawn.marketing_sms,false);assert.equal(withdrawn.marketing_sms_consent.accepted,false);
 assert.ok(withdrawn.marketing_sms_consent.withdrawn_at);
 await assert.rejects(as('authenticated',alice,update(consent)),/consent.*service|opt-in requires/i,'old positive receipt replay after withdrawal denied');
 await assert.rejects(as('authenticated',alice,update({marketing_sms:true})),/opt-in requires/i,'flag alone cannot re-enable');
 await as('authenticated',alice,update({sms:true,promotions:true,email:true}));
 assert.equal((await stored()).marketing_sms,false,'unrelated save cannot undo withdrawal');
 assert.equal((await stored()).marketing_sms_consent.accepted,false);
 for(const choice of ['sms','sms_enabled','promotions','promotions_enabled','promotional']) {
   await as('service_role',alice,update(consent));
   await as('authenticated',alice,update({[choice]:false}));
   assert.equal((await stored()).marketing_sms,false,choice+' global opt-out withdraws');
   assert.equal((await stored()).marketing_sms_consent.accepted,false);
 }
 for(const choice of ['sms','promotions']) {
   await as('service_role',alice,update(consent));
   await as('service_role',alice,update({...consent,[choice]:false}));
   assert.equal((await stored()).marketing_sms,false,'service global opt-out also withdraws');
   await as('service_role',alice,update({...await stored(),[choice]:true}));
   assert.equal((await stored()).marketing_sms,false,'later general re-enable cannot restore consent');
 }
 await as('service_role',alice,update(consent));
 await as('authenticated',alice,`UPDATE commander_player_preferences SET venue_id=13 WHERE player_id='${alice}'`);
 assert.equal((await stored()).marketing_sms,false,'moving row to another venue invalidates old room consent');
 const beforeTenant=await stored();
 await as('authenticated',bob,update({email:false}));
 assert.deepEqual(await stored(),beforeTenant,'other user RLS cannot mutate owner');
 await assert.rejects(as('authenticated',bob,`INSERT INTO commander_player_preferences(player_id) VALUES('${alice}')`),/row-level security|duplicate key/);
 assert.equal(await sql("SELECT NOT prosecdef FROM pg_proc WHERE oid='commander_guard_marketing_consent()'::regprocedure"),'t');
 for(const role of ['anon','authenticated','service_role']) {
   assert.equal(await sql(`SELECT has_function_privilege('${role}','commander_guard_marketing_consent()','EXECUTE')`),'f');
   await assert.rejects(as(role,alice,'SELECT commander_guard_marketing_consent()'),/permission denied/);
 }
 assert.equal(await sql("SELECT has_column_privilege('authenticated','commander_player_preferences','notification_preferences','UPDATE')"),'t','existing ordinary profile writer column grants remain');
 const proof=readFileSync(migration,'utf8').split('\n')[0].replace('-- @live-proof: ','');
 assert.equal(await sql('SELECT '+proof),'t');
 console.log('Guard prosrc MD5: '+await sql("SELECT md5(prosrc) FROM pg_proc WHERE oid='commander_guard_marketing_consent()'::regprocedure"));
 console.log('Marketing consent PG17 PASS: raw RLS forgery/replay denied; no claim spoof; canonical service positive; legacy transition; profile replacement preserves; explicit/global withdrawal; unrelated saves; venue/player isolation; invoker trigger and direct-execute grants; live proof');
} finally {
 if(started)execFileSync(join(bin,'pg_ctl'),['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'pipe'});
 // Task-owned PostgreSQL scratch is removed only through the owner guarded-delete route.
}
