-- @live-proof: EXISTS (SELECT 1 FROM public.commander_venue_settings s JOIN public.poker_venues v ON v.id=s.venue_id WHERE lower(trim(v.name))='club jaqk' AND s.club_logo_url='https://commander.smarter.poker/images/commander/kiosk/club-jaqk.webp')
-- Owner supplied Club JAQK's official mark to replace the previous spade.
-- Apply only after the new public asset is available from Commander.
BEGIN;
UPDATE public.commander_venue_settings AS s
SET club_logo_url = 'https://commander.smarter.poker/images/commander/kiosk/club-jaqk.webp'
FROM public.poker_venues AS v
WHERE s.venue_id = v.id AND lower(trim(v.name)) = 'club jaqk';
COMMIT;
