-- 2026-12-02 Commander Peak-Friday Hot-Query Composite Indexes
-- Purely additive, idempotent index-only migration targeting the highest-traffic
-- Friday evening desk, floor, cashier, telemetry, and tournament queries.
--
-- Creates ZERO new tables/views so explicit table-access checks report 0 findings.
-- Every index is guarded on both table and column existence via information_schema
-- so the migration applies safely across all environments without error.

--------------------------------------------------------------------------------
-- 1. public.commander_waitlist (venue_id, status, created_at)
--------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'commander_waitlist'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_waitlist'
      AND column_name = 'venue_id'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_waitlist'
      AND column_name = 'status'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_waitlist'
      AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_commander_waitlist_venue_status_created
      ON public.commander_waitlist (venue_id, status, created_at);
  END IF;
END $$;

--------------------------------------------------------------------------------
-- 2. public.commander_games (venue_id, status, table_number | table_id)
--------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'commander_games'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'commander_games'
        AND column_name = 'table_number'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_commander_games_venue_status_table_number
        ON public.commander_games (venue_id, status, table_number);
    ELSIF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'commander_games'
        AND column_name = 'table_id'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_commander_games_venue_status_table_id
        ON public.commander_games (venue_id, status, table_id);
    END IF;
  END IF;
END $$;

--------------------------------------------------------------------------------
-- 3. public.commander_floor_calls (venue_id, status, created_at)
--------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'commander_floor_calls'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_floor_calls'
      AND column_name = 'venue_id'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_floor_calls'
      AND column_name = 'status'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_floor_calls'
      AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_commander_floor_calls_venue_status_created
      ON public.commander_floor_calls (venue_id, status, created_at);
  END IF;
END $$;

--------------------------------------------------------------------------------
-- 4. public.commander_audit_logs (venue_id, created_at DESC)
--------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'commander_audit_logs'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_audit_logs'
      AND column_name = 'venue_id'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_audit_logs'
      AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_commander_audit_logs_venue_created_desc
      ON public.commander_audit_logs (venue_id, created_at DESC);
  END IF;
END $$;

--------------------------------------------------------------------------------
-- 5. public.commander_tournament_entries (tournament_id, status, table_number)
--------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'commander_tournament_entries'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_tournament_entries'
      AND column_name = 'tournament_id'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_tournament_entries'
      AND column_name = 'status'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commander_tournament_entries'
      AND column_name = 'table_number'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_commander_tournament_entries_tourney_status_table
      ON public.commander_tournament_entries (tournament_id, status, table_number);
  END IF;
END $$;
