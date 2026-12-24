-- Member merge moves tournament entries, incidents and notifications, and
-- refuses when both records hold a live entry in one event (2026-12-18).
-- Runs after rewards-phase6-master-proof.sql in its schema.
CREATE TABLE IF NOT EXISTS public.commander_incidents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid);
CREATE TABLE IF NOT EXISTS public.commander_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid);

DO $$
DECLARE
  v_venue bigint := 901;
  v_staff uuid := '90000000-0000-4000-8000-000000000001';
  v_keep uuid := 'c1000000-0000-4000-8000-000000000001';
  v_dup uuid := 'c1000000-0000-4000-8000-000000000002';
  v_x uuid := 'c1000000-0000-4000-8000-000000000003';
  v_y uuid := 'c1000000-0000-4000-8000-000000000004';
  v_t uuid := 'c2000000-0000-4000-8000-000000000001';
  v_merge jsonb;
  v_refused boolean := false;
BEGIN
  INSERT INTO public.commander_members (id, venue_id, first_name, last_name, member_number) VALUES
    (v_keep, v_venue, 'Kim', 'Keep', 'MM-1'), (v_dup, v_venue, 'Kim', 'Dup', 'MM-2'),
    (v_x, v_venue, 'Xia', 'One', 'MM-3'), (v_y, v_venue, 'Xia', 'Two', 'MM-4');
  INSERT INTO public.commander_tournaments (id, venue_id) VALUES (v_t, v_venue);
  INSERT INTO public.commander_tournament_entries (tournament_id, status, metadata) VALUES
    (v_t, 'registered', jsonb_build_object('member_id', v_dup::text)),
    (v_t, 'seated', jsonb_build_object('member_id', v_x::text)),
    (v_t, 'registered', jsonb_build_object('member_id', v_y::text));
  INSERT INTO public.commander_incidents (venue_id, player_id) VALUES (v_venue, v_dup);
  INSERT INTO public.commander_notifications (venue_id, player_id) VALUES (v_venue, v_dup);

  v_merge := public.commander_merge_duplicate_members(v_venue::int, v_dup, v_keep, v_staff, 'Supervisor', 'Same person, two cards');
  IF NOT EXISTS (SELECT 1 FROM public.commander_tournament_entries WHERE tournament_id = v_t AND metadata->>'member_id' = v_keep::text)
     OR EXISTS (SELECT 1 FROM public.commander_tournament_entries WHERE metadata->>'member_id' = v_dup::text)
     OR (v_merge->'moved'->>'tournament_entries')::int <> 1 THEN
    RAISE EXCEPTION 'tournament entry did not follow the member: %', v_merge;
  END IF;
  IF (SELECT count(*) FROM public.commander_incidents WHERE player_id = v_keep) <> 1
     OR (SELECT count(*) FROM public.commander_notifications WHERE player_id = v_keep) <> 1 THEN
    RAISE EXCEPTION 'incident or notification did not follow the member: %', v_merge;
  END IF;

  BEGIN
    PERFORM public.commander_merge_duplicate_members(v_venue::int, v_y, v_x, v_staff, 'Supervisor', 'Same person, two cards');
  EXCEPTION WHEN unique_violation THEN v_refused := true;
  END;
  IF NOT v_refused OR NOT EXISTS (SELECT 1 FROM public.commander_members WHERE id = v_y) THEN
    RAISE EXCEPTION 'merging two live entries in one event was not refused';
  END IF;
END $$;
