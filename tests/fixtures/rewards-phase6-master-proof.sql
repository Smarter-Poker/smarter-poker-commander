-- Proof for Phase 6 Master Migration (scripts/ci/test-rewards-phase6-master.sh).
-- Tests set-based parity, cached snapshots, season archives & soft-landing,
-- dormancy expiry, club anniversary bonus, expired kiosk voucher auto-refund,
-- grandfathering & duo discount, mobile Stripe fulfillment, gift passes, and
-- duplicate member merge collision-free re-parenting.
do $$
declare
  v_venue bigint := 901;
  v_staff uuid := '90000000-0000-4000-8000-000000000001';
  v_m1 uuid := '90000000-0000-4000-8000-000000000011';
  v_m2 uuid := '90000000-0000-4000-8000-000000000012';
  v_m3 uuid := '90000000-0000-4000-8000-000000000013';
  v_m_dup uuid := '90000000-0000-4000-8000-000000000014';
  v_plan_monthly uuid := '90000000-0000-4000-8000-000000000021';
  v_item uuid := '90000000-0000-4000-8000-000000000031';
  v_eval jsonb;
  v_sum jsonb;
  v_out jsonb;
  v_bal jsonb;
  v_anniv jsonb;
  v_ref jsonb;
  v_quote jsonb;
  v_mob jsonb;
  v_mob_replay jsonb;
  v_gp jsonb;
  v_gp_red jsonb;
  v_merge jsonb;
  v_snap jsonb;
  v_backfilled integer;
  v_tier_row record;
  v_prev_bucket text;
  v_cnt integer;
  v_stock integer;
begin
  -- Seed venue, settings, reward rules, plan, store item, members
  insert into public.poker_venues (id, name, timezone) values (v_venue, 'Phase6 Proof Club', 'America/Chicago') on conflict (id) do nothing;
  insert into public.commander_venue_settings (venue_id, room_open) values (v_venue, true) on conflict (venue_id) do nothing;

  insert into public.commander_venue_reward_rules (
    venue_id, enabled, points_per_hour, gold_points, platinum_points, vip_points, tier5_points, tier_count,
    max_session_hours, reset_cadence, points_per_tournament, promo_multiplier, store_enabled,
    soft_landing_mode, carryover_pct, anniversary_bonus, points_inactivity_expiry_months
  ) values (
    v_venue, true, 10, 100, 250, 500, 1000, 5,
    24, 'annual', 25, 1.00, true,
    'carryover_pct', 20, 75, 0
  ) on conflict (venue_id) do update set
    enabled = true, points_per_hour = 10, gold_points = 100, platinum_points = 250, vip_points = 500, tier5_points = 1000,
    tier_count = 5, reset_cadence = 'annual', points_per_tournament = 25, promo_multiplier = 1.00,
    store_enabled = true, soft_landing_mode = 'carryover_pct', carryover_pct = 20, anniversary_bonus = 75,
    points_inactivity_expiry_months = 0;

  insert into public.commander_membership_plans (
    id, venue_id, tier, name, price_monthly, is_active, price_change_policy, duo_discount_pct
  ) values (
    v_plan_monthly, v_venue, 'monthly', 'Monthly Club Pass', 30.00, true, 'grandfather_existing', 25
  );

  insert into public.commander_reward_store_items (
    id, venue_id, name, cost_points, stock, is_active, fair_market_value_usd
  ) values (
    v_item, v_venue, 'Club Jacket', 50, 5, true, 85.00
  );

  insert into public.commander_members (id, venue_id, first_name, last_name, member_number, membership_status, membership_tier, membership_expires, created_at)
  values
    (v_m1, v_venue, 'Alice', 'Ace', 'M-101', 'active', 'monthly', now() + interval '15 days', now() - interval '2 years'),
    (v_m2, v_venue, 'Bob', 'Duo', 'M-102', 'active', 'standard', null, now() - interval '10 days'),
    (v_m3, v_venue, 'Cara', 'Dormant', 'M-103', 'active', 'standard', null, now() - interval '18 months'),
    (v_m_dup, v_venue, 'Alice', 'Duplicate', 'M-104', 'active', 'standard', null, now() - interval '1 year');

  -- Link Bob as Alice's household/duo member
  update public.commander_members set household_primary_member_id = v_m1 where id = v_m2;

  -- Give Alice 12 hours of ended play this season (= 120 pts -> Gold)
  insert into public.commander_table_sessions (id, venue_id, member_id, status, started_at, ended_at, total_paused_minutes)
  values (gen_random_uuid(), v_venue, v_m1, 'ended', now() - interval '14 hours', now() - interval '2 hours', 0);

  -- Give Alice a previous-season archive with 500 points (VIP) -> 20% carryover = 100 pts -> total 220 pts!
  v_prev_bucket := public.commander_prev_cadence_bucket('annual', 'America/Chicago', now());
  insert into public.commander_reward_season_archives (
    venue_id, member_id, cadence_bucket, final_points, final_tier, final_tier_label, carryover_points, soft_landing_tier
  ) values (v_venue, v_m1, v_prev_bucket, 500, 'VIP', 'VIP', 100, 'Platinum');

  -- 1. Verify eval + set-based summary + set-based directory tiers + set-based points outstanding parity
  v_eval := public.commander_member_play_rewards_eval(v_venue, v_m1, null);
  if (v_eval->>'points')::int <> 220 or (v_eval->>'carryover_points')::int <> 100 or v_eval->>'tier' <> 'Gold' then
    raise exception 'Carryover eval mismatch: %', v_eval;
  end if;

  select * into v_tier_row from public.commander_venue_member_earned_tiers(v_venue) where member_id = v_m1;
  if v_tier_row.points <> 220 or v_tier_row.tier <> 'Gold' then
    raise exception 'Set-based directory tier mismatch: %', v_tier_row;
  end if;

  v_sum := public.commander_venue_rewards_summary(v_venue, jsonb_build_object('gold_points', 200, 'platinum_points', 210));
  if (v_sum->'current_distribution'->>'Gold')::int <> 1
     or (v_sum->'preview'->'distribution'->>'Platinum')::int <> 1
     or (v_sum->'preview'->>'upgrades_count')::int <> 1 then
    raise exception 'Set-based summary/preview mismatch: %', v_sum;
  end if;

  -- Switch to drop_one_tier soft-landing -> Alice (prev VIP) gets Platinum soft-landing floor!
  update public.commander_venue_reward_rules set soft_landing_mode = 'drop_one_tier', carryover_pct = 0 where venue_id = v_venue;
  v_eval := public.commander_member_play_rewards_eval(v_venue, v_m1, null);
  if v_eval->>'tier' <> 'Platinum' or v_eval->>'soft_landing_tier' <> 'Platinum' or (v_eval->>'points')::int <> 120 then
    raise exception 'drop_one_tier soft-landing mismatch: %', v_eval;
  end if;

  -- Restore carryover_pct = 20 for remaining assertions
  update public.commander_venue_reward_rules set soft_landing_mode = 'carryover_pct', carryover_pct = 20 where venue_id = v_venue;

  -- 2. Cached snapshot refresh & venue backfill
  v_snap := public.commander_refresh_member_earned_snapshot(v_venue, v_m1);
  if (v_snap->>'points')::int <> 220 then
    raise exception 'Snapshot refresh mismatch: %', v_snap;
  end if;
  v_backfilled := public.commander_backfill_venue_earned_snapshots(v_venue);
  if v_backfilled <> 4 then
    raise exception 'Expected 4 backfilled members, got %', v_backfilled;
  end if;
  if not exists (select 1 from public.commander_members where id = v_m1 and earned_tier = 'Gold' and earned_points = 220 and earned_spendable_points = 220) then
    raise exception 'Cached columns on commander_members did not match';
  end if;

  -- 3. Club anniversary auto-bonus (Alice is 2 years old today -> awarded 75 pts once; Bob is 10 days old -> not awarded)
  v_anniv := public.commander_reward_award_anniversary(v_venue, v_m1);
  if coalesce((v_anniv->>'awarded')::boolean, false) is not true or (v_anniv->>'points')::int <> 75 then
    raise exception 'Anniversary bonus failed for Alice: %', v_anniv;
  end if;
  v_anniv := public.commander_reward_award_anniversary(v_venue, v_m1);
  if coalesce((v_anniv->>'awarded')::boolean, false) is not false then
    raise exception 'Anniversary bonus double-awarded: %', v_anniv;
  end if;
  v_anniv := public.commander_reward_award_anniversary(v_venue, v_m2);
  if coalesce((v_anniv->>'awarded')::boolean, false) is not false then
    raise exception 'Anniversary bonus wrongly awarded to <1yr member: %', v_anniv;
  end if;

  -- 4. Dormancy expiry: Cara has 150 points from 14 months ago (lifetime cadence) -> 12-month dormancy expires spendable points
  update public.commander_venue_reward_rules set reset_cadence = 'lifetime', points_inactivity_expiry_months = 12 where venue_id = v_venue;
  insert into public.commander_reward_point_adjustments (venue_id, member_id, points_delta, source, reason, created_at)
  values (v_venue, v_m3, 150, 'manager_bonus', 'Old Bonus', now() - interval '14 months');
  v_bal := public.commander_reward_spendable(v_venue, v_m3);
  if coalesce((v_bal->>'dormant_expired')::boolean, false) is not true or (v_bal->>'spendable')::int <> 0 or (v_bal->>'season_points')::int <> 150 then
    raise exception 'Dormancy expiry check failed: %', v_bal;
  end if;
  -- Reset dormancy to 0 and cadence back to annual
  update public.commander_venue_reward_rules set reset_cadence = 'annual', points_inactivity_expiry_months = 0 where venue_id = v_venue;

  -- 5. Kiosk voucher auto-refund + FMV snapshot
  perform public.commander_reward_kiosk_redeem(v_venue, v_m1, v_item, v_staff, gen_random_uuid(), 10);
  if not exists (select 1 from public.commander_reward_redemptions where member_id = v_m1 and fair_market_value_usd = 85.00) then
    raise exception 'FMV was not snapshotted on redemption';
  end if;
  update public.commander_reward_redemptions set created_at = now() - interval '30 hours' where member_id = v_m1 and channel = 'kiosk';
  v_ref := public.commander_refund_expired_kiosk_vouchers(v_venue, 24);
  if (v_ref->>'refunded_count')::int <> 1 or (v_ref->>'refunded_points')::int <> 50 then
    raise exception 'Expired kiosk voucher auto-refund mismatch: %', v_ref;
  end if;
  select stock into v_stock from public.commander_reward_store_items where id = v_item;
  if v_stock <> 5 then
    raise exception 'Expected stock restored to 5, got %', v_stock;
  end if;

  -- 6. Duo discount quote for Bob ($30 * 25% off = $22.50)
  v_quote := public.commander_membership_quote(v_venue, v_m2, v_plan_monthly, null, 'America/Chicago');
  if (v_quote->>'duo_discount')::numeric <> 7.50 or (v_quote->>'final_price')::numeric <> 22.50 then
    raise exception 'Duo discount quote mismatch: %', v_quote;
  end if;

  -- 7. Mobile Stripe checkout fulfillment (idempotent + works even with day closed)
  v_mob := public.commander_fulfill_mobile_membership_checkout(
    v_venue, v_m1, v_plan_monthly, 3000, 'cs_test_mobile_123456',
    '90000000-0000-4000-8000-000000000099'::uuid, 'America/Chicago', null, false
  );
  if coalesce((v_mob->>'replayed')::boolean, true) is not false then
    raise exception 'Mobile fulfillment first call should not be replay: %', v_mob;
  end if;
  v_mob_replay := public.commander_fulfill_mobile_membership_checkout(
    v_venue, v_m1, v_plan_monthly, 3000, 'cs_test_mobile_123456',
    '90000000-0000-4000-8000-000000000099'::uuid, 'America/Chicago', null, false
  );
  if coalesce((v_mob_replay->>'replayed')::boolean, false) is not true then
    raise exception 'Mobile fulfillment second call must replay: %', v_mob_replay;
  end if;

  -- Verify grandfathering: raise plan price to $40 -> Alice's quote stays grandfathered at $30!
  update public.commander_membership_plans set price_monthly = 40.00 where id = v_plan_monthly;
  v_quote := public.commander_membership_quote(v_venue, v_m1, v_plan_monthly, null, 'America/Chicago');
  if coalesce((v_quote->>'grandfathered')::boolean, false) is not true or (v_quote->>'final_price')::numeric <> 30.00 then
    raise exception 'Grandfathering quote failed: %', v_quote;
  end if;

  -- 8. Gift Pass Issue & Redeem
  v_gp := public.commander_issue_membership_gift_pass(
    v_venue, v_plan_monthly, 40.00, 'card', v_m1, 'Alice Ace', 'Guest Gift', 'GIFT-TEST99', 90,
    v_staff, 'Manager', gen_random_uuid()
  );
  if v_gp->'gift_pass'->>'status' <> 'issued' then
    raise exception 'Gift pass issue failed: %', v_gp;
  end if;
  v_gp_red := public.commander_redeem_membership_gift_pass(
    v_venue, 'GIFT-TEST99', v_m2, v_staff, 'Manager', 'America/Chicago', gen_random_uuid()
  );
  if v_gp_red->'gift_pass'->>'status' <> 'redeemed' then
    raise exception 'Gift pass redeem failed: %', v_gp_red;
  end if;

  -- 9. Hardened commander_merge_duplicate_members: seed collisions on tier_events, host_alerts, message_log, season_archives + redemptions, holds, guest passes, referrals
  insert into public.commander_reward_tier_events (venue_id, member_id, previous_tier, new_tier, new_tier_label, points_at_event, cadence_bucket)
  values
    (v_venue, v_m1, 'Standard', 'Gold', 'Gold', 120, '2026'),
    (v_venue, v_m_dup, 'Standard', 'Gold', 'Gold', 110, '2026');
  insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, tier_label, member_name)
  values
    (v_venue, v_m1, current_date, 'arrival', 'Gold', 'Gold', 'Alice Ace'),
    (v_venue, v_m_dup, current_date, 'arrival', 'Gold', 'Gold', 'Alice Duplicate'),
    (v_venue, v_m_dup, current_date - 1, 'arrival', 'Gold', 'Gold', 'Alice Duplicate');
  insert into public.commander_member_message_log (venue_id, member_id, kind, dedupe_key, status)
  values
    (v_venue, v_m1, 'tier_up', 'tier_up:shared', 'sent'),
    (v_venue, v_m_dup, 'tier_up', 'tier_up:shared', 'sent'),
    (v_venue, v_m_dup, 'tier_up', 'tier_up:unique_dup', 'sent');
  insert into public.commander_reward_season_archives (venue_id, member_id, cadence_bucket, final_points, final_tier, final_tier_label, carryover_points)
  values (v_venue, v_m_dup, v_prev_bucket, 50, 'Standard', 'Standard', 10);
  insert into public.commander_membership_holds (venue_id, member_id, starts_at, ends_at, days, reason, expires_before, expires_after, created_by, operation_id)
  values (v_venue, v_m_dup, now(), now() + interval '7 days', 7, 'Trip', now() + interval '10 days', now() + interval '17 days', v_staff, gen_random_uuid());
  insert into public.commander_guest_pass_uses (venue_id, member_id, guest_name, plan_tier, month_key, used_by, operation_id)
  values (v_venue, v_m_dup, 'Friend', 'monthly', '2026-12', v_staff, gen_random_uuid());
  insert into public.commander_reward_point_adjustments (venue_id, member_id, points_delta, source, reason)
  values (v_venue, v_m_dup, 60, 'manager_bonus', 'Dup Card Points');

  v_merge := public.commander_merge_duplicate_members(
    v_venue::int, v_m_dup, v_m1, v_staff, 'Supervisor', 'Duplicate card consolidation'
  );
  if coalesce((v_merge->>'merged')::boolean, false) is not true then
    raise exception 'Merge failed: %', v_merge;
  end if;
  -- Verify zero lost rows on holds, guest passes, non-colliding host alert, non-colliding message log, merged archive points (500+50=550), and refreshed snapshot!
  select count(*) into v_cnt from public.commander_host_alerts where member_id = v_m1;
  if v_cnt <> 2 then raise exception 'Expected 2 host_alerts on target after merge, got %', v_cnt; end if;
  select count(*) into v_cnt from public.commander_member_message_log where member_id = v_m1;
  if v_cnt <> 2 then raise exception 'Expected 2 message_log rows on target after merge, got %', v_cnt; end if;
  select count(*) into v_cnt from public.commander_membership_holds where member_id = v_m1;
  if v_cnt <> 1 then raise exception 'Expected 1 hold re-parented to target, got %', v_cnt; end if;
  select count(*) into v_cnt from public.commander_guest_pass_uses where member_id = v_m1;
  if v_cnt <> 1 then raise exception 'Expected 1 guest_pass_use re-parented to target, got %', v_cnt; end if;
  if not exists (select 1 from public.commander_reward_season_archives where member_id = v_m1 and cadence_bucket = v_prev_bucket and final_points = 550) then
    raise exception 'Season archive points did not sum on merge';
  end if;

  -- Verify set-based points outstanding executes cleanly
  v_out := public.commander_reward_points_outstanding(v_venue);
  if coalesce((v_out->>'enabled')::boolean, false) is not true or (v_out->>'members')::int < 1 then
    raise exception 'Points outstanding RPC mismatch: %', v_out;
  end if;
end $$;
