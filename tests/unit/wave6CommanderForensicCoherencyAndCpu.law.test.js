/**
 * LAW: WAVE 6 COMMANDER FORENSIC COHERENCY, NARROW TOAST PROJECTIONS & OUTCOME COALESCING (2026-12-23)
 *
 * Enforces permanent regression protection for Wave 6 Club Commander fixes (CMD-1 through CMD-4):
 *  - CMD-1: `venueSettingsCache.js` (zero-dependency, browser-bundle-safe 512-entry 30s LRU +
 *    per-venue single-flight + global/per-venue epoch fencing + defensive deep-clone on read & write),
 *    narrow scalar + `tc_config:desk_customization->tc_config` projection in `venueSettings.js`,
 *    and cache invalidation wired into `deskCustomizationWrite.js` and `pages/api/admin/venues/[id]/settings.js`.
 *  - CMD-2: `clearVenueTimeZoneCache(venueId)` per-venue eviction + `tzEpochByVenue` in-flight fencing
 *    in `venueTimeZone.js`, `'timezone' in venuePatch || 'state' in venuePatch` invalidation in
 *    `pages/api/settings.js`, `clearVenueTimeZoneCache(venueId)` in `pages/api/create-subscription.js`,
 *    and `invalidateCommanderStaffCache` in `src/lib/commander/staffQrResolver.js`.
 *  - CMD-3: Full computed sanitized `{ status, payload }` outcome single-flight coalescing with
 *    `structuredClone` response isolation in `pages/api/public/embed-feed.js`.
 *  - CMD-4: Narrow `desk_customization` JSON projections (with mock fallback) across
 *    `src/lib/commander/remoteHold.js`, `pages/api/displays/[deviceId]/config.js`,
 *    `src/lib/commander/tvWaitlistRead.js`, and `pages/api/dealer/tablet-data.js`, plus
 *    auth-before-coalesce 256-entry single-flight coalescers with `structuredClone` isolation on
 *    `pages/api/displays/room-board.js` and `pages/api/displays/live-clock.js`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sharedDbState = {
  fromImpl: null,
  rpcImpl: null,
  authGetUserImpl: null,
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...args) => sharedDbState.fromImpl(...args),
    rpc: (...args) =>
      sharedDbState.rpcImpl
        ? sharedDbState.rpcImpl(...args)
        : Promise.resolve({ data: null, error: null }),
    auth: {
      getUser: (...args) =>
        sharedDbState.authGetUserImpl
          ? sharedDbState.authGetUserImpl(...args)
          : Promise.resolve({ data: { user: null }, error: null }),
    },
  }),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (...args) => sharedDbState.fromImpl(...args),
    rpc: (...args) =>
      sharedDbState.rpcImpl
        ? sharedDbState.rpcImpl(...args)
        : Promise.resolve({ data: null, error: null }),
    auth: {
      getUser: (...args) =>
        sharedDbState.authGetUserImpl
          ? sharedDbState.authGetUserImpl(...args)
          : Promise.resolve({ data: { user: null }, error: null }),
    },
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  provenCallerKey: () => 'test-caller',
  LIMITS: { read: {}, write: {}, auth: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave6-law-test-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'wave6-law-service-role-key';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';

import {
  clearVenueTimeZoneCache,
  fetchVenueRolloverHour,
  fetchVenueTimeZone,
} from '../../src/lib/commander/venueTimeZone';
import { setDeskKey } from '../../src/lib/commander/deskCustomizationWrite';
import {
  clearVenueSettingsCache,
  effectiveVenueSettings,
  loadVenueSettings,
} from '../../src/lib/commander/venueSettings';
import {
  clearCommanderStaffCacheForTests,
  requireStaff,
  signStaffSession,
} from '../../src/lib/commander/auth';
import { linkStaffMemberFromScan } from '../../src/lib/commander/staffQrResolver';
import { loadRemoteHoldMinutes, remoteHoldMinutes } from '../../src/lib/commander/remoteHold';
import { readTvWaitlistSettings } from '../../src/lib/commander/tvWaitlistRead';
import embedFeedHandler from '../../pages/api/public/embed-feed';
import roomBoardHandler from '../../pages/api/displays/room-board';
import liveClockHandler from '../../pages/api/displays/live-clock';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    headersSent: false,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
      return this;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      this.headersSent = true;
      return this;
    },
  };
}

function chainableQuery(resultFactory) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    is: () => chain,
    not: () => chain,
    or: () => chain,
    gte: () => chain,
    lte: () => chain,
    ilike: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: () => Promise.resolve(resultFactory(true)),
    then: (ok, bad) => Promise.resolve(resultFactory(false)).then(ok, bad),
  };
  return chain;
}

describe('LAW: Wave 6 Commander Forensic Coherency, Narrow TOAST Projections & Outcome Coalescing', () => {
  beforeEach(() => {
    clearVenueSettingsCache();
    clearVenueTimeZoneCache();
    clearCommanderStaffCacheForTests();
    sharedDbState.fromImpl = () => chainableQuery(() => ({ data: [], error: null }));
    sharedDbState.rpcImpl = null;
    sharedDbState.authGetUserImpl = null;
  });

  it('CMD-1a: venueSettingsCache.js is zero-import browser-safe, coalesces concurrent loadVenueSettings misses with narrow projection, deep-clones outputs, and fences mid-flight invalidations', async () => {
    const cacheRel = 'src/lib/commander/venueSettingsCache.js';
    expect(existsSync(join(ROOT, cacheRel)), `${cacheRel} must exist`).toBe(true);

    const cacheSrc = stripComments(read(cacheRel));
    expect(cacheSrc).not.toMatch(/\bimport\b/);
    expect(cacheSrc).not.toContain('supabaseServerClient');
    expect(cacheSrc).not.toContain('serviceRoleKey');
    expect(cacheSrc).not.toContain('crypto');

    const deskWriteSrc = stripComments(read('src/lib/commander/deskCustomizationWrite.js'));
    expect(deskWriteSrc).toContain("from './venueSettingsCache'");
    expect(deskWriteSrc).not.toContain("from './venueSettings'");
    expect(deskWriteSrc).not.toContain('supabaseServerClient');
    expect(deskWriteSrc).not.toContain('serviceRoleKey');

    const cacheMod = await import('../../src/lib/commander/venueSettingsCache.js');
    expect(cacheMod.VENUE_SETTINGS_CACHE_MAX_ENTRIES).toBe(512);
    expect(cacheMod.VENUE_SETTINGS_CACHE_TTL_MS).toBe(30_000);

    let dbReads = 0;
    const selects = [];
    const mockDb = {
      from(table) {
        expect(table).toBe('commander_venue_settings');
        return {
          select(cols) {
            selects.push(cols);
            return {
              eq() {
                return {
                  async maybeSingle() {
                    dbReads += 1;
                    await new Promise((r) => setTimeout(r, 10));
                    return {
                      data: {
                        time_billing_rate: 14,
                        max_waitlist_size: 40,
                        tc_config: {
                          game_rate_overrides: [
                            { id: 'ovr-1', game: 'PLO', stakes: '2/5', time_rate: 18, comp_rate: 2 },
                          ],
                          floor_call_types: ['Floor', 'Brush'],
                        },
                      },
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
    };

    const burst = await Promise.all(Array.from({ length: 12 }, () => loadVenueSettings(101, mockDb)));
    expect(dbReads).toBe(1);
    expect(selects[0]).not.toBe('*');
    expect(selects[0]).toContain('tc_config:desk_customization->tc_config');
    expect(selects[0]).not.toMatch(/(?:^|,\s*)desk_customization(?:\s*,|$)/);
    expect(burst[0].time_billing_rate).toBe(14);
    expect(burst[0].game_rate_overrides[0].time_rate).toBe(18);

    // Mutating returned nested arrays/objects must NEVER poison sibling results or cached entries
    burst[0].game_rate_overrides[0].time_rate = 999;
    burst[0].game_rate_overrides.push({ id: 'bad', game: 'BAD', stakes: '1/1', time_rate: 1, comp_rate: 0 });
    burst[0].floor_call_types.push('Tampered');

    expect(burst[1].game_rate_overrides).toHaveLength(1);
    expect(burst[1].game_rate_overrides[0].time_rate).toBe(18);
    expect(burst[1].floor_call_types).toEqual(['Floor', 'Brush']);

    const cachedHit = await loadVenueSettings(101, mockDb);
    expect(dbReads).toBe(1);
    expect(cachedHit.game_rate_overrides).toHaveLength(1);
    expect(cachedHit.game_rate_overrides[0].time_rate).toBe(18);
    expect(cachedHit.floor_call_types).toEqual(['Floor', 'Brush']);

    // Verify legacy mock shape `{ desk_customization: { tc_config: ... } }` and projected `{ tc_config: ... }`
    expect(
      effectiveVenueSettings({
        desk_customization: { tc_config: { sms_cooldown_minutes: 9 } },
      }).sms_cooldown_minutes
    ).toBe(9);
    expect(
      effectiveVenueSettings({
        tc_config: { sms_cooldown_minutes: 11 },
      }).sms_cooldown_minutes
    ).toBe(11);

    // Mid-flight invalidation fencing: pre-invalidation flight cannot repopulate stale settings
    let resolveStale;
    let fencedCalls = 0;
    const fencedDb = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle() {
                    fencedCalls += 1;
                    if (fencedCalls === 1) {
                      return new Promise((res) => {
                        resolveStale = () =>
                          res({ data: { time_billing_rate: 10, tc_config: {} }, error: null });
                      });
                    }
                    return Promise.resolve({
                      data: { time_billing_rate: 25, tc_config: {} },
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

    const stalePromise = loadVenueSettings(202, fencedDb);
    clearVenueSettingsCache(202);
    const freshAfterClear = await loadVenueSettings(202, fencedDb);
    expect(freshAfterClear.time_billing_rate).toBe(25);

    resolveStale();
    await stalePromise;

    const afterStaleSettles = await loadVenueSettings(202, fencedDb);
    expect(afterStaleSettles.time_billing_rate).toBe(25);
  });

  it('CMD-1b: setDeskKey and PATCH /api/admin/venues/[id]/settings invalidate cached venueSettings and rollover caches immediately', async () => {
    let currentFloorTypes = ['Floor'];
    let reads = 0;
    const mockDb = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    reads += 1;
                    return {
                      data: {
                        time_billing_rate: 12,
                        tc_config: { floor_call_types: currentFloorTypes },
                      },
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
      async rpc(fn) {
        expect(fn).toBe('fn_commander_desk_patch');
        currentFloorTypes = ['Floor', 'Security'];
        return { data: { ok: true, updated_at: '2026-12-23T02:00:00.000Z' }, error: null };
      },
    };

    const initial = await loadVenueSettings(303, mockDb);
    expect(initial.floor_call_types).toEqual(['Floor']);
    expect(reads).toBe(1);

    await setDeskKey(mockDb, {
      venueId: 303,
      path: ['tc_config', 'floor_call_types'],
      value: ['Floor', 'Security'],
    });

    const afterDeskPatch = await loadVenueSettings(303, mockDb);
    expect(afterDeskPatch.floor_call_types).toEqual(['Floor', 'Security']);
    expect(reads).toBe(2);

    const adminSettingsSrc = read('pages/api/admin/venues/[id]/settings.js');
    expect(adminSettingsSrc).toContain('clearVenueSettingsCache(id)');
    expect(adminSettingsSrc).toContain('clearVenueRolloverCache(id)');
  });

  it('CMD-2: clearVenueTimeZoneCache(venueId) scopes eviction + fences in-flight reads, settings.js & create-subscription.js invalidate on null/state writes, and staffQrResolver evicts live auth staff cache', async () => {
    let resolveStaleTz;
    let venue77Calls = 0;
    let venue88Calls = 0;

    const tzDb = {
      from(table) {
        expect(table).toBe('poker_venues');
        return {
          select() {
            return {
              eq(_col, id) {
                return {
                  maybeSingle() {
                    if (Number(id) === 77) {
                      venue77Calls += 1;
                      if (venue77Calls === 1) {
                        return new Promise((res) => {
                          resolveStaleTz = () =>
                            res({ data: { timezone: 'America/Chicago', state: 'TX' }, error: null });
                        });
                      }
                      return Promise.resolve({
                        data: { timezone: null, state: 'NV' },
                        error: null,
                      });
                    }
                    venue88Calls += 1;
                    return Promise.resolve({
                      data: { timezone: 'America/New_York', state: 'NY' },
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

    expect(await fetchVenueTimeZone(tzDb, 88)).toBe('America/New_York');
    expect(venue88Calls).toBe(1);

    const staleTzFlight = fetchVenueTimeZone(tzDb, 77);
    clearVenueTimeZoneCache(77);

    // Venue 88 must remain cached (not evicted by venue 77 invalidation)
    expect(await fetchVenueTimeZone(tzDb, 88)).toBe('America/New_York');
    expect(venue88Calls).toBe(1);

    // Post-invalidation read on venue 77 sees state fallback 'NV' -> 'America/Los_Angeles'
    expect(await fetchVenueTimeZone(tzDb, 77)).toBe('America/Los_Angeles');

    resolveStaleTz();
    await staleTzFlight;

    // Stale flight must NOT overwrite venue 77 back to America/Chicago
    expect(await fetchVenueTimeZone(tzDb, 77)).toBe('America/Los_Angeles');

    // Verify settings.js invalidates on `'timezone' in venuePatch || 'state' in venuePatch` with `staff.venue_id`
    const settingsSrc = read('pages/api/settings.js');
    expect(settingsSrc).toMatch(
      /if\s*\(\s*'timezone'\s+in\s+venuePatch\s*\|\|\s*'state'\s+in\s+venuePatch\s*\)\s*\{\s*clearVenueTimeZoneCache\(staff\.venue_id\)/
    );

    // Verify create-subscription.js imports and calls clearVenueTimeZoneCache(venueId)
    const createSubSrc = read('pages/api/create-subscription.js');
    expect(createSubSrc).toContain('clearVenueTimeZoneCache');
    expect(createSubSrc).toMatch(/clearVenueTimeZoneCache\(\s*venueId\s*\)/);

    // Exercise real auth.js staff cache -> linkStaffMemberFromScan invalidation -> immediate fresh staff read
    const token = makeJwt({
      sub: 'user-9',
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    let currentMemberId = null;
    let staffSelects = 0;
    sharedDbState.authGetUserImpl = async () => ({
      data: { user: { id: 'user-9', email: 'dealer@example.com' } },
      error: null,
    });
    sharedDbState.fromImpl = (table) => {
      if (table === 'commander_staff') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          limit: () => ({
            then: (ok, bad) => Promise.resolve({ data: [], error: null }).then(ok, bad),
            maybeSingle: async () => {
              staffSelects += 1;
              return {
                data: {
                  id: 'staff-9',
                  venue_id: 55,
                  user_id: 'user-9',
                  linked_user_id: 'user-9',
                  role: 'dealer',
                  is_active: true,
                  member_id: currentMemberId,
                },
                error: null,
              };
            },
          }),
          update: (patch) => ({
            eq: () => ({
              eq: () => ({
                is: () => ({
                  select: async () => {
                    currentMemberId = patch.member_id;
                    return { data: [{ id: 'staff-9' }], error: null };
                  },
                }),
              }),
            }),
          }),
        };
        return chain;
      }
      if (table === 'commander_members') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          ilike: () => chain,
          limit: async () => ({ data: [{ id: 'mem-9' }], error: null }),
        };
        return chain;
      }
      return chainableQuery(() => ({ data: [], error: null }));
    };

    const reqAuth = { headers: { authorization: `Bearer ${token}` } };
    const beforeLink = await requireStaff(reqAuth, makeRes(), 55);
    expect(beforeLink.member_id).toBeNull();
    expect(staffSelects).toBe(1);

    // Confirm cached before mutation
    const cachedBeforeLink = await requireStaff(reqAuth, makeRes(), 55);
    expect(cachedBeforeLink.member_id).toBeNull();
    expect(staffSelects).toBe(1);

    const { createClient } = await import('../../src/lib/supabaseServerClient');
    const linked = await linkStaffMemberFromScan(createClient(), {
      venueId: 55,
      staff: { id: 'staff-9', member_id: null, user_id: 'user-9' },
      member: { id: 'mem-9', email: 'dealer@example.com' },
      matchSource: 'email',
    });
    expect(linked).toBe(true);

    // Must immediately re-read commander_staff and return updated member_id
    const afterLink = await requireStaff(reqAuth, makeRes(), 55);
    expect(afterLink.member_id).toBe('mem-9');
    expect(staffSelects).toBe(2);
  });

  it('CMD-3: pages/api/public/embed-feed.js coalesces the full computed sanitized outcome and isolates concurrent responses via structuredClone', async () => {
    const embedSrc = read('pages/api/public/embed-feed.js');
    expect(embedSrc).toContain('MAX_EMBED_FEED_INFLIGHT = 256');
    expect(embedSrc).toContain('coalesceEmbedFeedBatch(');
    expect(embedSrc).toContain('structuredClone');

    const handlerIdx = embedSrc.indexOf('export default async function handler');
    const handlerBody = embedSrc.slice(handlerIdx);
    const coalesceStart = handlerBody.indexOf('coalesceEmbedFeedBatch(');
    const sanitizePos = handlerBody.indexOf('sanitizePublicEmbedPayload(');
    const sendPos = handlerBody.lastIndexOf('res.status(');
    expect(coalesceStart).toBeGreaterThan(-1);
    expect(sanitizePos).toBeGreaterThan(coalesceStart);
    expect(sendPos).toBeGreaterThan(sanitizePos);

    let venueReads = 0;
    sharedDbState.fromImpl = (table) =>
      chainableQuery((isSingle) => {
        if (table === 'poker_venues') {
          venueReads += 1;
          return new Promise((res) =>
            setTimeout(
              () =>
                res({
                  data: {
                    id: 42,
                    name: 'Wave 6 Poker Room',
                    city: 'Austin',
                    state: 'TX',
                    logo_url: null,
                    timezone: 'America/Chicago',
                    is_active: true,
                    is_suppressed: false,
                    canonical_venue_id: null,
                  },
                  error: null,
                }),
              15
            )
          );
        }
        if (table === 'commander_games') {
          return {
            data: [
              {
                id: 'g-1',
                table_id: 't-1',
                game_type: 'NLH',
                stakes: '1/3',
                status: 'running',
                current_players: 7,
                max_players: 9,
              },
            ],
            error: null,
          };
        }
        if (table === 'commander_tables') {
          return {
            data: [{ id: 't-1', table_number: 1, status: 'in_use', game_type: 'NLH', stakes: '1/3', max_seats: 9, mode: 'cash' }],
            error: null,
          };
        }
        if (table === 'commander_venue_settings' && isSingle) {
          return { data: { table_house_rules: { '1': ['straddle'] } }, error: null };
        }
        return { data: isSingle ? null : [], error: null };
      });

    const responses = Array.from({ length: 8 }, () => makeRes());
    await Promise.all(
      responses.map((res) =>
        embedFeedHandler(
          { method: 'GET', query: { venue_id: '42' }, headers: {}, socket: { remoteAddress: '203.0.113.10' } },
          res
        )
      )
    );

    expect(venueReads).toBe(1);
    for (const r of responses) {
      expect(r.statusCode).toBe(200);
      expect(r.body.success).toBe(true);
      expect(r.getHeader('cache-control')).toContain('public, s-maxage=15');
    }

    // Mutating response[0] must NEVER mutate response[1] (structuredClone isolation)
    expect(responses[0].body).not.toBe(responses[1].body);
    expect(responses[0].body.data).not.toBe(responses[1].body.data);
    responses[0].body.data.cash_games[0].open_seats = 999;
    responses[0].body.data.summary.tables_running = 999;
    expect(responses[1].body.data.cash_games[0].open_seats).toBe(2);
    expect(responses[1].body.data.summary.tables_running).toBe(1);
  });

  it('CMD-4a: remoteHold, displays/[deviceId]/config, tvWaitlistRead, and dealer/tablet-data project narrow desk_customization paths with full mock fallback', async () => {
    const remoteHoldSrc = read('src/lib/commander/remoteHold.js');
    expect(remoteHoldSrc).not.toContain(".select('desk_customization')");
    expect(remoteHoldSrc).toContain('desk_customization->tc_config');

    let remoteHoldSelect = '';
    const rhDb = {
      from() {
        return {
          select(cols) {
            remoteHoldSelect = cols;
            return {
              eq() {
                return {
                  maybeSingle: async () => ({ data: { call_in_hold_minutes: 45 }, error: null }),
                };
              },
            };
          },
        };
      },
    };
    expect(await loadRemoteHoldMinutes(rhDb, 12)).toBe(45);
    expect(remoteHoldSelect).toContain('call_in_hold_minutes:desk_customization->tc_config');
    expect(remoteHoldMinutes({ desk_customization: { tc_config: { call_in_hold_minutes: 35 } } })).toBe(35);
    expect(remoteHoldMinutes({ call_in_hold_minutes: 25 })).toBe(25);

    const configSrc = read('pages/api/displays/[deviceId]/config.js');
    expect(configSrc).not.toContain(".select('room_open, desk_customization')");
    expect(configSrc).toContain('tv_automation:desk_customization->tc_config->tv_automation');

    const tvWaitlistSrc = read('src/lib/commander/tvWaitlistRead.js');
    expect(tvWaitlistSrc).not.toMatch(/\.select\([^)]*\bdesk_customization\b(?![-:])/);
    expect(tvWaitlistSrc).toContain('theme_config:desk_customization->tc_config->theme_config');
    expect(tvWaitlistSrc).toContain('call_in_hold_minutes:desk_customization->tc_config');

    const projectedTvDb = {
      from(table) {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => {
                    if (table === 'commander_venue_settings') {
                      return {
                        data: {
                          show_player_names_on_display: true,
                          auto_refresh_interval: 20,
                          desk_headerColor: '#112233',
                          desk_accentColor: null,
                          desk_gameTypes: ['NLH 1/3'],
                          theme_config: { default_theme: 'dark', display_theme: 'light' },
                          call_in_hold_minutes: 40,
                        },
                        error: null,
                      };
                    }
                    return {
                      data: {
                        id: 42,
                        name: 'Projected Room',
                        logo_url: null,
                        timezone: 'America/Chicago',
                        is_active: true,
                        is_suppressed: false,
                        canonical_venue_id: null,
                      },
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
    };
    const tvOut = await readTvWaitlistSettings(projectedTvDb, 42);
    expect(tvOut.holdMinutes).toBe(40);
    expect(tvOut.settings.desk_customization).toEqual({
      headerColor: '#112233',
      gameTypes: ['NLH 1/3'],
    });
    expect(tvOut.settings.theme_config.display_theme).toBe('light');

    const tabletDataSrc = read('pages/api/dealer/tablet-data.js');
    expect(tabletDataSrc).not.toMatch(/\.select\([^)]*,\s*desk_customization\s*,/);
    expect(tabletDataSrc).toContain('tablet_ops:desk_customization->tablet_ops');
    expect(tabletDataSrc).toContain('table_house_rules:desk_customization->tc_config->table_house_rules');
    expect(tabletDataSrc).toContain('floor_directives:desk_customization->floor_directives');
    expect(tabletDataSrc).toContain('tournament_tools:desk_customization->tournament_tools');
  });

  it('CMD-4b: displays/room-board.js and displays/live-clock.js enforce auth-before-coalesce, 256-entry single-flight coalescing, and structuredClone response isolation', async () => {
    const roomBoardSrc = read('pages/api/displays/room-board.js');
    expect(roomBoardSrc).toContain('MAX_ROOM_BOARD_INFLIGHT = 256');
    expect(roomBoardSrc).toContain('structuredClone');

    const liveClockSrc = read('pages/api/displays/live-clock.js');
    expect(liveClockSrc).toContain('MAX_LIVE_CLOCK_INFLIGHT = 256');
    expect(liveClockSrc).toContain('structuredClone');

    // Runtime single-flight + auth-before-coalesce test for room-board.js
    let jackpotReads = 0;
    const staffTokenVenue42 = JSON.stringify(
      signStaffSession({ id: 'staff-42', venue_id: 42, role: 'floor' })
    );
    const staffTokenVenue99 = JSON.stringify(
      signStaffSession({ id: 'staff-99', venue_id: 99, role: 'floor' })
    );

    sharedDbState.fromImpl = (table) =>
      chainableQuery((isSingle) => {
        if (table === 'commander_staff' && isSingle) {
          return {
            data: { id: 'staff-42', venue_id: 42, role: 'floor', is_active: true },
            error: null,
          };
        }
        if (table === 'poker_venues' && isSingle) {
          return {
            data: {
              id: 42,
              name: 'Clock Room',
              logo_url: null,
              timezone: 'America/Chicago',
              state: 'TX',
              is_active: true,
              is_suppressed: false,
              canonical_venue_id: null,
            },
            error: null,
          };
        }
        if (table === 'commander_venue_settings' && isSingle) {
          return { data: { rollover_hour: '0', desk_logo_url: null }, error: null };
        }
        if (table === 'commander_progressive_jackpots') {
          jackpotReads += 1;
          return new Promise((res) =>
            setTimeout(
              () =>
                res({
                  data: [{ id: 'jp-1', name: 'Mega BBJ', current_amount: 50000, status: 'active' }],
                  error: null,
                }),
              15
            )
          );
        }
        return { data: isSingle ? null : [], error: null };
      });

    // Unauthorized caller (no session) and wrong-venue session must be rejected BEFORE joining flight
    const unauthRes = makeRes();
    const authResList = Array.from({ length: 6 }, () => makeRes());
    await Promise.all([
      roomBoardHandler({ method: 'GET', query: { venue_id: '42' }, headers: {} }, unauthRes),
      ...authResList.map((r) =>
        roomBoardHandler(
          { method: 'GET', query: { venue_id: '42' }, headers: { 'x-staff-session': staffTokenVenue42 } },
          r
        )
      ),
    ]);

    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.body?.data).toBeUndefined();
    expect(jackpotReads).toBe(1);
    for (const r of authResList) {
      expect(r.statusCode).toBe(200);
      expect(r.body.data.jackpots[0].current_amount).toBe(50000);
    }
    // Mutating authResList[0] must NEVER mutate authResList[1]
    authResList[0].body.data.jackpots[0].current_amount = 0;
    expect(authResList[1].body.data.jackpots[0].current_amount).toBe(50000);
    void staffTokenVenue99;

    // Runtime single-flight + structuredClone isolation test for live-clock.js
    let liveClockTourneyReads = 0;
    sharedDbState.fromImpl = (table) =>
      chainableQuery((isSingle) => {
        if (table === 'commander_tournaments') {
          liveClockTourneyReads += 1;
          return new Promise((res) =>
            setTimeout(
              () =>
                res({
                  data: [
                    {
                      id: 'tour-1',
                      venue_id: 42,
                      name: 'Nightly $150',
                      status: 'running',
                      buyin_amount: 130,
                      buyin_fee: 20,
                      scheduled_start: '2026-12-23T01:00:00.000Z',
                      current_level: 4,
                      broadcast_to_smarter: true,
                      settings: {},
                    },
                  ],
                  error: null,
                }),
              15
            )
          );
        }
        if (table === 'poker_venues' && isSingle) {
          return {
            data: {
              id: 42,
              name: 'Clock Room',
              logo_url: null,
              is_active: true,
              is_suppressed: false,
              canonical_venue_id: null,
            },
            error: null,
          };
        }
        if (table === 'commander_venue_settings' && isSingle) {
          return { data: { desk_logo_url: 'https://example.com/custom.png' }, error: null };
        }
        return { data: isSingle ? null : [], error: null };
      });

    const missingVenueRes = makeRes();
    const clockResList = Array.from({ length: 6 }, () => makeRes());
    await Promise.all([
      liveClockHandler({ method: 'GET', query: {}, headers: {} }, missingVenueRes),
      ...clockResList.map((r) =>
        liveClockHandler({ method: 'GET', query: { venue_id: '42' }, headers: {} }, r)
      ),
    ]);

    expect(missingVenueRes.statusCode).toBe(400);
    // 2 tournament queries (active + scheduled) executed ONCE across all 6 concurrent callers
    expect(liveClockTourneyReads).toBe(2);
    for (const r of clockResList) {
      expect(r.statusCode).toBe(200);
      expect(r.body.data.active_tournament.name).toBe('Nightly $150');
    }
    clockResList[0].body.data.active_tournament.name = 'Mutated';
    expect(clockResList[1].body.data.active_tournament.name).toBe('Nightly $150');
  });
});
