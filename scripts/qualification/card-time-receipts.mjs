// A private Unix socket permits real concurrent transactions without a network listener.
import assert from 'node:assert/strict';
import { qualifyPrepaidSettlement } from './prepaid-settlement.mjs';
import { qualifyMemberVisits } from './member-visits.mjs';
import { qualifyMembershipSettlement } from './membership-settlement.mjs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
const run = promisify(execFile);
const pg = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(parent, 'TMPDIR must name task-owned scratch or runner temp');
assert.match((await run(join(pg,'postgres'), ['--version'])).stdout,/PostgreSQL\) 17\./);
const socket = await mkdtemp(join(parent, 'c'));
const data = join(socket,'data');
let started = false;
const member = randomUUID(), other = randomUUID(), actor = randomUUID();
const sql = async query => (await run(join(pg,'psql'), [
  '-XAtq','-h',socket,'-p','17','-U','fixture','-d','postgres','-v','ON_ERROR_STOP=1','-c',query
])).stdout.trim();
const apply = (op, delta = 30, kind = 'manual', reverse = null, venue = 1, id = member) =>
  `select public.commander_adjust_card_minutes(${venue},'${id}',${delta},'{}','${actor}','Floor','${kind}','Test adjustment','${op}',${reverse ? `'${reverse}'` : 'null'})`;
try {
  assert.ok(Buffer.byteLength(join(socket, '.s.PGSQL.17')) <= 103,'TMPDIR is too long for a private UNIX socket');
  await run(join(pg,'initdb'),['-D',data,'--locale=C','--encoding=UTF8','-U','fixture','--auth-local=trust','--auth-host=reject']);
  const socketConfig = socket.replaceAll("'", "''");
  await appendFile(join(data,'postgresql.conf'), `\nlisten_addresses=''\nunix_socket_directories='${socketConfig}'\nport=17\n`);
  await run(join(pg,'pg_ctl'),['-D',data,'-l',join(socket,'server.log'),'-w','start']);
  started = true;
  await sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPassRLS;');
  await sql(`create table commander_members(id uuid primary key, venue_id integer, member_number text, time_balance_minutes integer,
    last_edited_by_staff_id uuid,last_edited_by text,last_edited_at timestamptz,updated_at timestamptz,notes text);
    insert into commander_members values ('${member}',1,'CARD-A',0),('${other}',2,'CARD-A',0);`);
  const migration = await readFile(new URL('../../supabase/migrations/20261211001000_commander_card_time_receipts.sql',import.meta.url),'utf8');
  await sql(migration);
  const op = randomUUID();
  const first = await Promise.all([sql(apply(op)), sql(apply(op))]);
  const receipt = JSON.parse(first[0]).receipt;
  assert.deepEqual(receipt,JSON.parse(first[1]).receipt);
  assert.equal(receipt.before_minutes,0);
  assert.equal(receipt.after_minutes,30);
  assert.equal(receipt.actor_id,actor);
  await assert.rejects(sql(apply(op,31)), /Operation already used/);
  // A second writer must wait on the first member update and then see its balance.
  await Promise.all([sql(`begin; ${apply(randomUUID(),40)}; select pg_sleep(0.1); commit`),sql(apply(randomUUID(),50))]);
  assert.equal(await sql(`select time_balance_minutes from commander_members where id='${member}'`),'120');
  await assert.rejects(sql(apply(randomUUID(),0,'reversal',receipt.id,2,other)), /cannot be reversed/);
  const reversals = await Promise.allSettled([sql(apply(randomUUID(),0,'reversal',receipt.id)),sql(apply(randomUUID(),0,'reversal',receipt.id))]);
  assert.equal(reversals.filter(x => x.status === 'fulfilled').length,1);
  assert.equal(await sql(`select time_balance_minutes from commander_members where id='${member}'`),'90');
  const paid = JSON.parse(await sql(apply(randomUUID(),15,'adjustment'))).receipt;
  await assert.rejects(sql(apply(randomUUID(),0,'reversal',paid.id)), /cannot be reversed/);
  await sql(`update commander_members set time_balance_minutes=5 where id='${member}'`);
  const manual = await sql(`select id from commander_card_time_receipts where after_minutes-before_minutes=40`);
  await assert.rejects(sql(apply(randomUUID(),0,'reversal',manual)), /Insufficient card time/);
  assert.equal(await sql(`select count(*) from commander_card_time_receipts where kind='balance_change' and before_minutes=105 and after_minutes=5`),'1');
  await assert.rejects(sql(`set role authenticated; ${apply(randomUUID())}`), /permission denied/);
  await assert.rejects(sql('set role service_role; delete from commander_card_time_receipts'), /permission denied/);
  assert.equal(await sql(`select count(*) from commander_card_time_receipts where venue_id=2`),'0');
  console.log('Card receipt database checks passed: retry, conflicting key, concurrent grants, scoped reversal, concurrent reversal, paid-sale reversal refusal, spent minutes, system audit and permissions.');
  await qualifyPrepaidSettlement(sql,{member,other,actor});
  await qualifyMembershipSettlement(sql,{member,other,actor});
  await qualifyMemberVisits(sql,member);
} finally {
  if (started) await run(join(pg,'pg_ctl'),['-D',data,'-m','fast','-w','stop']);
  await rm(socket,{recursive:true,force:true});
}
