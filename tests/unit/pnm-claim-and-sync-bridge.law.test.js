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
      venues: [{ id: 1828, name: 'Lodge Card Club', address: '100 Main St', claimed_by: null, is_claimed: false, is_active: true, is_suppressed: false, canonical_venue_id: null }],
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
      venues: [{ id: 1828, name: 'Lodge Card Club', address: '100 Main St', claimed_by: 'owner-other', is_claimed: true, is_active: true, is_suppressed: false, canonical_venue_id: null }],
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

  it('resolveVenueClaim fails closed on malformed, missing, suppressed, inactive, or aliased explicit venueId', async () => {
    const sbEmpty = makeMockSb({ venues: [] });

    const resMalformed = await resolveVenueClaim(sbEmpty, {
      name: 'Draft Room',
      address: null,
      callerId: 'user-1',
      venueId: 'not-a-number',
    });
    expect(resMalformed.refuse?.status).toBe(400);
    expect(resMalformed.refuse?.body?.code).toBe('INVALID_VENUE_ID');

    const resMissing = await resolveVenueClaim(sbEmpty, {
      name: 'Draft Room',
      address: null,
      callerId: 'user-1',
      venueId: 999999,
    });
    expect(resMissing.refuse?.status).toBe(404);
    expect(resMissing.refuse?.body?.code).toBe('VENUE_NOT_FOUND');

    const sbSuppressed = makeMockSb({
      venues: [{ id: 1829, name: 'Closed Room', claimed_by: null, is_claimed: false, is_active: true, is_suppressed: true, canonical_venue_id: null }],
    });
    const resSuppressed = await resolveVenueClaim(sbSuppressed, {
      name: 'Closed Room',
      address: null,
      callerId: 'user-1',
      venueId: 1829,
    });
    expect(resSuppressed.refuse?.status).toBe(409);
    expect(resSuppressed.refuse?.body?.code).toBe('VENUE_INELIGIBLE');

    const sbAliased = makeMockSb({
      venues: [{ id: 1830, name: 'Alias Room', claimed_by: null, is_claimed: false, is_active: true, is_suppressed: false, canonical_venue_id: 1828 }],
    });
    const resAliased = await resolveVenueClaim(sbAliased, {
      name: 'Alias Room',
      address: null,
      callerId: 'user-1',
      venueId: 1830,
    });
    expect(resAliased.refuse?.status).toBe(409);
    expect(resAliased.refuse?.body?.code).toBe('VENUE_INELIGIBLE');
  });

  it('hardens register.js (same-origin venue prefill + claim banner), create-subscription.js (rollback + non-clobber), distribution health + UI, home-group sync, and QR modes', () => {
    const registerSrc = read('pages/commander/register.js');
    const createSubSrc = read('pages/api/create-subscription.js');
    const homeGroupApiSrc = read('pages/api/home-games/groups/[id].js');
    const distHealthSrc = read('pages/api/distribution/health.js');
    const distCardSrc = read('src/components/commander/DistributionHealthCard.jsx');
    const qrSrc = read('pages/commander/qr-code.js');
    const settingsMoreSrc = read('src/components/commander/settings/SettingsMorePanel.jsx');

    // Same-origin fetch (zero CORS dependency on smarter.poker) + unlinkable claim banner
    expect(registerSrc).toContain('router.query.venue_id');
    expect(registerSrc).toContain('/api/commander/venues/${encodeURIComponent(String(queryVenueId))}');
    expect(registerSrc).not.toContain('https://smarter.poker/api/poker/venues?id=');
    expect(registerSrc).toContain('venue_id: linkedVenueId || null');
    expect(registerSrc).toContain('register-claim-listing-banner');
    expect(registerSrc).toContain('Register A Different Venue Instead');

    // Rollback of claimed existing venue + non-clobbering venuePatch + owner re-registration gate
    expect(createSubSrc).toContain('claimedExistingVenue');
    expect(createSubSrc).toContain('create-subscription:poker_venues.unclaim');
    expect(createSubSrc).toContain('isOwnerReclaimingSameVenue');

    // The database trigger owns lockstep publication. Never add a delayed
    // second mutation that bypasses its current active/visibility checks.
    expect(homeGroupApiSrc).toContain('trg_sync_home_group_to_social_page');
    expect(homeGroupApiSrc).not.toMatch(/from\('social_pages'\)\s*\.update/);
    expect(homeGroupApiSrc).toContain("write.eq('updated_at', group.updated_at)");
    expect(homeGroupApiSrc).toContain('social_page_synced');

    // Distribution health API excludes test_batch, stale scheduled rows, and expired promos; UI renders all 3
    expect(distHealthSrc).toContain('tournaments_broadcast_count');
    expect(distHealthSrc).toContain('active_promotions_count');
    expect(distHealthSrc).toContain('calendar_feed_url');
    expect(distHealthSrc).toContain("settings->>test_batch");
    expect(distCardSrc).toContain('tournaments_broadcast_count');
    expect(distCardSrc).toContain('active_promotions_count');
    expect(distCardSrc).toContain('calendar_feed_url');

    // QR modes guard empty vid and wrap print poster URLs cleanly
    expect(qrSrc).toContain("id: 'pnm_listing'");
    expect(qrSrc).toContain("id: 'calendar_feed'");
    expect(qrSrc).toContain("wordBreak: 'break-all'");
    expect(settingsMoreSrc).toContain('DistributionHealthCard');
    expect(settingsMoreSrc).toContain('/commander/qr-code');
  });

  it('Phase 31 laws: preserves charity/home_game venue_type, syncs logo & directory fields, accepts home-game format, attributes all QR modes, and exposes PNM widget customizer', () => {
    const createSubSrc = read('pages/api/create-subscription.js');
    const venueIdApiSrc = read('pages/api/venues/[id].js');
    const logoApiSrc = read('pages/api/settings/logo.js');
    const homeEventsSrc = read('pages/api/home-games/events/index.js');
    const qrSrc = read('pages/commander/qr-code.js');
    const distHealthSrc = read('pages/api/distribution/health.js');
    const distCardSrc = read('src/components/commander/DistributionHealthCard.jsx');
    const registerSrc = read('pages/commander/register.js');

    expect(createSubSrc).toContain("tier === 'charity'");
    expect(createSubSrc).toContain("venue_type: resolvedVenueType");
    expect(venueIdApiSrc).toContain("'hours_weekday'");
    expect(venueIdApiSrc).toContain("'games_offered'");
    expect(logoApiSrc).toContain("from('poker_venues')");
    expect(logoApiSrc).toContain('logo_url: logoUrl');
    expect(homeEventsSrc).toMatch(/format:\s*(?:format === 'tournament'|String\(format \|\| 'cash'\)\.trim\(\)\.toLowerCase\(\) === 'tournament')/);
    expect(qrSrc).toMatch(/\/hub\/commander\/waitlist\/\$\{encodeURIComponent\(String\(vid\)\)\}\?ref=qr_|buildPnmWaitlistUrl\(vid,\s*\{\s*ref:\s*`qr_\$\{vid\}`\s*\}\)/);
    expect(qrSrc).toContain('/hub/commander/check-in/${encodeURIComponent(String(vid))}?ref=qr_');
    expect(distHealthSrc).toContain('pnm_widget_url');
    expect(distHealthSrc).toContain('active_high_hands_count');
    expect(distHealthSrc).toContain('tournament_templates_count');
    expect(distCardSrc).toContain('pnm-embed-customizer');
    expect(distCardSrc).toContain('Add Another Room');
    expect(registerSrc).toContain('Preview Poker Near Me Listing');
  });

  it('Phase 32: exposes PNM directory editing, completeness score, home-game format PATCH, broadcast filters, and auto-verified high-hand social publish', () => {
    const settingsApiSrc = read('pages/api/settings.js');
    const settingsPageSrc = read('pages/commander/settings.js');
    const pnmDirFieldsSrc = read('src/components/commander/settings/PnmDirectoryFieldsSection.jsx');
    const venueIdApiSrc = read('pages/api/venues/[id].js');
    const distHealthSrc = read('pages/api/distribution/health.js');
    const distCardSrc = read('src/components/commander/DistributionHealthCard.jsx');
    const homeEventIdSrc = read('pages/api/home-games/events/[id].js');
    const tournamentsSrc = read('pages/api/tournaments/index.js');
    const multiFlightSrc = read('pages/api/tournaments/multi-flight.js');
    const highHandsSrc = read('pages/api/high-hands/index.js');

    expect(settingsApiSrc).toContain('buildExtendedVenueProfilePatch');
    expect(settingsApiSrc).toContain('about, tagline, games_offered, stakes_cash, poker_tables');
    expect(settingsPageSrc).toContain('PnmDirectoryFieldsSection');
    expect(pnmDirFieldsSrc).toContain('venue-hours-weekday');
    expect(pnmDirFieldsSrc).toContain('venue-hours-weekend');
    expect(pnmDirFieldsSrc).toContain('venue-tagline');
    expect(pnmDirFieldsSrc).toContain('venue-about');
    expect(venueIdApiSrc).toContain('validateVenueProfileHours');
    expect(venueIdApiSrc).toContain("broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true");
    expect(venueIdApiSrc).toContain("settings->>test_batch");
    expect(distHealthSrc).toContain('directory_completeness');
    expect(distCardSrc).toContain('pnm-directory-completeness');
    expect(homeEventIdSrc).toContain("'format'");
    expect(homeEventIdSrc).toContain("'starting_stack'");
    expect(homeEventIdSrc).toContain("'structure'");
    expect(tournamentsSrc).toContain('has_tournaments: true');
    expect(multiFlightSrc).toContain('has_tournaments: true');
    expect(highHandsSrc).toContain('publishVenueSocialEvent');
  });

  it('Phase 33: auto-publishes launched promotions, filters expired promos & stale games publicly, syncs full profile on Sync Now, and keeps has_tournaments & hours_synced aligned', () => {
    const socialAutoPostSrc = read('src/lib/commander/socialAutoPost.js');
    const promosIndexSrc = read('pages/api/promotions/index.js');
    const promosIdSrc = read('pages/api/promotions/[id].js');
    const venueIdApiSrc = read('pages/api/venues/[id].js');
    const distSyncSrc = read('pages/api/distribution/sync.js');
    const distHealthSrc = read('pages/api/distribution/health.js');
    const tourneyIdSrc = read('pages/api/tournaments/[id].js');
    const copyDaySrc = read('pages/api/tournaments/copy-day.js');

    expect(socialAutoPostSrc).toContain("'promotion_launched'");
    expect(promosIndexSrc).toContain("eventType: 'promotion_launched'");
    expect(promosIdSrc).toContain("eventType: 'promotion_launched'");
    expect(venueIdApiSrc).toContain('p.is_active === false');
    expect(venueIdApiSrc).toContain('freshCutoffMs');
    expect(distSyncSrc).toContain('pageUpdates.avatar_url = resolvedLogoUrl');
    expect(distSyncSrc).toContain('hasBroadcastTournaments');
    expect(distHealthSrc).toContain('venue.hours_weekday');
    expect(tourneyIdSrc).toContain('has_tournaments: true');
    expect(copyDaySrc).toContain('has_tournaments: true');
  });

  it('Phase 34: auto-mirrors venue profile & logo to social_pages, filters suppressed/merged venues & stale waitlists, blocks private/test tournaments publicly, and preserves claimed PNM metadata', () => {
    const clubLinkSrc = read('src/lib/commander/clubAccountLink.js');
    const settingsApiSrc = read('pages/api/settings.js');
    const logoApiSrc = read('pages/api/settings/logo.js');
    const venuesIndexSrc = read('pages/api/venues/index.js');
    const venueIdApiSrc = read('pages/api/venues/[id].js');
    const gamesLiveSrc = read('pages/api/games/live.js');
    const tourneyIdSrc = read('pages/api/tournaments/[id].js');
    const clockApiSrc = read('pages/api/tournaments/[id]/clock.js');
    const tourneyIndexSrc = read('pages/api/tournaments/index.js');
    const createSubSrc = read('pages/api/create-subscription.js');

    expect(clubLinkSrc).toContain('export async function mirrorVenueProfileToSocialPage');
    expect(clubLinkSrc).toContain('if (!existingPage.owner_id && validOwnerId)');
    expect(settingsApiSrc).toContain('mirrorVenueProfileToSocialPage');
    expect(logoApiSrc).toContain('profile_photo_url: null');
    expect(logoApiSrc).toContain('mirrorVenueProfileToSocialPage');
    expect(venuesIndexSrc).toContain('is_suppressed.is.null,is_suppressed.eq.false');
    expect(venuesIndexSrc).toContain('liveFreshCutoffIso');
    expect(venueIdApiSrc).toContain("in('status', ['waiting', 'called'])");
    expect(venueIdApiSrc).toContain('mirrorVenueProfileToSocialPage');
    expect(gamesLiveSrc).toMatch(/g\.poker_venues\?\.is_suppressed !== true|isPublicVenueRow\(g\.poker_venues\)/);
    expect(tourneyIdSrc).toMatch(/tournament\.broadcast_to_smarter === false|isPublicTournamentRow\(tournament\)/);
    expect(clockApiSrc).toContain("'broadcast_to_smarter'");
    expect(clockApiSrc).toContain('!fullNamesResolved');
    expect(tourneyIndexSrc).toContain('poker_venues!inner (id, name, city, state, is_active, is_suppressed, canonical_venue_id)');
    expect(createSubSrc).toContain('!existingVenue.commander_activated_at');
    expect(createSubSrc).toContain('commander_activated_at: existingVenueRollbackSnapshot?.commander_activated_at ?? null');
  });
});
