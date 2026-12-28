/**
 * Every place that points at a venue member record (commander_members.id),
 * so a merge of two member records moves all of them (2026-12-18).
 *
 * WHY: a merge that misses one reference either loses that history (ON DELETE
 * CASCADE), orphans it (ON DELETE SET NULL, or no foreign key at all), or
 * leaves it on a record that no longer exists. This list is the inventory the
 * read-only merge plan (pages/api/members/merge-plan.js) counts, and the
 * checklist a merge function must cover. tests/unit/memberMergeInventory.test.js
 * fails when a migration adds a column that references commander_members(id),
 * or a *member_id / *member_ids column, that is not listed here, and when the
 * `in_merge_function` flag disagrees with the newest
 * commander_merge_duplicate_members definition in supabase/migrations.
 *
 * kind
 *   column       uuid column holding the member id
 *   player_id    player_id column that holds the member id when the member has
 *                no linked Smarter.Poker account (the code writes
 *                `player_id: userId || member.id`)
 *   player_key   text key 'm:<member uuid>'
 *   uuid_array   uuid[] containing the member id
 *   jsonb_key    metadata->>'member_id'
 *   note_tag     '[MEMBER:<member uuid>]' inside a text notes column
 *   self         a column on commander_members pointing at another member
 *
 * venue_column  the venue column to scope by, or null when the table has none
 *               (the member uuid is unique across venues, so the count is
 *               still exact); 'tournament' scopes through
 *               commander_tournaments.venue_id.
 *
 * on_collision  what a merge must do when the kept member already has a row
 *               under the same unique key: 'move' (no unique key involving the
 *               member), 'drop_merged' (keep the kept member's row),
 *               'sum_into_kept' (add the merged row's amounts, then drop it),
 *               'refuse' (the merge must stop and a person must decide).
 */

import { LIVE_IDENTITY_STATUSES } from './liveEntryIdentity';
import { memberTagFor } from './cashMemberTag';

export const MEMBER_REFERENCE_INVENTORY = Object.freeze([
  // Comps, rewards and loyalty
  { table: 'commander_member_comp_log', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Comp History', on_collision: 'move', in_merge_function: true },
  { table: 'commander_comp_balances', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Comp Balance', on_collision: 'sum_into_kept', in_merge_function: true },
  { table: 'commander_reward_point_adjustments', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reward Point Adjustments', on_collision: 'move', in_merge_function: true },
  { table: 'commander_reward_tier_events', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reward Tier Events', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_reward_redemptions', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reward Redemptions', on_collision: 'move', in_merge_function: true },
  { table: 'commander_reward_season_archives', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reward Season Archives', on_collision: 'sum_into_kept', in_merge_function: true },
  { table: 'commander_reward_seat_intervals', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reward Seat Time', on_collision: 'move', in_merge_function: true },
  { table: 'commander_member_events', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Member Event Stream', on_collision: 'move', in_merge_function: false },

  // Membership and invites
  { table: 'commander_member_invites', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Member Invites', on_collision: 'move', in_merge_function: true },
  { table: 'commander_membership_holds', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Membership Holds', on_collision: 'move', in_merge_function: true },
  { table: 'commander_membership_promo_redemptions', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Membership Promo Redemptions', on_collision: 'move', in_merge_function: true },
  { table: 'commander_guest_pass_uses', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Guest Pass Uses', on_collision: 'move', in_merge_function: true },
  { table: 'commander_membership_gift_passes', column: 'purchaser_member_id', kind: 'column', venue_column: 'venue_id', label: 'Gift Passes Bought', on_collision: 'move', in_merge_function: true },
  { table: 'commander_membership_gift_passes', column: 'redeemed_by_member_id', kind: 'column', venue_column: 'venue_id', label: 'Gift Passes Redeemed', on_collision: 'move', in_merge_function: true },
  { table: 'commander_cashier_memberships', column: 'member_id', kind: 'column', venue_column: null, label: 'Membership Sales', on_collision: 'move', in_merge_function: true },
  { table: 'commander_members', column: 'referred_by_member_id', kind: 'self', venue_column: 'venue_id', label: 'Members Referred', on_collision: 'move', in_merge_function: true },
  { table: 'commander_members', column: 'household_primary_member_id', kind: 'self', venue_column: 'venue_id', label: 'Household Members', on_collision: 'move', in_merge_function: true },

  // Floor, host and messages
  { table: 'commander_host_alerts', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Host Alerts', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_member_message_log', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Member Messages', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_club_announcements', column: 'target_member_ids', kind: 'uuid_array', venue_column: 'venue_id', label: 'Targeted Announcements', on_collision: 'move', in_merge_function: true },
  { table: 'commander_table_sessions', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Table Sessions', on_collision: 'refuse', in_merge_function: true },
  { table: 'commander_table_seats', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Table Seats', on_collision: 'move', in_merge_function: true },
  { table: 'commander_checkins', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Check-Ins', on_collision: 'move', in_merge_function: true },
  { table: 'commander_staff', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Staff Link', on_collision: 'move', in_merge_function: true },
  { table: 'commander_activity_log', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Activity Log', on_collision: 'move', in_merge_function: true },
  { table: 'commander_player_reputation', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Reputation Notes', on_collision: 'move', in_merge_function: true },
  { table: 'commander_player_reputation', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Reputation Notes (Player)', on_collision: 'move', in_merge_function: true },
  { table: 'commander_incidents', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Incident Reports', on_collision: 'move', in_merge_function: true },
  { table: 'commander_notifications', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Win-Back Notifications', on_collision: 'move', in_merge_function: true },
  { table: 'commander_player_stats', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Player Stats', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_player_preferences', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Player Preferences', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_game_interest_commitments', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Game Interest Commitments', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_wallet_pass_registrations', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Mobile Wallet Pass Registrations', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_fincen_sar_cases', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'FinCEN SAR Statutory Records', on_collision: 'move', in_merge_function: false },
  { table: 'commander_physical_safe_lockers', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Physical Safe-Deposit Lockers', on_collision: 'move', in_merge_function: false },
  { table: 'commander_safe_locker_access_log', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Safe-Deposit Locker Access Log', on_collision: 'move', in_merge_function: false },
  { table: 'commander_abandoned_chip_bags', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Abandoned Chip Custody Bags', on_collision: 'move', in_merge_function: false },
  { table: 'commander_counterfeit_alerts', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Counterfeit Currency Alerts', on_collision: 'move', in_merge_function: false },
  { table: 'commander_rathole_locks', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Cash Rathole Re-Entry Locks', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_table_absent_timers', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Table Absent & Third-Man-Walking Timers', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_tournament_staking_splits', column: 'seller_member_id', kind: 'column', venue_column: 'venue_id', label: 'Tournament Action Sold', on_collision: 'move', in_merge_function: false },
  { table: 'commander_tournament_staking_splits', column: 'backer_member_id', kind: 'column', venue_column: 'venue_id', label: 'Tournament Action Backed', on_collision: 'move', in_merge_function: false },
  { table: 'commander_dinner_preorders', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Tournament Dinner Pre-Orders', on_collision: 'move', in_merge_function: false },
  { table: 'commander_financial_holds', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Cashier Financial Holds', on_collision: 'move', in_merge_function: false },
  { table: 'commander_tax_events', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Statutory Tax Events (W-2G)', on_collision: 'move', in_merge_function: false },
  { table: 'commander_must_move_queue', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Must-Move Balancing Queue', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_table_transfer_requests', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Table Transfer Queue', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_tournament_express_reservations', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Tournament Express Pay Reservations', on_collision: 'drop_merged', in_merge_function: false },
  { table: 'commander_chip_runner_tickets', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Chip Runner Custody Tickets', on_collision: 'move', in_merge_function: false },
  { table: 'commander_front_money_accounts', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Front-Money Accounts', on_collision: 'refuse', in_merge_function: false },
  { table: 'commander_front_money_ledger', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Front-Money Ledger Entries', on_collision: 'move', in_merge_function: false },
  { table: 'commander_unclaimed_prize_escrow', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Unclaimed Prize Escrow', on_collision: 'move', in_merge_function: false },

  // Cage and money
  { table: 'commander_cash_transactions', column: 'notes', kind: 'note_tag', venue_column: 'venue_id', label: 'Cage Transactions', on_collision: 'move', in_merge_function: true },
  { table: 'commander_card_time_receipts', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Card Time Receipts', on_collision: 'move', in_merge_function: true },
  { table: 'commander_time_purchases', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Time Purchases', on_collision: 'move', in_merge_function: true },
  { table: 'commander_player_boxes', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Player Safe Boxes', on_collision: 'move', in_merge_function: true },
  { table: 'commander_satellite_tickets', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Satellite Tickets', on_collision: 'move', in_merge_function: true },

  // Responsible gaming
  { table: 'commander_self_exclusions', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'Self-Exclusions', on_collision: 'move', in_merge_function: true },
  { table: 'commander_self_exclusions', column: 'player_id', kind: 'player_id', venue_column: 'venue_id', label: 'Self-Exclusions (Player)', on_collision: 'move', in_merge_function: true },
  { table: 'commander_spending_limits', column: 'member_id', kind: 'column', venue_column: null, label: 'Spending Limits', on_collision: 'move', in_merge_function: true },
  { table: 'commander_spending_limits', column: 'player_id', kind: 'player_id', venue_column: null, label: 'Spending Limits (Player)', on_collision: 'move', in_merge_function: true },
  { table: 'commander_sister_exclusion_hashes', column: 'member_id', kind: 'column', venue_column: 'source_venue_id', label: 'Sister Club Exclusions', on_collision: 'move', in_merge_function: true },

  // Tournaments, leagues and boards
  { table: 'commander_tournament_entries', column: 'metadata', kind: 'jsonb_key', venue_column: 'tournament', label: 'Tournament Entries (Member Card)', on_collision: 'refuse', in_merge_function: true },
  // An entry on a linked account follows the account, which the kept member
  // takes over; the merge checks it for the same-event refusal (2026-12-18).
  { table: 'commander_tournament_entries', column: 'player_id', kind: 'player_id', venue_column: 'tournament', label: 'Tournament Entries (Player)', on_collision: 'refuse', in_merge_function: true },
  { table: 'commander_freeroll_qualifications', column: 'player_id', kind: 'player_id', venue_column: null, label: 'Freeroll Qualifications', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_leaderboard_entries', column: 'member_id', kind: 'column', venue_column: null, label: 'Leaderboard Entries', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_leaderboard_entries', column: 'player_id', kind: 'player_id', venue_column: null, label: 'Leaderboard Entries (Player)', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_leaderboard_entries', column: 'player_key', kind: 'player_key', venue_column: null, label: 'Leaderboard Entries (Key)', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_standings', column: 'member_id', kind: 'column', venue_column: null, label: 'League Standings', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_standings', column: 'player_key', kind: 'player_key', venue_column: null, label: 'League Standings (Key)', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_event_results', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'League Event Results', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_event_results', column: 'player_key', kind: 'player_key', venue_column: 'venue_id', label: 'League Event Results (Key)', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_memberships', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'League Memberships', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_memberships', column: 'player_key', kind: 'player_key', venue_column: 'venue_id', label: 'League Memberships (Key)', on_collision: 'drop_merged', in_merge_function: true },
  { table: 'commander_league_adjustments', column: 'member_id', kind: 'column', venue_column: 'venue_id', label: 'League Adjustments', on_collision: 'move', in_merge_function: true },
  { table: 'commander_league_adjustments', column: 'player_key', kind: 'player_key', venue_column: 'venue_id', label: 'League Adjustments (Key)', on_collision: 'move', in_merge_function: true },
]);

/**
 * Columns a migration or the schema manifest names like a member reference
 * that are NOT one, each with its reason. The inventory test reads this.
 */
export const NOT_MEMBER_REFERENCES = Object.freeze({
  'commander_members.cashier_membership_revision': 'Idempotency Revision Of The Last Membership Sale, Not A Member ID',
  'commander_waitlist_group_members.player_id': 'Smarter.Poker Account Of A Group Member, Not A Venue Member ID',
});

/** Who must stop a merge, checked by the plan and by the merge function. */
export const MERGE_REFUSALS = Object.freeze({
  SAME_MEMBER: 'Cannot Merge A Member Record Into Itself',
  NOT_IN_VENUE: 'Both Members Must Belong To This Club',
  ERASED: 'Lawfully Erased Member Records Cannot Be Merged',
  DIFFERENT_ACCOUNTS: 'Both Members Are Linked To Different Smarter.Poker Accounts. Unlink One Before Merging.',
  BOTH_SEATED: 'Both Members Have Active Table Sessions. Close One Session Before Merging.',
  BOTH_IN_SAME_LIVE_TOURNAMENT: 'Both Members Are Entered In The Same Live Tournament. Settle One Entry Before Merging.',
});

export const ACTIVE_TABLE_SESSION_STATUSES = Object.freeze(['active', 'paused', 'meal_break']);
// The live statuses of uq_commander_entries_live_member / _player: one
// source, so the plan's refusal and the database index cannot disagree.
export const LIVE_TOURNAMENT_ENTRY_STATUSES = LIVE_IDENTITY_STATUSES;

/** The key a reference is stored under for one member. */
export function referenceValue(entry, memberId) {
  const id = String(memberId);
  if (entry.kind === 'player_key') return `m:${id}`;
  // The read-side builder: a search for the tag, never a note (cashMemberTag law).
  if (entry.kind === 'note_tag') return memberTagFor(id);
  return id;
}

/**
 * Apply the member filter of one inventory entry to a PostgREST query builder.
 * The builder must already select from entry.table.
 */
export function applyReferenceFilter(query, entry, memberId) {
  const value = referenceValue(entry, memberId);
  switch (entry.kind) {
    case 'uuid_array':
      return query.contains(entry.column, [value]);
    case 'jsonb_key':
      return query.eq(`${entry.column}->>member_id`, value);
    case 'note_tag':
      return query.like(entry.column, `%${value}%`);
    default:
      return query.eq(entry.column, value);
  }
}

/** Unique "table.column" keys of the inventory. */
export function inventoryKeys() {
  return MEMBER_REFERENCE_INVENTORY.map((e) => `${e.table}.${e.column}`);
}

export default {
  MEMBER_REFERENCE_INVENTORY,
  NOT_MEMBER_REFERENCES,
  MERGE_REFUSALS,
  ACTIVE_TABLE_SESSION_STATUSES,
  LIVE_TOURNAMENT_ENTRY_STATUSES,
  referenceValue,
  applyReferenceFilter,
  inventoryKeys,
};
