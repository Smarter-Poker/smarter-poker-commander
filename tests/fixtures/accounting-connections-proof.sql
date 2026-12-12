-- Assertions for scripts/ci/test-accounting-connections.sh, run after the
-- accounting migration is installed on the fixture schema.
\set ON_ERROR_STOP 1

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;

-- Grants: service_role only, RLS on, a policy for service_role and none for anyone else.
select pg_temp.check(not has_table_privilege('anon', 'public.commander_accounting_connections', 'SELECT'), 'anon cannot read connections');
select pg_temp.check(not has_table_privilege('authenticated', 'public.commander_accounting_connections', 'SELECT'), 'authenticated cannot read connections');
select pg_temp.check(not has_table_privilege('authenticated', 'public.commander_accounting_connections', 'UPDATE'), 'authenticated cannot write connections');
select pg_temp.check(not has_table_privilege('anon', 'public.commander_accounting_posts', 'INSERT'), 'anon cannot write posts');
select pg_temp.check(not has_table_privilege('authenticated', 'public.commander_accounting_posts', 'SELECT'), 'authenticated cannot read posts');
select pg_temp.check(has_table_privilege('service_role', 'public.commander_accounting_connections', 'UPDATE'), 'service_role writes connections');
select pg_temp.check(has_table_privilege('service_role', 'public.commander_accounting_posts', 'INSERT'), 'service_role writes posts');
select pg_temp.check(not has_table_privilege('service_role', 'public.commander_accounting_posts', 'DELETE'), 'not even service_role deletes posting history');
select pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.commander_accounting_connections'::regclass, 'public.commander_accounting_posts'::regclass)), 'RLS on both tables');
select pg_temp.check((select count(*) = 2 and bool_and(roles = '{service_role}') from pg_policies where tablename in ('commander_accounting_connections', 'commander_accounting_posts')), 'one service_role policy per table, no other');
select pg_temp.check(not has_function_privilege('anon', 'public.commander_accounting_posts_guard()', 'EXECUTE'), 'anon cannot run the guard function');

-- As the authenticated role a row is invisible and unwritable.
insert into commander_accounting_connections (venue_id, provider, external_org_id, org_name, access_token_enc, refresh_token_enc, token_expires_at, connected_at)
values (7, 'quickbooks', '9130', 'Club Seven Books', 'v1.aaaa.bbbb.cccc', 'v1.dddd.eeee.ffff', now() + interval '1 hour', now());
set role authenticated;
do $$ begin
  perform 1 from commander_accounting_connections;
  raise exception 'FAILED: authenticated read the connections table';
exception when insufficient_privilege then null; end $$;
reset role;
set role anon;
do $$ begin
  insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key) values (7, 'xero', '2026-12-10', 'cc-anon-key-1');
  raise exception 'FAILED: anon wrote a post';
exception when insufficient_privilege then null; end $$;
reset role;

-- Tokens are stored only as server ciphertext; a plaintext token is refused.
do $$ begin
  update commander_accounting_connections set access_token_enc = 'eyJhbGciOiJSUzI1NiJ9 plain token' where venue_id = 7;
  raise exception 'FAILED: a plaintext token was stored';
exception when check_violation then null; end $$;
-- A disconnected row keeps no tokens.
do $$ begin
  update commander_accounting_connections set disconnected_at = now() where venue_id = 7;
  raise exception 'FAILED: a disconnected row kept its tokens';
exception when check_violation then null; end $$;
update commander_accounting_connections set access_token_enc = null, refresh_token_enc = null, disconnected_at = now() where venue_id = 7;
select pg_temp.check((select disconnected_at is not null from commander_accounting_connections where venue_id = 7), 'disconnect clears tokens');
-- Provider names and the map shape are checked.
do $$ begin
  insert into commander_accounting_connections (venue_id, provider) values (9, 'sage');
  raise exception 'FAILED: an unknown provider was accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into commander_accounting_connections (venue_id, provider, account_map) values (9, 'xero', '[]');
  raise exception 'FAILED: an array account map was accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into commander_accounting_connections (venue_id, provider) values (404, 'xero');
  raise exception 'FAILED: a connection for no venue was accepted';
exception when foreign_key_violation then null; end $$;

-- One pending-or-posted row per venue, provider and day.
insert into commander_accounting_posts (id, venue_id, provider, business_date, idempotency_key, line_count, total_debits)
values ('20000000-0000-0000-0000-000000000001', 7, 'quickbooks', '2026-12-10', 'cc-quickbooks-7-a', 6, 1234.56);
do $$ begin
  insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key) values (7, 'quickbooks', '2026-12-10', 'cc-quickbooks-7-b');
  raise exception 'FAILED: a second pending post for the same day';
exception when unique_violation then null; end $$;
-- The other provider and another day are separate.
insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key) values (7, 'xero', '2026-12-10', 'cc-xero-7-a');
insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key) values (7, 'quickbooks', '2026-12-09', 'cc-quickbooks-7-c');
-- A failed attempt frees the day for a retry and stays in the history.
update commander_accounting_posts set status = 'failed', error = 'Provider Did Not Answer', ambiguous = true where id = '20000000-0000-0000-0000-000000000001';
insert into commander_accounting_posts (id, venue_id, provider, business_date, idempotency_key, line_count, total_debits)
values ('20000000-0000-0000-0000-000000000002', 7, 'quickbooks', '2026-12-10', 'cc-quickbooks-7-a', 6, 1234.56);
select pg_temp.check((select count(*) = 2 from commander_accounting_posts where venue_id = 7 and provider = 'quickbooks' and business_date = '2026-12-10'), 'failed attempt kept beside the retry');
do $$ begin
  update commander_accounting_posts set status = 'pending' where id = '20000000-0000-0000-0000-000000000001';
  raise exception 'FAILED: a failed attempt was revived';
exception when sqlstate 'P0403' then null; end $$;
-- Posted needs the provider's reference; once posted the row is final.
do $$ begin
  update commander_accounting_posts set status = 'posted' where id = '20000000-0000-0000-0000-000000000002';
  raise exception 'FAILED: posted without a provider reference';
exception when check_violation then null; end $$;
update commander_accounting_posts set status = 'posted', provider_ref = '148', posted_at = now() where id = '20000000-0000-0000-0000-000000000002';
do $$ begin
  insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key) values (7, 'quickbooks', '2026-12-10', 'cc-quickbooks-7-d');
  raise exception 'FAILED: a posted day was posted again';
exception when unique_violation then null; end $$;
do $$ begin
  update commander_accounting_posts set provider_ref = '149' where id = '20000000-0000-0000-0000-000000000002';
  raise exception 'FAILED: a posted record was changed';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  delete from commander_accounting_posts where id = '20000000-0000-0000-0000-000000000002';
  raise exception 'FAILED: a posted record was deleted';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  update commander_accounting_posts set business_date = '2026-12-01' where provider = 'xero' and venue_id = 7;
  raise exception 'FAILED: an attempt moved to another day';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  insert into commander_accounting_posts (venue_id, provider, business_date, idempotency_key, total_debits) values (9, 'xero', '2026-12-10', 'cc-xero-9-a', -1);
  raise exception 'FAILED: negative debits accepted';
exception when check_violation then null; end $$;
