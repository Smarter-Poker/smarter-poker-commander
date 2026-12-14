-- Proof for 20261214042730_commander_reward_kiosk_vouchers.sql (scripts/ci/test-reward-kiosk-vouchers.sh).
-- Runs after reward-loyalty-proof.sql: member Mo (4...01) has spendable points and the store is on.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

do $$
declare
  mo uuid := '40000000-0000-4000-8000-000000000001';
  bea uuid := '40000000-0000-4000-8000-000000000003';
  kiosk uuid := '30000000-0000-4000-8000-000000000009';
  desk uuid := '30000000-0000-4000-8000-000000000001';
  item uuid; other uuid; op1 uuid := gen_random_uuid(); op2 uuid := gen_random_uuid();
  r jsonb; before int; after int; red_id uuid;
begin
  perform pg_temp.check((select count(*) = 0 from public.commander_reward_redemptions where channel <> 'desk'), 'existing redemptions default to the desk channel');
  insert into public.commander_reward_store_items (venue_id, name, cost_points, stock) values (1, 'Drink Voucher', 10, 5) returning id into item;
  insert into public.commander_reward_store_items (venue_id, name, cost_points) values (1, 'Hat', 5) returning id into other;
  before := (public.commander_reward_spendable(1, mo)->>'spendable')::int;
  perform pg_temp.check(before >= 30, 'fixture member has points to spend');

  -- 1. A kiosk redemption goes through commander_reward_redeem and is marked kiosk.
  r := public.commander_reward_kiosk_redeem(1, mo, item, kiosk, op1, 10);
  red_id := (r->'redemption'->>'id')::uuid;
  perform pg_temp.check(r->>'channel' = 'kiosk' and r->'redemption'->>'channel' = 'kiosk' and (r->>'replayed')::boolean = false, 'kiosk redemption recorded');
  perform pg_temp.check((select channel = 'kiosk' and created_by = kiosk and created_by_name = 'Player Kiosk' from public.commander_reward_redemptions where id = red_id), 'stored as a kiosk redemption');
  after := (public.commander_reward_spendable(1, mo)->>'spendable')::int;
  perform pg_temp.check(after = before - 10, 'spendable lowered once');
  perform pg_temp.check((select stock = 4 from public.commander_reward_store_items where id = item), 'stock lowered once');

  -- 2. The same operation id replays and is not refused by its own cooldown.
  r := public.commander_reward_kiosk_redeem(1, mo, item, kiosk, op1, 10);
  perform pg_temp.check((r->>'replayed')::boolean and (r->'redemption'->>'id')::uuid = red_id, 'retry replays the first redemption');
  perform pg_temp.check((public.commander_reward_spendable(1, mo)->>'spendable')::int = after, 'replay spends nothing');

  -- 3. A new kiosk redemption inside the cooldown is held, and spends nothing.
  r := public.commander_reward_kiosk_redeem(1, mo, other, kiosk, op2, 10);
  perform pg_temp.check((r->>'cooldown')::boolean and (r->>'retry_after_seconds')::int between 1 and 600, 'cooldown holds a second kiosk redemption');
  perform pg_temp.check(not exists (select 1 from public.commander_reward_redemptions where operation_id = op2), 'held request wrote nothing');
  perform pg_temp.check((public.commander_reward_spendable(1, mo)->>'spendable')::int = after, 'held request spent nothing');

  -- 4. A desk redemption is not a kiosk redemption and does not start the kiosk clock for another member.
  perform pg_temp.check(not ((public.commander_reward_kiosk_redeem(1, bea, other, kiosk, gen_random_uuid(), 10)) ? 'cooldown'), 'cooldown is per member');

  -- 5. After the cooldown the member may redeem at the kiosk again.
  update public.commander_reward_redemptions set created_at = now() - interval '11 minutes' where id = red_id;
  r := public.commander_reward_kiosk_redeem(1, mo, other, kiosk, op2, 10);
  perform pg_temp.check(not (r ? 'cooldown') and r->>'channel' = 'kiosk', 'redeem allowed after the cooldown');

  -- 6. The operation key of one member cannot be replayed for another.
  begin
    perform public.commander_reward_kiosk_redeem(1, bea, item, kiosk, op1, 10);
    raise exception 'FAILED: foreign operation key accepted';
  exception when unique_violation then null;
  end;

  -- 7. The inner rules still apply: restricted members are refused.
  update public.commander_reward_redemptions set created_at = now() - interval '11 minutes' where member_id = bea;
  update public.commander_members set membership_status = 'suspended' where id = bea;
  begin
    perform public.commander_reward_kiosk_redeem(1, bea, other, kiosk, gen_random_uuid(), 10);
    raise exception 'FAILED: restricted member redeemed';
  exception when others then
    if position('Restricted' in sqlerrm) = 0 then raise; end if;
  end;
  update public.commander_members set membership_status = 'active' where id = bea;

  -- 8. Invalid cooldown is refused.
  begin
    perform public.commander_reward_kiosk_redeem(1, mo, item, kiosk, gen_random_uuid(), 0);
    raise exception 'FAILED: zero cooldown accepted';
  exception when others then
    if position('Invalid Kiosk Cooldown' in sqlerrm) = 0 then raise; end if;
  end;

  -- 9. Single use: honoured once, then reported as used; another club cannot honour it.
  begin
    perform public.commander_reward_voucher_honor(2, red_id, desk);
    raise exception 'FAILED: another club honoured the voucher';
  exception when others then
    if position('Not Found' in sqlerrm) = 0 then raise; end if;
  end;
  r := public.commander_reward_voucher_honor(1, red_id, desk);
  perform pg_temp.check((r->>'honored')::boolean, 'first honour succeeds');
  perform pg_temp.check((select fulfilled_at is not null and fulfilled_by = desk from public.commander_reward_redemptions where id = red_id), 'honour recorded');
  r := public.commander_reward_voucher_honor(1, red_id, desk);
  perform pg_temp.check((r->>'honored')::boolean = false and (r->>'already_used')::boolean, 'second honour is refused as used');

  -- 10. A voided voucher cannot be honoured.
  update public.commander_reward_redemptions set voided_at = now() where operation_id = op2;
  begin
    perform public.commander_reward_voucher_honor(1, (select id from public.commander_reward_redemptions where operation_id = op2), desk);
    raise exception 'FAILED: voided voucher honoured';
  exception when others then
    if position('Voided' in sqlerrm) = 0 then raise; end if;
  end;

  -- 11. The channel is constrained.
  begin
    update public.commander_reward_redemptions set channel = 'web' where id = red_id;
    raise exception 'FAILED: unknown channel accepted';
  exception when check_violation then null;
  end;
end $$;

do $$ begin
  perform pg_temp.check(not has_function_privilege('anon', 'public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)', 'EXECUTE'), 'anon cannot redeem at the kiosk directly');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)', 'EXECUTE'), 'signed-in users cannot redeem at the kiosk directly');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_reward_voucher_honor(bigint,uuid,uuid)', 'EXECUTE'), 'signed-in users cannot honour vouchers');
  perform pg_temp.check(has_function_privilege('service_role', 'public.commander_reward_voucher_honor(bigint,uuid,uuid)', 'EXECUTE'), 'server may honour vouchers');
  perform pg_temp.check((select prosecdef from pg_proc where oid = 'public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)'::regprocedure), 'kiosk redeem is security definer');
end $$;
