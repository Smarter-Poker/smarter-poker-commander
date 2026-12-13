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
