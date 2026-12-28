-- @live-proof: (SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_webhook_claims') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_must_move_queue') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_table_transfer_requests') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_tournaments' AND column_name = 'is_pko') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_tournament_entries' AND column_name = 'bag_seal_hmac') AND NOT has_table_privilege('anon', 'public.commander_webhook_claims', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_webhook_claims', 'SELECT'))
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '12s';

-- 1. Covering B-tree indexes for all unindexed single-column foreign keys on commander_* tables (P3-02)
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_api_keys_venue_id ON public.commander_api_keys (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_audit_logs_staff_id ON public.commander_audit_logs (staff_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_clock_presets_venue_id ON public.commander_clock_presets (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_club_announcements_author_id ON public.commander_club_announcements (author_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_club_announcements_group_id ON public.commander_club_announcements (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_club_announcements_related_game_id ON public.commander_club_announcements (related_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_balances_frozen_by ON public.commander_comp_balances (frozen_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_balances_player_id ON public.commander_comp_balances (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_rates_venue_id ON public.commander_comp_rates (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_redemptions_player_id ON public.commander_comp_redemptions (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_redemptions_processed_by ON public.commander_comp_redemptions (processed_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_redemptions_transaction_id ON public.commander_comp_redemptions (transaction_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_transactions_approved_by ON public.commander_comp_transactions (approved_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_transactions_balance_id ON public.commander_comp_transactions (balance_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_comp_transactions_rate_id ON public.commander_comp_transactions (rate_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_dealer_rotations_game_id ON public.commander_dealer_rotations (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_dealer_rotations_table_id ON public.commander_dealer_rotations (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_dealers_user_id ON public.commander_dealers (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_dinner_preorders_member_id ON public.commander_dinner_preorders (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_dinner_preorders_tournament_id ON public.commander_dinner_preorders (tournament_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_duress_alerts_staff_id ON public.commander_duress_alerts (staff_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_escrow_transactions_home_game_id ON public.commander_escrow_transactions (home_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_financial_holds_member_id ON public.commander_financial_holds (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_qualifications_advanced_to_freeroll_id ON public.commander_freeroll_qualifications (advanced_to_freeroll_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_qualifications_deferred_to_freeroll_id ON public.commander_freeroll_qualifications (deferred_to_freeroll_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_qualifications_player_id ON public.commander_freeroll_qualifications (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_qualifications_source_flight_id ON public.commander_freeroll_qualifications (source_flight_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_rsvp_nonces_freeroll_id ON public.commander_freeroll_rsvp_nonces (freeroll_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freeroll_snapshots_venue_id ON public.commander_freeroll_snapshots (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freerolls_feeder_target_freeroll_id ON public.commander_freerolls (feeder_target_freeroll_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_freerolls_venue_id ON public.commander_freerolls (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_game_types_venue_id ON public.commander_game_types (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_games_must_move_to ON public.commander_games (must_move_to);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_games_parent_game_id ON public.commander_games (parent_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_games_table_id ON public.commander_games (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_hand_history_game_id ON public.commander_hand_history (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_hand_history_table_id ON public.commander_hand_history (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_hand_history_venue_id ON public.commander_hand_history (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_high_hands_game_id ON public.commander_high_hands (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_high_hands_promotion_id ON public.commander_high_hands (promotion_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_high_hands_table_id ON public.commander_high_hands (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_announcement_receipts_group_id ON public.commander_home_announcement_receipts (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_audit_log_group_id ON public.commander_home_audit_log (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_ban_appeals_member_id ON public.commander_home_ban_appeals (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_content_reports_content_author_id ON public.commander_home_content_reports (content_author_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_content_reports_reviewed_by ON public.commander_home_content_reports (reviewed_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_game_photos_game_id ON public.commander_home_game_photos (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_game_reviews_hidden_by ON public.commander_home_game_reviews (hidden_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_game_reviews_reviewer_id ON public.commander_home_game_reviews (reviewer_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_game_tables_created_by ON public.commander_home_game_tables (created_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_games_cancelled_by ON public.commander_home_games (cancelled_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_games_host_id ON public.commander_home_games (host_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_games_social_page_id ON public.commander_home_games (social_page_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_invite_tokens_group_id ON public.commander_home_invite_tokens (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_join_attempts_group_id ON public.commander_home_join_attempts (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_members_added_by_user_id ON public.commander_home_members (added_by_user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_members_banned_by ON public.commander_home_members (banned_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_polls_group_id ON public.commander_home_polls (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_post_comments_post_id ON public.commander_home_post_comments (post_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_posts_author_id ON public.commander_home_posts (author_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_posts_group_id ON public.commander_home_posts (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_posts_hidden_by ON public.commander_home_posts (hidden_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_rsvps_checked_in_by ON public.commander_home_rsvps (checked_in_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_rsvps_user_id ON public.commander_home_rsvps (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_seat_reservations_claimed_by_user_id ON public.commander_home_seat_reservations (claimed_by_user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_seat_reservations_member_id ON public.commander_home_seat_reservations (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_seat_reservations_user_id ON public.commander_home_seat_reservations (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_seats_reservation_id ON public.commander_home_seats (reservation_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_home_seats_user_id ON public.commander_home_seats (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_host_alerts_member_id ON public.commander_host_alerts (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_incidents_player_id ON public.commander_incidents (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_leaderboard_entries_player_id ON public.commander_leaderboard_entries (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_leaderboards_venue_id ON public.commander_leaderboards (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_league_standings_player_id ON public.commander_league_standings (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_leagues_organizer_id ON public.commander_leagues (organizer_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_leagues_venue_id ON public.commander_leagues (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_member_comp_log_member_id ON public.commander_member_comp_log (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_membership_gift_passes_plan_id ON public.commander_membership_gift_passes (plan_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_membership_gift_passes_purchaser_member_id ON public.commander_membership_gift_passes (purchaser_member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_membership_gift_passes_redeemed_by_member_id ON public.commander_membership_gift_passes (redeemed_by_member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_notification_log_announcement_id ON public.commander_notification_log (announcement_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_notification_log_group_id ON public.commander_notification_log (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_notifications_player_id ON public.commander_notifications (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_notifications_venue_id ON public.commander_notifications (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_pilot_venues_venue_id ON public.commander_pilot_venues (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_player_preferences_venue_id ON public.commander_player_preferences (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_player_reputation_member_id ON public.commander_player_reputation (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_player_sessions_player_id ON public.commander_player_sessions (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_player_stats_player_id ON public.commander_player_stats (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_post_comments_parent_comment_id ON public.commander_post_comments (parent_comment_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_post_comments_user_id ON public.commander_post_comments (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_print_jobs_reprint_of ON public.commander_print_jobs (reprint_of);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_print_jobs_tournament_id ON public.commander_print_jobs (tournament_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_progressive_jackpots_promotion_id ON public.commander_progressive_jackpots (promotion_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_progressive_jackpots_venue_id ON public.commander_progressive_jackpots (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_promotion_awards_approved_by ON public.commander_promotion_awards (approved_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_promotion_awards_player_id ON public.commander_promotion_awards (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_promotion_awards_promotion_id ON public.commander_promotion_awards (promotion_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_promotion_awards_session_id ON public.commander_promotion_awards (session_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_promotion_awards_table_id ON public.commander_promotion_awards (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_push_subscriptions_group_id ON public.commander_push_subscriptions (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_reward_redemptions_item_id ON public.commander_reward_redemptions (item_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_reward_season_archives_member_id ON public.commander_reward_season_archives (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_room_presets_venue_id ON public.commander_room_presets (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_service_requests_assigned_to ON public.commander_service_requests (assigned_to);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_service_requests_game_id ON public.commander_service_requests (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_service_requests_player_id ON public.commander_service_requests (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_service_requests_seat_id ON public.commander_service_requests (seat_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_service_requests_venue_id ON public.commander_service_requests (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_sessions_user_id ON public.commander_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_spending_limits_member_id ON public.commander_spending_limits (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_staff_user_id ON public.commander_staff (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_staff_training_drills_staff_id ON public.commander_staff_training_drills (staff_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_stream_hand_buffer_table_id ON public.commander_stream_hand_buffer (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_streams_table_id ON public.commander_streams (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_streams_venue_id ON public.commander_streams (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_subscriptions_owner_id ON public.commander_subscriptions (owner_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_subscriptions_venue_id ON public.commander_subscriptions (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_system_health_venue_id ON public.commander_system_health (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_table_displays_table_id ON public.commander_table_displays (table_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_table_displays_venue_id ON public.commander_table_displays (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_table_ratings_player_id ON public.commander_table_ratings (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tables_current_game_id ON public.commander_tables (current_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tax_events_entry_id ON public.commander_tax_events (entry_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tax_events_member_id ON public.commander_tax_events (member_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tax_events_player_id ON public.commander_tax_events (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_time_sessions_ended_by ON public.commander_time_sessions (ended_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_time_sessions_player_id ON public.commander_time_sessions (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_time_sessions_started_by ON public.commander_time_sessions (started_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournament_entries_cashier_staff_id ON public.commander_tournament_entries (cashier_staff_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournament_entries_eliminated_by ON public.commander_tournament_entries (eliminated_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournament_entries_reentry_of ON public.commander_tournament_entries (reentry_of);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournament_points_player_id ON public.commander_tournament_points (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournaments_created_by ON public.commander_tournaments (created_by);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournaments_leaderboard_id ON public.commander_tournaments (leaderboard_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_tournaments_parent_tournament_id ON public.commander_tournaments (parent_tournament_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_venue_followers_user_id ON public.commander_venue_followers (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_venue_photos_venue_id ON public.commander_venue_photos (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_venue_posts_author_id ON public.commander_venue_posts (author_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_venue_posts_venue_id ON public.commander_venue_posts (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_venue_review_helpful_user_id ON public.commander_venue_review_helpful (user_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_wait_time_predictions_venue_id ON public.commander_wait_time_predictions (venue_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_waitlist_game_id ON public.commander_waitlist (game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_waitlist_group_id ON public.commander_waitlist (group_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_waitlist_group_members_player_id ON public.commander_waitlist_group_members (player_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_waitlist_history_player_id ON public.commander_waitlist_history (player_id);

-- 2. Supporting retention timestamp indexes for commander_system_log and commander_floor_operation_receipts (P3-01)
CREATE INDEX IF NOT EXISTS idx_p3_commander_system_log_created_at
  ON public.commander_system_log (created_at);
CREATE INDEX IF NOT EXISTS idx_p3_commander_floor_op_receipts_created_at
  ON public.commander_floor_operation_receipts (created_at);

-- 3. Additive PKO & Hand-for-Hand barrier columns on commander_tournaments (P3-16, P3-17)
ALTER TABLE public.commander_tournaments
  ADD COLUMN IF NOT EXISTS is_pko boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pko_starting_bounty numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hand_for_hand_active boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hand_for_hand_round integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hand_for_hand_completed_tables jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'commander_tournaments_pko_starting_bounty_chk'
  ) THEN
    ALTER TABLE public.commander_tournaments
      ADD CONSTRAINT commander_tournaments_pko_starting_bounty_chk
      CHECK (pko_starting_bounty >= 0);
  END IF;
END $$;

-- 4. Additive Day-2 Bag-and-Tag cryptographic tamper-seal columns on commander_tournament_entries (P3-27)
ALTER TABLE public.commander_tournament_entries
  ADD COLUMN IF NOT EXISTS bag_serial_number text,
  ADD COLUMN IF NOT EXISTS bag_seal_hmac text,
  ADD COLUMN IF NOT EXISTS unbag_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS unbag_verified_by uuid;

-- 5. Durable Webhook Replay Deduplication Table (P3-26: Twilio MessageSid & provider webhooks)
CREATE TABLE IF NOT EXISTS public.commander_webhook_claims (
  event_key text PRIMARY KEY,
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'done')),
  lease_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_commander_webhook_claims_created_at
  ON public.commander_webhook_claims (created_at);
ALTER TABLE public.commander_webhook_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_webhook_claims FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_webhook_claims TO service_role;

-- 6. Automated Multi-Table Must-Move Chain Queue (P3-15)
CREATE TABLE IF NOT EXISTS public.commander_must_move_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  main_game_id uuid NOT NULL REFERENCES public.commander_games(id) ON DELETE CASCADE,
  feeder_game_id uuid NOT NULL REFERENCES public.commander_games(id) ON DELETE CASCADE,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  player_name text NOT NULL,
  from_table_number integer NOT NULL,
  from_seat_number integer,
  to_table_number integer,
  to_seat_number integer,
  must_move_seq bigint NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'called', 'moved', 'cancelled')),
  seated_at timestamptz NOT NULL DEFAULT now(),
  called_at timestamptz,
  moved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_must_move_queue_venue_main_seq
  ON public.commander_must_move_queue (venue_id, main_game_id, status, must_move_seq ASC);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_must_move_queue_main_game_id
  ON public.commander_must_move_queue (main_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_must_move_queue_feeder_game_id
  ON public.commander_must_move_queue (feeder_game_id);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_must_move_queue_member_id
  ON public.commander_must_move_queue (member_id);
ALTER TABLE public.commander_must_move_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_must_move_queue FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_must_move_queue TO service_role;

-- 7. Player In-Seat Mobile Table-Transfer Queue (P3-22)
CREATE TABLE IF NOT EXISTS public.commander_table_transfer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  user_id uuid,
  player_name text NOT NULL,
  from_table_number integer NOT NULL,
  from_seat_number integer,
  target_game_type text NOT NULL,
  target_stakes text NOT NULL,
  target_table_number integer,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'approved', 'seated', 'cancelled')),
  presence_verified boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_table_transfer_requests_venue_status
  ON public.commander_table_transfer_requests (venue_id, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_p3fk_cmd_table_transfer_requests_member_id
  ON public.commander_table_transfer_requests (member_id);
ALTER TABLE public.commander_table_transfer_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_table_transfer_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_table_transfer_requests TO service_role;

COMMIT;
