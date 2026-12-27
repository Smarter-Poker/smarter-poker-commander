/**
 * Commander Phase-2 Lane 2 Law & Behavioral Suite:
 *   - P2-02 & P2-03: Localhost 127.0.0.1:18100 LAN (:9100) Print & RJ11 Cash-Drawer Bridge + Readiness
 *   - P2-06 & P2-31: Edge-Cached Public Feeds, SQL RPC Analytics Rollups & Calibrated Hazard Wait-Time
 *   - P2-07: Ephemeral Telemetry Retention & Cold Audit Archival Endpoint
 *   - P2-16: Unified Conflict-Aware Offline Outbox & 60-Second Fiber-Cut Emergency Floor Packet
 *   - P2-17: 1-Click Mid-Shift & Post-Outage Room Integrity Self-Audit
 *   - P2-18: Single-Venue Logical Snapshot/Restore, Peak-Friday Harness & 30-Day Credential Watchdog
 *   - P2-19: Role-Based Staff Flight-Simulator & Pre-Activation PIN Certification Gate
 *   - P2-21: Automated Short-Handed (seated <= 5) Dynamic Time-Drop & Comp Multipliers
 *   - P2-22: Smartwatch / Earpiece Actionable Floor-Call Web Push & PATCH Quick Actions
 *   - P2-23: Tournament Dinner-Break Pre-Order & Staggered Pickup Waves
 *   - P2-29: 10-Minute Bravo / PokerAtlas / .tdt Switcher Migration Parsers & Dry-Run Reconciliation
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: (_req, res, opts = {}) => {
    const max = opts.max || 120;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(max - 1));
    res.setHeader('X-RateLimit-Reset', '1900000000');
    return true;
  },
  rateLimit: () => ({ ok: true }),
  provenCallerKey: () => null,
  LIMITS: { read: { max: 120, windowMs: 60000 }, write: { max: 30, windowMs: 60000 }, auth: { max: 10, windowMs: 60000 } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

import {
  ALLOWED_ORIGINS,
  DRAWER_KICK_PIN0,
  isValidPrivateLanIpv4,
  validatePrinterTarget,
  verifyBridgeToken,
  createLanPrintBridgeServer,
} from '../../public/downloads/commander-lan-print-bridge.mjs';
import {
  probeLanPrintBridge,
  sendLanEscPosPrint,
  kickLanCashDrawer,
} from '../../src/lib/commander/lanPrintClient.js';
import {
  createMemoryOutboxStorage,
  enqueueUnifiedOfflineMutation,
  listUnifiedOfflineMutations,
  listUnifiedOutboxConflicts,
  importLegacySurfaceQueues,
  replayUnifiedOfflineOutbox,
  computeUnifiedBackoffMs,
} from '../../src/lib/commander/unifiedOfflineOutbox.js';
import {
  computeShorthandedRates,
  extractVenueShorthandedConfig,
} from '../../src/lib/commander/shorthandedRules.js';
import {
  ROLE_TRAINING_SCENARIOS,
  REQUIRED_DRILL_COUNT,
  TRAINING_CERTIFICATION_REQUIRED_CODE,
  TRAINING_CERTIFICATION_MESSAGE,
  evaluateTrainingDrillSubmission,
  summarizeTrainingProgress,
  denyIfTrainingOnlyStaff,
} from '../../src/lib/commander/trainingCertificationGate.js';
import {
  detectMigrationSource,
  parseSwitcherMigrationInput,
  parseTournamentDirectorTdt,
  normalizeMigrationPhone,
  normalizeMigrationDob,
} from '../../src/lib/commander/migrationParsers.js';
import { buildEmergencyPacketPayload } from '../../src/components/commander/shared/EmergencyFloorPacketModal.jsx';

import telemetryRetentionHandler from '../../pages/api/internal/telemetry-retention.js';
import integrityAuditHandler from '../../pages/api/floor/integrity-audit.js';
import venueSnapshotsHandler, {
  computeSnapshotSha256,
  verifySnapshotSha256,
} from '../../pages/api/admin/venue-snapshots.js';
import credentialWatchHandler, {
  inspectCredentialPresence,
  inspectAppleWalletCertificate,
} from '../../pages/api/internal/credential-expiry-watch.js';
import trainingCertHandler from '../../pages/api/staff/training-certification.js';
import dinnerPreordersHandler, {
  selectBalancedPickupWave,
} from '../../pages/api/tournaments/[id]/dinner-preorders.js';
import waitTimeHandler, {
  shouldRecommendEarlyPage,
} from '../../pages/api/ai/wait-time/[venueId].js';
import venueLiveSnapshotHandler from '../../pages/api/public/venue-live-snapshot.js';
import liveClockHandler from '../../pages/api/displays/live-clock.js';
import floorCallsHandler from '../../pages/api/floor-calls.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepoFile = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. P2-03 & P2-02: Universal 127.0.0.1:18100 LAN (:9100) Print & RJ11 Cash-Drawer Bridge', () => {
  it('enforces RFC1918 private LAN IPv4 & TCP :9100 validation while blocking loopback, cloud metadata & hostnames', () => {
    expect(isValidPrivateLanIpv4('192.168.1.210')).toBe(true);
    expect(isValidPrivateLanIpv4('10.20.30.40')).toBe(true);
    expect(isValidPrivateLanIpv4('172.16.5.12')).toBe(true);
    expect(isValidPrivateLanIpv4('172.31.255.254')).toBe(true);

    // Blocked targets
    expect(isValidPrivateLanIpv4('127.0.0.1')).toBe(false);
    expect(isValidPrivateLanIpv4('0.0.0.0')).toBe(false);
    expect(isValidPrivateLanIpv4('169.254.169.254')).toBe(false);
    expect(isValidPrivateLanIpv4('172.32.0.1')).toBe(false);
    expect(isValidPrivateLanIpv4('8.8.8.8')).toBe(false);
    expect(isValidPrivateLanIpv4('printer.local')).toBe(false);

    expect(validatePrinterTarget('192.168.1.50', 9100).ok).toBe(true);
    expect(validatePrinterTarget('192.168.1.50', 22).ok).toBe(false);
    expect(validatePrinterTarget('169.254.169.254', 9100).ok).toBe(false);
    expect(ALLOWED_ORIGINS).toEqual([
      'https://commander.smarter.poker',
      'https://smarter.poker',
      'http://localhost:3001',
      'http://localhost:3000',
    ]);
  });

  it('enforces CORS Origin allowlist, timing-safe X-Bridge-Token, raw ESC/POS stream, and RJ11 ESC p 0 25 250 drawer kick', async () => {
    const token = 'bridge_secret_pairing_token_123456';
    const capturedSockets = [];
    const server = createLanPrintBridgeServer({
      bridgeToken: token,
      writeTcpImpl: async ({ printerIp, port, payloadBuffer }) => {
        capturedSockets.push({ printerIp, port, bytes: Buffer.from(payloadBuffer) });
        return { ok: true, printerIp, port, bytesWritten: payloadBuffer.length };
      },
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Unauthorized Origin rejected 403
      const badOriginRes = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'https://malicious.example.com' },
      });
      expect(badOriginRes.status).toBe(403);

      // 2. Authorized Origin probe via lanPrintClient
      const health = await probeLanPrintBridge({ bridgeToken: token, baseUrl });
      expect(health.available).toBe(true);
      expect(health.paired).toBe(true);

      // 3. Missing / wrong token rejected 401
      const badTok = await sendLanEscPosPrint({
        printerIp: '192.168.10.50',
        payloadBase64: Buffer.from('HELLO RECEIPT\n').toString('base64'),
        bridgeToken: 'wrong_pairing_token_000000',
        baseUrl,
      });
      expect(badTok.ok).toBe(false);
      expect(badTok.status).toBe(401);

      // 4. Valid ESC/POS print over 9100
      const printRes = await sendLanEscPosPrint({
        printerIp: '192.168.10.50',
        payloadBase64: Buffer.from('\x1b@\x1ba\x01TEST RECEIPT\n').toString('base64'),
        bridgeToken: token,
        baseUrl,
      });
      expect(printRes.ok).toBe(true);
      expect(printRes.printed).toBe(true);
      expect(capturedSockets).toHaveLength(1);
      expect(capturedSockets[0].printerIp).toBe('192.168.10.50');
      expect(capturedSockets[0].port).toBe(9100);

      // 5. RJ11 Cash-Drawer Kick sends exact ESC p 0 25 250 (\x1B\x70\x00\x19\xFA)
      const kickRes = await kickLanCashDrawer({
        printerIp: '192.168.10.50',
        bridgeToken: token,
        pin: 0,
        baseUrl,
      });
      expect(kickRes.ok).toBe(true);
      expect(kickRes.kicked).toBe(true);
      expect(capturedSockets).toHaveLength(2);
      expect(capturedSockets[1].bytes.equals(DRAWER_KICK_PIN0)).toBe(true);
      expect([...capturedSockets[1].bytes]).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    expect(verifyBridgeToken(token, token)).toBe(true);
    expect(verifyBridgeToken('short', token)).toBe(false);
    expect(readRepoFile('pages/commander/downloads.js')).toContain('/downloads/commander-lan-print-bridge.mjs');
    expect(readRepoFile('pages/api/cashier/station-check.js')).toContain('lan_print_bridge');
    expect(readRepoFile('pages/api/floor/readiness-check.js')).toContain('lan_print_bridge');
    expect(readRepoFile('docs/runbooks/first-room-device-checklist.md')).toContain('commander-lan-print-bridge.mjs');
  });
});

describe('2. P2-06 & P2-31: Edge-Cached Public Feeds, SQL RPC Rollups & Calibrated Hazard Wait-Time', () => {
  beforeEach(() => {
    harness.reset({
      poker_venues: [{ id: 55, name: 'Cobalt Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', is_active: true, is_suppressed: false }],
      commander_venue_settings: [{ venue_id: 55, room_open: true, desk_customization: {} }],
      commander_games: [{ id: 'g-1', venue_id: 55, game_type: 'nlhe', stakes: '1/3', status: 'running', current_players: 8, max_players: 9, created_at: new Date().toISOString() }],
      commander_waitlist: [
        { id: 'w-1', venue_id: 55, game_type: 'nlhe', stakes: '1/3', status: 'waiting', created_at: new Date().toISOString() },
        { id: 'w-2', venue_id: 55, game_type: 'nlhe', stakes: '1/3', status: 'waiting', created_at: new Date().toISOString() },
        { id: 'w-3', venue_id: 55, game_type: 'nlhe', stakes: '1/3', status: 'waiting', created_at: new Date().toISOString() },
      ],
      commander_waitlist_history: [],
      commander_tournaments: [],
      commander_tables: [],
      commander_table_sessions: [],
      commander_audit_logs: [],
    });
    harness.db.rpcHandlers.commander_estimate_wait_time_hazard = ({ p_venue_id, p_game_type, p_stakes }) => ({
      data: {
        venue_id: p_venue_id,
        game_type: p_game_type,
        stakes: p_stakes,
        queue_depth: 3,
        running_tables: 1,
        p50_minutes: 18,
        p80_minutes: 28,
        range_label: '18-28 Min',
        confidence: 'high',
      },
      error: null,
    });
  });

  it('emits public s-maxage=15 SWR headers on unauthenticated GETs and downgrades to private, no-store when staff/device headers are present', async () => {
    const pubSnap = await call(venueLiveSnapshotHandler, {
      method: 'GET',
      query: { venue_id: '55' },
    });
    expect(pubSnap.statusCode).toBe(200);
    expect(pubSnap.headers['Cache-Control'] || pubSnap.headers['cache-control']).toBe(
      'public, s-maxage=15, stale-while-revalidate=30'
    );
    expect(pubSnap.headers['X-RateLimit-Limit'] || pubSnap.headers['x-ratelimit-limit']).toBe('120');

    const authedSnap = await call(venueLiveSnapshotHandler, {
      method: 'GET',
      query: { venue_id: '55' },
      headers: { 'x-staff-session': '{"id":"s1"}' },
    });
    expect(authedSnap.statusCode).toBe(200);
    expect(authedSnap.headers['Cache-Control'] || authedSnap.headers['cache-control']).toBe('private, no-store');

    const pubClock = await call(liveClockHandler, {
      method: 'GET',
      query: { venue_id: '55' },
    });
    expect(pubClock.statusCode).toBe(200);
    expect(pubClock.headers['Cache-Control'] || pubClock.headers['cache-control']).toBe(
      'public, s-maxage=15, stale-while-revalidate=30'
    );

    const deviceClock = await call(liveClockHandler, {
      method: 'GET',
      query: { venue_id: '55' },
      headers: { 'x-device-credential': 'tv-token' },
    });
    expect(deviceClock.statusCode).toBe(200);
    expect(deviceClock.headers['Cache-Control'] || deviceClock.headers['cache-control']).toBe('private, no-store');
  });

  it('invokes commander_estimate_wait_time_hazard and commander_analytics_venue_rollup RPCs while preserving response shape', async () => {
    const waitRes = await call(waitTimeHandler, {
      method: 'GET',
      query: { venueId: '55', game_type: 'nlhe', stakes: '1/3' },
    });
    expect(waitRes.statusCode).toBe(200);
    expect(waitRes.body.data.p50_minutes).toBe(18);
    expect(waitRes.body.data.p80_minutes).toBe(28);
    expect(waitRes.body.data.range_label).toBe('18-28 Min');
    expect(waitRes.body.data.confidence).toBe('high');
    expect(waitRes.body.data.early_page_recommended).toBe(true);
    expect(Array.isArray(waitRes.body.data.predictions)).toBe(true);
    expect(shouldRecommendEarlyPage({ queueDepth: 1, runningTables: 2, p50Minutes: 10 })).toBe(false);
    expect(shouldRecommendEarlyPage({ queueDepth: 3, runningTables: 1, p50Minutes: 18 })).toBe(true);

    expect(readRepoFile('pages/api/analytics/daily.js')).toContain("rpc('commander_analytics_venue_rollup'");
    expect(readRepoFile('pages/api/analytics/room-intelligence.js')).toContain("rpc('commander_analytics_venue_rollup'");
  });
});

describe('3. P2-07: Ephemeral Telemetry Retention & Cold Audit Archival Endpoint', () => {
  it('enforces constant-time CRON_SECRET / INTERNAL_API_KEY (503 unconfigured, 401 mismatch) and calls commander_prune_ephemeral_telemetry', async () => {
    const origCron = process.env.CRON_SECRET;
    const origInternal = process.env.INTERNAL_API_KEY;
    try {
      delete process.env.CRON_SECRET;
      delete process.env.INTERNAL_API_KEY;

      const unconf = await call(telemetryRetentionHandler, { method: 'POST' });
      expect(unconf.statusCode).toBe(503);

      process.env.CRON_SECRET = 'super_secret_cron_key_for_retention_test';
      const unauth = await call(telemetryRetentionHandler, {
        method: 'POST',
        headers: { authorization: 'Bearer wrong_secret' },
      });
      expect(unauth.statusCode).toBe(401);

      harness.reset({});
      harness.db.rpcHandlers.commander_prune_ephemeral_telemetry = (args) => ({
        data: {
          system_health_deleted: 140,
          print_jobs_deleted: 52,
          rate_limits_deleted: 88,
          audit_logs_archived: 19,
          args,
        },
        error: null,
      });

      const ok = await call(telemetryRetentionHandler, {
        method: 'POST',
        headers: { authorization: 'Bearer super_secret_cron_key_for_retention_test' },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['Cache-Control'] || ok.headers['cache-control']).toBe('private, no-store');
      expect(ok.body.data.system_health_deleted).toBe(140);
      expect(ok.body.data.audit_logs_archived).toBe(19);
    } finally {
      if (origCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origCron;
      if (origInternal === undefined) delete process.env.INTERNAL_API_KEY;
      else process.env.INTERNAL_API_KEY = origInternal;
    }
  });
});

describe('4. P2-16: Unified Conflict-Aware Offline Outbox & 60-Second Emergency Floor Packet', () => {
  it('unifies desk, dealer_tablet, and td queues, backs off on 503, and captures 409 conflicts explicitly', async () => {
    const storage = createMemoryOutboxStorage();
    storage.setItem(
      'commander_offline_write_queue',
      JSON.stringify([{ id: 'legacy-desk-1', venueId: 88, url: '/api/commander/waitlist', method: 'POST', body: { player_name: 'Casey' } }])
    );
    storage.setItem(
      'commander_tablet_offline_q_88_t3',
      JSON.stringify([{ idempotencyKey: 'legacy-tab-1', url: '/api/commander/dealer/player-scan-in', method: 'POST', body: { table_number: 3 } }])
    );
    storage.setItem(
      'commander_tablet_td_outbox_v1_88__td:mtt-9',
      JSON.stringify([{ idempotency_key: 'legacy-td-1', url: '/api/commander/tournaments/mtt-9/eliminate', method: 'POST', body: { entry_id: 'e1' } }])
    );

    const imported = importLegacySurfaceQueues(88, { storage });
    expect(imported.imported).toBe(3);

    const all = listUnifiedOfflineMutations(88, { storage });
    expect(all.map((x) => x.surface)).toEqual(['desk', 'dealer_tablet', 'td']);
    expect(computeUnifiedBackoffMs(1)).toBe(1000);
    expect(computeUnifiedBackoffMs(3)).toBe(4000);

    const seenConflicts = [];
    const replayRes = await replayUnifiedOfflineOutbox(88, {
      storage,
      onConflict: (c) => seenConflicts.push(c),
      fetchImpl: async (endpoint) => {
        if (endpoint.includes('player-scan-in')) {
          return { status: 409, json: async () => ({ error: { code: 'SEAT_OCCUPIED', message: 'Seat Already Taken' } }) };
        }
        return { status: 200, json: async () => ({ success: true }) };
      },
    });
    expect(replayRes.replayed).toBe(2);
    expect(replayRes.conflicts).toBe(1);
    expect(replayRes.remaining).toBe(0);
    expect(seenConflicts).toHaveLength(1);
    expect(listUnifiedOutboxConflicts(88, { storage })[0].conflictCode).toBe('SEAT_OCCUPIED');

    const packet = buildEmergencyPacketPayload({
      venueId: 88,
      venueName: 'Austin Card Club',
      tables: [{ table_number: 1, status: 'in_use', game_type: 'nlh', stakes: '1/3', current_players: 8, max_seats: 9 }],
      waitlist: [{ player_name: 'Jordan Taylor', game_type: 'nlh', stakes: '1/3', status: 'waiting', position: 1, phone: '5125550199' }],
      timeSessions: [{ id: 'ts-1', table_number: 1, seat_number: 4, player_name: 'Jordan', status: 'active', rate_per_hour: 12, time_allocated_minutes: 60 }],
      tournaments: [{ id: 'mtt-1', name: 'Friday Night $10K', status: 'running', current_level: 4, players_remaining: 45 }],
    });
    expect(packet.cash_games).toHaveLength(1);
    expect(packet.waitlist[0].phone_last4).toBe('0199');
    expect(readRepoFile('pages/commander/floor.js')).toContain('EmergencyFloorPacketModal');
    expect(readRepoFile('pages/commander/shift-handoff.js')).toContain('EmergencyFloorPacketModal');
  });
});

describe('5. P2-17: 1-Click Mid-Shift & Post-Outage Room Integrity Self-Audit', () => {
  it('restricts integrity-audit to SUPERVISOR_ROLES and returns healthy + drift metrics from commander_verify_room_integrity', async () => {
    const dealer = staffRow('00000000-0000-4000-8000-000000000011', 77, 'dealer');
    const floor = staffRow('00000000-0000-4000-8000-000000000012', 77, 'floor');
    harness.reset({ commander_staff: [dealer, floor] });
    harness.db.rpcHandlers.commander_verify_room_integrity = ({ p_venue_id }) => ({
      data: {
        venue_id: p_venue_id,
        healthy: true,
        unbilled_seated_players: [],
        tournament_chip_drift: [],
        open_drawer_ledger_drift: [],
        open_duress_alerts_count: 0,
        active_financial_holds_count: 2,
        checked_at: '2026-12-27T03:00:00.000Z',
      },
      error: null,
    });

    const denied = await call(integrityAuditHandler, {
      method: 'POST',
      headers: await staffHeader(dealer),
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await call(integrityAuditHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body.healthy).toBe(true);
    expect(allowed.body.active_financial_holds_count).toBe(2);
    expect(readRepoFile('pages/commander/floor.js')).toContain('RoomIntegritySelfAuditPanel');
    expect(readRepoFile('pages/commander/shift-handoff.js')).toContain('RoomIntegritySelfAuditPanel');
  });
});

describe('6. P2-18: Single-Venue Snapshot/Restore, Dual Custody & 30-Day Credential Expiry Watchdog', () => {
  it('captures logical venue snapshots with SHA-256 integrity digest and blocks tampered or single-person restores', async () => {
    const owner1 = staffRow('00000000-0000-4000-8000-000000000021', 91, 'owner');
    const manager2 = staffRow('00000000-0000-4000-8000-000000000022', 91, 'manager');
    harness.reset({
      commander_staff: [owner1, manager2],
      commander_venue_settings: [{ venue_id: 91, room_open: true, time_billing_rate: 13, desk_customization: {} }],
      commander_tables: [{ id: 't1', venue_id: 91, table_number: 1, max_seats: 9, status: 'available' }],
      commander_games: [],
      commander_membership_plans: [{ id: '00000000-0000-4000-8000-000000000099', venue_id: 91, name: 'Monthly VIP', tier: 'monthly', price_change_policy: 'grandfather_existing', price_history: [] }],
      commander_promotions: [],
      commander_venue_snapshots: [],
      commander_audit_logs: [],
    });

    const captured = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(owner1),
      body: { label: 'Pre-Series Baseline' },
    });
    expect(captured.statusCode).toBe(201);
    const snapId = captured.body.data.snapshot.id;
    expect(captured.body.data.snapshot.payload_sha256).toMatch(/^[a-f0-9]{64}$/);

    // Single-person restore when 2 supervisors exist on roster -> refused 403 MANAGER_APPROVAL_REQUIRED
    const soloRestore = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(owner1),
      body: { action: 'restore', snapshot_id: snapId },
    });
    expect(soloRestore.statusCode).toBe(403);

    // Two-person dual-custody restore succeeds
    const managerHeaders = await staffHeader(manager2);
    const dualRestore = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(owner1)),
        'x-second-staff-session': managerHeaders['x-staff-session'],
      },
      body: { action: 'restore', snapshot_id: snapId },
    });
    expect(dualRestore.statusCode).toBe(200);
    expect(dualRestore.body.data.restored).toBe(true);

    // Tampered payload fails SHA-256 verification with 409
    harness.db.tables.commander_venue_snapshots[0].snapshot_payload.venue_settings.time_billing_rate = 999;
    const tamperedRestore = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(owner1)),
        'x-second-staff-session': managerHeaders['x-staff-session'],
      },
      body: { action: 'restore', snapshot_id: snapId },
    });
    expect(tamperedRestore.statusCode).toBe(409);
    expect(verifySnapshotSha256({ a: 1, b: 2 }, computeSnapshotSha256({ b: 2, a: 1 }))).toBe(true);
  });

  it('checks credential boolean presence ONLY (zero secret values leaked) and flags <=30-day token expiry windows', async () => {
    const fakeSecretValue = 'sk_live_NEVER_PRINT_THIS_SECRET_VALUE_99999';
    const presence = inspectCredentialPresence({
      TWILIO_ACCOUNT_SID: 'AC_TEST',
      STRIPE_SECRET_KEY: fakeSecretValue,
      COMMANDER_STAFF_SESSION_SECRET: 'staff_secret_present',
    });
    expect(presence).toEqual({
      TWILIO_ACCOUNT_SID: true,
      STRIPE_SECRET_KEY: true,
      APPLE_WALLET_SIGNER_CERT: false,
      GOOGLE_WALLET_ISSUER_ID: false,
      COMMANDER_PIN_SESSION_SECRET: true,
      ACCOUNTING_TOKEN_KEY: false,
    });
    expect(JSON.stringify(presence)).not.toContain(fakeSecretValue);
    expect(inspectAppleWalletCertificate('').configured).toBe(false);

    const owner = staffRow('00000000-0000-4000-8000-000000000031', 44, 'owner');
    const inTenDaysIso = new Date(Date.now() + 10 * 86_400_000).toISOString();
    harness.reset({
      commander_staff: [owner],
      commander_accounting_connections: [
        { venue_id: 44, provider: 'quickbooks', org_name: 'Club LLC', disconnected_at: null, token_expires_at: inTenDaysIso },
      ],
    });

    const watchRes = await call(credentialWatchHandler, {
      method: 'GET',
      headers: await staffHeader(owner),
    });
    expect(watchRes.statusCode).toBe(200);
    expect(watchRes.body.healthy).toBe(false);
    expect(watchRes.body.expiring_warnings).toHaveLength(1);
    expect(watchRes.body.expiring_warnings[0].provider).toBe('quickbooks');
  });
});

describe('7. P2-19 & P2-21: Flight-Simulator Pre-Activation Gate & Short-Handed Rate Multipliers', () => {
  it('defines 5 scenarios per role, blocks training_only staff with 403, and unlocks PIN once 5 scenarios pass >= 85%', async () => {
    for (const role of ['cashier', 'floor', 'dealer', 'td']) {
      expect(ROLE_TRAINING_SCENARIOS[role]).toHaveLength(REQUIRED_DRILL_COUNT);
    }

    const mockRes = {
      code: 0,
      payload: null,
      status(c) { this.code = c; return this; },
      json(p) { this.payload = p; return this; },
    };
    expect(denyIfTrainingOnlyStaff(mockRes, { id: 's1', training_only: true }, 'Cashier Action')).toBe(true);
    expect(mockRes.code).toBe(403);
    expect(mockRes.payload.code).toBe(TRAINING_CERTIFICATION_REQUIRED_CODE);
    expect(mockRes.payload.message).toBe(TRAINING_CERTIFICATION_MESSAGE);

    const traineeId = '00000000-0000-4000-8000-000000000051';
    const trainee = { ...staffRow(traineeId, 66, 'cashier'), training_only: true, training_certified_at: null };
    harness.reset({
      commander_staff: [trainee],
      commander_staff_training_drills: [],
    });

    const scenarios = ROLE_TRAINING_SCENARIOS.cashier;
    for (let i = 0; i < scenarios.length; i += 1) {
      const sc = scenarios[i];
      const res = await call(trainingCertHandler, {
        method: 'POST',
        headers: await staffHeader(trainee),
        body: {
          staff_id: traineeId,
          scenario_code: sc.code,
          selected_choice: sc.correctChoice,
        },
      });
      expect(res.statusCode).toBe(200);
      if (i < 4) {
        expect(harness.db.tables.commander_staff[0].training_only).toBe(true);
      } else {
        expect(res.body.data.newly_certified).toBe(true);
        expect(harness.db.tables.commander_staff[0].training_only).toBe(false);
        expect(Boolean(harness.db.tables.commander_staff[0].training_certified_at)).toBe(true);
      }
    }

    expect(evaluateTrainingDrillSubmission({ role: 'dealer', scenarioCode: 'unknown' }).ok).toBe(false);
    expect(summarizeTrainingProgress({ role: 'td', drills: [], trainingOnly: true }).certified).toBe(false);
  });

  it('computes short-handed time discount & comp multiplier for 1..5 seats and reverts automatically at seat 6', () => {
    const fourHanded = computeShorthandedRates({
      occupiedSeats: 4,
      shorthandedMaxSeats: 5,
      rateDiscountPct: 50,
      compMultiplier: 2.0,
      baseTimeRate: 14,
      baseCompRate: 1.5,
    });
    expect(fourHanded).toMatchObject({
      isShorthanded: true,
      effectiveTimeRate: 7,
      effectiveCompRate: 3,
      discountPctApplied: 50,
      compMultiplierApplied: 2,
    });

    const sixHanded = computeShorthandedRates({
      occupiedSeats: 6,
      shorthandedMaxSeats: 5,
      rateDiscountPct: 50,
      compMultiplier: 2.0,
      baseTimeRate: 14,
      baseCompRate: 1.5,
    });
    expect(sixHanded).toMatchObject({
      isShorthanded: false,
      effectiveTimeRate: 14,
      effectiveCompRate: 1.5,
      discountPctApplied: 0,
      compMultiplierApplied: 1,
    });

    expect(extractVenueShorthandedConfig({ shorthanded_max_seats: 5 }).enabled).toBe(true);
    expect(extractVenueShorthandedConfig({ time_billing_rate: 12 }).enabled).toBe(false);
  });
});

describe('8. P2-22 & P2-23: Wearable Actionable Floor-Call Web Push & Tournament Dinner Pre-Orders', () => {
  it('attaches wearable quick_action buttons + haptic pattern in public/sw.js and handles PATCH quick_action in /api/floor-calls', async () => {
    const swSrc = readRepoFile('public/sw.js');
    expect(swSrc).toContain("action: 'claim_call'");
    expect(swSrc).toContain("action: 'dispatch_runner'");
    expect(swSrc).toContain("action: 'approve_move'");
    expect(swSrc).toContain('[200, 100, 200, 100, 400]');

    const floor = staffRow('00000000-0000-4000-8000-000000000061', 33, 'floor');
    const callId = '00000000-0000-4000-8000-000000000062';
    harness.reset({
      commander_staff: [floor],
      commander_floor_calls: [
        { id: callId, venue_id: 33, table_number: 7, reason: 'dispute', priority: 'urgent', status: 'pending', responded_by: null, responded_at: null, resolution: null },
      ],
      commander_audit_logs: [],
      commander_activity_log: [],
    });

    const patchClaim = await call(floorCallsHandler, {
      method: 'PATCH',
      headers: await staffHeader(floor),
      body: { id: callId, quick_action: 'claim_call' },
    });
    expect(patchClaim.statusCode).toBe(200);
    expect(patchClaim.body.data.status).toBe('acknowledged');
    expect(harness.db.tables.commander_audit_logs[0].action).toBe('floor_call_claim_call');
  });

  it('auto-balances dinner-break pickup waves (1..3), deducts comps safely, and advances wave status', async () => {
    expect(selectBalancedPickupWave([]).wave).toBe(1);
    expect(selectBalancedPickupWave([{ pickup_wave: 1, status: 'ordered' }]).wave).toBe(2);
    expect(
      selectBalancedPickupWave([
        { pickup_wave: 1, status: 'ordered' },
        { pickup_wave: 2, status: 'ordered' },
      ]).wave
    ).toBe(3);

    const staff = staffRow('00000000-0000-4000-8000-000000000071', 29, 'floor');
    const mttId = '00000000-0000-4000-8000-000000000072';
    const memId = '00000000-0000-4000-8000-000000000073';
    harness.reset({
      commander_staff: [staff],
      commander_tournaments: [{ id: mttId, venue_id: 29, name: 'Saturday Deepstack', status: 'running' }],
      commander_members: [{ id: memId, venue_id: 29, first_name: 'Morgan', last_name: 'Reed', comp_balance: 40, membership_status: 'active' }],
      commander_dinner_preorders: [
        { id: crypto.randomUUID(), venue_id: 29, tournament_id: mttId, pickup_wave: 1, status: 'ordered' },
      ],
    });
    let compDeducted = 0;
    harness.db.rpcHandlers.commander_txn_award_comp = ({ p_comp_delta }) => {
      compDeducted += p_comp_delta;
      return { data: { ok: true }, error: null };
    };

    const created = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: mttId },
      headers: await staffHeader(staff),
      body: {
        member_id: memId,
        table_number: 4,
        seat_number: 6,
        payment_method: 'comps',
        items: [{ name: 'Grilled Chicken Plate', quantity: 1, price_cents: 1400 }],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.order.pickup_wave).toBe(2);
    expect(compDeducted).toBe(-14);

    const orderId = created.body.data.order.id;
    const readyRes = await call(dinnerPreordersHandler, {
      method: 'PATCH',
      query: { id: mttId },
      headers: await staffHeader(staff),
      body: { preorder_id: orderId, status: 'preparing' },
    });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.body.data.order.status).toBe('preparing');
    expect(readRepoFile('pages/commander/tournaments/[id]/phone.js')).toContain('Dinner Break Pre-Order');
  });
});

describe('9. P2-29: 10-Minute Bravo / PokerAtlas / .tdt Switcher Migration Parsers', () => {
  it('auto-detects Bravo CSV, PokerAtlas CSV, and Tournament Director .tdt structures with reconciliation metrics', () => {
    const bravoCsv = [
      'BravoID,PatronFirstName,PatronLastName,SMSPhone,PatronDOB,CompAmt',
      'BRV-101,Jordan,Taylor,(512) 555-0144,05/14/1988,$42.50',
      'BRV-102,Morgan,Reed,+1-512-555-0144,1991-11-02,17.25',
    ].join('\r\n');

    expect(detectMigrationSource(bravoCsv, 'patrons.csv')).toBe('bravo_csv');
    const bravoReport = parseSwitcherMigrationInput(bravoCsv, { fileName: 'patrons.csv' });
    expect(bravoReport).toMatchObject({
      sourceFormat: 'bravo_csv',
      totalRows: 2,
      validMembers: 2,
      duplicatePhones: 1,
      totalCompBalanceDollars: 59.75,
      parsedBlindLevels: 0,
    });
    expect(bravoReport.normalizedRows[0].date_of_birth).toBe('1988-05-14');
    expect(bravoReport.normalizedRows[0].phone).toBe('5125550144');

    const atlasCsv = [
      'Player ID,First Name,Last Name,Phone Number,Points Balance,Date Of Birth',
      'PA-900,Alex,Rivera,214-555-0188,1250,7/4/1985',
    ].join('\n');
    expect(detectMigrationSource(atlasCsv, 'atlas.csv')).toBe('pokeratlas_csv');
    const atlasReport = parseSwitcherMigrationInput(atlasCsv);
    expect(atlasReport.validMembers).toBe(1);
    expect(atlasReport.normalizedRows[0].date_of_birth).toBe('1985-07-04');

    const tdtXml = `<?xml version="1.0" encoding="UTF-8"?>
      <Tournament TournamentName="Sunday $25K Guarantee" StartingChips="30000">
        <Level SmallBlind="100" BigBlind="200" Ante="200" Minutes="30" />
        <Level SmallBlind="200" BigBlind="400" Ante="400" Minutes="30" />
        <Break Name="Color-Up Break" Minutes="15" />
        <Level SmallBlind="300" BigBlind="600" Ante="600" Minutes="30" />
      </Tournament>`;
    expect(detectMigrationSource(tdtXml, 'sunday.tdt')).toBe('tournament_director_tdt');
    const tdtReport = parseSwitcherMigrationInput(tdtXml, { fileName: 'sunday.tdt' });
    expect(tdtReport.parsedBlindLevels).toBe(3);
    expect(tdtReport.startingChips).toBe(30000);
    expect(tdtReport.blindStructure).toHaveLength(4);
    expect(parseTournamentDirectorTdt('[Tournament]\nName=Nightly Turbo\n[Level 1]\nSB=100\nBB=200\nMinutes=15').blindStructure).toHaveLength(1);
    expect(normalizeMigrationPhone('+1 (713) 555-0123')).toBe('7135550123');
    expect(normalizeMigrationDob('12/31/1990')).toBe('1990-12-31');
    expect(existsSync(join(ROOT, 'scripts/load/peak-friday-write-cert.mjs'))).toBe(true);
  });
});
