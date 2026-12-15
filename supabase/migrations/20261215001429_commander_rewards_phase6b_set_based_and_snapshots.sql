-- @live-proof: has_function_privilege('service_role',to_regprocedure('public.commander_refresh_member_earned_snapshot(bigint,uuid)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_refresh_member_earned_snapshot(bigint,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_backfill_venue_earned_snapshots(bigint)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_venue_rewards_summary(bigint,jsonb)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_venue_member_earned_tiers(bigint)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_points_outstanding(bigint)'),'EXECUTE')
-- Club Commander Phase 6b: Set-Based Venue Summary, Earned Tiers, Outstanding Liability, Cached Snapshots & FMV Redemptions.

begin;
set local lock_timeout = '5s';

-- =============================================================================
-- 6. Set-Based Refactor of commander_venue_rewards_summary,
--    commander_venue_member_earned_tiers, and commander_reward_points_outstanding
--    (Zero CROSS JOIN LATERAL N+1 loops!)
-- =============================================================================

create or replace function public.commander_venue_rewards_summary(p_venue bigint, p_preview jsonb default null)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $function$
  with pf as (
    select (p_preview is not null and jsonb_typeof(p_preview) = 'object') as has_preview
  ), vtz as (
    select coalesce(
      nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''),
      'America/Chicago'
    ) as tz
  ), cfg_cur as (
    select
      coalesce(r.enabled, false) as enabled,
      coalesce(r.points_per_hour, 10) as points_per_hour,
      coalesce(r.gold_points, 100) as gold_points,
      coalesce(r.platinum_points, 250) as platinum_points,
      coalesce(r.vip_points, 500) as vip_points,
      coalesce(r.tier5_points, 1000) as tier5_points,
      greatest(3, least(5, coalesce(r.tier_count, 4))) as tier_count,
      3600::numeric * coalesce(r.max_session_hours, 24) as cap_seconds,
      coalesce(nullif(trim(r.standard_label), ''), 'Standard') as standard_label,
      coalesce(nullif(trim(r.gold_label), ''), 'Gold') as gold_label,
      coalesce(nullif(trim(r.platinum_label), ''), 'Platinum') as platinum_label,
      coalesce(nullif(trim(r.vip_label), ''), 'VIP') as vip_label,
      coalesce(nullif(trim(r.tier5_label), ''), 'Elite') as tier5_label,
      coalesce(r.reset_cadence, 'lifetime') as reset_cadence,
      coalesce(r.points_per_tournament, 0) as points_per_tournament,
      coalesce(r.promo_multiplier, 1.00) as promo_multiplier,
      coalesce(r.soft_landing_mode, 'none') as soft_landing_mode,
      greatest(0, least(50, coalesce(r.carryover_pct, 0))) as carryover_pct,
      case coalesce(r.reset_cadence, 'lifetime')
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      public.commander_prev_cadence_bucket(coalesce(r.reset_cadence, 'lifetime'), vtz.tz, statement_timestamp()) as prev_bucket
    from (select 1) _one
    cross join vtz
    left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  ), cfg_prev as (
    select
      coalesce((ov.j->>'enabled')::boolean, c.enabled) as enabled,
      coalesce((ov.j->>'points_per_hour')::integer, c.points_per_hour) as points_per_hour,
      coalesce((ov.j->>'gold_points')::integer, c.gold_points) as gold_points,
      coalesce((ov.j->>'platinum_points')::integer, c.platinum_points) as platinum_points,
      coalesce((ov.j->>'vip_points')::integer, c.vip_points) as vip_points,
      coalesce((ov.j->>'tier5_points')::integer, c.tier5_points) as tier5_points,
      greatest(3, least(5, coalesce((ov.j->>'tier_count')::integer, c.tier_count))) as tier_count,
      case when ov.j ? 'max_session_hours' then 3600::numeric * coalesce((ov.j->>'max_session_hours')::integer, 24) else c.cap_seconds end as cap_seconds,
      coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), c.reset_cadence) as reset_cadence,
      coalesce((ov.j->>'points_per_tournament')::integer, c.points_per_tournament) as points_per_tournament,
      coalesce((ov.j->>'promo_multiplier')::numeric, c.promo_multiplier) as promo_multiplier,
      coalesce(nullif(lower(trim(ov.j->>'soft_landing_mode')), ''), c.soft_landing_mode) as soft_landing_mode,
      greatest(0, least(50, coalesce((ov.j->>'carryover_pct')::integer, c.carryover_pct))) as carryover_pct,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), c.reset_cadence)
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      public.commander_prev_cadence_bucket(coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), c.reset_cadence), vtz.tz, statement_timestamp()) as prev_bucket
    from cfg_cur c
    cross join vtz
    cross join (select case when p_preview is not null and jsonb_typeof(p_preview) = 'object' then p_preview else '{}'::jsonb end as j) ov
  ), eligible_members as (
    select m.id, m.user_id, m.first_name, m.last_name, m.member_number, coalesce(m.membership_status, 'active') as membership_status
    from public.commander_members m
    where m.venue_id = p_venue
      and coalesce(m.membership_status, 'active') not in ('banned', 'self_excluded')
  ), active_ids as (
    select distinct member_id as id from public.commander_table_sessions where venue_id = p_venue and member_id is not null
    union
    select distinct member_id from public.commander_reward_seat_intervals where venue_id = p_venue and member_id is not null
    union
    select distinct member_id from public.commander_reward_point_adjustments where venue_id = p_venue and member_id is not null
    union
    select distinct member_id from public.commander_reward_season_archives where venue_id = p_venue
    union
    select distinct em.id
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join eligible_members em on (
      (em.user_id is not null and e.player_id = em.user_id)
      or e.player_id = em.id
      or (e.metadata is not null and e.metadata->>'member_id' = em.id::text)
    )
    where t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
  ), active_members as (
    select em.* from eligible_members em join active_ids ai on ai.id = em.id
  ), inactive_count as (
    select count(*)::integer as cnt from eligible_members em where not exists (select 1 from active_ids ai where ai.id = em.id)
  ), cur_ts as (
    select
      s.member_id,
      range_agg(tstzrange(greatest(s.started_at, c.window_start), coalesce(s.ended_at, statement_timestamp()), '[)')) as timed_mr,
      coalesce(range_agg(
        tstzrange(greatest(s.started_at, c.window_start), greatest(s.started_at, c.window_start) + calc.active_sec * interval '1 second', '[)')
      ) filter (where calc.active_sec > 0), '{}'::tstzmultirange) as active_mr
    from public.commander_table_sessions s
    join active_members am on am.id = s.member_id
    cross join cfg_cur c
    cross join lateral (
      select case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
        extract(epoch from s.ended_at - greatest(s.started_at, c.window_start)),
        greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, c.window_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
          - case when s.paused_at is null then 0 else
            greatest(0, extract(epoch from s.ended_at - greatest(greatest(s.started_at, c.window_start), s.paused_at))) end),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        c.cap_seconds
      ) else 0 end as active_sec
    ) calc
    where s.venue_id = p_venue
      and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
      and coalesce(s.ended_at, statement_timestamp()) > c.window_start
    group by s.member_id
  ), cur_occ as (
    select
      s.member_id,
      range_agg(tstzrange(
        greatest(s.started_at, c.window_start),
        least(s.ended_at, greatest(s.started_at, c.window_start) + c.cap_seconds * interval '1 second'),
        '[)'
      )) as occ_mr
    from public.commander_reward_seat_intervals s
    join active_members am on am.id = s.member_id
    cross join cfg_cur c
    where s.venue_id = p_venue
      and s.ended_at > s.started_at
      and s.ended_at > c.window_start
      and s.ended_at <= statement_timestamp()
    group by s.member_id
  ), cur_tourney as (
    select am.id as member_id, count(*)::integer as entry_count
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join active_members am on (
      (am.user_id is not null and e.player_id = am.user_id)
      or e.player_id = am.id
      or (e.metadata is not null and e.metadata->>'member_id' = am.id::text)
    )
    cross join cfg_cur c
    where t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
      and coalesce(e.registered_at, e.created_at) >= c.window_start
      and coalesce(e.registered_at, e.created_at) <= statement_timestamp()
    group by am.id
  ), cur_adj as (
    select
      a.member_id,
      coalesce(sum(case when c.reset_cadence = 'lifetime' or a.created_at >= c.window_start then a.points_delta else 0 end), 0)::integer as bonus_points,
      coalesce(max(
        case when a.floor_tier is not null and (a.floor_expires_at is null or a.floor_expires_at > statement_timestamp()) then
          case a.floor_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1 else 0 end
        else 0 end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join active_members am on am.id = a.member_id
    cross join cfg_cur c
    where a.venue_id = p_venue
    group by a.member_id
  ), cur_arch as (
    select
      sa.member_id,
      case when c.enabled and c.reset_cadence <> 'lifetime' and c.soft_landing_mode = 'carryover_pct' and c.carryover_pct > 0
           then greatest(coalesce(sa.carryover_points, 0), floor(coalesce(sa.final_points, 0) * c.carryover_pct / 100.0)::integer)
           else 0 end as carryover_points,
      case when c.enabled and c.reset_cadence <> 'lifetime' and c.soft_landing_mode = 'drop_one_tier' then
        case coalesce(sa.soft_landing_tier, '')
          when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1
          else greatest(1, (case sa.final_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end) - 1)
        end
      else 0 end as soft_rank
    from public.commander_reward_season_archives sa
    join active_members am on am.id = sa.member_id
    cross join cfg_cur c
    where sa.venue_id = p_venue and c.prev_bucket is not null and sa.cadence_bucket = c.prev_bucket
  ), evaluated as (
    select
      am.id,
      am.first_name,
      am.last_name,
      am.member_number,
      am.membership_status,
      c.enabled,
      pts.tot_pts as cur_points,
      rnk.eff_rank as cur_rank,
      case rnk.eff_rank when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard' end as cur_tier,
      case rnk.eff_rank when 5 then c.tier5_label when 4 then c.vip_label when 3 then c.platinum_label when 2 then c.gold_label else c.standard_label end as cur_tier_label,
      case when not c.enabled or rnk.eff_rank >= c.tier_count then null else rnk.eff_rank + 1 end as next_rank,
      c.points_per_hour,
      c.promo_multiplier,
      c.gold_points, c.platinum_points, c.vip_points, c.tier5_points,
      c.gold_label, c.platinum_label, c.vip_label, c.tier5_label
    from active_members am
    cross join cfg_cur c
    left join cur_ts ts on ts.member_id = am.id
    left join cur_occ oc on oc.member_id = am.id
    left join cur_tourney tr on tr.member_id = am.id
    left join cur_adj adj on adj.member_id = am.id
    left join cur_arch arch on arch.member_id = am.id
    cross join lateral (
      select public.commander_multirange_seconds(
        (coalesce(oc.occ_mr, '{}'::tstzmultirange) - coalesce(ts.timed_mr, '{}'::tstzmultirange))
        + coalesce(ts.active_mr, '{}'::tstzmultirange)
      ) as play_sec
    ) sec
    cross join lateral (
      select case when c.enabled then greatest(0,
        floor((sec.play_sec * c.points_per_hour / 3600.0) * c.promo_multiplier)::integer
        + coalesce(tr.entry_count, 0) * c.points_per_tournament
        + coalesce(adj.bonus_points, 0)
        + coalesce(arch.carryover_points, 0)
      ) else 0 end as tot_pts
    ) pts
    cross join lateral (
      select case when not c.enabled then 1 else greatest(
        case
          when c.tier_count >= 5 and pts.tot_pts >= c.tier5_points then 5
          when c.tier_count >= 4 and pts.tot_pts >= c.vip_points then 4
          when pts.tot_pts >= c.platinum_points then 3
          when pts.tot_pts >= c.gold_points then 2
          else 1
        end,
        least(greatest(coalesce(adj.floor_rank, 0), coalesce(arch.soft_rank, 0)), c.tier_count)
      ) end as eff_rank
    ) rnk
  ), prev_ts as (
    select
      s.member_id,
      range_agg(tstzrange(greatest(s.started_at, p.window_start), coalesce(s.ended_at, statement_timestamp()), '[)')) as timed_mr,
      coalesce(range_agg(
        tstzrange(greatest(s.started_at, p.window_start), greatest(s.started_at, p.window_start) + calc.active_sec * interval '1 second', '[)')
      ) filter (where calc.active_sec > 0), '{}'::tstzmultirange) as active_mr
    from public.commander_table_sessions s
    join active_members am on am.id = s.member_id
    cross join pf
    cross join cfg_prev p
    cross join lateral (
      select case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
        extract(epoch from s.ended_at - greatest(s.started_at, p.window_start)),
        greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, p.window_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
          - case when s.paused_at is null then 0 else
            greatest(0, extract(epoch from s.ended_at - greatest(greatest(s.started_at, p.window_start), s.paused_at))) end),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        p.cap_seconds
      ) else 0 end as active_sec
    ) calc
    where pf.has_preview
      and s.venue_id = p_venue
      and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
      and coalesce(s.ended_at, statement_timestamp()) > p.window_start
    group by s.member_id
  ), prev_occ as (
    select
      s.member_id,
      range_agg(tstzrange(
        greatest(s.started_at, p.window_start),
        least(s.ended_at, greatest(s.started_at, p.window_start) + p.cap_seconds * interval '1 second'),
        '[)'
      )) as occ_mr
    from public.commander_reward_seat_intervals s
    join active_members am on am.id = s.member_id
    cross join pf
    cross join cfg_prev p
    where pf.has_preview
      and s.venue_id = p_venue
      and s.ended_at > s.started_at
      and s.ended_at > p.window_start
      and s.ended_at <= statement_timestamp()
    group by s.member_id
  ), prev_tourney as (
    select am.id as member_id, count(*)::integer as entry_count
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join active_members am on (
      (am.user_id is not null and e.player_id = am.user_id)
      or e.player_id = am.id
      or (e.metadata is not null and e.metadata->>'member_id' = am.id::text)
    )
    cross join pf
    cross join cfg_prev p
    where pf.has_preview
      and t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
      and coalesce(e.registered_at, e.created_at) >= p.window_start
      and coalesce(e.registered_at, e.created_at) <= statement_timestamp()
    group by am.id
  ), prev_adj as (
    select
      a.member_id,
      coalesce(sum(case when p.reset_cadence = 'lifetime' or a.created_at >= p.window_start then a.points_delta else 0 end), 0)::integer as bonus_points,
      coalesce(max(
        case when a.floor_tier is not null and (a.floor_expires_at is null or a.floor_expires_at > statement_timestamp()) then
          case a.floor_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1 else 0 end
        else 0 end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join active_members am on am.id = a.member_id
    cross join pf
    cross join cfg_prev p
    where pf.has_preview and a.venue_id = p_venue
    group by a.member_id
  ), prev_arch as (
    select
      sa.member_id,
      case when p.enabled and p.reset_cadence <> 'lifetime' and p.soft_landing_mode = 'carryover_pct' and p.carryover_pct > 0
           then greatest(coalesce(sa.carryover_points, 0), floor(coalesce(sa.final_points, 0) * p.carryover_pct / 100.0)::integer)
           else 0 end as carryover_points,
      case when p.enabled and p.reset_cadence <> 'lifetime' and p.soft_landing_mode = 'drop_one_tier' then
        case coalesce(sa.soft_landing_tier, '')
          when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1
          else greatest(1, (case sa.final_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end) - 1)
        end
      else 0 end as soft_rank
    from public.commander_reward_season_archives sa
    join active_members am on am.id = sa.member_id
    cross join pf
    cross join cfg_prev p
    where pf.has_preview and sa.venue_id = p_venue and p.prev_bucket is not null and sa.cadence_bucket = p.prev_bucket
  ), preview_eval as (
    select
      ev.id,
      ev.cur_rank,
      case when not pf.has_preview then ev.cur_rank else
        case when not p.enabled then 1 else greatest(
          case
            when p.tier_count >= 5 and ppts.tot_pts >= p.tier5_points then 5
            when p.tier_count >= 4 and ppts.tot_pts >= p.vip_points then 4
            when ppts.tot_pts >= p.platinum_points then 3
            when ppts.tot_pts >= p.gold_points then 2
            else 1
          end,
          least(greatest(coalesce(padj.floor_rank, 0), coalesce(parch.soft_rank, 0)), p.tier_count)
        ) end
      end as new_rank
    from evaluated ev
    cross join pf
    cross join cfg_prev p
    left join prev_ts pts_r on pts_r.member_id = ev.id
    left join prev_occ poc on poc.member_id = ev.id
    left join prev_tourney ptr on ptr.member_id = ev.id
    left join prev_adj padj on padj.member_id = ev.id
    left join prev_arch parch on parch.member_id = ev.id
    cross join lateral (
      select case when not pf.has_preview then 0::numeric else public.commander_multirange_seconds(
        (coalesce(poc.occ_mr, '{}'::tstzmultirange) - coalesce(pts_r.timed_mr, '{}'::tstzmultirange))
        + coalesce(pts_r.active_mr, '{}'::tstzmultirange)
      ) end as play_sec
    ) psec
    cross join lateral (
      select case when pf.has_preview and p.enabled then greatest(0,
        floor((psec.play_sec * p.points_per_hour / 3600.0) * p.promo_multiplier)::integer
        + coalesce(ptr.entry_count, 0) * p.points_per_tournament
        + coalesce(padj.bonus_points, 0)
        + coalesce(parch.carryover_points, 0)
      ) else 0 end as tot_pts
    ) ppts
  ), cur_dist as (
    select
      (select cnt from inactive_count) + count(*) filter (where cur_rank = 1) as std_cnt,
      count(*) filter (where cur_rank = 2) as gold_cnt,
      count(*) filter (where cur_rank = 3) as plat_cnt,
      count(*) filter (where cur_rank = 4) as vip_cnt,
      count(*) filter (where cur_rank = 5) as t5_cnt,
      count(*) filter (where cur_rank > 1) as tiered_cnt
    from evaluated
  ), new_dist as (
    select
      (select cnt from inactive_count) + count(*) filter (where new_rank = 1) as std_cnt,
      count(*) filter (where new_rank = 2) as gold_cnt,
      count(*) filter (where new_rank = 3) as plat_cnt,
      count(*) filter (where new_rank = 4) as vip_cnt,
      count(*) filter (where new_rank = 5) as t5_cnt,
      count(*) filter (where new_rank > cur_rank) as upgrades_cnt,
      count(*) filter (where new_rank < cur_rank) as downgrades_cnt,
      (select cnt from inactive_count) + count(*) filter (where new_rank = cur_rank) as unchanged_cnt
    from preview_eval
  ), almost_next as (
    select coalesce(jsonb_agg(item order by hours_left asc, pts_left asc), '[]'::jsonb) as list
    from (
      select
        hrs.hours_left,
        nxt.pts_left,
        jsonb_build_object(
          'member_id', ev.id,
          'first_name', coalesce(ev.first_name, ''),
          'last_name', coalesce(ev.last_name, ''),
          'member_number', coalesce(ev.member_number, ''),
          'tier', ev.cur_tier,
          'tier_label', ev.cur_tier_label,
          'next_tier', case ev.next_rank when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else null end,
          'next_tier_label', case ev.next_rank when 5 then ev.tier5_label when 4 then ev.vip_label when 3 then ev.platinum_label when 2 then ev.gold_label else null end,
          'points', ev.cur_points,
          'points_to_next', nxt.pts_left,
          'hours_to_next', hrs.hours_left
        ) as item
      from evaluated ev
      cross join lateral (
        select case ev.next_rank
          when 5 then greatest(0, ev.tier5_points - ev.cur_points)
          when 4 then greatest(0, ev.vip_points - ev.cur_points)
          when 3 then greatest(0, ev.platinum_points - ev.cur_points)
          when 2 then greatest(0, ev.gold_points - ev.cur_points)
          else 0
        end as pts_left
      ) nxt
      cross join lateral (
        select case
          when ev.next_rank is null or (ev.points_per_hour * ev.promo_multiplier) <= 0 then 999::numeric
          else round(nxt.pts_left::numeric / (ev.points_per_hour * ev.promo_multiplier), 1)
        end as hours_left
      ) hrs
      where ev.membership_status not in ('banned', 'self_excluded', 'suspended')
        and ev.enabled is true
        and ev.next_rank is not null
        and nxt.pts_left > 0
        and hrs.hours_left <= 2.0
      order by hrs.hours_left asc, nxt.pts_left asc
      limit 25
    ) sub
  )
  select jsonb_build_object(
    'total_members', (select count(*)::integer from eligible_members),
    'tiered_member_count', coalesce(cd.tiered_cnt, 0),
    'current_distribution', jsonb_build_object(
      'Standard', coalesce(cd.std_cnt, 0),
      'Gold', coalesce(cd.gold_cnt, 0),
      'Platinum', coalesce(cd.plat_cnt, 0),
      'VIP', coalesce(cd.vip_cnt, 0),
      'Tier5', coalesce(cd.t5_cnt, 0)
    ),
    'almost_next_tier', an.list,
    'preview', case when pf.has_preview then jsonb_build_object(
      'distribution', jsonb_build_object(
        'Standard', coalesce(nd.std_cnt, 0),
        'Gold', coalesce(nd.gold_cnt, 0),
        'Platinum', coalesce(nd.plat_cnt, 0),
        'VIP', coalesce(nd.vip_cnt, 0),
        'Tier5', coalesce(nd.t5_cnt, 0)
      ),
      'upgrades_count', coalesce(nd.upgrades_cnt, 0),
      'downgrades_count', coalesce(nd.downgrades_cnt, 0),
      'unchanged_count', coalesce(nd.unchanged_cnt, 0)
    ) else null end
  )
  from pf
  cross join cur_dist cd
  cross join new_dist nd
  cross join almost_next an;
$function$;
revoke all on function public.commander_venue_rewards_summary(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.commander_venue_rewards_summary(bigint, jsonb) to service_role;

create or replace function public.commander_venue_member_earned_tiers(p_venue bigint)
returns table (
  member_id uuid, tier text, tier_label text, tier_color text, points integer,
  next_tier text, next_tier_label text, points_to_next integer, hours_to_next numeric)
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  with vtz as (
    select coalesce(nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''), 'America/Chicago') as tz
  ), cfg as (
    select
      coalesce(r.enabled, false) as enabled,
      coalesce(r.points_per_hour, 10) as points_per_hour,
      coalesce(r.gold_points, 100) as gold_points,
      coalesce(r.platinum_points, 250) as platinum_points,
      coalesce(r.vip_points, 500) as vip_points,
      coalesce(r.tier5_points, 1000) as tier5_points,
      greatest(3, least(5, coalesce(r.tier_count, 4))) as tier_count,
      3600::numeric * coalesce(r.max_session_hours, 24) as cap_seconds,
      coalesce(nullif(trim(r.standard_label), ''), 'Standard') as standard_label,
      coalesce(nullif(trim(r.gold_label), ''), 'Gold') as gold_label,
      coalesce(nullif(trim(r.platinum_label), ''), 'Platinum') as platinum_label,
      coalesce(nullif(trim(r.vip_label), ''), 'VIP') as vip_label,
      coalesce(nullif(trim(r.tier5_label), ''), 'Elite') as tier5_label,
      coalesce(nullif(r.standard_color, ''), '#7F97B0') as standard_color,
      coalesce(nullif(r.gold_color, ''), '#1054AE') as gold_color,
      coalesce(nullif(r.platinum_color, ''), '#BDD0E2') as platinum_color,
      coalesce(nullif(r.vip_color, ''), '#0C55C0') as vip_color,
      coalesce(nullif(r.tier5_color, ''), '#F2F7FF') as tier5_color,
      coalesce(r.reset_cadence, 'lifetime') as reset_cadence,
      coalesce(r.points_per_tournament, 0) as points_per_tournament,
      coalesce(r.promo_multiplier, 1.00) as promo_multiplier,
      coalesce(r.soft_landing_mode, 'none') as soft_landing_mode,
      greatest(0, least(50, coalesce(r.carryover_pct, 0))) as carryover_pct,
      case coalesce(r.reset_cadence, 'lifetime')
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      public.commander_prev_cadence_bucket(coalesce(r.reset_cadence, 'lifetime'), vtz.tz, statement_timestamp()) as prev_bucket
    from (select 1) _one
    cross join vtz
    left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  ), active_ids as (
    select member_id as id from public.commander_table_sessions where venue_id = p_venue and member_id is not null
    union
    select member_id from public.commander_reward_seat_intervals where venue_id = p_venue and member_id is not null
    union
    select member_id from public.commander_reward_point_adjustments where venue_id = p_venue and member_id is not null
    union
    select member_id from public.commander_reward_season_archives where venue_id = p_venue
    union
    select m.id
      from public.commander_tournament_entries e
      join public.commander_tournaments t on t.id = e.tournament_id
      join public.commander_members m on m.venue_id = p_venue and (
        (m.user_id is not null and e.player_id = m.user_id)
        or e.player_id = m.id
        or (e.metadata is not null and e.metadata ->> 'member_id' = m.id::text))
     where t.venue_id = p_venue
       and coalesce(t.status, 'scheduled') <> 'cancelled'
       and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
       and e.cancelled_at is null
  ), active_members as (
    select m.id, m.user_id
      from public.commander_members m
      join active_ids a on a.id = m.id
     where m.venue_id = p_venue
  ), ts as (
    select
      s.member_id,
      range_agg(tstzrange(greatest(s.started_at, c.window_start), coalesce(s.ended_at, statement_timestamp()), '[)')) as timed_mr,
      coalesce(range_agg(
        tstzrange(greatest(s.started_at, c.window_start), greatest(s.started_at, c.window_start) + calc.active_sec * interval '1 second', '[)')
      ) filter (where calc.active_sec > 0), '{}'::tstzmultirange) as active_mr
    from public.commander_table_sessions s
    join active_members am on am.id = s.member_id
    cross join cfg c
    cross join lateral (
      select case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
        extract(epoch from s.ended_at - greatest(s.started_at, c.window_start)),
        greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, c.window_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
          - case when s.paused_at is null then 0 else
            greatest(0, extract(epoch from s.ended_at - greatest(greatest(s.started_at, c.window_start), s.paused_at))) end),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        c.cap_seconds
      ) else 0 end as active_sec
    ) calc
    where s.venue_id = p_venue
      and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
      and coalesce(s.ended_at, statement_timestamp()) > c.window_start
    group by s.member_id
  ), occ as (
    select
      s.member_id,
      range_agg(tstzrange(
        greatest(s.started_at, c.window_start),
        least(s.ended_at, greatest(s.started_at, c.window_start) + c.cap_seconds * interval '1 second'),
        '[)'
      )) as occ_mr
    from public.commander_reward_seat_intervals s
    join active_members am on am.id = s.member_id
    cross join cfg c
    where s.venue_id = p_venue
      and s.ended_at > s.started_at
      and s.ended_at > c.window_start
      and s.ended_at <= statement_timestamp()
    group by s.member_id
  ), tr as (
    select am.id as member_id, count(*)::integer as entry_count
      from public.commander_tournament_entries e
      join public.commander_tournaments t on t.id = e.tournament_id
      join active_members am on (
        (am.user_id is not null and e.player_id = am.user_id)
        or e.player_id = am.id
        or (e.metadata is not null and e.metadata ->> 'member_id' = am.id::text))
      cross join cfg c
     where t.venue_id = p_venue
       and coalesce(t.status, 'scheduled') <> 'cancelled'
       and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
       and e.cancelled_at is null
       and coalesce(e.registered_at, e.created_at) >= c.window_start
       and coalesce(e.registered_at, e.created_at) <= statement_timestamp()
     group by am.id
  ), adj as (
    select
      a.member_id,
      coalesce(sum(case when c.reset_cadence = 'lifetime' or a.created_at >= c.window_start then a.points_delta else 0 end), 0)::integer as bonus_points,
      coalesce(max(
        case when a.floor_tier is not null and (a.floor_expires_at is null or a.floor_expires_at > statement_timestamp()) then
          case a.floor_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1 else 0 end
        else 0 end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join active_members am on am.id = a.member_id
    cross join cfg c
    where a.venue_id = p_venue
    group by a.member_id
  ), arch as (
    select
      sa.member_id,
      case when c.enabled and c.reset_cadence <> 'lifetime' and c.soft_landing_mode = 'carryover_pct' and c.carryover_pct > 0
           then greatest(coalesce(sa.carryover_points, 0), floor(coalesce(sa.final_points, 0) * c.carryover_pct / 100.0)::integer)
           else 0 end as carryover_points,
      case when c.enabled and c.reset_cadence <> 'lifetime' and c.soft_landing_mode = 'drop_one_tier' then
        case coalesce(sa.soft_landing_tier, '')
          when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1
          else greatest(1, (case sa.final_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end) - 1)
        end
      else 0 end as soft_rank
    from public.commander_reward_season_archives sa
    join active_members am on am.id = sa.member_id
    cross join cfg c
    where sa.venue_id = p_venue and c.prev_bucket is not null and sa.cadence_bucket = c.prev_bucket
  )
  select
    am.id as member_id,
    case rnk.eff_rank when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard' end as tier,
    case rnk.eff_rank when 5 then c.tier5_label when 4 then c.vip_label when 3 then c.platinum_label when 2 then c.gold_label else c.standard_label end as tier_label,
    case rnk.eff_rank when 5 then c.tier5_color when 4 then c.vip_color when 3 then c.platinum_color when 2 then c.gold_color else c.standard_color end as tier_color,
    pts.tot_pts as points,
    case nxt.next_rank when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else null end as next_tier,
    case nxt.next_rank when 5 then c.tier5_label when 4 then c.vip_label when 3 then c.platinum_label when 2 then c.gold_label else null end as next_tier_label,
    nxt.pts_left as points_to_next,
    case
      when nxt.next_rank is null or (c.points_per_hour * c.promo_multiplier) <= 0 then 0::numeric
      else round(nxt.pts_left::numeric / (c.points_per_hour * c.promo_multiplier), 1)
    end as hours_to_next
  from active_members am
  cross join cfg c
  left join ts on ts.member_id = am.id
  left join occ on occ.member_id = am.id
  left join tr on tr.member_id = am.id
  left join adj on adj.member_id = am.id
  left join arch on arch.member_id = am.id
  cross join lateral (
    select public.commander_multirange_seconds(
      (coalesce(occ.occ_mr, '{}'::tstzmultirange) - coalesce(ts.timed_mr, '{}'::tstzmultirange))
      + coalesce(ts.active_mr, '{}'::tstzmultirange)
    ) as play_sec
  ) sec
  cross join lateral (
    select case when c.enabled then greatest(0,
      floor((sec.play_sec * c.points_per_hour / 3600.0) * c.promo_multiplier)::integer
      + coalesce(tr.entry_count, 0) * c.points_per_tournament
      + coalesce(adj.bonus_points, 0)
      + coalesce(arch.carryover_points, 0)
    ) else 0 end as tot_pts
  ) pts
  cross join lateral (
    select case when not c.enabled then 1 else greatest(
      case
        when c.tier_count >= 5 and pts.tot_pts >= c.tier5_points then 5
        when c.tier_count >= 4 and pts.tot_pts >= c.vip_points then 4
        when pts.tot_pts >= c.platinum_points then 3
        when pts.tot_pts >= c.gold_points then 2
        else 1
      end,
      least(greatest(coalesce(adj.floor_rank, 0), coalesce(arch.soft_rank, 0)), c.tier_count)
    ) end as eff_rank
  ) rnk
  cross join lateral (
    select
      case when not c.enabled or rnk.eff_rank >= c.tier_count then null else rnk.eff_rank + 1 end as next_rank,
      case when not c.enabled or rnk.eff_rank >= c.tier_count then 0 else
        case rnk.eff_rank + 1
          when 5 then greatest(0, c.tier5_points - pts.tot_pts)
          when 4 then greatest(0, c.vip_points - pts.tot_pts)
          when 3 then greatest(0, c.platinum_points - pts.tot_pts)
          when 2 then greatest(0, c.gold_points - pts.tot_pts)
          else 0
        end
      end as pts_left
  ) nxt;
$function$;
revoke all on function public.commander_venue_member_earned_tiers(bigint) from public, anon, authenticated;
grant execute on function public.commander_venue_member_earned_tiers(bigint) to service_role;

create or replace function public.commander_reward_points_outstanding(p_venue bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  rr public.commander_venue_reward_rules%rowtype;
  v_tz text;
  v_bucket text;
  v_out jsonb;
begin
  if p_venue is null then raise exception using errcode = '22023', message = 'Venue Is Required'; end if;
  select * into rr from public.commander_venue_reward_rules where venue_id = p_venue;
  if not found or not coalesce(rr.enabled, false) then
    return jsonb_build_object('enabled', false, 'members', 0, 'season_points', 0, 'spent', 0, 'outstanding', 0, 'by_tier', '[]'::jsonb);
  end if;
  v_tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''), 'America/Chicago');
  v_bucket := case coalesce(rr.reset_cadence, 'lifetime')
    when 'annual' then to_char(timezone(v_tz, statement_timestamp()), 'YYYY')
    when 'quarterly' then to_char(timezone(v_tz, statement_timestamp()), 'YYYY-"Q"Q')
    when 'monthly' then to_char(timezone(v_tz, statement_timestamp()), 'YYYY-MM')
    else 'lifetime'
  end;

  with tiers as (
    select t.*
      from public.commander_venue_member_earned_tiers(p_venue) t
      join public.commander_members m on m.id = t.member_id and m.venue_id = p_venue
     where coalesce(m.membership_status, 'active') not in ('banned', 'self_excluded')
  ), spent_by_member as (
    select r.member_id, coalesce(sum(r.cost_points), 0)::integer as spent
      from public.commander_reward_redemptions r
     where r.venue_id = p_venue and r.cadence_bucket = v_bucket and r.voided_at is null
     group by r.member_id
  ), last_act as (
    select member_id, max(at) as last_at
      from (
        select member_id, max(coalesce(ended_at, started_at)) as at from public.commander_table_sessions where venue_id = p_venue and member_id is not null group by member_id
        union all
        select member_id, max(ended_at) as at from public.commander_reward_seat_intervals where venue_id = p_venue and member_id is not null group by member_id
        union all
        select member_id, max(created_at) as at from public.commander_reward_point_adjustments where venue_id = p_venue and member_id is not null group by member_id
      ) u
     group by member_id
  ), member_rows as (
    select
      t.member_id,
      t.tier,
      t.tier_label,
      greatest(0, t.points) as pts,
      coalesce(sb.spent, 0) as spent,
      case
        when coalesce(rr.points_inactivity_expiry_months, 0) > 0
             and la.last_at is not null
             and la.last_at < statement_timestamp() - make_interval(months => rr.points_inactivity_expiry_months)
        then 0
        else greatest(0, t.points - coalesce(sb.spent, 0))
      end as spendable
    from tiers t
    left join spent_by_member sb on sb.member_id = t.member_id
    left join last_act la on la.member_id = t.member_id
  ), grouped as (
    select
      mr.tier,
      max(mr.tier_label) as tier_label,
      case mr.tier
        when 'Tier5' then coalesce(rr.tier5_comp_multiplier, 1.00)
        when 'VIP' then coalesce(rr.vip_comp_multiplier, 1.00)
        when 'Platinum' then coalesce(rr.platinum_comp_multiplier, 1.00)
        when 'Gold' then coalesce(rr.gold_comp_multiplier, 1.00)
        else 1.00
      end as comp_multiplier,
      case mr.tier
        when 'Tier5' then coalesce(rr.tier5_seat_discount_pct, 0)
        when 'VIP' then coalesce(rr.vip_seat_discount_pct, 0)
        when 'Platinum' then coalesce(rr.platinum_seat_discount_pct, 0)
        when 'Gold' then coalesce(rr.gold_seat_discount_pct, 0)
        else 0
      end as seat_fee_discount_pct,
      count(*)::integer as members,
      coalesce(sum(mr.pts), 0)::bigint as season_points,
      coalesce(sum(mr.spent), 0)::bigint as spent,
      coalesce(sum(mr.spendable), 0)::bigint as outstanding
    from member_rows mr
    group by mr.tier
  )
  select jsonb_build_object(
    'enabled', true,
    'members', coalesce((select sum(members)::integer from grouped), 0),
    'season_points', coalesce((select sum(season_points)::bigint from grouped), 0),
    'spent', coalesce((select sum(spent)::bigint from grouped), 0),
    'outstanding', coalesce((select sum(outstanding)::bigint from grouped), 0),
    'by_tier', coalesce((
      select jsonb_agg(jsonb_build_object(
        'tier', g.tier,
        'tier_label', g.tier_label,
        'comp_multiplier', g.comp_multiplier,
        'seat_fee_discount_pct', g.seat_fee_discount_pct,
        'members', g.members,
        'season_points', g.season_points,
        'spent', g.spent,
        'outstanding', g.outstanding
      ) order by case g.tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end desc)
      from grouped g
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end $function$;
revoke all on function public.commander_reward_points_outstanding(bigint) from public, anon, authenticated;
grant execute on function public.commander_reward_points_outstanding(bigint) to service_role;

-- =============================================================================
-- 7. Dormancy Check in commander_reward_spendable, FMV Snapshot in
--    commander_reward_redeem, and Cached Earned Snapshot Refresh & Backfill RPCs
-- =============================================================================

create or replace function public.commander_reward_spendable(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  ev jsonb;
  spent integer;
  expiry_months integer := 0;
  last_act timestamptz;
  dormant boolean := false;
begin
  ev := public.commander_member_play_rewards_eval(p_venue, p_member, null);
  if ev is null then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  select coalesce(sum(cost_points),0) into spent from public.commander_reward_redemptions
   where venue_id=p_venue and member_id=p_member and cadence_bucket=ev->>'cadence_bucket' and voided_at is null;
  select coalesce(points_inactivity_expiry_months, 0) into expiry_months
    from public.commander_venue_reward_rules where venue_id = p_venue;
  if coalesce(expiry_months, 0) > 0 then
    select max(at) into last_act
      from (
        select max(coalesce(ended_at, started_at)) as at from public.commander_table_sessions where venue_id = p_venue and member_id = p_member
        union all
        select max(ended_at) as at from public.commander_reward_seat_intervals where venue_id = p_venue and member_id = p_member
        union all
        select max(created_at) as at from public.commander_reward_point_adjustments where venue_id = p_venue and member_id = p_member
        union all
        select max(coalesce(e.registered_at, e.created_at)) as at
          from public.commander_tournament_entries e
          join public.commander_tournaments t on t.id = e.tournament_id
          join public.commander_members m on m.id = p_member and m.venue_id = p_venue
         where t.venue_id = p_venue and coalesce(t.status, 'scheduled') <> 'cancelled'
           and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
           and e.cancelled_at is null
           and ((m.user_id is not null and e.player_id = m.user_id) or e.player_id = m.id or (e.metadata is not null and e.metadata->>'member_id' = m.id::text))
      ) u;
    if last_act is not null and last_act < now() - make_interval(months => expiry_months) then
      dormant := true;
    end if;
  end if;
  return jsonb_build_object(
    'season_points', coalesce((ev->>'points')::int, 0),
    'spent', spent,
    'spendable', case when dormant then 0 else greatest(0, coalesce((ev->>'points')::int, 0) - spent) end,
    'dormant_expired', dormant,
    'last_activity_at', last_act,
    'cadence_bucket', ev->>'cadence_bucket',
    'enabled', coalesce((ev->>'enabled')::boolean, false)
  );
end $function$;
revoke all on function public.commander_reward_spendable(bigint,uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_spendable(bigint,uuid) to service_role;

create or replace function public.commander_refresh_member_earned_snapshot(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_prev_tier text;
  v_eval jsonb;
  v_bal jsonb;
  v_new_tier text;
  v_prev_rank integer;
  v_new_rank integer;
  v_upgraded boolean := false;
begin
  select m.earned_tier into v_prev_tier
    from public.commander_members m
   where m.id = p_member and m.venue_id = p_venue;
  if not found then return null; end if;

  v_eval := public.commander_member_play_rewards_eval(p_venue, p_member, null);
  if v_eval is null then return null; end if;
  v_bal := public.commander_reward_spendable(p_venue, p_member);

  v_new_tier := coalesce(v_eval->>'tier', 'Standard');
  v_prev_rank := case coalesce(v_prev_tier, 'Standard')
    when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end;
  v_new_rank := case v_new_tier
    when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end;
  v_upgraded := coalesce((v_eval->>'enabled')::boolean, false) and v_new_rank > v_prev_rank;

  update public.commander_members
     set earned_tier = case when coalesce((v_eval->>'enabled')::boolean, false) then v_new_tier else null end,
         earned_tier_label = case when coalesce((v_eval->>'enabled')::boolean, false) then nullif(v_eval->>'tier_label', '') else null end,
         earned_tier_color = case when coalesce((v_eval->>'enabled')::boolean, false) then nullif(v_eval->>'tier_color', '') else null end,
         earned_points = coalesce((v_eval->>'points')::integer, 0),
         earned_spendable_points = coalesce((v_bal->>'spendable')::integer, 0),
         earned_cadence_bucket = nullif(v_eval->>'cadence_bucket', ''),
         earned_rules_revision = nullif(v_eval->>'rules_revision', ''),
         earned_computed_at = now()
   where id = p_member and venue_id = p_venue;

  return v_eval || jsonb_build_object(
    'spendable_points', coalesce((v_bal->>'spendable')::integer, 0),
    'previous_tier', coalesce(v_prev_tier, 'Standard'),
    'tier_upgraded', v_upgraded
  );
end $function$;
revoke all on function public.commander_refresh_member_earned_snapshot(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_refresh_member_earned_snapshot(bigint, uuid) to service_role;

create or replace function public.commander_backfill_venue_earned_snapshots(p_venue bigint)
returns integer
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  rr public.commander_venue_reward_rules%rowtype;
  v_tz text;
  v_bucket text;
  v_rev text;
  v_count integer := 0;
begin
  if p_venue is null then return 0; end if;
  select * into rr from public.commander_venue_reward_rules where venue_id = p_venue;
  if not found or not coalesce(rr.enabled, false) then
    update public.commander_members
       set earned_tier = null, earned_tier_label = null, earned_tier_color = null,
           earned_points = 0, earned_spendable_points = 0,
           earned_cadence_bucket = null, earned_rules_revision = coalesce(rr.revision::text, ''),
           earned_computed_at = now()
     where venue_id = p_venue
       and (earned_tier is not null or earned_points <> 0 or earned_spendable_points <> 0);
    get diagnostics v_count = row_count;
    return v_count;
  end if;

  v_tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''), 'America/Chicago');
  v_bucket := case coalesce(rr.reset_cadence, 'lifetime')
    when 'annual' then to_char(timezone(v_tz, now()), 'YYYY')
    when 'quarterly' then to_char(timezone(v_tz, now()), 'YYYY-"Q"Q')
    when 'monthly' then to_char(timezone(v_tz, now()), 'YYYY-MM')
    else 'lifetime'
  end;
  v_rev := coalesce(rr.revision::text, '');

  with computed as (
    select t.member_id, t.tier, t.tier_label, t.tier_color, t.points,
           greatest(0, t.points - coalesce(sp.spent, 0)) as spendable
      from public.commander_venue_member_earned_tiers(p_venue) t
      left join (
        select member_id, sum(cost_points)::integer as spent
          from public.commander_reward_redemptions
         where venue_id = p_venue and cadence_bucket = v_bucket and voided_at is null
         group by member_id
      ) sp on sp.member_id = t.member_id
  )
  update public.commander_members m
     set earned_tier = coalesce(c.tier, 'Standard'),
         earned_tier_label = coalesce(c.tier_label, coalesce(nullif(trim(rr.standard_label), ''), 'Standard')),
         earned_tier_color = coalesce(c.tier_color, coalesce(nullif(rr.standard_color, ''), '#7F97B0')),
         earned_points = coalesce(c.points, 0),
         earned_spendable_points = coalesce(c.spendable, 0),
         earned_cadence_bucket = v_bucket,
         earned_rules_revision = v_rev,
         earned_computed_at = now()
    from (select id from public.commander_members where venue_id = p_venue) all_m
    left join computed c on c.member_id = all_m.id
   where m.id = all_m.id and m.venue_id = p_venue;

  get diagnostics v_count = row_count;
  return v_count;
end $function$;
revoke all on function public.commander_backfill_venue_earned_snapshots(bigint) from public, anon, authenticated;
grant execute on function public.commander_backfill_venue_earned_snapshots(bigint) to service_role;

create or replace function public.commander_reward_redeem(
  p_venue bigint, p_member uuid, p_item uuid, p_actor uuid, p_actor_name text, p_operation uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  it public.commander_reward_store_items%rowtype;
  red public.commander_reward_redemptions%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  bal jsonb;
begin
  if p_member is null or p_item is null or p_actor is null or p_operation is null then
    raise exception using errcode='22023',message='Invalid Redemption';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reward_redeem:'||p_operation,0));
  select * into red from public.commander_reward_redemptions where operation_id=p_operation;
  if found then
    if red.member_id <> p_member or red.item_id <> p_item or red.venue_id <> p_venue then
      raise exception using errcode='23505',message='The Redemption Key Belongs To Another Request';
    end if;
    return jsonb_build_object('redemption',to_jsonb(red),'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if m.membership_status in ('suspended','banned','self_excluded') then
    raise exception using errcode='22023',message='This Member Card Is Restricted';
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled or not r.store_enabled then
    raise exception using errcode='22023',message='The Rewards Store Is Off At This Club';
  end if;
  select * into it from public.commander_reward_store_items where id=p_item and venue_id=p_venue and is_active for update;
  if not found then raise exception using errcode='22023',message='Reward Not Available'; end if;
  if it.stock is not null and it.stock <= 0 then raise exception using errcode='22023',message='Reward Is Out Of Stock'; end if;
  bal := public.commander_reward_spendable(p_venue, p_member);
  if coalesce((bal->>'dormant_expired')::boolean, false) then
    raise exception using errcode='22023',message='Spendable Points Expired Due To Inactivity';
  end if;
  if (bal->>'spendable')::int < it.cost_points then
    raise exception using errcode='22023',message=format('Not Enough Points: %s Available, %s Needed', bal->>'spendable', it.cost_points);
  end if;
  insert into public.commander_reward_redemptions(
    venue_id,member_id,item_id,item_name,cost_points,fair_market_value_usd,cadence_bucket,operation_id,created_by,created_by_name)
    values (p_venue,p_member,it.id,it.name,it.cost_points,coalesce(it.fair_market_value_usd,0),bal->>'cadence_bucket',p_operation,p_actor,coalesce(p_actor_name,''))
    returning * into red;
  if it.stock is not null then
    update public.commander_reward_store_items set stock=stock-1, updated_at=now() where id=it.id;
  end if;
  perform public.commander_refresh_member_earned_snapshot(p_venue, p_member);
  return jsonb_build_object('redemption',to_jsonb(red),'spendable',(bal->>'spendable')::int - it.cost_points,'replayed',false);
end $function$;
revoke all on function public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid) to service_role;


commit;
