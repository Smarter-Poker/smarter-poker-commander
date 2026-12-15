import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveVenueClaim } from '../../pages/api/create-subscription';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeMockSb({ venues = [], subs = [], staff = [] }) {
  return {
    from(table) {
      const filters = {};
      const chain = {
        select() { return chain; },
        eq(col, val) { filters[col] = val; return chain; },
        limit() { return chain; },
        then(resolve) {
          if (table === 'poker_venues') {
            const matched = venues.filter((v) =>
              Object.entries(filters).every(([k, val]) => String(v[k]) === String(val))
            );
            return resolve({ data: matched, error: null });
          }
          if (table === 'commander_subscriptions') return resolve({ data: subs, error: null });
          if (table === 'commander_staff') return resolve({ data: staff, error: null });
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
}

describe('Club Commander <-> Poker Near Me Claim & Sync Bridge Laws', () => {
  it('resolveVenueClaim accepts explicit venueId for unclaimed PNM listings and blocks hijacking of claimed rooms', async () => {
    const sbUnclaimed = makeMockSb({
      venues: [{ id: 1828, name: 'Lodge Card Club', address: '100 Main St', claimed_by: null, is_claimed: false }],
    });
    const resUnclaimed = await resolveVenueClaim(sbUnclaimed, {
      name: 'Different Draft Name',
      address: null,
      callerId: 'user-1',
      venueId: 1828,
    });
    expect(resUnclaimed.venue?.id).toBe(1828);
    expect(resUnclaimed.owned).toBe(false);

    const sbClaimedOther = makeMockSb({
      venues: [{ id: 1828, name: 'Lodge Card Club', address: '100 Main St', claimed_by: 'owner-other', is_claimed: true }],
    });
    const resHijack = await resolveVenueClaim(sbClaimedOther, {
      name: 'Lodge Card Club',
      address: '100 Main St',
      callerId: 'user-attacker',
      venueId: 1828,
    });
    expect(resHijack.refuse?.status).toBe(409);
    expect(resHijack.refuse?.body?.code).toBe('VENUE_ALREADY_CLAIMED');

    const resSameOwner = await resolveVenueClaim(sbClaimedOther, {
      name: 'Lodge Card Club',
      address: '100 Main St',
      callerId: 'owner-other',
      venueId: 1828,
    });
    expect(resSameOwner.venue?.id).toBe(1828);
    expect(resSameOwner.owned).toBe(true);
  });

  it('wires ?venue_id= handoff in register.js, social_pages sync in home-games/groups/[id].js, PNM/calendar QR modes, and distribution health counts', () => {
    const registerSrc = read('pages/commander/register.js');
    const homeGroupApiSrc = read('pages/api/home-games/groups/[id].js');
    const distHealthSrc = read('pages/api/distribution/health.js');
    const qrSrc = read('pages/commander/qr-code.js');
    const settingsMoreSrc = read('src/components/commander/settings/SettingsMorePanel.jsx');

    expect(registerSrc).toContain('router.query.venue_id');
    expect(registerSrc).toContain('venue_id: linkedVenueId || queryVenueId || null');
    expect(homeGroupApiSrc).toContain("from('social_pages')");
    expect(homeGroupApiSrc).toContain('is_public: !updated.is_private');
    expect(distHealthSrc).toContain('tournaments_broadcast_count');
    expect(distHealthSrc).toContain('active_promotions_count');
    expect(distHealthSrc).toContain('calendar_feed_url');
    expect(qrSrc).toContain("id: 'pnm_listing'");
    expect(qrSrc).toContain("id: 'calendar_feed'");
    expect(settingsMoreSrc).toContain('DistributionHealthCard');
    expect(settingsMoreSrc).toContain('/commander/qr-code');
  });
});
