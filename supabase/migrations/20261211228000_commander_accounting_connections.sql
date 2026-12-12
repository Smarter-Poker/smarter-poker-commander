-- @live-proof: to_regclass('public.commander_accounting_connections') IS NOT NULL AND to_regclass('public.commander_accounting_posts') IS NOT NULL AND (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.commander_accounting_connections'::regclass, 'public.commander_accounting_posts'::regclass)) AND NOT has_table_privilege('anon', 'public.commander_accounting_connections', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_accounting_connections', 'SELECT') AND NOT has_table_privilege('anon', 'public.commander_accounting_posts', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_accounting_posts', 'SELECT') AND has_table_privilege('service_role', 'public.commander_accounting_posts', 'INSERT') AND to_regclass('public.commander_accounting_posts_one_open_per_day') IS NOT NULL
--
-- Post the day's journal to QuickBooks Online or Xero (2026-12-11, round 3 lane 8).
--
-- commander_accounting_connections: one row per venue and provider. The OAuth
--   tokens are stored ONLY as AES-256-GCM ciphertext made by the server
--   (src/lib/commander/accountingTokens.js, key ACCOUNTING_TOKEN_KEY, which
--   never reaches the database); a CHECK refuses anything that is not that
--   ciphertext shape, so a plaintext token cannot be written by mistake.
--   A disconnected row carries no tokens.
-- commander_accounting_posts: one row per attempt to post a business day.
--   A partial unique index allows ONE pending-or-posted row per venue,
--   provider and day: two presses cannot both post, and a failed attempt
--   stays in the history while the day can be tried again. A posted row is
--   final: it cannot be changed or deleted.
--
-- Both tables: RLS on, service_role only. No anon or authenticated grant
-- (Supabase's default privileges grant them on new tables, so they are
-- revoked explicitly). Every read and write goes through the Commander
-- server routes under pages/api/accounting/.
-- Adds only: no existing row is changed.
BEGIN;
set local lock_timeout = '2s';

create table if not exists public.commander_accounting_connections (
  venue_id integer not null references public.poker_venues(id),
  provider text not null check (provider in ('quickbooks', 'xero')),
  external_org_id text,
  org_name text,
  access_token_enc text
    check (access_token_enc is null or access_token_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  refresh_token_enc text
    check (refresh_token_enc is null or refresh_token_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  token_expires_at timestamptz,
  account_map jsonb not null default '{}'::jsonb check (jsonb_typeof(account_map) = 'object'),
  connected_by uuid,
  connected_at timestamptz,
  disconnected_at timestamptz,
  primary key (venue_id, provider),
  constraint commander_accounting_connections_disconnected_has_no_tokens
    check (disconnected_at is null or (access_token_enc is null and refresh_token_enc is null))
);

create table if not exists public.commander_accounting_posts (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null references public.poker_venues(id),
  provider text not null check (provider in ('quickbooks', 'xero')),
  business_date date not null,
  status text not null default 'pending' check (status in ('pending', 'posted', 'failed')),
  provider_ref text,
  line_count integer check (line_count is null or line_count >= 0),
  total_debits numeric(14, 2) check (total_debits is null or total_debits >= 0),
  idempotency_key text not null check (length(idempotency_key) between 8 and 128),
  ambiguous boolean not null default false,
  posted_by uuid,
  created_at timestamptz not null default now(),
  posted_at timestamptz,
  error text,
  constraint commander_accounting_posts_posted_has_ref
    check (status <> 'posted' or (provider_ref is not null and posted_at is not null))
);

create unique index if not exists commander_accounting_posts_one_open_per_day
  on public.commander_accounting_posts (venue_id, provider, business_date)
  where status in ('pending', 'posted');

create index if not exists commander_accounting_posts_venue_created
  on public.commander_accounting_posts (venue_id, created_at desc);

-- A posted journal is final here, as it is in the books.
create or replace function public.commander_accounting_posts_guard()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' then
      raise exception 'a posted journal record cannot be deleted' using errcode = 'P0403';
    end if;
    return old;
  end if;
  if old.status = 'posted' then
    raise exception 'a posted journal record cannot be changed' using errcode = 'P0403';
  end if;
  if old.status = 'failed' and new.status <> 'failed' then
    raise exception 'a failed attempt stays failed; post again as a new attempt' using errcode = 'P0403';
  end if;
  if new.venue_id <> old.venue_id or new.provider <> old.provider or new.business_date <> old.business_date
     or new.idempotency_key <> old.idempotency_key then
    raise exception 'the day, provider and key of an attempt do not change' using errcode = 'P0403';
  end if;
  return new;
end
$$;
revoke all on function public.commander_accounting_posts_guard() from public, anon, authenticated, service_role;

drop trigger if exists commander_accounting_posts_guard on public.commander_accounting_posts;
create trigger commander_accounting_posts_guard
  before update or delete on public.commander_accounting_posts
  for each row execute function public.commander_accounting_posts_guard();

alter table public.commander_accounting_connections enable row level security;
alter table public.commander_accounting_posts enable row level security;

revoke all on table public.commander_accounting_connections from public, anon, authenticated, service_role;
revoke all on table public.commander_accounting_posts from public, anon, authenticated, service_role;
grant select, insert, update on table public.commander_accounting_connections to service_role;
grant select, insert, update on table public.commander_accounting_posts to service_role;

drop policy if exists commander_accounting_connections_service_role on public.commander_accounting_connections;
create policy commander_accounting_connections_service_role on public.commander_accounting_connections
  for all to service_role using (true) with check (true);
drop policy if exists commander_accounting_posts_service_role on public.commander_accounting_posts;
create policy commander_accounting_posts_service_role on public.commander_accounting_posts
  for all to service_role using (true) with check (true);

COMMIT;
