-- Fixture schema for scripts/ci/test-audit-chain-and-export-purge.sh: the
-- production shape of commander_audit_logs (columns, actor fill, the shared
-- append-only guard), commander_export_jobs, and the slice of pg_cron the
-- purge migration calls. No production data.
create table public.commander_staff (id uuid primary key, display_name text);
create table public.profiles (id uuid primary key, display_name text, full_name text, username text);
create table public.ca_audit_erasure_log (erased_by text, source_table text, operation text, old_row jsonb);

create table public.commander_audit_logs (
  id uuid primary key default gen_random_uuid(),
  venue_id integer, user_id uuid,
  staff_id uuid references public.commander_staff(id) on delete set null, actor_type text, actor_name text,
  action text, action_category text, target_type text, target_id text, target_name text,
  changes jsonb, metadata jsonb default '{}'::jsonb, ip_address inet, user_agent text,
  request_id text, status text default 'success', error_message text,
  created_at timestamptz default now()
);

create function public.commander_audit_logs_fill_actor() returns trigger language plpgsql as $$
begin
  if NEW.staff_id is not null and (NEW.actor_name is null or btrim(NEW.actor_name) = '') then
    select s.display_name into NEW.actor_name from public.commander_staff s where s.id = NEW.staff_id;
  end if;
  return NEW;
end $$;
create trigger commander_audit_logs_fill_actor before insert on public.commander_audit_logs
  for each row execute function public.commander_audit_logs_fill_actor();

create function public.fn_ca_audit_append_only() returns trigger language plpgsql security definer as $$
declare v_erasure text := nullif(current_setting('app.audit_erasure', true), '');
begin
  if TG_OP = 'TRUNCATE' then raise exception 'TRUNCATE forbidden' using errcode = 'P0403'; end if;
  -- A foreign-key cascade or SET NULL from deleting the referenced row (as in production).
  if pg_trigger_depth() > 1 then
    if TG_OP = 'DELETE' then return OLD; end if;
    return NEW;
  end if;
  if v_erasure is not null then
    insert into public.ca_audit_erasure_log values (v_erasure, TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
    if TG_OP = 'DELETE' then return OLD; end if;
    return NEW;
  end if;
  raise exception '% on % is forbidden: append-only', TG_OP, TG_TABLE_NAME using errcode = 'P0403';
end $$;
create trigger zz_ca_audit_append_only before delete or update on public.commander_audit_logs
  for each row execute function public.fn_ca_audit_append_only();

grant select on public.commander_audit_logs to anon, authenticated;
grant all on public.commander_audit_logs to service_role;

create table public.commander_export_jobs (
  id uuid primary key default gen_random_uuid(), venue_id integer, export_type text, format text,
  status text, file_url text, file_size integer, row_count integer,
  completed_at timestamptz, expires_at timestamptz, created_at timestamptz default now()
);

create schema cron;
create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns integer language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid
$$;
create function cron.unschedule(p_jobid integer) returns boolean language sql as $$
  delete from cron.job where jobid = p_jobid returning true
$$;

-- History that exists before the chain: two venues and one row with no venue,
-- one timestamp shared by two rows, and an actor filled from the staff table.
insert into public.commander_staff values ('00000000-0000-0000-0000-0000000000a1', 'Dana Floor');
insert into public.commander_audit_logs (id, venue_id, staff_id, action, changes, ip_address, created_at) values
  ('10000000-0000-0000-0000-000000000001', 7, '00000000-0000-0000-0000-0000000000a1', 'cash_out', '{"amount": 250}', '10.0.0.1', '2026-12-01 18:00:00+00'),
  ('10000000-0000-0000-0000-000000000002', 7, null, 'void', '{"amount": 40, "reason": "Rang Twice"}', null, '2026-12-01 18:00:00+00'),
  ('10000000-0000-0000-0000-000000000003', 7, null, 'comp_award', '{"points": 10}', null, '2026-12-02 03:30:00.123456+00'),
  ('10000000-0000-0000-0000-000000000004', 9, null, 'settings_change', '{"room_open": false}', null, '2026-12-01 12:00:00+00'),
  ('10000000-0000-0000-0000-000000000005', null, null, 'system_probe', null, null, '2026-12-01 12:00:00+00');

insert into public.commander_export_jobs (id, venue_id, export_type, format, status, file_url, completed_at, expires_at, created_at) values
  ('20000000-0000-0000-0000-000000000001', 7, 'players', 'csv', 'completed', 'cGxheWVyIGRhdGE=', now() - interval '8 days', now() - interval '1 day', now() - interval '8 days'),
  ('20000000-0000-0000-0000-000000000002', 7, 'ledger', 'csv', 'completed', 'bGVkZ2Vy', now() - interval '1 day', now() + interval '6 days', now() - interval '1 day'),
  ('20000000-0000-0000-0000-000000000003', 7, 'audit', 'json', 'completed', 'YXVkaXQ=', now() - interval '20 days', null, now() - interval '20 days');
