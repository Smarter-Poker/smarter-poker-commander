-- @live-proof: (SELECT strpos(pg_get_functiondef('public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb)'::regprocedure), 'Both Members Are Entered In The Same Live Tournament') > 0 AND strpos(pg_get_functiondef('public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb)'::regprocedure), 'commander_notifications') > 0)
-- Member merge covers tournament entries, incidents and notifications, and
-- refuses to seat one person twice (2026-12-18).
--
-- commander_merge_duplicate_members (20261215001618) moves every member
-- reference except three that src/lib/commander/memberMergeInventory.js lists
-- as not moved: the member card on tournament entries (metadata.member_id),
-- commander_incidents.player_id and commander_notifications.player_id. A merge
-- left those pointing at a deleted member. It also did not look at live
-- tournament entries: if both records held a live entry in one event, the
-- merged member would hold two.
--
-- This is the live definition of 2026-12-18 with two additions:
--   - a refusal (23505) when both records hold a live entry in the same event
--     of this venue, by member card or by linked account;
--   - three moves, venue-scoped, each counted in `moved`.
-- An entry on a linked account follows the account, which the kept member
-- already holds; it is not touched.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_merge_duplicate_members(p_venue_id integer, p_source_id uuid, p_target_id uuid, p_actor_staff_id uuid, p_actor_name text, p_merge_reason text, p_target_patch jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_src public.commander_members%rowtype;
  v_tgt public.commander_members%rowtype;
  v_updated public.commander_members%rowtype;
  v_clean_reason text := nullif(trim(coalesce(p_merge_reason, '')), '');
  v_patch jsonb := coalesce(p_target_patch, '{}'::jsonb);
  v_src_active_sessions integer := 0;
  v_tgt_active_sessions integer := 0;
  v_merged_status text;
  v_merged_active boolean;
  v_merged_expires timestamptz;
  v_merged_expires_at timestamptz;
  v_merged_last_visit timestamptz;
  v_merged_user_id uuid;
  v_merged_referred_by uuid;
  v_merged_household_primary uuid;
  v_merged_prev_qrs text[];
  v_merged_notes text;
  v_row_count integer;
  v_moved jsonb := '{}'::jsonb;
  v_src_comp public.commander_comp_balances%rowtype;
  v_tgt_comp public.commander_comp_balances%rowtype;
begin
  if p_venue_id is null or p_source_id is null or p_target_id is null or p_actor_staff_id is null then
    raise exception using errcode = '22023', message = 'Venue, Source Member, Target Member, And Staff Actor Are Required';
  end if;
  if p_source_id = p_target_id then
    raise exception using errcode = '22023', message = 'Cannot Merge A Member Record Into Itself';
  end if;
  if v_clean_reason is null or length(v_clean_reason) < 3 then
    raise exception using errcode = '22023', message = 'A Merge Reason Of At Least 3 Characters Is Required';
  end if;

  perform 1
  from public.commander_members
  where venue_id = p_venue_id and id in (p_source_id, p_target_id)
  order by id asc
  for update;

  select * into v_src from public.commander_members where id = p_source_id and venue_id = p_venue_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'Source Member Record Not Found At This Venue';
  end if;

  select * into v_tgt from public.commander_members where id = p_target_id and venue_id = p_venue_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'Target Member Record Not Found At This Venue';
  end if;

  if coalesce(v_src.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%'
     or coalesce(v_tgt.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%' then
    raise exception using errcode = '22023', message = 'Lawfully Erased Member Records Cannot Be Merged';
  end if;

  if v_src.user_id is not null and v_tgt.user_id is not null and v_src.user_id <> v_tgt.user_id then
    raise exception using errcode = '23505', message = 'Both Members Are Linked To Different Smarter.Poker Accounts. Unlink One Before Merging.';
  end if;

  select count(*) into v_src_active_sessions
  from public.commander_table_sessions
  where venue_id = p_venue_id and member_id = p_source_id and status in ('active', 'paused', 'meal_break');

  select count(*) into v_tgt_active_sessions
  from public.commander_table_sessions
  where venue_id = p_venue_id and member_id = p_target_id and status in ('active', 'paused', 'meal_break');

  if v_src_active_sessions > 0 and v_tgt_active_sessions > 0 then
    raise exception using errcode = '22023', message = 'Both Members Have Active Table Sessions. Close One Session Before Merging.';
  end if;

  -- 2026-12-18: one person, one live entry. A member is in a tournament by
  -- the member card on an entry with no linked account, or by the member's
  -- linked account. If both records hold a live entry in the same event of
  -- this venue, merging would seat one person twice: refuse.
  if exists (
    select 1
      from public.commander_tournament_entries es
      join public.commander_tournaments ts on ts.id = es.tournament_id and ts.venue_id = p_venue_id
      join public.commander_tournament_entries et on et.tournament_id = es.tournament_id and et.id <> es.id
     where es.status in ('registered', 'seated', 'active', 'bagged', 'alternate')
       and et.status in ('registered', 'seated', 'active', 'bagged', 'alternate')
       and ((es.player_id is null and es.metadata->>'member_id' = p_source_id::text)
            or (v_src.user_id is not null and es.player_id = v_src.user_id))
       and ((et.player_id is null and et.metadata->>'member_id' = p_target_id::text)
            or (v_tgt.user_id is not null and et.player_id = v_tgt.user_id))
  ) then
    raise exception using errcode = '23505', message = 'Both Members Are Entered In The Same Live Tournament. Settle One Entry Before Merging.';
  end if;

  if lower(coalesce(v_src.membership_status, '')) = 'banned' or lower(coalesce(v_tgt.membership_status, '')) = 'banned' then
    v_merged_status := 'banned';
    v_merged_active := false;
  elsif lower(coalesce(v_src.membership_status, '')) = 'suspended' or lower(coalesce(v_tgt.membership_status, '')) = 'suspended' then
    v_merged_status := 'suspended';
    v_merged_active := false;
  elsif lower(coalesce(v_tgt.membership_status, '')) = 'active' or lower(coalesce(v_src.membership_status, '')) = 'active' then
    v_merged_status := 'active';
    v_merged_active := true;
  else
    v_merged_status := coalesce(nullif(v_tgt.membership_status, ''), nullif(v_src.membership_status, ''), 'expired');
    v_merged_active := coalesce(v_tgt.membership_active, false) or coalesce(v_src.membership_active, false);
  end if;

  v_merged_expires := greatest(v_tgt.membership_expires, v_src.membership_expires);
  v_merged_expires_at := greatest(v_tgt.membership_expires_at, v_src.membership_expires_at, v_merged_expires);
  v_merged_last_visit := greatest(v_tgt.last_visit, v_src.last_visit);
  v_merged_user_id := coalesce(v_tgt.user_id, v_src.user_id);
  v_merged_referred_by := coalesce(
    case when v_tgt.referred_by_member_id is distinct from p_source_id then v_tgt.referred_by_member_id end,
    case when v_src.referred_by_member_id is distinct from p_target_id then v_src.referred_by_member_id end
  );
  v_merged_household_primary := coalesce(
    case when v_tgt.household_primary_member_id is distinct from p_source_id then v_tgt.household_primary_member_id end,
    case when v_src.household_primary_member_id is distinct from p_target_id then v_src.household_primary_member_id end
  );

  select coalesce(array_agg(distinct q) filter (where q is not null and length(trim(q)) > 0), array[]::text[])
  into v_merged_prev_qrs
  from unnest(
    coalesce(v_tgt.previous_qr_codes, array[]::text[])
    || coalesce(v_src.previous_qr_codes, array[]::text[])
    || case when v_src.qr_code is not null and v_src.qr_code <> coalesce(v_tgt.qr_code, '') then array[v_src.qr_code] else array[]::text[] end
  ) as q;

  v_merged_notes := trim(concat_ws(E'\n',
    nullif(trim(coalesce(v_tgt.notes, '')), ''),
    case when nullif(trim(coalesce(v_src.notes, '')), '') is not null
         then format('[MERGED_FROM:%s] %s', coalesce(v_src.member_number, v_src.id::text), trim(v_src.notes))
         else null end
  ));

  -- Core member-linked operational & financial tables
  update public.commander_member_comp_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('comp_log', v_row_count);

  update public.commander_member_invites set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('invites', v_row_count);

  update public.commander_player_reputation set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_player_reputation set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;

  update public.commander_reward_point_adjustments set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('reward_adjustments', v_row_count);

  -- commander_reward_tier_events has UNIQUE (venue_id, member_id, new_tier, cadence_bucket)
  delete from public.commander_reward_tier_events s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_reward_tier_events t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.new_tier = s.new_tier and t.cadence_bucket = s.cadence_bucket
     );
  update public.commander_reward_tier_events set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('tier_events', v_row_count);

  -- Phase 2–6 Rewards, Lifecycle, Alerts, Messages, Archives & Gift Passes
  update public.commander_reward_redemptions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('reward_redemptions', v_row_count);

  update public.commander_membership_holds set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('membership_holds', v_row_count);

  update public.commander_membership_promo_redemptions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('promo_redemptions', v_row_count);

  update public.commander_guest_pass_uses set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('guest_pass_uses', v_row_count);

  delete from public.commander_host_alerts s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_host_alerts t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.business_date = s.business_date and t.kind = s.kind
     );
  update public.commander_host_alerts set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('host_alerts', v_row_count);

  delete from public.commander_member_message_log s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_member_message_log t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.dedupe_key = s.dedupe_key
     );
  update public.commander_member_message_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('member_message_log', v_row_count);

  update public.commander_reward_season_archives t
     set final_points = t.final_points + s.final_points,
         carryover_points = t.carryover_points + s.carryover_points
    from public.commander_reward_season_archives s
   where t.venue_id = p_venue_id and t.member_id = p_target_id
     and s.venue_id = p_venue_id and s.member_id = p_source_id
     and t.cadence_bucket = s.cadence_bucket;
  delete from public.commander_reward_season_archives s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_reward_season_archives t
        where t.venue_id = p_venue_id and t.member_id = p_target_id and t.cadence_bucket = s.cadence_bucket
     );
  update public.commander_reward_season_archives set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('season_archives', v_row_count);

  update public.commander_membership_gift_passes set purchaser_member_id = p_target_id where venue_id = p_venue_id and purchaser_member_id = p_source_id;
  update public.commander_membership_gift_passes set redeemed_by_member_id = p_target_id where venue_id = p_venue_id and redeemed_by_member_id = p_source_id;

  update public.commander_members
     set referred_by_member_id = p_target_id
   where venue_id = p_venue_id and referred_by_member_id = p_source_id and id <> p_target_id;
  update public.commander_members
     set household_primary_member_id = p_target_id
   where venue_id = p_venue_id and household_primary_member_id = p_source_id and id <> p_target_id;

  -- Responsible gaming & cashier tables
  update public.commander_self_exclusions set member_id = p_target_id where member_id = p_source_id;
  update public.commander_self_exclusions set player_id = p_target_id where player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('self_exclusions', v_row_count);

  update public.commander_spending_limits set member_id = p_target_id where member_id = p_source_id;
  update public.commander_spending_limits set player_id = p_target_id where player_id = p_source_id;

  update public.commander_cashier_memberships set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('cashier_memberships', v_row_count);

  update public.commander_card_time_receipts set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('card_time_receipts', v_row_count);

  update public.commander_table_sessions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('table_sessions', v_row_count);

  update public.commander_table_seats set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;

  update public.commander_checkins set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('checkins', v_row_count);

  update public.commander_time_purchases set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_player_boxes set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_satellite_tickets set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_reward_seat_intervals set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_activity_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_staff set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;

  update public.commander_cash_transactions
     set notes = replace(notes, '[MEMBER:' || p_source_id::text || ']', '[MEMBER:' || p_target_id::text || ']')
   where venue_id = p_venue_id and notes like '%[MEMBER:' || p_source_id::text || ']%';
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('cash_transactions_retagged', v_row_count);

  -- 2026-12-18: tournament entries recorded on the member card follow the
  -- member (an entry on a linked account follows the account, which the kept
  -- member now holds). Venue-scoped through the tournament.
  update public.commander_tournament_entries e
     set metadata = jsonb_set(coalesce(e.metadata, '{}'::jsonb), '{member_id}', to_jsonb(p_target_id::text))
    from public.commander_tournaments t
   where t.id = e.tournament_id and t.venue_id = p_venue_id
     and e.metadata->>'member_id' = p_source_id::text;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('tournament_entries', v_row_count);

  update public.commander_incidents set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('incidents', v_row_count);

  update public.commander_notifications set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('notifications', v_row_count);

  if to_regclass('public.commander_club_announcements') is not null then
    update public.commander_club_announcements
       set target_member_ids = (
         select array_agg(distinct elem) from unnest(array_replace(target_member_ids, p_source_id, p_target_id)) as elem
       )
     where venue_id = p_venue_id and target_member_ids @> array[p_source_id];
  end if;

  if to_regclass('public.commander_comp_balances') is not null then
    select * into v_src_comp from public.commander_comp_balances where venue_id = p_venue_id and player_id = p_source_id for update;
    if found then
      select * into v_tgt_comp from public.commander_comp_balances where venue_id = p_venue_id and player_id = p_target_id for update;
      if found then
        update public.commander_comp_balances
           set current_balance = coalesce(v_tgt_comp.current_balance, 0) + coalesce(v_src_comp.current_balance, 0),
               lifetime_earned = coalesce(v_tgt_comp.lifetime_earned, 0) + coalesce(v_src_comp.lifetime_earned, 0),
               lifetime_redeemed = coalesce(v_tgt_comp.lifetime_redeemed, 0) + coalesce(v_src_comp.lifetime_redeemed, 0),
               lifetime_expired = coalesce(v_tgt_comp.lifetime_expired, 0) + coalesce(v_src_comp.lifetime_expired, 0),
               lifetime_adjusted = coalesce(v_tgt_comp.lifetime_adjusted, 0) + coalesce(v_src_comp.lifetime_adjusted, 0),
               last_earned_at = greatest(v_tgt_comp.last_earned_at, v_src_comp.last_earned_at),
               last_redeemed_at = greatest(v_tgt_comp.last_redeemed_at, v_src_comp.last_redeemed_at),
               is_frozen = coalesce(v_tgt_comp.is_frozen, false) or coalesce(v_src_comp.is_frozen, false),
               updated_at = now()
         where id = v_tgt_comp.id;
        delete from public.commander_comp_balances where id = v_src_comp.id;
      else
        update public.commander_comp_balances set player_id = p_target_id, updated_at = now() where id = v_src_comp.id;
      end if;
    end if;
  end if;

  -- Leaderboards & Leagues (handle player_key = 'm:<uuid>' unique indexes cleanly)
  if to_regclass('public.commander_leaderboard_entries') is not null then
    delete from public.commander_leaderboard_entries s
     where (s.player_id = p_source_id or s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_leaderboard_entries t
          where t.leaderboard_id = s.leaderboard_id
            and (t.player_id = p_target_id or t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_leaderboard_entries set player_id = p_target_id where player_id = p_source_id;
    update public.commander_leaderboard_entries set member_id = p_target_id where member_id = p_source_id;
    update public.commander_leaderboard_entries set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_standings') is not null then
    delete from public.commander_league_standings s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_standings t
          where t.league_id = s.league_id and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_standings set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_standings set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_event_results') is not null then
    delete from public.commander_league_event_results s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_event_results t
          where t.league_id = s.league_id and t.tournament_id = s.tournament_id
            and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_event_results set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_event_results set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_memberships') is not null then
    delete from public.commander_league_memberships s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_memberships t
          where t.league_id = s.league_id and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_memberships set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_memberships set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_adjustments') is not null then
    update public.commander_league_adjustments set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_adjustments set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_freeroll_qualifications') is not null then
    delete from public.commander_freeroll_qualifications s
     where s.player_id = p_source_id
       and exists (select 1 from public.commander_freeroll_qualifications t where t.freeroll_id = s.freeroll_id and t.player_id = p_target_id);
    update public.commander_freeroll_qualifications set player_id = p_target_id where player_id = p_source_id;
  end if;

  if to_regclass('public.commander_player_stats') is not null then
    delete from public.commander_player_stats s
     where s.venue_id = p_venue_id and s.player_id = p_source_id
       and exists (select 1 from public.commander_player_stats t where t.venue_id = p_venue_id and t.player_id = p_target_id);
    update public.commander_player_stats set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  end if;

  if to_regclass('public.commander_player_preferences') is not null then
    delete from public.commander_player_preferences s
     where s.venue_id = p_venue_id and s.player_id = p_source_id
       and exists (select 1 from public.commander_player_preferences t where t.venue_id = p_venue_id and t.player_id = p_target_id);
    update public.commander_player_preferences set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  end if;

  if to_regclass('public.commander_sister_exclusion_hashes') is not null then
    update public.commander_sister_exclusion_hashes set member_id = p_target_id where source_venue_id = p_venue_id and member_id = p_source_id;
  end if;

  delete from public.commander_members where id = p_source_id and venue_id = p_venue_id;

  update public.commander_members
     set email = coalesce(nullif(trim(v_tgt.email), ''), nullif(trim(v_src.email), '')),
         phone = coalesce(nullif(trim(v_tgt.phone), ''), nullif(trim(v_src.phone), '')),
         date_of_birth = coalesce(v_tgt.date_of_birth, v_src.date_of_birth),
         id_type = coalesce(nullif(trim(v_tgt.id_type), ''), nullif(trim(v_src.id_type), '')),
         id_number = coalesce(nullif(trim(v_tgt.id_number), ''), nullif(trim(v_src.id_number), '')),
         id_state = coalesce(nullif(trim(v_tgt.id_state), ''), nullif(trim(v_src.id_state), '')),
         id_expiry = greatest(v_tgt.id_expiry, v_src.id_expiry),
         photo_url = coalesce(nullif(trim(v_tgt.photo_url), ''), nullif(trim(v_src.photo_url), '')),
         address = coalesce(v_tgt.address, v_src.address),
         user_id = v_merged_user_id,
         referred_by_member_id = v_merged_referred_by,
         household_primary_member_id = v_merged_household_primary,
         membership_status = v_merged_status,
         membership_active = v_merged_active,
         membership_tier = case
           when lower(coalesce(v_tgt.membership_tier, '')) in ('', 'standard') and lower(coalesce(v_src.membership_tier, '')) not in ('', 'standard')
           then v_src.membership_tier
           else v_tgt.membership_tier
         end,
         membership_expires = v_merged_expires,
         membership_expires_at = v_merged_expires_at,
         time_balance_minutes = coalesce(v_tgt.time_balance_minutes, 0) + coalesce(v_src.time_balance_minutes, 0),
         comp_balance = coalesce(v_tgt.comp_balance, 0) + coalesce(v_src.comp_balance, 0),
         comp_lifetime_earned = coalesce(v_tgt.comp_lifetime_earned, 0) + coalesce(v_src.comp_lifetime_earned, 0),
         comp_lifetime_redeemed = coalesce(v_tgt.comp_lifetime_redeemed, 0) + coalesce(v_src.comp_lifetime_redeemed, 0),
         total_visits = coalesce(v_tgt.total_visits, 0) + coalesce(v_src.total_visits, 0),
         total_hours_played = coalesce(v_tgt.total_hours_played, 0) + coalesce(v_src.total_hours_played, 0),
         last_visit = v_merged_last_visit,
         previous_qr_codes = v_merged_prev_qrs,
         notes = nullif(v_merged_notes, ''),
         waiver_signed_at = coalesce(v_tgt.waiver_signed_at, v_src.waiver_signed_at),
         waiver_version = coalesce(nullif(trim(v_tgt.waiver_version), ''), nullif(trim(v_src.waiver_version), '')),
         waiver_signer_name = coalesce(nullif(trim(v_tgt.waiver_signer_name), ''), nullif(trim(v_src.waiver_signer_name), '')),
         id_front_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_front_storage_path', '')), ''), v_tgt.id_front_storage_path),
         id_back_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_back_storage_path', '')), ''), v_tgt.id_back_storage_path),
         waiver_signature_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'waiver_signature_storage_path', '')), ''), v_tgt.waiver_signature_storage_path),
         id_images_captured_at = greatest(v_tgt.id_images_captured_at, v_src.id_images_captured_at),
         last_edited_by = nullif(trim(coalesce(p_actor_name, '')), ''),
         last_edited_by_staff_id = p_actor_staff_id,
         last_edited_at = now(),
         updated_at = now()
   where id = p_target_id and venue_id = p_venue_id;

  perform public.commander_refresh_member_earned_snapshot(p_venue_id, p_target_id);
  select * into v_updated from public.commander_members where id = p_target_id and venue_id = p_venue_id;

  insert into public.commander_audit_logs (
    venue_id, staff_id, actor_type, actor_name, action, action_category,
    target_type, target_id, target_name, changes, metadata, status
  ) values (
    p_venue_id, p_actor_staff_id, 'staff',
    coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
    'member_merged', 'admin', 'member', p_target_id::text,
    trim(concat_ws(' ', v_updated.first_name, v_updated.last_name)),
    jsonb_build_object(
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'target_member_id', p_target_id,
      'target_member_number', v_updated.member_number,
      'reason', v_clean_reason,
      'added_time_minutes', coalesce(v_src.time_balance_minutes, 0),
      'added_comp_balance', coalesce(v_src.comp_balance, 0),
      'added_visits', coalesce(v_src.total_visits, 0),
      'merged_status', v_merged_status,
      'moved', v_moved
    ),
    jsonb_build_object(
      'actor_name', coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
      'category_detail', 'compliance',
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'reason', v_clean_reason
    ),
    'success'
  );

  return jsonb_build_object(
    'merged', true,
    'target_member', to_jsonb(v_updated),
    'deleted_source_id', p_source_id,
    'source_member_number', v_src.member_number,
    'moved', v_moved
  );
end $function$
;

REVOKE ALL ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) TO service_role;

COMMIT;
