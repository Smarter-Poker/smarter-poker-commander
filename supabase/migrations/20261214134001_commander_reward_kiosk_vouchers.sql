-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_reward_redemptions' AND column_name='channel') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_reward_redemptions' AND column_name='fulfilled_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_reward_redemptions' AND column_name='fulfilled_by') AND to_regclass('public.idx_commander_reward_redemptions_kiosk_recent') IS NOT NULL AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_voucher_honor(bigint,uuid,uuid)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_reward_voucher_honor(bigint,uuid,uuid)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_voucher_honor(bigint,uuid,uuid)'),'EXECUTE')
-- Phase 4 (2026-12-14): kiosk self-service perk vouchers.
--
-- A verified player at the paired kiosk redeems a rewards store item and gets
-- a printed single-use voucher.
--   * commander_reward_kiosk_redeem wraps the existing commander_reward_redeem
--     (balance, stock, restrictions and the idempotent operation id stay
--     there) with a per-member cooldown: one kiosk redemption per N minutes.
--     A per-member advisory lock serialises two kiosks racing for the same
--     card, so the second one sees the first and is held by the cooldown.
--     A retry with the same operation id replays the first answer and is never
--     refused by the cooldown it started.
--   * channel records where a redemption was made ('desk' or 'kiosk').
--   * fulfilled_at / fulfilled_by make the voucher single use: the desk marks
--     it honoured once through commander_reward_voucher_honor, and the signed
--     receipt check then reports it as used.
begin;
set local lock_timeout = '5s';

alter table public.commander_reward_redemptions
  add column if not exists channel text not null default 'desk',
  add column if not exists fulfilled_at timestamptz,
  add column if not exists fulfilled_by uuid;

alter table public.commander_reward_redemptions
  drop constraint if exists commander_reward_redemptions_channel_check;
alter table public.commander_reward_redemptions
  add constraint commander_reward_redemptions_channel_check check (channel in ('desk', 'kiosk'));

create index if not exists idx_commander_reward_redemptions_kiosk_recent
  on public.commander_reward_redemptions (venue_id, member_id, created_at desc)
  where channel = 'kiosk' and voided_at is null;

create or replace function public.commander_reward_kiosk_redeem(
  p_venue bigint, p_member uuid, p_item uuid, p_actor uuid, p_operation uuid, p_cooldown_minutes integer)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  red public.commander_reward_redemptions%rowtype;
  last_at timestamptz;
  res jsonb;
begin
  if p_venue is null or p_member is null or p_item is null or p_actor is null or p_operation is null then
    raise exception using errcode='22023', message='Invalid Redemption';
  end if;
  if p_cooldown_minutes is null or p_cooldown_minutes < 1 or p_cooldown_minutes > 1440 then
    raise exception using errcode='22023', message='Invalid Kiosk Cooldown';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reward_kiosk_member:'||p_venue||':'||p_member, 0));

  -- A retry of a request that already went through replays it (the inner
  -- function refuses a key that belongs to another member or item).
  select * into red from public.commander_reward_redemptions where operation_id = p_operation;
  if found then
    res := public.commander_reward_redeem(p_venue, p_member, p_item, p_actor, 'Player Kiosk', p_operation);
    return res || jsonb_build_object('channel', red.channel);
  end if;

  select max(created_at) into last_at from public.commander_reward_redemptions
   where venue_id = p_venue and member_id = p_member and channel = 'kiosk' and voided_at is null
     and created_at > now() - make_interval(mins => p_cooldown_minutes);
  if last_at is not null then
    return jsonb_build_object('cooldown', true, 'replayed', false,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (last_at + make_interval(mins => p_cooldown_minutes) - now())))::int));
  end if;

  res := public.commander_reward_redeem(p_venue, p_member, p_item, p_actor, 'Player Kiosk', p_operation);
  update public.commander_reward_redemptions set channel = 'kiosk' where operation_id = p_operation;
  return jsonb_set(res, '{redemption,channel}', '"kiosk"'::jsonb) || jsonb_build_object('channel', 'kiosk');
end $function$;

create or replace function public.commander_reward_voucher_honor(p_venue bigint, p_redemption uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  red public.commander_reward_redemptions%rowtype;
begin
  if p_venue is null or p_redemption is null or p_actor is null then
    raise exception using errcode='22023', message='Invalid Voucher';
  end if;
  update public.commander_reward_redemptions
     set fulfilled_at = now(), fulfilled_by = p_actor
   where id = p_redemption and venue_id = p_venue and voided_at is null and fulfilled_at is null
  returning * into red;
  if found then
    return jsonb_build_object('honored', true, 'already_used', false, 'fulfilled_at', red.fulfilled_at, 'item_name', red.item_name);
  end if;
  select * into red from public.commander_reward_redemptions where id = p_redemption and venue_id = p_venue;
  if not found then raise exception using errcode='22023', message='Voucher Not Found At This Club'; end if;
  if red.voided_at is not null then raise exception using errcode='22023', message='This Voucher Was Voided'; end if;
  return jsonb_build_object('honored', false, 'already_used', true, 'fulfilled_at', red.fulfilled_at, 'item_name', red.item_name);
end $function$;

revoke all on function public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer) from public, anon, authenticated;
revoke all on function public.commander_reward_voucher_honor(bigint,uuid,uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_kiosk_redeem(bigint,uuid,uuid,uuid,uuid,integer) to service_role;
grant execute on function public.commander_reward_voucher_honor(bigint,uuid,uuid) to service_role;

commit;
