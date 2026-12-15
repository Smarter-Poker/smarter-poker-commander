/**
 * Round 4 Hardening Tests — Items #12, #13, #14
 *  - #12: Live Operations & Compliance Health (systemHealthOps.js, /api/reports/system-health-ops, SystemHealthOpsPanel)
 *  - #13: Real-Time Shrinkage & High-Severity Anomaly Alerts + Missed Heartbeats in Needs Attention
 *  - #14: Async Chunked Export Runner with Live Progress, Role-Scoped Permissions & Audit Logging
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';

const auditCalls = vi.hoisted(() => []);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: {
    EXPORT_REQUEST: { action: 'export_request', category: 'export' },
    EXPORT_DOWNLOAD: { action: 'export_download', category: 'export' },
  },
  logAction: vi.fn(async (auditAction, params) => {
    auditCalls.push({ auditAction, params });
    return { ok: true };
  }),
}));

const {
  evaluateCronHeartbeats,
  summarizeAuditChainHealth,
  summarizeCtrHealth,
  summarizeExportStorage,
  summarizeAccountingHealth,
  evaluateSystemHealthOps,
  PURGE_EXPORTS_JOB_NAME,
  STORAGE_PURGE_JOB_NAME,
} = await import('../../src/lib/commander/systemHealthOps.js');

const {
  canViewAnomalyAlerts,
  extractHighSeverityAnomalies,
  formatMissedHeartbeatAttentionRows,
} = await import('../../src/lib/commander/anomalyAlerts.js');

const {
  canRoleExportType,
  evaluateExportPermission,
  exportStageForProgress,
  runChunkedExport,
  EXPORT_STAGES,
} = await import('../../src/lib/commander/asyncExportRunner.js');

const { default: systemHealthOpsHandler } = await import('../../pages/api/reports/system-health-ops.js');
const { default: floorAttentionHandler } = await import('../../pages/api/floor/attention.js');
const { default: exportsHandler } = await import('../../pages/api/exports/index.js');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings.js');

const ROOT = join(__dirname, '..', '..');
const NOW = Date.parse('2026-12-12T12:00:00Z');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms, base = NOW) => new Date(base - ms).toISOString();
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const STAFF = {
  owner: staffRow('own-1', 12, 'owner'),
  manager: staffRow('mgr-1', 12, 'manager'),
  floor: staffRow('flr-1', 12, 'floor'),
  dealer: staffRow('dlr-1', 12, 'dealer'),
  brush: staffRow('brs-1', 12, 'brush'),
  otherVenueMgr: staffRow('mgr-99', 99, 'manager'),
};

function setupDb(seed = {}) {
  const db = harness.reset({
    commander_staff: Object.values(STAFF),
    poker_venues: [
      { id: 12, name: 'Test Room 12', timezone: 'America/Chicago', commander_tier: 'club' },
      { id: 99, name: 'Other Room 99', timezone: 'America/Chicago', commander_tier: 'club' },
    ],
    commander_subscriptions: [
      { venue_id: 12, tier: 'club', status: 'active', created_at: ago(30 * DAY) },
    ],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: { tc_config: { device_credential_version: 2, business_day_rollover_hour: 4 } } },
    ],
    commander_venue_reward_rules: [{ venue_id: 12, max_session_hours: 24 }],
    commander_tables: [],
    commander_floor_calls: [],
    commander_dealers: [],
    commander_dealer_rotations: [],
    commander_games: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_table_displays: [],
    commander_cash_transactions: [],
    commander_audit_logs: [],
    commander_member_comp_log: [],
    commander_audit_chain_checkpoints: [],
    commander_audit_chain_anchors: [],
    cron_execution_log: [],
    commander_ctr_filings: [],
    commander_export_jobs: [],
    commander_accounting_connections: [],
    commander_accounting_posts: [],
    ...seed,
  });

  // Add like/not/storage helpers onto the in-memory fake DB client
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    b.not = (col, op, val) => (op === 'is' && val === null ? b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined')) : b);
    return b;
  };
  const objects = {};
  db.storageObjects = objects;
  db.storageUploadError = null;
  db.client.storage = {
    from: (bucket) => ({
      upload: async (path, body, opts) => {
        if (db.storageUploadError) return { data: null, error: { message: db.storageUploadError } };
        objects[`${bucket}/${path}`] = { body: Buffer.from(body), contentType: opts?.contentType };
        return { data: { path }, error: null };
      },
      remove: async (paths) => {
        for (const p of paths) delete objects[`${bucket}/${p}`];
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };
  clearVenueSettingsCache();
  return db;
}

beforeEach(() => {
  auditCalls.length = 0;
  setupDb();
});

// ============================================================================
// ITEM #12: Live Operations & Compliance Health + Missed-Heartbeat Monitoring
// ============================================================================
describe('Item #12 — systemHealthOps pure evaluators', () => {
  it('evaluateCronHeartbeats classifies healthy, warning (>90m / >26h), critical (>150m / >50h), missing, and failed runs', () => {
    const healthy = evaluateCronHeartbeats(
      [{ id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: ago(30 * MIN), completed_at: ago(30 * MIN) }],
      NOW,
      { anchors: [{ id: 1, venue_key: 12, anchor_date: '2026-12-12', verified: true, anchored_at: ago(6 * HOUR) }] }
    );
    expect(healthy.status).toBe('healthy');
    expect(healthy.missed_heartbeats).toEqual([]);
    expect(healthy.failed_count).toBe(0);

    const warn = evaluateCronHeartbeats(
      [{ id: 2, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: ago(110 * MIN), completed_at: ago(110 * MIN) }],
      NOW,
      { anchors: [{ id: 2, venue_key: 12, anchor_date: '2026-12-11', verified: true, anchored_at: ago(30 * HOUR) }] }
    );
    expect(warn.status).toBe('degraded');
    expect(warn.missed_heartbeats).toHaveLength(2);
    expect(warn.missed_heartbeats.every((a) => a.severity === 'warning')).toBe(true);

    const crit = evaluateCronHeartbeats(
      [
        { id: 3, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: ago(180 * MIN), completed_at: ago(180 * MIN) },
        { id: 4, job_name: '/commander/internal/weekly-owner-report', status: 'error', started_at: ago(10 * MIN), completed_at: ago(10 * MIN), error: 'SMTP timeout' },
      ],
      NOW,
      { anchors: [{ id: 3, venue_key: 12, anchor_date: '2026-12-09', verified: true, anchored_at: ago(55 * HOUR) }] }
    );
    expect(crit.status).toBe('critical');
    expect(crit.failed_count).toBe(1);
    expect(crit.missed_heartbeats.filter((a) => a.severity === 'critical')).toHaveLength(2);
    expect(crit.alerts.some((a) => a.code === 'CRON_JOB_FAILED' && a.job_name === '/commander/internal/weekly-owner-report')).toBe(true);

    const empty = evaluateCronHeartbeats([], NOW, { anchors: [] });
    expect(empty.status).toBe('critical');
    expect(empty.missed_heartbeats.length).toBeGreaterThanOrEqual(2);
  });

  it.each([11, 24, 25, 26])('keeps a successful daily storage purge healthy at %i hours, including the autumn clock change', (hours) => {
    const health = evaluateCronHeartbeats([
      { job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', completed_at: ago(30 * MIN) },
      { job_name: STORAGE_PURGE_JOB_NAME, status: 'success', completed_at: ago(hours * HOUR) },
    ], NOW);

    expect(health.status).toBe('healthy');
    expect(health.alerts).toEqual([]);
    expect(health.jobs.find((job) => job.job_name === STORAGE_PURGE_JOB_NAME)).toMatchObject({
      expected_interval_minutes: 1440,
      status: 'healthy',
      missed_heartbeat: false,
    });
    expect(health.jobs.find((job) => job.job_name === PURGE_EXPORTS_JOB_NAME).expected_interval_minutes).toBe(60);
  });

  it.each([
    [26 * 60 + 1, 'warning', 'degraded'],
    [50 * 60, 'warning', 'degraded'],
    [50 * 60 + 1, 'critical', 'critical'],
  ])('alerts for a genuinely overdue daily storage purge at %i minutes', (minutes, severity, status) => {
    const health = evaluateCronHeartbeats([
      { job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', completed_at: ago(30 * MIN) },
      { job_name: STORAGE_PURGE_JOB_NAME, status: 'success', completed_at: ago(minutes * MIN) },
    ], NOW);

    expect(health.status).toBe(status);
    expect(health.missed_heartbeats).toHaveLength(1);
    expect(health.missed_heartbeats[0]).toMatchObject({ job_name: STORAGE_PURGE_JOB_NAME, severity });
  });

  it.each([1, 3])('reports %i failed daily storage purge attempts immediately, before the next heartbeat is due', (failedCount) => {
    const health = evaluateCronHeartbeats([
      { job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', completed_at: ago(30 * MIN) },
      { job_name: STORAGE_PURGE_JOB_NAME, status: 'success', completed_at: ago(11 * HOUR) },
      ...Array.from({ length: failedCount }, (_, index) => ({
        job_name: STORAGE_PURGE_JOB_NAME,
        status: 'error',
        completed_at: ago((index + 1) * 10 * MIN),
        error: 'Storage API Unavailable',
      })),
    ], NOW);

    expect(health.status).toBe(failedCount === 3 ? 'critical' : 'degraded');
    expect(health.failed_count).toBe(failedCount);
    expect(health.missed_heartbeats).toEqual([]);
    expect(health.alerts).toHaveLength(1);
    expect(health.alerts[0]).toMatchObject({
      code: 'CRON_JOB_FAILED',
      job_name: STORAGE_PURGE_JOB_NAME,
      severity: failedCount === 3 ? 'critical' : 'warning',
    });
    expect(health.alerts[0].detail).toContain('Storage API Unavailable');
  });

  it('keeps a daily storage purge with no successful receipt critical', () => {
    const health = evaluateCronHeartbeats([
      { job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', completed_at: ago(30 * MIN) },
      { job_name: STORAGE_PURGE_JOB_NAME, status: 'error', completed_at: ago(5 * MIN), error: 'Ticket Refused' },
    ], NOW);

    expect(health.status).toBe('critical');
    expect(health.missed_heartbeats).toHaveLength(1);
    expect(health.missed_heartbeats[0]).toMatchObject({ job_name: STORAGE_PURGE_JOB_NAME, severity: 'critical' });
    expect(health.missed_heartbeats[0].detail).toContain('No Successful Run Recorded');
  });

  it('summarizeAuditChainHealth tracks per-venue chain_seq, last_verified_at, and broken/unverified flags', () => {
    const healthy = summarizeAuditChainHealth(
      [{ venue_key: 12, chain_seq: 420, entry_hash: 'abc123def456', checked_at: ago(4 * HOUR) }],
      [{ id: 1, venue_key: 12, anchor_date: '2026-12-12', head_seq: 420, head_hash: 'abc123def456', verified: true, anchored_at: ago(4 * HOUR) }],
      NOW
    );
    expect(healthy.status).toBe('healthy');
    expect(healthy.broken).toBe(false);
    expect(healthy.unverified).toBe(false);
    expect(healthy.latest_chain_seq).toBe(420);
    expect(healthy.per_venue).toHaveLength(1);
    expect(healthy.per_venue[0].last_verified_at).toBe(ago(4 * HOUR));

    const broken = summarizeAuditChainHealth(
      [{ venue_key: 12, chain_seq: 420, entry_hash: 'abc123', checked_at: ago(2 * HOUR) }],
      [{ id: 2, venue_key: 12, anchor_date: '2026-12-12', head_seq: 420, head_hash: 'abc123', verified: false, reason: 'A Link Is Missing', anchored_at: ago(1 * HOUR) }],
      NOW
    );
    expect(broken.status).toBe('critical');
    expect(broken.broken).toBe(true);
    expect(broken.unverified).toBe(true);
    expect(broken.reason).toBe('A Link Is Missing');
    expect(broken.alerts[0].code).toBe('AUDIT_CHAIN_BROKEN');
  });

  it('summarizeCtrHealth counts open, Day-12 warning, and Day-15 overdue CTR filings accurately', () => {
    // Business today = 2026-12-12
    const summary = summarizeCtrHealth(
      [
        { id: 'c1', business_date: '2026-12-10', due_date: '2026-12-25', player_name: 'Fresh Player', total_cash_in: 12000, filed_at: null },
        { id: 'c2', business_date: '2026-11-30', due_date: '2026-12-15', player_name: 'Day12 Player', total_cash_in: 14000, filed_at: null }, // 3 days left -> Day 12!
        { id: 'c3', business_date: '2026-11-27', due_date: '2026-12-12', player_name: 'DueToday Player', total_cash_out: 15000, filed_at: null }, // 0 days left -> warning/due today
        { id: 'c4', business_date: '2026-11-25', due_date: '2026-12-10', player_name: 'Overdue Player', total_cash_in: 20000, filed_at: null }, // -2 days -> overdue!
        { id: 'c5', business_date: '2026-11-20', due_date: '2026-12-05', player_name: 'Filed Player', total_cash_in: 11000, filed_at: ago(5 * DAY), bsa_id: 'BSA-123' },
      ],
      NOW,
      '2026-12-12'
    );
    expect(summary.open_count).toBe(4);
    expect(summary.filed_count).toBe(1);
    expect(summary.warning_count).toBe(2);
    expect(summary.due_today_count).toBe(1);
    expect(summary.overdue_count).toBe(1);
    expect(summary.status).toBe('critical');
    expect(summary.next_due_date).toBe('2026-12-10');
  });

  it('summarizeExportStorage and summarizeAccountingHealth aggregate usage, unpurged expired jobs, and unresolved sync failures', () => {
    const exp = summarizeExportStorage([
      { id: 'e1', export_type: 'players', status: 'completed', file_size: 4096, storage_path: '12/e1.csv', storage_purged_at: null, expires_at: new Date(NOW + 5 * DAY).toISOString() },
      { id: 'e2', export_type: 'cashier_ledger', status: 'completed', file_size: 8192, storage_path: '12/e2.csv', storage_purged_at: null, expires_at: ago(30 * HOUR) },
      { id: 'e3', export_type: 'comps', status: 'completed', file_size: 2048, storage_path: '12/e3.csv', storage_purged_at: ago(1 * HOUR), expires_at: ago(48 * HOUR) },
      { id: 'e4', export_type: 'audit_logs', status: 'failed', file_size: 0, expires_at: new Date(NOW + 5 * DAY).toISOString() },
    ], NOW);
    expect(exp.active_jobs).toBe(1);
    expect(exp.failed_jobs).toBe(1);
    expect(exp.total_stored_bytes).toBe(4096 + 8192);
    expect(exp.unpurged_expired_count).toBe(1);
    expect(exp.oldest_unpurged_expired_job.id).toBe('e2');
    expect(exp.status).toBe('critical'); // >24h unpurged expired

    const acct = summarizeAccountingHealth(
      [
        { provider: 'quickbooks', org_name: 'Club LLC', connected_at: ago(10 * DAY), disconnected_at: null, token_expires_at: new Date(NOW + HOUR).toISOString() },
        { provider: 'xero', org_name: 'Old Org', connected_at: ago(20 * DAY), disconnected_at: ago(2 * DAY), token_expires_at: null },
      ],
      [
        { id: 'p1', provider: 'quickbooks', business_date: '2026-12-10', status: 'failed', error: 'Auth err', created_at: ago(20 * HOUR) },
        { id: 'p2', provider: 'quickbooks', business_date: '2026-12-10', status: 'posted', provider_ref: 'QB-1', posted_at: ago(18 * HOUR), created_at: ago(18 * HOUR) },
        { id: 'p3', provider: 'quickbooks', business_date: '2026-12-11', status: 'failed', error: 'Rate limit', created_at: ago(2 * HOUR) },
      ],
      NOW
    );
    expect(acct.connected_count).toBe(1);
    expect(acct.connected_providers[0].provider).toBe('quickbooks');
    expect(acct.failed_posts_count).toBe(2);
    expect(acct.unresolved_failed_count).toBe(1); // 2026-12-10 was retried & posted!
    expect(acct.status).toBe('degraded');
  });

  it.each(['report', 'attention'])('keeps overdue daily receipts visible behind 210 hourly purges in %s', async (surface) => {
    const now = Date.now();
    const receipt = (job_name, age, id) => {
      const timestamp = new Date(now - age).toISOString();
      return { id, job_name, status: 'success', started_at: timestamp, completed_at: timestamp };
    };
    setupDb({
      cron_execution_log: [
        ...Array.from({ length: 210 }, (_, i) => receipt(PURGE_EXPORTS_JOB_NAME, i * HOUR + MIN, i + 1)),
        receipt(STORAGE_PURGE_JOB_NAME, 211 * HOUR, 211),
      ],
    });
    const handler = surface === 'report' ? systemHealthOpsHandler : floorAttentionHandler;
    const res = await call(handler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.manager) });
    expect(res.statusCode).toBe(200);
    if (surface === 'report') {
      expect(res.body.data.cron_heartbeats.missed_heartbeats).toContainEqual(
        expect.objectContaining({ job_name: STORAGE_PURGE_JOB_NAME, severity: 'critical' })
      );
    } else {
      expect(res.body.system_alerts.rows).toContainEqual(
        expect.objectContaining({ label: expect.stringContaining('Export Storage Purge Relay'), severity: 'critical' })
      );
    }
  });

  it('GET /api/reports/system-health-ops enforces guardManager, denyCrossVenue, no-store, and fails closed on critical DB outage', async () => {
    const liveNow = Date.now();
    const liveAgo = (ms) => new Date(liveNow - ms).toISOString();
    setupDb({
      commander_audit_chain_checkpoints: [{ venue_key: 12, chain_seq: 99, entry_hash: 'deadbeef', checked_at: liveAgo(2 * HOUR) }],
      commander_audit_chain_anchors: [{ id: 1, venue_key: 12, anchor_date: new Date(liveNow).toISOString().slice(0, 10), head_seq: 99, head_hash: 'deadbeef', verified: true, anchored_at: liveAgo(2 * HOUR) }],
      cron_execution_log: [{ id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: liveAgo(20 * MIN), completed_at: liveAgo(20 * MIN) }],
    });

    // Unauthenticated -> 401
    const unauth = await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '12' } });
    expect(unauth.statusCode).toBe(401);

    // Non-manager -> 403
    const dealerRes = await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.dealer) });
    expect(dealerRes.statusCode).toBe(403);

    // Cross-venue -> 403
    const crossVenue = await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '99' }, headers: await staffHeader(STAFF.manager) });
    expect(crossVenue.statusCode).toBe(403);

    // Wrong method -> 405
    const postRes = await call(systemHealthOpsHandler, { method: 'POST', headers: await staffHeader(STAFF.manager) });
    expect(postRes.statusCode).toBe(405);

    // Manager valid read -> 200 healthy
    const ok = await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.manager) });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.body.success).toBe(true);
    expect(ok.body.data.overall_status).toBe('healthy');
    expect(ok.body.data.audit_chain.latest_chain_seq).toBe(99);
    expect(ok.body.data.cron_heartbeats.missed_heartbeats).toEqual([]);

    // Fail-closed: critical compliance source failure -> 503
    harness.db.failTables.commander_audit_chain_anchors = true;
    const failed = await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.manager) });
    expect(failed.statusCode).toBe(503);
    expect(failed.body.success).toBe(false);
    expect(failed.body.failed_sources).toContain('audit_chain_anchors');
  });

  it('SystemHealthOpsPanel uses SatinButton (zero raw buttons, zero raw dialogs) and is wired into system-info.js', () => {
    const panelSrc = readFileSync(join(ROOT, 'src/components/commander/system/SystemHealthOpsPanel.jsx'), 'utf8');
    expect(panelSrc).toContain('SatinButton');
    expect(panelSrc).not.toMatch(/<button[\s>]/);
    expect(panelSrc).not.toMatch(/role=["']dialog["']/);
    const sysInfoSrc = readFileSync(join(ROOT, 'pages/commander/system-info.js'), 'utf8');
    expect(sysInfoSrc).toContain("import('../../src/components/commander/system/SystemInfoDetails')");
    expect(sysInfoSrc).toContain('<SystemInfoDetails');
    const detailsSrc = readFileSync(join(ROOT, 'src/components/commander/system/SystemInfoDetails.jsx'), 'utf8');
    expect(detailsSrc).toContain("import('./SystemHealthOpsPanel')");
    expect(detailsSrc).toContain('<SystemHealthOpsPanel');
  });
});

// ============================================================================
// ITEM #13: Real-Time Shrinkage & High-Severity Anomaly Alerts in Needs Attention
// ============================================================================
describe('Item #13 — Real-time anomaly alerts & missed heartbeats in Needs Attention', () => {
  it('extractHighSeverityAnomalies detects all 5 high-severity patterns and links to Anomaly Radar', () => {
    const alerts = extractHighSeverityAnomalies({
      cashTx: [
        // Void spike (5 voids by Cashier Sam)
        ...Array.from({ length: 5 }, (_, i) => ({
          id: `v-${i}`, type: 'buy_in', amount: 600, processed_by: 'Cashier Sam', voided_by: 'Cashier Sam', voided_at: ago((i + 1) * 10 * MIN), created_at: ago((i + 1) * 15 * MIN),
        })),
        // Large rapid cash-outs (2 x $4,000 in 15 min)
        { id: 'co-1', type: 'cash_out', amount: 4000, player_name: 'High Roller', processed_by: 'Cage 1', created_at: ago(20 * MIN) },
        { id: 'co-2', type: 'cash_out', amount: 6500, player_name: 'High Roller', processed_by: 'Cage 1', created_at: ago(5 * MIN) },
      ],
      timeSessions: [
        { id: 'ts-1', total_charge: 120, amount_paid: 0, ended_by: 'Floor Joe', ended_at: ago(1 * HOUR), started_at: ago(4 * HOUR) },
        { id: 'ts-2', total_charge: 110, amount_paid: 10, ended_by: 'Floor Joe', ended_at: ago(30 * MIN), started_at: ago(3 * HOUR) },
      ],
      compLogs: Array.from({ length: 5 }, (_, i) => ({
        id: `cmp-${i}`, amount: 150, type: 'grant', authorized_by: 'Floor Amy', created_at: ago((i + 1) * 15 * MIN),
      })),
      auditLogs: [
        ...Array.from({ length: 6 }, (_, i) => ({
          id: `pin-${i}`, action: 'pin_verify_failed', action_category: 'auth', status: 'failure', actor_name: 'Terminal 2', created_at: ago((i + 1) * 5 * MIN),
        })),
        { id: 'pin-lock', action: 'pin_lockout', action_category: 'auth', status: 'failure', actor_name: 'Terminal 2', metadata: { locked_out: true }, created_at: ago(2 * MIN) },
      ],
      now: NOW,
    });

    const categories = alerts.map((a) => a.category);
    expect(categories).toEqual(expect.arrayContaining([
      'void_spike',
      'time_billing_override',
      'comp_burst',
      'pin_lockout',
      'rapid_cashout',
    ]));
    for (const alert of alerts) {
      expect(['high', 'critical']).toContain(alert.severity);
      expect(alert.href).toMatch(/^\/commander\/reports\?panel=anomaly-radar&alert=/);
    }
    // Critical items sort before high items
    expect(alerts[0].severity).toBe('critical');
    expect(alerts[0].rank).toBe(0);
  });

  it('produces zero alerts on calm operational telemetry and scopes role visibility cleanly', () => {
    const calm = extractHighSeverityAnomalies({
      cashTx: [{ id: 'c1', type: 'buy_in', amount: 300, created_at: ago(10 * MIN) }],
      compLogs: [{ id: 'g1', amount: 25, type: 'grant', created_at: ago(20 * MIN) }, { id: 'r1', amount: 500, type: 'redeem', created_at: ago(5 * MIN) }],
      timeSessions: [{ id: 's1', total_charge: 40, amount_paid: 40, ended_at: ago(10 * MIN) }],
      auditLogs: [{ id: 'a1', action: 'login', action_category: 'auth', status: 'success', created_at: ago(10 * MIN) }],
      now: NOW,
    });
    expect(calm).toEqual([]);
    expect(canViewAnomalyAlerts('owner')).toBe(true);
    expect(canViewAnomalyAlerts('manager')).toBe(true);
    expect(canViewAnomalyAlerts('gm')).toBe(true);
    expect(canViewAnomalyAlerts('admin')).toBe(true);
    expect(canViewAnomalyAlerts('floor')).toBe(false);
    expect(canViewAnomalyAlerts('dealer')).toBe(false);
    expect(canViewAnomalyAlerts('brush')).toBe(false);
  });

  it('GET /api/floor/attention surfaces anomaly alerts and critical missed heartbeats ONLY to manager/owner roles without altering feeds', async () => {
    const realNow = Date.now();
    const recentAgo = (ms) => new Date(realNow - ms).toISOString();
    setupDb({
      commander_cash_transactions: [
        { id: uuid(1), venue_id: 12, type: 'cash_out', amount: 11000, player_name: 'Whale', processed_by: 'Cage', created_at: recentAgo(10 * MIN) },
      ],
      cron_execution_log: [
        { id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: recentAgo(200 * MIN), completed_at: recentAgo(200 * MIN) },
      ],
      commander_audit_chain_anchors: [
        { id: 1, venue_key: 12, anchor_date: '2026-12-09', verified: false, reason: 'Hash Mismatch', anchored_at: recentAgo(2 * HOUR) },
      ],
    });

    const mgrRes = await call(floorAttentionHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.manager) });
    expect(mgrRes.statusCode).toBe(200);
    expect(Object.keys(mgrRes.body.feeds).sort()).toEqual(['calls', 'clocks', 'dealers', 'moves', 'tablets']);
    expect(mgrRes.body.anomaly_alerts.rows).toHaveLength(1);
    expect(mgrRes.body.anomaly_alerts.rows[0]).toMatchObject({
      category: 'rapid_cashout',
      severity: 'critical',
    });
    expect(mgrRes.body.system_alerts.rows.length).toBeGreaterThanOrEqual(2);
    expect(mgrRes.body.system_alerts.rows.every((r) => r.href.startsWith('/commander/system-info'))).toBe(true);

    // Floor & dealer roles must NOT see anomaly_alerts or system_alerts
    const flrRes = await call(floorAttentionHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.floor) });
    expect(flrRes.statusCode).toBe(200);
    expect(flrRes.body.anomaly_alerts).toBeUndefined();
    expect(flrRes.body.system_alerts).toBeUndefined();

    const dlrRes = await call(floorAttentionHandler, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(STAFF.dealer) });
    expect(dlrRes.statusCode).toBe(200);
    expect(dlrRes.body.anomaly_alerts).toBeUndefined();
    expect(dlrRes.body.system_alerts).toBeUndefined();
  });

  it('formatMissedHeartbeatAttentionRows keeps only critical heartbeat and broken audit chain alerts', () => {
    const ops = evaluateSystemHealthOps({
      cronLogs: [{ id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: ago(100 * MIN), completed_at: ago(100 * MIN) }],
      anchors: [{ id: 1, venue_key: 12, anchor_date: '2026-12-08', verified: true, anchored_at: ago(60 * HOUR) }],
      now: NOW,
    });
    const rows = formatMissedHeartbeatAttentionRows(ops.alerts);
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe('critical');
    expect(rows[0].href).toContain('/commander/system-info');
  });
});

// ============================================================================
// ITEM #14: Async Chunked Export Runner, Live Progress, Role Scoping & Audit Log
// ============================================================================
describe('Item #14 — Async chunked export runner, role permissions, progress polling & audit logs', () => {
  it('enforces role-scoped export permissions blocking dealer/brush/staff from sensitive exports while allowing manager/owner/gm/admin', () => {
    for (const role of ['owner', 'manager', 'gm', 'admin']) {
      for (const type of ['tax_w2g', 'tax_events', 'audit_logs', 'cashier_ledger', 'cash_transactions', 'players']) {
        expect(canRoleExportType(role, type), `${role} -> ${type}`).toBe(true);
      }
    }
    for (const role of ['dealer', 'brush', 'staff', 'cashier', 'security', '']) {
      for (const type of ['tax_w2g', 'tax_events', 'audit_logs', 'cashier_ledger', 'cash_transactions']) {
        expect(canRoleExportType(role, type), `${role} -> ${type}`).toBe(false);
        const verdict = evaluateExportPermission({ role }, type);
        expect(verdict.allowed).toBe(false);
        expect(verdict.code).toBe('EXPORT_PERMISSION_DENIED');
      }
    }
    // Floor cannot export sensitive financial/tax/audit datasets
    expect(canRoleExportType('floor', 'tax_w2g')).toBe(false);
    expect(canRoleExportType('floor', 'audit_logs')).toBe(false);
    expect(canRoleExportType('floor', 'cashier_ledger')).toBe(false);
  });

  it('runChunkedExport advances through explicit stages (10% -> 25%-70% -> 85% -> 95% -> 100%) and writes an audit record', async () => {
    const jobId = uuid(701);
    const db = setupDb({
      commander_export_jobs: [{ id: jobId, venue_id: 12, export_type: 'cashier_ledger', format: 'csv', status: 'pending', progress: 0 }],
      commander_cash_transactions: Array.from({ length: 25 }, (_, i) => ({
        id: uuid(i + 1), venue_id: 12, amount: (i + 1) * 100, created_at: ago((25 - i) * MIN),
      })),
    });

    const stageEvents = [];
    const result = await runChunkedExport({
      sb: db.client,
      exportId: jobId,
      staff: STAFF.manager,
      pageSize: 10,
      maxRows: 1000,
      orderColumn: 'created_at',
      buildSourceQuery: () => () => db.client.from('commander_cash_transactions').select('*').eq('venue_id', 12),
      formatContent: (rows) => `id,amount\n${rows.map((r) => `${r.id},${r.amount}`).join('\n')}`,
      uploadFile: async (sb, { venueId, jobId: jid, format, content }) => {
        const path = `${venueId}/${jid}.${format}`;
        await sb.storage.from('commander-exports').upload(path, Buffer.from(content), { contentType: 'text/csv; charset=utf-8' });
        return path;
      },
      onProgress: (ev) => stageEvents.push(ev),
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe('completed');
    expect(result.progress).toBe(100);
    expect(result.row_count).toBe(25);

    const progresses = stageEvents.map((e) => e.progress);
    expect(progresses[0]).toBe(EXPORT_STAGES.initializing.progress); // 10
    expect(progresses).toContain(25);
    expect(progresses).toContain(70);
    expect(progresses).toContain(85);
    expect(progresses).toContain(95);
    expect(progresses[progresses.length - 1]).toBe(100);
    expect(stageEvents.map((e) => e.stage)).toEqual(
      expect.arrayContaining(['initializing', 'fetching', 'formatting', 'uploading', 'completed'])
    );

    const storedJob = db.tables.commander_export_jobs[0];
    expect(storedJob.status).toBe('completed');
    expect(storedJob.progress).toBe(100);
    expect(storedJob.row_count).toBe(25);
    expect(storedJob.started_at).toBeTruthy();
    expect(storedJob.completed_at).toBeTruthy();

    // Direct audit log insert verified (with action_category: 'export', never falling back user_id to staff.id)
    expect(db.tables.commander_audit_logs).toHaveLength(1);
    expect(db.tables.commander_audit_logs[0]).toMatchObject({
      venue_id: 12,
      staff_id: STAFF.manager.id,
      user_id: null,
      action: 'export_completed',
      action_category: 'export',
      status: 'success',
    });
  });

  it('runChunkedExport fails closed on mid-stream error (sets status failed + error_message + completed_at, never stuck processing)', async () => {
    const jobId = uuid(702);
    const db = setupDb({
      commander_export_jobs: [{ id: jobId, venue_id: 12, export_type: 'audit_logs', format: 'json', status: 'pending', progress: 0 }],
    });
    db.failTables.commander_audit_logs = true;

    const result = await runChunkedExport({
      sb: db.client,
      exportId: jobId,
      staff: STAFF.owner,
      buildSourceQuery: () => () => db.client.from('commander_audit_logs').select('*').eq('venue_id', 12),
      formatContent: (rows) => JSON.stringify(rows),
      uploadFile: async () => '12/never.json',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe('failed');
    expect(result.error_message).toMatch(/forced failure/i);

    const job = db.tables.commander_export_jobs[0];
    expect(job.status).toBe('failed');
    expect(job.completed_at).toBeTruthy();
    expect(job.error_message).toMatch(/forced failure/i);
  });

  it('runChunkedExport blocks non-privileged staff inside runner and records export_permission_denied audit log', async () => {
    const jobId = uuid(703);
    const db = setupDb({
      commander_export_jobs: [{ id: jobId, venue_id: 12, export_type: 'tax_w2g', format: 'csv', status: 'pending', progress: 0 }],
    });

    const result = await runChunkedExport({
      sb: db.client,
      exportId: jobId,
      staff: STAFF.dealer,
      buildSourceQuery: () => { throw new Error('must not query source when forbidden'); },
      formatContent: () => '',
      uploadFile: async () => null,
    });

    expect(result.ok).toBe(false);
    expect(result.forbidden).toBe(true);
    expect(result.code).toBe('EXPORT_PERMISSION_DENIED');
    expect(db.tables.commander_export_jobs[0].status).toBe('failed');
    expect(db.tables.commander_audit_logs[0]).toMatchObject({
      action: 'export_permission_denied',
      action_category: 'export',
      status: 'failure',
    });
  });

  it('GET /api/exports?job_id=<id> polls live progress, omits file_url/storage_path, and blocks cross-venue', async () => {
    const jobId = uuid(801);
    const otherJobId = uuid(802);
    setupDb({
      commander_export_jobs: [
        {
          id: jobId,
          venue_id: 12,
          export_type: 'cashier_ledger',
          format: 'csv',
          status: 'processing',
          progress: 55,
          row_count: 1400,
          file_url: 'data:text/csv;base64,SECRET',
          storage_path: '12/secret.csv',
          started_at: ago(1 * MIN),
          completed_at: null,
          error_message: null,
        },
        {
          id: otherJobId,
          venue_id: 99,
          export_type: 'players',
          format: 'csv',
          status: 'completed',
          progress: 100,
          row_count: 10,
        },
      ],
    });

    const res = await call(exportsHandler, {
      method: 'GET',
      query: { venue_id: '12', job_id: jobId },
      headers: await staffHeader(STAFF.manager),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.job).toMatchObject({
      id: jobId,
      status: 'processing',
      progress: 55,
      stage: 'fetching',
      stage_label: 'Fetching Records',
      row_count: 1400,
    });
    expect(res.body.data.job).not.toHaveProperty('file_url');
    expect(res.body.data.job).not.toHaveProperty('storage_path');

    // Cross-venue job_id poll -> 403
    const crossRes = await call(exportsHandler, {
      method: 'GET',
      query: { job_id: otherJobId },
      headers: await staffHeader(STAFF.manager),
    });
    expect(crossRes.statusCode).toBe(403);

    // Unknown job_id -> 404
    const missingRes = await call(exportsHandler, {
      method: 'GET',
      query: { job_id: uuid(999) },
      headers: await staffHeader(STAFF.manager),
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it('exportStageForProgress maps every lifecycle stage cleanly and exports.js wires progressbar + role banner', () => {
    expect(exportStageForProgress('pending', 0)).toEqual({ stage: 'initializing', label: 'Initializing Export', progress: 0 });
    expect(exportStageForProgress('processing', 10)).toEqual({ stage: 'initializing', label: 'Initializing Export', progress: 10 });
    expect(exportStageForProgress('processing', 45)).toEqual({ stage: 'fetching', label: 'Fetching Records', progress: 45 });
    expect(exportStageForProgress('processing', 85)).toEqual({ stage: 'formatting', label: 'Formatting File', progress: 85 });
    expect(exportStageForProgress('processing', 95)).toEqual({ stage: 'uploading', label: 'Uploading To Storage', progress: 95 });
    expect(exportStageForProgress('completed', 100)).toEqual({ stage: 'completed', label: 'Completed', progress: 100 });
    expect(exportStageForProgress('failed', 40)).toEqual({ stage: 'failed', label: 'Failed', progress: 40 });

    const exportsUiSrc = readFileSync(join(ROOT, 'pages/commander/exports.js'), 'utf8');
    expect(exportsUiSrc).toContain('role="progressbar"');
    expect(exportsUiSrc).toContain('aria-valuenow={progressPct}');
    expect(exportsUiSrc).toContain('data-export-permission-denied');
    expect(exportsUiSrc).toContain('job_id=');
  });
});
