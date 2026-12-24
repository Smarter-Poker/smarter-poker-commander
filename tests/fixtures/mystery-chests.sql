CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO service_role;
CREATE TABLE public.poker_venues(id int PRIMARY KEY, name text);
CREATE TABLE public.commander_venue_settings(venue_id bigint PRIMARY KEY, club_logo_url text);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, display_name text);
CREATE TABLE public.commander_tournaments(
  id uuid PRIMARY KEY, venue_id int REFERENCES public.poker_venues(id), name text, tournament_type text, paying_places int, current_entries int,
  current_level int, current_day int, payout_structure jsonb, settings jsonb, updated_at timestamptz);
CREATE TABLE public.commander_tournament_entries(
  id uuid PRIMARY KEY, tournament_id uuid, status text, current_chips int, seat_number int,
  table_number int, player_name text, player_id uuid, metadata jsonb, reentry_of uuid, payout_amount numeric, paid_at timestamptz,
  payout_status text, eliminated_by uuid, eliminated_at timestamptz, finish_position int,
  bounties_collected int, bounty_winnings numeric);
CREATE TABLE public.commander_cash_transactions(tournament_id uuid,type text,idempotency_key text,voided_at timestamptz);
CREATE TABLE public.commander_print_jobs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id int NOT NULL REFERENCES public.poker_venues(id),
  tournament_id uuid REFERENCES public.commander_tournaments(id), table_number int, title text, source text,
  job_type text NOT NULL CHECK(job_type IN ('seat_change','table_break','buyin','rebuy','addon','payout','chip_race','custom')),
  status text NOT NULL CHECK(status IN ('queued','printing','printed','voided')),
  receipt_count integer NOT NULL, payload jsonb NOT NULL);
GRANT SELECT ON public.poker_venues,public.commander_venue_settings TO service_role;
GRANT SELECT,INSERT ON public.commander_print_jobs TO service_role;
GRANT ALL ON public.commander_cash_transactions,public.commander_tournaments,public.commander_tournament_entries TO service_role;
CREATE FUNCTION public.ticket(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(i::text)::uuid $$;
INSERT INTO poker_venues VALUES (12, 'Test Club'), (13, 'Other Club');
INSERT INTO commander_venue_settings VALUES (12, 'https://example.test/logo'), (13, 'https://example.test/other');
INSERT INTO profiles VALUES (ticket(10), E'Test\nWinner');
INSERT INTO commander_tournaments(id,venue_id,name,tournament_type,paying_places,current_entries,current_level,current_day,settings)
VALUES(ticket(0),12,'Test','mystery_bounty',5,6,10,1,
  '{"mystery_bounty_activation_mode":"itm","mystery_bounty_envelopes":[{"amount":5000,"count":1},{"amount":1000,"count":1},{"amount":250,"count":1}]}');
INSERT INTO commander_tournament_entries(id,tournament_id,status,table_number,seat_number,player_name)
  SELECT ticket(i),ticket(0),'seated',CASE WHEN i=6 THEN 9 ELSE 4 END,i,'Test '||i FROM generate_series(1,6) i;
UPDATE commander_tournament_entries SET player_id=ticket(10) WHERE id=ticket(1);
-- Account names can differ and the tournament role need not have access
-- to them. Registration names must be safe for a thermal receipt.
UPDATE commander_tournament_entries SET player_name=E'Test\n2' WHERE id=ticket(2);
