/**
 * End-to-end TV Discovery, 6-Character Pairing Handshake, Wireless Cast/QR
 * Invites, Signed TV Device Credentials & Authenticated TV Runtime Tests.
 *
 * Uses REAL route handlers, REAL auth.js, REAL deviceCredential.js, REAL
 * tvPairing.js and the in-memory database (no mocked auth or shortcuts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { deskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn(), captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const tvPairing = await import('../../src/lib/commander/tvPairing');
const { default: pairHandler } = await import('../../pages/api/displays/pair.js');
const { default: renewCredHandler } = await import('../../pages/api/displays/renew-credential.js');
const { default: displaysHandler } = await import('../../pages/api/displays/index.js');
const { default: statusHandler } = await import('../../pages/api/displays/status.js');
const { default: contentHandler } = await import('../../pages/api/displays/[deviceId]/content.js');
const { default: liveClockHandler } = await import('../../pages/api/displays/live-clock.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: heartbeatByIdHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');
const { default: slidesHandler } = await import('../../pages/api/displays/slides.js');
const { default: roomBoardHandler } = await import('../../pages/api/displays/room-board.js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: tablesHandler } = await import('../../pages/api/tables/index.js');
const { default: waitlistHandler } = await import('../../pages/api/waitlist/index.js');
const { default: dealersHandler } = await import('../../pages/api/dealers/index.js');
const { default: dealerRotationHandler } = await import('../../pages/api/dealers/rotation.js');
const { default: clockPresetsHandler } = await import('../../pages/api/clock-presets.js');
const { default: deviceTokenHandler } = await import('../../pages/api/dealer/device-token.js');
const dcClient = await import('../../src/lib/commander/deviceCredentialClient');

const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const FLOOR_A = staffRow('floor-a', 12, 'floor');
const DEALER_A = staffRow('dealer-a', 12, 'dealer');
const MANAGER_B = staffRow('mgr-b', 34, 'manager');

function installDeskRpc(db) {
  db.rpcHandlers.fn_commander_patch_desk_key = (args) => {
    const table = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = table.find((r) => String(r.venue_id) === String(args.p_venue_id));
    if (!row) {
      row = { venue_id: args.p_venue_id, desk_customization: {}, updated_at: new Date().toISOString() };
      table.push(row);
    }
    const next = deskPatch(row.desk_customization || {}, args.p_path, args.p_value);
    row.desk_customization = next;
    row.updated_at = new Date().toISOString();
    return { data: [{ ok: true, desk_customization: next, updated_at: row.updated_at }], error: null };
  };
}

let currentDb = null;

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [MANAGER_A, FLOOR_A, DEALER_A, MANAGER_B],
    poker_venues: [
      { id: 12, name: 'Club Twelve Poker', is_active: true },
      { id: 34, name: 'Other Room', is_active: true },
    ],
    commander_venue_settings: [
      {
        venue_id: 12,
        room_open: true,
        kiosk_pin: '9999',
        desk_customization: {
          tc_config: {
            device_credential_version: 0,
            vault_balance: 50000,
            tv_takeover: {
              id: 'tk-1',
              kind: 'high_hand',
              headline: 'Quads Aces!',
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            },
          },
          display_slides: [
            { id: 'sl-1', title: 'Friday Freeroll', category: 'event', enabled: true },
          ],
          headerColor: '#1054AE',
        },
        updated_at: new Date().toISOString(),
      },
      {
        venue_id: 34,
        room_open: true,
        desk_customization: { tc_config: { device_credential_version: 0 } },
        updated_at: new Date().toISOString(),
      },
    ],
    commander_table_displays: [
      {
        id: 'disp-other',
        venue_id: 12,
        device_id: 'tv-12-other',
        device_name: 'Bar TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        is_online: false,
        last_heartbeat: null,
        config: {},
      },
      {
        id: 'disp-b1',
        venue_id: 34,
        device_id: 'tv-34-main',
        device_name: 'Room B TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        is_online: false,
        last_heartbeat: null,
        config: {},
      },
    ],
    commander_tables: [
      { id: 'tbl-1', venue_id: 12, table_number: 1, table_name: 'Table 1', status: 'in_use', game_type: 'NLH', stakes: '1/3' },
    ],
    commander_table_seats: [
      { venue_id: 12, table_number: 1, seat_number: 2, status: 'occupied', player_name: 'Patricia Longname', seated_at: new Date().toISOString() },
    ],
    commander_table_sessions: [
      { id: 'sess-1', venue_id: 12, table_number: 1, status: 'active' },
    ],
    commander_waitlist: [
      {
        id: 'wl-1',
        venue_id: 12,
        game_type: 'NLH',
        stakes: '1/3',
        player_name: 'Marcus Sterling',
        player_phone: '+15551234567',
        notes: 'VIP comp note',
        position: 1,
        status: 'waiting',
        created_at: new Date().toISOString(),
      },
    ],
    commander_dealers: [
      {
        id: 'dlr-1',
        venue_id: 12,
        name: 'Alex Rivera',
        employee_id: 'D-01',
        current_status: 'dealing',
        is_active: true,
        skill_level: 4,
        certified_games: ['nlh'],
        user_id: 'secret-user-uuid',
      },
    ],
    commander_tournaments: [
      { id: '11111111-1111-4111-8111-111111111111', venue_id: 12, name: 'Nightly Freezeout', status: 'running' },
    ],
    commander_clock_presets: [
      { id: 'preset-1', venue_id: 12, name: 'Cobalt Night', is_default: true, theme: {}, display_options: {}, created_at: new Date().toISOString() },
    ],
    commander_dealer_rotations: [],
  });
  installDeskRpc(db);
  currentDb = db;
});

describe('tvPairing pure helpers & browser Cast detection', () => {
  it('normalizes and formats 6-character pairing codes cleanly', () => {
    expect(tvPairing.normalizePairCode(' k7m-4p2 ')).toBe('K7M4P2');
    expect(tvPairing.formatPairCode('k7m4p2')).toBe('K7M-4P2');
    expect(tvPairing.normalizePairCode('0O1IL')).toBeNull();
    expect(tvPairing.normalizePairCode('K7M4P')).toBeNull();
    expect(tvPairing.pendingDeviceId('k7m-4p2')).toBe('tv-pair-K7M4P2');
  });

  it('identifies TV brands from user agents and sanitizes resolutions', () => {
    expect(tvPairing.detectTvBrandFromUA('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5)')).toBe('Samsung Smart TV');
    expect(tvPairing.detectTvBrandFromUA('Mozilla/5.0 (Web0S; Linux/SmartTV)')).toBe('LG webOS Smart TV');
    expect(tvPairing.detectTvBrandFromUA('Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/100')).toBe('Amazon Fire TV');
    expect(tvPairing.sanitizeScreenResolution('1920x1080')).toBe('1920x1080');
    expect(tvPairing.sanitizeScreenResolution('3840 × 2160')).toBe('3840x2160');
    expect(tvPairing.sanitizeScreenResolution('10x10')).toBe('');
  });

  it('handles W3C PresentationRequest wireless Cast discovery cleanly', async () => {
    const startedUrls = [];
    const fakeWin = {
      navigator: { userAgent: 'Chrome/130' },
      PresentationRequest: class {
        constructor(urls) { this.urls = urls; }
        async start() { startedUrls.push(...this.urls); return { id: 'cast-conn-1' }; }
      },
    };
    expect(tvPairing.detectBrowserCastSupport(fakeWin).presentationApi).toBe(true);
    const ok = await tvPairing.startWirelessPresentation('https://commander.smarter.poker/commander/displays/pair?invite=abc', fakeWin);
    expect(ok.ok).toBe(true);
    expect(startedUrls).toEqual(['https://commander.smarter.poker/commander/displays/pair?invite=abc']);

    const notFoundWin = {
      PresentationRequest: class {
        async start() { const e = new Error('none'); e.name = 'NotFoundError'; throw e; }
      },
    };
    const nf = await tvPairing.startWirelessPresentation('https://commander.smarter.poker/x', notFoundWin);
    expect(nf.ok).toBe(false);
    expect(nf.reason).toBe('not_found');

    const unsupported = await tvPairing.startWirelessPresentation('https://commander.smarter.poker/x', { navigator: { userAgent: 'Safari' } });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.reason).toBe('unsupported');
  });
});

describe('TV device credential signing & minting boundaries', () => {
  it('signs and parses kind=tv credentials bound to venue_id and device_id', () => {
    const token = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-lobby', version: 0 });
    const parsed = dc.parseDeviceCredential(token);
    expect(parsed.error).toBeUndefined();
    expect(parsed.credential.kind).toBe('tv');
    expect(parsed.credential.venue_id).toBe('12');
    expect(parsed.credential.device_id).toBe('tv-12-lobby');
    expect(() => dc.signDeviceCredential({ kind: 'tv', venue_id: 12 })).toThrow(/device_id/);
  });

  it('refuses kind=tv on /api/dealer/device-token (only /api/displays/pair mints TV credentials)', async () => {
    const res = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { kind: 'tv', device_id: 'tv-12-lobby' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('Live TV Discovery + 6-Char Code Pairing Handshake (/api/displays/pair)', () => {
  it('keeps both heartbeat routes honest during loading and replays lost impression receipts only once', async () => {
    const deviceId = 'tv-12-other';
    const headers = { 'x-device-credential': dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: deviceId, version: 0 }) };
    const body = {
      device_id: deviceId, venue_id: 12, screen: 'waitlist', screen_ready: true,
      receiver: { kind: 'silk', model: 'AFTMM', profile: 'a'.repeat(16), session: 'b'.repeat(16) },
      slide_impressions: { promo: 1 }, impression_batch: 'f'.repeat(32),
    };
    const first = await call(heartbeatHandler, { method: 'POST', headers, body });
    expect(first.statusCode).toBe(200);
    expect(first.body.impressions_saved).toBe(true);
    const loading = await call(heartbeatByIdHandler, {
      method: 'POST', query: { deviceId }, headers,
      body: { ...body, screen: 'clock', screen_ready: false },
    });
    expect(loading.statusCode).toBe(200);
    const tv = currentDb.tables.commander_table_displays.find(d => d.device_id === deviceId);
    expect(tv.reported_screen).toBe('waitlist');
    expect(tv.config.telemetry).toMatchObject({ receiver: { kind: 'silk', model: 'AFTMM' }, screen_ready: false });
    expect(tv.config.slide_impressions).toEqual({ promo: 1 });
    const ready = await call(heartbeatHandler, { method: 'POST', headers, body: { ...body, screen: 'clock' } });
    expect(ready.statusCode).toBe(200);
    expect(tv.reported_screen).toBe('clock');
    expect(tv.config.telemetry.screen_ready).toBe(true);
    expect(tv.config.slide_impressions).toEqual({ promo: 1 });
  });

  it('keeps room-linked Fire TVs isolated on shared Wi-Fi across both staff pairing paths', async () => {
    const network = { 'x-forwarded-for': '198.51.100.88' };
    const headers = { ...(await staffHeader(MANAGER_B)), ...network };
    const code = 'L7M4P2';
    const ann = await call(pairHandler, {
      method: 'POST', headers: network,
      body: { action: 'announce', source: 'tv_short', preferred_code: code, venue_id: 12, preferred_device_id: 'tv-l7m4p2' },
    });
    expect(ann.statusCode).toBe(201);
    const scan = await call(pairHandler, { method: 'GET', headers, query: { venue_id: '34' } });
    expect(scan.body.data.discovered.map(d => d.code)).not.toContain(code);
    for (const action of ['claim', undefined]) {
      const claim = await call(pairHandler, { method: 'POST', headers,
        body: { action, venue_id: 34, code, device_name: 'Wrong Room' },
      });
      expect(claim.statusCode).toBe(403);
    }
    expect(currentDb.tables.commander_table_displays.some(d => d.device_id === 'tv-l7m4p2')).toBe(false);
  });

  it('announces a TV, discovers it on same Wi-Fi or room link without leaking across venues, claims it, and delivers its credential once', async () => {
    // 1. TV #1 opens /commander/displays/pair on same room Wi-Fi (IP 198.51.100.42)
    const ann1 = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.42', 'user-agent': 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5)' },
      body: { action: 'announce', screen_resolution: '3840x2160', orientation: 'landscape' },
    });
    expect(ann1.statusCode).toBe(201);
    const tv1 = ann1.body.data;
    expect(tv1.code).toHaveLength(6);
    expect(tv1.poll_secret.length).toBeGreaterThan(20);
    expect(tv1.tv_brand).toBe('Samsung Smart TV');

    // 2. TV #2 opens /commander/displays/pair?venue=12 from a DIFFERENT IP (guest Wi-Fi)
    const ann2 = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.77', 'user-agent': 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/100' },
      body: { action: 'announce', venue_id: 12, screen_resolution: '1920x1080', orientation: 'landscape' },
    });
    expect(ann2.statusCode).toBe(201);

    // 3. TV #3 is at a DIFFERENT venue (34) on a DIFFERENT IP — MUST NOT leak to venue 12!
    const ann3 = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '192.0.2.99', 'user-agent': 'Mozilla/5.0 (Web0S; Linux/SmartTV)' },
      body: { action: 'announce', venue_id: 34, screen_resolution: '1920x1080', orientation: 'landscape' },
    });
    expect(ann3.statusCode).toBe(201);

    // 4. Pending beacons must NEVER show up in GET /api/displays?venue_id=12
    const listBefore = await call(displaysHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(MANAGER_A),
    });
    expect(listBefore.statusCode).toBe(200);
    expect(listBefore.body.data.displays.some((d) => d.device_type === 'tv_pending')).toBe(false);

    // 5. Security: dealer role is refused from searching or claiming TVs
    const dealerScan = await call(pairHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { ...(await staffHeader(DEALER_A)), 'x-forwarded-for': '198.51.100.42' },
    });
    expect(dealerScan.statusCode).toBe(403);

    // 6. Staff at venue 12 on IP 198.51.100.42 searches for TVs -> sees TV #1 (same_network) + TV #2 (room_link), NEVER TV #3!
    const scan = await call(pairHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { ...(await staffHeader(MANAGER_A)), 'x-forwarded-for': '198.51.100.42' },
    });
    expect(scan.statusCode).toBe(200);
    const foundCodes = scan.body.data.discovered.map((d) => d.code);
    expect(foundCodes).toContain(tv1.code);
    expect(foundCodes).toContain(ann2.body.data.code);
    expect(foundCodes).not.toContain(ann3.body.data.code);
    expect(scan.body.data.discovered.every((d) => !('secret_hash' in d) && !('network_hash' in d))).toBe(true);

    // 7. Staff claims TV #1 by code
    const claim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: {
        action: 'claim',
        venue_id: 12,
        code: tv1.formatted_code,
        device_name: 'Lobby 4K TV',
        device_type: 'tv',
        display_mode: 'waitlist',
      },
    });
    expect(claim.statusCode).toBe(200);
    const pairedDeviceId = claim.body.data.display.device_id;
    expect(claim.body.data.display.is_online).toBe(true);
    expect(claim.body.data.redirect_url).toContain(`/commander/displays/waitlist?device_id=${encodeURIComponent(pairedDeviceId)}&venue_id=12`);

    // 8. Security: wrong poll_secret cannot steal the minted TV credential
    const attackerPoll = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code: tv1.code, poll_secret: 'wrong-secret-0123456789abcdef' },
    });
    expect(attackerPoll.statusCode).toBe(403);
    expect(attackerPoll.body.data?.device_credential).toBeUndefined();

    // 9. Legitimate TV #1 polls with its real poll_secret -> receives signed credential ONCE
    const legitPoll = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code: tv1.code, poll_secret: tv1.poll_secret },
    });
    expect(legitPoll.statusCode).toBe(200);
    expect(legitPoll.body.data.status).toBe('paired');
    const tvToken = legitPoll.body.data.device_credential;
    expect(typeof tvToken).toBe('string');
    expect(legitPoll.body.data.device_id).toBe(pairedDeviceId);
    expect(legitPoll.body.data.venue_name).toBe('Club Twelve Poker');

    // 10. Second poll fails with 404 (atomic one-time delivery deleted the beacon)
    const secondPoll = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code: tv1.code, poll_secret: tv1.poll_secret },
    });
    expect(secondPoll.statusCode).toBe(404);

    // 11. Now prove the REAL TV works across ALL display APIs with ONLY x-device-credential (ZERO staff session)!
    const tvHeaders = { 'x-device-credential': tvToken };

    const hb = await call(heartbeatHandler, {
      method: 'POST',
      headers: tvHeaders,
      body: { device_id: pairedDeviceId, venue_id: 12, screen: 'waitlist', viewport: '3840x2160' },
    });
    expect(hb.statusCode).toBe(200);

    const cfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: pairedDeviceId },
      headers: tvHeaders,
    });
    expect(cfg.statusCode).toBe(200);
    expect(cfg.body.data.display.device_id).toBe(pairedDeviceId);
    const tvRow = currentDb.tables.commander_table_displays.find(d => d.device_id === pairedDeviceId);
    tvRow.last_heartbeat = '2025-01-01T00:00:00Z';
    tvRow.is_online = false;
    const pa = await call(configHandler, {
      method: 'GET',
      query: { deviceId: pairedDeviceId, audio_blocked: '1', drift_ms: '32' },
      headers: tvHeaders,
    });
    expect(pa.statusCode).toBe(200);
    expect(tvRow.config).toMatchObject({ audio_blocked: true, drift_ms: 32 });
    expect(tvRow.last_heartbeat).toBe('2025-01-01T00:00:00Z');
    expect(tvRow.is_online).toBe(false);

    const tk = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(tk.statusCode).toBe(200);
    expect(tk.body.data.active_takeover?.headline).toBe('Quads Aces!');

    const sl = await call(slidesHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(sl.statusCode).toBe(200);
    expect(sl.body.data.slides).toHaveLength(1);

    const rb = await call(roomBoardHandler, {
      method: 'GET',
      query: { venue_id: '12', section: 'floor' },
      headers: tvHeaders,
    });
    expect(rb.statusCode).toBe(200);

    const setRes = await call(settingsHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(setRes.statusCode).toBe(200);
    expect(setRes.body.data.kiosk_pin).toBeUndefined();
    expect(setRes.body.data.desk_customization?.tc_config).toBeUndefined();

    const tblRes = await call(tablesHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(tblRes.statusCode).toBe(200);
    const seatNames = (tblRes.body.data?.tables || tblRes.body.tables || []).flatMap((t) => (t.seats || []).map((s) => s.player_name));
    expect(seatNames).toEqual(['Patricia L.']);

    const wlRes = await call(waitlistHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(wlRes.statusCode).toBe(200);
    expect(wlRes.body.data[0].player_name).toBe('Marcus S.');
    expect(wlRes.body.data[0].player_phone).toBeUndefined();
    expect(wlRes.body.data[0].notes).toBeUndefined();

    const dlrRes = await call(dealersHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(dlrRes.statusCode).toBe(200);
    expect(dlrRes.body.data.dealers[0].name).toBe('Alex Rivera');
    expect(dlrRes.body.data.dealers[0].user_id).toBeUndefined();

    // 12. Strict isolation: TV cannot report or read another TV or another venue, and cannot mutate!
    const otherHb = await call(heartbeatByIdHandler, {
      method: 'POST',
      query: { deviceId: 'tv-12-other' },
      headers: tvHeaders,
      body: { venue_id: 12 },
    });
    expect(otherHb.statusCode).toBe(403);

    const otherCfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-12-other' },
      headers: tvHeaders,
    });
    expect(otherCfg.statusCode).toBe(403);

    const crossVenueTk = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '34' },
      headers: tvHeaders,
    });
    expect(crossVenueTk.statusCode).toBe(403);

    const tvPatchRefused = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: pairedDeviceId },
      headers: tvHeaders,
      body: { display_mode: 'promotions' },
    });
    expect(tvPatchRefused.statusCode).toBe(401);

    // 13. Staff deletes the TV -> its credential is immediately revoked!
    const del = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: pairedDeviceId },
      headers: await staffHeader(MANAGER_A),
    });
    expect(del.statusCode).toBe(200);

    const afterRevoke = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(afterRevoke.statusCode).toBe(401);
    expect(afterRevoke.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');
  });

  it('supports one-time QR / Wireless Cast invite creation and single-use redemption', async () => {
    const createRes = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        action: 'create_invite',
        venue_id: 12,
        device_name: 'Cast Bar TV',
        display_mode: 'promotions',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { invite_token, invite_path, display } = createRes.body.data;
    expect(invite_path).toContain('/commander/displays/pair?invite=');

    // First redemption succeeds and returns signed credential
    const redeem1 = await call(pairHandler, {
      method: 'POST',
      body: { action: 'redeem_invite', invite_token, screen_resolution: '1920x1080', orientation: 'landscape' },
    });
    expect(redeem1.statusCode).toBe(200);
    expect(redeem1.body.data.status).toBe('paired');
    expect(redeem1.body.data.device_id).toBe(display.device_id);
    expect(typeof redeem1.body.data.device_credential).toBe('string');

    // Second redemption of same invite token is refused (atomic single-use)
    const redeem2 = await call(pairHandler, {
      method: 'POST',
      body: { action: 'redeem_invite', invite_token },
    });
    expect(redeem2.statusCode).toBe(404);
  });

  it('rejects unsigned staff sessions and forged device credentials with 401 before lazily initializing Supabase', async () => {
    const throwingGetter = vi.fn(() => {
      const err = new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
      err.code = 'SERVICE_ROLE_KEY_MISSING';
      throw err;
    });

    const unsignedRes = await call(async (req, res) => {
      const caller = await dc.guardStaffOrTvRead(req, res, throwingGetter);
      if (!caller) return;
      res.status(200).json({ ok: true });
    }, {
      method: 'GET',
      headers: {
        'x-staff-session': JSON.stringify({ user_id: 'x', venue_id: 1, role: 'owner', session_ts: Date.now() }),
      },
    });
    expect(unsignedRes.statusCode).toBe(401);
    expect(throwingGetter).not.toHaveBeenCalled();

    const forgedTvRes = await call(async (req, res) => {
      const caller = await dc.guardStaffOrTvRead(req, res, throwingGetter);
      if (!caller) return;
      res.status(200).json({ ok: true });
    }, {
      method: 'GET',
      headers: {
        'x-device-credential': 'forged.not-a-valid-signature',
      },
    });
    expect(forgedTvRes.statusCode).toBe(401);
    expect(forgedTvRes.body.error.code).toBe('DEVICE_CREDENTIAL_INVALID');
    expect(throwingGetter).not.toHaveBeenCalled();
  });

  it('unifies cross-protocol 6-char pairing codes in both directions and persists rotation_deg & overscan_pct', async () => {
    // Direction 1: /commander/displays/pair announces beacon; staff claims WITHOUT action='claim' (FireTvProControls flow)
    const ann = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.55', 'user-agent': 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/100' },
      body: { action: 'announce', screen_resolution: '1920x1080', orientation: 'portrait' },
    });
    expect(ann.statusCode).toBe(201);
    const { code, poll_secret } = ann.body.data;

    const claimWithoutAction = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        venue_id: 12,
        code,
        device_name: 'Lobby Portrait Stick',
        display_mode: 'waitlist',
        rotation_deg: 90,
        overscan_pct: 3,
      },
    });
    expect(claimWithoutAction.statusCode).toBe(201);
    expect(claimWithoutAction.body.data.display.config.rotation_deg).toBe(90);
    expect(claimWithoutAction.body.data.display.config.overscan_pct).toBe(3);

    const pollAfterCrossClaim = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code, poll_secret },
    });
    expect(pollAfterCrossClaim.statusCode).toBe(200);
    expect(pollAfterCrossClaim.body.data.status).toBe('paired');
    expect(typeof pollAfterCrossClaim.body.data.device_credential).toBe('string');

    // Direction 2: /tv announces its 6-char tv_short beacon; staff claims WITH action='claim'
    const shortAnn = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.55', 'user-agent': 'Mozilla/5.0 (Linux; Android 11; AFTMM) Silk/120' },
      body: {
        action: 'announce',
        source: 'tv_short',
        preferred_code: 'Q7W8E9',
        preferred_device_id: 'tv-q7w8e9',
        screen_resolution: '1920x1080',
        orientation: 'landscape',
      },
    });
    expect(shortAnn.statusCode).toBe(201);

    const claimWithAction = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        action: 'claim',
        venue_id: 12,
        code: 'Q7W-8E9',
        device_name: 'Bar Fire Stick',
        display_mode: 'promotions',
        rotation_deg: 270,
        overscan_pct: 4,
      },
    });
    expect(claimWithAction.statusCode).toBe(200);
    expect(claimWithAction.body.data.display.config.rotation_deg).toBe(270);
    expect(claimWithAction.body.data.display.config.overscan_pct).toBe(4);

    const tvPickup = await call(pairHandler, {
      method: 'GET',
      query: { code: 'Q7W8E9', device_id: 'tv-q7w8e9' },
    });
    expect(tvPickup.statusCode).toBe(200);
    expect(tvPickup.body.data.paired).toBe(true);
    expect(tvPickup.body.data.device_id).toBe('tv-q7w8e9');
    expect(typeof tvPickup.body.data.device_credential).toBe('string');
  });

  it('clears both tv and room credential stores and always dispatches TV_CREDENTIAL_REVOKED_EVENT on 401 refusal', async () => {
    const clientMod = await import('../../src/lib/commander/deviceCredentialClient');
    const storageMap = new Map();
    const dispatched = [];
    const prevWindow = globalThis.window;
    const prevLocalStorage = globalThis.localStorage;
    const prevCustomEvent = globalThis.CustomEvent;
    const prevFetch = globalThis.fetch;

    const fakeStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    };
    globalThis.localStorage = fakeStorage;
    globalThis.CustomEvent = class FakeCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
    globalThis.window = {
      location: { pathname: '/commander/displays/waitlist', search: '?venue_id=12&device_id=tv-unit-1' },
      localStorage: fakeStorage,
      dispatchEvent: (ev) => { dispatched.push(ev); return true; },
    };
    const fakeSend = vi.fn(async () => ({
      status: 401,
      ok: false,
      clone() {
        return {
          json: async () => ({ success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED', message: 'Revoked' } }),
        };
      },
    }));

    try {
      // Case 1: unified TV credential store ('tv_pair')
      clientMod.setTvCredential({
        token: 'tok-tv-1',
        venue_id: '12',
        device_id: 'tv-unit-1',
        device_name: 'Unit TV 1',
      });
      await clientMod.fetchWithTvCredential('/api/commander/displays/takeover?venue_id=12', {}, fakeSend);
      expect(clientMod.getTvCredential('tv-unit-1')).toBeNull();
      expect(dispatched.some((e) => e.type === clientMod.TV_CREDENTIAL_REVOKED_EVENT)).toBe(true);

      // Case 2: legacy room credential store ('tv_short') + commander_paired_tv_v1 mirror
      dispatched.length = 0;
      globalThis.window.location = { pathname: '/commander/displays/waitlist', search: '?venue_id=12' };
      clientMod.storeDeviceCredential('12', 'tok-room-1', null, null);
      fakeStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-unit-2', venue_id: 12 }));
      await clientMod.fetchWithTvCredential('/api/commander/displays/takeover?venue_id=12', {}, fakeSend);
      expect(clientMod.getDeviceCredential('12', null)).toBe('');
      expect(fakeStorage.getItem('commander_paired_tv_v1')).toBeNull();
      expect(dispatched.some((e) => e.type === clientMod.TV_CREDENTIAL_REVOKED_EVENT && e.detail?.source === 'tv_short')).toBe(true);
    } finally {
      if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
      if (prevLocalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLocalStorage;
      if (prevCustomEvent === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prevCustomEvent;
      globalThis.fetch = prevFetch;
    }

    const root = join(__dirname, '..', '..');
    const tvPageSrc = readFileSync(join(root, 'pages/tv.js'), 'utf8');
    expect(tvPageSrc).toContain('setTvCredential');
    expect(tvPageSrc).toContain('getTvCredential');
    const hbSrc = readFileSync(join(root, 'src/hooks/useDisplayHeartbeat.js'), 'utf8');
    expect(hbSrc).toContain('TV_CREDENTIAL_REVOKED_EVENT');
    const waitlistSrc = readFileSync(join(root, 'pages/commander/displays/waitlist.js'), 'utf8');
    expect(waitlistSrc).toContain('getTvCredential');
    expect(waitlistSrc).toContain('getDeviceCredential');
  });
});

describe('Forensic Hardening & Anti-Regression Suite (Cross-Protocol, Re-Pair, Beacon Guards & TV Auth)', () => {
  it('unifies /tv (including codes containing L) with Search For TVs and TvPairingPanel claim', async () => {
    // 1. Letter 'L' accepted on input normalization so /tv codes with 'L' never fail in TvPairingPanel
    expect(tvPairing.normalizePairCode('l7m-4p2')).toBe('L7M4P2');
    expect(tvPairing.normalizePairCode('0O1IXX')).toBeNull();

    // 2. Fire TV on /tv announces its code so staff "Search For TVs" discovers it on same room Wi-Fi
    const ann = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.88', 'user-agent': 'Mozilla/5.0 (Linux; Android 11; AFTMM) Silk/120' },
      body: {
        action: 'announce',
        source: 'tv_short',
        preferred_code: 'L7M4P2',
        preferred_device_id: 'tv-l7m4p2',
        screen_resolution: '960x540',
        orientation: 'landscape',
      },
    });
    expect(ann.statusCode).toBe(201);
    expect(ann.body.data.code).toBe('L7M4P2');
    expect(ann.body.data.source).toBe('tv_short');

    // 3. Staff clicks Search For TVs -> discovers the Fire TV waiting on /tv
    const scan = await call(pairHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { ...(await staffHeader(MANAGER_A)), 'x-forwarded-for': '198.51.100.88' },
    });
    expect(scan.statusCode).toBe(200);
    expect(scan.body.data.discovered.map((d) => d.code)).toContain('L7M4P2');

    // 4. Staff pairs it via TvPairingPanel (POST action: 'claim')
    const claim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: {
        action: 'claim',
        venue_id: 12,
        code: 'L7M-4P2',
        device_name: 'Fire Stick North',
        display_mode: 'live_clock',
        rotation_deg: 90,
        overscan_pct: 2,
      },
    });
    expect(claim.statusCode).toBe(200);
    expect(claim.body.data.display.device_id).toBe('tv-l7m4p2');
    expect(claim.body.data.display.config.rotation_deg).toBe(90);
    expect(claim.body.data.display.config.overscan_pct).toBe(2);

    // 5. Claimed beacon is no longer discoverable and cannot be double-claimed
    const secondClaim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: { action: 'claim', venue_id: 12, code: 'L7M4P2', device_name: 'Duplicate' },
    });
    expect([404, 409]).toContain(secondClaim.statusCode);

    // 6. Fire TV Stick on /tv polls GET /api/displays/pair -> gets its credential ONCE and launches!
    const getPoll1 = await call(pairHandler, {
      method: 'GET',
      query: { code: 'L7M4P2', device_id: 'tv-l7m4p2' },
    });
    expect(getPoll1.statusCode).toBe(200);
    expect(getPoll1.body.data.paired).toBe(true);
    expect(typeof getPoll1.body.data.device_credential).toBe('string');
    expect(getPoll1.body.data.target_url).toBe('/commander/displays/live-clock?device_id=tv-l7m4p2&venue_id=12');

    const getPoll2 = await call(pairHandler, {
      method: 'GET',
      query: { code: 'L7M4P2', device_id: 'tv-l7m4p2' },
    });
    expect(getPoll2.statusCode).toBe(200);
    expect(getPoll2.body.data.paired).toBe(false);
  });

  it('delivers signed TV credential to /commander/displays/pair when claimed through PairTvByCodeBar without exposing unauthenticated GET pickup', async () => {
    const ann = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.77', 'user-agent': 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)' },
      body: { action: 'announce', venue_id: 12, screen_resolution: '1920x1080', orientation: 'landscape' },
    });
    expect(ann.statusCode).toBe(201);
    const { code, poll_secret: pollSecret } = ann.body.data;

    // Staff uses the top PairTvByCodeBar (no `action` field)
    const barClaim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: {
        venue_id: 12,
        code,
        device_name: 'Bar Wall TV',
        display_mode: 'waitlist',
        rotation_deg: 270,
        overscan_pct: 1.5,
      },
    });
    expect(barClaim.statusCode).toBe(201);
    const devId = barClaim.body.data.device_id;

    // Security: unauthenticated GET cannot steal a second credential from a poll_secret beacon
    const unauthGet = await call(pairHandler, {
      method: 'GET',
      query: { code, device_id: devId },
    });
    expect(unauthGet.statusCode).toBe(200);
    expect(unauthGet.body.data.paired).toBe(false);

    // Legitimate /commander/displays/pair screen polls with its poll_secret and receives the signed 'tv' token
    const tvPoll = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code, poll_secret: pollSecret },
    });
    expect(tvPoll.statusCode).toBe(200);
    expect(tvPoll.body.data.status).toBe('paired');
    expect(tvPoll.body.data.device_id).toBe(devId);
    const parsed = dc.parseDeviceCredential(tvPoll.body.data.device_credential);
    expect(parsed.credential).toMatchObject({ kind: 'tv', venue_id: '12', device_id: devId });
  });

  it('revokes deleted TV credentials immediately while allowing clean re-pairing of the same device_id afterward', async () => {
    const t1 = Date.now() - 60_000;
    const oldToken = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-reusable',
      version: 0,
      issued_at: t1,
    });
    const oldParsed = dc.parseDeviceCredential(oldToken);

    // Seed the existing TV row with its pairing_id, then delete it via DELETE /config
    currentDb.tables.commander_table_displays.push({
      id: 'disp-reusable',
      venue_id: 12,
      device_id: 'tv-12-reusable',
      device_name: 'Reusable Lobby TV',
      device_type: 'tv',
      display_mode: 'waitlist',
      rotation_screens: ['waitlist'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: { pairing_id: oldParsed.credential.pairing_id },
    });

    const delRes = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-12-reusable' },
      headers: await staffHeader(MANAGER_A),
    });
    expect(delRes.statusCode).toBe(200);

    // Old token issued before deletion MUST be revoked
    const oldCheck = await dc.checkDeviceCredential(oldToken, harness.client());
    expect(oldCheck.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    // Re-pairing the exact same device_id AFTER deletion MUST succeed (no 180-day lockout!)
    const t3 = Date.now() + 2_000;
    const newToken = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-reusable',
      version: 0,
      issued_at: t3,
    });
    const newCheck = await dc.checkDeviceCredential(newToken, harness.client(), { now: t3 });
    expect(newCheck.error).toBeUndefined();
    expect(newCheck.device?.device_id).toBe('tv-12-reusable');

    // Same rule for /tv kiosk credentials whose pairing_id === device_id
    const oldShortTok = dc.signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      version: 0,
      issued_at: t1,
      pairing_id: 'tv-12-reusable',
    });
    const newShortTok = dc.signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      version: 0,
      issued_at: t3,
      pairing_id: 'tv-12-reusable',
    });
    expect((await dc.checkDeviceCredential(oldShortTok, harness.client())).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect((await dc.checkDeviceCredential(newShortTok, harness.client(), { now: t3 })).error).toBeUndefined();
  });

  it('resolves direct Commander origin for /tv and Kiosk APK links when accessed via smarter.poker proxy', () => {
    expect(tvPairing.resolveCommanderDirectOrigin('https://smarter.poker')).toBe('https://commander.smarter.poker');
    expect(tvPairing.resolveCommanderDirectOrigin('https://www.smarter.poker')).toBe('https://commander.smarter.poker');
    expect(tvPairing.resolveCommanderDirectOrigin('')).toBe('https://commander.smarter.poker');
    expect(tvPairing.resolveCommanderDirectOrigin('https://commander.smarter.poker')).toBe('https://commander.smarter.poker');
    expect(tvPairing.resolveCommanderDirectOrigin('http://127.0.0.1:3001')).toBe('http://127.0.0.1:3001');
  });

  it('blocks internal tv-pair-* / tv-inv-* beacons across manual register, content, heartbeat, and status APIs and persists clock_tournament_id', async () => {
    currentDb.tables.commander_table_displays.push({
      id: 'disp-beacon-guard',
      venue_id: 12,
      device_id: 'tv-pair-ABCDEF',
      device_name: 'Pending Beacon',
      device_type: 'tv_pending',
      display_mode: 'rotation',
      rotation_screens: ['waitlist'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: { pair_code: 'ABCDEF', claimed: false },
    });

    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Manual POST /api/displays refuses reserved prefix
    const badPost = await call(displaysHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, device_id: 'tv-pair-ABCDEF', device_name: 'Collision' },
    });
    expect(badPost.statusCode).toBe(400);

    // 2. Manual POST /api/displays persists clock_tournament_id when mode is clock
    const goodClockPost = await call(displaysHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        device_id: 'tv-12-clock1',
        device_name: 'Clock Wall 1',
        display_mode: 'clock',
        clock_tournament_id: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(goodClockPost.statusCode).toBe(201);
    expect(goodClockPost.body.data.display.clock_tournament_id).toBe('11111111-1111-4111-8111-111111111111');

    // 3. Content & heartbeat reject internal pairing rows with 404
    const contentRes = await call(contentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-pair-ABCDEF' },
      headers: mgrHeaders,
    });
    expect(contentRes.statusCode).toBe(404);

    const hb1 = await call(heartbeatHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, device_id: 'tv-pair-ABCDEF' },
    });
    expect(hb1.statusCode).toBe(404);

    const hb2 = await call(heartbeatByIdHandler, {
      method: 'POST',
      query: { deviceId: 'tv-pair-ABCDEF' },
      headers: mgrHeaders,
      body: { venue_id: 12 },
    });
    expect(hb2.statusCode).toBe(404);

    // 4. GET /api/displays/status filters out internal pairing rows
    const statusRes = await call(statusHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: mgrHeaders,
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.data.some((d) => tvPairing.isInternalPairingRow(d))).toBe(false);
  });

  it('allows paired TV reads on GET /api/clock-presets & GET /api/dealers/rotation (stripping employee_id) while refusing TV writes and forged credentials', async () => {
    const tvToken = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });
    const tvHeaders = { 'x-device-credential': tvToken };

    // GET clock-presets succeeds for paired TV
    const cpGet = await call(clockPresetsHandler, { method: 'GET', headers: tvHeaders });
    expect(cpGet.statusCode).toBe(200);
    expect(cpGet.body.data).toHaveLength(1);
    expect(cpGet.body.data[0].name).toBe('Cobalt Night');

    // POST clock-presets refused for paired TV (must be supervisor staff)
    const cpPost = await call(clockPresetsHandler, {
      method: 'POST',
      headers: tvHeaders,
      body: { name: 'Injected Preset' },
    });
    expect(cpPost.statusCode).toBe(401);

    // GET dealers/rotation succeeds for paired TV and strips employee_id
    const rotGet = await call(dealerRotationHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: tvHeaders,
    });
    expect(rotGet.statusCode).toBe(200);
    expect(JSON.stringify(rotGet.body)).not.toContain('D-01');

    // POST dealers/rotation refused for paired TV
    const rotPost = await call(dealerRotationHandler, {
      method: 'POST',
      headers: tvHeaders,
      body: { venue_id: 12, dealer_id: 'dlr-1', table_number: 1 },
    });
    expect(rotPost.statusCode).toBe(401);

    // Forged credential on live-clock and content rejects with 401 cleanly (lazy getSupabase)
    const forgedLiveClock = await call(liveClockHandler, {
      method: 'GET',
      headers: { 'x-device-credential': 'forged.invalid-sig' },
    });
    expect(forgedLiveClock.statusCode).toBe(401);

    const forgedContent = await call(contentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-12-other' },
      headers: { 'x-device-credential': 'forged.invalid-sig' },
    });
    expect(forgedContent.statusCode).toBe(401);
  });

  it('clears BOTH TV credential storage keys and dispatches TV_CREDENTIAL_REVOKED_EVENT when a /tv room credential is revoked', async () => {
    const store = new Map();
    const events = [];
    const fakeStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const prevWin = globalThis.window;
    const prevStorage = globalThis.localStorage;
    globalThis.localStorage = fakeStorage;
    globalThis.window = {
      location: { pathname: '/commander/displays/waitlist', search: '?device_id=tv-abc123&venue_id=12' },
      localStorage: fakeStorage,
      dispatchEvent: (ev) => { events.push(ev); },
    };
    try {
      dcClient.storeDeviceCredential('12', 'revoked-short-token', null, null);
      store.set('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-abc123', venue_id: '12' }));

      const fakeSend = async () => ({
        status: 401,
        clone: () => ({
          json: async () => ({ success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }),
        }),
      });
      const res = await dcClient.fetchWithTvCredential('/api/commander/displays/takeover?venue_id=12', {}, fakeSend);
      expect(res.status).toBe(401);
      expect(dcClient.getDeviceCredential('12', null)).toBe('');
      expect(store.get('commander_paired_tv_v1')).toBeUndefined();
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe(dcClient.TV_CREDENTIAL_REVOKED_EVENT);
      expect(events[0].detail?.source).toBe('tv_short');
    } finally {
      globalThis.window = prevWin;
      globalThis.localStorage = prevStorage;
    }
  });

  it('renews paired TV credentials without revoking the original identity and rejects forged/tablet/deleted callers', async () => {
    const oldToken = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-renew1',
      version: 0,
      issued_at: Date.now() - 179 * 24 * 60 * 60 * 1000,
    });
    const oldParsed = dc.parseDeviceCredential(oldToken);
    currentDb.tables.commander_table_displays.push({
      id: 'disp-renew-1',
      venue_id: 12,
      device_id: 'tv-12-renew1',
      device_name: 'Renew Wall TV',
      device_type: 'tv',
      display_mode: 'waitlist',
      rotation_screens: ['waitlist'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: { pairing_id: oldParsed.credential.pairing_id },
    });

    // Security boundaries: GET -> 405, forged -> 401, tablet -> 403
    expect((await call(renewCredHandler, { method: 'GET' })).statusCode).toBe(405);
    expect((await call(renewCredHandler, {
      method: 'POST',
      headers: { 'x-device-credential': 'forged.signature' },
    })).statusCode).toBe(401);

    const tabletToken = dc.signDeviceCredential({
      kind: 'tablet',
      venue_id: 12,
      table_number: 4,
      version: 0,
    });
    expect((await call(renewCredHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tabletToken },
    })).statusCode).toBe(403);

    // A lost response leaves the original valid identity usable; no pairing rotation.
    const renewRes = await call(renewCredHandler, {
      method: 'POST',
      headers: { 'x-device-credential': oldToken },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.data.device_id).toBe('tv-12-renew1');
    expect(renewRes.body.data.kind).toBe('tv');
    const newToken = renewRes.body.data.device_credential;
    expect(typeof newToken).toBe('string');
    expect(newToken).not.toBe(oldToken);

    const newCheck = await dc.checkDeviceCredential(newToken, harness.client());
    expect(newCheck.error).toBeUndefined();
    expect(newCheck.device?.device_id).toBe('tv-12-renew1');

    const oldCheck = await dc.checkDeviceCredential(oldToken, harness.client());
    expect(oldCheck.error).toBeUndefined();
    expect(newCheck.device?.pairing_id).toBe(oldCheck.device?.pairing_id);

    // /tv kiosk credential (pairing_id: tv-*) also renews cleanly
    currentDb.tables.commander_table_displays.push({
      id: 'disp-renew-short',
      venue_id: 12,
      device_id: 'tv-k7m4p2',
      device_name: 'Fire Stick Short',
      device_type: 'tv',
      display_mode: 'live_clock',
      rotation_screens: ['live_clock'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: {},
    });
    const shortToken = dc.signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      version: 0,
      pairing_id: 'tv-k7m4p2',
      issued_at: Date.now() - 179 * 86400000,
    });
    const shortRenew = await call(renewCredHandler, {
      method: 'POST',
      headers: { 'x-device-credential': shortToken },
    });
    expect(shortRenew.statusCode).toBe(200);
    expect(shortRenew.body.data.kind).toBe('kiosk');

    // Client helper skips renewal outside the 30-day window and renews inside it
    const now = Date.now();
    expect(dcClient.shouldRenewTvCredential(new Date(now + 90 * 864e5).toISOString(), now)).toBe(false);
    expect(dcClient.shouldRenewTvCredential(new Date(now + 10 * 864e5).toISOString(), now)).toBe(true);
    expect(dcClient.shouldRenewTvCredential(new Date(now - 1000).toISOString(), now)).toBe(false);

    const store = new Map();
    const fakeStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const prevWin = globalThis.window;
    const prevStorage = globalThis.localStorage;
    globalThis.localStorage = fakeStorage;
    globalThis.window = { localStorage: fakeStorage };
    try {
      dcClient.setTvCredential({
        token: newToken,
        device_id: 'tv-12-renew1',
        venue_id: '12',
        device_name: 'Renew Wall TV',
        expires_at: new Date(now + 5 * 864e5).toISOString(),
      });
      let calledUrl = '';
      const clientRenew = await dcClient.renewStoredTvCredential({
        deviceId: 'tv-12-renew1',
        venueId: '12',
        now,
        fetchImpl: async (url) => {
          calledUrl = url;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                device_credential: 'rotated-fresh-token',
                device_id: 'tv-12-renew1',
                venue_id: 12,
                device_name: 'Renew Wall TV',
                expires_at: new Date(now + 180 * 864e5).toISOString(),
              },
            }),
          };
        },
      });
      expect(calledUrl).toBe('/api/commander/displays/renew-credential');
      expect(clientRenew.renewed).toBe(true);
      expect(dcClient.getTvCredential('tv-12-renew1')?.token).toBe('rotated-fresh-token');
    } finally {
      globalThis.window = prevWin;
      globalThis.localStorage = prevStorage;
    }
  });

  it('supports Unpair Stick (Keep Settings) via PATCH action: unpair_stick and auto-revokes previous stick when re-pairing via invite', async () => {
    const t0 = Date.now() - 30_000;
    const firstToken = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-keep1',
      version: 0,
      issued_at: t0,
    });
    const firstParsed = dc.parseDeviceCredential(firstToken);
    currentDb.tables.commander_table_displays.push({
      id: 'disp-keep-1',
      venue_id: 12,
      device_id: 'tv-12-keep1',
      device_name: 'High Limit Wall TV',
      device_type: 'tv',
      display_mode: 'rotation',
      rotation_screens: ['waitlist', 'high_hand'],
      rotation_interval: 45,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: {
        pairing_id: firstParsed.credential.pairing_id,
        rotation_deg: 90,
        overscan_pct: 2,
        text_scale: 125,
        audio_chimes: true,
      },
    });

    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Unpair Stick revokes the stick credential while keeping all saved settings intact
    const unpairRes = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-keep1' },
      headers: mgrHeaders,
      body: { action: 'unpair_stick' },
    });
    expect(unpairRes.statusCode).toBe(200);
    expect(unpairRes.body.data.unpaired).toBe(true);
    expect(unpairRes.body.data.display.is_online).toBe(false);
    expect(unpairRes.body.data.display.config.pairing_id).toBeUndefined();
    expect(unpairRes.body.data.display.config.rotation_deg).toBe(90);
    expect(unpairRes.body.data.display.config.overscan_pct).toBe(2);
    expect(unpairRes.body.data.display.config.text_scale).toBe(125);
    expect(unpairRes.body.data.display.rotation_screens).toEqual(['waitlist', 'high_hand']);

    // Old stick token is immediately revoked
    expect((await dc.checkDeviceCredential(firstToken, harness.client())).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    // 2. Re-pair replacement stick #2 via invite, then re-pair stick #3 -> stick #2 auto-revoked!
    const inv2 = await call(pairHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { action: 'create_invite', venue_id: 12, device_id: 'tv-12-keep1', reuse_existing: true },
    });
    expect(inv2.statusCode).toBe(201);
    const red2 = await call(pairHandler, {
      method: 'POST',
      body: { action: 'redeem_invite', invite_token: inv2.body.data.invite_token },
    });
    expect(red2.statusCode).toBe(200);
    const stick2Token = red2.body.data.device_credential;

    const inv3 = await call(pairHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { action: 'create_invite', venue_id: 12, device_id: 'tv-12-keep1', reuse_existing: true },
    });
    expect(inv3.statusCode).toBe(201);
    const red3 = await call(pairHandler, {
      method: 'POST',
      body: { action: 'redeem_invite', invite_token: inv3.body.data.invite_token },
    });
    expect(red3.statusCode).toBe(200);
    const stick3Token = red3.body.data.device_credential;

    expect((await dc.checkDeviceCredential(stick2Token, harness.client())).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect((await dc.checkDeviceCredential(stick3Token, harness.client())).error).toBeUndefined();
  });

  it('validates and persists text_scale, rotation_deg, overscan_pct across config/pair/manual routes and supports cross-VLAN /tv?v= discovery', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Manual POST /api/displays persists rotation_deg, overscan_pct, text_scale and rejects invalid text_scale
    const badManual = await call(displaysHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, device_id: 'tv-12-badscale', text_scale: 175 },
    });
    expect(badManual.statusCode).toBe(400);

    const goodManual = await call(displaysHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        device_id: 'tv-12-preset1',
        device_name: 'Portrait Lobby TV',
        display_mode: 'waitlist',
        rotation_deg: 90,
        overscan_pct: 2,
        text_scale: 112,
      },
    });
    expect(goodManual.statusCode).toBe(201);
    expect(goodManual.body.data.display.config).toMatchObject({
      rotation_deg: 90,
      orientation: 'portrait',
      overscan_pct: 2,
      text_scale: 112,
    });

    // 2. PATCH /config updates text_scale cleanly and rejects invalid scale
    const patchBad = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-preset1' },
      headers: mgrHeaders,
      body: { text_scale: 99 },
    });
    expect(patchBad.statusCode).toBe(400);

    const patchGood = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-preset1' },
      headers: mgrHeaders,
      body: { text_scale: 125 },
    });
    expect(patchGood.statusCode).toBe(200);
    expect(patchGood.body.data.display.config.text_scale).toBe(125);

    // 3. Cross-VLAN /tv?v=12 announce from a completely different IP is discoverable ONLY by venue 12
    const annVlan = await call(pairHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.250' },
      body: {
        action: 'announce',
        source: 'tv_short',
        venue_id: 12,
        preferred_code: 'V9N3Q5',
        preferred_device_id: 'tv-v9n3q5',
      },
    });
    expect(annVlan.statusCode).toBe(201);
    expect(annVlan.body.data.venue_scoped).toBe(true);

    const disc12 = await call(pairHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { ...(await staffHeader(MANAGER_A)), 'x-forwarded-for': '198.51.100.1' },
    });
    expect(disc12.statusCode).toBe(200);
    expect(disc12.body.data.discovered.find((d) => d.code === 'V9N3Q5')?.match_reason).toBe('room_link');

    const disc34 = await call(pairHandler, {
      method: 'GET',
      query: { venue_id: '34' },
      headers: { ...(await staffHeader(MANAGER_B)), 'x-forwarded-for': '198.51.100.1' },
    });
    expect(disc34.statusCode).toBe(200);
    expect(disc34.body.data.discovered.some((d) => d.code === 'V9N3Q5')).toBe(false);
  });
});
