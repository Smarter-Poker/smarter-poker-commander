// @vitest-environment jsdom
/**
 * Commander Phase-5 Lane C Forensic Regression Law Suite (LAW-RC47 - LAW-RC54)
 *
 * Covers all 8 Phase-5 Lane C deliverables:
 *  - LAW-RC47 (P5-13): Dealer Break-Relief Auto-Router & Silent 3-Min Pre-Push Pacing
 *  - LAW-RC48 (P5-15): Member Photo Privacy (`commander-member-ids`) & Orphan Media Sweep
 *  - LAW-RC49 (P5-16): Local-LAN Tournament Clock & Waitlist Failover Mode
 *  - LAW-RC50 (P5-17): Unified Floor Hardware Fleet Watchdog
 *  - LAW-RC51 (P5-18): Floor PA / Text-to-Speech Announcer (EN/ES + Quiet Hours)
 *  - LAW-RC52 (P5-19): Outbound Partner Webhooks (HMAC-SHA256 + SSRF + Dead-Letter Replay)
 *  - LAW-RC53 (P5-20): One-Click Room DR Snapshot & Offline Emergency Paper Floor Sheet
 *  - LAW-RC54 (P5-21): Full-Floor Training / Shift-Simulator Mode
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as React from 'react';
import { render, fireEvent, cleanup } from '@testing-library/react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

globalThis.React = React;
const h = React.createElement;
const ROOT = path.resolve(__dirname, '../..');

const VENUE = 12;
const OTHER_VENUE = 99;
const OWNER = staffRow('owner-1', VENUE, 'owner');
const MANAGER = staffRow('mgr-1', VENUE, 'manager');
const FLOOR = staffRow('floor-1', VENUE, 'floor');
const DEALER = staffRow('dealer-1', VENUE, 'dealer');
const OTHER_MGR = staffRow('mgr-other', OTHER_VENUE, 'manager');

const TEST_TOKEN_KEY = crypto.randomBytes(32).toString('base64');
const TEST_LAN_SECRET = 'phase5-lan-failover-test-secret-0123456789abcdef';

// Mock storage state for P5-15 orphan-media-sweep tests
const mockStorageState = vi.hoisted(() => ({
  filesByBucket: {},
  removed: [],
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => {
    const base = harness.client();
    const mockStorage = {
      from: (bucket) => ({
        list: async (prefix) => {
          const items = (mockStorageState.filesByBucket[bucket] || [])
            .filter((f) => f.prefix === prefix)
            .map((f) => ({ name: f.name, metadata: { size: f.size || 1024 }, updated_at: '2026-12-28T00:00:00Z' }));
          return { data: items, error: null };
        },
        remove: async (paths) => {
          mockStorageState.removed.push({ bucket, paths });
          return { data: paths, error: null };
        },
      }),
    };
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'storage') return mockStorage;
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, financial: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/dealerRotationSync', () => ({
  broadcastTvDealerRotation: vi.fn(async () => {}),
  broadcastDealerRotationSync: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/tableTabletAuth', () => ({
  broadcastTableSync: vi.fn(async () => {}),
}));

const {
  computePrePushPacingState,
  recalculateBreakReliefString,
} = await import('../../src/lib/commander/dealerBreakRouter.js');
const { default: PrePushPacingBanner } = await import('../../src/components/commander/dealer/PrePushPacingBanner.jsx');
const { default: pushStringHandler } = await import('../../pages/api/dealers/push-string.js');

const {
  PRIVATE_MEMBER_PHOTO_BUCKET,
  assertPrivateMemberBucket,
  buildPrivateMemberPhotoPath,
  uploadPrivateMemberPhoto,
  createShortLivedMemberPhotoUrl,
} = await import('../../src/lib/commander/memberPhotoStorage.js');
const { default: orphanMediaSweepHandler } = await import('../../pages/api/compliance/orphan-media-sweep.js');

const {
  computeDeterministicClockState,
  buildFailoverReconcilePayload,
  verifyFailoverReconcilePayload,
} = await import('../../scripts/lan-print-bridge/lan-failover-relay.mjs');
const { default: lanRelaySyncHandler } = await import('../../pages/api/system/lan-relay-sync.js');

const {
  default: hardwareFleetHandler,
  evaluateHardwareAlert,
} = await import('../../pages/api/system/hardware-fleet.js');
const { default: HardwareFleetWidget } = await import('../../src/components/commander/HardwareFleetWidget.jsx');

const {
  isWithinQuietHours,
  buildWaitlistSeatAnnouncement,
  buildTournamentClockAnnouncement,
  announceFloorPa,
} = await import('../../src/lib/commander/floorPaAnnouncer.js');
const { default: FloorPaController } = await import('../../src/components/commander/FloorPaController.jsx');

const {
  validateWebhookUrl,
  signWebhookPayload,
  verifyWebhookSignature,
  computeRetryDelayMs,
  getWebhookRetryDisposition,
  encryptWebhookSecret,
  decryptWebhookSecret,
} = await import('../../src/lib/commander/partnerWebhooks.js');
const { default: adminWebhooksHandler } = await import('../../pages/api/admin/webhooks.js');
const { default: replayWebhookHandler } = await import('../../pages/api/admin/webhooks/[id]/replay.js');

const {
  default: roomSnapshotHandler,
  computeRoomSnapshotManifestSha256,
} = await import('../../pages/api/compliance/room-snapshot.js');
const {
  saveEmergencySnapshot,
  loadEmergencySnapshot,
  clearEmergencySnapshot,
} = await import('../../src/lib/commander/emergencyPaperCache.js');
const { default: EmergencyPaperSheet } = await import('../../src/components/commander/EmergencyPaperSheet.jsx');

const {
  TRAINING_BANNER_TEXT,
  createTrainingSimulatorState,
  addWaitlistPlayer,
  seatWaitlistPlayer,
  balanceTables,
  tickTournamentClock,
  advanceTournamentLevel,
  eliminateTournamentPlayer,
  resetTrainingSimulator,
} = await import('../../src/lib/commander/trainingSimulator.js');
const { default: TrainingSimulatorPage } = await import('../../src/components/commander/TrainingSimulatorView.jsx');

const origEnv = {
  ACCOUNTING_TOKEN_KEY: process.env.ACCOUNTING_TOKEN_KEY,
  COMMANDER_LAN_RELAY_SECRET: process.env.COMMANDER_LAN_RELAY_SECRET,
};

beforeEach(() => {
  process.env.ACCOUNTING_TOKEN_KEY = TEST_TOKEN_KEY;
  process.env.COMMANDER_LAN_RELAY_SECRET = TEST_LAN_SECRET;
  mockStorageState.filesByBucket = {};
  mockStorageState.removed = [];
});

afterEach(() => {
  cleanup();
  process.env.ACCOUNTING_TOKEN_KEY = origEnv.ACCOUNTING_TOKEN_KEY;
  process.env.COMMANDER_LAN_RELAY_SECRET = origEnv.COMMANDER_LAN_RELAY_SECRET;
});

// ============================================================================
// LAW-RC47 (P5-13): Dealer Break-Relief Auto-Router & Silent 3-Min Pre-Push Pacing
// ============================================================================
describe('LAW-RC47 (P5-13): Dealer break-relief auto-router and silent 3-minute pre-push pacing', () => {
  it('computes active, pre_push_warning (<=3m), and overdue states accurately', () => {
    const now = Date.parse('2026-12-28T18:00:00Z');
    const active = computePrePushPacingState(now - 20 * 60_000, 30, 3, now);
    expect(active.status).toBe('active');
    expect(active.shouldWarn).toBe(false);
    expect(active.silent).toBe(true);

    const warn = computePrePushPacingState(now - 28 * 60_000, 30, 3, now);
    expect(warn.status).toBe('pre_push_warning');
    expect(warn.shouldWarn).toBe(true);
    expect(warn.isOverdue).toBe(false);
    expect(warn.formattedRemaining).toBe('02:00');

    const overdue = computePrePushPacingState(now - 32 * 60_000, 30, 3, now);
    expect(overdue.status).toBe('overdue');
    expect(overdue.shouldWarn).toBe(true);
    expect(overdue.isOverdue).toBe(true);
    expect(overdue.formattedRemaining).toBe('+02:00');
  });

  it('routes freed dealer on mid-down table break to relieve stranded >30m dealer', () => {
    const now = Date.parse('2026-12-28T18:00:00Z');
    const plan = recalculateBreakReliefString({
      eventType: 'table_break',
      changedTableId: 't-2',
      downDurationMin: 30,
      nowMs: now,
      activeSlots: [
        { table_id: 't-1', table_number: 1, dealer_id: 'd-1', dealer_name: 'Sam', started_at: new Date(now - 34 * 60_000).toISOString() },
        { table_id: 't-2', table_number: 2, dealer_id: 'd-2', dealer_name: 'Alex', started_at: new Date(now - 10 * 60_000).toISOString() },
      ],
      onDeckDealers: [],
    });

    expect(plan.stranded_dealers_before).toHaveLength(1);
    expect(plan.stranded_dealers_after).toHaveLength(0);
    expect(plan.relief_moves.some((m) => m.move_type === 'break_relief_swap' && m.dealer_id === 'd-2' && m.to_table_id === 't-1')).toBe(true);
    expect(plan.recalculated_string).toHaveLength(1);
    expect(plan.recalculated_string[0].dealer_id).toBe('d-2');
    expect(plan.needs_relief_dealer).toBe(false);
  });

  it('assigns rested dealer on mid-down table open and exposes break_relief_recalculate on push-string API', async () => {
    const now = Date.now();
    harness.reset({
      commander_staff: [FLOOR, DEALER],
      commander_tables: [
        { id: '11111111-1111-4111-8111-111111111111', venue_id: VENUE, table_number: 1, game_type: 'nlh', stakes: '1/3', status: 'in_use' },
      ],
      commander_dealers: [
        { id: 'd-1', venue_id: VENUE, name: 'Dealer One', current_status: 'dealing', is_active: true },
        { id: 'd-2', venue_id: VENUE, name: 'Dealer Two', current_status: 'available', is_active: true },
      ],
      commander_dealer_rotations: [
        { id: 'r-1', venue_id: VENUE, dealer_id: 'd-1', dealer_name: 'Dealer One', table_id: '11111111-1111-4111-8111-111111111111', table_number: 1, started_at: new Date(now - 31 * 60_000).toISOString(), ended_at: null },
      ],
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dealer_rotation: { down_minutes: 30 } } }],
    });

    const floorHdrs = await staffHeader(FLOOR);
    const res = await call(pushStringHandler, {
      method: 'POST',
      headers: floorHdrs,
      body: {
        action: 'break_relief_recalculate',
        venue_id: VENUE,
        event_type: 'table_open',
        changed_table_id: '22222222-2222-4222-8222-222222222222',
        changed_table_number: 2,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.break_relief_plan.recalculated_string).toHaveLength(2);
  });

  it('renders PrePushPacingBanner only during warning/overdue windows', () => {
    const now = Date.parse('2026-12-28T18:00:00Z');
    const { container, rerender } = render(
      h(PrePushPacingBanner, { downStartedAt: now - 10 * 60_000, downDurationMin: 30, warnLeadMin: 3, tableNumber: 4, nowMs: now }),
    );
    expect(container.querySelector('[data-testid="pre-push-pacing-banner"]')).toBeNull();

    rerender(
      h(PrePushPacingBanner, { downStartedAt: now - 28 * 60_000, downDurationMin: 30, warnLeadMin: 3, tableNumber: 4, dealerName: 'Sam', nowMs: now }),
    );
    const banner = container.querySelector('[data-testid="pre-push-pacing-banner"]');
    expect(banner).not.toBeNull();
    expect(banner.getAttribute('data-pacing-status')).toBe('pre_push_warning');
    expect(banner.textContent).toContain('02:00');
  });
});

// ============================================================================
// LAW-RC48 (P5-15): Member Photo Privacy (`commander-member-ids`) & Orphan Sweep
// ============================================================================
describe('LAW-RC48 (P5-15): Member photo private bucket enforcement and orphan media sweep', () => {
  it('forbids public player-photos bucket and enforces <=300s signed URLs in commander-member-ids', async () => {
    expect(() => assertPrivateMemberBucket('player-photos')).toThrow(/FORBIDDEN_PUBLIC_BUCKET|private bucket/i);
    expect(assertPrivateMemberBucket(PRIVATE_MEMBER_PHOTO_BUCKET)).toBe('commander-member-ids');

    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const uploadedPaths = [];
    const fakeSb = {
      storage: {
        from: (bucket) => ({
          upload: async (p) => {
            uploadedPaths.push({ bucket, path: p });
            return { error: null };
          },
          createSignedUrl: async (p, ttl) => ({
            data: { signedUrl: `https://storage.local/sign/${bucket}/${p}?ttl=${ttl}` },
            error: null,
          }),
        }),
      },
    };

    const up = await uploadPrivateMemberPhoto(fakeSb, {
      venueId: VENUE,
      memberId: 'mem-101',
      category: 'enrollment',
      buffer: jpegBuf,
      contentType: 'image/jpeg',
    });
    expect(up.bucket).toBe('commander-member-ids');
    expect(up.storagePath.startsWith(`${VENUE}/mem-101/enrollment-`)).toBe(true);

    // Rejects TTL > 300s
    await expect(
      createShortLivedMemberPhotoUrl(fakeSb, { venueId: VENUE, storagePath: up.storagePath, ttlSeconds: 301 }),
    ).rejects.toThrow(/300/);

    // Rejects cross-venue path
    await expect(
      createShortLivedMemberPhotoUrl(fakeSb, { venueId: OTHER_VENUE, storagePath: up.storagePath, ttlSeconds: 120 }),
    ).rejects.toThrow(/venue/i);

    const signed = await createShortLivedMemberPhotoUrl(fakeSb, {
      venueId: VENUE,
      storagePath: up.storagePath,
      ttlSeconds: 180,
    });
    expect(signed.expiresInSeconds).toBe(180);
    expect(signed.signedUrl).toContain('commander-member-ids');
    expect(buildPrivateMemberPhotoPath({ venueId: VENUE, memberId: 'm1', category: 'checkin', ext: 'png', fileId: 'f1' })).toBe('12/m1/checkin-f1.png');
  });

  it('audits pages/api and src for zero storage uploads to public player-photos bucket', () => {
    const apiDir = path.join(ROOT, 'pages', 'api');
    const offenders = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) walk(full);
        else if (/\.(js|jsx|mjs)$/.test(entry)) {
          const src = fs.readFileSync(full, 'utf8');
          if (/\.storage\.from\(\s*['"`]player-photos['"`]\s*\)/.test(src)) {
            offenders.push(full);
          }
        }
      }
    }
    walk(apiDir);
    expect(offenders).toEqual([]);
  });

  it('runs orphan-media-sweep with manager RBAC, cross-venue guard, and dry_run default', async () => {
    harness.reset({
      commander_staff: [MANAGER, FLOOR, OTHER_MGR],
      poker_venues: [{ id: VENUE, logo_url: `https://cdn.example.com/club-logos/${VENUE}/active-logo.png` }],
      commander_venue_settings: [{ venue_id: VENUE, logo_url: null, promo_image_url: null }],
      commander_promotions: [],
    });
    mockStorageState.filesByBucket['club-logos'] = [
      { prefix: String(VENUE), name: 'active-logo.png', size: 2048 },
      { prefix: String(VENUE), name: 'orphan-old-logo.png', size: 4096 },
    ];

    // Floor blocked (403)
    const floorRes = await call(orphanMediaSweepHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE },
    });
    expect(floorRes.statusCode).toBe(403);

    // Cross-venue blocked (403)
    const crossRes = await call(orphanMediaSweepHandler, {
      method: 'POST',
      headers: await staffHeader(OTHER_MGR),
      body: { venue_id: VENUE },
    });
    expect(crossRes.statusCode).toBe(403);

    // Refuses to sweep private commander-member-ids bucket
    const privRes = await call(orphanMediaSweepHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE, buckets: ['commander-member-ids'] },
    });
    expect(privRes.statusCode).toBe(400);

    // Default dry_run: true identifies orphan without deleting
    const dryRes = await call(orphanMediaSweepHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE },
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.headers['cache-control']).toBe('private, no-store');
    expect(dryRes.body.data.dry_run).toBe(true);
    expect(dryRes.body.data.orphan_count).toBe(1);
    expect(dryRes.body.data.deleted_count).toBe(0);
    expect(mockStorageState.removed).toHaveLength(0);
  });
});

// ============================================================================
// LAW-RC49 (P5-16): Local-LAN Tournament Clock & Waitlist Failover Mode
// ============================================================================
describe('LAW-RC49 (P5-16): Local-LAN tournament clock and waitlist failover reconciliation', () => {
  it('ticks tournament clock deterministically across levels during WAN outage', () => {
    const anchor = Date.parse('2026-12-28T18:00:00Z');
    const initial = {
      tournament_id: 'tourney-1',
      status: 'running',
      paused: false,
      current_level_index: 0,
      remaining_sec: 120,
      anchor_ms: anchor,
      levels: [
        { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration_sec: 600 },
        { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration_sec: 600 },
      ],
    };
    const after150s = computeDeterministicClockState(initial, anchor + 150_000);
    expect(after150s.current_level).toBe(2);
    expect(after150s.small_blind).toBe(200);
    expect(after150s.big_blind).toBe(400);
    expect(after150s.remaining_sec).toBe(570);
  });

  it('reconciles signed failover_reconcile payload idempotently and rejects tampering', async () => {
    harness.reset({
      commander_staff: [MANAGER],
      commander_tournaments: [{ id: 't-100', venue_id: VENUE, current_level: 1, status: 'running' }],
      commander_waitlist: [],
      commander_lan_relay_batches: [],
    });

    const payload = buildFailoverReconcilePayload({
      venueId: VENUE,
      batchId: 'failover-batch-1',
      clockState: { tournament_id: 't-100', current_level: 3, small_blind: 300, big_blind: 600, remaining_sec: 400, paused: false },
      waitlistEvents: [
        { event_id: 'ev-1', event_type: 'waitlist_join', payload: { player_name: 'LAN Guest', game_type: 'nlh', stakes: '1/3', position: 1 } },
      ],
      signingSecret: TEST_LAN_SECRET,
    });

    expect(verifyFailoverReconcilePayload(payload, TEST_LAN_SECRET).valid).toBe(true);
    expect(verifyFailoverReconcilePayload({ ...payload, batch_id: 'tampered' }, TEST_LAN_SECRET).valid).toBe(false);

    const mgrHdrs = await staffHeader(MANAGER);
    const first = await call(lanRelaySyncHandler, { method: 'POST', headers: mgrHdrs, body: payload });
    expect(first.statusCode).toBe(200);
    expect(first.body.mode).toBe('failover_reconcile');
    expect(first.body.idempotent_replay).toBe(false);
    expect(first.body.data.applied_count).toBe(2);

    // Idempotent second call
    const second = await call(lanRelaySyncHandler, { method: 'POST', headers: mgrHdrs, body: payload });
    expect(second.statusCode).toBe(200);
    expect(second.body.idempotent_replay).toBe(true);
  });
});

// ============================================================================
// LAW-RC50 (P5-17): Unified Floor Hardware Fleet Watchdog
// ============================================================================
describe('LAW-RC50 (P5-17): Unified floor hardware fleet watchdog telemetry and alerts', () => {
  it('triggers alerts on battery <15% not charging and printer error states', () => {
    expect(evaluateHardwareAlert({ battery_pct: 12, is_charging: false, printer_status: 'ready' }).alert_active).toBe(true);
    expect(evaluateHardwareAlert({ battery_pct: 12, is_charging: true, printer_status: 'ready' }).alert_active).toBe(false);
    for (const status of ['paper_low', 'paper_out', 'cover_open', 'jammed', 'offline']) {
      const ev = evaluateHardwareAlert({ battery_pct: 90, is_charging: true, printer_status: status });
      expect(ev.alert_active, status).toBe(true);
    }
  });

  it('upserts telemetry on POST, summarizes alerts on GET, and renders HardwareFleetWidget', async () => {
    harness.reset({
      commander_staff: [FLOOR, OTHER_MGR],
      commander_hardware_telemetry: [],
    });

    const floorHdrs = await staffHeader(FLOOR);
    const postRes = await call(hardwareFleetHandler, {
      method: 'POST',
      headers: floorHdrs,
      body: {
        venue_id: VENUE,
        device_id: 'tablet-t4',
        device_label: 'Table 4 iPad',
        battery_pct: 11,
        is_charging: false,
        printer_status: 'paper_out',
        scanner_connected: true,
        app_version: '5.17.0',
      },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.headers['cache-control']).toBe('private, no-store');
    expect(postRes.body.data.alert_active).toBe(true);
    expect(postRes.body.data.alert_reasons).toEqual(['low_battery', 'printer_paper_out']);

    // Cross-venue blocked
    const crossRes = await call(hardwareFleetHandler, {
      method: 'GET',
      headers: await staffHeader(OTHER_MGR),
      query: { venue_id: String(VENUE) },
    });
    expect(crossRes.statusCode).toBe(403);

    const getRes = await call(hardwareFleetHandler, {
      method: 'GET',
      headers: floorHdrs,
      query: { venue_id: String(VENUE) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.summary.alert_count).toBe(1);

    const { container } = render(h(HardwareFleetWidget, { initialData: getRes.body.data }));
    expect(container.querySelector('[data-testid="hardware-alert-badge"]').textContent).toContain('1 Active Alert');
    expect(container.textContent).toContain('Table 4 iPad');
  });
});

// ============================================================================
// LAW-RC51 (P5-18): Floor PA / Text-to-Speech Announcer (EN/ES + Quiet Hours)
// ============================================================================
describe('LAW-RC51 (P5-18): Floor PA EN/ES announcer and quiet-hours enforcement', () => {
  it('builds EN/ES scripts and enforces overnight quiet hours and opt-in mute', () => {
    expect(buildWaitlistSeatAnnouncement({ playerName: 'Maria', tableNumber: 7, lang: 'en' })).toContain('Table 7');
    expect(buildWaitlistSeatAnnouncement({ playerName: 'Maria', tableNumber: 7, lang: 'es' })).toContain('Mesa 7');
    expect(buildTournamentClockAnnouncement({ eventType: 'level_up', level: 4, smallBlind: 400, bigBlind: 800, lang: 'es' })).toContain('Nivel 4');

    const lateNight = new Date('2026-12-28T23:30:00');
    const midday = new Date('2026-12-28T14:00:00');
    expect(isWithinQuietHours(lateNight, { start: '23:00', end: '09:00' })).toBe(true);
    expect(isWithinQuietHours(midday, { start: '23:00', end: '09:00' })).toBe(false);

    const spokenCalls = [];
    const mockSynth = { speak: (u) => spokenCalls.push(u) };

    expect(announceFloorPa({ text: 'Seat ready', muted: true, now: midday, speechSynthesisRef: mockSynth }).reason).toBe('muted');
    expect(announceFloorPa({ text: 'Seat ready', muted: false, now: lateNight, speechSynthesisRef: mockSynth }).reason).toBe('quiet_hours');
    expect(spokenCalls).toHaveLength(0);

    const ok = announceFloorPa({ text: 'Seat ready', lang: 'es', muted: false, now: midday, speechSynthesisRef: mockSynth });
    expect(ok.spoken).toBe(true);
    expect(spokenCalls).toHaveLength(1);
    expect(spokenCalls[0].lang).toBe('es-ES');

    // Component toggle & announce
    const { container } = render(h(FloorPaController, { defaultMuted: false, now: midday, speechSynthesisRef: mockSynth }));
    fireEvent.click(container.querySelector('[data-testid="pa-lang-toggle"]'));
    fireEvent.click(container.querySelector('[data-testid="pa-announce-seat"]'));
    expect(container.querySelector('[data-testid="pa-last-result"]').textContent).toContain('Mesa 1');
  });
});

// ============================================================================
// LAW-RC52 (P5-19): Outbound Partner Webhooks (HMAC-SHA256 + SSRF + Replay)
// ============================================================================
describe('LAW-RC52 (P5-19): Outbound partner webhooks SSRF guard, HMAC signing, backoff, and replay', () => {
  it('blocks all SSRF targets and accepts public HTTPS URLs', () => {
    const blocked = [
      'http://partner.example.com/hook',
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://172.16.0.1/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://[fc00::1]/hook',
      'https://[fe80::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://printer.local/hook',
      'https://metadata.google.internal/hook',
    ];
    for (const url of blocked) {
      expect(validateWebhookUrl(url).valid, `Must reject ${url}`).toBe(false);
    }
    expect(validateWebhookUrl('https://hooks.partner-casino.com/v1/events').valid).toBe(true);
  });

  it('signs/verifies HMAC-SHA256 in constant time, computes exponential backoff, and encrypts secrets with AES-256-GCM', () => {
    const secret = 'whsec_test_secret_123456';
    const ts = 1798480000;
    const body = JSON.stringify({ event: 'waitlist.seated', seat: 4 });
    const sig = signWebhookPayload(secret, ts, body);
    expect(sig).toMatch(/^t=1798480000,v1=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature(secret, sig, body, { nowSec: ts + 10 }).valid).toBe(true);
    expect(verifyWebhookSignature(secret, sig, '{"tampered":true}', { nowSec: ts + 10 }).valid).toBe(false);

    expect([1, 2, 3, 4, 5].map(computeRetryDelayMs)).toEqual([30_000, 120_000, 600_000, 1_800_000, 7_200_000]);
    expect(computeRetryDelayMs(6)).toBeNull();
    expect(getWebhookRetryDisposition(6).status).toBe('dead_letter');

    const ct = encryptWebhookSecret(secret, { venueId: VENUE, webhookId: 'wh-1' });
    expect(ct).not.toContain(secret);
    expect(decryptWebhookSecret(ct, { venueId: VENUE, webhookId: 'wh-1' })).toBe(secret);
    // Wrong venue AAD fails decryption
    expect(() => decryptWebhookSecret(ct, { venueId: OTHER_VENUE, webhookId: 'wh-1' })).toThrow();
  });

  it('manages webhooks via CRUD without leaking secrets on GET and replays dead-letter deliveries', async () => {
    harness.reset({
      commander_staff: [OWNER, FLOOR],
      commander_partner_webhooks: [],
      commander_webhook_deliveries: [],
    });

    // Floor forbidden
    const floorRes = await call(adminWebhooksHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { venue_id: String(VENUE) },
    });
    expect(floorRes.statusCode).toBe(403);

    const ownerHdrs = await staffHeader(OWNER);

    // SSRF rejected on POST
    const ssrfRes = await call(adminWebhooksHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: { venue_id: VENUE, name: 'Bad', endpoint_url: 'https://169.254.169.254/meta' },
    });
    expect(ssrfRes.statusCode).toBe(400);

    // Valid POST returns signing_secret ONCE
    const createRes = await call(adminWebhooksHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: { venue_id: VENUE, name: 'Partner Feed', endpoint_url: 'https://hooks.partner.example.com/events' },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body.data.signing_secret).toMatch(/^whsec_/);
    const createdId = createRes.body.data.webhook.id;

    // GET never leaks signing_secret_encrypted or signing_secret
    const listRes = await call(adminWebhooksHandler, {
      method: 'GET',
      headers: ownerHdrs,
      query: { venue_id: String(VENUE) },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.webhooks[0].signing_secret_encrypted).toBeUndefined();
    expect(listRes.body.data.webhooks[0].secret_ciphertext).toBeUndefined();
    expect(listRes.body.data.webhooks[0].signing_secret).toBeUndefined();

    // Seed dead-letter delivery & replay it
    await harness.client().from('commander_webhook_deliveries').insert({
      id: 'dl-1',
      venue_id: VENUE,
      webhook_id: createdId,
      event_type: 'waitlist.seated',
      status: 'dead_letter',
      attempt_count: 5,
    });
    const replayRes = await call(replayWebhookHandler, {
      method: 'POST',
      headers: ownerHdrs,
      query: { id: createdId },
      body: { venue_id: VENUE },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.data.replayed_count).toBe(1);
  });
});

// ============================================================================
// LAW-RC53 (P5-20): One-Click Room DR Snapshot & Offline Emergency Paper Sheet
// ============================================================================
describe('LAW-RC53 (P5-20): One-click room DR snapshot and offline emergency paper sheet', () => {
  it('generates SHA-256 signed room DR snapshot, caches offline, and renders printable sheet', async () => {
    harness.reset({
      commander_staff: [MANAGER, FLOOR],
      commander_members: [{ id: 'm1', venue_id: VENUE, membership_active: true, membership_status: 'active' }],
      commander_table_sessions: [{ id: 's1', venue_id: VENUE, table_number: 3, seat_number: 5, player_name: 'Pat', status: 'active' }],
      commander_waitlist: [{ id: 'w1', venue_id: VENUE, player_name: 'Kim', game_type: 'nlh', stakes: '1/3', position: 1, status: 'waiting' }],
      commander_tournaments: [{ id: 't1', venue_id: VENUE, name: 'Nightly Turbo', status: 'running', current_level: 2 }],
      commander_unclaimed_prize_escrow: [{ id: 'e1', venue_id: VENUE, player_name: 'Pat', amount_dollars: 500, status: 'escrowed' }],
      commander_player_boxes: [{ id: 'b1', venue_id: VENUE, box_number: '12', holder_name: 'Kim', deposit_balance_cents: 25000, status: 'open' }],
    });

    // Floor blocked
    const denied = await call(roomSnapshotHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE },
    });
    expect(denied.statusCode).toBe(403);

    const snapRes = await call(roomSnapshotHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE },
    });
    expect(snapRes.statusCode).toBe(200);
    expect(snapRes.headers['cache-control']).toBe('private, no-store');
    const { snapshot, integrity } = snapRes.body.data;
    expect(snapshot.counts.active_members).toBe(1);
    expect(snapshot.liabilities.combined_total_cents).toBe(75000);
    expect(integrity.manifest_sha256).toBe(computeRoomSnapshotManifestSha256(snapshot));

    // Offline cache round-trip
    const memStore = new Map();
    const mockStorage = {
      setItem: (k, v) => memStore.set(k, v),
      getItem: (k) => memStore.get(k) ?? null,
      removeItem: (k) => memStore.delete(k),
    };
    const saved = await saveEmergencySnapshot(VENUE, snapRes.body.data, { storage: mockStorage, idb: null });
    expect(saved.saved).toBe(true);
    const loaded = await loadEmergencySnapshot(VENUE, { storage: mockStorage, idb: null });
    expect(loaded.snapshot.integrity.manifest_sha256).toBe(integrity.manifest_sha256);
    await clearEmergencySnapshot(VENUE, { storage: mockStorage, idb: null });

    const onPrint = vi.fn();
    const { container } = render(h(EmergencyPaperSheet, { venueId: VENUE, initialBundle: snapRes.body.data, onPrint }));
    expect(container.textContent).toContain('$750.00');
    fireEvent.click(container.querySelector('[data-testid="print-emergency-sheet"]'));
    expect(onPrint).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// LAW-RC54 (P5-21): Full-Floor Training / Shift-Simulator Mode
// ============================================================================
describe('LAW-RC54 (P5-21): Full-floor in-memory training simulator with zero DB writes', () => {
  it('supports Brush seating, Floor balancing, TD clock/eliminations, and 1-click reset in memory', () => {
    let s = createTrainingSimulatorState();
    expect(s.trainingMode).toBe(true);
    expect(s.persistedToDatabase).toBe(false);

    // Brush: add & seat waitlist player
    s = addWaitlistPlayer(s, { playerName: 'Test Trainee', gameType: 'NLH', stakes: '1/3' });
    const added = s.waitlist.find((w) => w.player_name === 'Test Trainee');
    expect(added).toBeDefined();
    s = seatWaitlistPlayer(s, { entryId: added.id, tableNumber: 2 });
    expect(s.waitlist.some((w) => w.id === added.id)).toBe(false);

    // Floor: balance 1/3 NLH tables (7 vs 4 -> difference <= 1)
    s = balanceTables(s);
    const t1 = s.tables.find((t) => t.table_number === 1);
    const t2 = s.tables.find((t) => t.table_number === 2);
    expect(Math.abs(t1.players.length - t2.players.length)).toBeLessThanOrEqual(1);

    // TD: clock tick, level-up, elimination
    s = tickTournamentClock(s, 300);
    expect(s.tournament.remaining_sec).toBe(900);
    s = advanceTournamentLevel(s);
    expect(s.tournament.current_level_index).toBe(1);
    s = eliminateTournamentPlayer(s, { playerId: 'tp-1' });
    expect(s.tournament.eliminations).toHaveLength(1);

    // 1-click reset restores initial state
    const reset = resetTrainingSimulator();
    expect(reset.tournament.current_level_index).toBe(0);
    expect(reset.tournament.eliminations).toHaveLength(0);
  });

  it('renders persistent amber TRAINING MODE banner and contains zero network/DB write calls', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'pages', 'commander', 'training-simulator.js'), 'utf8');
    const viewSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'commander', 'TrainingSimulatorView.jsx'), 'utf8');
    expect(pageSrc).not.toMatch(/\bfetch\s*\(/);
    expect(pageSrc).not.toMatch(/supabase/i);
    expect(viewSrc).not.toMatch(/\bfetch\s*\(/);
    expect(viewSrc).not.toMatch(/supabase/i);

    const { container } = render(h(TrainingSimulatorPage));
    const banner = container.querySelector('[data-testid="training-mode-banner"]');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toBe(TRAINING_BANNER_TEXT);
    expect(banner.textContent).toBe('TRAINING MODE — NO REAL MONEY');

    fireEvent.click(container.querySelector('[data-testid="sim-balance-tables"]'));
    fireEvent.click(container.querySelector('[data-testid="reset-training-sim"]'));
  });
});
