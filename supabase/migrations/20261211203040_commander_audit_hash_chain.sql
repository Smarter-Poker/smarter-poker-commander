-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_audit_logs' AND column_name='entry_hash') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='commander_audit_logs_zchain' AND tgrelid='public.commander_audit_logs'::regclass AND tgenabled='O') AND (SELECT tgenabled FROM pg_trigger WHERE tgname='zz_ca_audit_append_only' AND tgrelid='public.commander_audit_logs'::regclass)='O' AND NOT EXISTS (SELECT 1 FROM (SELECT DISTINCT coalesce(venue_id, 0) AS k FROM public.commander_audit_logs WHERE chain_seq IS NULL) h WHERE NOT EXISTS (SELECT 1 FROM public.commander_audit_logs g WHERE coalesce(g.venue_id, 0) = h.k AND g.chain_seq = 1 AND g.action = 'audit_chain_genesis')) AND has_function_privilege('service_role','public.commander_verify_audit_chain(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_verify_audit_chain(integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_verify_audit_chain(integer)','EXECUTE')
--
-- The audit trail is chained when it is written (2026-12-11).
--
-- The Regulatory Audit Pack used to build its SHA-256 chain at export time,
-- over whatever rows the export read. A chain made at export time proves only
-- that the export is internally consistent: a row changed before the export
-- would be chained as if it were original. Each new row now carries its place
-- in its venue's chain from the moment it is inserted:
--
--   chain_seq   1, 2, 3 ... per venue (venue_id NULL is its own chain, key 0)
--   prev_hash   the entry_hash of the row before it ('GENESIS' for the first)
--   entry_hash  sha256(prev_hash || '|' || every recorded field of the row)
--
-- EXISTING ROWS ARE NOT TOUCHED. The table is append-only
-- (zz_ca_audit_append_only) and stays that way throughout; this migration
-- never updates or deletes an audit row. Instead, each venue that already has
-- history gets one new row, action 'audit_chain_genesis', as link 1 of its
-- chain. Its metadata seals that history: how many rows there were, when the
-- newest was written, and a SHA-256 digest over every one of them in written
-- order. Every later row chains from it.
--
-- commander_verify_audit_chain(venue) recomputes the sealed digest over the
-- unchained history, then walks the chain, and names the first thing that
-- does not hold. The append-only guard stops changes; the chain and the seal
-- make any change that got past it (a recorded erasure) visible in the pack.
--
-- staff_id and user_id are not hashed: their foreign keys set staff_id to
-- NULL when a staff record is deleted and remove the rows when a profile is
-- deleted, which is housekeeping, not tampering. The actor_name recorded at
-- write time is hashed, so who acted is still sealed. A profile deletion that
-- removes rows shows as a missing link, which is what happened.
--
-- Hashing and verification are both in SQL, so they read the same values the
-- same way. The hash input is an explicit list of today's columns and the
-- timestamp as integer microseconds, so neither a session time zone nor a
-- column added later changes an existing row's hash.
BEGIN;
set local lock_timeout = '5s';

-- Nullable columns with no default: adding them rewrites no row.
alter table public.commander_audit_logs
  add column if not exists chain_seq bigint,
  add column if not exists prev_hash text,
  add column if not exists entry_hash text;

create or replace function public.commander_audit_chain_hash(p_prev text, r public.commander_audit_logs)
returns text language sql stable set search_path = pg_catalog, public as $$
  select encode(sha256(convert_to(
    coalesce(p_prev, 'GENESIS') || '|' || jsonb_build_object(
      'id', r.id, 'venue_id', r.venue_id,
      'actor_type', r.actor_type, 'actor_name', r.actor_name, 'action', r.action,
      'action_category', r.action_category, 'target_type', r.target_type, 'target_id', r.target_id,
      'target_name', r.target_name, 'changes', r.changes, 'metadata', r.metadata,
      'ip_address', r.ip_address::text, 'user_agent', r.user_agent, 'request_id', r.request_id,
      'status', r.status, 'error_message', r.error_message,
      'created_at_us', (extract(epoch from r.created_at) * 1000000)::bigint
    )::text, 'UTF8')), 'hex')
$$;

-- The seal over a venue's unchained history: row count, newest timestamp and
-- a digest of each row's own hash, in written order.
create or replace function public.commander_audit_history_seal(p_key integer)
returns jsonb language sql stable set search_path = pg_catalog, public as $$
  select jsonb_build_object(
    'historical_rows', count(*),
    'historical_last_created_at_us', max((extract(epoch from h.created_at) * 1000000)::bigint),
    'historical_digest', encode(sha256(convert_to(
      coalesce(string_agg(public.commander_audit_chain_hash('HISTORY', h), '' order by h.created_at, h.id), ''),
      'UTF8')), 'hex')
  )
  from public.commander_audit_logs h
  where coalesce(h.venue_id, 0) = p_key and h.chain_seq is null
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

create unique index if not exists commander_audit_logs_chain_seq_uidx
  on public.commander_audit_logs ((coalesce(venue_id, 0)), chain_seq);

drop trigger if exists commander_audit_logs_zchain on public.commander_audit_logs;
create trigger commander_audit_logs_zchain
  before insert on public.commander_audit_logs
  for each row execute function public.commander_audit_logs_chain();

-- One genesis row per venue with history, inserted (never updated) while the
-- history is held still, so the seal and the chain start at the same moment.
lock table public.commander_audit_logs in share row exclusive mode;
insert into public.commander_audit_logs (venue_id, actor_type, actor_name, action, action_category, status, changes, metadata)
select h.k_venue, 'system', 'Audit Chain', 'audit_chain_genesis', 'settings', 'success', null,
       public.commander_audit_history_seal(h.k) || jsonb_build_object('sealed_by', '20261211210000_commander_audit_hash_chain')
  from (select distinct coalesce(venue_id, 0) as k, venue_id as k_venue
          from public.commander_audit_logs where chain_seq is null) h
 where not exists (
   select 1 from public.commander_audit_logs g
    where coalesce(g.venue_id, 0) = h.k and g.action = 'audit_chain_genesis' and g.chain_seq = 1);

create or replace function public.commander_verify_audit_chain(p_venue_id integer)
returns table (valid boolean, checked bigint, head_seq bigint, head_hash text,
               broken_seq bigint, broken_id uuid, reason text,
               historical_rows bigint, historical_sealed boolean)
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_key integer := coalesce(p_venue_id, 0);
  r public.commander_audit_logs;
  v_prev text := 'GENESIS';
  v_expected bigint := 1;
  v_n bigint := 0;
  v_genesis public.commander_audit_logs;
  v_seal jsonb := public.commander_audit_history_seal(v_key);
  v_hist bigint := (v_seal->>'historical_rows')::bigint;
begin
  -- History before the chain must match the seal in the venue's first link.
  select * into v_genesis from public.commander_audit_logs l
   where coalesce(l.venue_id, 0) = v_key and l.chain_seq = 1;
  if v_hist > 0 then
    if v_genesis.id is null or v_genesis.action <> 'audit_chain_genesis' then
      return query select false, 0::bigint, null::bigint, null::text, null::bigint, null::uuid,
        'Rows Were Written Outside The Chain'::text, v_hist, false;
      return;
    end if;
    if (v_genesis.metadata->>'historical_rows')::bigint is distinct from v_hist
       or v_genesis.metadata->>'historical_digest' is distinct from v_seal->>'historical_digest'
       or (v_genesis.metadata->>'historical_last_created_at_us')::bigint is distinct from (v_seal->>'historical_last_created_at_us')::bigint then
      return query select false, 0::bigint, null::bigint, null::text, 1::bigint, v_genesis.id,
        'History Before The Chain Was Changed'::text, v_hist, false;
      return;
    end if;
  end if;

  for r in
    select * from public.commander_audit_logs l
     where coalesce(l.venue_id, 0) = v_key and l.chain_seq is not null
     order by l.chain_seq
  loop
    v_n := v_n + 1;
    if r.chain_seq <> v_expected then
      return query select false, v_n, v_expected - 1, v_prev, v_expected, r.id, 'A Link Is Missing'::text, v_hist, v_hist > 0;
      return;
    end if;
    if r.prev_hash is distinct from v_prev then
      return query select false, v_n, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Link Does Not Follow The Row Before It'::text, v_hist, v_hist > 0;
      return;
    end if;
    if r.entry_hash is distinct from public.commander_audit_chain_hash(r.prev_hash, r) then
      return query select false, v_n, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Row Was Changed After It Was Written'::text, v_hist, v_hist > 0;
      return;
    end if;
    v_prev := r.entry_hash;
    v_expected := v_expected + 1;
  end loop;

  return query select true, v_n, v_expected - 1, v_prev, null::bigint, null::uuid, null::text, v_hist, v_hist > 0;
end
$$;

revoke all on function public.commander_audit_chain_hash(text, public.commander_audit_logs) from public, anon, authenticated;
revoke all on function public.commander_audit_history_seal(integer) from public, anon, authenticated;
revoke all on function public.commander_audit_logs_chain() from public, anon, authenticated;
revoke all on function public.commander_verify_audit_chain(integer) from public, anon, authenticated;
grant execute on function public.commander_audit_chain_hash(text, public.commander_audit_logs) to service_role;
grant execute on function public.commander_audit_history_seal(integer) to service_role;
grant execute on function public.commander_verify_audit_chain(integer) to service_role;

COMMIT;
