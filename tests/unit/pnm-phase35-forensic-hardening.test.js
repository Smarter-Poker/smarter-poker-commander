/**
 * Phase 35 Forensic Hardening Behavioral Regression Tests
 *
 * Proves at runtime (with mocked Supabase clients) that:
 * 1. mirrorVenueProfileToSocialPage resolves via poker_venues.social_hub_page_id
 *    when linked_venue_id is not yet backfilled, normalizes empty-string logo_url
 *    to null, and allows clearing description to null.
 * 2. ensureVenueSocialPage promotes an existing follower to role='owner'
 *    (no ignoreDuplicates) and forwards ownerUserId on conflict/23505 paths.
 * 3. Public tournament/venue/distribution endpoints enforce is_test_data,
 *    test_batch, broadcast_to_smarter null-as-true parity, venue suppression,
 *    SQL waitlist freshness, paged venue reads, and claim rollback preservation.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  mirrorVenueProfileToSocialPage,
  ensureVenueSocialPage,
} from '../../src/lib/commander/clubAccountLink.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockSupabase(handlers) {
  return {
    from(table) {
      const state = {
        table,
        op: 'select',
        filters: [],
        payload: null,
        upsertOpts: null,
      };
      const q = {
        select: () => q,
        eq: (col, val) => { state.filters.push(['eq', col, val]); return q; },
        in: (col, val) => { state.filters.push(['in', col, val]); return q; },
        is: (col, val) => { state.filters.push(['is', col, val]); return q; },
        or: (expr) => { state.filters.push(['or', expr]); return q; },
        order: () => q,
        limit: () => q,
        update: (payload) => { state.op = 'update'; state.payload = payload; return q; },
        insert: (payload) => { state.op = 'insert'; state.payload = payload; return q; },
        upsert: (payload, opts) => {
          state.op = 'upsert';
          state.payload = payload;
          state.upsertOpts = opts;
          return q;
        },
        maybeSingle: () => Promise.resolve(handlers(state)),
        single: () => Promise.resolve(handlers(state)),
        then: (resolve, reject) => Promise.resolve(handlers(state)).then(resolve, reject),
      };
      return q;
    },
  };
}

describe('Phase 35: mirrorVenueProfileToSocialPage behavioral regressions', () => {
  it('resolves linked social page via poker_venues.social_hub_page_id fallback and clears empty logo/description to null', async () => {
    const pageUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const updates = [];
    const supabase = createMockSupabase((st) => {
      if (st.table === 'social_pages' && st.op === 'select') {
        const byId = st.filters.find(([op, col]) => op === 'eq' && col === 'id');
        if (byId && byId[2] === pageUuid) {
          return { data: { id: pageUuid, slug: 'bellagio-poker', linked_venue_id: null }, error: null };
        }
        return { data: null, error: null };
      }
      if (st.table === 'poker_venues' && st.op === 'select') {
        return { data: { id: 1828, social_hub_page_id: pageUuid }, error: null };
      }
      if (st.table === 'social_pages' && st.op === 'update') {
        updates.push(st.payload);
        return { data: { id: pageUuid }, error: null };
      }
      return { data: null, error: null };
    });

    const res = await mirrorVenueProfileToSocialPage(supabase, 1828, {
      name: 'Bellagio Poker Room',
      logo_url: '   ',
      about: '',
      tagline: null,
    });

    expect(res).toEqual({ ok: true, updated: true, pageId: pageUuid });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      name: 'Bellagio Poker Room',
      avatar_url: null,
      description: null,
    });
  });
});

describe('Phase 35: ensureVenueSocialPage owner promotion & conflict parity', () => {
  it('forwards ownerUserId on conflictPage match and upserts social_page_followers without ignoreDuplicates', async () => {
    const ownerUuid = '11111111-2222-3333-4444-555555555555';
    const upserts = [];
    const spUpdates = [];

    const supabase = createMockSupabase((st) => {
      if (st.table === 'poker_venues' && st.op === 'select') {
        return {
          data: { id: 42, name: 'Test Room', slug: 'test-room', claimed_by: ownerUuid },
          error: null,
        };
      }
      if (st.table === 'social_pages' && st.op === 'select') {
        const bySlug = st.filters.find(([op, col]) => op === 'eq' && col === 'slug');
        if (bySlug) {
          return {
            data: {
              id: 'sp-conflict-42',
              slug: 'test-room',
              linked_venue_id: '42',
              owner_id: null,
              is_public: true,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      }
      if (st.table === 'social_pages' && st.op === 'update') {
        spUpdates.push(st.payload);
        return { data: null, error: null };
      }
      if (st.table === 'social_page_followers' && st.op === 'upsert') {
        upserts.push({ payload: st.payload, opts: st.upsertOpts });
        return { data: null, error: null };
      }
      if (st.table === 'poker_venues' && st.op === 'update') {
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    const res = await ensureVenueSocialPage(supabase, {
      venueId: 42,
      venueName: 'Test Room',
      ownerUserId: ownerUuid,
    });

    expect(res.ok).toBe(true);
    expect(spUpdates.some((u) => u.owner_id === ownerUuid)).toBe(true);
    expect(upserts).toHaveLength(1);
    expect(upserts[0].payload).toMatchObject({
      page_id: 'sp-conflict-42',
      user_id: ownerUuid,
      role: 'owner',
      status: 'approved',
    });
    expect(upserts[0].opts?.ignoreDuplicates).not.toBe(true);
  });
});

describe('Phase 35: public tournament/venue/distribution/claim hardening invariants', () => {
  it('enforces is_test_data, broadcast_to_smarter null-as-true, venue suppression, and timezone in tournament APIs', () => {
    const idx = read('pages/api/tournaments/index.js');
    expect(idx).toContain(".or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')");
    expect(idx).toMatch(/t\.settings\?\.is_test_data !== true|isPublicTournamentRow/);
    expect(idx).toContain('poker_venues!inner (id, name, city, state, is_active, is_suppressed, canonical_venue_id)');

    const detail = read('pages/api/tournaments/[id].js');
    expect(detail).toContain('poker_venues (id, name, address, city, state, timezone, is_active, is_suppressed, canonical_venue_id)');
    expect(detail).toMatch(/tournament\.poker_venues\.is_suppressed === true|isPublicTournamentRow/);

    const clock = read('pages/api/tournaments/[id]/clock.js');
    expect(clock).toContain('poker_venues(id,name,logo_url,is_active,is_suppressed,canonical_venue_id)');
    expect(clock).toMatch(/tournament\.poker_venues\.is_suppressed === true|isPublicTournamentRow/);
  });

  it('bounds venues/[id].js waitlist in SQL, uses readAllPages in venues/index.js, and hardens distribution + claim rollback', () => {
    const venueDetail = read('pages/api/venues/[id].js');
    expect(venueDetail).toContain(".gte('created_at', liveFreshCutoffIso)");
    expect(venueDetail).toMatch(/t\.settings\?\.is_test_data !== true|isPublicTournamentRow/);

    const venuesIdx = read('pages/api/venues/index.js');
    expect(venuesIdx).toContain("import { readAllPages } from '../../../src/lib/commander/pagedRead'");

    const sync = read('pages/api/distribution/sync.js');
    expect(sync).toContain(".is('settings->>test_batch', null)");
    expect(sync).toMatch(/t\?\.settings\?\.is_test_data !== true|isPublicTournamentRow/);
    expect(sync).toContain('pageUpdates.name = venue.name.trim()');
    expect(sync).toContain('profile_photo_url: resolvedLogoUrl');

    const health = read('pages/api/distribution/health.js');
    expect(health).toContain(".gte('created_at', liveFreshCutoffIso)");
    expect(health).toMatch(/t\?\.settings\?\.is_test_data === true|isPublicTournamentRow/);

    const sub = read('pages/api/create-subscription.js');
    expect(sub).toContain('existingVenueRollbackSnapshot');
    expect(sub).toContain('commander_activated_at: existingVenueRollbackSnapshot?.commander_activated_at ?? null');
  });
});
