#!/usr/bin/env node
// Print a read-only PostgreSQL qualification query for the exact maintained
// constraint expression. No account, venue, table or financial row is written.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const migration = readFileSync(new URL('../../supabase/migrations/20261210155300_commander_room_open_requires_recorded_opening.sql', import.meta.url), 'utf8');
const predicate = migration.match(/\bCHECK\s*\(([\s\S]+)\) NOT VALID;/)?.[1];
if (!predicate) throw new Error('Recorded room opening constraint was not found');
const record = { business_date: '2026-12-10', opened_at: '2026-12-10T08:00:00-06:00', opening_bank: 0 };
export const fixtures = [
  ['closed without record', false, {}, true],
  ['unknown room state without record', null, {}, true],
  ['legacy open alias without record', null, { tc_config: { room_status: 'OPEN' } }, false],
  ['legacy closed alias without record', null, { tc_config: { room_status: 'closed' } }, true],
  ['explicit close overrides stale alias', false, { tc_config: { room_status: 'open' } }, true],
  ['legacy open alias with record', null, { tc_config: { room_status: 'open', last_open_day: record } }, true],
  ['open without record', true, {}, false],
  ['valid zero opening bank', true, { tc_config: { last_open_day: record } }, true],
  ...[
    ['positive bank', { opening_bank: 5250.75 }, true],
    ['negative bank', { opening_bank: -1 }, false],
    ['string bank', { opening_bank: '0' }, false],
    ['null bank', { opening_bank: null }, false],
    ['missing bank', { opening_bank: undefined }, false],
    ['invalid business day', { business_date: '2026-02-30' }, false],
    ['ambiguous business day', { business_date: '12/10/2026' }, false],
    ['missing time zone', { opened_at: '2026-12-10T08:00:00' }, false],
    ['invalid timestamp', { opened_at: '2026-02-30T08:00:00Z' }, false],
    ['UTC timestamp', { opened_at: '2026-12-10T14:00:00.000Z' }, true],
  ].map(([name, changes, expected]) => [name, true, { tc_config: { last_open_day: { ...record, ...changes } } }, expected]),
  ['array record', true, { tc_config: { last_open_day: [] } }, false],
  ['null desk', true, null, false],
];
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const values = fixtures.map(([name, open, desk, expected]) => `(${literal(name)},${open === null ? 'NULL' : open},${literal(JSON.stringify(desk))}::jsonb,${expected})`).join(',\n');
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(`BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH fixtures(name,room_open,desk_customization,expected) AS (VALUES
${values}
), evaluated AS (SELECT name,expected,(${predicate}) AS actual FROM fixtures)
SELECT jsonb_build_object('observed_at',clock_timestamp(),'read_only',current_setting('transaction_read_only')='on',
  'cases',count(*),'all_passed',bool_and(actual IS NOT DISTINCT FROM expected),
  'failures',coalesce(jsonb_agg(to_jsonb(e)) FILTER(WHERE actual IS DISTINCT FROM expected),'[]'::jsonb)) AS evidence
FROM evaluated e;
COMMIT;
`);
