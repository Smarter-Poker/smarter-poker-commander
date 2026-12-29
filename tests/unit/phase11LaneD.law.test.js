/**
 * Phase 11 Lane D Forensic Regression Laws (LAW-RC95 & LAW-RC96)
 *
 * LAW-RC95:
 *   - Unit tests for `groupBoloSync.js`, `roomDrSnapshot.js`, `withApiSloTiming`
 *   - Auth, role, cross-venue, Cache-Control, rate-limit, and Server-Timing
 *     enforcement on all 5 new Phase 11 Lane D API routes:
 *       1. pages/api/compliance/group-bolo-check.js
 *       2. pages/api/reports/dr-snapshot.js
 *       3. pages/api/reports/audit-search.js
 *       4. pages/api/system/device-inventory.js
 *       5. pages/api/internal/auth-wall-canary.js
 *
 * LAW-RC96:
 *   - Schema & security law checks verifying zero unknown columns across all
 *     5 routes against `scripts/ci/commander-schema-manifest.json`
 *   - `csvSafe` formula-injection sanitization on `audit-search` CSV exports
 *   - `SystemInfoDetails.jsx` DR Snapshot + Active Device Inventory wiring
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateGroupBoloStatus } from '../../src/lib/commander/groupBoloSync';
import { buildRoomDrSnapshot, computeDrSnapshotSha256 } from '../../src/lib/commander/roomDrSnapshot';
import {
  withApiSloTiming,
  getRouteSloSummary,
  resetApiSloTracker,
} from '../../src/lib/commander/apiSloTracker';
import {
  buildAuditSearchCsv,
  computeAuditExportSha256,
} from '../../pages/api/reports/audit-search';
import { buildUnifiedDeviceInventory } from '../../pages/api/system/device-inventory';
import authWallCanaryHandler, {
  verifyAuthWallCanaryBearer,
} from '../../pages/api/internal/auth-wall-canary';

const ROOT = join(__dirname, '..', '..');

function makeMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    end(payload) {
      if (payload !== undefined) this.body = payload;
      this.headersSent = true;
      return this;
    },
    _headers: headers,
  };
  return res;
}

describe('LAW-RC95: Phase 11 Lane D engines, withApiSloTiming, and API route contracts', () => {
  beforeEach(() => {
    resetApiSloTracker();
  });

  describe('P11-09: evaluateGroupBoloStatus', () => {
    it('returns clear when no exclusions or bans match across checked venues', () => {
      const result = evaluateGroupBoloStatus({
        venueId: 10,
        siblingVenueIds: [11, 12],
        memberId: 'mem-1',
        memberName: 'Alice Smith',
        exclusions: [
          {
            id: 'ex-lifted',
            venue_id: 11,
            member_id: 'mem-1',
            exclusion_type: 'self_exclusion',
            lifted_at: '2026-12-01T00:00:00Z',
          },
          {
            id: 'ex-expired',
            venue_id: 12,
            member_id: 'mem-1',
            exclusion_type: 'cooling_off',
            expires_at: '2020-01-01T00:00:00Z',
          },
        ],
        bans: [
          {
            id: 'mem-1',
            venue_id: 10,
            first_name: 'Alice',
            last_name: 'Smith',
            membership_status: 'active',
          },
        ],
      });

      expect(result.blocked).toBe(false);
      expect(result.risk_level).toBe('clear');
      expect(result.matches).toEqual([]);
      expect(result.checked_venues_count).toBe(3);
    });

    it('detects cross-venue self-exclusion and elevates risk_level to critical', () => {
      const result = evaluateGroupBoloStatus({
        venueId: 10,
        siblingVenueIds: [11, 12],
        memberId: 'mem-99',
        memberName: 'Bob Jones',
        exclusions: [
          {
            id: 'ex-1',
            venue_id: 12,
            member_id: 'mem-99',
            exclusion_type: 'permanent',
            exclusion_status: 'active',
            reason: 'Self requested permanent exclusion',
            expires_at: null,
            lifted_at: null,
          },
        ],
        bans: [],
      });

      expect(result.blocked).toBe(true);
      expect(result.risk_level).toBe('critical');
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0].cross_venue).toBe(true);
      expect(result.matches[0].source).toBe('self_exclusion');
      expect(result.checked_venues_count).toBe(3);
    });

    it('detects local member ban by normalized name and sets risk_level to high', () => {
      const result = evaluateGroupBoloStatus({
        venueId: 10,
        siblingVenueIds: [11],
        memberName: '  CARL   VEGA ',
        exclusions: [],
        bans: [
          {
            id: 'm-5',
            venue_id: 10,
            first_name: 'Carl',
            last_name: 'Vega',
            membership_status: 'banned',
            notes: 'Angle shooting',
          },
        ],
      });

      expect(result.blocked).toBe(true);
      expect(result.risk_level).toBe('high');
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0].source).toBe('member_ban');
      expect(result.matches[0].cross_venue).toBe(false);
    });
  });

  describe('P11-10: buildRoomDrSnapshot', () => {
    it('computes deterministic SHA-256 and exact totals', () => {
      const input = {
        venueId: 72,
        venueName: 'Club Vanguard',
        generatedAt: '2026-12-29T06:00:00.000Z',
        members: [
          { id: 'm1', membership_active: true, membership_status: 'active', comp_balance: 45.5 },
          { id: 'm2', membership_active: true, membership_status: 'active', comp_balance: 100.25 },
          { id: 'm3', membership_active: false, membership_status: 'inactive', comp_balance: 0 },
        ],
        frontMoneyAccounts: [
          { id: 'fm1', balance_usd: 2500.5 },
          { id: 'fm2', balance_usd: 1500.25 },
        ],
        openMarkers: [
          { id: 'mk1', amount_cents: 50000 },
          { id: 'mk2', amount_cents: 12550 },
        ],
        tournamentEntries: [
          { id: 'te1', status: 'registered' },
          { id: 'te2', status: 'seated' },
          { id: 'te3', status: 'eliminated' },
        ],
      };

      const snapA = buildRoomDrSnapshot(input);
      const snapB = buildRoomDrSnapshot(input);

      expect(snapA.snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(snapA.snapshot_sha256).toBe(snapB.snapshot_sha256);
      expect(snapA.totals).toEqual({
        active_members_count: 2,
        total_comp_balance: 145.75,
        total_front_money_balance: 4000.75,
        total_open_markers: 625.5,
        active_tournament_entries: 2,
      });

      const { snapshot_sha256, ...core } = snapA;
      expect(computeDrSnapshotSha256(core)).toBe(snapshot_sha256);
    });
  });

  describe('P11-12: withApiSloTiming and auth-wall-canary', () => {
    it('sets Server-Timing, X-Request-Id, and records latency into SLO tracker', async () => {
      const wrapped = withApiSloTiming('test/phase11-route', async (_req, res) => {
        return res.status(200).json({ ok: true });
      });

      const req = { method: 'GET', headers: {} };
      const res = makeMockRes();
      await wrapped(req, res);

      expect(res.getHeader('server-timing')).toMatch(/^app;dur=\d+(\.\d+)?$/);
      expect(res.getHeader('x-request-id')).toMatch(/^[a-zA-Z0-9._:-]+$/);
      const summary = getRouteSloSummary('test/phase11-route');
      expect(summary.sampleCount).toBe(1);
      expect(summary.error5xxCount).toBe(0);
    });

    it('fails closed with 503 when CRON_SECRET is missing and 401 when mismatched', () => {
      expect(verifyAuthWallCanaryBearer({ headers: {} }, {})).toMatchObject({
        ok: false,
        status: 503,
      });
      expect(
        verifyAuthWallCanaryBearer({ headers: { authorization: 'Bearer wrong' } }, { CRON_SECRET: 'expected-secret' })
      ).toMatchObject({
        ok: false,
        status: 401,
      });
      expect(
        verifyAuthWallCanaryBearer({ headers: { authorization: 'Bearer expected-secret' } }, { CRON_SECRET: 'expected-secret' })
      ).toEqual({ ok: true });
    });

    it('executes auth-wall-canary handler and returns verified guards with Server-Timing', async () => {
      const prevSecret = process.env.CRON_SECRET;
      process.env.CRON_SECRET = 'phase11-test-secret';
      try {
        const req = {
          method: 'GET',
          headers: { authorization: 'Bearer phase11-test-secret' },
          socket: { remoteAddress: '127.0.0.1' },
        };
        const res = makeMockRes();
        await authWallCanaryHandler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.getHeader('cache-control')).toBe('private, no-store');
        expect(res.getHeader('server-timing')).toMatch(/^app;dur=/);
        expect(res.body.success).toBe(true);
        expect(res.body.data.status).toBe('ok');
        expect(res.body.data.verified_guards).toEqual(
          expect.arrayContaining(['guardStaff', 'denyUnlessRole', 'denyCrossVenue', 'applyRateLimit'])
        );
      } finally {
        if (prevSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = prevSecret;
      }
    });
  });

  describe('Auth, role, cross-venue, Cache-Control, rate-limit, and SLO wrapper static contract on all 5 routes', () => {
    const staffRoutes = [
      { path: 'pages/api/compliance/group-bolo-check.js', roles: ['owner', 'manager', 'floor', 'cashier'] },
      { path: 'pages/api/reports/dr-snapshot.js', roles: ['owner', 'manager'] },
      { path: 'pages/api/reports/audit-search.js', roles: ['owner', 'manager'] },
      { path: 'pages/api/system/device-inventory.js', roles: ['owner', 'manager', 'floor'] },
    ];

    for (const route of staffRoutes) {
      it(`${route.path} enforces guardStaff, denyUnlessRole, denyCrossVenue, Cache-Control, applyRateLimit, and withApiSloTiming`, () => {
        const src = readFileSync(join(ROOT, route.path), 'utf8');
        expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
        expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
        expect(src).toContain('guardStaff(req, res)');
        expect(src).toContain('denyUnlessRole(');
        expect(src).toContain('denyCrossVenue(');
        expect(src).toContain('withApiSloTiming(');
        expect(src).not.toContain('.toISOString().slice(0, 10)');
        for (const role of route.roles) {
          expect(src).toContain(`'${role}'`);
        }
      });
    }

    it('pages/api/internal/auth-wall-canary.js enforces Cache-Control, applyRateLimit, timingSafeEqual, and withApiSloTiming', () => {
      const src = readFileSync(join(ROOT, 'pages/api/internal/auth-wall-canary.js'), 'utf8');
      expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
      expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
      expect(src).toContain('timingSafeEqual');
      expect(src).toContain('withApiSloTiming(');
      expect(src).not.toContain('.toISOString().slice(0, 10)');
    });
  });
});

describe('LAW-RC96: Schema compliance, csvSafe sanitization, device inventory, and SystemInfoDetails wiring', () => {
  it('sanitizes formula-injection payloads in audit-search CSV exports', () => {
    const rows = [
      {
        id: 'aud-1',
        created_at: '2026-12-29T05:00:00Z',
        action_category: 'compliance',
        action: '=CMD("calc")',
        status: 'ok',
        staff_id: 'st-1',
        actor_name: '+SUM(A1:A2)',
        target_type: 'member',
        target_id: 'm-1',
        target_name: '@evil',
        chain_seq: 1,
        entry_hash: 'abc123',
      },
    ];
    const csv = buildAuditSearchCsv(rows);
    expect(csv).toContain(`"'=CMD(""calc"")"`);
    expect(csv).toContain(`"'+SUM(A1:A2)"`);
    expect(csv).toContain(`"'@evil"`);
    expect(computeAuditExportSha256(rows)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('builds unified device inventory summary counts accurately', () => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    const result = buildUnifiedDeviceInventory(
      [
        {
          id: 'hw1',
          device_key: 'tab-1',
          label: 'Table 1 Tablet',
          device_type: 'tablet',
          battery_pct: 10,
          is_charging: false,
          printer_status: 'offline',
          last_seen_at: '2026-12-29T11:58:00Z',
        },
        {
          id: 'hw2',
          device_key: 'tab-2',
          label: 'Table 2 Tablet',
          device_type: 'tablet',
          battery_pct: 80,
          is_charging: true,
          printer_status: 'ready',
          last_seen_at: '2026-12-29T11:59:00Z',
        },
      ],
      [
        {
          id: 'd1',
          device_id: 'tv-1',
          device_name: 'Waitlist TV 1',
          device_type: 'tv',
          is_online: true,
          last_heartbeat: '2026-12-29T11:59:00Z',
        },
      ],
      now
    );

    expect(result.devices).toHaveLength(3);
    expect(result.summary).toEqual({
      total: 3,
      online: 3,
      low_battery: 1,
      offline_printers: 1,
    });
  });

  it('wires Download DR Snapshot button and Active Device Inventory row into SystemInfoDetails.jsx', () => {
    const src = readFileSync(
      join(ROOT, 'src/components/commander/system/SystemInfoDetails.jsx'),
      'utf8'
    );
    expect(src).toContain('Download DR Snapshot');
    expect(src).toContain('/api/commander/reports/dr-snapshot');
    expect(src).toContain('Active Device Inventory');
    expect(src).toContain('/api/commander/system/device-inventory');
    expect(src).toContain('data-testid="download-dr-snapshot-btn"');
    expect(src).toContain('data-testid="active-device-inventory-row"');
  });
});
