-- @live-proof: exists (select 1 from pg_catalog.pg_trigger where tgrelid='public.commander_mystery_chest_draws'::regclass and tgname='commander_mystery_chest_voucher' and tgfoid='public.commander_mystery_chest_voucher()'::regprocedure and tgenabled='O') and not has_function_privilege('anon','public.commander_mystery_chest_voucher()','EXECUTE') and not has_function_privilege('authenticated','public.commander_mystery_chest_voucher()','EXECUTE')
-- One player copy in the same transaction as the winning entry's credit.
-- The drawer is deliberately excluded: bounties are awarded at the table.
BEGIN;
SET LOCAL lock_timeout = '4s';

CREATE FUNCTION public.commander_mystery_chest_voucher()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  award numeric := NEW.prizes[NEW.selected + 1];
  winner record;
  profile_name text;
  currency_prefix text;
  money_format constant text := 'FM999,999,999,999,999,990.00';
  receipt jsonb;
BEGIN
  -- commander_mystery_chests already holds the tournament and entry locks
  -- and has credited the winner. Use that row, never a name or seat match.
  SELECT t.venue_id, s.club_logo_url, e.bounty_winnings, e.player_id,
    regexp_replace(coalesce(v.name, 'Club Commander'), '[[:cntrl:]]+', ' ', 'g') AS venue,
    regexp_replace(coalesce(t.name, 'Tournament'), '[[:cntrl:]]+', ' ', 'g') AS tournament,
    regexp_replace(coalesce(nullif(btrim(e.player_name), ''),
      nullif(nullif(btrim(NEW.player_name), ''), 'Player'), 'Entry ' || left(NEW.winner_id::text, 8)),
      '[[:cntrl:]]+', ' ', 'g') AS player,
    CASE WHEN t.settings->>'currency' ~ '^[A-Za-z]{3}$'
      THEN upper(t.settings->>'currency') ELSE 'USD' END AS currency
  INTO STRICT winner
  FROM public.commander_tournaments t
  JOIN public.commander_tournament_entries e ON e.tournament_id = t.id AND e.id = NEW.winner_id
  JOIN public.poker_venues v ON v.id = t.venue_id
  LEFT JOIN public.commander_venue_settings s ON s.venue_id = t.venue_id
  WHERE t.id = NEW.tournament_id AND t.tournament_type = 'mystery_bounty';

  IF award IS NULL OR award <= 0 OR award >= 'Infinity'::numeric
    OR winner.bounty_winnings IS NULL OR winner.bounty_winnings < award THEN
    RAISE EXCEPTION 'MYSTERY_VOUCHER_INVALID_AWARD';
  END IF;
  -- A club may run without the World Hub profiles table. The registered
  -- player name or entry reference remains sufficient for the table award.
  IF winner.player_id IS NOT NULL AND to_regclass('public.profiles') IS NOT NULL THEN
    SELECT nullif(btrim(p.display_name), '') INTO profile_name
      FROM public.profiles p WHERE p.id = winner.player_id;
    IF profile_name IS NOT NULL THEN
      winner.player := regexp_replace(profile_name, '[[:cntrl:]]+', ' ', 'g');
    END IF;
  END IF;
  currency_prefix := CASE WHEN winner.currency = 'USD' THEN '$' ELSE winner.currency || ' ' END;

  -- The prepared copy goes straight to the tournament printer, including
  -- reprints, without the cashier's drawer kick or an additional house copy.
  receipt := jsonb_build_object(
    'receipt_kind', 'prepared_print_copy', 'title', 'MYSTERY BOUNTY VOUCHER',
    'venueName', winner.venue, 'venueLogoUrl', winner.club_logo_url,
    'player_name', winner.player, 'copyLabel', 'PLAYER COPY',
    'lines', jsonb_build_array(
      jsonb_build_object('label', 'Tournament', 'value', winner.tournament),
      jsonb_build_object('label', 'Player', 'value', winner.player),
      jsonb_build_object('label', 'Table', 'value', NEW.table_number::text),
      jsonb_build_object('label', 'Chest', 'value', (NEW.selected + 1)::text),
      jsonb_build_object('label', 'Award', 'value', currency_prefix || to_char(award, money_format)),
      jsonb_build_object('label', 'Entry Bounties', 'value', currency_prefix || to_char(winner.bounty_winnings, money_format)),
      jsonb_build_object('label', 'Recorded', 'value', to_char(NEW.revealed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS "UTC"')),
      jsonb_build_object('label', 'Reference', 'value', NEW.id::text)
    ),
    'footer', jsonb_build_array('TABLE AWARD - NO CAGE VALUE', 'Included In Tournament Total Payout')
  );

  -- Job identity is the draw UUID. No conflict suppression: a mismatched or
  -- unavailable queue must roll back the whole pick, never lose its voucher.
  INSERT INTO public.commander_print_jobs
    (id, venue_id, tournament_id, table_number, job_type, status, title, source, receipt_count, payload)
  VALUES (NEW.id, winner.venue_id, NEW.tournament_id, NEW.table_number, 'payout', 'queued',
    left('Mystery Bounty Voucher, ' || winner.player, 150), 'mystery_bounty_voucher', 1,
    jsonb_build_object('print_role', 'tournament', 'receipts', jsonb_build_array(receipt),
      'mystery_bounty_voucher', jsonb_build_object('draw_id', NEW.id, 'entry_id', NEW.winner_id,
        'amount', award, 'currency', winner.currency, 'bounty_winnings', winner.bounty_winnings)));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_mystery_chest_voucher() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER commander_mystery_chest_voucher
  AFTER UPDATE OF selected ON public.commander_mystery_chest_draws
  FOR EACH ROW WHEN (OLD.selected IS NULL AND NEW.selected IS NOT NULL)
  EXECUTE FUNCTION public.commander_mystery_chest_voucher();
COMMIT;
