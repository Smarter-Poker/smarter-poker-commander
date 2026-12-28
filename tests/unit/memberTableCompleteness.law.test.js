/**
 * Permanent CI Law: Every `commander_*` table in `commander-schema-manifest.json`
 * carrying a `member_id` column MUST be explicitly handled (or explicitly exempted
 * with documented justification) in BOTH:
 *   1. `commander_merge_duplicate_members` (prevents ON DELETE CASCADE data loss
 *      and 23505 unique collisions when merging duplicate member cards).
 *   2. `pages/api/compliance/lawful-erasure.js` (prevents orphaned PII surviving
 *      a CCPA/GDPR lawful-erasure tombstone).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, 'scripts/ci/commander-schema-manifest.json');
const MERGE_MIGRATION_PATH = path.join(
  ROOT,
  'supabase/migrations/20261215001618_commander_rewards_phase6c_lifecycle_commerce_and_merge.sql'
);
const ERASURE_PATH = path.join(ROOT, 'pages/api/compliance/lawful-erasure.js');

// Append-only event stream and ephemeral game-starter interest commitments
// intentionally preserved without historical merge migration mutation (no FK cascade)
const MERGE_EXEMPT_TABLES = new Set([
  'commander_member_events',
  'commander_game_interest_commitments',
  'commander_wallet_pass_registrations',
  'commander_fincen_sar_cases',
  'commander_physical_safe_lockers',
  'commander_safe_locker_access_log',
  'commander_abandoned_chip_bags',
  'commander_counterfeit_alerts',
  'commander_rathole_locks',
  'commander_table_absent_timers',
  'commander_dinner_preorders',
  'commander_financial_holds',
  'commander_tax_events',
  'commander_must_move_queue',
  'commander_table_transfer_requests',
  'commander_tournament_express_reservations',
  'commander_chip_runner_tickets',
  'commander_front_money_accounts',
  'commander_front_money_ledger',
  'commander_unclaimed_prize_escrow',
]);

// Non-PII operational, financial, or statutory compliance tables intentionally
// retained by member_id reference (without personal identifiers) after lawful erasure.
const ERASURE_EXEMPT_NON_PII_TABLES = new Set([
  'commander_activity_log',
  'commander_card_time_receipts',
  'commander_checkins',
  'commander_counterfeit_alerts',
  'commander_fincen_sar_cases',
  'commander_leaderboard_entries',
  'commander_league_adjustments',
  'commander_league_event_results',
  'commander_league_memberships',
  'commander_league_standings',
  'commander_member_comp_log',
  'commander_member_events',
  'commander_membership_promo_redemptions',
  'commander_player_boxes',
  'commander_player_reputation',
  'commander_reward_point_adjustments',
  'commander_reward_redemptions',
  'commander_reward_season_archives',
  'commander_reward_seat_intervals',
  'commander_reward_tier_events',
  'commander_safe_locker_access_log',
  'commander_satellite_tickets',
  'commander_self_exclusions',
  'commander_spending_limits',
  'commander_staff',
  'commander_table_seats',
  'commander_table_sessions',
  'commander_time_purchases',
  'commander_financial_holds',
  'commander_tax_events',
]);

describe('Member-linked table completeness law (merge & lawful erasure)', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const memberLinkedTables = Object.entries(manifest.tables)
    .filter(([name, cols]) => (
      name.startsWith('commander_')
      && name !== 'commander_members'
      && cols
      && Object.prototype.hasOwnProperty.call(cols, 'member_id')
    ))
    .map(([name]) => name)
    .sort();

  it('every commander_* table with member_id is handled in commander_merge_duplicate_members or explicitly exempted', () => {
    const sql = fs.readFileSync(MERGE_MIGRATION_PATH, 'utf8');
    const fnStart = sql.indexOf('create or replace function public.commander_merge_duplicate_members(');
    expect(fnStart).toBeGreaterThan(-1);
    const mergeBody = sql.slice(fnStart);

    const missing = memberLinkedTables.filter(
      (t) => !MERGE_EXEMPT_TABLES.has(t) && !mergeBody.includes(`public.${t}`)
    );
    expect(missing).toEqual([]);
  });

  it('every commander_* table with member_id is either redacted in lawful-erasure.js or explicitly classified as non-PII', () => {
    const src = fs.readFileSync(ERASURE_PATH, 'utf8');
    const missing = memberLinkedTables.filter(
      (t) => !ERASURE_EXEMPT_NON_PII_TABLES.has(t) && !src.includes(`'${t}'`)
    );
    expect(missing).toEqual([]);
  });
});
