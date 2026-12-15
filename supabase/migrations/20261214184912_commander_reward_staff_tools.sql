-- @live-proof: to_regclass('public.commander_venue_reward_rule_versions') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_venue_reward_rule_versions'::regclass) AND NOT has_table_privilege('authenticated','public.commander_venue_reward_rule_versions','SELECT') AND NOT has_table_privilege('anon','public.commander_venue_reward_rule_versions','SELECT') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='commander_reward_rules_record_version' AND tgrelid='public.commander_venue_reward_rules'::regclass AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='changed_via') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_reward_point_adjustments' AND column_name='operation_id') AND to_regclass('public.idx_commander_reward_adjustments_operation') IS NOT NULL AND has_function_privilege('service_role',to_regprocedure('public.commander_venue_member_earned_tiers(bigint)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_venue_member_earned_tiers(bigint)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_members_by_earned_tier(bigint,text)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_members_by_earned_tier(bigint,text)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_bulk_bonus(bigint,uuid[],integer,text,uuid,text,uuid)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_bulk_bonus(bigint,uuid[],integer,text,uuid,text,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_rules_restore(bigint,uuid,uuid,uuid,text)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_rules_restore(bigint,uuid,uuid,uuid,text)'),'EXECUTE')
-- Club Commander Phase 4: earned-reward staff tools (2026-12-14).
--
-- 1. Earned tiers for the member directory, computed in one call per venue:
--    commander_venue_member_earned_tiers lists every member with tracked play,
--    tournaments or adjustments (everyone else is Standard with 0 points), and
--    commander_members_by_earned_tier returns commander_members rows for one
--    tier or for "almost_next" (within 2 hours of play of the next tier), so
--    the directory API can keep chaining its own filters, sort and paging.
-- 2. Bulk bonus points: commander_reward_bulk_bonus writes one manager_bonus
--    adjustment per member (at most 500), keyed by an operation id so a retry
--    never pays twice. Banned and self-excluded members are skipped.
-- 3. Reward rule version history: a BEFORE UPDATE trigger on
--    commander_venue_reward_rules saves the row being replaced, with the
--    fields that changed and who changed them (the caller writes changed_by_*
--    and changed_via in the same update; the trigger clears them so a later
--    unattributed write is never credited to an earlier person). The last 50
--    versions per venue are kept. commander_reward_rules_restore writes an old
--    version back under the same optimistic revision check, and the restore is
--    itself recorded as a new version.

begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------ columns

alter table public.commander_venue_reward_rules
  add column if not exists changed_by_staff_id uuid,
  add column if not exists changed_by_name text not null default ''
    check (char_length(changed_by_name) <= 120),
  add column if not exists changed_via text not null default ''
    check (changed_via in ('', 'rules', 'loyalty', 'restore')),
  add column if not exists restored_from uuid;

alter table public.commander_reward_point_adjustments
  add column if not exists operation_id uuid;

create unique index if not exists idx_commander_reward_adjustments_operation
  on public.commander_reward_point_adjustments (operation_id, member_id)
  where operation_id is not null;

-- ------------------------------------------------------------ version history

create table if not exists public.commander_venue_reward_rule_versions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  seq bigint generated always as identity,
  venue_id bigint not null references public.poker_venues(id) on delete cascade,
  replaced_revision uuid,
  new_revision uuid,
  snapshot jsonb not null,
  changes jsonb not null default '{}'::jsonb,
  changed_via text not null default '',
  restored_from uuid,
  created_by_staff_id uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_commander_reward_rule_versions_venue
  on public.commander_venue_reward_rule_versions (venue_id, seq desc);
alter table public.commander_venue_reward_rule_versions enable row level security;
revoke all on public.commander_venue_reward_rule_versions from public, anon, authenticated, service_role;
grant select on public.commander_venue_reward_rule_versions to service_role;

create or replace function public.commander_reward_rules_record_version()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  meta text[] := array['changed_by_staff_id', 'changed_by_name', 'changed_via', 'restored_from'];
  old_j jsonb := to_jsonb(OLD) - meta;
  new_j jsonb := to_jsonb(NEW) - meta;
  diff jsonb;
begin
  select coalesce(jsonb_object_agg(k, jsonb_build_object('from', old_j -> k, 'to', new_j -> k)), '{}'::jsonb)
    into diff
    from jsonb_object_keys(new_j) as k
   where k <> 'revision' and (old_j -> k) is distinct from (new_j -> k);

  if diff <> '{}'::jsonb then
    insert into public.commander_venue_reward_rule_versions
      (venue_id, replaced_revision, new_revision, snapshot, changes, changed_via, restored_from, created_by_staff_id, created_by_name)
    values
      (OLD.venue_id, OLD.revision, NEW.revision, old_j, diff, coalesce(NEW.changed_via, ''), NEW.restored_from,
       NEW.changed_by_staff_id, left(coalesce(NEW.changed_by_name, ''), 120));

    delete from public.commander_venue_reward_rule_versions v
     where v.venue_id = OLD.venue_id
       and v.seq < (
         select k.seq from public.commander_venue_reward_rule_versions k
          where k.venue_id = OLD.venue_id
          order by k.seq desc offset 49 limit 1);
  end if;

  NEW.changed_by_staff_id := null;
  NEW.changed_by_name := '';
  NEW.changed_via := '';
  NEW.restored_from := null;
  return NEW;
end $function$;
revoke all on function public.commander_reward_rules_record_version() from public, anon, authenticated;

drop trigger if exists commander_reward_rules_record_version on public.commander_venue_reward_rules;
create trigger commander_reward_rules_record_version
  before update on public.commander_venue_reward_rules
  for each row execute function public.commander_reward_rules_record_version();

create or replace function public.commander_reward_rules_restore(
  p_venue bigint, p_version uuid, p_expected_revision uuid, p_actor uuid, p_actor_name text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v public.commander_venue_reward_rule_versions%rowtype;
  cur public.commander_venue_reward_rules%rowtype;
  restored public.commander_venue_reward_rules%rowtype;
  cols text;
  result public.commander_venue_reward_rules%rowtype;
begin
  if p_venue is null or p_version is null or p_expected_revision is null then
    raise exception using errcode = '22023', message = 'Choose A Version To Restore';
  end if;
  select * into v from public.commander_venue_reward_rule_versions where id = p_version and venue_id = p_venue;
  if not found then
    raise exception using errcode = '22023', message = 'That Version Is No Longer In The History';
  end if;
  select * into cur from public.commander_venue_reward_rules where venue_id = p_venue for update;
  if not found or cur.revision is distinct from p_expected_revision then
    raise exception using errcode = '22023', message = 'Rewards Rules Changed Since You Opened Them. Refresh And Try Again.';
  end if;

  -- Old values over the current row: a column added after the snapshot keeps
  -- its current value; identity and attribution come from this restore.
  restored := jsonb_populate_record(cur, v.snapshot - array['venue_id', 'revision', 'changed_by_staff_id', 'changed_by_name', 'changed_via', 'restored_from']);
  restored.venue_id := p_venue;
  restored.revision := pg_catalog.gen_random_uuid();
  restored.changed_by_staff_id := p_actor;
  restored.changed_by_name := left(coalesce(p_actor_name, ''), 120);
  restored.changed_via := 'restore';
  restored.restored_from := p_version;

  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
    from pg_attribute a
   where a.attrelid = 'public.commander_venue_reward_rules'::regclass
     and a.attnum > 0 and not a.attisdropped and a.attname <> 'venue_id' and a.attgenerated = '';

  execute format(
    'update public.commander_venue_reward_rules set (%1$s) = (select %1$s from jsonb_populate_record(null::public.commander_venue_reward_rules, $1)) where venue_id = $2 and revision = $3 returning *',
    cols)
    into result
    using to_jsonb(restored), p_venue, p_expected_revision;
  if result.venue_id is null then
    raise exception using errcode = '22023', message = 'Rewards Rules Changed Since You Opened Them. Refresh And Try Again.';
  end if;
  return jsonb_build_object('rules', to_jsonb(result), 'restored_from', p_version);
end $function$;
revoke all on function public.commander_reward_rules_restore(bigint, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.commander_reward_rules_restore(bigint, uuid, uuid, uuid, text) to service_role;

-- ------------------------------------------------------------ earned tiers for the directory

create or replace function public.commander_venue_member_earned_tiers(p_venue bigint)
returns table (
  member_id uuid, tier text, tier_label text, tier_color text, points integer,
  next_tier text, next_tier_label text, points_to_next integer, hours_to_next numeric)
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  with active_ids as (
    select member_id as id from public.commander_table_sessions where venue_id = p_venue and member_id is not null
    union
    select member_id from public.commander_reward_seat_intervals where venue_id = p_venue and member_id is not null
    union
    select member_id from public.commander_reward_point_adjustments where venue_id = p_venue and member_id is not null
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
  )
  select m.id,
         coalesce(r ->> 'tier', 'Standard'),
         coalesce(r ->> 'tier_label', r ->> 'tier', 'Standard'),
         r ->> 'tier_color',
         coalesce((r ->> 'points')::integer, 0),
         r ->> 'next_tier',
         r ->> 'next_tier_label',
         coalesce((r ->> 'points_to_next')::integer, 0),
         coalesce((r ->> 'hours_to_next')::numeric, 0)
    from public.commander_members m
    join active_ids a on a.id = m.id
    cross join lateral public.commander_member_play_rewards_eval(p_venue, m.id, null) r
   where m.venue_id = p_venue and r is not null;
$function$;
revoke all on function public.commander_venue_member_earned_tiers(bigint) from public, anon, authenticated;
grant execute on function public.commander_venue_member_earned_tiers(bigint) to service_role;

create or replace function public.commander_members_by_earned_tier(p_venue bigint, p_tier text)
returns setof public.commander_members
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
begin
  if p_tier is null or p_tier not in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5', 'almost_next') then
    raise exception using errcode = '22023', message = 'Choose A Valid Earned Tier';
  end if;
  return query
    select m.*
      from public.commander_members m
      left join public.commander_venue_member_earned_tiers(p_venue) t on t.member_id = m.id
     where m.venue_id = p_venue
       and case p_tier
             when 'almost_next' then t.next_tier is not null and t.points_to_next > 0 and t.hours_to_next <= 2.0
             when 'Standard' then coalesce(t.tier, 'Standard') = 'Standard'
             else t.tier = p_tier
           end;
end $function$;
revoke all on function public.commander_members_by_earned_tier(bigint, text) from public, anon, authenticated;
grant execute on function public.commander_members_by_earned_tier(bigint, text) to service_role;

-- ------------------------------------------------------------ bulk bonus points

create or replace function public.commander_reward_bulk_bonus(
  p_venue bigint, p_members uuid[], p_points integer, p_reason text,
  p_actor uuid, p_actor_name text, p_operation uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  wanted uuid[];
  prior_venue bigint;
  prior_count integer;
  granted integer;
  reason text := btrim(coalesce(p_reason, ''));
begin
  if p_operation is null or p_actor is null then
    raise exception using errcode = '22023', message = 'Invalid Bonus Request';
  end if;
  if p_points is null or p_points < 1 or p_points > 100000 then
    raise exception using errcode = '22023', message = 'Bonus Points Must Be A Whole Number From 1 To 100,000';
  end if;
  if reason = '' or char_length(reason) > 240 then
    raise exception using errcode = '22023', message = 'A Reason Of Up To 240 Characters Is Required';
  end if;
  select coalesce(array_agg(distinct x), '{}') into wanted from unnest(coalesce(p_members, '{}')) as x where x is not null;
  if cardinality(wanted) = 0 or cardinality(wanted) > 500 then
    raise exception using errcode = '22023', message = 'Choose From 1 To 500 Members';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('reward_bulk_bonus:' || p_operation, 0));
  select min(venue_id), count(*) into prior_venue, prior_count
    from public.commander_reward_point_adjustments where operation_id = p_operation;
  if prior_count > 0 then
    if prior_venue <> p_venue then
      raise exception using errcode = '23505', message = 'The Bonus Key Belongs To Another Request';
    end if;
    return jsonb_build_object('granted', prior_count, 'skipped', greatest(0, cardinality(wanted) - prior_count),
                              'points', p_points, 'replayed', true);
  end if;

  if not exists (select 1 from public.commander_venue_reward_rules where venue_id = p_venue) then
    raise exception using errcode = '22023', message = 'Set Up The Rewards Program First';
  end if;

  insert into public.commander_reward_point_adjustments
    (venue_id, member_id, points_delta, source, reason, created_by_staff_id, created_by_name, operation_id)
  select p_venue, m.id, p_points, 'manager_bonus', reason, p_actor, left(coalesce(p_actor_name, ''), 120), p_operation
    from public.commander_members m
   where m.venue_id = p_venue
     and m.id = any (wanted)
     and coalesce(m.membership_status, 'active') not in ('banned', 'self_excluded');
  get diagnostics granted = row_count;

  return jsonb_build_object('granted', granted, 'skipped', cardinality(wanted) - granted,
                            'points', p_points, 'replayed', false);
end $function$;
revoke all on function public.commander_reward_bulk_bonus(bigint, uuid[], integer, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_bulk_bonus(bigint, uuid[], integer, text, uuid, text, uuid) to service_role;

commit;
