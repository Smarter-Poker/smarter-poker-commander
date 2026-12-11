-- @live-proof: to_regclass('public.commander_audit_chain_checkpoints') IS NOT NULL AND to_regclass('public.commander_audit_chain_anchors') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='zz_ca_audit_append_only' AND tgrelid='public.commander_audit_chain_anchors'::regclass AND tgenabled='O') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='zz_ca_audit_append_only' AND tgrelid='public.commander_audit_chain_checkpoints'::regclass AND tgenabled='O') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname='commander-audit-chain-nightly' AND schedule='35 4 * * *' AND active) AND has_function_privilege('service_role','public.commander_verify_audit_chain_since_checkpoint(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_verify_audit_chain_since_checkpoint(integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_verify_audit_chain_since_checkpoint(integer)','EXECUTE') AND has_function_privilege('service_role','public.commander_audit_chain_nightly()','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_audit_chain_nightly()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_audit_chain_nightly()','EXECUTE') AND NOT has_table_privilege('authenticated','public.commander_audit_chain_anchors','SELECT') AND NOT has_table_privilege('anon','public.commander_audit_chain_checkpoints','SELECT') AND position('/commander/db/purge-expired-exports' in pg_get_functiondef('public.commander_purge_expired_exports()'::regprocedure)) > 0
--
-- The audit chain is checked every night, and its heads leave the database
-- (2026-12-11). Builds on 20261211203040_commander_audit_hash_chain and
-- 20261211203049_commander_purge_expired_exports, both already installed.
--
-- 1. CHECKPOINTS. commander_verify_audit_chain(venue) walks a venue's chain
--    from link 1 every time. commander_verify_audit_chain_since_checkpoint
--    (venue) starts from the newest checkpoint instead, and records a new one
--    when the walk holds. A checkpoint is trusted only while its row still
--    carries the entry_hash it recorded AND that row still hashes to it: every
--    checkpoint of the venue is re-checked on every run (one row per night, so
--    the check stays small), and the sealed history before the chain is
--    re-checked the same way the full walk checks it. The full walk stays
--    available, and the nightly run uses it every Sunday (UTC).
--
-- 2. NIGHTLY CHECK. commander_audit_chain_nightly() runs the checkpointed walk
--    for every venue key (every key with audit rows, and every key that has a
--    checkpoint, so a venue whose rows all vanished is still checked). A
--    failure is filed through public.fn_ca_raise_drift_incident, the same path
--    ca-cron-health-30m (fn_ca_cron_failure_watch) and the ledger chain check
--    (fn_ca_verify_ledger_chain) use: a ca_drift_incidents row, its incident
--    event, the server financial alert and the incident notification. The run
--    itself is recorded in ca_detector_runs. pg_cron runs it at 04:35 UTC.
--
-- 3. OUTSIDE ANCHOR. Each night every venue's chain head (link number and
--    hash) is appended to commander_audit_chain_anchors. The weekly owner
--    email prints the newest one as "Audit Chain Fingerprint", so a copy of
--    the head lives in owners' inboxes, outside this database.
--
-- 4. PURGE RUN LOG. commander_purge_expired_exports() (hourly) now writes one
--    cron_execution_log row per run, job_name
--    '/commander/db/purge-expired-exports', with {purged: n}. A failed purge
--    is recorded as status 'error' with its message instead of vanishing.
--
-- Nothing existing is updated or deleted. Both new tables are append-only
-- with the shared guard (fn_ca_audit_append_only), closed to anon and
-- authenticated, and only readable (never writable) by the service role:
-- the SECURITY DEFINER functions are the only writers.
BEGIN;
set local lock_timeout = '5s';

create table if not exists public.commander_audit_chain_checkpoints (
  venue_key integer not null,
  chain_seq bigint not null,
  entry_hash text not null,
  checked_at timestamptz not null default now(),
  primary key (venue_key, chain_seq)
);

create table if not exists public.commander_audit_chain_anchors (
  id bigserial primary key,
  venue_key integer not null,
  anchor_date date not null,
  head_seq bigint,
  head_hash text,
  verified boolean not null,
  reason text,
  anchored_at timestamptz not null default now(),
  constraint commander_audit_chain_anchors_one_per_day unique (venue_key, anchor_date)
);

alter table public.commander_audit_chain_checkpoints enable row level security;
alter table public.commander_audit_chain_anchors enable row level security;
revoke all on public.commander_audit_chain_checkpoints from public, anon, authenticated, service_role;
revoke all on public.commander_audit_chain_anchors from public, anon, authenticated, service_role;
revoke all on sequence public.commander_audit_chain_anchors_id_seq from public, anon, authenticated, service_role;
grant select on public.commander_audit_chain_checkpoints to service_role;
grant select on public.commander_audit_chain_anchors to service_role;

drop trigger if exists zz_ca_audit_append_only on public.commander_audit_chain_checkpoints;
create trigger zz_ca_audit_append_only before update or delete on public.commander_audit_chain_checkpoints
  for each row execute function public.fn_ca_audit_append_only();
drop trigger if exists zz_ca_audit_no_truncate on public.commander_audit_chain_checkpoints;
create trigger zz_ca_audit_no_truncate before truncate on public.commander_audit_chain_checkpoints
  for each statement execute function public.fn_ca_audit_append_only();
drop trigger if exists zz_ca_audit_append_only on public.commander_audit_chain_anchors;
create trigger zz_ca_audit_append_only before update or delete on public.commander_audit_chain_anchors
  for each row execute function public.fn_ca_audit_append_only();
drop trigger if exists zz_ca_audit_no_truncate on public.commander_audit_chain_anchors;
create trigger zz_ca_audit_no_truncate before truncate on public.commander_audit_chain_anchors
  for each statement execute function public.fn_ca_audit_append_only();

create or replace function public.commander_verify_audit_chain_since_checkpoint(p_venue_id integer)
returns table (valid boolean, checked bigint, from_seq bigint, head_seq bigint, head_hash text,
               broken_seq bigint, broken_id uuid, reason text,
               checkpoint_seq bigint, checkpoint_recorded boolean)
language plpgsql volatile security definer set search_path = pg_catalog, public as $$
declare
  v_key integer := coalesce(p_venue_id, 0);
  r public.commander_audit_logs;
  v_genesis public.commander_audit_logs;
  v_seal jsonb := public.commander_audit_history_seal(v_key);
  v_hist bigint := (v_seal->>'historical_rows')::bigint;
  v_cp_seq bigint;
  v_cp_hash text;
  v_bad_seq bigint;
  v_bad_id uuid;
  v_bad_missing boolean;
  v_prev text := 'GENESIS';
  v_expected bigint := 1;
  v_from bigint := 1;
  v_n bigint := 0;
  v_recorded boolean := false;
begin
  -- History before the chain must still match the seal in the first link.
  select * into v_genesis from public.commander_audit_logs l
   where coalesce(l.venue_id, 0) = v_key and l.chain_seq = 1;
  if v_hist > 0 then
    if v_genesis.id is null or v_genesis.action <> 'audit_chain_genesis' then
      return query select false, 0::bigint, null::bigint, null::bigint, null::text, null::bigint, null::uuid,
        'Rows Were Written Outside The Chain'::text, null::bigint, false;
      return;
    end if;
    if (v_genesis.metadata->>'historical_rows')::bigint is distinct from v_hist
       or v_genesis.metadata->>'historical_digest' is distinct from v_seal->>'historical_digest'
       or (v_genesis.metadata->>'historical_last_created_at_us')::bigint is distinct from (v_seal->>'historical_last_created_at_us')::bigint then
      return query select false, 0::bigint, null::bigint, null::bigint, null::text, 1::bigint, v_genesis.id,
        'History Before The Chain Was Changed'::text, null::bigint, false;
      return;
    end if;
  end if;

  -- Every checkpoint must still name a row that carries its hash and still
  -- hashes to it. A checkpoint that fails this is never walked from.
  select c.chain_seq, l.id, l.id is null
    into v_bad_seq, v_bad_id, v_bad_missing
    from public.commander_audit_chain_checkpoints c
    left join public.commander_audit_logs l
      on coalesce(l.venue_id, 0) = c.venue_key and l.chain_seq = c.chain_seq
   where c.venue_key = v_key
     and (l.id is null
          or l.entry_hash is distinct from c.entry_hash
          or l.entry_hash is distinct from public.commander_audit_chain_hash(l.prev_hash, l))
   order by c.chain_seq
   limit 1;
  if v_bad_seq is not null then
    return query select false, 0::bigint, null::bigint, null::bigint, null::text, v_bad_seq, v_bad_id,
      (case when v_bad_missing then 'A Checkpointed Link Is Missing' else 'A Checkpointed Link Was Changed' end)::text,
      v_bad_seq, false;
    return;
  end if;

  select c.chain_seq, c.entry_hash into v_cp_seq, v_cp_hash
    from public.commander_audit_chain_checkpoints c
   where c.venue_key = v_key
   order by c.chain_seq desc
   limit 1;
  if v_cp_seq is not null then
    v_prev := v_cp_hash;
    v_expected := v_cp_seq + 1;
    v_from := v_cp_seq + 1;
  end if;

  for r in
    select * from public.commander_audit_logs l
     where coalesce(l.venue_id, 0) = v_key and l.chain_seq is not null
       and l.chain_seq > coalesce(v_cp_seq, 0)
     order by l.chain_seq
  loop
    v_n := v_n + 1;
    if r.chain_seq <> v_expected then
      return query select false, v_n, v_from, v_expected - 1, v_prev, v_expected, r.id, 'A Link Is Missing'::text, v_cp_seq, false;
      return;
    end if;
    if r.prev_hash is distinct from v_prev then
      return query select false, v_n, v_from, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Link Does Not Follow The Row Before It'::text, v_cp_seq, false;
      return;
    end if;
    if r.entry_hash is distinct from public.commander_audit_chain_hash(r.prev_hash, r) then
      return query select false, v_n, v_from, v_expected - 1, v_prev, r.chain_seq, r.id,
        'A Row Was Changed After It Was Written'::text, v_cp_seq, false;
      return;
    end if;
    v_prev := r.entry_hash;
    v_expected := v_expected + 1;
  end loop;

  if v_expected - 1 > coalesce(v_cp_seq, 0) then
    insert into public.commander_audit_chain_checkpoints (venue_key, chain_seq, entry_hash)
    values (v_key, v_expected - 1, v_prev)
    on conflict (venue_key, chain_seq) do nothing;
    v_recorded := found;
  end if;

  return query select true, v_n, v_from, v_expected - 1, v_prev, null::bigint, null::uuid, null::text,
    (case when v_recorded then v_expected - 1 else v_cp_seq end), v_recorded;
end
$$;

create or replace function public.commander_audit_chain_nightly()
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  k integer;
  -- Sunday (UTC), or a session that asks for it with
  -- set commander.audit_chain_full_walk = 'on' before calling.
  v_full_walk boolean := extract(isodow from now() at time zone 'UTC') = 7
                         or coalesce(current_setting('commander.audit_chain_full_walk', true), '') = 'on';
  v_date date := (now() at time zone 'UTC')::date;
  v_valid boolean;
  v_reason text;
  v_broken_seq bigint;
  v_broken_id uuid;
  v_mode text;
  v_head_seq bigint;
  v_head_hash text;
  v_venues integer := 0;
  v_failed integer := 0;
  v_anchored integer := 0;
  v_failures jsonb := '[]'::jsonb;
  v_out jsonb;
begin
  for k in
    select coalesce(l.venue_id, 0) from public.commander_audit_logs l
    union
    select c.venue_key from public.commander_audit_chain_checkpoints c
    order by 1
  loop
    v_venues := v_venues + 1;
    v_mode := 'checkpoint';
    begin
      -- Sundays: the full walk from link 1 first, so a checkpoint is never
      -- recorded on top of a chain the full walk finds broken.
      v_valid := true;
      if v_full_walk then
        v_mode := 'full_walk';
        select x.valid, x.reason, x.broken_seq, x.broken_id
          into v_valid, v_reason, v_broken_seq, v_broken_id
          from public.commander_verify_audit_chain(k) x;
      end if;
      if v_valid then
        v_mode := 'checkpoint';
        select x.valid, x.reason, x.broken_seq, x.broken_id
          into v_valid, v_reason, v_broken_seq, v_broken_id
          from public.commander_verify_audit_chain_since_checkpoint(k) x;
      end if;
    exception when others then
      v_valid := false;
      v_mode := 'check_failed';
      v_reason := 'The Check Could Not Run: ' || left(SQLERRM, 200);
      v_broken_seq := null;
      v_broken_id := null;
    end;

    if not coalesce(v_valid, false) then
      v_failed := v_failed + 1;
      v_failures := v_failures || jsonb_build_object('venue_key', k, 'reason', v_reason, 'broken_seq', v_broken_seq, 'mode', v_mode);
      perform public.fn_ca_raise_drift_incident(
        p_source => 'commander_audit_chain_nightly',
        p_classification => 'unauthorized_adjustment',
        p_severity => 'critical',
        p_dedupe_key => 'commander-audit-chain:venue-' || k::text || ':'
                        || case when v_mode = 'check_failed' then 'check-failed'
                                else 'seq-' || coalesce(v_broken_seq::text, 'none') end,
        p_discrepancy => 0,
        p_layer => 'reporting',
        p_entity_type => 'commander_audit_logs',
        p_entity_id => v_broken_id,
        p_suspected_cause => 'Commander audit chain for venue key ' || k::text || ' failed its nightly '
                             || replace(v_mode, '_', ' ') || ' check'
                             || coalesce(' at link ' || v_broken_seq::text, '') || ': '
                             || coalesce(v_reason, 'no reason given')
                             || '. Run commander_verify_audit_chain(' || k::text || ') for the full walk.',
        p_metadata => jsonb_build_object('venue_key', k, 'broken_seq', v_broken_seq, 'broken_id', v_broken_id,
                                         'reason', v_reason, 'mode', v_mode));
    end if;

    -- The head as it stands, verified or not: the anchor records what is there.
    v_head_seq := null;
    v_head_hash := null;
    select l.chain_seq, l.entry_hash into v_head_seq, v_head_hash
      from public.commander_audit_logs l
     where coalesce(l.venue_id, 0) = k and l.chain_seq is not null
     order by l.chain_seq desc
     limit 1;
    insert into public.commander_audit_chain_anchors (venue_key, anchor_date, head_seq, head_hash, verified, reason)
    values (k, v_date, v_head_seq, v_head_hash, coalesce(v_valid, false), v_reason)
    on conflict (venue_key, anchor_date) do nothing;
    if found then v_anchored := v_anchored + 1; end if;
  end loop;

  v_out := jsonb_build_object('venues', v_venues, 'failed', v_failed, 'anchored', v_anchored,
                              'full_walk', v_full_walk, 'failures', v_failures);
  insert into public.ca_detector_runs (detector, detail)
  values ('commander_audit_chain_nightly', v_out || jsonb_build_object('pass', v_failed = 0));
  return v_out;
end
$$;

-- The hourly purge, unchanged in what it clears, now leaves one run record.
create or replace function public.commander_purge_expired_exports()
returns integer language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_count integer;
  v_started timestamptz := clock_timestamp();
  v_error text;
begin
  begin
    update public.commander_export_jobs
       set file_url = null
     where file_url is not null
       and expires_at is not null
       and expires_at < now();
    get diagnostics v_count = row_count;
  exception when others then
    v_error := left(SQLERRM, 500);
    v_count := null;
  end;
  insert into public.cron_execution_log (job_name, status, started_at, completed_at, duration_ms, result, error)
  values ('/commander/db/purge-expired-exports',
          case when v_error is null then 'success' else 'error' end,
          v_started, clock_timestamp(),
          (extract(epoch from clock_timestamp() - v_started) * 1000)::integer,
          case when v_error is null then jsonb_build_object('purged', v_count) else '{}'::jsonb end,
          v_error);
  if v_error is not null then
    raise warning 'commander_purge_expired_exports failed: %', v_error;
  end if;
  return v_count;
end
$$;

revoke all on function public.commander_verify_audit_chain_since_checkpoint(integer) from public, anon, authenticated;
revoke all on function public.commander_audit_chain_nightly() from public, anon, authenticated;
revoke all on function public.commander_purge_expired_exports() from public, anon, authenticated;
grant execute on function public.commander_verify_audit_chain_since_checkpoint(integer) to service_role;
grant execute on function public.commander_audit_chain_nightly() to service_role;
grant execute on function public.commander_purge_expired_exports() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'commander-audit-chain-nightly';
select cron.schedule('commander-audit-chain-nightly', '35 4 * * *', $cron$select public.commander_audit_chain_nightly()$cron$);

COMMIT;
