/**
 * Phase 7 Lane C Hardening Laws (LAW-RC79 .. LAW-RC80)
 *
 * LAW-RC79: Room Launch Readiness 7-gate evaluator, API SLO p50/p95/p99 + error-budget
 *           breach tracker, and DashboardPulseBar fleet alert + public status page wiring.
 * LAW-RC80: Partner Webhook Retry Cron + Data-Integrity Canary CRON_SECRET fail-closed
 *           401/503 guards, Compliance Posture Packet auth + SHA-256 hash, and
 *           tsconfig.strict.json inclusion.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  LAUNCH_READINESS_GATES,
  evaluateRoomLaunchReadiness,
} from '../../src/lib/commander/roomLaunchReadiness.js';
import { createApiSloTracker } from '../../src/lib/commander/apiSloTracker.js';
import {
  verifyPartnerWebhookRetryBearer,
  computeExponentialBackoffSeconds,
  MAX_RETRY_ATTEMPTS,
} from '../../pages/api/internal/partner-webhook-retry.js';
import {
  verifyDataIntegrityCanaryBearer,
  CRITICAL_FINANCIAL_TABLES,
} from '../../pages/api/internal/data-integrity-canary.js';
import { computeCompliancePacketHash } from '../../pages/api/reports/compliance-posture-packet.js';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

describe('LAW-RC79: Room Launch Readiness, API SLO Tracker, Fleet Alert Pill & Public Status', () => {
  it('evaluates all 7 Room Launch Readiness gates accurately for empty, partial, and ready rooms', () => {
    expect(LAUNCH_READINESS_GATES).toEqual([
      'venue_profile_complete',
      'owner_pin_configured',
      'tables_and_games_active',
      'opening_bank_configured',
      'printer_online',
      'tv_display_paired',
      'comms_or_billing_ready',
    ]);

    const empty = evaluateRoomLaunchReadiness({});
    expect(empty.ready).toBe(false);
    expect(empty.passed_count).toBe(0);
    expect(empty.total_gates).toBe(7);
    expect(empty.score_pct).toBe(0);
    expect(empty.blocking_gates).toHaveLength(7);

    const ready = evaluateRoomLaunchReadiness({
      venue: { name: 'Bellagio Poker', timezone: 'America/Los_Angeles', city: 'Las Vegas' },
      staff_with_pin_count: 2,
      active_tables_count: 12,
      active_games_count: 4,
      opening_bank_cents: 2500000,
      printers_online_count: 2,
      displays_paired_count: 3,
      twilio_configured: true,
    });
    expect(ready.ready).toBe(true);
    expect(ready.passed_count).toBe(7);
    expect(ready.score_pct).toBe(100);
    expect(ready.blocking_gates).toEqual([]);
  });

  it('computes exact p50/p95/p99 latencies and detects 5xx error-budget breaches in a bounded ring buffer', () => {
    const tracker = createApiSloTracker({
      maxSamplesPerRoute: 100,
      defaultErrorBudgetPct: 2.0,
      defaultP95TargetMs: 200,
    });

    for (let i = 1; i <= 100; i += 1) {
      tracker.record('/api/commander/cashier', {
        latencyMs: i * 2, // 2ms..200ms
        statusCode: i <= 97 ? 200 : 500, // 3% 5xx -> breaches 2% budget
      });
    }

    const summary = tracker.summarizeRoute('/api/commander/cashier');
    expect(summary.sampleCount).toBe(100);
    expect(summary.p50Ms).toBe(100);
    expect(summary.p95Ms).toBe(190);
    expect(summary.p99Ms).toBe(198);
    expect(summary.error5xxCount).toBe(3);
    expect(summary.error5xxRatePct).toBe(3);
    expect(summary.errorBudgetBreached).toBe(true);
    expect(summary.latencySloBreached).toBe(false);
    expect(summary.sloBreached).toBe(true);

    // Bounded ring buffer never exceeds maxSamplesPerRoute
    for (let i = 0; i < 50; i += 1) {
      tracker.record('/api/commander/cashier', { latencyMs: 50, statusCode: 200 });
    }
    expect(tracker.summarizeRoute('/api/commander/cashier').sampleCount).toBe(100);
  });

  it('wires DashboardPulseBar fleet alert pill conditionally and mounts LaunchReadinessChecklist dynamically', () => {
    const pulseSrc = read('src/components/commander/dashboard/DashboardPulseBar.jsx');
    expect(pulseSrc).toContain('/api/system/hardware-fleet');
    expect(pulseSrc).toContain('pulse-hardware-fleet-alert');
    expect(pulseSrc).toContain('/commander/system-info');

    const sysInfoSrc = read('pages/commander/system-info.js');
    const onboardingSrc = read('pages/commander/onboarding.js');
    expect(sysInfoSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*LaunchReadinessChecklist/);
    expect(onboardingSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*LaunchReadinessChecklist/);

    const appSrc = read('pages/_app.js');
    expect(appSrc).toContain("'/commander/status'");
    expect(fs.existsSync(path.join(ROOT, 'pages/commander/status.js'))).toBe(true);
  });
});

describe('LAW-RC80: CRON_SECRET Fail-Closed Guards, Compliance Posture Packet & tsconfig.strict.json', () => {
  const prevCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  });

  it('partner-webhook-retry and data-integrity-canary fail closed with 503 when CRON_SECRET is unset and 401 on wrong token', () => {
    const unconfiguredRetry = verifyPartnerWebhookRetryBearer({ headers: {} }, {});
    expect(unconfiguredRetry.ok).toBe(false);
    expect(unconfiguredRetry.status).toBe(503);

    const unconfiguredCanary = verifyDataIntegrityCanaryBearer({ headers: {} }, {});
    expect(unconfiguredCanary.ok).toBe(false);
    expect(unconfiguredCanary.status).toBe(503);

    const env = { CRON_SECRET: 'super-secret-cron-token-2026' };
    expect(verifyPartnerWebhookRetryBearer({ headers: {} }, env).status).toBe(401);
    expect(verifyPartnerWebhookRetryBearer({ headers: { authorization: 'Bearer wrong' } }, env).status).toBe(401);
    expect(verifyPartnerWebhookRetryBearer({ headers: { authorization: 'Bearer super-secret-cron-token-2026' } }, env).ok).toBe(true);

    expect(verifyDataIntegrityCanaryBearer({ headers: {} }, env).status).toBe(401);
    expect(verifyDataIntegrityCanaryBearer({ headers: { authorization: 'Bearer wrong' } }, env).status).toBe(401);
    expect(verifyDataIntegrityCanaryBearer({ headers: { authorization: 'Bearer super-secret-cron-token-2026' } }, env).ok).toBe(true);

    expect(MAX_RETRY_ATTEMPTS).toBe(5);
    expect(computeExponentialBackoffSeconds(0)).toBe(60);
    expect(computeExponentialBackoffSeconds(1)).toBe(120);
    expect(computeExponentialBackoffSeconds(2)).toBe(240);
    expect(computeExponentialBackoffSeconds(3)).toBe(480);
    expect(computeExponentialBackoffSeconds(4)).toBe(960);
    expect(CRITICAL_FINANCIAL_TABLES.length).toBeGreaterThanOrEqual(4);
  });

  it('compliance-posture-packet enforces owner/manager auth, Cache-Control, and deterministic SHA-256 packet hash', () => {
    const src = read('pages/api/reports/compliance-posture-packet.js');
    expect(src).toContain('guardStaff');
    expect(src).toContain("['owner', 'manager']");
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('private, no-store');

    const h1 = computeCompliancePacketHash({ venue_id: 1, schema_version: 'commander-compliance-posture-v1' });
    const h2 = computeCompliancePacketHash({ venue_id: 1, schema_version: 'commander-compliance-posture-v1' });
    const h3 = computeCompliancePacketHash({ venue_id: 2, schema_version: 'commander-compliance-posture-v1' });
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const settingsSecSrc = read('src/components/commander/settings/SettingsSecondarySections.jsx');
    expect(settingsSecSrc).toContain('download-compliance-posture-packet');
    expect(settingsSecSrc).toContain('/api/reports/compliance-posture-packet');
  });

  it('enforces Cache-Control: private, no-store on all Phase 7 Lane C API routes', async () => {
    const retryMod = await import('../../pages/api/internal/partner-webhook-retry.js');
    delete process.env.CRON_SECRET;
    const res1 = mockRes();
    await retryMod.default({ method: 'POST', headers: {} }, res1);
    expect(res1.statusCode).toBe(503);
    expect(res1.headers['cache-control']).toBe('private, no-store');

    const canaryMod = await import('../../pages/api/internal/data-integrity-canary.js');
    const res2 = mockRes();
    await canaryMod.default({ method: 'GET', headers: {} }, res2);
    expect(res2.statusCode).toBe(503);
    expect(res2.headers['cache-control']).toBe('private, no-store');
  });

  it('includes all 8 Phase 7 strict-checked modules in tsconfig.strict.json and registers Playwright spec', () => {
    const tsconfig = JSON.parse(read('tsconfig.strict.json'));
    const include = Array.isArray(tsconfig.include) ? tsconfig.include : [];
    for (const file of [
      'pages/api/dealers/toke-seals.js',
      'pages/api/admin/emergency-revoke.js',
      'pages/api/tournaments/[id]/dead-stacks.js',
      'pages/api/tournaments/[id]/publish-results-pack.js',
      'src/lib/commander/chipDenomMatrix.js',
      'src/lib/commander/partnerWebhookDispatch.js',
      'src/lib/commander/roomLaunchReadiness.js',
      'src/lib/commander/apiSloTracker.js',
    ]) {
      expect(include).toContain(file);
    }

    const specs = read('scripts/ci/browser-specs.txt');
    expect(specs).toContain('tests/e2e/phase7-cage-td-and-readiness.spec.ts');
  });
});
