-- The desk paints the stored venue name verbatim. Correct its spelling in place.
UPDATE public.poker_venues
SET name = 'Club JAQK'
WHERE id = 1996 AND name = 'Club Jaqk';
