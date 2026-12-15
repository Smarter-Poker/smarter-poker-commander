-- @live-proof: to_regclass('public.commander_member_message_log') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_member_message_log'::regclass) AND to_regclass('public.idx_commander_member_message_log_member_recent') IS NOT NULL AND has_function_privilege('service_role',to_regprocedure('public.commander_member_message_claim(bigint,uuid,text,text,integer)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_member_message_claim(bigint,uuid,text,text,integer)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_member_message_claim(bigint,uuid,text,text,integer)'),'EXECUTE') AND NOT has_table_privilege('anon','public.commander_member_message_log','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_message_log','SELECT')
-- Club Commander Phase 5: automated member texts (2026-12-14).
--
-- One row per text a room tried to send a member: "almost next tier", tier-up
-- congratulations, membership expiring in 7 / 3 / 1 days and once in the grace
-- window. The row is the dedupe and the cooldown:
--   * unique (venue_id, member_id, dedupe_key): the same text is never sent
--     twice (a renewal changes the expiry, so it changes the key);
--   * commander_member_message_claim refuses a member who was sent (or is
--     being sent) any text inside the room's cooldown, under a per-member
--     advisory lock so two overlapping runs cannot both claim;
--   * a send that failed for a passing reason is marked 'retry' and may be
--     claimed again, at most three attempts; opted-out or suppressed numbers
--     are 'skipped' and never retried.
-- The table holds no phone number and no message text. Service role only.

begin;
set local lock_timeout = '5s';

create table if not exists public.commander_member_message_log (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  member_id uuid not null,
  kind text not null check (kind in ('almost_next_tier','tier_up','expiry_7','expiry_3','expiry_1','expiry_grace')),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  status text not null default 'claimed' check (status in ('claimed','sent','retry','skipped')),
  reason text check (reason is null or char_length(reason) <= 80),
  attempts integer not null default 1 check (attempts between 1 and 10),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  constraint commander_member_message_log_once unique (venue_id, member_id, dedupe_key)
);

create index if not exists idx_commander_member_message_log_member_recent
  on public.commander_member_message_log (venue_id, member_id, claimed_at desc);

alter table public.commander_member_message_log enable row level security;
revoke all on table public.commander_member_message_log from public, anon, authenticated, service_role;
grant select, update on table public.commander_member_message_log to service_role;

create or replace function public.commander_member_message_claim(
  p_venue bigint, p_member uuid, p_kind text, p_dedupe_key text, p_cooldown_hours integer
) returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_id uuid;
  v_cool interval;
begin
  if p_venue is null or p_member is null or p_kind is null or coalesce(p_dedupe_key, '') = '' then
    raise exception using errcode = '22023', message = 'A claim needs a venue, member, kind and key';
  end if;
  v_cool := make_interval(hours => greatest(1, least(coalesce(p_cooldown_hours, 24), 168)));

  perform pg_advisory_xact_lock(hashtextextended('commander_member_message:' || p_venue::text || ':' || p_member::text, 0));

  if exists (
    select 1 from public.commander_member_message_log l
     where l.venue_id = p_venue and l.member_id = p_member and l.dedupe_key = p_dedupe_key
       and not (l.status = 'retry' and l.attempts < 3)
  ) then
    return jsonb_build_object('claimed', false, 'reason', 'duplicate');
  end if;

  if exists (
    select 1 from public.commander_member_message_log l
     where l.venue_id = p_venue and l.member_id = p_member
       and l.status in ('claimed', 'sent') and l.claimed_at > now() - v_cool
  ) then
    return jsonb_build_object('claimed', false, 'reason', 'cooldown');
  end if;

  insert into public.commander_member_message_log as l (venue_id, member_id, kind, dedupe_key)
  values (p_venue, p_member, p_kind, p_dedupe_key)
  on conflict on constraint commander_member_message_log_once do update
     set status = 'claimed', attempts = l.attempts + 1, claimed_at = now(), reason = null, sent_at = null
   where l.status = 'retry' and l.attempts < 3
  returning l.id into v_id;

  if v_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'duplicate');
  end if;
  return jsonb_build_object('claimed', true, 'id', v_id);
end;
$$;

revoke all on function public.commander_member_message_claim(bigint, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.commander_member_message_claim(bigint, uuid, text, text, integer) to service_role;

commit;
