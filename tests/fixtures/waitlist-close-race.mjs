import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

assert.match(process.env.PGDATABASE || '', /^floorops[0-9]*$/, 'Use the disposable floorops database');
const exec = promisify(execFile);
const args = ['-XAtq', '-v', 'ON_ERROR_STOP=1'];
const sql = async (query, app = '') => (await exec('psql', [...args, '-c', query], {
  env: { ...process.env, PGAPPNAME: app },
})).stdout.trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1) Signup racing waitlist closure cannot recreate a closed list.
const signer = randomUUID();
await sql(`INSERT INTO commander_staff(id,venue_id,display_name,role,is_active) VALUES('${signer}',974,'Signer','manager',true);
  INSERT INTO commander_venue_settings(venue_id,desk_customization) VALUES(974,'{"gameTypes":["NLH 1/2"]}')`);
const close = spawn('psql', args, { stdio: ['pipe', 'pipe', 'inherit'] });
const finished = new Promise(resolve => close.once('close', resolve));
const output = createInterface({ input: close.stdout })[Symbol.asyncIterator]();
close.stdin.write(`BEGIN; SELECT commander_close_waitlist_interest(974,'NLH','1/2','${signer}','${randomUUID()}',false);\n`);
assert.equal(JSON.parse((await output.next()).value).kept_running, false);
const application = 'concurrent-join-' + randomUUID();
const lateJoin = assert.rejects(sql("INSERT INTO commander_waitlist(venue_id,status,game_type,stakes) VALUES(974,'waiting','NLH','1/2')", application), /This waitlist is closed/);
try {
  let blocked = false;
  for (let i = 0; i < 80 && !blocked; i++) {
    blocked = await sql(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='${application}' AND wait_event_type='Lock')`) === 't';
  }
  assert.ok(blocked, 'late entrant reached the uncommitted close');
} finally {
  close.stdin.end('COMMIT;\n');
  assert.equal(await finished, 0);
}
await lateJoin;
assert.equal(await sql("SELECT count(*) FROM commander_waitlist WHERE venue_id=974 AND status='waiting'"), '0');
console.log('A signup racing closure cannot recreate a closed list.');

// Helper: deterministically prove an RPC acquires commander_venue_settings FOR UPDATE
// BEFORE acquiring commander_tables FOR UPDATE (eliminating AB/BA 40P01 deadlocks
// against commander_waitlist_open_game).
async function assertLocksSettingsBeforeTables({ venue, tableId, rpcSql, label }) {
  const holder = spawn('psql', args, { stdio: ['pipe', 'pipe', 'inherit'] });
  holder.stdin.on('error', () => {});
  const holderDone = new Promise((resolve, reject) =>
    holder.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`${label} holder exited ${code}`))))
  );
  const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
  const racerApp = `r7-lock-order-${randomUUID()}`;
  let racerPromise;
  let primaryError = null;
  try {
    holder.stdin.write(`BEGIN; SELECT venue_id FROM commander_venue_settings WHERE venue_id=${venue} FOR UPDATE;\n`);
    assert.equal((await lines.next()).value, String(venue));

    racerPromise = exec('psql', [...args, '-c', rpcSql], {
      env: { ...process.env, PGAPPNAME: racerApp },
    });

    let blocked = false;
    for (let i = 0; i < 120 && !blocked; i++) {
      blocked = await sql(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='${racerApp}' AND wait_event_type='Lock')`) === 't';
      if (!blocked) await sleep(15);
    }
    assert.ok(blocked, `${label} did not block on commander_venue_settings`);

    // If the RPC had locked commander_tables BEFORE commander_venue_settings (AB/BA),
    // this NOWAIT lock on commander_tables would fail immediately with 55P03.
    holder.stdin.write(`SELECT id FROM commander_tables WHERE id='${tableId}' FOR UPDATE NOWAIT;\n`);
    const nextRow = await lines.next();
    assert.equal(nextRow.value, tableId, `${label} acquired commander_tables before commander_venue_settings`);
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    if (!holder.stdin.destroyed && holder.exitCode === null) {
      holder.stdin.end('COMMIT;\n');
    }
    await holderDone.catch((err) => {
      if (!primaryError) throw err;
    });
  }
  const racerOut = await racerPromise;
  assert.ok(racerOut.stdout.trim().length > 0, `${label} did not return JSON result`);
}

function assertNoDeadlockOrLockTimeout(err, context) {
  const msg = `${err?.stderr || ''} ${err?.message || ''}`;
  assert.doesNotMatch(msg, /40P01|deadlock detected/i, `AB/BA deadlock (40P01) detected during ${context}: ${msg}`);
  assert.doesNotMatch(msg, /55P03|lock timeout/i, `Lock timeout (55P03) detected during ${context}: ${msg}`);
}

// 2) Deterministic lock-order proof + 25 parallel iterations:
//    commander_tablet_end_cash_game (Game B PLO 2/5, Table 50)
//    vs commander_waitlist_open_game (Game A NLH 1/2, Table 50).
const vEnd = 980;
const staffEnd = randomUUID();
const tableEnd = randomUUID();
await sql(`
  INSERT INTO poker_venues(id, commander_enabled) VALUES (${vEnd}, true);
  INSERT INTO commander_staff(id, venue_id, display_name, role, is_active)
    VALUES ('${staffEnd}', ${vEnd}, 'Race Floor Lead', 'manager', true);
  INSERT INTO commander_venue_settings(venue_id, desk_customization, max_tables, default_seats_per_table)
    VALUES (${vEnd}, '{"gameTypes":["PLO 2/5"]}', 50, 9);
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode, table_purpose)
    VALUES ('${tableEnd}', ${vEnd}, 50, 9, 'available', 'inactive', NULL);
`);

async function resetEndRaceState() {
  const gameB = randomUUID();
  await sql(`
    DELETE FROM commander_seats WHERE game_id IN (SELECT id FROM commander_games WHERE venue_id=${vEnd});
    DELETE FROM commander_games WHERE venue_id=${vEnd};
    DELETE FROM commander_waitlist_closed_games WHERE venue_id=${vEnd};
    UPDATE commander_venue_settings
      SET desk_customization='{"gameTypes":["PLO 2/5"]}', updated_at=now()
      WHERE venue_id=${vEnd};
    INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, max_players, current_players, status, started_at)
      VALUES ('${gameB}', ${vEnd}, '${tableEnd}', 'plo', '2/5', 9, 0, 'running', now());
    UPDATE commander_tables
      SET current_game_id='${gameB}', status='in_use', mode='cash', table_purpose='cash_game',
          game_type='plo', stakes='2/5', player_count=0, occupied_seats=0
      WHERE id='${tableEnd}';
  `);
  return gameB;
}

{
  const gameB = await resetEndRaceState();
  await assertLocksSettingsBeforeTables({
    venue: vEnd,
    tableId: tableEnd,
    rpcSql: `SELECT commander_tablet_end_cash_game(${vEnd},'${tableEnd}',50,'${gameB}','${staffEnd}','${randomUUID()}')`,
    label: 'commander_tablet_end_cash_game',
  });
}

const ITERATIONS = 25;
let endRaceBothSucceeded = 0;
let endRaceOpenRejectedBusy = 0;
for (let i = 0; i < ITERATIONS; i++) {
  const gameB = await resetEndRaceState();
  const [endRes, openRes] = await Promise.allSettled([
    sql(`SELECT commander_tablet_end_cash_game(${vEnd},'${tableEnd}',50,'${gameB}','${staffEnd}','${randomUUID()}')`, `end-race-${i}`),
    sql(`SELECT commander_waitlist_open_game(${vEnd},'${randomUUID()}','${staffEnd}','NLH','1/2','NLH 1/2',50,'${randomUUID()}')`, `open-race-end-${i}`),
  ]);
  if (endRes.status === 'rejected') {
    assertNoDeadlockOrLockTimeout(endRes.reason, `tablet_end_cash_game iter ${i}`);
    throw endRes.reason;
  }
  assert.equal(JSON.parse(endRes.value).closed, true);

  if (openRes.status === 'fulfilled') {
    endRaceBothSucceeded += 1;
    assert.ok(JSON.parse(openRes.value).game_id, 'open_game returned game_id');
  } else {
    assertNoDeadlockOrLockTimeout(openRes.reason, `waitlist_open_game vs tablet_end iter ${i}`);
    assert.match(
      `${openRes.reason?.stderr || ''} ${openRes.reason?.message || ''}`,
      /already in use/i,
      `unexpected open_game failure on iter ${i}`
    );
    endRaceOpenRejectedBusy += 1;
  }
}
console.log(`Passed ${ITERATIONS} parallel tablet_end_cash_game vs waitlist_open_game races with 0 deadlocks (bothSucceeded=${endRaceBothSucceeded}, openBusy=${endRaceOpenRejectedBusy}).`);

// 3) Deterministic lock-order proof + 25 parallel iterations:
//    commander_close_waitlist_interest (Game B PLO 2/5 idle waiting game on Table 60)
//    vs commander_waitlist_open_game (Game A NLH 1/2, Table 60).
const vClose = 981;
const staffClose = randomUUID();
const tableClose = randomUUID();
await sql(`
  INSERT INTO poker_venues(id, commander_enabled) VALUES (${vClose}, true);
  INSERT INTO commander_staff(id, venue_id, display_name, role, is_active)
    VALUES ('${staffClose}', ${vClose}, 'Race Desk Lead', 'manager', true);
  INSERT INTO commander_venue_settings(venue_id, desk_customization, max_tables, default_seats_per_table)
    VALUES (${vClose}, '{"gameTypes":["PLO 2/5"]}', 50, 9);
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode, table_purpose)
    VALUES ('${tableClose}', ${vClose}, 60, 9, 'available', 'inactive', NULL);
`);

async function resetCloseRaceState() {
  const gameB = randomUUID();
  await sql(`
    DELETE FROM commander_seats WHERE game_id IN (SELECT id FROM commander_games WHERE venue_id=${vClose});
    DELETE FROM commander_games WHERE venue_id=${vClose};
    DELETE FROM commander_waitlist_closed_games WHERE venue_id=${vClose};
    UPDATE commander_venue_settings
      SET desk_customization='{"gameTypes":["PLO 2/5"]}', updated_at=now()
      WHERE venue_id=${vClose};
    INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, max_players, current_players, status, started_at)
      VALUES ('${gameB}', ${vClose}, '${tableClose}', 'plo', '2/5', 9, 0, 'waiting', NULL);
    UPDATE commander_tables
      SET current_game_id='${gameB}', status='in_use', mode='cash', table_purpose='cash_game',
          game_type='plo', stakes='2/5', player_count=0, occupied_seats=0
      WHERE id='${tableClose}';
  `);
  return gameB;
}

{
  await resetCloseRaceState();
  await assertLocksSettingsBeforeTables({
    venue: vClose,
    tableId: tableClose,
    rpcSql: `SELECT commander_close_waitlist_interest(${vClose},'PLO','2/5','${staffClose}','${randomUUID()}',false)`,
    label: 'commander_close_waitlist_interest',
  });
}

let closeRaceBothSucceeded = 0;
let closeRaceOpenRejectedBusy = 0;
for (let i = 0; i < ITERATIONS; i++) {
  await resetCloseRaceState();
  const [closeRes, openRes] = await Promise.allSettled([
    sql(`SELECT commander_close_waitlist_interest(${vClose},'PLO','2/5','${staffClose}','${randomUUID()}',false)`, `close-race-${i}`),
    sql(`SELECT commander_waitlist_open_game(${vClose},'${randomUUID()}','${staffClose}','NLH','1/2','NLH 1/2',60,'${randomUUID()}')`, `open-race-close-${i}`),
  ]);
  if (closeRes.status === 'rejected') {
    assertNoDeadlockOrLockTimeout(closeRes.reason, `close_waitlist_interest iter ${i}`);
    throw closeRes.reason;
  }
  assert.equal(JSON.parse(closeRes.value).kept_running, false);

  if (openRes.status === 'fulfilled') {
    closeRaceBothSucceeded += 1;
    assert.ok(JSON.parse(openRes.value).game_id, 'open_game returned game_id');
  } else {
    assertNoDeadlockOrLockTimeout(openRes.reason, `waitlist_open_game vs close_waitlist iter ${i}`);
    assert.match(
      `${openRes.reason?.stderr || ''} ${openRes.reason?.message || ''}`,
      /already in use/i,
      `unexpected open_game failure on iter ${i}`
    );
    closeRaceOpenRejectedBusy += 1;
  }
}
console.log(`Passed ${ITERATIONS} parallel close_waitlist_interest vs waitlist_open_game races with 0 deadlocks (bothSucceeded=${closeRaceBothSucceeded}, openBusy=${closeRaceOpenRejectedBusy}).`);
