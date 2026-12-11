-- Runs after venue-membership-rewards-proof.sql: member 1 holds 6 credited
-- hours at venue 1 and the venue rule row pays 10 points per hour.
do $$
declare member uuid := '10000000-0000-4000-8000-000000000001';
declare reward jsonb;
begin
  if (select max_session_hours from public.commander_venue_reward_rules where venue_id = 1) <> 24 then
    raise exception 'Existing rule rows must receive the 24 hour default';
  end if;
  if (public.commander_member_play_rewards(1, member)->>'hours')::numeric <> 6 then
    raise exception 'Replacing the function changed already-correct history';
  end if;

  -- Paid time that ran out is finished play.
  insert into public.commander_table_sessions(venue_id, member_id, started_at, ended_at, status)
  values (1, member, '2026-01-02 00:00+00', '2026-01-02 03:00+00', 'expired');
  reward := public.commander_member_play_rewards(1, member);
  if (reward->>'hours')::numeric <> 9 or (reward->>'points')::integer <> 90 then
    raise exception 'An expired session did not earn: %', reward;
  end if;

  -- A clock left running for 40 hours counts for the default 24.
  insert into public.commander_table_sessions(venue_id, member_id, started_at, ended_at, status)
  values (1, member, '2026-01-03 00:00+00', '2026-01-04 16:00+00', 'ended');
  if (public.commander_member_play_rewards(1, member)->>'hours')::numeric <> 33 then
    raise exception 'Default session cap not applied: %', public.commander_member_play_rewards(1, member);
  end if;

  -- The venue tightens the cap; history follows on the next read.
  update public.commander_venue_reward_rules set max_session_hours = 8 where venue_id = 1;
  if (public.commander_member_play_rewards(1, member)->>'hours')::numeric <> 17 then
    raise exception 'Venue session cap not applied: %', public.commander_member_play_rewards(1, member);
  end if;

  -- An untimed seat nobody cleared for 30 hours is capped the same way, and a
  -- seat period inside the long timed session adds nothing to it.
  insert into public.commander_reward_seat_intervals(venue_id,table_number,seat_number,member_id,started_at,ended_at)
  values (1,8,4,member,'2026-01-10 00:00+00','2026-01-11 06:00+00'),
         (1,8,5,member,'2026-01-03 20:00+00','2026-01-04 10:00+00');
  reward := public.commander_member_play_rewards(1, member);
  if (reward->>'hours')::numeric <> 25 or (reward->>'points')::integer <> 250 then
    raise exception 'Untimed seat cap not applied: %', reward;
  end if;

  begin
    update public.commander_venue_reward_rules set max_session_hours = 0 where venue_id = 1;
    raise exception 'A zero hour cap was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.commander_venue_reward_rules set max_session_hours = 73 where venue_id = 1;
    raise exception 'A cap above 72 hours was accepted';
  exception when check_violation then null;
  end;
end $$;

set role service_role;
do $$ begin
  update public.commander_venue_reward_rules set max_session_hours = 12 where venue_id = 1;
  if (public.commander_member_play_rewards(1, '10000000-0000-4000-8000-000000000001')->>'hours')::numeric <> 33 then
    raise exception 'Service role could not set and read the session cap';
  end if;
end $$;
reset role;
