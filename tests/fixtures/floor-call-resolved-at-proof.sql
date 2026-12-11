-- Runs after both floor call migrations on the fixture table.
do $$
declare call_id uuid;
declare first_stamp timestamptz;
begin
  insert into public.commander_floor_calls (venue_id, table_number, reason, priority, status)
  values (1, 9, 'chip_fill', 'normal', 'pending') returning id into call_id;
  if (select resolved_at from public.commander_floor_calls where id = call_id) is not null then
    raise exception 'A pending call has a resolve time';
  end if;

  update public.commander_floor_calls set status = 'acknowledged' where id = call_id;
  update public.commander_floor_calls set status = 'resolved', resolution = 'done' where id = call_id;
  select resolved_at into first_stamp from public.commander_floor_calls where id = call_id;
  if first_stamp is null then raise exception 'Resolving did not stamp resolved_at'; end if;

  -- Editing a resolved call (its resolution text) keeps the original time.
  update public.commander_floor_calls set status = 'resolved', resolution = 'done, chips counted' where id = call_id;
  if (select resolved_at from public.commander_floor_calls where id = call_id) is distinct from first_stamp then
    raise exception 'Re-saving a resolved call moved its resolve time';
  end if;

  -- Undo returns the call to the queue and clears the time.
  update public.commander_floor_calls set status = 'pending', resolution = null where id = call_id;
  if (select resolved_at from public.commander_floor_calls where id = call_id) is not null then
    raise exception 'Undo kept a resolve time';
  end if;

  -- A call created already resolved is stamped too.
  insert into public.commander_floor_calls (venue_id, table_number, reason, status)
  values (1, 4, 'service', 'resolved') returning id into call_id;
  if (select resolved_at from public.commander_floor_calls where id = call_id) is null then
    raise exception 'An inserted resolved call was not stamped';
  end if;

  -- A caller cannot write its own resolve time.
  update public.commander_floor_calls set resolved_at = '2000-01-01' where id = call_id;
  update public.commander_floor_calls set status = 'cancelled' where id = call_id;
  if (select resolved_at from public.commander_floor_calls where id = call_id) is not null then
    raise exception 'A cancelled call kept a resolve time';
  end if;
end $$;
