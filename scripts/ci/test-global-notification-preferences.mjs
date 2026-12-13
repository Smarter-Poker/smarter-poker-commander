// Disposable PostgreSQL 17; real RLS roles and JSON writes, no provider or production data.
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import net from 'node:net';
const bin=process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.ok(process.env.TMPDIR,'Task-owned TMPDIR required');
const dir=mkdtempSync(join(process.env.TMPDIR,'global-preferences-'));
const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
const exec=promisify(execFile);
const args=['-XAtq','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres'];
const sql=async query=>(await exec(join(bin,'psql'),[...args,'-c',query])).stdout.trim();
const file=path=>exec(join(bin,'psql'),[...args,'-f',path]);
const migration='supabase/migrations/20261213065000_commander_global_notification_preference_scope.sql';
const alice='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',bob='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const json=value=>"'"+JSON.stringify(value).replaceAll("'","''")+"'::jsonb";
const as=(role,user,query)=>sql(`SET ROLE ${role}; SET request.jwt.claim.sub='${user}'; ${query}`);
const insert=`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences) VALUES('${alice}',NULL,'{"sms":false}')`;
let started=false;
try {
 execFileSync(join(bin,'initdb'),['-D',join(dir,'data'),'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'],{stdio:'pipe'});
 execFileSync(join(bin,'pg_ctl'),['-D',join(dir,'data'),'-l',join(dir,'server.log'),'-o',`-c listen_addresses=127.0.0.1 -c port=${port} -c unix_socket_directories=''`,'-w','start']);started=true;
 await file('tests/fixtures/marketing-consent-schema.sql');
 await assert.rejects(as('authenticated',alice,`${insert} ON CONFLICT(player_id) DO UPDATE SET notes='old target'`),/no unique or exclusion constraint/,'old profile target contradicts canonical composite key');
 if (!process.argv.includes('--before')) {
   await file('supabase/migrations/20261213064000_commander_marketing_consent_guard.sql');
   await file(migration);
 }
 const results=await Promise.allSettled([as('authenticated',alice,insert),as('authenticated',alice,insert)]);
 console.log('Concurrent global insert outcomes: '+results.map(r=>r.status).join(','));
 assert.equal(await sql(`SELECT count(*) FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id IS NULL`),'1','one authoritative global row despite concurrent requests');
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.match(String(results.find(r=>r.status==='rejected')?.reason),/duplicate key/);
 const upsert=`INSERT INTO commander_player_preferences(player_id,venue_id,notes) VALUES('${alice}',NULL,'ordinary profile') ON CONFLICT(player_id,venue_id) DO UPDATE SET notes=EXCLUDED.notes`;
 await Promise.all([as('authenticated',alice,upsert),as('authenticated',alice,upsert)]);
 assert.equal(await sql(`SELECT count(*) FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id IS NULL`),'1','composite conflict inference includes NULL-safe index');
 assert.equal(await sql(`SELECT notification_preferences->>'sms' FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id IS NULL`),'false','ordinary profile fields preserve global opt-out');
 const receipt={version:'commander-marketing-sms-v1',source:'authenticated_player_preferences',accepted:true,phone_verified:true,recorded_at:'2026-12-13T06:00:00Z',player_id:alice,venue_id:12,phone:'+15125550101'};
 const consent={marketing_sms:true,marketing_sms_consent:receipt,sms:true,promotions:true};
 await as('service_role',alice,`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences) VALUES('${alice}',12,${json(consent)}),('${alice}',13,'{"sms":false}')`);
 await as('authenticated',alice,`INSERT INTO commander_player_preferences(player_id,venue_id,notification_preferences) VALUES('${alice}',12,'{"email":false}') ON CONFLICT(player_id,venue_id) DO UPDATE SET notification_preferences=EXCLUDED.notification_preferences`);
 assert.deepEqual(JSON.parse(await sql(`SELECT notification_preferences->'marketing_sms_consent' FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id=12`)),receipt,'canonical composite upsert preserves DB64 reserved consent');
 assert.equal(await sql(`SELECT count(*) FROM commander_player_preferences WHERE player_id='${alice}'`),'3','global and distinct rooms coexist');
 assert.equal(await as('authenticated',bob,`SELECT count(*) FROM commander_player_preferences WHERE player_id='${alice}'`),'0','RLS cannot read another player');
 await assert.rejects(as('authenticated',bob,insert),/row-level security/);
 await assert.rejects(as('authenticated',alice,`UPDATE commander_player_preferences SET notification_preferences=${json(consent)} WHERE player_id='${alice}' AND venue_id IS NULL`),/consent.*service|opt-in requires/,'guard64 still refuses forged consent');
 await sql(`BEGIN; UPDATE commander_player_preferences SET notes='rolled back' WHERE player_id='${alice}' AND venue_id IS NULL; ROLLBACK`);
 assert.equal(await sql(`SELECT notes FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id IS NULL`),'ordinary profile','rollback preserves authoritative row');
 const proof=readFileSync(migration,'utf8').split('\n')[0].replace('-- @live-proof: ','');
 assert.equal(await sql('SELECT '+proof),'t');
 assert.equal(await sql("SELECT relrowsecurity FROM pg_class WHERE oid='commander_player_preferences'::regclass"),'t');
 // A duplicate existing baseline must fail atomically, never discard opt-outs.
 await sql('DROP INDEX commander_player_preferences_scope_uidx');
 await as('authenticated',alice,insert);
 await assert.rejects(file(migration),/duplicated|duplicate key/);
 assert.equal(await sql(`SELECT count(*) FROM commander_player_preferences WHERE player_id='${alice}' AND venue_id IS NULL`),'2');
 assert.equal(await sql("SELECT to_regclass('public.commander_player_preferences_scope_uidx') IS NULL"),'t','failed index creation leaves no partial authority');
 console.log('Global preference PG17 PASS: before duplicate concurrency; NULL-safe uniqueness; real composite ON CONFLICT; independent room scope; guard64 reserved receipt; caller RLS; rollback and duplicate-install refusal.');
} finally {
 if(started)execFileSync(join(bin,'pg_ctl'),['-D',join(dir,'data'),'-m','immediate','-w','stop'],{stdio:'pipe'});
}
