-- Isolated production-shaped entry/cash contracts; no production connection.
CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY, venue_id integer NOT NULL, name text, status text NOT NULL,
  buyin_amount integer, buyin_fee integer, rebuy_amount integer, addon_amount integer,
  late_reg_open boolean, current_entries integer DEFAULT 0, players_remaining integer DEFAULT 0,
  total_chips_in_play bigint DEFAULT 0, average_stack bigint DEFAULT 0, updated_at timestamptz
);
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES public.commander_tournaments,
  player_id uuid, player_name text, player_phone text, registration_method text,
  status text NOT NULL CHECK (status IN ('registered','alternate','cancelled','seated','active','bagged')),
  cashier_staff_id uuid, payment_method text CHECK (payment_method IN ('cash','card','credit','comp','chips','transfer','marker','other')),
  current_chips integer, metadata jsonb DEFAULT '{}', cancelled_at timestamptz, notes text,
  rebuy_count integer DEFAULT 0, addon_taken boolean DEFAULT false, total_invested integer
);
CREATE UNIQUE INDEX prereg_live_player ON public.commander_tournament_entries(tournament_id,player_id) WHERE status <> 'cancelled';
CREATE TABLE public.commander_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer NOT NULL, tournament_id uuid REFERENCES public.commander_tournaments,
  player_name text, type text CHECK (type='buy_in'), amount numeric(10,2) CHECK (amount>=0),
  payment_method text CHECK (payment_method IN ('cash','card','credit','comp','chips','transfer','marker','other')),
  processed_by uuid, notes text, idempotency_key text, UNIQUE(venue_id,idempotency_key)
);
GRANT SELECT,INSERT,UPDATE ON public.commander_tournaments,public.commander_tournament_entries,public.commander_cash_transactions TO service_role;

-- Same investment and field-count behavior observed in the production catalog.
CREATE FUNCTION public.prereg_fixture_investment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  SELECT buyin_amount,buyin_fee,rebuy_amount,addon_amount INTO t FROM public.commander_tournaments WHERE id=NEW.tournament_id;
  NEW.total_invested:=t.buyin_amount+coalesce(t.buyin_fee,0)+(NEW.rebuy_count*coalesce(t.rebuy_amount,0))+(CASE WHEN NEW.addon_taken THEN coalesce(t.addon_amount,0) ELSE 0 END);
  RETURN NEW;
END $$;
CREATE TRIGGER entry_investment BEFORE INSERT OR UPDATE ON public.commander_tournament_entries FOR EACH ROW EXECUTE FUNCTION public.prereg_fixture_investment();
CREATE FUNCTION public.prereg_fixture_stats() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.commander_tournaments SET current_entries=(SELECT count(*) FROM public.commander_tournament_entries WHERE tournament_id=coalesce(NEW.tournament_id,OLD.tournament_id) AND status<>'cancelled') WHERE id=coalesce(NEW.tournament_id,OLD.tournament_id);
  RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER tournament_stats AFTER INSERT OR UPDATE OR DELETE ON public.commander_tournament_entries FOR EACH ROW EXECUTE FUNCTION public.prereg_fixture_stats();
CREATE FUNCTION public.prereg_fixture_refuse_cash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.player_name='Fail Receipt' THEN RAISE EXCEPTION 'injected receipt failure' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refuse_cash BEFORE INSERT ON public.commander_cash_transactions FOR EACH ROW EXECUTE FUNCTION public.prereg_fixture_refuse_cash();

INSERT INTO public.commander_tournaments(id,venue_id,name,status,buyin_amount,buyin_fee) VALUES ('00000000-0000-4000-8000-000000000001',7,'Prereg Fixture','registration',100,20);
INSERT INTO public.commander_tournament_entries(id,tournament_id,player_id,status,registration_method,metadata)
VALUES ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','registered','app','{"self_registered_at":"2026-12-14T09:00:00Z","alerts_off":true}');

CREATE FUNCTION public.test_prereg_convert(ticket uuid, receipt_name text DEFAULT 'Pat Fixture', venue integer DEFAULT 7, player uuid DEFAULT '20000000-0000-4000-8000-000000000001') RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.commander_convert_tournament_preregistration(
    '00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',player,venue,
    jsonb_build_object('id',ticket,'tournament_id','00000000-0000-4000-8000-000000000001','player_id',player,
      'player_name','Pat Fixture','status','registered','payment_method','cash','metadata','{"alerts_off":false}'::jsonb),
    jsonb_build_object('venue_id',venue,'tournament_id','00000000-0000-4000-8000-000000000001','amount',120,'player_name',receipt_name));
$$;
