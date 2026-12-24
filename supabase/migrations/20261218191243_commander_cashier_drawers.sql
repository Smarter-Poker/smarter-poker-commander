-- @live-proof: to_regclass('public.commander_cashier_drawers') IS NOT NULL AND to_regclass('public.commander_cashier_drawer_moves') IS NOT NULL AND (SELECT count(*) = 2 FROM pg_attribute WHERE attrelid = 'public.commander_cash_transactions'::regclass AND attname IN ('drawer_id', 'void_drawer_id') AND NOT attisdropped) AND (SELECT count(*) = 2 FROM pg_trigger WHERE tgrelid = 'public.commander_cash_transactions'::regclass AND tgname IN ('commander_cash_drawer_assign', 'commander_cash_drawer_void') AND tgenabled = 'O') AND (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.commander_cashier_drawers'::regclass, 'public.commander_cashier_drawer_moves'::regclass))
-- A separate drawer for each cashier (2026-12-18).
--
-- The room had one opening bank and one expected total for the day. With two
-- cashiers working, a shortage belonged to nobody. A cashier can now open a
-- drawer of their own, and every cash row is tied to the open drawer of the
-- person who took the money.
--
-- Thirteen functions and three routes write commander_cash_transactions, so
-- the tie is made in ONE place, by the table itself:
--   - on insert, drawer_id is the open drawer of processed_by, or NULL (the
--     room's main bank);
--   - on void, void_drawer_id is the drawer the money comes back out of: the
--     original drawer while it is open, else the open drawer of voided_by, else
--     NULL (the main bank). A closed drawer's count is never reopened by a
--     later refund.
-- A row takes a share lock on the drawer, so closing one waits for sales in
-- flight and no sale can land in a drawer that is being counted.
--
-- Nothing changes for a room that opens no drawers: both columns stay NULL.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE public.commander_cashier_drawers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  business_date date NOT NULL,
  staff_id uuid NOT NULL,
  staff_name text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'counting', 'closed')),
  opening_cash numeric(12,2) NOT NULL CHECK (opening_cash >= 0),
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  expected_cash numeric(12,2),
  counted_cash numeric(12,2) CHECK (counted_cash >= 0),
  variance numeric(12,2),
  variance_note text,
  closed_by uuid,
  closed_at timestamptz,
  idempotency_key text NOT NULL UNIQUE,
  CHECK (status <> 'closed' OR (expected_cash IS NOT NULL AND counted_cash IS NOT NULL
    AND variance = counted_cash - expected_cash AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
-- One drawer at a time per person; the second press of Open cannot make two.
CREATE UNIQUE INDEX uq_commander_cashier_drawers_active
  ON public.commander_cashier_drawers (venue_id, staff_id) WHERE status <> 'closed';
CREATE INDEX idx_commander_cashier_drawers_venue_day
  ON public.commander_cashier_drawers (venue_id, business_date DESC);

CREATE TABLE public.commander_cashier_drawer_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawer_id uuid NOT NULL REFERENCES public.commander_cashier_drawers(id) ON DELETE RESTRICT,
  venue_id integer NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount <> 0), -- above zero: bank to drawer; below: drawer to bank
  note text,
  staff_id uuid NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_commander_cashier_drawer_moves_drawer ON public.commander_cashier_drawer_moves (drawer_id);

ALTER TABLE public.commander_cashier_drawers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_cashier_drawer_moves ENABLE ROW LEVEL SECURITY;
-- service_role was missing from this line as installed; 20261218194532 corrected
-- production the same hour. It is complete here so a new database is never open.
REVOKE ALL ON public.commander_cashier_drawers, public.commander_cashier_drawer_moves FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_cashier_drawers TO service_role;
GRANT SELECT, INSERT ON public.commander_cashier_drawer_moves TO service_role;
CREATE POLICY commander_cashier_drawers_service_only ON public.commander_cashier_drawers FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY commander_cashier_drawer_moves_service_only ON public.commander_cashier_drawer_moves FOR ALL TO service_role USING (true) WITH CHECK (true);

ALTER TABLE public.commander_cash_transactions ADD COLUMN drawer_id uuid, ADD COLUMN void_drawer_id uuid;
CREATE INDEX idx_commander_cash_transactions_drawer ON public.commander_cash_transactions (drawer_id) WHERE drawer_id IS NOT NULL;
CREATE INDEX idx_commander_cash_transactions_void_drawer ON public.commander_cash_transactions (void_drawer_id) WHERE void_drawer_id IS NOT NULL;

CREATE FUNCTION public.commander_open_drawer_of(p_venue integer, p_staff uuid)
 RETURNS uuid
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.id FROM public.commander_cashier_drawers d
   WHERE d.venue_id = p_venue AND d.staff_id = p_staff AND d.status = 'open'
   FOR SHARE
$function$;

CREATE FUNCTION public.commander_cash_drawer_assign()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- Decided here only: a writer cannot name a drawer.
  NEW.drawer_id := public.commander_open_drawer_of(NEW.venue_id, NEW.processed_by);
  NEW.void_drawer_id := CASE WHEN NEW.voided_at IS NULL THEN NULL ELSE NEW.drawer_id END;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION public.commander_cash_drawer_void()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.voided_at IS NULL THEN
    NEW.void_drawer_id := NULL;
    RETURN NEW;
  END IF;
  SELECT d.id INTO NEW.void_drawer_id FROM public.commander_cashier_drawers d
   WHERE d.id = OLD.drawer_id AND d.status = 'open' FOR SHARE;
  IF NEW.void_drawer_id IS NULL THEN
    NEW.void_drawer_id := public.commander_open_drawer_of(NEW.venue_id, NEW.voided_by);
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION public.commander_drawer_move_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1 FROM public.commander_cashier_drawers d
   WHERE d.id = NEW.drawer_id AND d.venue_id = NEW.venue_id AND d.status = 'open' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commander_cashier_drawer_moves: the drawer is not open' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_open_drawer_of(integer, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.commander_cash_drawer_assign() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_cash_drawer_void() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_drawer_move_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER commander_cash_drawer_assign BEFORE INSERT ON public.commander_cash_transactions
  FOR EACH ROW EXECUTE FUNCTION public.commander_cash_drawer_assign();
CREATE TRIGGER commander_cash_drawer_void BEFORE UPDATE OF voided_at ON public.commander_cash_transactions
  FOR EACH ROW WHEN ((OLD.voided_at IS NULL) <> (NEW.voided_at IS NULL)) EXECUTE FUNCTION public.commander_cash_drawer_void();
CREATE TRIGGER commander_drawer_move_guard BEFORE INSERT ON public.commander_cashier_drawer_moves
  FOR EACH ROW EXECUTE FUNCTION public.commander_drawer_move_guard();

COMMENT ON TABLE public.commander_cashier_drawers IS 'One cashier''s cash drawer, from opening cash to count. Rows join it through commander_cash_transactions.drawer_id, set by trigger.';
COMMENT ON COLUMN public.commander_cash_transactions.drawer_id IS 'The open drawer of processed_by when the row was written. NULL: the room''s main bank.';
COMMENT ON COLUMN public.commander_cash_transactions.void_drawer_id IS 'The drawer the voided cash went back through. NULL on a voided row: the main bank.';

COMMIT;
