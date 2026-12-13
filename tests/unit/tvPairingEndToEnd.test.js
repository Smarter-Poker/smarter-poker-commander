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
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn(), captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const tvPairing = await import('../../src/lib/commander/tvPairing');
const { default: pairHandler } = await import('../../pages/api/displays/pair.js');
const { default: displaysHandler } = await import('../../pages/api/displays/index.js');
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
const { default: deviceTokenHandler } = await import('../../pages/api/dealer/device-token.js');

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
  });
  installDeskRpc(db);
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
    expect(claimWithoutAction.statusCode).toBe(200);
    expect(claimWithoutAction.body.data.paired).toBe(true);
    expect(claimWithoutAction.body.data.display.config.rotation_deg).toBe(90);
    expect(claimWithoutAction.body.data.display.config.overscan_pct).toBe(3);

    const pollAfterCrossClaim = await call(pairHandler, {
      method: 'POST',
      body: { action: 'poll', code, poll_secret },
    });
    expect(pollAfterCrossClaim.statusCode).toBe(200);
    expect(pollAfterCrossClaim.body.data.status).toBe('paired');
    expect(typeof pollAfterCrossClaim.body.data.device_credential).toBe('string');

    // Direction 2: /tv displays a locally generated 6-char code with no announce beacon; staff claims WITH action='claim'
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
    expect(claimWithAction.statusCode).toBe(201);
    expect(claimWithAction.body.data.paired).toBe(true);
    expect(claimWithAction.body.data.code).toBe('Q7W8E9');

    const tvPickup = await call(pairHandler, {
      method: 'GET',
      query: { code: 'Q7W8E9', device_id: 'tv-q7w8e9' },
    });
    expect(tvPickup.statusCode).toBe(200);
    expect(tvPickup.body.data.paired).toBe(true);
    expect(tvPickup.body.data.device_id).toBe('tv-q7w8e9');
    expect(typeof tvPickup.body.data.device_credential).toBe('string');
    const savedStickRow = harness.db.tables.commander_table_displays.find((d) => d.device_id === 'tv-q7w8e9');
    expect(savedStickRow.config.rotation_deg).toBe(270);
    expect(savedStickRow.config.overscan_pct).toBe(4);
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
      // Case 1: unified TV credential store ('tv')
      clientMod.setTvCredential({
        token: 'tok-tv-1',
        venue_id: '12',
        device_id: 'tv-unit-1',
        device_name: 'Unit TV 1',
      });
      await clientMod.fetchWithTvCredential('/api/commander/displays/takeover?venue_id=12', {}, fakeSend);
      expect(clientMod.getTvCredential('tv-unit-1')).toBeNull();
      expect(dispatched.some((e) => e.type === clientMod.TV_CREDENTIAL_REVOKED_EVENT)).toBe(true);

      // Case 2: legacy room credential store ('room') + commander_paired_tv_v1 mirror
      dispatched.length = 0;
      globalThis.window.location = { pathname: '/commander/displays/waitlist', search: '?venue_id=12' };
      clientMod.storeDeviceCredential('12', 'tok-room-1', null, null);
      fakeStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-unit-2', venue_id: 12 }));
      await clientMod.fetchWithTvCredential('/api/commander/displays/takeover?venue_id=12', {}, fakeSend);
      expect(clientMod.getDeviceCredential('12', null)).toBe('');
      expect(fakeStorage.getItem('commander_paired_tv_v1')).toBeNull();
      expect(dispatched.some((e) => e.type === clientMod.TV_CREDENTIAL_REVOKED_EVENT && e.detail?.source === 'room')).toBe(true);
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
