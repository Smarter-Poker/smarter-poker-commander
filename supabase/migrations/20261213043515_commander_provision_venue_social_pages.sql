-- Provision and link official Smarter.Poker social_pages rows for all 4 real
-- Commander venues (1996 Club JAQK, 3485 DANIEL BEKAVAC, 3709 The Midway Club,
-- 3710 The Felt Society), leaving synthetic sandbox 3711 unlinked.
-- Idempotent and safe in clean-room CI databases where live venue rows are absent.

DO $$
DECLARE
  v_page_id uuid;
  v_owner_id uuid;
BEGIN
  IF to_regclass('public.poker_venues') IS NULL OR to_regclass('public.social_pages') IS NULL THEN
    RETURN;
  END IF;

  -- 1. Venue 3709 (The Midway Club): link existing official social page (the-midway-club)
  IF EXISTS (SELECT 1 FROM public.poker_venues WHERE id = 3709) THEN
    SELECT id INTO v_page_id
    FROM public.social_pages
    WHERE id = '5f13e9c1-703d-4961-a3ac-59406a96c297'::uuid OR slug = 'the-midway-club'
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_page_id IS NOT NULL THEN
      UPDATE public.social_pages
      SET linked_venue_id = '3709',
          location_city = COALESCE(NULLIF(location_city, ''), 'Oak Lawn'),
          location_state = COALESCE(NULLIF(location_state, ''), 'IL'),
          updated_at = now()
      WHERE id = v_page_id
        AND (linked_venue_id IS NULL OR linked_venue_id = '3709');

      UPDATE public.poker_venues
      SET social_hub_page_id = v_page_id::text,
          social_hub_page_url = '/hub/social-pages/the-midway-club',
          slug = COALESCE(NULLIF(slug, ''), 'the-midway-club')
      WHERE id = 3709;
    END IF;
  END IF;

  -- 2. Venue 3710 (The Felt Society): link existing official social page (the-felt-society)
  IF EXISTS (SELECT 1 FROM public.poker_venues WHERE id = 3710) THEN
    SELECT id INTO v_page_id
    FROM public.social_pages
    WHERE id = '1170f414-0c80-43ea-bf06-ce3ec3680b81'::uuid OR slug = 'the-felt-society'
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_page_id IS NOT NULL THEN
      UPDATE public.social_pages
      SET linked_venue_id = '3710',
          location_city = COALESCE(NULLIF(location_city, ''), 'Louisville'),
          location_state = COALESCE(NULLIF(location_state, ''), 'KY'),
          updated_at = now()
      WHERE id = v_page_id;

      UPDATE public.poker_venues
      SET social_hub_page_id = v_page_id::text,
          social_hub_page_url = '/hub/social-pages/the-felt-society',
          slug = COALESCE(NULLIF(slug, ''), 'the-felt-society')
      WHERE id = 3710;
    END IF;
  END IF;

  -- 3. Venue 1996 (Club JAQK): provision dedicated official venue social page (club-jaqk)
  IF EXISTS (SELECT 1 FROM public.poker_venues WHERE id = 1996) THEN
    SELECT id INTO v_page_id
    FROM public.social_pages
    WHERE slug = 'club-jaqk' OR (linked_venue_id = '1996' AND id <> '1170f414-0c80-43ea-bf06-ce3ec3680b81'::uuid)
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_page_id IS NULL THEN
      SELECT id INTO v_owner_id
      FROM public.profiles
      WHERE id = '9b027798-9532-403f-a5c1-15554ce2959c'::uuid
      LIMIT 1;

      INSERT INTO public.social_pages (
        owner_id,
        name,
        slug,
        description,
        category,
        page_type,
        is_public,
        linked_venue_id,
        linked_entity_type,
        linked_entity_id,
        location_city,
        location_state,
        location_country,
        phone,
        metadata
      )
      SELECT
        v_owner_id,
        COALESCE(NULLIF(v.name, ''), 'Club JAQK'),
        'club-jaqk',
        COALESCE(NULLIF(v.about, ''), 'Official Live Poker Room Page For Club JAQK.'),
        'poker_room',
        'venue',
        true,
        '1996',
        'poker_venue',
        '1996',
        COALESCE(NULLIF(v.city, ''), 'Louisville'),
        COALESCE(NULLIF(v.state, ''), 'KY'),
        COALESCE(NULLIF(v.country, ''), 'US'),
        v.phone,
        jsonb_build_object('provisioned_by', 'commander_venue_social_page_migration', 'venue_id', 1996)
      FROM public.poker_venues v
      WHERE v.id = 1996
      ON CONFLICT (slug) DO NOTHING
      RETURNING id INTO v_page_id;

      IF v_page_id IS NULL THEN
        SELECT id INTO v_page_id FROM public.social_pages WHERE slug = 'club-jaqk' LIMIT 1;
      END IF;
    END IF;

    IF v_page_id IS NOT NULL THEN
      UPDATE public.poker_venues
      SET social_hub_page_id = v_page_id::text,
          social_hub_page_url = '/hub/social-pages/club-jaqk',
          slug = COALESCE(NULLIF(slug, ''), 'club-jaqk')
      WHERE id = 1996;
    END IF;
  END IF;

  -- 4. Venue 3485 (DANIEL BEKAVAC): provision dedicated official venue social page (daniel-bekavac-club)
  IF EXISTS (SELECT 1 FROM public.poker_venues WHERE id = 3485) THEN
    SELECT id INTO v_page_id
    FROM public.social_pages
    WHERE slug = 'daniel-bekavac-club' OR linked_venue_id = '3485'
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_page_id IS NULL THEN
      SELECT id INTO v_owner_id
      FROM public.profiles
      WHERE id = 'a4b48dc5-f193-487f-ba3e-fc30fae8b4cd'::uuid
      LIMIT 1;

      INSERT INTO public.social_pages (
        owner_id,
        name,
        slug,
        description,
        category,
        page_type,
        is_public,
        linked_venue_id,
        linked_entity_type,
        linked_entity_id,
        location_city,
        location_state,
        location_country,
        phone,
        metadata
      )
      SELECT
        v_owner_id,
        COALESCE(NULLIF(v.name, ''), 'DANIEL BEKAVAC'),
        'daniel-bekavac-club',
        COALESCE(NULLIF(v.about, ''), 'Official Live Poker Room Page For DANIEL BEKAVAC.'),
        'poker_room',
        'venue',
        true,
        '3485',
        'poker_venue',
        '3485',
        COALESCE(NULLIF(v.city, ''), 'Oak Lawn'),
        COALESCE(NULLIF(v.state, ''), 'IL'),
        COALESCE(NULLIF(v.country, ''), 'US'),
        v.phone,
        jsonb_build_object('provisioned_by', 'commander_venue_social_page_migration', 'venue_id', 3485)
      FROM public.poker_venues v
      WHERE v.id = 3485
      ON CONFLICT (slug) DO NOTHING
      RETURNING id INTO v_page_id;

      IF v_page_id IS NULL THEN
        SELECT id INTO v_page_id FROM public.social_pages WHERE slug = 'daniel-bekavac-club' LIMIT 1;
      END IF;
    END IF;

    IF v_page_id IS NOT NULL THEN
      UPDATE public.poker_venues
      SET social_hub_page_id = v_page_id::text,
          social_hub_page_url = '/hub/social-pages/daniel-bekavac-club',
          slug = COALESCE(NULLIF(slug, ''), 'daniel-bekavac-club')
      WHERE id = 3485;
    END IF;
  END IF;
END
$$;
