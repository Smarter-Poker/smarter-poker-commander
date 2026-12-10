-- Owner-requested Commander contexts. Venue 1996 retains its roster and history.
-- Both new contexts use the same non-billed owner setup as the source account.
DO $provision$
DECLARE
  midway public.commander_home_groups%ROWTYPE;
  club public.poker_venues%ROWTYPE;
  entitlement public.commander_subscriptions%ROWTYPE;
  room public.poker_venues%ROWTYPE;
  context record;
BEGIN
  SELECT * INTO midway FROM public.commander_home_groups
    WHERE id = '046469d3-480b-42cd-8b35-c8c67db19ccb' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO STRICT club FROM public.poker_venues
    WHERE id = 1996 AND name = 'Club Jaqk' AND claimed_by = midway.owner_id FOR UPDATE;
  SELECT * INTO STRICT entitlement FROM public.commander_subscriptions
    WHERE venue_id = club.id AND owner_id = midway.owner_id AND status = 'active'
      AND monthly_price = 0 AND stripe_subscription_id IS NULL;
  FOR context IN SELECT * FROM (VALUES
    (midway.name, 'home_game', 'home_group', midway.id, 'midway-home-game-commander', midway.city, midway.state),
    ('The Felt Society', 'club', 'poker_club', NULL::uuid, 'felt-society-commander-test', club.city, club.state)
  ) AS configs(name, tier, venue_type, group_id, slug, city, state)
  LOOP
    SELECT * INTO room FROM public.poker_venues WHERE slug = context.slug
      OR (context.group_id IS NOT NULL AND home_group_id = context.group_id) FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.poker_venues
        (name, city, state, venue_type, home_group_id, slug, source, is_suppressed, is_active,
         is_claimed, claimed_by, claimed_at, commander_enabled, commander_tier, commander_activated_at)
      VALUES (context.name, context.city, context.state, context.venue_type, context.group_id,
        context.slug, 'commander_owner_test', true, true, true, midway.owner_id, now(), true, context.tier, now())
      RETURNING * INTO room;
    ELSIF room.claimed_by IS DISTINCT FROM midway.owner_id OR room.slug IS DISTINCT FROM context.slug
      OR room.home_group_id IS DISTINCT FROM context.group_id OR room.commander_tier IS DISTINCT FROM context.tier THEN
      RAISE EXCEPTION 'Commander context already belongs to another configuration: %', context.slug;
    END IF;
    IF EXISTS (SELECT FROM public.commander_subscriptions WHERE venue_id = room.id) THEN
      IF NOT EXISTS (SELECT FROM public.commander_subscriptions WHERE venue_id = room.id
        AND owner_id = midway.owner_id AND tier = context.tier AND status = 'active') THEN
        RAISE EXCEPTION 'Conflicting subscription at venue %', room.id;
      END IF;
    ELSE
      INSERT INTO public.commander_subscriptions
        (venue_id, owner_id, tier, status, monthly_price, billing_email, billing_name)
      VALUES (room.id, midway.owner_id, context.tier, 'active', 0, entitlement.billing_email, entitlement.billing_name);
    END IF;
    IF NOT EXISTS (SELECT FROM public.commander_staff WHERE venue_id = room.id
      AND user_id = midway.owner_id AND linked_user_id = midway.owner_id AND role = 'owner' AND is_active) THEN
      INSERT INTO public.commander_staff
        (venue_id, user_id, linked_user_id, role, display_name, permissions, is_active)
      VALUES (room.id, midway.owner_id, midway.owner_id, 'owner', entitlement.billing_name, '{}', true);
    END IF;
  END LOOP;
END;
$provision$;
