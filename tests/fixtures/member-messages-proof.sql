-- Proof for 20261214134017_commander_member_message_log.sql (scripts/ci/test-member-messages.sh).
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

set role service_role;
do $$
declare
  m1 uuid := '41000000-0000-4000-8000-000000000001';
  m2 uuid := '41000000-0000-4000-8000-000000000002';
  r jsonb; id1 uuid;
begin
  -- First claim succeeds.
  r := public.commander_member_message_claim(1, m1, 'expiry_7', 'expiry_7:2026-12-21T00:00:00.000Z', 24);
  perform pg_temp.check((r->>'claimed')::boolean, 'first claim');
  id1 := (r->>'id')::uuid;
  -- Same key again: duplicate, never sent twice.
  r := public.commander_member_message_claim(1, m1, 'expiry_7', 'expiry_7:2026-12-21T00:00:00.000Z', 24);
  perform pg_temp.check(r->>'reason' = 'duplicate', 'same key is a duplicate');
  -- Another key inside the cooldown: refused.
  r := public.commander_member_message_claim(1, m1, 'almost_next_tier', 'almost_next_tier:Gold:lifetime', 24);
  perform pg_temp.check(r->>'reason' = 'cooldown', 'cooldown refuses a second text');
  -- Another member is independent; another room is independent.
  r := public.commander_member_message_claim(1, m2, 'tier_up', 'tier_up:x', 24);
  perform pg_temp.check((r->>'claimed')::boolean, 'other member claims');
  r := public.commander_member_message_claim(2, m1, 'tier_up', 'tier_up:y', 24);
  perform pg_temp.check((r->>'claimed')::boolean, 'other room claims');

  -- A retryable failure frees the cooldown and may be claimed again, at most three attempts.
  update public.commander_member_message_log set status = 'retry', reason = 'sms_network_error' where id = id1;
  r := public.commander_member_message_claim(1, m1, 'expiry_7', 'expiry_7:2026-12-21T00:00:00.000Z', 24);
  perform pg_temp.check((r->>'claimed')::boolean and (r->>'id')::uuid = id1, 'retry reclaims the same row');
  update public.commander_member_message_log set status = 'retry' where id = id1;
  r := public.commander_member_message_claim(1, m1, 'expiry_7', 'expiry_7:2026-12-21T00:00:00.000Z', 24);
  perform pg_temp.check((r->>'claimed')::boolean, 'third attempt');
  perform pg_temp.check((select attempts = 3 from public.commander_member_message_log where id = id1), 'attempts counted');
  update public.commander_member_message_log set status = 'retry' where id = id1;
  r := public.commander_member_message_claim(1, m1, 'expiry_7', 'expiry_7:2026-12-21T00:00:00.000Z', 24);
  perform pg_temp.check(r->>'reason' = 'duplicate', 'no fourth attempt');

  -- A skipped (opted out) text is never retried.
  update public.commander_member_message_log set status = 'skipped' where member_id = m2;
  r := public.commander_member_message_claim(1, m2, 'tier_up', 'tier_up:x', 24);
  perform pg_temp.check(r->>'reason' = 'duplicate', 'skipped is final');

  -- Cooldown passes after the window.
  update public.commander_member_message_log set status = 'sent', claimed_at = now() - interval '25 hours' where venue_id = 1 and member_id = m1;
  r := public.commander_member_message_claim(1, m1, 'almost_next_tier', 'almost_next_tier:Gold:lifetime', 24);
  perform pg_temp.check((r->>'claimed')::boolean, 'claim after cooldown');

  -- Bad input is refused.
  begin
    perform public.commander_member_message_claim(1, m1, 'tier_up', '', 24);
    raise exception 'FAILED: blank key accepted';
  exception when sqlstate '22023' then null;
  end;
  -- Unknown kinds are refused by the table.
  begin
    perform public.commander_member_message_claim(9, m1, 'marketing', 'k', 1);
    raise exception 'FAILED: unknown kind accepted';
  exception when check_violation then null;
  end;
end $$;
reset role;

-- Browser roles see nothing and cannot claim.
do $$
begin
  perform pg_temp.check(not has_table_privilege('anon', 'public.commander_member_message_log', 'SELECT'), 'anon cannot read');
  perform pg_temp.check(not has_table_privilege('authenticated', 'public.commander_member_message_log', 'INSERT'), 'authenticated cannot insert');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_member_message_claim(bigint,uuid,text,text,integer)', 'EXECUTE'), 'authenticated cannot claim');
  perform pg_temp.check(not has_function_privilege('anon', 'public.commander_member_message_claim(bigint,uuid,text,text,integer)', 'EXECUTE'), 'anon cannot claim');
end $$;
set role authenticated;
do $$
begin
  perform public.commander_member_message_claim(1, '41000000-0000-4000-8000-000000000009', 'tier_up', 'z', 24);
  raise exception 'FAILED: authenticated claimed';
exception when insufficient_privilege then null;
end $$;
reset role;
