import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function qualifyMemberVisits(sql, member) {
  await sql('alter table commander_members add column if not exists total_visits integer, add column if not exists last_visit timestamptz, add column if not exists updated_at timestamptz');
  await sql(await readFile(new URL('../../supabase/migrations/20261213093001_commander_record_member_visit.sql', import.meta.url), 'utf8'));
  const call = (date, self = false, venue = 1) =>
    `select public.commander_record_member_visit(${venue}, '${member}', '${date}', ${self})`;
  const at = '2026-01-10T12:00Z', earlier = '2026-01-10T11:00Z', tomorrow = '2026-01-11T12:00Z';
  const visits = await Promise.all([sql(call(at)), sql(call(earlier))]);
  assert.deepEqual(visits.map(v => JSON.parse(v).total_visits).sort(), [1, 2]);
  assert.equal(await sql(`select last_visit = '${at}' from commander_members where id = '${member}'`), 't');
  const kiosk = await Promise.all([sql(call(tomorrow, true)), sql(call(tomorrow, true))]);
  assert.deepEqual(kiosk.map(v => JSON.parse(v).recorded).sort(), [false, true]);
  await assert.rejects(sql(call(at, false, 2)), /Member not found/);
  await assert.rejects(sql('set role authenticated; ' + call(at)), /permission denied/);
  assert.equal(await sql(`select total_visits from commander_members where id = '${member}'`), '3');
  console.log('Concurrent visits, timestamp order, self-check-in window, venue scope and execute privileges passed.');
}
