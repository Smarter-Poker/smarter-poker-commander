// Actual independent PostgreSQL connections, only against the disposable floor fixture.
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const exec=promisify(execFile);
const sql=async query=>(await exec('psql',['-XAtq','-v','ON_ERROR_STOP=1','-c',query])).stdout.trim();
assert.match(process.env.PGDATABASE||'',/^floorops[0-9]*$/,'Use only the disposable floorops fixture');
const room=988,tableA=randomUUID(),tableB=randomUUID(),token=randomUUID(),key=randomUUID();
await sql(`INSERT INTO commander_tables(id,venue_id,table_number,status,mode,max_seats) VALUES
  ('${tableA}',${room},97,'in_use','cash',9),('${tableB}',${room},98,'in_use','cash',9);
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id,current_chips,last_chip_count_at)
  VALUES(${room},97,1,'occupied','Count Race',now(),'${token}',100,now());`);

// The source identity was read before this count transaction. Its locks must
// serialize the move, which then carries 200 to the destination.
const countWriter=spawn('psql',['-XAtq','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','inherit']});
const countDone=new Promise((resolve,reject)=>countWriter.once('close',code=>code===0?resolve():reject(new Error(`Count writer exited ${code}`))));
const lines=createInterface({input:countWriter.stdout})[Symbol.asyncIterator]();
countWriter.stdin.write(`BEGIN; DO $$ BEGIN PERFORM commander_set_cash_chip_count(${room},97,1,200,NULL,'${token}',100); END $$; SELECT 'ready';\n`);
assert.equal((await lines.next()).value,'ready');
const intent=JSON.stringify({source_table_number:97,source_seat_number:1,target_table_number:98,target_seat_number:2,source_occupancy_id:token});
const command=`SELECT commander_tablet_move_untimed_seat(${room},'${key}','${intent}')`;
const app=`untimed-count-race-${randomUUID()}`;
const pending=exec('psql',['-XAtq','-v','ON_ERROR_STOP=1','-c',command],{env:{...process.env,PGAPPNAME:app}});
try {
  let waiting=false;
  for(let i=0;i<80&&!waiting;i++)waiting=await sql(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='${app}' AND wait_event_type='Lock')`)==='t';
  assert.ok(waiting,'move waited for the count transaction table/seat locks');
}finally{countWriter.stdin.end('COMMIT;\n');await countDone;}
const result=JSON.parse((await pending).stdout);
assert.equal(result.current_chips,200);
assert.equal(await sql(`SELECT current_chips FROM commander_table_seats WHERE venue_id=${room} AND table_number=98 AND seat_number=2`),'200');
assert.equal(await sql(`SELECT current_chips IS NULL AND occupancy_id<>'${token}' FROM commander_table_seats WHERE venue_id=${room} AND table_number=97 AND seat_number=1`),'t');
const replayIntent=JSON.stringify({...JSON.parse(intent),source_occupancy_id:null});
const replies=await Promise.all([sql(`SELECT commander_tablet_move_untimed_seat(${room},'${key}','${replayIntent}')`),sql(`SELECT commander_tablet_move_untimed_seat(${room},'${key}','${replayIntent}')`)]);
for(const reply of replies)assert.deepEqual(JSON.parse(reply),result);
assert.equal(await sql(`SELECT count(*) FROM commander_activity_log WHERE venue_id=${room}`),'1');
const stale=JSON.parse(await sql(`SELECT commander_set_cash_chip_count(${room},97,1,300,NULL,'${token}',200)`));
assert.equal(stale.code,'STALE_PLAYER');
console.log('Untimed move PostgreSQL race passed: committed count retained, old seat rejects stale edit, duplicate receipts replay once.');
