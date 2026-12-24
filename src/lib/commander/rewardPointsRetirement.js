// Updated 2026-12-13 per explicit owner direction:
// Free Rolls support full live poker room qualification methods including
// Cash Game Hours, Points Systems & Leaderboards, Hybrid Hours+Points,
// High-Hand/Splash, VIP Tier, New Player Welcome, Custom, and Open Entry.
// Active player analytics/export projections (PLAYER_STATS_COLUMNS) remain
// explicit and unchanged.
export const FREEROLL_QUALIFICATION_TYPES = [
  'cash_hours',
  'tournament_points',
  'hybrid',
  'high_hand',
  'vip_tier',
  'new_player',
  'custom',
  'open',
];

export const POINTS_REWARDS_RETIRED = {
  code: 'POINTS_REWARDS_RETIRED',
  message: 'Points Cannot Qualify Players For Rewards',
};

// Retained as a safe no-op helper for legacy callers; freerolls now support
// tournament/club points per owner direction 2026-12-13.
export function usesRetiredRewardPoints() {
  return false;
}

// Explicit projection keeps archived loyalty columns out of active analytics/export.
export const PLAYER_STATS_COLUMNS = [
  'id', 'venue_id', 'player_id', 'first_visit', 'last_visit', 'total_visits',
  'visits_this_month', 'visits_this_year', 'total_hours', 'hours_this_month',
  'hours_this_year', 'avg_session_hours', 'longest_session_hours', 'total_buyin',
  'total_cashout', 'avg_buyin', 'preferred_game', 'preferred_stakes', 'games_played',
  'tournaments_played', 'tournament_cashes', 'tournament_wins',
  'total_tournament_earnings', 'promotions_won', 'promotion_earnings',
  'players_referred', 'referral_bonus_earned', 'is_vip', 'notes', 'updated_at',
].join(',');

export const QUALIFICATION_COLUMNS = [
  'id',
  'freeroll_id',
  'player_id',
  'player_name',
  'hours_logged',
  'rollover_hours',
  'points_earned',
  'custom_value',
  'tier_label',
  'starting_chips',
  'bonus_chips',
  'is_alternate',
  'seat_priority',
  'is_qualified',
  'qualified_at',
  'manually_added',
  'notes',
  'rsvp_status',
  'rsvp_at',
  'early_bird_awarded',
  'dealer_addon_paid',
  'dealer_addon_amount',
  'points_redeemed',
  'points_refunded',
  'double_qual_count',
  'raffle_tickets',
  'audit_flag',
  'override_reason',
  'seeded_entry_id',
  'seat_draw_table',
  'seat_draw_seat',
  'deferred_to_freeroll_id',
  'voucher_claimed_amount',
  'session_breakdown',
  'bagged_chips',
  'source_flight_id',
  'integrity_score',
  'integrity_flags',
  'dispute_adjusted_minutes',
  'referred_by_player_id',
  'referral_bonus_chips',
  'streak_weeks',
  'ironman_bonus_chips',
  'advanced_to_freeroll_id',
  'created_at',
  'updated_at',
].join(',');
