-- @live-proof: SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_must_move_queue' AND column_name='must_move_order') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_table_transfer_requests' AND column_name='queue_order');
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.commander_must_move_queue
  ADD COLUMN IF NOT EXISTS game_type text,
  ADD COLUMN IF NOT EXISTS stakes text,
  ADD COLUMN IF NOT EXISTS feeder_table_id uuid,
  ADD COLUMN IF NOT EXISTS main_table_id uuid,
  ADD COLUMN IF NOT EXISTS player_id uuid,
  ADD COLUMN IF NOT EXISTS feeder_seat_number integer,
  ADD COLUMN IF NOT EXISTS must_move_order integer,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_by_staff_id uuid;

CREATE INDEX IF NOT EXISTS idx_p4_must_move_venue_order
  ON public.commander_must_move_queue (venue_id, status, must_move_order ASC);

ALTER TABLE public.commander_table_transfer_requests
  ADD COLUMN IF NOT EXISTS player_id uuid,
  ADD COLUMN IF NOT EXISTS queue_order integer,
  ADD COLUMN IF NOT EXISTS called_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS handled_by_staff_id uuid;

CREATE INDEX IF NOT EXISTS idx_p4_table_transfer_venue_order
  ON public.commander_table_transfer_requests (venue_id, status, queue_order ASC);

COMMIT;
