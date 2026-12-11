\set ON_ERROR_STOP 1
-- Existing rows take the default without a rewrite and the check holds.
do $$ begin
  if (select count(*) from public.commander_floor_calls where urgent_alert_stage <> 0) <> 0 then
    raise exception 'existing rows must start at stage 0';
  end if;
  begin
    update public.commander_floor_calls set urgent_alert_stage = 3;
    raise exception 'stage 3 was accepted';
  exception when check_violation then null;
  end;
end $$;

-- The claim moves a stage once: a second claim of the same stage returns nothing,
-- and a claimed (acknowledged) call cannot be claimed for the next stage.
do $$
declare first_id uuid; second_id uuid; esc uuid; t7 uuid;
begin
  select id into t7 from public.commander_floor_calls where table_number = 7;
  update public.commander_floor_calls set urgent_alert_stage = 1
    where id = t7 and status = 'pending' and priority = 'urgent' and urgent_alert_stage < 1
    returning id into first_id;
  update public.commander_floor_calls set urgent_alert_stage = 1
    where id = t7 and status = 'pending' and priority = 'urgent' and urgent_alert_stage < 1
    returning id into second_id;
  if first_id is null or second_id is not null then raise exception 'stage 1 claim was not exactly once'; end if;
  update public.commander_floor_calls set status = 'acknowledged' where id = t7;
  update public.commander_floor_calls set urgent_alert_stage = 2
    where id = t7 and status = 'pending' and priority = 'urgent' and urgent_alert_stage < 2
    returning id into esc;
  if esc is not null then raise exception 'a claimed call was escalated'; end if;
  update public.commander_floor_calls set status = 'pending', urgent_alert_stage = 0 where id = t7;
end $$;

-- The stage check is installed and validated (two-phase NOT VALID -> VALIDATE),
-- and it refuses a stage outside 0 to 2.
do $$
begin
  if not exists (select from pg_constraint where conrelid = 'public.commander_floor_calls'::regclass
                 and conname = 'commander_floor_calls_urgent_alert_stage_check' and convalidated) then
    raise exception 'urgent_alert_stage check is missing or not validated';
  end if;
  begin
    update public.commander_floor_calls set urgent_alert_stage = 3 where table_number = 7;
    raise exception 'a stage above 2 was accepted';
  exception when check_violation then null;
  end;
end $$;
