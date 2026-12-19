/**
 * A STALE WRITE IS ANSWERED ONCE (2026-12-18)
 *
 * commander_record_clock_correction refused a stale clock change with SQLSTATE
 * 40001. PostgREST 14 reruns a request that ends in 40001 with no limit, so the
 * refusal never reached the floor. On 2026-12-18 one such refusal was rerun
 * about once a second all day: 85,553 log lines across nine connections.
 *
 * Club Arena had banned this code in October, but its guard reads only its own
 * migrations. This law covers the migrations and routes in this repo. The
 * shared database refuses it as well, whichever repo it comes from.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isStaleWrite } from '../../src/lib/commander/dbErrors';

const ROOT = join(__dirname, '..', '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const RAISES = /ERRCODE\s*=\s*'(?:40001|serialization_failure)'|RAISE\s+(?:EXCEPTION\s+)?(?:SQLSTATE\s+'40001'|serialization_failure)/i;

// Installed before the rule. The database now holds their PT409 versions.
const INSTALLED_BEFORE_THE_RULE = [
  '20261210155200_commander_open_day_uses_atomic_desk_owner.sql',
  '20261210234000_commander_tournament_schedule.sql',
  '20261211012500_commander_merge_day2_stacks.sql',
  '20261211013000_commander_record_clock_correction.sql',
  '20261211023500_commander_commit_day2_seating.sql',
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(js|jsx|mjs|ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('a stale write is answered once', () => {
  it('recognises the conflict code the database answers with', () => {
    expect(isStaleWrite({ code: 'PT409' })).toBe(true);
    expect(isStaleWrite({ code: '40001' })).toBe(true);
    for (const error of [null, undefined, {}, { code: '23505' }, { code: 'P0001' }]) {
      expect(isStaleWrite(error)).toBe(false);
    }
  });

  it('no new migration raises 40001', () => {
    const raising = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && RAISES.test(readFileSync(join(MIGRATIONS, f), 'utf8')))
      .sort();
    expect(raising).toEqual(INSTALLED_BEFORE_THE_RULE);
  });

  it('catches every way of writing it', () => {
    for (const sql of [
      "RAISE EXCEPTION 'x' USING ERRCODE = '40001';",
      "RAISE EXCEPTION 'x' USING ERRCODE='serialization_failure';",
      "RAISE SQLSTATE '40001';",
      'RAISE serialization_failure;',
    ]) expect(RAISES.test(sql), sql).toBe(true);
    expect(RAISES.test("RAISE EXCEPTION 'x' USING ERRCODE = 'PT409';")).toBe(false);
  });

  it('routes ask isStaleWrite instead of comparing the code themselves', () => {
    const offenders = [...walk(join(ROOT, 'pages')), ...walk(join(ROOT, 'src'))]
      .filter((path) => /[=!]==?\s*['"]40001['"]/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });

  it('every route that calls a compare-and-set function handles the refusal', () => {
    const rpcs = /rpc\(\s*'(?:commander_record_clock_correction|commander_merge_day2_stacks|commander_commit_day2_seating|commander_reschedule_tournaments)'/;
    const callers = walk(join(ROOT, 'pages')).filter((p) => rpcs.test(readFileSync(p, 'utf8')));
    expect(callers.length).toBeGreaterThanOrEqual(6);
    for (const path of callers) {
      expect(readFileSync(path, 'utf8'), relative(ROOT, path)).toContain('isStaleWrite(');
    }
  });
});
