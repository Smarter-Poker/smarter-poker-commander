/**
 * WAVE T PERMANENT LAW & REGRESSION TEST SUITE (2026-12-03)
 *
 * Verifies every Wave T capability end-to-end:
 *  1. End-to-End WebPush Delivery (sw.js push/notificationclick + RFC 8292 VAPID ES256 +
 *     RFC 8291 AES-128-GCM encryption + graceful unconfigured skip + 404/410 pruning + route wiring)
 *  2. Closed-Loop Social Feed Auto-Publishing (PII redaction First L., idempotency, event formatting,
 *     Fill-This-Table dual broadcast route & floor/high-hand/tournament wiring)
 *  3. Self-Serve Distribution Health, Atomic Venue/Social Provisioning & Embed Widget HTML
 *  4. Waitlist Anti-Ghosting (Haversine GPS / Floor QR check-in, +15m extension cap, reliability badge)
 *     & Typed Floor Dispatch Requests (chip_runner, food_drink, seat_change, table_transfer)
 *  5. Next-Tier Ops & Compliance (Table Balance Advisor, Dealer 30m Push Rotation,
 *     W-2G $5k / Title 31 $3k MTL / $10k CTR Compliance Guard + Regulatory ZIP bundling,
 *     Room Intelligence Analytics, Home Game Exact-Address Privacy Shield)
 *  6. API Hygiene, Lazy-Loaded UI Wiring & Zero Client Crypto Polyfill Contracts
 */
import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  isWebPushConfigured,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  sendWebPushNotification,
  sendWebPushToPlayer,
} from '../../src/lib/commander/webPushSender.js';

import {
  redactPlayerNameForSocial,
  formatSocialEventPost,
  publishVenueSocialEvent,
} from '../../src/lib/commander/socialAutoPost.js';

import {
  evaluateDistributionHealth,
  buildEmbedWidgetHtml,
} from '../../pages/api/distribution/health.js';
import { generateCanonicalSlug } from '../../pages/api/distribution/sync.js';

import {
  haversineDistanceMeters,
  generateVenueFloorQrToken,
  verifyFloorQrToken,
  computeArrivalReliability,
} from '../../pages/api/waitlist/checkin.js';
import {
  FLOOR_REQUEST_TYPES,
  mapFloorCallToRequest,
} from '../../pages/api/floor/requests.js';

import {
  computeTournamentBalancePlan,
  computeCashBalancePlan,
  computeTableBalancePlan,
} from '../../src/lib/commander/tableBalanceAdvisor.js';

import {
  calculateStringRotation,
  generatePushSchedule,
  summarizeShiftDowns,
} from '../../src/lib/commander/dealerRotation.js';

import {
  W2G_NET_WIN_THRESHOLD,
  TITLE31_MTL_THRESHOLD,
  TITLE31_CTR_THRESHOLD,
  evaluateW2GTournamentPayout,
  evaluateTournamentPayoutCompliance,
  evaluateTitle31DailyCash,
  buildComplianceSummary,
} from '../../src/lib/commander/complianceGuard.js';

import { computeRoomIntelligence } from '../../pages/api/analytics/room-intelligence.js';
import { applyHomeGameAddressShield } from '../../pages/api/home-games/approve-rsvp.js';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function generateTestVapidKeyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  // 2026-12-08: ECDH#getPrivateKey() returns the scalar WITHOUT leading zero
  // bytes, so about 1 key in 256 came back 31 bytes long and the sender
  // (correctly) refused it as "Expected 32-Byte P-256 Scalar". That made this
  // file fail at random in the required check. A VAPID private key is the
  // fixed-width 32-byte scalar, so left-pad it to that width.
  const scalar = ecdh.getPrivateKey();
  const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
  return {
    publicKey: b64url(ecdh.getPublicKey()),
    privateKey: b64url(privateKey),
    rawPublic: ecdh.getPublicKey(),
  };
}

function generateTestSubscriberKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: b64url(ecdh.getPublicKey()),
    auth: b64url(crypto.randomBytes(16)),
  };
}

describe('Wave T.1 — End-to-End WebPush Delivery', () => {
  it('public/sw.js handles push JSON/text payloads and notificationclick focus/openWindow', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("self.addEventListener('push'");
    expect(sw).toContain("self.addEventListener('notificationclick'");
    expect(sw).toContain('showNotification');
    expect(sw).toContain('openWindow');
    expect(sw).toContain('event.data.json()');
    expect(sw).toContain('event.data.text()');
  });

  it('webPushSender returns graceful vapid_unconfigured when VAPID env vars are absent', async () => {
    expect(isWebPushConfigured({})).toBe(false);
    const single = await sendWebPushNotification(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: generateTestSubscriberKeys() },
      { title: 'Test', body: 'Hello' },
      { env: {} }
    );
    expect(single).toEqual({ ok: false, sent: 0, skipped: 'vapid_unconfigured' });

    const playerRes = await sendWebPushToPlayer(null, {
      venueId: 10,
      waitlistEntryId: '00000000-0000-4000-8000-000000000001',
      payload: { title: 'Seat Ready' },
      options: { env: {} },
    });
    expect(playerRes).toEqual({ sent: 0, skipped: 'vapid_unconfigured' });
  });

  it('buildVapidAuthHeader produces a cryptographically verifiable RFC 8292 ES256 JWT', () => {
    const vapid = generateTestVapidKeyPair();
    const res = buildVapidAuthHeader({
      endpoint: 'https://fcm.googleapis.com/fcm/send/token-123',
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: 'mailto:ops@smarter.poker',
    });

    expect(res.authorization).toMatch(/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/);
    const [hdrB64, payB64, sigB64] = res.jwt.split('.');
    const header = JSON.parse(Buffer.from(hdrB64, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(payB64, 'base64url').toString('utf8'));
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(payload.aud).toBe('https://fcm.googleapis.com');
    expect(payload.sub).toBe('mailto:ops@smarter.poker');

    const pubJwk = {
      kty: 'EC',
      crv: 'P-256',
      x: b64url(vapid.rawPublic.subarray(1, 33)),
      y: b64url(vapid.rawPublic.subarray(33, 65)),
    };
    const pubKeyObj = crypto.createPublicKey({ key: pubJwk, format: 'jwk' });
    const sigBuf = Buffer.from(sigB64, 'base64url');
    expect(sigBuf.length).toBe(64);
    const verified = crypto.verify(
      'sha256',
      Buffer.from(`${hdrB64}.${payB64}`, 'utf8'),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      sigBuf
    );
    expect(verified).toBe(true);
  });

  it('encryptWebPushPayload builds valid RFC 8291 aes128gcm binary framing', () => {
    const subKeys = generateTestSubscriberKeys();
    const msg = { title: 'Your Seat Is Ready!', body: 'Table 4 Seat 2' };
    const enc = encryptWebPushPayload(msg, subKeys);

    expect(enc.contentEncoding).toBe('aes128gcm');
    expect(enc.salt.length).toBe(16);
    expect(enc.serverPublicKey.length).toBe(65);
    expect(enc.serverPublicKey[0]).toBe(0x04);
    // Header (86) + plaintext + delimiter (1) + GCM auth tag (16)
    const plainBytes = Buffer.byteLength(JSON.stringify(msg), 'utf8');
    expect(enc.body.length).toBe(86 + plainBytes + 1 + 16);
    expect(enc.body.readUInt32BE(16)).toBe(4096);
    expect(enc.body.readUInt8(20)).toBe(65);
  });

  it('sendWebPushToPlayer dispatches encrypted push and prunes HTTP 410 expired subscriptions', async () => {
    const vapid = generateTestVapidKeyPair();
    const subKeys = generateTestSubscriberKeys();
    const updatedDeskPayloads = [];

    const mockSupabase = {
      from(table) {
        if (table === 'commander_venue_settings') {
          return {
            select() { return this; },
            eq() { return this; },
            maybeSingle: async () => ({
              data: {
                venue_id: 55,
                desk_customization: {
                  tc_config: {
                    push_subscriptions: [
                      {
                        endpoint_hash: 'h-live',
                        endpoint: 'https://fcm.googleapis.com/fcm/send/live',
                        keys: subKeys,
                        waitlist_entry_id: 'wl-1',
                      },
                      {
                        endpoint_hash: 'h-dead',
                        endpoint: 'https://fcm.googleapis.com/fcm/send/dead',
                        keys: subKeys,
                        waitlist_entry_id: 'wl-1',
                      },
                    ],
                  },
                },
              },
              error: null,
            }),
          };
        }
        return {
          select() { return this; },
          eq() { return this; },
          limit: async () => ({ data: [], error: null }),
        };
      },
      // The prune patches only tc_config.push_subscriptions through
      // fn_commander_desk_patch (2026-12-10, lane CMD-RPC).
      rpc: async (fn, args) => {
        if (fn !== 'fn_commander_desk_patch') return { data: null, error: null };
        updatedDeskPayloads.push(args);
        return { data: { ok: true, updated_at: '2026-12-10T18:00:01.000Z' }, error: null };
      },
    };

    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/dead')) return { ok: false, status: 410 };
      return { ok: true, status: 201 };
    });

    const result = await sendWebPushToPlayer(mockSupabase, {
      venueId: 55,
      waitlistEntryId: 'wl-1',
      payload: { title: 'Seat Ready', body: 'Table 2' },
      options: {
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
        fetchImpl,
      },
    });

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.expired_removed).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(updatedDeskPayloads.length).toBe(1);
    expect(updatedDeskPayloads[0].p_path).toEqual(['tc_config', 'push_subscriptions']);
    const remaining = updatedDeskPayloads[0].p_value;
    expect(remaining.map((s) => s.endpoint_hash)).toEqual(['h-live']);
  });

  it('wires non-blocking WebPush delivery into waitlist calls and tournament break/notify routes', () => {
    expect(read('pages/api/waitlist/call.js')).toContain('sendWebPushToPlayer');
    expect(read('pages/api/waitlist/[id]/call.js')).toContain('sendWebPushToPlayer');
    expect(read('pages/api/tournaments/[id]/break-table.js')).toContain('sendWebPushToPlayer');
    expect(read('pages/api/tournaments/[id]/notify.js')).toContain('sendWebPushToVenue');
  });
});

describe('Wave T.2 — Social Feed Auto-Publishing & Fill-This-Table Broadcast', () => {
  it('redacts player names to First L. and strips phone/email PII', () => {
    expect(redactPlayerNameForSocial('Daniel Alexander Bekavac')).toBe('Daniel B.');
    expect(redactPlayerNameForSocial('Sarah Connor')).toBe('Sarah C.');
    expect(redactPlayerNameForSocial('Phil')).toBe('Phil');
    expect(redactPlayerNameForSocial('John Doe 555-123-4567 john@example.com')).toBe('John D.');
    expect(redactPlayerNameForSocial('')).toBe('Player');
  });

  it('formats all supported social event types cleanly with redacted winner names', () => {
    const hh = formatSocialEventPost('high_hand_winner', {
      high_hand_id: 'hh-1',
      player_name: 'Marcus Aurelius',
      prize_amount: 500,
      hand_description: 'Quad Aces',
      table_number: 7,
      venue_name: 'Bellagio Room',
    });
    expect(hh.content).toContain('Marcus A.');
    expect(hh.content).not.toContain('Aurelius');
    expect(hh.content).toContain('$500');
    expect(hh.content_type).toBe('event');

    const blast = formatSocialEventPost('fill_table_blast', {
      venue_id: 9,
      stakes: '2/5',
      game_type: 'PLO',
      players_needed: 2,
      dedup_bucket: 100,
    });
    expect(blast.content).toContain('Need 2 Players To Start 2/5 PLO');
  });

  it('publishVenueSocialEvent is idempotent and deduplicates repeated event keys', async () => {
    const inserted = [];
    const mockSupabase = {
      from(table) {
        if (table === 'social_pages') {
          return {
            select() { return this; },
            eq() { return this; },
            limit: async () => ({
              data: [{ id: 'page-1', owner_id: 'owner-1', slug: 'club-alpha', name: 'Club Alpha', is_public: true }],
              error: null,
            }),
          };
        }
        if (table === 'social_page_posts') {
          return {
            select() { return this; },
            eq() { return this; },
            filter(_col, _op, val) {
              this._filterVal = val;
              return this;
            },
            limit: async function () {
              const found = inserted.filter((p) => p.metadata?.commander_event_key === this._filterVal);
              return { data: found, error: null };
            },
            insert(row) {
              const saved = { id: `post-${inserted.length + 1}`, ...row };
              inserted.push(saved);
              return {
                select() { return this; },
                maybeSingle: async () => ({ data: saved, error: null }),
              };
            },
          };
        }
        return {};
      },
    };

    const first = await publishVenueSocialEvent(mockSupabase, {
      venueId: 12,
      eventType: 'interest_launched',
      data: { game_id: 'g-1', stakes: '1/3', game_type: 'nlh', table_number: 4, called_count: 6 },
    });
    const second = await publishVenueSocialEvent(mockSupabase, {
      venueId: 12,
      eventType: 'interest_launched',
      data: { game_id: 'g-1', stakes: '1/3', game_type: 'nlh', table_number: 4, called_count: 6 },
    });

    expect(first.published).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(second.published).toBe(true);
    expect(second.deduplicated).toBe(true);
    expect(inserted.length).toBe(1);
  });

  it('publishes game, high hand, fill-table and official tournament updates to the social feed', () => {
    expect(read('pages/api/games/launch-interest.js')).toContain('publishVenueSocialEvent');
    expect(read('pages/api/high-hands/[id].js')).toContain('publishVenueSocialEvent');
    for (const path of ['[id]/payout', '[id]/clock', '[id]/eliminate', '[id]']) {
      expect(read('pages/api/tournaments/' + path + '.js')).toContain('await publishTournamentCoverage(');
    }
    const coverage = read('src/lib/commander/tournamentCoverage.js');
    expect(coverage).toContain("from('social_page_posts')");
    expect(coverage).toContain('publication_key: key');
    expect(coverage).toContain('readAutomationPause(db, venueId)');
    const fillTable = read('pages/api/broadcasts/fill-table.js');
    expect(fillTable).toContain('publishVenueSocialEvent');
    expect(fillTable).toContain('sendWebPushToVenue');
    expect(fillTable).toContain('guardStaff');
  });
});

describe('Wave T.3 — Distribution Health, Atomic Sync & Embed Widget', () => {
  it('computes health score, Poker Near Me link, Club Page link, and embed widget HTML', () => {
    const h = evaluateDistributionHealth({
      venue: { id: 42, name: 'Austin Card House', commander_enabled: true, latitude: 30.2672, longitude: -97.7431 },
      socialPage: { id: 'sp-1', slug: 'austin-card-house', is_public: true },
      activeGamesCount: 3,
      waitlistCount: 8,
    });

    expect(h.score).toBe(100);
    expect(h.status).toBe('healthy');
    expect(h.poker_near_me_url).toBe('/hub/venues/42');
    expect(h.social_page_url).toBe('/hub/social-pages/austin-card-house');
    expect(h.embed_url).toBe('https://smarter.poker/embed/club/austin-card-house');
    expect(h.embed_html).toContain('https://smarter.poker/embed/club/austin-card-house');
    expect(buildEmbedWidgetHtml('my-room', 'My Room')).toContain('<iframe');
  });

  it('generateCanonicalSlug creates clean URL-safe slugs and sync preserves custom slugs by default', () => {
    expect(generateCanonicalSlug("Dan's Poker Club & Lounge!", 7)).toBe('dan-s-poker-club-lounge');
    expect(generateCanonicalSlug('   ', 99)).toBe('poker-club-99');
    const syncSrc = read('pages/api/distribution/sync.js');
    expect(syncSrc).toContain('force_slug_update');
    expect(syncSrc).toContain('commander_enabled: true');
  });

  it('system-info.js lazy-loads DistributionHealthCard via next/dynamic ssr: false', () => {
    const sysInfo = read('pages/commander/system-info.js');
    expect(sysInfo).toContain("import('../../src/components/commander/system/SystemInfoDetails')");
    expect(sysInfo).toContain('<SystemInfoDetails');
    const details = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(details).toMatch(/DistributionHealthCard\s*=\s*dynamic\([\s\S]*?\.\.\/DistributionHealthCard['"][\s\S]*?ssr:\s*false/);
    expect(details).toContain('<DistributionHealthCard />');
  });
});

describe('Wave T.4 — Waitlist Anti-Ghosting & Floor Dispatch Requests', () => {
  it('computes accurate Haversine GPS distance, verifies floor QR tokens, and scores arrival reliability', () => {
    expect(haversineDistanceMeters(30.2672, -97.7431, 30.2672, -97.7431)).toBe(0);
    const nearby = haversineDistanceMeters(30.2672, -97.7431, 30.2681, -97.7431);
    expect(nearby).toBeGreaterThan(80);
    expect(nearby).toBeLessThan(150);
    const far = haversineDistanceMeters(30.2672, -97.7431, 30.35, -97.7431);
    expect(far).toBeGreaterThan(5000);

    // 2026-12-10 (CMD-F): the signed code needs the environment secret; the
    // constant fallback this used to exercise is gone.
    const priorSecret = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = 'wave-t-floor-qr-test-secret';
    const token = generateVenueFloorQrToken(18);
    expect(verifyFloorQrToken(token, 18)).toBe(true);
    expect(verifyFloorQrToken(token, 99)).toBe(false);
    if (priorSecret === undefined) delete process.env.SUPABASE_JWT_SECRET; else process.env.SUPABASE_JWT_SECRET = priorSecret;
    expect(generateVenueFloorQrToken(18)).toBe(priorSecret === undefined ? null : generateVenueFloorQrToken(18, priorSecret));
    expect(verifyFloorQrToken('SMARTER-CHECKIN-18', 18)).toBe(true);
    expect(verifyFloorQrToken('BAD-TOKEN', 18)).toBe(false);

    const reliable = computeArrivalReliability([
      { status: 'seated' },
      { status: 'seated' },
      { status: 'seated' },
      { status: 'seated' },
    ]);
    expect(reliable.badge).toBe('reliable');
    expect(reliable.show_rate_pct).toBe(100);

    const caution = computeArrivalReliability([
      { status: 'no_show' },
      { status: 'no_show' },
      { status: 'seated' },
    ]);
    expect(caution.badge).toBe('caution');
    expect(caution.show_rate_pct).toBe(33);
  });

  it('floor/requests supports all 4 dispatch types and round-trips tags cleanly', () => {
    expect(Object.keys(FLOOR_REQUEST_TYPES).sort()).toEqual([
      'chip_runner',
      'food_drink',
      'seat_change',
      'table_transfer',
    ]);
    const mapped = mapFloorCallToRequest({
      id: 'fc-1',
      venue_id: 1,
      table_number: 5,
      reason: 'table_change',
      description: '[TABLE_TRANSFER] Seat 3 · To Table 8',
      priority: 'high',
      status: 'pending',
    });
    expect(mapped.request_type).toBe('table_transfer');
    expect(mapped.details).toBe('Seat 3 · To Table 8');

    const wlStatus = read('pages/commander/waitlist/status/[id].js');
    expect(wlStatus).toContain('/api/commander/waitlist/checkin');
    expect(wlStatus).toContain('On My Way (+15m)');
    expect(wlStatus).toContain("I'm Here - Check In");

    const floorCalls = read('pages/commander/floor-calls.js');
    expect(floorCalls).toContain("import('../../src/components/commander/FloorRequestsPanel')");
    expect(floorCalls).toContain('<FloorRequestsPanel');
  });
});

describe('Wave T.5 — Table Balance, Dealer Rotation, W-2G/Title 31, Room Intelligence & Home Game Privacy', () => {
  it('tableBalanceAdvisor identifies unbalanced tournament & cash must-move donor/destination seats', () => {
    const tourneyPlan = computeTournamentBalancePlan({
      tables: [
        { table_number: 1, max_seats: 9, button_seat: 2 },
        { table_number: 2, max_seats: 9 },
      ],
      entries: [
        { id: 'e1', table_number: 1, seat_number: 1, player_name: 'P1', status: 'seated' },
        { id: 'e2', table_number: 1, seat_number: 2, player_name: 'P2', status: 'seated' },
        { id: 'e3', table_number: 1, seat_number: 3, player_name: 'P3', status: 'seated' },
        { id: 'e4', table_number: 1, seat_number: 4, player_name: 'P4', status: 'seated' },
        { id: 'e5', table_number: 1, seat_number: 5, player_name: 'P5', status: 'seated' },
        { id: 'e6', table_number: 1, seat_number: 6, player_name: 'P6', status: 'seated' },
        { id: 'e7', table_number: 1, seat_number: 7, player_name: 'P7', status: 'seated' },
        { id: 'e8', table_number: 2, seat_number: 1, player_name: 'P8', status: 'seated' },
        { id: 'e9', table_number: 2, seat_number: 2, player_name: 'P9', status: 'seated' },
        { id: 'e10', table_number: 2, seat_number: 3, player_name: 'P10', status: 'seated' },
      ],
    });
    expect(tourneyPlan.balanced).toBe(false);
    expect(tourneyPlan.spread).toBe(4);
    expect(tourneyPlan.recommendations.length).toBe(2);
    expect(tourneyPlan.recommendations[0].from_table).toBe(1);
    expect(tourneyPlan.recommendations[0].from_seat).toBe(4); // Next BB from button seat 2
    expect(tourneyPlan.recommendations[0].to_table).toBe(2);
    expect(tourneyPlan.recommendations[0].to_seat).toBe(4);

    const cashPlan = computeCashBalancePlan({
      tables: [
        { id: 't1', table_number: 1, max_seats: 9 },
        { id: 't2', table_number: 2, max_seats: 9 },
      ],
      games: [
        { id: 'g1', table_id: 't1', game_type: 'nlh', stakes: '1/3', is_must_move: false, current_players: 7, max_players: 9, status: 'running' },
        { id: 'g2', table_id: 't2', game_type: 'nlh', stakes: '1/3', is_must_move: true, must_move_to: 'g1', current_players: 5, max_players: 9, status: 'running' },
      ],
      seats: [
        { table_number: 1, seat_number: 1, player_name: 'M1', status: 'occupied' },
        { table_number: 1, seat_number: 2, player_name: 'M2', status: 'occupied' },
        { table_number: 1, seat_number: 3, player_name: 'M3', status: 'occupied' },
        { table_number: 1, seat_number: 4, player_name: 'M4', status: 'occupied' },
        { table_number: 1, seat_number: 5, player_name: 'M5', status: 'occupied' },
        { table_number: 1, seat_number: 6, player_name: 'M6', status: 'occupied' },
        { table_number: 1, seat_number: 7, player_name: 'M7', status: 'occupied' },
        { table_number: 2, seat_number: 2, player_name: 'Feeder First', status: 'occupied', seated_at: '2026-12-01T18:00:00Z' },
        { table_number: 2, seat_number: 5, player_name: 'Feeder Second', status: 'occupied', seated_at: '2026-12-01T18:10:00Z' },
      ],
    });
    expect(cashPlan.recommendations.length).toBe(2);
    expect(cashPlan.recommendations[0].type).toBe('cash_must_move');
    expect(cashPlan.recommendations[0].from_table).toBe(2);
    expect(cashPlan.recommendations[0].from_seat).toBe(2);
    expect(cashPlan.recommendations[0].to_table).toBe(1);
    expect(cashPlan.recommendations[0].to_seat).toBe(8);
    expect(computeTableBalancePlan({ mode: 'cash', tables: [], games: [], seats: [] }).balanced).toBe(true);
  });

  it('dealerRotation generates 30m push schedules, string rotations with break slots, and shift down summaries', () => {
    const dealers = [
      { id: 'd1', name: 'Alice', current_status: 'active' },
      { id: 'd2', name: 'Bob', current_status: 'active' },
      { id: 'd3', name: 'Carol', current_status: 'active' },
    ];
    const tables = [
      { table_number: 1, game_type: 'nlh' },
      { table_number: 2, game_type: 'plo' },
    ];
    const string0 = calculateStringRotation({ dealers, tables, stepOffset: 0 });
    expect(string0.string_length).toBe(3);
    expect(string0.break_slots).toBe(1);
    expect(string0.slots.find((s) => s.slot_type === 'break')?.dealer_name).toBe('Carol');

    const schedule = generatePushSchedule({ dealers, tables, shiftMinutes: 120, pushIntervalMinutes: 30 });
    expect(schedule.push_count).toBe(4);
    expect(schedule.pushes[0].duration_minutes).toBe(30);
    // Push 2 rotates Bob onto break
    expect(schedule.pushes[1].assignments.find((s) => s.slot_type === 'break')?.dealer_name).toBe('Bob');

    const summary = summarizeShiftDowns([
      { dealer_id: 'd1', dealer_name: 'Alice', table_number: 1, duration_minutes: 30, hands_dealt: 18, tips_reported: 25, break_after: false, ended_at: '2026-12-01T18:30:00Z' },
      { dealer_id: 'd1', dealer_name: 'Alice', table_number: 2, duration_minutes: 30, hands_dealt: 16, tips_reported: 20, break_after: true, ended_at: '2026-12-01T19:00:00Z' },
    ]);
    expect(summary.total_rotations).toBe(2);
    expect(summary.dealers[0].total_downs).toBe(2);
    expect(summary.dealers[0].total_minutes).toBe(60);
    expect(summary.dealers[0].total_tips_usd).toBe(45);
    expect(summary.dealers[0].breaks_taken).toBe(1);
  });

  it('complianceGuard enforces W-2G ($5,000 net), Title 31 MTL ($3,000), CTR ($10,000) & structuring checks', () => {
    expect(W2G_NET_WIN_THRESHOLD).toBe(5000);
    expect(TITLE31_MTL_THRESHOLD).toBe(3000);
    expect(TITLE31_CTR_THRESHOLD).toBe(10000);

    const w2gHit = evaluateW2GTournamentPayout({ grossPayout: 5500, buyIn: 500, playerName: 'Winner A', tinStatus: 'refused' });
    expect(w2gHit.net_win_usd).toBe(5000);
    expect(w2gHit.w2g_required).toBe(true);
    expect(w2gHit.filing_code).toBe('W2G_REQUIRED');
    // 24% of the FULL tournament winnings ($5,500), not the net (IRS W-2G instructions, Jan 2026).
    expect(w2gHit.backup_withholding_usd).toBe(1320);

    const w2gMiss = evaluateW2GTournamentPayout({ grossPayout: 5200, buyIn: 500, playerName: 'Runner Up' });
    expect(w2gMiss.net_win_usd).toBe(4700);
    expect(w2gMiss.w2g_required).toBe(false);

    const batch = evaluateTournamentPayoutCompliance([
      { player_name: 'First', payout_amount: 12000, total_invested: 1000, finish_position: 1 },
      { player_name: 'Second', payout_amount: 4000, total_invested: 1000, finish_position: 2 },
    ]);
    expect(batch.w2g_flagged_count).toBe(1);

    const t31 = evaluateTitle31DailyCash([
      { player_name: 'High Roller', type: 'buy_in', amount: 6000, payment_method: 'cash' },
      { player_name: 'High Roller', type: 'cash_out', amount: 5000, payment_method: 'cash' },
      { player_name: 'Mid Player', type: 'buy_in', amount: 3500, payment_method: 'cash' },
      { player_name: 'Structurer', type: 'buy_in', amount: 4500, payment_method: 'cash' },
      { player_name: 'Structurer', type: 'buy_in', amount: 4200, payment_method: 'cash' },
      { player_name: 'Card Player', type: 'buy_in', amount: 12000, payment_method: 'card' },
    ]);
    // High Roller: in $6,000 / out $5,000 is no CTR (sides are not added, 31 CFR 1021.313).
    expect(t31.ctr_count).toBe(0);
    expect(t31.mtl_count).toBe(3);
    expect(t31.structuring_alert_count).toBe(1);
    expect(evaluateTitle31DailyCash([{ player_name: 'Whale', type: 'buy_in', amount: 10000, payment_method: 'cash' }]).ctr_count).toBe(0);
    expect(evaluateTitle31DailyCash([{ player_name: 'Whale', type: 'buy_in', amount: 10000.01, payment_method: 'cash' }]).ctr_count).toBe(1);

    const packetSummary = buildComplianceSummary({
      venueId: 1,
      businessDate: '2026-12-02',
      cashTransactions: [{ player_name: 'Whale', type: 'buy_in', amount: 11000, payment_method: 'cash' }],
      tournamentPayouts: [{ player_name: 'Champ', payout_amount: 10000, total_invested: 500 }],
    });
    expect(packetSummary.printable_summary).toContain('W-2G Flagged Payouts: 1');
    expect(packetSummary.printable_summary).toContain('Title 31 CTR Required: 1');

    expect(read('pages/api/tournaments/[id]/payout.js')).toContain('compliance_flags');
    expect(read('pages/api/exports/regulatory-packet.js')).toContain('compliance-thresholds.json');
  });

  it('computeRoomIntelligence computes waitlist abandonment, seat utilization, and table-open velocity', () => {
    const intel = computeRoomIntelligence({
      waitlistRows: [
        { status: 'seated', checked_in_at: '2026-12-02T18:00:00Z' },
        { status: 'seated', checked_in_at: '2026-12-02T18:05:00Z' },
        { status: 'seated', checked_in_at: '2026-12-02T18:10:00Z' },
        { status: 'no_show' },
      ],
      tables: [
        { table_number: 1, max_seats: 9, status: 'in_use' },
        { table_number: 2, max_seats: 9, status: 'available' },
      ],
      games: [
        { status: 'running', current_players: 6, created_at: '2026-12-02T17:50:00Z', started_at: '2026-12-02T18:00:00Z' },
      ],
      seats: [],
      days: 2,
    });
    expect(intel.waitlist.abandonment_rate_pct).toBe(25);
    expect(intel.waitlist.conversion_rate_pct).toBe(75);
    expect(intel.utilization.active_seat_utilization_pct).toBe(66.7);
    expect(intel.velocity.avg_minutes_to_open).toBe(10);
    expect(intel.velocity.tables_opened_per_day).toBe(0.5);
  });

  it('applyHomeGameAddressShield unlocks exact address & gate notes only for the host', () => {
    const game = {
      id: 'hg-1',
      title: 'Friday Night 1/2',
      neighborhood: 'South Congress',
      approximate_lat: 30.25123,
      approximate_lng: -97.75123,
      address: '1234 Secret Oak Ln, Austin TX',
      location_notes: 'Gate code #4499',
      notes_for_attendees: 'Park along west curb',
    };

    const pendingView = applyHomeGameAddressShield(game, { response: 'yes', is_confirmed: false });
    expect(pendingView).toMatchObject({ approximate_lat: 30.25, approximate_lng: -97.75 });
    expect(pendingView.address_unlocked).toBe(false);
    expect(pendingView.address).toBeNull();
    expect(pendingView.location_notes).toBeNull();
    expect(pendingView.notes_for_attendees).toBeNull();
    expect(pendingView.neighborhood).toBe('South Congress');

    const declinedView = applyHomeGameAddressShield(game, { response: 'no', is_confirmed: false });
    expect(declinedView.address_unlocked).toBe(false);
    expect(declinedView.address).toBeNull();

    const approvedView = applyHomeGameAddressShield(game, { response: 'yes', is_confirmed: true });
    expect(approvedView).toMatchObject({ approximate_lat: 30.25, approximate_lng: -97.75 });
    expect(approvedView.address_unlocked).toBe(false);
    expect(approvedView.address).toBeNull();
    expect(approvedView.location_notes).toBeNull();
    expect(approvedView.notes_for_attendees).toBeNull();

    const hostView = applyHomeGameAddressShield(game, null, { isHost: true });
    expect(hostView).toMatchObject({ approximate_lat: 30.25123, approximate_lng: -97.75123 });
    expect(hostView.address_unlocked).toBe(true);
    expect(hostView.address).toBe('1234 Secret Oak Ln, Austin TX');
  });
});

describe('Wave T.6 — Hygiene, Security & Lazy-Loading Contracts', () => {
  const NEW_API_ROUTES = [
    'pages/api/broadcasts/fill-table.js',
    'pages/api/distribution/health.js',
    'pages/api/distribution/sync.js',
    'pages/api/waitlist/checkin.js',
    'pages/api/floor/requests.js',
    'pages/api/tables/balance-advisor.js',
    'pages/api/dealers/rotation.js',
    'pages/api/analytics/room-intelligence.js',
    'pages/api/home-games/approve-rsvp.js',
  ];

  it('every new Wave T API route passes api-hygiene (0/0/0), rate-limiting, and Cache-Control', () => {
    for (const rel of NEW_API_ROUTES) {
      const src = read(rel);
      expect(scanApiHygieneFile(src), rel).toEqual({
        missing_no_store: 0,
        raw_error_leak: 0,
        soft_200_failure: 0,
      });
      expect(src, `${rel} must apply rate limit`).toMatch(/applyRateLimit\s*\(/);
      expect(src, `${rel} must set private no-store`).toMatch(/Cache-Control.*no-store/);
    }
  });

  it('all new Wave T UI components are lazy-loaded via next/dynamic and never import Node crypto', () => {
    expect(read('pages/commander/dealers.js')).toContain('DealerRotationSchedulePanel');
    expect(read('pages/commander/analytics.js')).toContain('RoomIntelligencePanel');

    const clientModules = [
      'src/components/commander/DistributionHealthCard.jsx',
      'src/components/commander/FloorRequestsPanel.jsx',
      'src/components/commander/floor/TableBalanceAdvisorDrawer.jsx',
      'src/components/commander/dealers/DealerRotationSchedulePanel.jsx',
      'src/components/commander/analytics/RoomIntelligencePanel.jsx',
      'src/lib/commander/tableBalanceAdvisor.js',
      'src/lib/commander/dealerRotation.js',
      'src/lib/commander/complianceGuard.js',
      'src/lib/commander/socialAutoPost.js',
    ];
    for (const rel of clientModules) {
      const src = read(rel);
      expect(src, `${rel} must not import Node crypto`).not.toMatch(/from\s+['"](?:node:)?crypto['"]/);
    }
  });
});
