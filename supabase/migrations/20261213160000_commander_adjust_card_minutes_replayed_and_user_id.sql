-- Add authoritative boolean `replayed` flag and `user_id` update allowlist
-- to `public.commander_adjust_card_minutes` (exact 10-arg signature preserved).
create or replace function public.commander_adjust_card_minutes(
  p_venue bigint, p_member uuid, p_delta integer, p_updates jsonb, p_actor text, p_actor_name text,
  p_kind text, p_reason text, p_operation uuid, p_reverses uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  m public.commander_members%rowtype;
  receipt public.commander_card_time_receipts%rowtype;
  request_hash text := md5(jsonb_build_array(p_venue,p_member,p_delta,p_updates,p_actor,p_kind,p_reason,p_reverses)::text);
  sets text;
  next_minutes integer;
begin
  if p_kind not in ('adjustment','manual','reversal') or p_kind is null
     or (p_kind = 'reversal') <> (p_reverses is not null)
     or p_operation is null or nullif(trim(p_reason),'') is null or length(p_reason)>240 then
    raise exception using errcode='22023',message='Invalid card adjustment';
  end if;
  select * into strict m from public.commander_members where venue_id=p_venue and id=p_member for update;
  select * into receipt from public.commander_card_time_receipts where operation_id=p_operation;
  if found then
    if receipt.request_hash is distinct from request_hash then raise exception using errcode='23505',message='Operation already used'; end if;
    return jsonb_build_object('member',to_jsonb(m),'receipt',to_jsonb(receipt)-'request_hash','replayed',true);
  end if;
  if p_reverses is not null then
    select * into receipt from public.commander_card_time_receipts where id=p_reverses and member_id=p_member and venue_id=p_venue and kind='manual';
    if not found or exists(select from public.commander_card_time_receipts where reverses_id=p_reverses) then
      raise exception using errcode='22023',message='Receipt cannot be reversed';
    end if;
    next_minutes := coalesce(m.time_balance_minutes,0)+receipt.before_minutes-receipt.after_minutes;
  else
    next_minutes := coalesce(m.time_balance_minutes,0)+p_delta;
  end if;
  if next_minutes is null or next_minutes < 0 then raise exception using errcode='22023',message='Insufficient card time'; end if;
  if exists(select from jsonb_object_keys(p_updates) k where k <> all(array['first_name','last_name','email','phone','date_of_birth','id_type','id_number','id_state','id_expiry','photo_url','address','membership_tier','membership_status','membership_expires','notes','comp_balance','comp_lifetime_earned','comp_lifetime_redeemed','user_id'])) then
    raise exception using errcode='22023',message='Invalid member fields';
  end if;
  perform set_config('commander.card_receipt',jsonb_build_object('member_id',p_member,'actor_id',p_actor,'actor_name',p_actor_name,'kind',p_kind,'reason',p_reason,'operation_id',p_operation,'request_hash',request_hash,'reverses_id',p_reverses)::text,true);
  select string_agg(format('%1$I=(jsonb_populate_record(NULL::public.commander_members,$1)).%1$I',k),',') into sets from jsonb_object_keys(p_updates) k;
  execute 'update public.commander_members set '|| coalesce(sets||',','') ||
    'time_balance_minutes=$2, last_edited_by_staff_id=$3::uuid,last_edited_by=$4,last_edited_at=now(),updated_at=now() where venue_id=$5 and id=$6 returning *'
    into strict m using p_updates,next_minutes,p_actor,p_actor_name,p_venue,p_member;
  perform set_config('commander.card_receipt','',true);
  select * into strict receipt from public.commander_card_time_receipts where operation_id=p_operation;
  return jsonb_build_object('member',to_jsonb(m),'receipt',to_jsonb(receipt)-'request_hash','replayed',false);
end $$;
revoke all on function public.commander_adjust_card_minutes(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.commander_adjust_card_minutes(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid) to service_role;
