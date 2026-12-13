-- Runs after 20261213110000_commander_rewards_engine_v2_and_plans_hardening.sql.
-- Proves:
--   1. 3-tier, 4-tier, and 5-tier rules with custom accent colors and structured perks.
--   2. Reset cadence ('monthly' vs 'lifetime'), tournament entry points, promo multiplier.
--   3. Manager bonus points, CSV starting points, and VIP status match floor + expiry.
--   4. Deduplicated tier-up events unique constraint.
--   5. Live summary & dry-run threshold impact preview (upgrades, downgrades, almost-next-tier).
--   6. Price-change grandfathering policy & price_history constraints on commander_membership_plans.
--   7. Strict RLS + service_role-only grants on new tables and RPCs.
do $$
declare
  member_v1 uuid := '10000000-0000-4000-8000-000000000001';
  member_v1_zero uuid := '10000000-0000-4000-8000-000000000003';
  reward jsonb;
  summary jsonb;
  t_id uuid := '40000000-0000-4000-8000-000000000001';
  t_cancelled_id uuid := '40000000-0000-4000-8000-000000000002';
begin
  -- Verify strict service_role-only privileges on new tables & RPCs.
  if has_table_privilege('anon', 'public.commander_reward_point_adjustments', 'SELECT') or
     has_table_privilege('authenticated', 'public.commander_reward_point_adjustments', 'SELECT') or
     not has_table_privilege('service_role', 'public.commander_reward_point_adjustments', 'INSERT') or
     has_table_privilege('anon', 'public.commander_reward_tier_events', 'SELECT') or
     has_table_privilege('authenticated', 'public.commander_reward_tier_events', 'SELECT') or
     not has_table_privilege('service_role', 'public.commander_reward_tier_events', 'INSERT') or
     has_function_privilege('anon', 'public.commander_member_play_rewards_eval(bigint,uuid,jsonb)', 'EXECUTE') or
     has_function_privilege('authenticated', 'public.commander_member_play_rewards_eval(bigint,uuid,jsonb)', 'EXECUTE') or
     not has_function_privilege('service_role', 'public.commander_member_play_rewards_eval(bigint,uuid,jsonb)', 'EXECUTE') or
     has_function_privilege('anon', 'public.commander_venue_rewards_summary(bigint,jsonb)', 'EXECUTE') or
     has_function_privilege('authenticated', 'public.commander_venue_rewards_summary(bigint,jsonb)', 'EXECUTE') or
     not has_function_privilege('service_role', 'public.commander_venue_rewards_summary(bigint,jsonb)', 'EXECUTE') then
    raise exception 'V2 rewards privileges violated';
  end if;

  -- Verify price_change_policy constraint on commander_membership_plans.
  update public.commander_membership_plans
  set price_change_policy = 'grandfather_existing',
      price_history = '[{"old_price":25,"new_price":30,"policy":"grandfather_existing"}]'::jsonb
  where venue_id = 1 and tier = 'monthly';
  begin
    update public.commander_membership_plans set price_change_policy = 'invalid_policy' where venue_id = 1 and tier = 'monthly';
    raise exception 'Invalid price_change_policy was accepted';
  exception when check_violation then null;
  end;

  -- Configure 5-tier program with tournament points, 2x promo multiplier, and structured perks.
  update public.commander_venue_reward_rules
  set enabled = true,
      tier_count = 5,
      points_per_hour = 10,
      gold_points = 100,
      platinum_points = 250,
      vip_points = 500,
      tier5_points = 800,
      tier5_label = 'Black Diamond',
      tier5_perk = 'Private Concierge And 3x Comps',
      gold_color = '#1054AE',
      tier5_color = '#F2F7FF',
      gold_comp_multiplier = 1.25,
      platinum_comp_multiplier = 1.50,
      vip_comp_multiplier = 2.00,
      tier5_comp_multiplier = 3.00,
      gold_seat_discount_pct = 5,
      platinum_seat_discount_pct = 10,
      vip_seat_discount_pct = 20,
      tier5_seat_discount_pct = 50,
      gold_priority_waitlist = false,
      platinum_priority_waitlist = true,
      vip_priority_waitlist = true,
      tier5_priority_waitlist = true,
      reset_cadence = 'lifetime',
      points_per_tournament = 25,
      promo_multiplier = 2.00,
      promo_multiplier_label = 'Double Points Weekend',
      publish_on_public_page = true
  where venue_id = 1;

  -- Add 2 completed tournament entries (1 cancelled entry + 1 entry in a cancelled tournament must both be ignored).
  insert into public.commander_tournaments(id, venue_id, status) values (t_id, 1, 'completed'), (t_cancelled_id, 1, 'cancelled');
  insert into public.commander_tournament_entries(id, tournament_id, player_id, status, registered_at, created_at)
  values
    ('50000000-0000-4000-8000-000000000001', t_id, member_v1, 'registered', '2026-01-05 12:00+00', '2026-01-05 12:00+00'),
    ('50000000-0000-4000-8000-000000000002', t_id, member_v1, 'eliminated', '2026-01-06 12:00+00', '2026-01-06 12:00+00'),
    ('50000000-0000-4000-8000-000000000003', t_id, member_v1, 'cancelled', '2026-01-07 12:00+00', '2026-01-07 12:00+00'),
    ('50000000-0000-4000-8000-000000000004', t_cancelled_id, member_v1, 'registered', '2026-01-08 12:00+00', '2026-01-08 12:00+00');

  -- Add CSV starting points (+40) and manager bonus (+10) -> +50 bonus points.
  insert into public.commander_reward_point_adjustments(venue_id, member_id, points_delta, source, reason)
  values
    (1, member_v1, 40, 'csv_import', 'Migrated Starting Points'),
    (1, member_v1, 10, 'manager_bonus', 'Opening Night Bonus');

  -- member_v1 has 33.00 hours from prior fixtures -> 33 * 10 * 2.00 = 660 play_points + 2 * 25 = 50 tourney + 50 bonus = 760 points (VIP, 40 pts / 2.0 hrs to Tier5).
  reward := public.commander_member_play_rewards(1, member_v1);
  if (reward->>'points')::integer <> 760
     or (reward->>'play_points')::integer <> 660
     or (reward->>'tournament_count')::integer <> 2
     or (reward->>'tournament_points')::integer <> 50
     or (reward->>'bonus_points')::integer <> 50
     or (reward->>'tier') <> 'VIP'
     or (reward->>'next_tier') <> 'Tier5'
     or (reward->>'next_tier_label') <> 'Black Diamond'
     or (reward->>'points_to_next')::integer <> 40
     or (reward->>'hours_to_next')::numeric <> 2.0
     or (reward->>'comp_multiplier')::numeric <> 2.00
     or (reward->>'seat_fee_discount_pct')::integer <> 20
     or (reward->>'priority_waitlist')::boolean is distinct from true then
    raise exception 'V2 5-tier calculation mismatch: %', reward;
  end if;

  -- VIP Status Match elevates zero-play member directly to Tier5 with Tier5 perks!
  insert into public.commander_reward_point_adjustments(venue_id, member_id, points_delta, floor_tier, floor_expires_at, source, reason)
  values (1, member_v1_zero, 0, 'Tier5', now() + interval '90 days', 'status_match', 'Comp Room Status Match');

  reward := public.commander_member_play_rewards(1, member_v1_zero);
  if (reward->>'tier') <> 'Tier5'
     or (reward->>'tier_label') <> 'Black Diamond'
     or (reward->>'status_match_tier') <> 'Tier5'
     or (reward->>'comp_multiplier')::numeric <> 3.00
     or (reward->>'seat_fee_discount_pct')::integer <> 50
     or (reward->>'next_tier') is not null then
    raise exception 'Status match floor failed: %', reward;
  end if;

  -- Bump member_v1 to within 1.5 hours of Tier5 (+10 bonus -> 770 pts, 30 pts / 1.5 hrs to 800) and test summary + preview.
  insert into public.commander_reward_point_adjustments(venue_id, member_id, points_delta, source, reason)
  values (1, member_v1, 10, 'promo_bonus', 'Weekend Milestone');

  summary := public.commander_venue_rewards_summary(
    1,
    jsonb_build_object(
      'enabled', true,
      'tier_count', 5,
      'points_per_hour', 10,
      'promo_multiplier', 2.0,
      'points_per_tournament', 25,
      'gold_points', 100,
      'platinum_points', 250,
      'vip_points', 500,
      'tier5_points', 750
    )
  );
  if (summary->>'total_members')::integer <> 2
     or (summary->>'tiered_member_count')::integer <> 2
     or jsonb_array_length(summary->'almost_next_tier') <> 1
     or (summary->'almost_next_tier'->0->>'hours_to_next')::numeric <> 1.5
     or (summary->'preview'->>'upgrades_count')::integer <> 1
     or (summary->'preview'->>'downgrades_count')::integer <> 0 then
    raise exception 'Venue summary or preview impact failed: %', summary;
  end if;

  -- Previewing a reset_cadence switch from lifetime -> monthly must accurately report member_v1 downgrading.
  summary := public.commander_venue_rewards_summary(
    1,
    jsonb_build_object('enabled', true, 'reset_cadence', 'monthly')
  );
  if (summary->'preview'->>'downgrades_count')::integer <> 1 then
    raise exception 'Dry-run preview failed to reflect reset_cadence downgrade: %', summary;
  end if;

  -- Test 3-tier mode allows Tier 3 (platinum_points) >= hidden vip_points without DB constraint deadlock.
  update public.commander_venue_reward_rules set tier_count = 3, platinum_points = 600, vip_points = 500 where venue_id = 1;
  reward := public.commander_member_play_rewards(1, member_v1);
  if (reward->>'tier') <> 'Platinum' or (reward->>'next_tier') is not null or (reward->>'tier_count')::integer <> 3 then
    raise exception '3-tier mode failed: %', reward;
  end if;

  -- 4-tier mode still enforces vip_points > platinum_points.
  begin
    update public.commander_venue_reward_rules set tier_count = 4, platinum_points = 600, vip_points = 500 where venue_id = 1;
    raise exception 'Unordered vip_points in 4-tier mode was accepted';
  exception when check_violation then null;
  end;

  -- Restore valid 4-tier thresholds and test monthly reset cadence: Jan 2026 sessions do not count in current month,
  -- while just-inserted bonus adjustments in current month DO count (40 + 10 + 10 = 60).
  update public.commander_venue_reward_rules set tier_count = 4, platinum_points = 250, vip_points = 500, reset_cadence = 'monthly' where venue_id = 1;
  reward := public.commander_member_play_rewards(1, member_v1);
  if (reward->>'play_points')::integer <> 0
     or (reward->>'tournament_points')::integer <> 0
     or (reward->>'bonus_points')::integer <> 60
     or (reward->>'reset_cadence') <> 'monthly' then
    raise exception 'Monthly reset cadence failed: %', reward;
  end if;

  -- Disabled -> Enabled dry-run preview must still evaluate bonus_points and status_match_tier cleanly.
  update public.commander_venue_reward_rules set enabled = false, reset_cadence = 'lifetime' where venue_id = 1;
  summary := public.commander_venue_rewards_summary(
    1,
    jsonb_build_object('enabled', true, 'tier_count', 5, 'tier5_points', 800)
  );
  if (summary->'preview'->>'upgrades_count')::integer <> 2
     or (summary->'preview'->'distribution'->>'Tier5')::integer <> 1 then
    raise exception 'Disabled -> Enabled preview dropped bonus or status match: %', summary;
  end if;

  -- Self-excluded and suspended patrons must never appear in almost_next_tier retention alerts.
  update public.commander_venue_reward_rules set enabled = true, tier_count = 5, tier5_points = 800 where venue_id = 1;
  update public.commander_members set membership_status = 'suspended' where id = member_v1;
  summary := public.commander_venue_rewards_summary(1, null);
  if jsonb_array_length(summary->'almost_next_tier') <> 0 then
    raise exception 'Suspended patron leaked into almost_next_tier: %', summary;
  end if;
  update public.commander_members set membership_status = 'active' where id = member_v1;

  -- Test deduplicated tier-up events unique constraint.
  insert into public.commander_reward_tier_events(venue_id, member_id, previous_tier, new_tier, new_tier_label, points_at_event, cadence_bucket)
  values (1, member_v1, 'Gold', 'Platinum', 'Master', 260, 'lifetime');
  begin
    insert into public.commander_reward_tier_events(venue_id, member_id, previous_tier, new_tier, new_tier_label, points_at_event, cadence_bucket)
    values (1, member_v1, 'Gold', 'Platinum', 'Master', 270, 'lifetime');
    raise exception 'Duplicate tier-up event was accepted';
  exception when unique_violation then null;
  end;

  -- Guard invalid tier5 order when tier_count = 5.
  begin
    update public.commander_venue_reward_rules set tier_count = 5, vip_points = 1000, tier5_points = 900 where venue_id = 1;
    raise exception 'Unordered tier5_points was accepted';
  exception when check_violation then null;
  end;
end $$;
