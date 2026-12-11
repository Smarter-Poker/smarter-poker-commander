-- @live-proof: to_regclass('public.commander_ctr_filings') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.commander_ctr_filings'::regclass) AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='commander_ctr_filings_venue_day_player_key') AND NOT has_table_privilege('anon','public.commander_ctr_filings','SELECT') AND NOT has_table_privilege('authenticated','public.commander_ctr_filings','SELECT') AND has_table_privilege('service_role','public.commander_ctr_filings','SELECT') AND has_function_privilege('service_role','public.commander_record_ctr_candidates(integer,date,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_record_ctr_candidates(integer,date,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_record_ctr_candidates(integer,date,jsonb)','EXECUTE') AND has_function_privilege('service_role','public.commander_record_ctr_filing(integer,uuid,text,text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_record_ctr_filing(integer,uuid,text,text,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_record_ctr_filing(integer,uuid,text,text,text,text)','EXECUTE')
--
-- Currency Transaction Report (CTR) tracking (2026-12-11, lane title31).
--
-- A casino or card club files a CTR for cash in or cash out of more than
-- $10,000 by or for one person in one gaming day (31 CFR 1021.311 and
-- 1021.313), within 15 days of the day of the transaction (31 CFR
-- 1010.306(a)(1)). Commander already flagged these players; nothing recorded
-- whether the report was ever filed. This table is that record: one row per
-- venue, business day and player, created by the Title 31 report route the
-- first time it sees the player over the line, and closed when a manager
-- records the FinCEN BSA ID of the filed report.
--
-- Only the service role reaches it (the Commander server routes). A filed
-- row cannot be changed, and no row can be deleted.
BEGIN;
set local lock_timeout = '2s';

create table if not exists public.commander_ctr_filings (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  business_date date not null,
  player_key text not null check (length(btrim(player_key)) between 1 and 200),
  player_name text not null check (length(player_name) between 1 and 200),
  total_cash_in numeric(12,2) not null default 0 check (total_cash_in >= 0),
  total_cash_out numeric(12,2) not null default 0 check (total_cash_out >= 0),
  due_date date generated always as (business_date + 15) stored,
  filed_at timestamptz,
  filed_by text,
  filed_by_name text,
  bsa_id text check (bsa_id is null or length(btrim(bsa_id)) between 1 and 40),
  notes text check (notes is null or length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint commander_ctr_filings_filed_has_bsa check (filed_at is null or bsa_id is not null)
);

create unique index if not exists commander_ctr_filings_venue_day_player_key
  on public.commander_ctr_filings (venue_id, business_date, player_key);
create index if not exists commander_ctr_filings_open_due
  on public.commander_ctr_filings (venue_id, due_date) where filed_at is null;

alter table public.commander_ctr_filings enable row level security;
revoke all on table public.commander_ctr_filings from public, anon, authenticated, service_role;
grant select, insert, update on table public.commander_ctr_filings to service_role;

-- A filed report is a record: its row is frozen. No row is ever deleted.
create or replace function public.commander_ctr_filings_guard()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if TG_OP = 'DELETE' or TG_OP = 'TRUNCATE' then
    raise exception 'CTR filing records cannot be deleted' using errcode = 'P0403';
  end if;
  if OLD.filed_at is not null then
    raise exception 'A filed CTR record cannot be changed' using errcode = 'P0403';
  end if;
  if NEW.venue_id is distinct from OLD.venue_id
     or NEW.business_date is distinct from OLD.business_date
     or NEW.player_key is distinct from OLD.player_key
     or NEW.created_at is distinct from OLD.created_at then
    raise exception 'A CTR record keeps its venue, day and player' using errcode = 'P0403';
  end if;
  NEW.updated_at := now();
  return NEW;
end
$$;

drop trigger if exists commander_ctr_filings_guard on public.commander_ctr_filings;
create trigger commander_ctr_filings_guard before update or delete on public.commander_ctr_filings
  for each row execute function public.commander_ctr_filings_guard();
drop trigger if exists commander_ctr_filings_no_truncate on public.commander_ctr_filings;
create trigger commander_ctr_filings_no_truncate before truncate on public.commander_ctr_filings
  for each statement execute function public.commander_ctr_filings_guard();

revoke all on function public.commander_ctr_filings_guard() from public, anon, authenticated;

-- Record the day's CTR players (idempotent). Only a side over $10,000 is
-- accepted, whatever the caller sends. An open row takes the latest totals;
-- a filed row is left as filed. Returns every record for that venue and day.
create or replace function public.commander_record_ctr_candidates(
  p_venue_id integer,
  p_business_date date,
  p_candidates jsonb
) returns setof public.commander_ctr_filings
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_venue_id is null or p_business_date is null then
    raise exception 'Venue and business date are required' using errcode = '22023';
  end if;
  if p_candidates is not null and jsonb_typeof(p_candidates) <> 'array' then
    raise exception 'Candidates must be an array' using errcode = '22023';
  end if;

  insert into public.commander_ctr_filings as f
    (venue_id, business_date, player_key, player_name, total_cash_in, total_cash_out)
  select distinct on (c.player_key)
         p_venue_id, p_business_date, c.player_key, c.player_name, c.cash_in, c.cash_out
    from (
      select left(btrim(e->>'player_key'), 200) as player_key,
             left(coalesce(nullif(btrim(e->>'player_name'), ''), 'Walk-In'), 200) as player_name,
             round(greatest(coalesce((e->>'total_cash_in')::numeric, 0), 0), 2) as cash_in,
             round(greatest(coalesce((e->>'total_cash_out')::numeric, 0), 0), 2) as cash_out
        from jsonb_array_elements(coalesce(p_candidates, '[]'::jsonb)) e
    ) c
   where nullif(c.player_key, '') is not null
     and (c.cash_in > 10000 or c.cash_out > 10000)
   order by c.player_key, greatest(c.cash_in, c.cash_out) desc
  on conflict (venue_id, business_date, player_key) do update
     set player_name = excluded.player_name,
         total_cash_in = excluded.total_cash_in,
         total_cash_out = excluded.total_cash_out
   where f.filed_at is null
     and (f.total_cash_in, f.total_cash_out, f.player_name)
         is distinct from (excluded.total_cash_in, excluded.total_cash_out, excluded.player_name);

  return query
    select * from public.commander_ctr_filings r
     where r.venue_id = p_venue_id and r.business_date = p_business_date
     order by r.player_name, r.player_key;
end
$$;

-- Record that a CTR was filed. Returns the closed row, or no row when the
-- record does not exist at that venue or was already filed.
create or replace function public.commander_record_ctr_filing(
  p_venue_id integer,
  p_filing_id uuid,
  p_bsa_id text,
  p_notes text,
  p_filed_by text,
  p_filed_by_name text
) returns setof public.commander_ctr_filings
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_venue_id is null or p_filing_id is null then
    raise exception 'Venue and filing are required' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_bsa_id, '')), '') is null or length(btrim(p_bsa_id)) > 40 then
    raise exception 'A BSA ID of up to 40 characters is required' using errcode = '22023';
  end if;
  return query
    update public.commander_ctr_filings f
       set filed_at = now(),
           bsa_id = btrim(p_bsa_id),
           notes = nullif(left(btrim(coalesce(p_notes, '')), 1000), ''),
           filed_by = nullif(left(coalesce(p_filed_by, ''), 200), ''),
           filed_by_name = nullif(left(coalesce(p_filed_by_name, ''), 200), '')
     where f.id = p_filing_id
       and f.venue_id = p_venue_id
       and f.filed_at is null
    returning f.*;
end
$$;

revoke all on function public.commander_record_ctr_candidates(integer, date, jsonb) from public, anon, authenticated;
revoke all on function public.commander_record_ctr_filing(integer, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.commander_record_ctr_candidates(integer, date, jsonb) to service_role;
grant execute on function public.commander_record_ctr_filing(integer, uuid, text, text, text, text) to service_role;

COMMIT;
