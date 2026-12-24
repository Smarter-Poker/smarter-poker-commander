-- The parts of the live schema that session time and payment settlement touch,
-- copied from the production catalog on 2026-12-23 (columns the functions do not
-- read are left out). The card minutes functions come from their own migrations.
create role anon; create role authenticated; create role service_role bypassrls;
create table public.commander_members (id uuid primary key default gen_random_uuid(), venue_id integer not null, member_number text not null, first_name text, last_name text,
  comp_balance numeric(10,2) default 0, comp_lifetime_earned numeric(10,2) default 0, comp_lifetime_redeemed numeric(10,2) default 0, time_balance_minutes integer default 0,
  last_edited_by text, last_edited_by_staff_id uuid, last_edited_at timestamptz, updated_at timestamptz default now());
create table public.commander_venue_settings (venue_id bigint primary key, time_billing_rate numeric);
create table public.commander_card_time_receipts (id uuid primary key default gen_random_uuid(), venue_id bigint not null, member_id uuid not null, member_number text, before_minutes integer not null,
  after_minutes integer not null, actor_id text, actor_name text, reason text not null, kind text not null, operation_id uuid unique, request_hash text, reverses_id uuid unique, created_at timestamptz not null default clock_timestamp());
create table public.commander_table_sessions (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid, player_name text, table_number integer not null, seat_number integer not null,
  time_allocated_minutes integer default 0, time_added_minutes integer default 0, status text not null default 'active', started_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  amount_paid numeric(10,2) not null default 0, rate_per_hour numeric);
create table public.commander_cash_transactions (id uuid primary key default gen_random_uuid(), venue_id integer not null, session_id uuid, player_name text not null, type text not null, amount numeric(10,2) not null,
  payment_method text default 'cash', notes text, voided_at timestamptz, voided_by uuid, void_reason text, idempotency_key text unique);
create table public.commander_member_comp_log (id uuid primary key default gen_random_uuid(), venue_id integer not null, member_id uuid not null, amount numeric(10,2) not null, type text not null default 'award', reason text,
  authorized_by text, authorized_pin boolean default false, processed_by uuid, balance_after numeric(10,2), created_at timestamptz default now(), idempotency_key text unique, comp_category text, notes text);

create function public.commander_adjust_member_balances(p_member_id uuid, p_comp_delta numeric default 0, p_time_delta integer default 0, p_earned_delta numeric default 0, p_redeemed_delta numeric default 0)
returns commander_members language plpgsql set search_path to 'pg_catalog','public' as $$
declare v_row public.commander_members;
begin
  update public.commander_members m set comp_balance=round(coalesce(m.comp_balance,0)+coalesce(p_comp_delta,0),2),
    comp_lifetime_earned=greatest(0::numeric,round(coalesce(m.comp_lifetime_earned,0)+coalesce(p_earned_delta,0),2)),
    comp_lifetime_redeemed=greatest(0::numeric,round(coalesce(m.comp_lifetime_redeemed,0)+coalesce(p_redeemed_delta,0),2)),
    time_balance_minutes=coalesce(m.time_balance_minutes,0)+coalesce(p_time_delta,0), updated_at=now()
   where m.id=p_member_id returning m.* into v_row;
  if v_row.id is null then raise exception 'member not found' using errcode='P0002'; end if;
  if v_row.comp_balance<0 or v_row.time_balance_minutes<0 then raise exception 'would go negative' using errcode='P0001'; end if;
  return v_row;
end $$;
create function public.commander_txn_award_comp(p_member_id uuid, p_venue_id integer, p_log_amount numeric, p_comp_delta numeric default 0, p_time_delta integer default 0, p_earned_delta numeric default 0,
  p_redeemed_delta numeric default 0, p_type text default 'award', p_reason text default null, p_authorized_by text default null, p_authorized_pin boolean default false, p_processed_by uuid default null,
  p_comp_category text default null, p_notes text default null, p_idempotency_key text default null)
returns jsonb language plpgsql set search_path to 'pg_catalog','public' as $$
declare v_member public.commander_members; v_txn public.commander_member_comp_log;
begin
  insert into public.commander_member_comp_log (venue_id,member_id,amount,type,reason,authorized_by,authorized_pin,processed_by,balance_after,comp_category,notes,idempotency_key)
    values (p_venue_id,p_member_id,coalesce(p_log_amount,0),p_type,p_reason,p_authorized_by,p_authorized_pin,p_processed_by,0,p_comp_category,p_notes,p_idempotency_key) returning * into v_txn;
  v_member := public.commander_adjust_member_balances(p_member_id,p_comp_delta,p_time_delta,p_earned_delta,p_redeemed_delta);
  update public.commander_member_comp_log l set balance_after=v_member.comp_balance where l.id=v_txn.id returning l.* into v_txn;
  return jsonb_build_object('replayed',false,'member',to_jsonb(v_member),'transaction',to_jsonb(v_txn));
end $$;
create function public.commander_capture_card_minutes() returns trigger language plpgsql security definer set search_path to 'pg_catalog','public' as $$
declare ctx jsonb := nullif(current_setting('commander.card_receipt',true),'')::jsonb;
begin
  if ctx->>'member_id' is distinct from new.id::text then ctx := null; end if;
  if coalesce(new.time_balance_minutes,0)=coalesce(old.time_balance_minutes,0) and ctx is null then return new; end if;
  insert into public.commander_card_time_receipts (venue_id,member_id,member_number,before_minutes,after_minutes,actor_id,actor_name,reason,kind,operation_id,request_hash,reverses_id)
  values (new.venue_id,new.id,new.member_number,coalesce(old.time_balance_minutes,0),coalesce(new.time_balance_minutes,0),ctx->>'actor_id',ctx->>'actor_name',
    coalesce(ctx->>'reason','Card balance changed'),coalesce(ctx->>'kind','balance_change'),(ctx->>'operation_id')::uuid,ctx->>'request_hash',(ctx->>'reverses_id')::uuid);
  return new;
end $$;
create trigger commander_card_receipt after update of time_balance_minutes on public.commander_members for each row execute function public.commander_capture_card_minutes();
