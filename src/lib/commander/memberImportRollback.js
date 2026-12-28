/**
 * Member Import undo rules (2026-12-28, wave 2).
 *
 * An import can be undone only for members it created that nothing has
 * touched since. "Touched" is decided from real records, not from a guess:
 * every table that carries a member_id is checked, and the only rows allowed
 * are the ones the import itself wrote (its opening-comp ledger rows and its
 * starting reward points). tests/unit/memberImportWave2.law.test.js fails when
 * a new member_id table appears in the schema manifest and is not listed here,
 * so a new kind of member activity cannot be undone away silently.
 */

/** Tables whose rows mean the member has been used since the import. */
export const IMPORT_ROLLBACK_ACTIVITY_TABLES = Object.freeze([
  'commander_abandoned_chip_bags',
  'commander_activity_log',
  'commander_card_time_receipts',
  'commander_checkins',
  'commander_chip_runner_tickets',
  'commander_counterfeit_alerts',
  'commander_dinner_preorders',
  'commander_financial_holds',
  'commander_fincen_sar_cases',
  'commander_front_money_accounts',
  'commander_front_money_ledger',
  'commander_game_interest_commitments',
  'commander_guest_pass_uses',
  'commander_host_alerts',
  'commander_leaderboard_entries',
  'commander_league_adjustments',
  'commander_league_event_results',
  'commander_league_memberships',
  'commander_league_standings',
  'commander_member_events',
  'commander_member_invites',
  'commander_member_message_log',
  'commander_membership_holds',
  'commander_membership_promo_redemptions',
  'commander_must_move_queue',
  'commander_physical_safe_lockers',
  'commander_player_boxes',
  'commander_player_reputation',
  'commander_rathole_locks',
  'commander_reward_redemptions',
  'commander_reward_season_archives',
  'commander_reward_seat_intervals',
  'commander_reward_tier_events',
  'commander_safe_locker_access_log',
  'commander_unclaimed_prize_escrow',
  'commander_satellite_tickets',
  'commander_self_exclusions',
  'commander_spending_limits',
  'commander_staff',
  'commander_table_absent_timers',
  'commander_table_seats',
  'commander_table_sessions',
  'commander_table_transfer_requests',
  'commander_tax_events',
  'commander_time_purchases',
  'commander_wallet_pass_registrations',
  'commander_tournament_express_reservations',
]);

/**
 * member_id tables where some rows are written by the import itself; any
 * other row in them is activity.
 */
export const IMPORT_ROLLBACK_OWN_ROWS = Object.freeze({
  commander_member_comp_log: { column: 'comp_category', value: 'csv_import_opening_balance' },
  commander_reward_point_adjustments: { column: 'source', value: 'csv_import' },
});

/** How long after an import its members can still be undone. */
export const IMPORT_ROLLBACK_WINDOW_HOURS = 72;

/** A member row edited more than this long after it was created was changed by staff. */
export const IMPORT_EDIT_GRACE_MS = 2 * 60 * 1000;

/**
 * Decide, from a member row alone, whether undo may even be considered.
 * Returns null when eligible, otherwise a Title Case reason.
 */
export function memberRowBlocksRollback(member) {
  if (!member) return 'Member No Longer Exists';
  const status = String(member.membership_status || '').toLowerCase();
  if (status === 'banned' || status === 'self_excluded') {
    return 'Kept For Compliance: Banned Or Self-Excluded Records Are Never Removed';
  }
  if (member.user_id) return 'Kept: Linked To A Smarter.Poker Account';
  const created = Date.parse(String(member.created_at || ''));
  const updated = Date.parse(String(member.updated_at || ''));
  if (Number.isFinite(created) && Number.isFinite(updated) && updated - created > IMPORT_EDIT_GRACE_MS) {
    return 'Kept: Edited By Staff After The Import';
  }
  return null;
}

/** Group commander_system_log import rows into one entry per import session. */
export function groupImportHistory(logRows, rollbackRows = []) {
  const rolledBack = new Map();
  for (const r of rollbackRows) {
    const sid = r?.details?.import_session_id;
    if (sid) rolledBack.set(sid, r.details);
  }
  const groups = new Map();
  for (const row of logRows) {
    const d = row?.details || {};
    const sid = d.import_session_id || (typeof d.idempotency_key === 'string' ? d.idempotency_key.replace(/-chunk-\d+$/, '') : null) || `log-${row.id}`;
    const data = d.response_data || {};
    const g = groups.get(sid) || {
      import_session_id: sid,
      file_label: d.file_label || null,
      training_batch: d.training_batch || null,
      performed_by_name: row.performed_by_name || null,
      started_at: row.created_at,
      finished_at: row.created_at,
      imported: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      created_count: 0,
      chunks: 0,
    };
    g.chunks += 1;
    g.imported += Number(data.imported || 0);
    g.updated += Number(data.updated || 0);
    g.skipped += Number(data.skipped || 0);
    g.failed += Number(data.failed || 0);
    g.created_count += Array.isArray(data.created_member_ids) ? data.created_member_ids.length : 0;
    if (String(row.created_at) < String(g.started_at)) g.started_at = row.created_at;
    if (String(row.created_at) > String(g.finished_at)) g.finished_at = row.created_at;
    groups.set(sid, g);
  }
  const now = Date.now();
  return [...groups.values()]
    .map((g) => {
      const rb = rolledBack.get(g.import_session_id);
      const ageHours = (now - Date.parse(String(g.finished_at))) / 3600000;
      return {
        ...g,
        rolled_back: Boolean(rb),
        removed_count: rb ? Number(rb.removed_count || 0) : 0,
        can_undo: !rb && g.created_count > 0 && Number.isFinite(ageHours) && ageHours <= IMPORT_ROLLBACK_WINDOW_HOURS,
      };
    })
    .sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at)));
}
