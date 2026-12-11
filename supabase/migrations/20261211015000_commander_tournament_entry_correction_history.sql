-- Consume the authenticated API's one-update marker. A failed receipt aborts
-- the same transaction as the entry change. Snapshot checks stay on the UPDATE.
CREATE OR REPLACE FUNCTION public.commander_audit_entry_correction()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  marker jsonb := NEW.metadata->'correction_audit';
  action_name text := marker->>'action';
  seat_changed boolean := ROW(NEW.table_number, NEW.seat_number, NEW.status)
    IS DISTINCT FROM ROW(OLD.table_number, OLD.seat_number, OLD.status);
  prior_name text := coalesce(nullif(OLD.metadata->>'ticket_name',''), OLD.player_name);
  current_name text := coalesce(nullif(NEW.metadata->>'ticket_name',''), NEW.player_name);
  event_venue integer;
  changes jsonb;
  details jsonb;
  receipt uuid;
BEGIN
  IF marker IS NOT NULL THEN
    IF current_user <> 'service_role' AND NOT EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper
    ) THEN
      RAISE EXCEPTION 'Correction requires verified staff' USING ERRCODE = '42501';
    END IF;
    IF action_name IS NULL OR action_name NOT IN ('seat_correction','ticket_correction')
       OR (marker->>'id')::uuid IS NULL OR (marker->>'staff_id')::uuid IS NULL THEN
      RAISE EXCEPTION 'Invalid correction marker';
    END IF;
    NEW.metadata := NEW.metadata - 'correction_audit';
  END IF;

  IF action_name = 'seat_correction' THEN
    NEW.metadata := NEW.metadata || jsonb_build_object('last_move_id', marker->>'id');
    changes := jsonb_build_object(
      'table_number',jsonb_build_object('old',OLD.table_number,'new',NEW.table_number),
      'seat_number',jsonb_build_object('old',OLD.seat_number,'new',NEW.seat_number));
    details := jsonb_build_object('move_id',marker->>'id','previous_status',OLD.status,'current_status',NEW.status);
  ELSIF seat_changed THEN
    NEW.metadata := NEW.metadata - 'last_move_id';
  ELSIF NEW.metadata->'last_move_id' IS DISTINCT FROM OLD.metadata->'last_move_id' THEN
    -- An older full metadata snapshot must never revive a retired revision.
    NEW.metadata := NEW.metadata - 'last_move_id';
    IF OLD.metadata ? 'last_move_id' THEN
      NEW.metadata := coalesce(NEW.metadata,'{}') || jsonb_build_object('last_move_id',OLD.metadata->'last_move_id');
    END IF;
  END IF;

  IF action_name = 'ticket_correction' THEN
    IF NEW.metadata #>> '{last_ticket_correction,id}' IS DISTINCT FROM marker->>'id' THEN
      RAISE EXCEPTION 'Ticket correction revision mismatch';
    END IF;
    changes := jsonb_build_object('ticket_name',jsonb_build_object('old',prior_name,'new',current_name));
    details := jsonb_build_object('correction_id',marker->>'id');
  ELSIF current_name IS DISTINCT FROM prior_name THEN
    -- Older deployments record ticket edits on the row without a revision ID.
    -- Keep that verified legacy receipt while those deployments overlap. It
    -- never becomes eligible for a restore through the new audit history.
    IF NOT coalesce(
      current_user = 'service_role'
      AND NEW.metadata #>> '{last_ticket_correction,id}' IS NULL
      AND NEW.metadata #>> '{last_ticket_correction,from}' = prior_name
      AND NEW.metadata #>> '{last_ticket_correction,to}' = current_name
      AND NEW.metadata #>> '{last_ticket_correction,by}' IS NOT NULL
      AND NEW.metadata #>> '{last_ticket_correction,at}' IS NOT NULL,
      false
    ) THEN
      NEW.metadata := NEW.metadata - 'last_ticket_correction';
    END IF;
  ELSIF NEW.metadata->'last_ticket_correction' IS DISTINCT FROM OLD.metadata->'last_ticket_correction' THEN
    NEW.metadata := NEW.metadata - 'last_ticket_correction';
    IF OLD.metadata ? 'last_ticket_correction' THEN
      NEW.metadata := coalesce(NEW.metadata,'{}') || jsonb_build_object('last_ticket_correction',OLD.metadata->'last_ticket_correction');
    END IF;
  END IF;

  IF marker IS NOT NULL THEN
    SELECT venue_id INTO STRICT event_venue FROM public.commander_tournaments WHERE id = NEW.tournament_id;
    receipt := public.log_audit_event(event_venue,NULL,(marker->>'staff_id')::uuid,'staff',
      action_name,'tournament','commander_tournament_entries',NEW.id::text,changes,
      details || jsonb_build_object('entry_id',NEW.id,'tournament_id',NEW.tournament_id,
        'player_name',current_name,'staff_name',marker->>'staff_name'));
    IF receipt IS NULL THEN RAISE EXCEPTION 'Missing tournament correction receipt'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER commander_entry_correction_history
BEFORE UPDATE ON public.commander_tournament_entries
FOR EACH ROW EXECUTE FUNCTION public.commander_audit_entry_correction();
