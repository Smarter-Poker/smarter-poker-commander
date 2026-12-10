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
COMMIT;
