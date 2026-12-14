-- Proof for 20261214133941_commander_floor_host_alerts_and_tier_badges.sql (scripts/ci/test-floor-host-alerts.sh).
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

insert into public.commander_members (id, venue_id, first_name, last_name, membership_status)
values ('81000000-0000-4000-8000-000000000001', 1, 'Vee', 'Ipp', 'active'),
       ('81000000-0000-4000-8000-000000000002', 1, 'Std', 'Ard', 'active'),
       ('81000000-0000-4000-8000-000000000003', 2, 'Other', 'Room', 'active');
insert into public.commander_reward_point_adjustments (venue_id, member_id, points_delta, source, reason)
values (1, '81000000-0000-4000-8000-000000000001', 600, 'manager_bonus', 'proof');
update public.commander_venue_reward_rules set enabled = true, tier_count = 4, gold_points = 100, platinum_points = 250, vip_points = 500
 where venue_id = 1;

do $$
declare
  vip uuid := '81000000-0000-4000-8000-000000000001';
  std uuid := '81000000-0000-4000-8000-000000000002';
  other uuid := '81000000-0000-4000-8000-000000000003';
  r jsonb;
  many uuid[];
begin
  -- 1. Batched tiers match the single-member evaluation, for this room only.
  r := public.commander_member_earned_tiers(1, array[vip, std, other, gen_random_uuid(), null]);
  perform pg_temp.check(r ? vip::text and r ? std::text, 'both room members answered');
  perform pg_temp.check(not (r ? other::text), 'a member of another room is never answered');
  perform pg_temp.check((select count(*) from jsonb_object_keys(r)) = 2, 'unknown and null ids are absent');
  perform pg_temp.check(r->vip::text->>'tier' = public.commander_member_play_rewards(1, vip)->>'tier', 'batch tier equals the single evaluation');
  perform pg_temp.check(r->vip::text->>'tier' = 'VIP', 'bonus points reach VIP');
  perform pg_temp.check(r->std::text->>'tier' = 'Standard', 'no play stays Standard');
  perform pg_temp.check((r->vip::text->>'enabled')::boolean, 'enabled flag carried');
  perform pg_temp.check(public.commander_member_earned_tiers(1, null) = '{}'::jsonb, 'null list answers empty');
  select array_agg(gen_random_uuid()) into many from generate_series(1, 250);
  many := many || vip;
  perform pg_temp.check(not (public.commander_member_earned_tiers(1, many) ? vip::text), 'ids past 200 are not evaluated');

  -- 2. One alert per member, business day and kind.
  insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, tier_label, tier_color, member_name, perks)
  values (1, vip, '2026-12-14', 'arrival', 'VIP', 'VIP', '#0C55C0', 'Vee Ipp', '["Priority Waitlist"]');
  insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, member_name)
  values (1, vip, '2026-12-14', 'arrival', 'VIP', 'Vee Ipp')
  on conflict (venue_id, member_id, business_date, kind) do nothing;
  perform pg_temp.check((select count(*) = 1 from public.commander_host_alerts where member_id = vip and kind = 'arrival'), 'second arrival the same day is not raised');
  insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, member_name)
  values (1, vip, '2026-12-14', 'tier_up', 'VIP', 'Vee Ipp'), (1, vip, '2026-12-15', 'arrival', 'VIP', 'Vee Ipp');
  perform pg_temp.check((select count(*) = 3 from public.commander_host_alerts where member_id = vip), 'other kinds and other days are separate alerts');

  -- 3. Bad rows are refused.
  begin
    insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier) values (1, vip, '2026-12-16', 'walk_in', 'VIP');
    raise exception 'FAILED: unknown kind accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, tier_color) values (1, vip, '2026-12-16', 'arrival', 'VIP', 'red');
    raise exception 'FAILED: non-hex colour accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.commander_host_alerts (venue_id, member_id, business_date, kind, tier, perks) values (1, vip, '2026-12-16', 'arrival', 'VIP', '{}');
    raise exception 'FAILED: non-array perks accepted';
  exception when check_violation then null;
  end;

  -- 4. Privileges: service role only; RLS on.
  perform pg_temp.check((select relrowsecurity from pg_class where oid = 'public.commander_host_alerts'::regclass), 'RLS enabled');
  perform pg_temp.check(not has_table_privilege('anon', 'public.commander_host_alerts', 'SELECT'), 'anon cannot read');
  perform pg_temp.check(not has_table_privilege('authenticated', 'public.commander_host_alerts', 'SELECT'), 'authenticated cannot read');
  perform pg_temp.check(not has_table_privilege('authenticated', 'public.commander_host_alerts', 'INSERT'), 'authenticated cannot write');
  perform pg_temp.check(has_table_privilege('service_role', 'public.commander_host_alerts', 'UPDATE'), 'service role acknowledges');
  perform pg_temp.check(not has_table_privilege('service_role', 'public.commander_host_alerts', 'DELETE'), 'alerts are never deleted by the API');
  perform pg_temp.check(not has_function_privilege('anon', 'public.commander_member_earned_tiers(bigint,uuid[])', 'EXECUTE'), 'anon cannot call');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_member_earned_tiers(bigint,uuid[])', 'EXECUTE'), 'authenticated cannot call');
end $$;

-- 5. A real anon session is refused.
set role anon;
do $$ begin
  perform public.commander_member_earned_tiers(1, array['81000000-0000-4000-8000-000000000001'::uuid]);
  raise exception 'FAILED: anon executed commander_member_earned_tiers';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform count(*) from public.commander_host_alerts;
  raise exception 'FAILED: anon read commander_host_alerts';
exception when insufficient_privilege then null;
end $$;
reset role;
