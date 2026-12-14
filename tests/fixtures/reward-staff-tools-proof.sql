-- Proof for 20261214044512_commander_reward_staff_tools.sql (scripts/ci/test-reward-staff-tools.sh).
-- Runs after reward-loyalty-proof.sql, on the members, sessions and bonuses it left at venue 1.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

insert into public.poker_venues (id) select 2 where not exists (select 1 from public.poker_venues where id = 2);
insert into public.commander_members (id, venue_id, first_name, last_name, membership_status)
values ('41000000-0000-4000-8000-000000000001', 1, 'Ban', 'Ned', 'banned'),
       ('41000000-0000-4000-8000-000000000002', 2, 'Other', 'Club', 'active');

do $$
declare
  mo uuid := '40000000-0000-4000-8000-000000000001';
  banned uuid := '41000000-0000-4000-8000-000000000001';
  other uuid := '41000000-0000-4000-8000-000000000002';
  actor uuid := '30000000-0000-4000-8000-000000000001';
  op uuid := gen_random_uuid();
  r jsonb; n integer; total integer; rev uuid; ver uuid; gold_before integer;
begin
  -- 1. Earned tiers: every venue-1 member lands in exactly one tier filter; none from venue 2.
  update public.commander_venue_reward_rules set gold_points = 30, platinum_points = 1000, vip_points = 5000, tier5_points = 900000 where venue_id = 1;
  perform pg_temp.check((select tier = 'Gold' and points >= 30 from public.commander_venue_member_earned_tiers(1) where member_id = mo), 'Mo is Gold with his points');
  perform pg_temp.check(not exists (select 1 from public.commander_venue_member_earned_tiers(1) where member_id = other), 'other club excluded');
  select count(*) into total from public.commander_members where venue_id = 1;
  select count(*) into n from (
    select id from public.commander_members_by_earned_tier(1, 'Standard')
    union all select id from public.commander_members_by_earned_tier(1, 'Gold')
    union all select id from public.commander_members_by_earned_tier(1, 'Platinum')
    union all select id from public.commander_members_by_earned_tier(1, 'VIP')
    union all select id from public.commander_members_by_earned_tier(1, 'Tier5')) s;
  perform pg_temp.check(n = total, 'each member is in exactly one tier');
  perform pg_temp.check(exists (select 1 from public.commander_members_by_earned_tier(1, 'Gold') where id = mo), 'Gold filter finds Mo');
  perform pg_temp.check(exists (select 1 from public.commander_members_by_earned_tier(1, 'Standard') where id = banned), 'members with no play are Standard');
  -- Almost Next Tier: put Platinum within one hour of Mo's points.
  update public.commander_venue_reward_rules set platinum_points = (select points + 5 from public.commander_venue_member_earned_tiers(1) where member_id = mo) where venue_id = 1;
  perform pg_temp.check(exists (select 1 from public.commander_members_by_earned_tier(1, 'almost_next') where id = mo), 'almost next finds Mo');
  update public.commander_venue_reward_rules set platinum_points = 100000, vip_points = 200000, tier5_points = 900000 where venue_id = 1;
  perform pg_temp.check(not exists (select 1 from public.commander_members_by_earned_tier(1, 'almost_next') where id = mo), 'far from next tier is not almost next');
  begin
    perform public.commander_members_by_earned_tier(1, 'Diamond');
    raise exception 'FAILED: unknown tier accepted';
  exception when others then if position('Valid Earned Tier' in sqlerrm) = 0 then raise; end if;
  end;

  -- 2. Bulk bonus: one row per member, banned and other-club skipped, replay pays nothing.
  r := public.commander_reward_bulk_bonus(1, array[mo, mo, banned, other], 40, 'Holiday Thanks', actor, 'Manager', op);
  perform pg_temp.check((r->>'granted')::int = 1 and (r->>'skipped')::int = 2, 'one granted, banned and other club skipped');
  perform pg_temp.check((select count(*) = 1 and sum(points_delta) = 40 from public.commander_reward_point_adjustments where operation_id = op), 'one manager_bonus row');
  perform pg_temp.check((select bool_and(source = 'manager_bonus' and created_by_staff_id = actor and created_by_name = 'Manager') from public.commander_reward_point_adjustments where operation_id = op), 'source and actor recorded');
  r := public.commander_reward_bulk_bonus(1, array[mo], 40, 'Holiday Thanks', actor, 'Manager', op);
  perform pg_temp.check((r->>'replayed')::boolean and (select count(*) = 1 from public.commander_reward_point_adjustments where operation_id = op), 'replay pays once');
  begin
    perform public.commander_reward_bulk_bonus(2, array[other], 40, 'x', actor, 'Manager', op);
    raise exception 'FAILED: operation reused across clubs';
  exception when unique_violation then null;
  end;
  begin
    perform public.commander_reward_bulk_bonus(1, (select array_agg(gen_random_uuid()) from generate_series(1, 501)), 1, 'x', actor, 'M', gen_random_uuid());
    raise exception 'FAILED: 501 members accepted';
  exception when others then if position('1 To 500' in sqlerrm) = 0 then raise; end if;
  end;
  begin
    perform public.commander_reward_bulk_bonus(1, array[mo], 0, 'x', actor, 'M', gen_random_uuid());
    raise exception 'FAILED: zero points accepted';
  exception when others then if position('1 To 100,000' in sqlerrm) = 0 then raise; end if;
  end;
  begin
    perform public.commander_reward_bulk_bonus(1, array[mo], 5, '  ', actor, 'M', gen_random_uuid());
    raise exception 'FAILED: blank reason accepted';
  exception when others then if position('Reason' in sqlerrm) = 0 then raise; end if;
  end;

  -- 3. Version history: an attributed save records the old row and clears attribution.
  delete from public.commander_venue_reward_rule_versions;
  select gold_points, revision into gold_before, rev from public.commander_venue_reward_rules where venue_id = 1;
  update public.commander_venue_reward_rules
     set gold_points = gold_before + 7, revision = gen_random_uuid(), changed_by_staff_id = actor, changed_by_name = 'Dana', changed_via = 'rules'
   where venue_id = 1;
  select id into ver from public.commander_venue_reward_rule_versions where venue_id = 1 order by seq desc limit 1;
  perform pg_temp.check((select (snapshot->>'gold_points')::int = gold_before and replaced_revision = rev and created_by_name = 'Dana'
                           and changed_via = 'rules' and (changes->'gold_points'->>'to')::int = gold_before + 7 and not changes ? 'revision'
                         from public.commander_venue_reward_rule_versions where id = ver), 'snapshot, diff and actor recorded');
  perform pg_temp.check((select changed_by_name = '' and changed_via = '' and changed_by_staff_id is null from public.commander_venue_reward_rules where venue_id = 1), 'attribution cleared on the live row');
  -- An update that changes nothing but the revision is not a version.
  update public.commander_venue_reward_rules set revision = gen_random_uuid() where venue_id = 1;
  perform pg_temp.check((select count(*) = 1 from public.commander_venue_reward_rule_versions where venue_id = 1), 'no-op update not recorded');

  -- 4. Restore: wrong revision refused, right revision writes old values back and records itself.
  begin
    perform public.commander_reward_rules_restore(1, ver, gen_random_uuid(), actor, 'Dana');
    raise exception 'FAILED: stale revision restored';
  exception when others then if position('Changed Since' in sqlerrm) = 0 then raise; end if;
  end;
  begin
    perform public.commander_reward_rules_restore(2, ver, gen_random_uuid(), actor, 'Dana');
    raise exception 'FAILED: another club restored this version';
  exception when others then if position('No Longer In The History' in sqlerrm) = 0 then raise; end if;
  end;
  select revision into rev from public.commander_venue_reward_rules where venue_id = 1;
  r := public.commander_reward_rules_restore(1, ver, rev, actor, 'Dana');
  perform pg_temp.check((select gold_points = gold_before and revision <> rev from public.commander_venue_reward_rules where venue_id = 1), 'old values restored under a new revision');
  perform pg_temp.check((select changed_via = 'restore' and restored_from = ver and created_by_name = 'Dana' and (snapshot->>'gold_points')::int = gold_before + 7
                         from public.commander_venue_reward_rule_versions where venue_id = 1 order by seq desc limit 1), 'restore recorded as a version');

  -- 5. Only the last 50 versions per venue are kept.
  for n in 1..60 loop
    update public.commander_venue_reward_rules set points_per_hour = 10 + (n % 2), revision = gen_random_uuid() where venue_id = 1;
  end loop;
  perform pg_temp.check((select count(*) = 50 from public.commander_venue_reward_rule_versions where venue_id = 1), 'history capped at 50');
end $$;

do $$ begin
  perform pg_temp.check(not has_table_privilege('authenticated', 'public.commander_venue_reward_rule_versions', 'SELECT'), 'history is server only');
  perform pg_temp.check(not has_table_privilege('service_role', 'public.commander_venue_reward_rule_versions', 'INSERT'), 'history is written by the trigger only');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_reward_bulk_bonus(bigint,uuid[],integer,text,uuid,text,uuid)', 'EXECUTE'), 'signed-in users cannot grant bonuses');
  perform pg_temp.check(not has_function_privilege('anon', 'public.commander_members_by_earned_tier(bigint,text)', 'EXECUTE'), 'anon cannot list tiers');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_reward_rules_restore(bigint,uuid,uuid,uuid,text)', 'EXECUTE'), 'signed-in users cannot restore');
end $$;
