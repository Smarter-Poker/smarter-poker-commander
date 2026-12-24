/**
 * CASH ROWS WRITTEN IN THE DATABASE CARRY THE MEMBER (2026-12-18)
 *
 * The cage ledger links a cash row to a venue member by the note tag
 * [MEMBER:<uuid>]. The API's writers carry it; four functions that write cash
 * rows inside the database did not, so a member's rebuys, add-ons, converted
 * pre-registrations and promotion payouts fell out of that member's cage
 * history and Title 31 total (class C2 in
 * docs/postmortems/2026-12-17-cashier-repair.md).
 *
 * Migration 20261218024235 gives them one helper, commander_member_cash_tag.
 * A later CREATE OR REPLACE copied from an older body would silently drop it,
 * so this law reads the NEWEST definition of every function in
 * supabase/migrations that inserts a cash row:
 *
 *  - each of the four must call the helper, with the tag first on tournament
 *    notes (readers anchor on the closing "(ID: <entry>)") and last on the
 *    promotion note (readers classify by the "[PROMO PAYOUT]" prefix);
 *  - no function may build a [MEMBER: tag itself;
 *  - a function first defined on or after 2026-12-18 that inserts a cash row
 *    must call the helper or be listed below with a reason.
 *
 * Real PostgreSQL proof: scripts/ci/test-cash-rows-carry-member.sh and the
 * promotion proof in scripts/ci/test-comps-and-promotions.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const HELPER = 'commander_member_cash_tag';
const TAGGED = [
  'commander_txn_tournament_rebuy',
  'commander_txn_tournament_addon',
  'commander_convert_tournament_preregistration',
  'fn_commander_promo_payout_atomic',
];
// Functions defined on or after 2026-12-18 that write a cash row with no
// member to tag. Each needs a reason. Empty today.
const NO_MEMBER_BY_DESIGN = {};
const CUTOVER = '20261218';

function functionBodies() {
  const latest = new Map();
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\3\$/gi;
  for (const file of files) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    for (const m of sql.matchAll(re)) {
      const name = m[1].toLowerCase();
      const prior = latest.get(name);
      latest.set(name, { file, body: m[4], firstFile: prior ? prior.firstFile : file });
    }
  }
  return latest;
}

const bodies = functionBodies();
const insertsCash = (body) => /insert\s+into\s+(?:public\.)?commander_cash_transactions/i.test(body);

describe('cash rows written in the database carry the member', () => {
  it('the helper exists and only it builds the tag', () => {
    expect(bodies.has(HELPER)).toBe(true);
    for (const [name, { body, file }] of bodies) {
      if (name === HELPER || file < CUTOVER) continue;
      // The member merge rewrites an EXISTING tag from the merged member to the
      // kept one (`replace(notes, '[MEMBER:<source>]', '[MEMBER:<target>]')`):
      // it moves a tag, it never decides one. Its other tag text is checked by
      // the test below.
      if (name === 'commander_merge_duplicate_members') continue;
      expect(`${name} in ${file}: ${/'\[MEMBER:/i.test(body)}`).toBe(`${name} in ${file}: false`);
    }
  });

  it.each(TAGGED)('%s: its newest definition calls the helper', (name) => {
    const fn = bodies.get(name);
    expect(fn, name).toBeTruthy();
    expect(insertsCash(fn.body)).toBe(true);
    expect(fn.body).toContain(HELPER);
  });

  it('tournament notes put the tag first; the promotion note keeps its prefix and puts the tag last', () => {
    for (const name of ['commander_txn_tournament_rebuy', 'commander_txn_tournament_addon']) {
      expect(bodies.get(name).body).toMatch(/THEN v_member_tag \|\| ' ' ELSE '' END \|\| 'Tournament (?:Rebuy|Add-on): '/);
    }
    expect(bodies.get('commander_convert_tournament_preregistration').body)
      .toMatch(/commander_member_cash_tag\([^)]*\),''\) \|\| ' ',''\)\s*\|\| 'Tournament: '/);
    expect(bodies.get('fn_commander_promo_payout_atomic').body)
      .toMatch(/left\('\[PROMO PAYOUT\] ' \|\| v_cage_label, 500 - CASE WHEN v_member_tag <> '' THEN length\(v_member_tag\) \+ 1 ELSE 0 END\) \|\| CASE WHEN v_member_tag <> '' THEN ' ' \|\| v_member_tag ELSE '' END/);
  });

  it('a new cash-writing function calls the helper or says why not', () => {
    const missing = [];
    for (const [name, { body, firstFile }] of bodies) {
      if (firstFile < CUTOVER || !insertsCash(body)) continue;
      if (!body.includes(HELPER) && !NO_MEMBER_BY_DESIGN[name]) missing.push(`${name} (${firstFile})`);
    }
    expect(missing).toEqual([]);
  });

  it('the member merge only rewrites existing tags, from source to target, in its own venue', () => {
    const fn = bodies.get('commander_merge_duplicate_members');
    expect(fn).toBeTruthy();
    const builds = fn.body.match(/'\[MEMBER:'[^;]*/g) || [];
    expect(builds.length).toBeGreaterThan(0);
    for (const b of builds) expect(b).toMatch(/p_source_id::text|p_target_id::text/);
    expect(fn.body).toMatch(/update public\.commander_cash_transactions\s+set notes = replace\(notes, '\[MEMBER:' \|\| p_source_id::text \|\| '\]', '\[MEMBER:' \|\| p_target_id::text \|\| '\]'\)\s+where venue_id = p_venue_id/);
  });
});
