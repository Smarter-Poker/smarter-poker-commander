-- @live-proof: NOT EXISTS (SELECT 1 FROM public.commander_cash_transactions t JOIN public.commander_tournament_entries e ON e.id = (regexp_match(t.notes, '\(ID:\s*([0-9a-fA-F-]{36})\)'))[1]::uuid WHERE coalesce(t.notes, '') !~* '\[MEMBER:[0-9a-f-]{36}\]' AND public.commander_member_cash_tag(t.venue_id, e.metadata->>'member_id', e.player_id) <> '')
-- Older cage rows get the member tag where it is certain (2026-12-18).
--
-- Rows written before 20261218024235 by the rebuy, add-on, pre-registration
-- and payout paths carry "(ID: <entry>)" but no [MEMBER:<id>] tag, so they are
-- missing from the member's cage history and Title 31 total. This tags each
-- such row whose entry resolves, through the one rule
-- (commander_member_cash_tag), to exactly one member of the row's own venue.
-- Nothing is guessed from a typed name: a row without an entry link, or whose
-- entry resolves to no member or to several, is left as it is.
--
-- Placement matches the live writers: the tag leads, so readers that anchor on
-- the closing "(ID: <entry>)" are unaffected.
--
-- Reversible: every changed row's previous note is written to the audit log
-- (action member_tag_backfill, changes.notes.old). Idempotent: an already
-- tagged row is never touched again.
BEGIN;
SET LOCAL lock_timeout = '2s';

DO $backfill$
DECLARE
  r record;
  v_tag text;
  v_new text;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT t.id, t.venue_id, t.notes, e.id AS entry_id, e.metadata->>'member_id' AS member_id, e.player_id
      FROM public.commander_cash_transactions t
      JOIN public.commander_tournament_entries e
        ON e.id = (regexp_match(t.notes, '\(ID:\s*([0-9a-fA-F-]{36})\)'))[1]::uuid
     WHERE coalesce(t.notes, '') !~* '\[MEMBER:[0-9a-f-]{36}\]'
     ORDER BY t.created_at, t.id
     FOR UPDATE OF t
  LOOP
    v_tag := public.commander_member_cash_tag(r.venue_id, r.member_id, r.player_id);
    CONTINUE WHEN v_tag = '';
    v_new := left(v_tag || ' ' || r.notes, 500);
    CONTINUE WHEN v_new !~ '\(ID:\s*[0-9a-fA-F-]{36}\)';
    UPDATE public.commander_cash_transactions SET notes = v_new WHERE id = r.id;
    PERFORM public.log_audit_event(
      r.venue_id, NULL, NULL, 'system', 'member_tag_backfill', 'tournament',
      'cash_transaction', r.id::text,
      jsonb_build_object('notes', jsonb_build_object('old', r.notes, 'new', v_new)),
      jsonb_build_object('migration', '20261218034319_commander_cash_member_tag_backfill', 'entry_id', r.entry_id));
    v_count := v_count + 1;
  END LOOP;
  RAISE NOTICE 'member_tag_backfill: % row(s) tagged', v_count;
END
$backfill$;

COMMIT;
