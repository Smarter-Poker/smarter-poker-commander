-- @live-proof: to_regprocedure('public.commander_adopt_live_entry(uuid,uuid,text,jsonb,integer,integer,integer)') IS NOT NULL AND to_regprocedure('public.commander_seat_league_qualifiers(uuid,uuid,jsonb,uuid)') IS NOT NULL AND (SELECT bool_and(strpos(pg_get_functiondef(p.oid), 'commander_adopt_live_entry') > 0) AND count(*) = 3 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('commander_freeroll_seed_entry', 'commander_freeroll_seed_batch', 'commander_freeroll_podium_autoseat')) AND (SELECT count(*) = 2 AND bool_and(i.indisunique AND i.indisvalid AND pg_get_expr(i.indpred, i.indrelid) NOT LIKE '%qualification_id%') FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname IN ('uq_commander_entries_live_player', 'uq_commander_entries_live_member'))
-- Seeding adopts the person's own entry; one live entry per person covers
-- seeded entries too (2026-12-18).
--
-- 20261218023535 made the database refuse a second live entry for one person
-- in one tournament, but had to leave seeded entries outside the rule: the
-- freeroll seeders (seed_entry, seed_batch, podium_autoseat) and the league
-- Championship Final inserted one entry per qualifier without looking for the
-- qualifier's own registration, so a player who registered AND qualified got
-- two seats, and under the rule one collision would have aborted the seeding.
--
-- commander_adopt_live_entry is the one place that decides what seeding does
-- with an existing live entry for the same person (their account first, else
-- their member card: a player who registered at the cage by card before the
-- card was linked to an account is still the same person):
--   - it stamps the qualifier markers on that entry and returns it;
--   - an entry still waiting to play (registered, alternate) also takes the
--     earned stack and the drawn seat, and is seated;
--   - an entry already in play keeps its stack and seat (nobody is moved
--     mid-play); the response says in_play so callers can report it.
-- The three seeders call it before inserting. The league Championship Final
-- calls it through commander_seat_league_qualifiers, which seats the whole
-- field (or swaps one no-show for the next alternate) in ONE transaction: the
-- app used to insert 200 rows at a time, so a failure part way left a half
-- seated final that the "already seeded" check then refused to finish, and
-- two directors pressing Seat together could both pass that check. With no
-- caller left that inserts blind, the indexes drop the seeded-entry exclusion.
--
-- Pre-flight 2026-12-18: no live seeded entries and no duplicate live pairs
-- in production.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_adopt_live_entry(
  p_tournament_id uuid, p_player_id uuid, p_member_id text, p_markers jsonb,
  p_chips integer DEFAULT NULL, p_table integer DEFAULT NULL, p_seat integer DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_member text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_id uuid;
  v_status text;
  v_ready boolean;
BEGIN
  IF p_tournament_id IS NULL OR (p_player_id IS NULL AND v_member IS NULL) THEN
    RETURN NULL;
  END IF;
  IF p_markers IS NOT NULL AND jsonb_typeof(p_markers) <> 'object' THEN
    RAISE EXCEPTION 'commander_adopt_live_entry: p_markers must be an object' USING ERRCODE = '22023';
  END IF;

  SELECT e.id, e.status INTO v_id, v_status
    FROM public.commander_tournament_entries e
   WHERE e.tournament_id = p_tournament_id
     AND e.status IN ('registered', 'seated', 'active', 'bagged', 'alternate')
     AND ((p_player_id IS NOT NULL AND e.player_id = p_player_id)
          OR (v_member IS NOT NULL AND e.metadata->>'member_id' = v_member))
   ORDER BY (p_player_id IS NOT NULL AND e.player_id = p_player_id) DESC NULLS LAST, e.id
   LIMIT 1
   FOR UPDATE;
  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  v_ready := v_status IN ('registered', 'alternate');
  UPDATE public.commander_tournament_entries e
     SET metadata = coalesce(e.metadata, '{}'::jsonb) || coalesce(p_markers, '{}'::jsonb)
                    || jsonb_build_object('adopted_by_seeding_at', now(), 'adopted_from_status', v_status),
         current_chips = CASE WHEN v_ready AND p_chips IS NOT NULL THEN p_chips ELSE e.current_chips END,
         table_number = CASE WHEN v_ready AND p_table IS NOT NULL THEN p_table ELSE e.table_number END,
         seat_number = CASE WHEN v_ready AND p_seat IS NOT NULL THEN p_seat ELSE e.seat_number END,
         status = CASE WHEN v_ready AND p_chips IS NOT NULL THEN 'seated' ELSE e.status END
   WHERE e.id = v_id;

  RETURN jsonb_build_object('entry_id', v_id, 'in_play', NOT v_ready, 'previous_status', v_status);
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_adopt_live_entry(uuid, uuid, text, jsonb, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_adopt_live_entry(uuid, uuid, text, jsonb, integer, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_seat_league_qualifiers(
  p_tournament_id uuid, p_league_id uuid, p_rows jsonb, p_release_entry_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_status text;
  v_row jsonb;
  v_player uuid;
  v_member text;
  v_chips integer;
  v_table integer;
  v_seat integer;
  v_markers jsonb;
  v_adopted jsonb;
  v_entry record;
  v_out jsonb := '[]'::jsonb;
BEGIN
  IF p_league_id IS NULL OR p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'commander_seat_league_qualifiers: p_league_id and an array of rows are required' USING ERRCODE = '22023';
  END IF;

  -- The event row is the lock: two directors seating the same final take turns.
  SELECT t.status INTO v_status FROM public.commander_tournaments t WHERE t.id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'tournament_not_found');
  END IF;
  IF v_status IN ('completed', 'cancelled') THEN
    RETURN jsonb_build_object('status', 'event_over');
  END IF;

  IF p_release_entry_id IS NULL THEN
    IF v_status = 'running' THEN
      RETURN jsonb_build_object('status', 'event_started');
    END IF;
    IF EXISTS (SELECT 1 FROM public.commander_tournament_entries e
                WHERE e.tournament_id = p_tournament_id AND e.status <> 'cancelled'
                  AND e.metadata->>'league_qualifier_of' = p_league_id::text) THEN
      RETURN jsonb_build_object('status', 'already_seeded');
    END IF;
  ELSE
    UPDATE public.commander_tournament_entries e
       SET status = 'cancelled', cancelled_at = now(),
           notes = 'League Final no-show; seat offered to the next alternate'
     WHERE e.id = p_release_entry_id AND e.tournament_id = p_tournament_id
       AND e.status IN ('registered', 'seated', 'active', 'bagged', 'alternate')
       AND e.metadata->>'league_qualifier_of' = p_league_id::text;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'not_active');
    END IF;
  END IF;

  FOR v_row IN SELECT r.value FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(value, n) ORDER BY r.n LOOP
    v_player := nullif(v_row->>'player_id', '')::uuid;
    v_member := nullif(btrim(coalesce(v_row->>'member_id', '')), '');
    v_chips := greatest(1, coalesce((v_row->>'chips')::integer, 1));
    v_table := (v_row->>'table_number')::integer;
    v_seat := (v_row->>'seat_number')::integer;
    v_markers := coalesce(v_row->'metadata', '{}'::jsonb)
      || CASE WHEN v_member IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('member_id', v_member) END
      || jsonb_build_object('league_qualifier_of', p_league_id::text);

    v_adopted := public.commander_adopt_live_entry(p_tournament_id, v_player, v_member, v_markers, v_chips, v_table, v_seat);
    IF v_adopted IS NULL THEN
      INSERT INTO public.commander_tournament_entries (
        tournament_id, player_id, player_name, registration_method, payment_method,
        status, table_number, seat_number, current_chips, metadata
      ) VALUES (
        p_tournament_id, v_player, coalesce(nullif(btrim(v_row->>'player_name'), ''), 'Qualifier'), 'walk_in', 'comp',
        'seated', v_table, v_seat, v_chips, v_markers
      ) RETURNING id, player_name, table_number, seat_number, current_chips INTO v_entry;
    ELSE
      SELECT e.id, e.player_name, e.table_number, e.seat_number, e.current_chips INTO v_entry
        FROM public.commander_tournament_entries e WHERE e.id = (v_adopted->>'entry_id')::uuid;
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'entry_id', v_entry.id, 'player_name', v_entry.player_name,
      'table_number', v_entry.table_number, 'seat_number', v_entry.seat_number,
      'current_chips', v_entry.current_chips,
      'adopted', v_adopted IS NOT NULL, 'in_play', coalesce((v_adopted->>'in_play')::boolean, false)));
  END LOOP;

  -- Marking the event as this league's final belongs to the seating: without
  -- it the no-show swap refuses the event the qualifiers were just seated in.
  IF p_release_entry_id IS NULL THEN
    UPDATE public.commander_tournaments t
       SET settings = coalesce(t.settings, '{}'::jsonb) || jsonb_build_object('league_championship_of', p_league_id::text)
     WHERE t.id = p_tournament_id;
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'entries', v_out);
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_seat_league_qualifiers(uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_seat_league_qualifiers(uuid, uuid, jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_freeroll_seed_entry(p_venue_id integer, p_freeroll_id uuid, p_qualification_id uuid, p_tournament_id uuid, p_default_chips integer DEFAULT 15000)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_fr_status TEXT;
  v_t_venue INTEGER;
  v_qual RECORD;
  v_existing_entry UUID;
  v_starting INTEGER;
  v_bonus INTEGER;
  v_total INTEGER;
  v_entry_id UUID;
  v_adopted JSONB;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN 'invalid_chips';
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_fr_status IN ('cancelled') THEN
    RETURN 'unavailable';
  END IF;

  SELECT venue_id INTO v_t_venue
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'tournament_not_found';
  END IF;

  SELECT id, player_id, player_name, starting_chips, bonus_chips, tier_label,
         dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
  INTO v_qual
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_qual.seeded_entry_id IS NOT NULL THEN
    RETURN 'already_seeded';
  END IF;

  SELECT id INTO v_existing_entry
  FROM public.commander_tournament_entries
  WHERE tournament_id = p_tournament_id
    AND metadata->>'qualification_id' = p_qualification_id::text
  LIMIT 1;

  IF v_existing_entry IS NOT NULL THEN
    UPDATE public.commander_freeroll_qualifications
    SET seeded_entry_id = v_existing_entry,
        updated_at = NOW()
    WHERE id = p_qualification_id;
    RETURN 'already_seeded';
  END IF;

  v_starting := GREATEST(0, COALESCE(NULLIF(v_qual.starting_chips, 0), p_default_chips));
  v_bonus := GREATEST(0, COALESCE(v_qual.bonus_chips, 0));
  v_total := v_starting + v_bonus;

  -- 2026-12-18: a qualifier who already holds a live entry in this event keeps
  -- that one entry; it takes the qualifier markers (and the earned stack and
  -- drawn seat when it has not started playing). Never a second entry.
  v_adopted := public.commander_adopt_live_entry(
    p_tournament_id, v_qual.player_id, NULL,
    jsonb_build_object(
      'freeroll_id', p_freeroll_id,
      'qualification_id', p_qualification_id,
      'registration_source', 'freeroll_qualifier',
      'tier_label', v_qual.tier_label,
      'starting_chips', v_starting,
      'bonus_chips', v_bonus
    ),
    v_total, v_qual.seat_draw_table, v_qual.seat_draw_seat);
  IF v_adopted IS NOT NULL THEN
    UPDATE public.commander_freeroll_qualifications
    SET seeded_entry_id = (v_adopted->>'entry_id')::uuid,
        updated_at = NOW()
    WHERE id = p_qualification_id;
    RETURN 'ok';
  END IF;

  INSERT INTO public.commander_tournament_entries (
    tournament_id,
    player_id,
    player_name,
    current_chips,
    status,
    registration_method,
    registered_at,
    addon_taken,
    total_invested,
    table_number,
    seat_number,
    metadata
  ) VALUES (
    p_tournament_id,
    v_qual.player_id,
    COALESCE(NULLIF(BTRIM(v_qual.player_name), ''), 'Freeroll Qualifier'),
    v_total,
    'seated',
    'app',
    NOW(),
    COALESCE(v_qual.dealer_addon_paid, FALSE),
    0,
    v_qual.seat_draw_table,
    v_qual.seat_draw_seat,
    jsonb_build_object(
      'freeroll_id', p_freeroll_id,
      'qualification_id', p_qualification_id,
      'registration_source', 'freeroll_qualifier',
      'tier_label', v_qual.tier_label,
      'starting_chips', v_starting,
      'bonus_chips', v_bonus
    )
  )
  RETURNING id INTO v_entry_id;

  UPDATE public.commander_freeroll_qualifications
  SET seeded_entry_id = v_entry_id,
      updated_at = NOW()
  WHERE id = p_qualification_id;

  RETURN 'ok';
END;
$function$;

CREATE OR REPLACE FUNCTION public.commander_freeroll_seed_batch(p_venue_id integer, p_freeroll_id uuid, p_tournament_id uuid, p_qualification_ids uuid[], p_default_chips integer DEFAULT 15000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_fr_status TEXT;
  v_t_venue INTEGER;
  v_qual RECORD;
  v_existing_entry UUID;
  v_starting INTEGER;
  v_bonus INTEGER;
  v_total INTEGER;
  v_entry_id UUID;
  v_seeded INTEGER := 0;
  v_skipped INTEGER := 0;
  v_adopted JSONB;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN jsonb_build_object('status', 'invalid_chips', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  IF v_fr_status IN ('cancelled') THEN
    RETURN jsonb_build_object('status', 'unavailable', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  SELECT venue_id INTO v_t_venue
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'tournament_not_found', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  IF p_qualification_ids IS NULL OR array_length(p_qualification_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('status', 'ok', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  FOR v_qual IN
    SELECT id, player_id, player_name, starting_chips, bonus_chips, bagged_chips, tier_label,
           dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
    FROM public.commander_freeroll_qualifications
    WHERE freeroll_id = p_freeroll_id
      AND id = ANY(p_qualification_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_qual.seeded_entry_id IS NOT NULL THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    SELECT id INTO v_existing_entry
    FROM public.commander_tournament_entries
    WHERE tournament_id = p_tournament_id
      AND metadata->>'qualification_id' = v_qual.id::text
    LIMIT 1;

    IF v_existing_entry IS NOT NULL THEN
      UPDATE public.commander_freeroll_qualifications
      SET seeded_entry_id = v_existing_entry,
          updated_at = NOW()
      WHERE id = v_qual.id;
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    v_starting := GREATEST(
      0,
      COALESCE(NULLIF(v_qual.bagged_chips, 0), NULLIF(v_qual.starting_chips, 0), p_default_chips)
    );
    v_bonus := GREATEST(0, COALESCE(v_qual.bonus_chips, 0));
    v_total := v_starting + v_bonus;

    -- 2026-12-18: adopt the qualifier's own live entry instead of a second one.
    v_adopted := public.commander_adopt_live_entry(
      p_tournament_id, v_qual.player_id, NULL,
      jsonb_build_object(
        'freeroll_id', p_freeroll_id,
        'qualification_id', v_qual.id,
        'registration_source', 'freeroll_qualifier',
        'tier_label', v_qual.tier_label,
        'starting_chips', v_starting,
        'bonus_chips', v_bonus
      ),
      v_total, v_qual.seat_draw_table, v_qual.seat_draw_seat);
    IF v_adopted IS NOT NULL THEN
      UPDATE public.commander_freeroll_qualifications
      SET seeded_entry_id = (v_adopted->>'entry_id')::uuid,
          updated_at = NOW()
      WHERE id = v_qual.id;
      v_seeded := v_seeded + 1;
      CONTINUE;
    END IF;

    INSERT INTO public.commander_tournament_entries (
      tournament_id,
      player_id,
      player_name,
      current_chips,
      status,
      registration_method,
      registered_at,
      addon_taken,
      total_invested,
      table_number,
      seat_number,
      metadata
    ) VALUES (
      p_tournament_id,
      v_qual.player_id,
      COALESCE(NULLIF(BTRIM(v_qual.player_name), ''), 'Freeroll Qualifier'),
      v_total,
      'seated',
      'app',
      NOW(),
      COALESCE(v_qual.dealer_addon_paid, FALSE),
      0,
      v_qual.seat_draw_table,
      v_qual.seat_draw_seat,
      jsonb_build_object(
        'freeroll_id', p_freeroll_id,
        'qualification_id', v_qual.id,
        'registration_source', 'freeroll_qualifier',
        'tier_label', v_qual.tier_label,
        'starting_chips', v_starting,
        'bonus_chips', v_bonus
      )
    )
    RETURNING id INTO v_entry_id;

    UPDATE public.commander_freeroll_qualifications
    SET seeded_entry_id = v_entry_id,
        updated_at = NOW()
    WHERE id = v_qual.id;

    v_seeded := v_seeded + 1;
  END LOOP;

  RETURN jsonb_build_object('status', 'ok', 'seeded_count', v_seeded, 'skipped_count', v_skipped);
END;
$function$;

CREATE OR REPLACE FUNCTION public.commander_freeroll_podium_autoseat(p_venue_id integer, p_freeroll_id uuid, p_qualification_id uuid, p_tournament_id uuid, p_default_chips integer DEFAULT 15000, p_max_seats_per_table integer DEFAULT 9)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_fr_status TEXT;
  v_tourney RECORD;
  v_qual RECORD;
  v_max_seats INTEGER := LEAST(10, GREATEST(2, COALESCE(p_max_seats_per_table, 9)));
  v_candidate_tables INTEGER[];
  v_table_count INTEGER;
  v_chosen_table INTEGER;
  v_chosen_seat INTEGER;
  v_entry_id UUID;
  v_adopted JSONB;
  v_existing_table INTEGER;
  v_existing_seat INTEGER;
  v_starting INTEGER;
  v_bonus INTEGER;
  v_total INTEGER;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN jsonb_build_object('status', 'invalid_chips');
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_fr_status = 'cancelled' THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  -- Lock tournament row first so concurrent podium scans serialize cleanly on seat draw.
  SELECT id, venue_id, status, max_entries, settings
  INTO v_tourney
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'tournament_not_found');
  END IF;

  SELECT id, player_id, player_name, starting_chips, bonus_chips, bagged_chips,
         tier_label, dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
  INTO v_qual
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'qualification_not_found');
  END IF;

  v_starting := GREATEST(
    0,
    COALESCE(NULLIF(v_qual.bagged_chips, 0), NULLIF(v_qual.starting_chips, 0), p_default_chips)
  );
  v_bonus := GREATEST(0, COALESCE(v_qual.bonus_chips, 0));
  v_total := v_starting + v_bonus;

  -- Check if already seeded with a valid table & seat.
  IF v_qual.seeded_entry_id IS NOT NULL THEN
    SELECT id, table_number, seat_number
    INTO v_entry_id, v_existing_table, v_existing_seat
    FROM public.commander_tournament_entries
    WHERE id = v_qual.seeded_entry_id
      AND tournament_id = p_tournament_id
    FOR UPDATE;

    IF FOUND AND v_existing_table IS NOT NULL AND v_existing_seat IS NOT NULL THEN
      UPDATE public.commander_freeroll_qualifications
      SET seat_draw_table = v_existing_table,
          seat_draw_seat = v_existing_seat,
          updated_at = NOW()
      WHERE id = v_qual.id;

      RETURN jsonb_build_object(
        'status', 'already_seated',
        'entry_id', v_entry_id,
        'table_number', v_existing_table,
        'seat_number', v_existing_seat,
        'total_chips', v_total
      );
    END IF;
  END IF;

  -- 2026-12-18: a qualifier who already holds a live entry in this event keeps
  -- it. The markers are stamped now; an entry still waiting to play is seated
  -- below like a seeded one, an entry already in play keeps its seat.
  IF v_entry_id IS NULL THEN
    v_adopted := public.commander_adopt_live_entry(
      p_tournament_id, v_qual.player_id, NULL,
      jsonb_build_object(
        'freeroll_id', p_freeroll_id,
        'qualification_id', v_qual.id,
        'registration_source', 'freeroll_podium_autoseat',
        'tier_label', v_qual.tier_label,
        'starting_chips', v_starting,
        'bonus_chips', v_bonus
      ),
      NULL, NULL, NULL);
    IF v_adopted IS NOT NULL THEN
      SELECT id, table_number, seat_number
      INTO v_entry_id, v_existing_table, v_existing_seat
      FROM public.commander_tournament_entries
      WHERE id = (v_adopted->>'entry_id')::uuid;
      IF (v_adopted->>'in_play')::boolean AND v_existing_table IS NOT NULL AND v_existing_seat IS NOT NULL THEN
        UPDATE public.commander_freeroll_qualifications
        SET seeded_entry_id = v_entry_id,
            seat_draw_table = v_existing_table,
            seat_draw_seat = v_existing_seat,
            updated_at = NOW()
        WHERE id = v_qual.id;
        RETURN jsonb_build_object(
          'status', 'already_seated',
          'entry_id', v_entry_id,
          'table_number', v_existing_table,
          'seat_number', v_existing_seat,
          'total_chips', v_total
        );
      END IF;
    END IF;
  END IF;

  -- Resolve configured tournament table pool (settings.assigned_tables or active entry tables or balanced 1..N pool).
  IF v_tourney.settings IS NOT NULL AND jsonb_typeof(v_tourney.settings->'assigned_tables') = 'array' THEN
    SELECT ARRAY_AGG(DISTINCT tbl_num ORDER BY tbl_num)
    INTO v_candidate_tables
    FROM (
      SELECT CASE
        WHEN jsonb_typeof(elem) = 'number' THEN (elem #>> '{}')::integer
        WHEN jsonb_typeof(elem) = 'string' AND (elem #>> '{}') ~ '^[0-9]+$' THEN (elem #>> '{}')::integer
        WHEN jsonb_typeof(elem) = 'object' AND (elem->>'table_number') ~ '^[0-9]+$' THEN (elem->>'table_number')::integer
        ELSE NULL
      END AS tbl_num
      FROM jsonb_array_elements(v_tourney.settings->'assigned_tables') elem
    ) parsed
    WHERE tbl_num IS NOT NULL AND tbl_num > 0;
  END IF;

  IF v_candidate_tables IS NULL OR array_length(v_candidate_tables, 1) IS NULL THEN
    SELECT ARRAY_AGG(DISTINCT e.table_number ORDER BY e.table_number)
    INTO v_candidate_tables
    FROM public.commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.table_number IS NOT NULL
      AND e.table_number > 0
      AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled');
  END IF;

  IF v_candidate_tables IS NULL OR array_length(v_candidate_tables, 1) IS NULL THEN
    v_table_count := LEAST(20, GREATEST(2, CEIL(COALESCE(NULLIF(v_tourney.max_entries, 0), 27)::numeric / v_max_seats)::integer));
    SELECT ARRAY_AGG(gs ORDER BY gs)
    INTO v_candidate_tables
    FROM generate_series(1, v_table_count) gs;
  END IF;

  -- Pick the least-occupied active table that still has an open seat.
  SELECT t.tbl
  INTO v_chosen_table
  FROM unnest(v_candidate_tables) AS t(tbl)
  LEFT JOIN public.commander_tournament_entries e
    ON e.tournament_id = p_tournament_id
   AND e.table_number = t.tbl
   AND e.seat_number IS NOT NULL
   AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled')
  GROUP BY t.tbl
  HAVING COUNT(e.id) < v_max_seats
  ORDER BY COUNT(e.id) ASC, t.tbl ASC
  LIMIT 1;

  IF v_chosen_table IS NULL THEN
    RETURN jsonb_build_object('status', 'tables_full');
  END IF;

  -- Pick a balanced available seat on that table (deterministic hash order on qualification id).
  SELECT s.seat_num
  INTO v_chosen_seat
  FROM generate_series(1, v_max_seats) AS s(seat_num)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.table_number = v_chosen_table
      AND e.seat_number = s.seat_num
      AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled')
  )
  ORDER BY md5(v_qual.id::text || '-' || s.seat_num::text) ASC
  LIMIT 1;

  IF v_chosen_seat IS NULL THEN
    RETURN jsonb_build_object('status', 'tables_full');
  END IF;

  IF v_entry_id IS NOT NULL THEN
    UPDATE public.commander_tournament_entries
    SET table_number = v_chosen_table,
        seat_number = v_chosen_seat,
        current_chips = GREATEST(COALESCE(current_chips, 0), v_total),
        status = 'seated'
    WHERE id = v_entry_id;
  ELSE
    INSERT INTO public.commander_tournament_entries (
      tournament_id,
      player_id,
      player_name,
      current_chips,
      status,
      registration_method,
      registered_at,
      addon_taken,
      total_invested,
      table_number,
      seat_number,
      metadata
    ) VALUES (
      p_tournament_id,
      v_qual.player_id,
      COALESCE(NULLIF(BTRIM(v_qual.player_name), ''), 'Freeroll Qualifier'),
      v_total,
      'seated',
      'app',
      NOW(),
      COALESCE(v_qual.dealer_addon_paid, FALSE),
      0,
      v_chosen_table,
      v_chosen_seat,
      jsonb_build_object(
        'freeroll_id', p_freeroll_id,
        'qualification_id', v_qual.id,
        'registration_source', 'freeroll_podium_autoseat',
        'tier_label', v_qual.tier_label,
        'starting_chips', v_starting,
        'bonus_chips', v_bonus
      )
    )
    RETURNING id INTO v_entry_id;
  END IF;

  UPDATE public.commander_freeroll_qualifications
  SET seeded_entry_id = v_entry_id,
      seat_draw_table = v_chosen_table,
      seat_draw_seat = v_chosen_seat,
      updated_at = NOW()
  WHERE id = v_qual.id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'entry_id', v_entry_id,
    'table_number', v_chosen_table,
    'seat_number', v_chosen_seat,
    'total_chips', v_total
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_freeroll_seed_entry(integer, uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_seed_entry(integer, uuid, uuid, uuid, integer) TO service_role;
REVOKE ALL ON FUNCTION public.commander_freeroll_seed_batch(integer, uuid, uuid, uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_seed_batch(integer, uuid, uuid, uuid[], integer) TO service_role;
REVOKE ALL ON FUNCTION public.commander_freeroll_podium_autoseat(integer, uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_podium_autoseat(integer, uuid, uuid, uuid, integer, integer) TO service_role;

-- The rule now covers seeded entries. Fails closed: a duplicate live pair
-- raises 23505 and the transaction leaves nothing behind.
DROP INDEX IF EXISTS public.uq_commander_entries_live_player;
DROP INDEX IF EXISTS public.uq_commander_entries_live_member;

CREATE UNIQUE INDEX uq_commander_entries_live_player
  ON public.commander_tournament_entries (tournament_id, player_id)
  WHERE player_id IS NOT NULL
    AND status IN ('registered', 'seated', 'active', 'bagged', 'alternate');

CREATE UNIQUE INDEX uq_commander_entries_live_member
  ON public.commander_tournament_entries (tournament_id, (metadata->>'member_id'))
  WHERE player_id IS NULL
    AND metadata->>'member_id' IS NOT NULL
    AND metadata->>'member_id' <> ''
    AND status IN ('registered', 'seated', 'active', 'bagged', 'alternate');

COMMENT ON INDEX public.uq_commander_entries_live_player
  IS 'One live entry per linked player per tournament, seeded entries included (seeding adopts the existing entry).';
COMMENT ON INDEX public.uq_commander_entries_live_member
  IS 'One live entry per member card per tournament, for entries with no linked player, seeded entries included.';

COMMIT;
