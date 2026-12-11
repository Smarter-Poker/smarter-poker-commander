-- Assertions for scripts/ci/test-ctr-filings.sh, run after the CTR filing
-- migration is installed on an empty scratch database.
\set ON_ERROR_STOP 1

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;

-- Only a side over $10,000 is recorded; exactly $10,000, and in + out
-- together, are not reportable (31 CFR 1021.311 / 1021.313).
select count(*) from commander_record_ctr_candidates(7, '2026-12-10', '[
  {"player_key": "name:high roller", "player_name": "High Roller", "total_cash_in": 10000.01, "total_cash_out": 0},
  {"player_key": "name:cash out", "player_name": "Cash Out", "total_cash_in": 0, "total_cash_out": 12500},
  {"player_key": "name:exactly ten", "player_name": "Exactly Ten", "total_cash_in": 10000, "total_cash_out": 0},
  {"player_key": "name:split", "player_name": "Split", "total_cash_in": 6000, "total_cash_out": 5000},
  {"player_key": "", "player_name": "No Key", "total_cash_in": 20000, "total_cash_out": 0}
]'::jsonb);
select pg_temp.check((select count(*) = 2 from commander_ctr_filings), 'only the two sides over $10,000 were recorded');
select pg_temp.check((select due_date = date '2026-12-25' from commander_ctr_filings where player_key = 'name:high roller'), 'due 15 days after the business day');
select pg_temp.check((select bool_and(filed_at is null) from commander_ctr_filings), 'new records are open');

-- Recording again is idempotent and takes the latest totals for an open row.
select pg_temp.check((select count(*) = 2 from commander_record_ctr_candidates(7, '2026-12-10', '[
  {"player_key": "name:high roller", "player_name": "High Roller", "total_cash_in": 14000, "total_cash_out": 0},
  {"player_key": "name:high roller", "player_name": "High Roller", "total_cash_in": 11000, "total_cash_out": 0}
]'::jsonb)), 'second run returns the same two records');
select pg_temp.check((select count(*) = 2 from commander_ctr_filings), 'no duplicate rows');
select pg_temp.check((select total_cash_in = 14000 from commander_ctr_filings where player_key = 'name:high roller'), 'open record takes the larger duplicate totals');
select pg_temp.check((select count(*) = 0 from commander_record_ctr_candidates(7, '2026-12-11', null)), 'an empty run records nothing');
select pg_temp.check((select count(*) = 0 from commander_record_ctr_candidates(8, '2026-12-10', '[]'::jsonb)), 'another venue sees none of venue 7');

-- Filing: needs a BSA ID, only at the record's own venue, only once.
do $$ begin
  perform commander_record_ctr_filing(7, (select id from commander_ctr_filings where player_key = 'name:cash out'), '  ', null, 's1', 'Dana');
  raise exception 'FAILED: a filing without a BSA ID was accepted';
exception when sqlstate '22023' then null; end $$;
select pg_temp.check((select count(*) = 0 from commander_record_ctr_filing(8, (select id from commander_ctr_filings where player_key = 'name:cash out'), '31000123456789', null, 's1', 'Dana')), 'another venue cannot file venue 7''s record');
select pg_temp.check((select count(*) = 1 and bool_and(filed_at is not null and bsa_id = '31000123456789' and filed_by_name = 'Dana' and notes = 'Filed online')
  from commander_record_ctr_filing(7, (select id from commander_ctr_filings where player_key = 'name:cash out'), ' 31000123456789 ', ' Filed online ', 's1', 'Dana')), 'manager files the CTR');
select pg_temp.check((select count(*) = 0 from commander_record_ctr_filing(7, (select id from commander_ctr_filings where player_key = 'name:cash out'), '999', null, 's2', 'Other')), 'a filed CTR cannot be filed again');
select pg_temp.check((select bsa_id = '31000123456789' from commander_ctr_filings where player_key = 'name:cash out'), 'the first BSA ID stands');

-- A filed row keeps its totals even when the day is recorded again.
select count(*) from commander_record_ctr_candidates(7, '2026-12-10', '[{"player_key": "name:cash out", "player_name": "Cash Out", "total_cash_in": 0, "total_cash_out": 15000}]'::jsonb);
select pg_temp.check((select total_cash_out = 12500 from commander_ctr_filings where player_key = 'name:cash out'), 'filed totals are not rewritten');

-- Frozen and append-only, even for the service role.
set role service_role;
do $$ begin
  update commander_ctr_filings set notes = 'edited' where player_key = 'name:cash out';
  raise exception 'FAILED: a filed record was changed';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  update commander_ctr_filings set player_key = 'name:someone else' where player_key = 'name:high roller';
  raise exception 'FAILED: an open record changed its player';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  delete from commander_ctr_filings where player_key = 'name:high roller';
  raise exception 'FAILED: a record was deleted';
exception when sqlstate 'P0403' or sqlstate '42501' then null; end $$;
select pg_temp.check((select count(*) = 1 from commander_record_ctr_candidates(7, '2026-12-10', '[]'::jsonb) where filed_at is null), 'service role can run the recorder');
reset role;
do $$ begin
  truncate commander_ctr_filings;
  raise exception 'FAILED: the table was truncated';
exception when sqlstate 'P0403' then null; end $$;
select pg_temp.check((select count(*) = 2 from commander_ctr_filings), 'both records remain');

-- Browser roles reach nothing.
set role authenticated;
do $$ begin
  perform count(*) from commander_ctr_filings;
  raise exception 'FAILED: authenticated read the table';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform commander_record_ctr_candidates(7, '2026-12-10', '[]'::jsonb);
  raise exception 'FAILED: authenticated ran the recorder';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform commander_record_ctr_filing(7, gen_random_uuid(), '1', null, null, null);
  raise exception 'FAILED: authenticated ran the filing';
exception when insufficient_privilege then null; end $$;
reset role;
set role anon;
do $$ begin
  perform count(*) from commander_ctr_filings;
  raise exception 'FAILED: anon read the table';
exception when insufficient_privilege then null; end $$;
reset role;
select pg_temp.check((select relrowsecurity from pg_class where oid = 'commander_ctr_filings'::regclass), 'row level security is on');
select pg_temp.check((select prosecdef and proconfig::text like '%search_path=pg_catalog, public%' from pg_proc where proname = 'commander_record_ctr_filing'), 'filing function is security definer with a pinned search path');
select pg_temp.check((select prosecdef and proconfig::text like '%search_path=pg_catalog, public%' from pg_proc where proname = 'commander_record_ctr_candidates'), 'recorder is security definer with a pinned search path');
