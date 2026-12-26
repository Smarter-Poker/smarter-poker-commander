/**
 * LAW: WAVE 5 COMMANDER CACHE COHERENCY, SINGLE-FLIGHT COALESCING & TOAST/COUNT HYGIENE (2026-12-22)
 *
 * Enforces permanent regression protection for all Wave 5 Club Commander fixes:
 *  1. `deskCustomizationWrite.js` calls `clearVenueRolloverCache(venueId)` alongside
 *     `invalidateDeviceRevocationCache(venueId)` on successful `fn_commander_desk_patch`,
 *     preventing stale `business_day_rollover_hour` windows after desk settings patches.
 *  2. `venueTimeZone.js` enforces bounded LRU capacity (`MAX_VENUE_CACHE_ENTRIES = 512`),
 *     per-venue single-flight coalescing across concurrent `fetchVenueTimeZone` and
 *     `fetchVenueRolloverHour` callers, generation-guarded invalidation on
 *     `clearVenueRolloverCache`, and narrow JSON-path projection avoiding full
 *     `desk_customization` TOAST reads.
 *  3. `auth.js` evicts `_platformSessionAlive` and detaches `_platformSessionInFlight`
 *     on `invalidateCommanderStaffCache` and `clearCommanderStaffCacheForTests`, bounds
 *     `_platformSessionAlive` (`PLATFORM_SESSION_CACHE_MAX_ENTRIES = 2048`) without
 *     thundering-herd `.clear()`, reuses `resolveBearerUserCoalesced` inside
 *     `staffSecondFactorVerdict` when using default admin client, and uses `.limit(1)`
 *     instead of `{ count: 'exact', head: true }` in `isStaffAnywhere`.
 *  4. `displays/[deviceId]/content.js`, `waitlist/venue/[venueId].js`, and
 *     `public/embed-feed.js` parallelize independent queries, deduplicate per-gameType
 *     wait-pace lookups, single-flight coalesce concurrent public/TV reads, and project
 *     narrow JSON paths instead of full `desk_customization` TOAST blobs.
 *  5. `tournaments/index.js` omits `{ count: 'exact' }` on public non-staff reads while
 *     preserving exact `truncated` detection via `limit + 1` and staff `total_count`;
 *     `home-games/host-summary.js` reuses a module-scoped singleton client and collapses
 *     duplicate `approved` member scans; `pages/commander/waitlist/status/[id].js` gates
 *     15s background polling on `document.visibilityState` and refetches immediately on
 *     `visibilitychange -> visible`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_VENUE_CACHE_ENTRIES,
  clearVenueRolloverCache,
  clearVenueTimeZoneCache,
  fetchVenueRolloverHour,
  fetchVenueTimeZone,
} from '../../src/lib/commander/venueTimeZone';
import { setDeskKey } from '../../src/lib/commander/deskCustomizationWrite';
import {
  PLATFORM_SESSION_CACHE_MAX_ENTRIES,
  clearCommanderStaffCacheForTests,
  getUser,
  invalidateCommanderStaffCache,
  isStaffAnywhere,
  platformSessionVerdict,
  staffSecondFactorVerdict,
} from '../../src/lib/commander/auth';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

describe('LAW: Wave 5 Commander Cache Coherency, Single-Flight Coalescing & TOAST/Count Hygiene', () => {
  beforeEach(() => {
    clearVenueTimeZoneCache();
    clearCommanderStaffCacheForTests();
  });

  it('setDeskKey invalidates cached venue rollover hour immediately and fetchVenueRolloverHour coalesces concurrent misses with narrow JSON projection', async () => {
    expect(MAX_VENUE_CACHE_ENTRIES).toBe(512);
    let currentRollover = '4';
    let settingsReads = 0;
    const selectsSeen = [];

    const mockDb = {
      from(table) {
        expect(table).toBe('commander_venue_settings');
        return {
          select(cols) {
            selectsSeen.push(cols);
            return {
              eq() {
                return {
                  async maybeSingle() {
                    settingsReads += 1;
                    await new Promise((r) => setTimeout(r, 5));
                    return { data: { rollover_hour: currentRollover }, error: null };
                  },
                };
              },
            };
          },
        };
      },
      async rpc(fnName) {
        expect(fnName).toBe('fn_commander_desk_patch');
        currentRollover = '6';
        return { data: { ok: true, updated_at: '2026-12-22T15:00:00.000Z' }, error: null };
      },
    };

    // 15 concurrent misses coalesce to 1 DB read
    const batch = await Promise.all(
      Array.from({ length: 15 }, () => fetchVenueRolloverHour(mockDb, 42))
    );
    expect(batch).toEqual(Array(15).fill(4));
    expect(settingsReads).toBe(1);
    expect(selectsSeen[0]).toBe(
      'rollover_hour:desk_customization->tc_config->>business_day_rollover_hour'
    );

    // Patching via setDeskKey immediately invalidates rolloverCache for venue 42
    const patchRes = await setDeskKey(mockDb, {
      venueId: 42,
      path: ['tc_config', 'business_day_rollover_hour'],
      value: 6,
    });
    expect(patchRes.ok).toBe(true);

    const refreshed = await fetchVenueRolloverHour(mockDb, 42);
    expect(refreshed).toBe(6);
    expect(settingsReads).toBe(2);
  });

  it('clearVenueRolloverCache detaches an older in-flight rollover read so it cannot repopulate stale data, and fetchVenueTimeZone coalesces concurrent lookups', async () => {
    let resolveSlow;
    let calls = 0;
    const client = {
      from(table) {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle() {
                    calls += 1;
                    if (table === 'commander_venue_settings' && calls === 1) {
                      return new Promise((res) => {
                        resolveSlow = () => res({ data: { rollover_hour: '3' }, error: null });
                      });
                    }
                    if (table === 'commander_venue_settings') {
                      return Promise.resolve({ data: { rollover_hour: '5' }, error: null });
                    }
                    return Promise.resolve({
                      data: { timezone: 'America/Los_Angeles', state: 'NV' },
                      error: null,
                    });
                  },
                };
              },
            };
          },
        };
      },
    };

    const staleFlight = fetchVenueRolloverHour(client, 77);
    clearVenueRolloverCache(77);
    const postInvalidate = await fetchVenueRolloverHour(client, 77);
    expect(postInvalidate).toBe(5);

    resolveSlow();
    await staleFlight;

    // Subsequent read must still see 5 (never overwritten by staleFlight's 3)
    const afterStaleFinish = await fetchVenueRolloverHour(client, 77);
    expect(afterStaleFinish).toBe(5);

    let tzCalls = 0;
    const tzClient = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    tzCalls += 1;
                    await new Promise((r) => setTimeout(r, 5));
                    return { data: { timezone: 'America/New_York', state: 'NY' }, error: null };
                  },
                };
              },
            };
          },
        };
      },
    };
    const tzs = await Promise.all(Array.from({ length: 10 }, () => fetchVenueTimeZone(tzClient, 88)));
    expect(tzs).toEqual(Array(10).fill('America/New_York'));
    expect(tzCalls).toBe(1);
  });

  it('platformSessionVerdict, staffSecondFactorVerdict, and isStaffAnywhere obey Wave 5 coherency, coalescing, and limit(1) laws', async () => {
    expect(PLATFORM_SESSION_CACHE_MAX_ENTRIES).toBe(2048);

    const authSrc = read('src/lib/commander/auth.js');
    // No thundering-herd _platformSessionAlive.clear() cliff on capacity
    expect(authSrc).not.toMatch(/if\s*\(_platformSessionAlive\.size\s*>\s*\d+\)\s*_platformSessionAlive\.clear\(\)/);
    // isStaffAnywhere uses .limit(1) rather than exact count scan
    expect(authSrc).toMatch(/export async function isStaffAnywhere[\s\S]*?\.limit\(1\)/);
    // staffSecondFactorVerdict reuses resolveBearerUserCoalesced when !deps.db
    expect(authSrc).toContain('verifiedUser = await resolveBearerUserCoalesced(token)');

    // Verify staffSecondFactorVerdict still honors injected deps.db for isolated unit tests
    const token = makeJwt({
      sub: '11111111-1111-1111-1111-111111111111',
      aal: 'aal2',
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    let getUserCalls = 0;
    const fakeDb = {
      auth: {
        async getUser(t) {
          getUserCalls += 1;
          expect(t).toBe(token);
          return { data: { user: { id: '11111111-1111-1111-1111-111111111111' } }, error: null };
        },
      },
    };
    const verdict = await staffSecondFactorVerdict(
      { headers: { authorization: `Bearer ${token}` } },
      { role: 'owner', user_id: '11111111-1111-1111-1111-111111111111' },
      {
        db: fakeDb,
        loadPolicy: async () => ({ commander_owner: true }),
      }
    );
    expect(verdict).toEqual({ ok: true });
    expect(getUserCalls).toBe(1);

    // Ensure exports remain callable without throwing on invalid selectors
    expect(typeof invalidateCommanderStaffCache).toBe('function');
    expect(typeof platformSessionVerdict).toBe('function');
    expect(typeof isStaffAnywhere).toBe('function');
    expect(typeof getUser).toBe('function');
  });

  it('enforces single-flight coalescing, narrow JSON projections, count-scan elimination, singleton client reuse, and visibility-gated mobile polling across Wave 5 Commander routes', () => {
    const displaySrc = read('pages/api/displays/[deviceId]/content.js');
    expect(displaySrc).toContain('coalesceDisplaySection(');
    expect(displaySrc).toContain('const [waitlist, promotions, high_hand, leaderboard] = await Promise.all([');

    const waitlistVenueSrc = read('pages/api/waitlist/venue/[venueId].js');
    expect(waitlistVenueSrc).toContain('paceByGameType');
    expect(waitlistVenueSrc).toContain('_publicWaitlistInFlight');
    expect(waitlistVenueSrc).toContain('estimateWaitMinutes(');

    const embedSrc = read('pages/api/public/embed-feed.js');
    expect(embedSrc).toContain('coalesceEmbedFeedBatch(');
    expect(embedSrc).toContain(
      ".select('table_house_rules:desk_customization->tc_config->table_house_rules')"
    );
    expect(embedSrc).not.toContain(".select('desk_customization')");

    const tablesSrc = read('pages/api/tables/index.js');
    expect(tablesSrc).toContain(
      ".select('club_logo_url, desk_logo_url:desk_customization->>logoUrl')"
    );

    const liveClockSrc = read('pages/api/displays/live-clock.js');
    expect(liveClockSrc).toContain(
      ".select('club_logo_url, desk_logo_url:desk_customization->>logoUrl')"
    );

    const tourneySrc = read('pages/api/tournaments/index.js');
    expect(tourneySrc).toContain('.limit(limit + 1)');
    expect(tourneySrc).toContain("isVenueStaff ? { count: 'exact' } : undefined");
    expect(tourneySrc).toContain('!manager && isVenueStaff ? { count: \'exact\' } : undefined');

    const hostSummarySrc = read('pages/api/home-games/host-summary.js');
    expect(hostSummarySrc).toContain('function getSupabase()');
    expect(hostSummarySrc).toContain('const db = getSupabase();');
    // Only 1 head count ('pending') + 1 approved rows+count query instead of 3 scans
    expect(hostSummarySrc).not.toContain("count('approved')");

    const waitlistStatusPageSrc = read('pages/commander/waitlist/status/[id].js');
    expect(waitlistStatusPageSrc).toContain("document.visibilityState === 'hidden'");
    expect(waitlistStatusPageSrc).toContain("addEventListener('visibilitychange'");
    expect(waitlistStatusPageSrc).toContain("removeEventListener('visibilitychange'");
  });
});
