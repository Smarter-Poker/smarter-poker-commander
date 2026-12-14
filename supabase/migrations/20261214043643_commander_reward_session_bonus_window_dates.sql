-- @live-proof: has_function_privilege('service_role',to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'),'EXECUTE') AND position('generate_series(0,' in pg_get_functiondef(to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'))) > 0
-- Fix (2026-12-14): bonus windows were measured in the database server's own
-- time zone instead of the venue's.
--
-- commander_reward_session_bonus walked the local days of a session with
-- generate_series(date, date, interval). Postgres resolves that call to the
-- timestamptz version, so each "day" was midnight in the SERVER's time zone
-- (UTC on Supabase), and "(day + start) at time zone venue_tz" then turned it
-- the wrong way, into a timestamp without zone. A 10:00-11:00 Chicago window
-- landed six hours off, so a session inside the window earned no window bonus.
-- The proof passed on a machine set to Chicago time and failed in CI, which
-- runs in UTC like production.
--
-- The days are now walked as plain dates (date + integer), so
-- "(date + time) at time zone venue_tz" is the venue's wall-clock instant
-- whatever the server time zone is. Nothing else in the function changes. No
-- bonus has been paid by this function in production yet (the code that calls
-- it has not shipped), so there is nothing to correct after the fact.
begin;
set local lock_timeout = '5s';

create or replace function public.commander_reward_session_bonus(p_venue bigint, p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  s public.commander_table_sessions%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  tz text;
  wall numeric;
  active numeric;
  ratio numeric;
  window_seconds numeric := 0;
  window_bonus numeric := 0;
  w jsonb;
  mult numeric;
  game_mult numeric := 1;
  t_game text;
  t_stakes text;
  g jsonb;
  bonus integer;
  streak_key text;
  days_played integer;
  awarded jsonb := '[]'::jsonb;
begin
  select * into s from public.commander_table_sessions where id=p_session and venue_id=p_venue;
  if not found or s.member_id is null or s.ended_at is null or s.status not in ('ended','expired') then
    return jsonb_build_object('awarded', awarded, 'skipped', 'not an ended member session');
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled then
    return jsonb_build_object('awarded', awarded, 'skipped', 'rewards off');
  end if;
  tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id=p_venue),''),'America/Chicago');

  wall := greatest(0, extract(epoch from s.ended_at - s.started_at));
  active := least(greatest(0, wall - 60*greatest(0,coalesce(s.total_paused_minutes,0))), 3600.0*coalesce(r.max_session_hours,24));
  if active <= 0 or wall <= 0 then
    return jsonb_build_object('awarded', awarded, 'skipped', 'no active time');
  end if;
  ratio := active / wall;

  -- 1. Scheduled windows: active seconds inside each window, by local day.
  for w in select * from jsonb_array_elements(coalesce(r.promo_schedule,'[]'::jsonb)) loop
    mult := least(5, greatest(1, coalesce((w->>'multiplier')::numeric, 1)));
    continue when mult <= 1;
    select coalesce(sum(greatest(0, extract(epoch from
             least(s.ended_at, (d + (w->>'end')::time + case when (w->>'end')::time <= (w->>'start')::time then interval '1 day' else interval '0' end) at time zone tz)
           - greatest(s.started_at, (d + (w->>'start')::time) at time zone tz)))), 0)
      into window_seconds
      from (select (timezone(tz, s.started_at))::date - 1 + i as d
              from generate_series(0, (timezone(tz, s.ended_at))::date - (timezone(tz, s.started_at))::date + 1) as i) days
     where extract(isodow from d)::int = any (
       select jsonb_array_elements_text(coalesce(w->'days','[]'::jsonb))::int);
    window_bonus := window_bonus + window_seconds * ratio * coalesce(r.points_per_hour,0) / 3600.0 * (mult - 1);
  end loop;

  -- 2. Game multiplier from the table the session ended on (highest match).
  select lower(coalesce(t.game_type,'')), lower(replace(coalesce(t.stakes,''),' ',''))
    into t_game, t_stakes
    from public.commander_tables t where t.venue_id=p_venue and t.table_number=s.table_number limit 1;
  for g in select * from jsonb_array_elements(coalesce(r.game_multipliers,'[]'::jsonb)) loop
    mult := least(5, greatest(1, coalesce((g->>'multiplier')::numeric, 1)));
    if (nullif(trim(coalesce(g->>'game_type','')),'') is null or lower(trim(g->>'game_type')) = t_game)
       and (nullif(trim(coalesce(g->>'stakes','')),'') is null or lower(replace(g->>'stakes',' ','')) = t_stakes)
       and (nullif(trim(coalesce(g->>'game_type','')),'') is not null or nullif(trim(coalesce(g->>'stakes','')),'') is not null)
       and mult > game_mult then
      game_mult := mult;
    end if;
  end loop;

  bonus := floor(window_bonus + active * coalesce(r.points_per_hour,0) / 3600.0 * (game_mult - 1))::integer;
  if bonus > 0 then
    insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
      values (p_venue, s.member_id, bonus, 'auto:session:'||s.id,
        left(concat_ws(' + ',
          case when window_bonus >= 1 then 'Bonus Window' end,
          case when game_mult > 1 then format('%sx Game', trim(to_char(game_mult,'FM9.99'))) end), 200),
        'Rewards')
      on conflict (venue_id, source) where source like 'auto:%' do nothing;
    if found then awarded := awarded || jsonb_build_object('kind','session','points',bonus); end if;
  end if;

  -- 3. Play streak for this week.
  if coalesce(r.streak_days,0) > 0 and coalesce(r.streak_bonus,0) > 0 then
    streak_key := 'auto:streak:'||s.member_id||':'||to_char(timezone(tz, s.ended_at),'IYYY-IW');
    select count(distinct (timezone(tz, x.started_at))::date) into days_played
      from public.commander_table_sessions x
     where x.venue_id=p_venue and x.member_id=s.member_id and x.status in ('ended','expired')
       and to_char(timezone(tz, x.started_at),'IYYY-IW') = to_char(timezone(tz, s.ended_at),'IYYY-IW');
    if days_played >= r.streak_days then
      insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
        values (p_venue, s.member_id, r.streak_bonus, streak_key, format('Play Streak: %s Days This Week', r.streak_days), 'Rewards')
        on conflict (venue_id, source) where source like 'auto:%' do nothing;
      if found then awarded := awarded || jsonb_build_object('kind','streak','points',r.streak_bonus); end if;
    end if;
  end if;

  return jsonb_build_object('awarded', awarded);
end $function$;



revoke all on function public.commander_reward_session_bonus(bigint,uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_session_bonus(bigint,uuid) to service_role;

commit;
