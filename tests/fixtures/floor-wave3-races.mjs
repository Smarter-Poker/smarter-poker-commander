// Concurrency race proof for Wave 3 atomic floor RPCs against disposable floorops PG17 DB.
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const sql = async (query) => (await exec('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query])).stdout.trim();
assert.match(process.env.PGDATABASE || '', /^floorops[0-9]*$/, 'Use the disposable floorops fixture database');

// 1) Concurrent independent dealer swaps on the same two tables: exactly one succeeds when expected_rotation is checked,
//    and concurrent duplicate swap with the SAME request key converges on one receipt without double-swapping.
const tA = randomUUID(), tB = randomUUID(), dA = randomUUID(), dB = randomUUID();
await sql(`
  INSERT INTO commander_tables(id, venue_id, table_number, status, mode)
    VALUES ('${tA}', 972, 21, 'in_use', 'cash'), ('${tB}', 972, 22, 'in_use', 'cash');
  INSERT INTO commander_dealers(id, venue_id, is_active, current_status, name)
    VALUES ('${dA}', 972, true, 'dealing', 'SwapA'), ('${dB}', 972, true, 'dealing', 'SwapB');
`);
const rotA = await sql(`INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at) VALUES (972, '${dA}', 'SwapA', '${tA}', 21, now()) RETURNING id`);
const rotB = await sql(`INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at) VALUES (972, '${dB}', 'SwapB', '${tB}', 22, now()) RETURNING id`);

const swapIntent = JSON.stringify({ table_a_id: tA, table_b_id: tB, expected_rotation_a_id: rotA, expected_rotation_b_id: rotB });
const swapKey = randomUUID();
const runSwap = (key) => sql(`SELECT commander_floor_swap_dealers(972, '${key}', '${swapIntent}')`);
const dupResults = await Promise.all([runSwap(swapKey), runSwap(swapKey)]);
assert.deepEqual(dupResults[0], dupResults[1]);
assert.equal(await sql(`SELECT count(*) FROM commander_dealer_rotations WHERE venue_id = 972 AND ended_at IS NULL`), '2');
assert.equal(await sql(`SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = '${tA}' AND ended_at IS NULL`), dB);
assert.equal(await sql(`SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = '${tB}' AND ended_at IS NULL`), dA);

// Competing fresh swap with stale expected rotations fails cleanly.
await assert.rejects(runSwap(randomUUID()), /Active dealer assignments changed/);

// 2) Concurrent table-change seat transfer vs competing seat claim on destination seat:
//    The competing physical claim wins; table-change rolls back fully leaving source seat & session intact.
const tcSrcTbl = randomUUID(), tcDstTbl = randomUUID(), tcSrcGame = randomUUID(), tcDstGame = randomUUID();
const tcSess = randomUUID(), tcMem = randomUUID(), tcKey = randomUUID();
await sql(`
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode)
    VALUES ('${tcSrcTbl}', 973, 31, 9, 'in_use', 'cash'), ('${tcDstTbl}', 973, 32, 9, 'in_use', 'cash');
  INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, status, max_players, current_players)
    VALUES ('${tcSrcGame}', 973, '${tcSrcTbl}', 'nlh', '2/5', 'running', 9, 1),
           ('${tcDstGame}', 973, '${tcDstTbl}', 'nlh', '2/5', 'running', 9, 0);
  INSERT INTO commander_table_sessions(id, venue_id, table_number, seat_number, status, member_id, player_name, time_allocated_minutes, amount_paid)
    VALUES ('${tcSess}', 973, 31, 1, 'active', '${tcMem}', 'Mover', 60, 15);
  INSERT INTO commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id)
    VALUES ('${tcSrcGame}', 1, 'occupied', '${tcMem}', 'Mover', now(), 1000, '${tcSess}');
  INSERT INTO commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at)
    VALUES (973, 31, 1, 'occupied', '${tcMem}', 'Mover', now());
`);

const tcIntent = JSON.stringify({
  source_game_id: tcSrcGame,
  target_game_id: tcDstGame,
  source_seat_number: 1,
  target_seat_number: 2,
});
const tcSql = `SELECT commander_floor_table_change_seat(973, '${tcKey}', '${tcIntent}')`;

const blocker = spawn('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'inherit'] });
const blockerDone = new Promise((resolve, reject) => blocker.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`Blocker exited ${code}`)))));
const ready = createInterface({ input: blocker.stdout })[Symbol.asyncIterator]();
blocker.stdin.write(`BEGIN; INSERT INTO commander_table_seats(venue_id, table_number, seat_number, status, player_name) VALUES (973, 32, 2, 'occupied', 'Rival'); SELECT 'ready';\n`);
assert.equal((await ready.next()).value, 'ready');

const appName = `tc-race-${randomUUID()}`;
const raced = assert.rejects(
  exec('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', tcSql], { env: { ...process.env, PGAPPNAME: appName } }),
  /physical destination seat is no longer open/i,
);
try {
  let blocked = false;
  for (let i = 0; i < 80 && !blocked; i++) {
    blocked = (await sql(`SELECT exists(SELECT FROM pg_stat_activity WHERE application_name = '${appName}' AND wait_event_type = 'Lock')`)) === 't';
  }
  assert.ok(blocked, 'table-change reached the held destination seat claim');
} finally {
  blocker.stdin.end('COMMIT;\n');
  await blockerDone;
}
await raced;

assert.equal(await sql(`SELECT status FROM commander_seats WHERE game_id = '${tcSrcGame}' AND seat_number = 1`), 'occupied');
assert.equal(await sql(`SELECT table_number FROM commander_table_sessions WHERE id = '${tcSess}'`), '31');
assert.equal(await sql(`SELECT player_name FROM commander_table_seats WHERE venue_id = 973 AND table_number = 32 AND seat_number = 2`), 'Rival');
assert.equal(await sql(`SELECT count(*) FROM commander_floor_operation_receipts WHERE request_id = '${tcKey}'`), '0');

console.log('Wave 3 PG17 races passed: concurrent swap idempotency/stale-guard and competing table-change destination rollback.');

// Two dealers closing the last matching tables must release both tables and
// retire their single shared queue once. Hold the first commit so the second
// transaction demonstrably reaches the shared game lock.
const closeVenue = 979;
const closeStaff = randomUUID();
const endingTables = [randomUUID(), randomUUID()];
const endingGames = [randomUUID(), randomUUID()];
await sql(`INSERT INTO commander_staff(id,venue_id,display_name,role,is_active) VALUES ('${closeStaff}',${closeVenue},'Race Dealer','dealer',true)`);
for (const [index, table] of endingTables.entries()) {
  await sql(`
    INSERT INTO commander_tables(id,venue_id,table_number,status,mode,current_game_id,game_type,stakes)
      VALUES ('${table}',${closeVenue},${index+1},'in_use','cash','${endingGames[index]}','nlh','1/2');
    INSERT INTO commander_games(id,venue_id,table_id,status,current_players,game_type,stakes)
      VALUES ('${endingGames[index]}',${closeVenue},'${table}','running',0,'nlh','1/2');
  `);
}
await sql(`INSERT INTO commander_waitlist(venue_id,game_type,stakes,status,position,player_name)
  VALUES (${closeVenue},'nlh','1/2','waiting',1,'Fixture Waiter')`);
const closeQuery = index => `SELECT commander_tablet_end_cash_game(${closeVenue},'${endingTables[index]}',${index+1},'${endingGames[index]}','${closeStaff}','${randomUUID()}')`;
const firstClose = spawn('psql',['-XAtq','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','inherit']});
const firstDone = new Promise((resolve,reject) => firstClose.once('close',code => code === 0 ? resolve() : reject(new Error('First tablet close failed'))));
const resultLines = createInterface({input:firstClose.stdout})[Symbol.asyncIterator]();
firstClose.stdin.write(`BEGIN; ${closeQuery(0)};\n`);
const secondName = `tablet-end-${randomUUID()}`;
let secondClose;
try {
  assert.equal(JSON.parse((await resultLines.next()).value).kept_running,true);
  secondClose = exec('psql',['-XAtq','-v','ON_ERROR_STOP=1','-c',closeQuery(1)],{env:{...process.env,PGAPPNAME:secondName}});
  let locked = false;
  for (let i=0; i<80 && !locked; i++) {
    locked = await sql(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='${secondName}' AND wait_event_type='Lock')`) === 't';
  }
  assert.ok(locked,'second tablet waited for first close');
} finally {
  firstClose.stdin.end('COMMIT;\n');
  await firstDone;
}
const secondResult = JSON.parse((await secondClose).stdout);
assert.equal(secondResult.removed_count,1);
assert.equal(await sql(`SELECT count(*) FROM commander_games WHERE venue_id=${closeVenue} AND status='closed'`),'2');
assert.equal(await sql(`SELECT count(*) FROM commander_tables WHERE venue_id=${closeVenue} AND mode='inactive'`),'2');
assert.equal(await sql(`SELECT status FROM commander_waitlist WHERE venue_id=${closeVenue}`),'removed');
console.log('Concurrent tablet End Game passed: both tables closed and the final queue retired exactly once.');
