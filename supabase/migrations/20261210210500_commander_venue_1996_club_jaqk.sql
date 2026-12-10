-- Keep the existing venue identity and all roster and subscription references.
UPDATE public.poker_venues
SET name = 'Club Jaqk'
WHERE id = 1996 AND name = 'The Felt Society';
