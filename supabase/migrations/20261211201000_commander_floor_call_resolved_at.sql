-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_floor_calls' AND column_name='resolved_at' AND data_type='timestamp with time zone') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.commander_floor_calls'::regclass AND tgname='commander_floor_calls_stamp_resolved_at' AND tgenabled='O') AND NOT has_function_privilege('authenticated','public.commander_floor_call_stamp_resolved_at()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_call_stamp_resolved_at()','EXECUTE')
BEGIN;
set local lock_timeout = '2s';

-- When a floor call was resolved. The call recorded when it was claimed
-- (responded_at) but never when it was resolved, so the floor shift report
-- could not measure time to resolve. A trigger stamps it on every path that
-- resolves a call (staff dispatch, tablet, any future route) and clears it
-- when a resolution is undone, so no caller can forget it. Existing resolved
-- rows keep null: their resolve time was never recorded and is not invented.
alter table public.commander_floor_calls
  add column if not exists resolved_at timestamptz;

create or replace function public.commander_floor_call_stamp_resolved_at()
returns trigger language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  if new.status = 'resolved' then
    if tg_op = 'INSERT' or old.status is distinct from 'resolved' then
      new.resolved_at := statement_timestamp();
    end if;
  else
    new.resolved_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.commander_floor_call_stamp_resolved_at() from public, anon, authenticated;

drop trigger if exists commander_floor_calls_stamp_resolved_at on public.commander_floor_calls;
create trigger commander_floor_calls_stamp_resolved_at
  before insert or update of status on public.commander_floor_calls
  for each row execute function public.commander_floor_call_stamp_resolved_at();

COMMIT;
