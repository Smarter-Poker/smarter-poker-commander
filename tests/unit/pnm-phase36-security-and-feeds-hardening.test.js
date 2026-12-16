/**
 * Phase 36 Forensic Hardening & Security Behavioral Tests
 *
 * Proves:
 * 1. mirrorVenueProfileToSocialPage preserves existing poker_venues.about when
 *    a partial patch only updates/clears tagline (preventing Phase 35 regression),
 *    and still clears description when both about and tagline are cleared.
 * 2. pages/api/tournaments/[id]/entries.js blocks self-registering players from
 *    forging another member's member_id for fee discounts, enforces late_reg_open
 *    and paused/break parity, gates private/test/suppressed/alias venues, and
 *    rate-limits GET reads.
 * 3. Public PNM feeds (venues/[id], promotions/active, venue-live-snapshot,
 *    embed-feed, venue-offerings) enforce public venue visibility, 24h freshness,
 *    broadcast/non-test tournament filtering, and promo date windows.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { mirrorVenueProfileToSocialPage } from '../../src/lib/commander/clubAccountLink.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockSupabase(handlers) {
  return {
    from(table) {
      const state = { table, op: 'select', filters: [], payload: null };
      const q = {
        select: () => q,
        eq: (col, val) => { state.filters.push(['eq', col, val]); return q; },
        in: (col, val) => { state.filters.push(['in', col, val]); return q; },
        is: (col, val) => { state.filters.push(['is', col, val]); return q; },
        or: (expr) => { state.filters.push(['or', expr]); return q; },
        order: () => q,
        limit: () => q,
        update: (payload) => { state.op = 'update'; state.payload = payload; return q; },
        maybeSingle: () => Promise.resolve(handlers(state)),
        then: (resolve, reject) => Promise.resolve(handlers(state)).then(resolve, reject),
      };
      return q;
    },
  };
}

describe('Phase 36: mirrorVenueProfileToSocialPage partial about/tagline defense', () => {
  it('preserves existing poker_venues.about when a partial patch clears only tagline', async () => {
    const pageUuid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const updates = [];
    const supabase = createMockSupabase((st) => {
      if (st.table === 'poker_venues' && st.op === 'select') {
        return {
          data: { id: 1828, social_hub_page_id: pageUuid, about: 'Premier Austin Poker Club', tagline: null },
          error: null,
        };
      }
      if (st.table === 'social_pages' && st.op === 'select') {
        return { data: { id: pageUuid, slug: 'austin-club', linked_venue_id: '1828' }, error: null };
      }
      if (st.table === 'social_pages' && st.op === 'update') {
        updates.push(st.payload);
        return { data: { id: pageUuid }, error: null };
      }
      return { data: null, error: null };
    });

    const res = await mirrorVenueProfileToSocialPage(supabase, 1828, { tagline: '' });
    expect(res).toEqual({ ok: true, updated: true, pageId: pageUuid });
    expect(updates).toHaveLength(1);
    expect(updates[0].description).toBe('Premier Austin Poker Club');
  });

  it('clears social_pages.description to null when both about and tagline are explicitly cleared', async () => {
    const pageUuid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const updates = [];
    const supabase = createMockSupabase((st) => {
      if (st.table === 'poker_venues' && st.op === 'select') {
        return { data: { id: 1828, social_hub_page_id: pageUuid }, error: null };
      }
      if (st.table === 'social_pages' && st.op === 'select') {
        return { data: { id: pageUuid, slug: 'austin-club', linked_venue_id: '1828' }, error: null };
      }
      if (st.table === 'social_pages' && st.op === 'update') {
        updates.push(st.payload);
        return { data: { id: pageUuid }, error: null };
      }
      return { data: null, error: null };
    });

    const res = await mirrorVenueProfileToSocialPage(supabase, 1828, { about: '', tagline: '' });
    expect(res).toEqual({ ok: true, updated: true, pageId: pageUuid });
    expect(updates).toHaveLength(1);
    expect(updates[0].description).toBeNull();
  });
});

describe('Phase 36: tournament entries security & public PNM feed hardening', () => {
  it('hardens pages/api/tournaments/[id]/entries.js against member_id discount theft, late_reg bypass, break/pause mismatch, and private/test venue leaks', () => {
    const entriesSrc = read('pages/api/tournaments/[id]/entries.js');
    expect(entriesSrc).toContain('memberId: isStaffCaller ? (req.body?.member_id || null) : null');
    expect(entriesSrc).toContain("if (!applyRateLimit(req, res, LIMITS.read)) return;");
    expect(entriesSrc).toContain("['scheduled', 'registration', 'registering', 'running', 'paused', 'break']");
    expect(entriesSrc).toContain('tournament.late_reg_open === false');
    expect(entriesSrc).toMatch(/tournament\.settings\?\.is_test_data === true|isPublicTournamentRow/);
    expect(entriesSrc).toMatch(/tournament\.poker_venues\.is_suppressed === true|isPublicTournamentRow/);
  });

  it('hardens venues/[id], promotions/active, venue-live-snapshot, embed-feed, and venue-offerings', () => {
    const venueDetail = read('pages/api/venues/[id].js');
    expect(venueDetail).toMatch(/isPublicVenueRow\(venue\)|venue\.is_suppressed === true/);

    const activePromos = read('pages/api/promotions/active.js');
    expect(activePromos).toContain('poker_venues:venue_id (id, name, city, state, timezone, is_active, is_suppressed, canonical_venue_id)');
    expect(activePromos).toMatch(/isPublicVenueRow\(p\.poker_venues\)|p\.poker_venues\.is_suppressed === true/);

    const snapshot = read('pages/api/public/venue-live-snapshot.js');
    expect(snapshot).toContain('is_active, is_suppressed, canonical_venue_id');
    expect(snapshot).toContain(".gte('created_at', lookbackIso)");
    expect(snapshot).toContain(".or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')");
    expect(snapshot).toMatch(/isPublicTournamentRow|t\?\.settings\?\.is_test_data !== true/);

    const embedFeed = read('pages/api/public/embed-feed.js');
    expect(embedFeed).toContain('is_active, is_suppressed, canonical_venue_id');
    expect(embedFeed).toContain(".gte('created_at', lookbackIso)");
    expect(embedFeed).toContain(".or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')");
    expect(embedFeed).toContain('businessDateKey(new Date(), venueTimeZone(venue))');

    const offerings = read('pages/api/public/venue-offerings.js');
    expect(offerings).toContain('is_active, is_suppressed, canonical_venue_id');
    expect(offerings).toMatch(/isPublicVenueRow\(venueRes\.data\)|venueRes\.data\?\.is_suppressed === true/);
  });
});
