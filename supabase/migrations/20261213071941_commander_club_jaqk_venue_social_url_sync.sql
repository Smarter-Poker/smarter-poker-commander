-- Keep poker_venues.social_hub_page_url in sync with Club JAQK's non-redirected social_pages slug.
UPDATE public.poker_venues pv
SET social_hub_page_url = '/hub/social-pages/' || sp.slug
FROM public.social_pages sp
WHERE pv.id = 1996
  AND pv.social_hub_page_id = sp.id::text
  AND sp.slug = 'club-jaqk-louisville'
  AND pv.social_hub_page_url IS DISTINCT FROM '/hub/social-pages/' || sp.slug;
