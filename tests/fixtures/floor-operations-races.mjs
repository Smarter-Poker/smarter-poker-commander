// Run against the disposable DB after floor-operations-schema.sql, migration and proof.sql.
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
const exec = promisify(execFile);
const sql = async query => (await exec('psql',['-XAtq','-v','ON_ERROR_STOP=1','-c',query])).stdout.trim();
assert.match(process.env.PGDATABASE || '', /^floorops[0-9]*$/, 'Use the disposable floorops fixture database');
const table = randomUUID();
const intent = JSON.stringify({ table_id: table, game_type:'plo8', stakes:'5/10', max_players:6 });
await sql(`insert into commander_tables(id,venue_id,table_number) values('${table}',7,91)`);
const open = key => sql(`select commander_floor_open(7,'${key}','${intent}')`);
const shared = randomUUID();
const opens = await Promise.all([open(shared),open(shared)]);
assert.deepEqual(opens[0],opens[1]);
await assert.rejects(open(randomUUID()), /already in use/);
const count = await sql(`select count(*) from commander_games where table_id='${table}'`);
assert.equal(count,'1');
const id = randomUUID();
await sql(`insert into commander_dealers(id,venue_id,name,is_active,current_status) values('${id}',7,'Relief',true,'available')`);
const plan = JSON.stringify({ slots:[{table_id:table,dealer_id:null,rotation_id:null}],incoming_id:id,all_tables:false });
const push = key => sql(`select commander_floor_push(7,'${key}','${plan}')`);
const attempts = await Promise.allSettled([push(randomUUID()),push(randomUUID())]);
assert.deepEqual(attempts.map(a=>a.status).sort(),['fulfilled','rejected']);
assert.equal(await sql(`select count(*) from commander_dealer_rotations where dealer_id='${id}' and ended_at is null`),'1');
console.log('Concurrent duplicate opens converge on one receipt. Concurrent independent dealer pushes leave one open rotation.');

// Hold a destination seat insert open on an independent connection. The break
// must reach the conflicting insert, then roll back when the competing claim commits.
const { spawn } = await import('node:child_process');
const { createInterface } = await import('node:readline');
const src = randomUUID(), dst = randomUUID(), sourceTable = randomUUID(), targetTable = randomUUID(), breakKey = randomUUID();
await sql(`insert into commander_tables(id,venue_id,table_number,current_game_id,status,mode,max_seats)
 values('${sourceTable}',971,1,'${src}','in_use','cash',2),('${targetTable}',971,2,'${dst}','in_use','cash',2);
 insert into commander_games(id,venue_id,table_id,game_type,stakes,status,max_players,current_players)
 values('${src}',971,'${sourceTable}','nlh','1/2','running',2,1),('${dst}',971,'${targetTable}','nlh','1/2','running',2,0);
 insert into commander_seats(game_id,seat_number,status,player_name) values('${src}',1,'occupied','Source');`);
const review = JSON.parse(await sql(`select commander_floor_break(971,'${breakKey}','${JSON.stringify({ game_id: src, dry_run: true })}')`));
const breakSql = `select commander_floor_break(971,'${breakKey}','${JSON.stringify({ game_id: src, expected: review.preview, dry_run: false })}')`;
const occupant = spawn('psql',['-XAtq','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','inherit']});
const occupantDone = new Promise((resolve,reject) => occupant.once('close',code => code===0 ? resolve() : reject(new Error('Claim connection exited ' + code))));
const ready = createInterface({input:occupant.stdout})[Symbol.asyncIterator]();
occupant.stdin.write(`begin; insert into commander_table_seats(venue_id,table_number,seat_number,status,player_name) values(971,2,1,'occupied','Winner'); select 'ready';\n`);
assert.equal((await ready.next()).value,'ready');
const name = 'break-race-' + randomUUID();
const competed = assert.rejects(exec('psql',['-XAtq','-v','ON_ERROR_STOP=1','-c',breakSql],{env:{...process.env,PGAPPNAME:name}}),/target physical seat changed/);
try {
  let blocked = false;
  for (let i=0; i<80 && !blocked; i++) {
    blocked = await sql(`select exists(select from pg_stat_activity where application_name='${name}' and wait_event_type='Lock')`) === 't';
  }
  assert.ok(blocked,'break reached the held seat claim');
} finally {
  occupant.stdin.end('commit;\n');
  await occupantDone;
}
await competed;
assert.equal(await sql(`select status from commander_games where id='${src}'`),'running');
assert.equal(await sql(`select player_name from commander_table_seats where venue_id=971 and table_number=2 and seat_number=1`),'Winner');
assert.equal(await sql(`select count(*) from commander_floor_operation_receipts where request_id='${breakKey}'`),'0');
await assert.rejects(sql(breakSql),/reviewed players or open seats changed/);
console.log('Concurrent destination claim rolls back the full break; prior preview then fails as stale.');
