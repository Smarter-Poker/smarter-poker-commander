-- Fixture for scripts/ci/test-audit-chain-ops.sh, loaded after
-- audit-chain-schema.sql: the production shapes of the tables the nightly
-- check, the anchors and the purge run log write to, and the production
-- signature of fn_ca_raise_drift_incident (the path ca-cron-health-30m and the
-- ledger chain check file their alerts through). The stub keeps production's
-- one-open-incident-per-dedupe-key fold. No production data.
create table public.ca_detector_runs (
  id bigserial primary key, detector text not null,
  ran_at timestamptz not null default clock_timestamp(), detail jsonb not null default '{}'::jsonb
);

create table public.cron_execution_log (
  id uuid primary key default gen_random_uuid(), job_name text not null,
  status text default 'running', started_at timestamptz default now(), completed_at timestamptz,
  result jsonb default '{}'::jsonb, error text, duration_ms integer
);
alter table public.cron_execution_log enable row level security;
grant select on public.cron_execution_log to anon, authenticated;
grant all on public.cron_execution_log to service_role;

create table public.ca_drift_incidents (
  id uuid primary key default gen_random_uuid(),
  classification text not null, severity text not null, layer text not null, source text not null,
  dedupe_key text not null, entity_type text, entity_id uuid, discrepancy_amount numeric,
  suspected_cause text, metadata jsonb not null default '{}'::jsonb, status text not null default 'open',
  occurrences integer not null default 1, created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create unique index ca_drift_incidents_open_dedupe on public.ca_drift_incidents (dedupe_key) where status <> 'resolved';

create function public.fn_ca_raise_drift_incident(
  p_source text, p_classification text, p_severity text, p_dedupe_key text,
  p_discrepancy numeric DEFAULT NULL, p_expected numeric DEFAULT NULL, p_actual numeric DEFAULT NULL,
  p_layer text DEFAULT NULL, p_entity_type text DEFAULT NULL, p_entity_id uuid DEFAULT NULL,
  p_club_id uuid DEFAULT NULL, p_union_id uuid DEFAULT NULL, p_table_id uuid DEFAULT NULL,
  p_tournament_id uuid DEFAULT NULL, p_hand_id uuid DEFAULT NULL, p_settlement_id text DEFAULT NULL,
  p_wallet_ids uuid[] DEFAULT NULL, p_transaction_ids uuid[] DEFAULT NULL, p_suspected_cause text DEFAULT NULL,
  p_ledger_balanced boolean DEFAULT NULL, p_metadata jsonb DEFAULT NULL)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  -- Production files only platform-wide findings (no club or union) for every
  -- estate; the nightly check must never pass one, or it would be dropped.
  if p_club_id is not null or p_union_id is not null or coalesce(p_metadata->>'club_id', '') <> ''
     or coalesce(p_metadata->>'union_id', '') <> '' then
    raise exception 'fixture: a scoped finding would be filtered by fn_ca_is_midway_scope';
  end if;
  update public.ca_drift_incidents set occurrences = occurrences + 1, last_seen_at = now(),
         suspected_cause = coalesce(p_suspected_cause, suspected_cause), metadata = coalesce(p_metadata, metadata)
   where dedupe_key = p_dedupe_key and status <> 'resolved'
  returning id into v_id;
  if v_id is not null then return v_id; end if;
  insert into public.ca_drift_incidents (classification, severity, layer, source, dedupe_key, entity_type, entity_id,
    discrepancy_amount, suspected_cause, metadata)
  values (p_classification, p_severity, coalesce(p_layer, 'unknown'), p_source, p_dedupe_key, p_entity_type, p_entity_id,
    coalesce(p_discrepancy, 0), p_suspected_cause, coalesce(p_metadata, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end $$;
