-- Sync poker_venues.social_hub_page_url to canonical /hub/home-games/<slug>
-- for Commander venues linked to home_game social_pages (e.g. The Midway Club, venue 3709).
DO $$
BEGIN
  IF to_regclass('public.poker_venues') IS NULL OR to_regclass('public.social_pages') IS NULL THEN
    RETURN;
  END IF;

  SET LOCAL lock_timeout = '2s';

  UPDATE public.poker_venues pv
  SET social_hub_page_url = '/hub/home-games/' || sp.slug
  FROM public.social_pages sp
  WHERE pv.social_hub_page_id = sp.id::text
    AND sp.page_type = 'home_game'
    AND sp.slug IS NOT NULL
    AND sp.slug <> ''
    AND pv.social_hub_page_url IS DISTINCT FROM '/hub/home-games/' || sp.slug;
END $$;
