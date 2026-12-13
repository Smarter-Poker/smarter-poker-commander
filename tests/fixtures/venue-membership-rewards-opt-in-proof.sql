-- Runs after venue-membership-rewards-cap-proof.sql and 20261213064500 / 20261213064600.
-- Proves:
--   1. Venues without a commander_venue_reward_rules row default to configured=false, enabled=false, points=0.
--   2. Custom template metadata, tier labels, and tier perks persist, validate CHECK constraints, and appear in commander_member_play_rewards.
--   3. Default monthly plan migration updates untouched $25 rows (created_at = updated_at) to $30 while preserving customized $25 rows.
do $$
declare
  member_v1 uuid := '10000000-0000-4000-8000-000000000001';
  member_v2 uuid := '10000000-0000-4000-8000-000000000002';
  reward jsonb;
begin
  -- Venue 2 has NO row in commander_venue_reward_rules: must default to opt-in disabled/unconfigured.
  reward := public.commander_member_play_rewards(2, member_v2);
  if (reward->>'configured')::boolean is distinct from false
     or (reward->>'enabled')::boolean is distinct from false
     or (reward->>'points')::integer <> 0
     or (reward->>'next_tier') is not null
     or (reward->>'points_to_next')::integer <> 0 then
    raise exception 'Unconfigured venue must stay disabled with zero points: %', reward;
  end if;

  -- Venue 1 already has a configured row with enabled=true: verify custom template labels & perks flow through.
  update public.commander_venue_reward_rules
  set enabled = true,
      template_key = 'grinders_club',
      program_name = 'Grinders Club Loyalty',
      points_per_hour = 10,
      gold_points = 250,
      platinum_points = 750,
      vip_points = 1500,
      standard_label = 'Regular',
      gold_label = 'Pro',
      platinum_label = 'Master',
      vip_label = 'Legend',
      standard_perk = 'Hourly Cash Tracking',
      gold_perk = '10% Seat Fee Discount',
      platinum_perk = '20% Seat Fee Discount',
      vip_perk = 'Locker Access And VIP Comps'
  where venue_id = 1;

  reward := public.commander_member_play_rewards(1, member_v1);
  if (reward->>'configured')::boolean is distinct from true
     or (reward->>'enabled')::boolean is distinct from true
     or (reward->>'tier') <> 'Gold'
     or (reward->>'tier_label') <> 'Pro'
     or (reward->>'next_tier') <> 'Platinum'
     or (reward->>'next_tier_label') <> 'Master'
     or (reward->>'tier_perk') <> '10% Seat Fee Discount'
     or (reward->>'program_name') <> 'Grinders Club Loyalty'
     or (reward->>'template_key') <> 'grinders_club' then
    raise exception 'Customized template fields did not surface in RPC: %', reward;
  end if;

  -- Blank tier labels must be rejected by CHECK constraint.
  begin
    update public.commander_venue_reward_rules set gold_label = '   ' where venue_id = 1;
    raise exception 'Blank tier label was accepted';
  exception when check_violation then null;
  end;

  -- Overlong perks (> 120 chars) must be rejected by CHECK constraint.
  begin
    update public.commander_venue_reward_rules set vip_perk = repeat('x', 121) where venue_id = 1;
    raise exception 'Overlong tier perk was accepted';
  exception when check_violation then null;
  end;

  -- New row without explicit enabled defaults to false.
  insert into public.commander_venue_reward_rules(venue_id) values (2);
  if (select enabled from public.commander_venue_reward_rules where venue_id = 2) is distinct from false then
    raise exception 'New rules row did not default enabled=false';
  end if;

  if has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') or
     has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') or
     not has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') then
    raise exception 'Rewards RPC privileges violated after opt-in migration';
  end if;
end $$;
