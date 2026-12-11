-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_audit_logs' AND column_name='entry_hash') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='commander_audit_logs_zchain' AND tgrelid='public.commander_audit_logs'::regclass AND tgenabled='O') AND (SELECT tgenabled FROM pg_trigger WHERE tgname='zz_ca_audit_append_only' AND tgrelid='public.commander_audit_logs'::regclass)='O' AND NOT EXISTS (SELECT 1 FROM public.commander_audit_logs WHERE chain_seq IS NULL) AND has_function_privilege('service_role','public.commander_verify_audit_chain(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_verify_audit_chain(integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_verify_audit_chain(integer)','EXECUTE')
--
-- The audit trail is chained when it is written (2026-12-11).
--
-- The Regulatory Audit Pack used to build its SHA-256 chain at export time,
-- over whatever rows the export read. A chain made at export time proves only
-- that the export is internally consistent: a row changed before the export
-- would be chained as if it were original. Each row now carries its place in
-- its venue's chain from the moment it is inserted:
--
--   chain_seq   1, 2, 3 ... per venue (venue_id NULL is its own chain, key 0)
--   prev_hash   the entry_hash of the row before it ('GENESIS' for the first)
--   entry_hash  sha256(prev_hash || '|' || every recorded field of the row)
--
-- commander_verify_audit_chain(venue) re-walks a venue's whole chain and
-- names the first link that does not hold. The table is already append-only
-- (zz_ca_audit_append_only); the chain makes a change that got past it, such
-- as a recorded erasure, visible in the pack.
--
-- Hashing and verification are both in SQL, so they read the same values the
-- same way. The hash input is an explicit list of today's columns and the
-- timestamp as integer microseconds, so neither a session time zone nor a
-- column added later changes an existing row's hash.
BEGIN;
set local lock_timeout = '5s';

alter table public.commander_audit_logs
  add column if not exists chain_seq bigint,
  add column if not exists prev_hash text,
  add column if not exists entry_hash text;

create or replace function public.commander_audit_chain_hash(p_prev text, r public.commander_audit_logs)
returns text language sql stable set search_path = pg_catalog, public as $$
  select encode(sha256(convert_to(
    coalesce(p_prev, 'GENESIS') || '|' || jsonb_build_object(
      'id', r.id, 'venue_id', r.venue_id, 'user_id', r.user_id, 'staff_id', r.staff_id,
      'actor_type', r.actor_type, 'actor_name', r.actor_name, 'action', r.action,
      'action_category', r.action_category, 'target_type', r.target_type, 'target_id', r.target_id,
      'target_name', r.target_name, 'changes', r.changes, 'metadata', r.metadata,
      'ip_address', r.ip_address::text, 'user_agent', r.user_agent, 'request_id', r.request_id,
      'status', r.status, 'error_message', r.error_message,
      'created_at_us', (extract(epoch from r.created_at) * 1000000)::bigint
    )::text, 'UTF8')), 'hex')
$$;

-- Runs after commander_audit_logs_fill_actor (same timing, alphabetical), so
-- the actor name it fills in is part of the hash.
create or replace function public.commander_audit_logs_chain()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_key integer := coalesce(NEW.venue_id, 0);
  v_prev text;
  v_seq bigint;
begin
  -- One writer per venue chain at a time; the next one reads the committed head.
  perform pg_advisory_xact_lock(hashtext('commander_audit_chain'), v_key);
  select l.entry_hash, l.chain_seq into v_prev, v_seq
    from public.commander_audit_logs l
   where coalesce(l.venue_id, 0) = v_key and l.chain_seq is not null
   order by l.chain_seq desc
   limit 1;
  NEW.chain_seq := coalesce(v_seq, 0) + 1;
  NEW.prev_hash := coalesce(v_prev, 'GENESIS');
  NEW.entry_hash := public.commander_audit_chain_hash(NEW.prev_hash, NEW);
  return NEW;
end
$$;

-- Backfill the existing history in the order it was written. The append-only
-- guard is off for this statement only, inside this transaction, and only the
-- three new columns are written; every recorded field is unchanged.
alter table public.commander_audit_logs disable trigger zz_ca_audit_append_only;
do $$
declare
  r public.commander_audit_logs;
  v_key integer := null;
  v_prev text;
  v_seq bigint;
  v_hash text;
begin
  for r in
    select * from public.commander_audit_logs
     where chain_seq is null
     order by coalesce(venue_id, 0), created_at, id
  loop
    if v_key is distinct from coalesce(r.venue_id, 0) then
      v_key := coalesce(r.venue_id, 0);
      v_prev := 'GENESIS';
      v_seq := 0;
    end if;
    v_seq := v_seq + 1;
    v_hash := public.commander_audit_chain_hash(v_prev, r);
    update public.commander_audit_logs
       set chain_seq = v_seq, prev_hash = v_prev, entry_hash = v_hash
     where id = r.id;
    v_prev := v_hash;
  end loop;
end
$$;
alter table public.commander_audit_logs enable trigger zz_ca_audit_append_only;

create unique index if not exists commander_audit_logs_chain_seq_uidx
  on public.commander_audit_logs ((coalesce(venue_id, 0)), chain_seq);

drop trigger if exists commander_audit_logs_zchain on public.commander_audit_logs;
create trigger commander_audit_logs_zchain
  before insert on public.commander_audit_logs
  for each row execute function public.commander_audit_logs_chain();

create or replace function public.commander_verify_audit_chain(p_venue_id integer)
returns table (valid boolean, checked bigint, head_seq bigint, head_hash text,
               broken_seq bigint, broken_id uuid, reason text)
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_key integer := coalesce(p_venue_id, 0);
  r public.commander_audit_logs;
  v_prev text := 'GENESIS';
  v_expected bigint := 1;
  v_n bigint := 0;
  v_unchained uuid;
begin
  select l.id into v_unchained from public.commander_audit_logs l
   where coalesce(l.venue_id, 0) = v_key and l.chain_seq is null limit 1;
  if v_unchained is not null then
    return query select false, 0::bigint, null::bigint, null::text, null::bigint, v_unchained,
      'A Row Was Written Without A Chain Link'::text;
    return;
  end if;

  for r in
    select * from public.commander_audit_logs l
     where coalesce(l.venue_id, 0) = v_key
     order by l.chain_seq
  loop
    v_n := v_n + 1;
    if r.chain_seq <> v_expected then
      return query select false, v_n, v_expected - 1, v_prev, v_expected, r.id, 'A Link Is Missing'::text;
      return;
    end if;
    if r.prev_hash is distinct from v_prev then
      return query select false, v_n, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Link Does Not Follow The Row Before It'::text;
      return;
    end if;
    if r.entry_hash is distinct from public.commander_audit_chain_hash(r.prev_hash, r) then
      return query select false, v_n, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Row Was Changed After It Was Written'::text;
      return;
    end if;
    v_prev := r.entry_hash;
    v_expected := v_expected + 1;
  end loop;

  return query select true, v_n, v_expected - 1, v_prev, null::bigint, null::uuid, null::text;
end
$$;

revoke all on function public.commander_audit_chain_hash(text, public.commander_audit_logs) from public, anon, authenticated;
revoke all on function public.commander_audit_logs_chain() from public, anon, authenticated;
revoke all on function public.commander_verify_audit_chain(integer) from public, anon, authenticated;
grant execute on function public.commander_audit_chain_hash(text, public.commander_audit_logs) to service_role;
grant execute on function public.commander_verify_audit_chain(integer) to service_role;

COMMIT;
