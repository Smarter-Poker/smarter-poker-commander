-- Opening a room requires the canonical Open Day record, for every writer.
-- Reconcile legacy invalid rooms through their authorized operation first.
-- In particular, the already reviewed venue 1996 V4 reset pins schema hashes;
-- it must complete before this migration. Never invent an opening record.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE public.commander_venue_settings
  ADD CONSTRAINT commander_room_open_requires_recorded_opening
  CHECK (
    NOT (room_open IS TRUE OR (room_open IS NULL AND
      COALESCE(desk_customization #>> '{tc_config,room_status}' ILIKE 'open', false)))
    OR COALESCE(
      jsonb_typeof(desk_customization #> '{tc_config,last_open_day}') = 'object'
      AND jsonb_typeof(desk_customization #> '{tc_config,last_open_day,business_date}') = 'string'
      AND (desk_customization #>> '{tc_config,last_open_day,business_date}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND pg_input_is_valid(desk_customization #>> '{tc_config,last_open_day,business_date}', 'date')
      AND jsonb_typeof(desk_customization #> '{tc_config,last_open_day,opened_at}') = 'string'
      AND (desk_customization #>> '{tc_config,last_open_day,opened_at}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$'
      AND pg_input_is_valid(desk_customization #>> '{tc_config,last_open_day,opened_at}', 'timestamp with time zone')
      AND CASE WHEN jsonb_typeof(desk_customization #> '{tc_config,last_open_day,opening_bank}') = 'number'
        THEN (desk_customization #>> '{tc_config,last_open_day,opening_bank}')::numeric >= 0
        ELSE false END,
      false
    )
  ) NOT VALID;

ALTER TABLE public.commander_venue_settings
  VALIDATE CONSTRAINT commander_room_open_requires_recorded_opening;

-- The CHECK stays independent of the clock. At each opening/settings write,
-- reject a future timestamp too, matching the API and digest consumer.
CREATE FUNCTION smarter_private.fn_commander_check_room_opened_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_opened_at text;
BEGIN
  IF NEW.room_open IS TRUE OR (NEW.room_open IS NULL AND
      COALESCE(NEW.desk_customization #>> '{tc_config,room_status}' ILIKE 'open', false)) THEN
    v_opened_at := NEW.desk_customization #>> '{tc_config,last_open_day,opened_at}';
    -- Invalid/missing values are rejected by the structural CHECK. Keep the
    -- cast guarded so this trigger cannot hide that failure with a cast error.
    IF pg_input_is_valid(v_opened_at, 'timestamp with time zone') THEN
      IF v_opened_at::timestamptz > clock_timestamp() THEN
        RAISE EXCEPTION 'Room opening cannot be in the future'
          USING ERRCODE = '23514', CONSTRAINT = 'commander_room_open_not_future';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION smarter_private.fn_commander_check_room_opened_at() FROM PUBLIC;

CREATE TRIGGER commander_room_open_not_future
BEFORE INSERT OR UPDATE OF room_open, desk_customization
ON public.commander_venue_settings
FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_commander_check_room_opened_at();

-- Validate preexisting effective-open rows as well. This does not alter them.
DO $$
DECLARE
  v_record record;
BEGIN
  FOR v_record IN
    SELECT desk_customization #>> '{tc_config,last_open_day,opened_at}' AS opened_at
      FROM public.commander_venue_settings
     WHERE room_open IS TRUE OR (room_open IS NULL AND
       COALESCE(desk_customization #>> '{tc_config,room_status}' ILIKE 'open', false))
  LOOP
    IF v_record.opened_at::timestamptz > clock_timestamp() THEN
      RAISE EXCEPTION 'Existing room opening is in the future'
        USING ERRCODE = '23514', CONSTRAINT = 'commander_room_open_not_future';
    END IF;
  END LOOP;
END;
$$;
COMMIT;
