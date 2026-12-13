-- Avoid World Hub next.config.js permanent 308 redirect on /hub/social-pages/club-jaqk
-- (which preserves legacy backlinks to /hub/social-pages/the-felt-society) so Club JAQK
-- (venue 1996) resolves directly to its own official social page at /hub/social-pages/club-jaqk-louisville.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.social_pages
    WHERE linked_venue_id = '1996'
      AND lower(slug) IN ('club-jaqk', 'clubjaqk')
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.social_pages
    WHERE lower(slug) = 'club-jaqk-louisville'
  ) THEN
    UPDATE public.social_pages
    SET slug = 'club-jaqk-louisville',
        updated_at = NOW()
    WHERE linked_venue_id = '1996'
      AND lower(slug) IN ('club-jaqk', 'clubjaqk');
  END IF;
END $$;
