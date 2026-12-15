CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO service_role;
CREATE TABLE public.commander_tournaments(
  id uuid PRIMARY KEY, name text, tournament_type text, paying_places int, current_entries int,
  current_level int, current_day int, payout_structure jsonb, settings jsonb, updated_at timestamptz);
CREATE TABLE public.commander_tournament_entries(
  id uuid PRIMARY KEY, tournament_id uuid, status text, current_chips int, seat_number int,
  table_number int, player_name text, metadata jsonb, reentry_of uuid, payout_amount numeric, paid_at timestamptz,
  payout_status text, eliminated_by uuid, eliminated_at timestamptz, finish_position int,
  bounties_collected int, bounty_winnings numeric);
CREATE TABLE public.commander_cash_transactions(tournament_id uuid,type text,idempotency_key text,voided_at timestamptz);
GRANT ALL ON public.commander_cash_transactions,public.commander_tournaments,public.commander_tournament_entries TO service_role;
CREATE FUNCTION public.ticket(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(i::text)::uuid $$;
INSERT INTO commander_tournaments(id,name,tournament_type,paying_places,current_entries,current_level,current_day,settings)
VALUES(ticket(0),'Test','mystery_bounty',5,6,10,1,
  '{"mystery_bounty_activation_mode":"itm","mystery_bounty_envelopes":[{"amount":5000,"count":1},{"amount":1000,"count":1},{"amount":250,"count":1}]}');
INSERT INTO commander_tournament_entries(id,tournament_id,status,table_number,seat_number,player_name)
  SELECT ticket(i),ticket(0),'seated',CASE WHEN i=6 THEN 9 ELSE 4 END,i,'Test '||i FROM generate_series(1,6) i;
