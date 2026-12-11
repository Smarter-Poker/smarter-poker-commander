do $$
declare member uuid := '10000000-0000-4000-8000-000000000001';
declare reward jsonb;
begin
  if (select array_agg(tier order by tier) from public.commander_membership_plans where is_active) <> array['monthly'] then
    raise exception 'Only ordinary active plans may remain in checkout';
  end if;
  if (select count(*) from public.commander_membership_plans) <> 4 then raise exception 'Historical plans must remain'; end if;
  begin
    update public.commander_membership_plans set is_active = true where tier = 'vip';
    raise exception 'Legacy VIP reactivation succeeded';
  exception when check_violation then null;
  end;
  begin
    insert into public.commander_membership_plans values (1, 'custom', 'Platinum Reward Tier', true, null);
    raise exception 'New rewards alias was saleable';
  exception when check_violation then null;
  end;
  reward := public.commander_member_play_rewards(1, member);
  if reward is distinct from '{"enabled":true,"hours":5,"points":50,"tier":"Standard","next_tier":"Gold","points_to_next":50}'::jsonb then
    raise exception 'Incorrect combined eligible time: %', reward;
  end if;
  if public.commander_member_play_rewards(2, member) is not null then raise exception 'Wrong-venue data returned'; end if;
  if (public.commander_member_play_rewards(1, '10000000-0000-4000-8000-000000000003')->>'points') <> '0' then
    raise exception 'Member with no sessions did not start at zero';
  end if;
  insert into public.commander_venue_reward_rules(venue_id, points_per_hour, gold_points, platinum_points, vip_points)
    values(1,20,50,100,150);
  reward := public.commander_member_play_rewards(1, member);
  if reward is distinct from '{"enabled":true,"hours":5,"points":100,"tier":"Platinum","next_tier":"VIP","points_to_next":50}'::jsonb then
    raise exception 'Custom tier threshold not applied: %', reward;
  end if;
  update public.commander_venue_reward_rules set points_per_hour = 30 where venue_id = 1;
  if (public.commander_member_play_rewards(1, member)->>'tier') <> 'VIP' then raise exception 'VIP threshold not applied'; end if;
  update public.commander_venue_reward_rules set enabled = false where venue_id = 1;
  reward := public.commander_member_play_rewards(1, member);
  if reward is distinct from '{"enabled":false,"hours":5,"points":0,"tier":"Standard","next_tier":null,"points_to_next":0}'::jsonb then
    raise exception 'Disabled rule still earns points: %', reward;
  end if;
  if has_table_privilege('authenticated','public.commander_venue_reward_rules','update') or
     has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','execute') or
     has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','execute') or
     not has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','execute') then
    raise exception 'Rewards grants violated';
  end if;
end $$;

set role service_role;
do $$ begin
  if (public.commander_member_play_rewards(1, '10000000-0000-4000-8000-000000000001')->>'hours')::numeric <> 5 then
    raise exception 'Service invoker could not read eligible play';
  end if;
end $$;
reset role;

-- Exercise the occupied/paused/resumed/closed transitions as the real service
-- writer, including the waitlist mirror shape and a mismatched venue identity.
insert into public.commander_tables values ('20000000-0000-4000-8000-000000000001',1,9);
insert into public.commander_games values ('30000000-0000-4000-8000-000000000001',1,'20000000-0000-4000-8000-000000000001','waiting');
insert into public.commander_seats values ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',1,'2026-01-01','occupied');

set role authenticated;
insert into public.commander_table_seats values(1,9,7,'10000000-0000-4000-8000-000000000001',now(),'occupied',null,0);
reset role;
set role service_role;
insert into public.commander_table_seats values(1,9,1,null,'2026-01-01','occupied',null,0);
insert into public.commander_table_seats values(1,9,2,'10000000-0000-4000-8000-000000000002',now(),'occupied',null,0);
update public.commander_table_seats set missed_blinds=1 where venue_id=1 and table_number=9 and seat_number=1;
update public.commander_table_seats set away_status='paused' where venue_id=1 and table_number=9 and seat_number=1;
update public.commander_table_seats set away_status=null where venue_id=1 and table_number=9 and seat_number=1;
delete from public.commander_table_seats where venue_id=1 and table_number=9 and seat_number=1;
do $$ begin
  if (select count(*) from public.commander_reward_seat_intervals) <> 2 or
     exists(select from public.commander_reward_seat_intervals where ended_at is null or member_id <> '10000000-0000-4000-8000-000000000001') then
    raise exception 'Seat lifecycle should record each active stint once and only for the verified local member';
  end if;
end $$;
reset role;

-- Jan 1 fixture coverage: timed seat covers hour 4 through 6 including its
-- pauses. Untimed only adds the hour from 6 through 7 (duplicate records union).
insert into public.commander_reward_seat_intervals(venue_id,table_number,seat_number,member_id,started_at,ended_at)
values
 (1,8,1,'10000000-0000-4000-8000-000000000001','2026-01-01 04:00+00','2026-01-01 07:00+00'),
 (1,9,1,'10000000-0000-4000-8000-000000000001','2026-01-01 04:00+00','2026-01-01 07:00+00'),
 (1,8,2,'10000000-0000-4000-8000-000000000001','2026-01-01 09:00+00','2026-01-01 10:00+00'),
 (1,9,3,'10000000-0000-4000-8000-000000000001','2026-01-01 10:00+00',null),
 (2,9,3,'10000000-0000-4000-8000-000000000001','2026-01-01 10:00+00','2026-01-02 10:00+00');
set role service_role;
update public.commander_venue_reward_rules set enabled=true,points_per_hour=10 where venue_id=1;
do $$ begin
  if (public.commander_member_play_rewards(1,'10000000-0000-4000-8000-000000000001')->>'points')::integer <> 60 then
    raise exception 'Untimed and timed records did not combine without duplication';
  end if;
end $$;
reset role;
