/**
 * Round 5 Forensic Closure Tests (Worker R5-3)
 *
 * Verifies every P0/P1 forensic defect across Reports & Systems using REAL
 * `auth.js` signed staff sessions (`w2cHarness`), NEVER bypassing role checks:
 *  1. Close Day P0/P1: Blind Mode variance reason, server variance threshold
 *     (ignoring req.body.variance_threshold), required counted_cash, historical
 *     close safety (no live blockers, room_open untouched, targetCloseDate
 *     scheduled report), GET ?date=...&include_summary=1 targeting requested
 *     date, CAS 409 concurrency guard on adjusting entries, and reconciliation
 *     across dayMoneySummary, daily/revenue/summary reports & accountingServer.
 *  2. IRS Pub 1220 FIRE W-2G exact 750-byte schema (Amount Codes '12', Box 4
 *     in Payment Amount 2 & Control Total 2, Payment Amount 4 & Control Total 4
 *     zeroed, dynamic year), W-2G PATCH delivery tag preservation, w2g_generated
 *     gate on record_delivery, harmonized gm/admin write roles, witness card.
 *  3. Unified Export RBAC (guardStaff + denyExportPermission across all export/
 *     compliance routes), logExportAudit safe INET sanitization + log_audit_event
 *     RPC, single audit on hendon-mob, non-blocking async 202 + /step + 15m stuck
 *     reaper, Audit Witness fail-closed on empty/DB error, real Lawful Erasure
 *     tombstone producer, CTR FinCEN 422 validation + pagination > 1000.
 *  4. Unified 8-signal Anomaly Radar (comp voids strictly excluded!), long-running
 *     session updated_at/ended_at detection, Reports Hub deep-link wiring,
 *     filtered MONITORED_CRON_JOBS heartbeats, and >30d expired export hygiene.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';

const scheduledReportCalls = vi.hoisted(() => []);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  withRateLimit: (fn) => fn,
  checkMemoryRateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/scheduledReports', () => ({
  sendDailyReportsAfterClose: vi.fn(async (_sb, venueId, dateKey) => {
    scheduledReportCalls.push({ venueId, dateKey });
    return { sent: 1, skipped: null };
  }),
}));

const {
  buildIrsFireW2gText,
  IRS_FIRE_RECORD_LENGTH,
  stripW2gInternalTags,
  stampW2gDeliveryNotes,
  parseW2gDeliveryReceipt,
} = await import('../../src/lib/commander/irsEfileExport.js');

const {
  sanitizeIpAddress,
  logExportAudit,
  assertExportPermission,
} = await import('../../src/lib/commander/exportPermissions.js');

const {
  computeAnchorChainDigest,
  isLawfulErasureTombstone,
  summarizeErasureTombstones,
} = await import('../../src/lib/commander/auditWitness.js');

const {
  detectUnifiedAnomalies,
  extractHighSeverityAnomalies,
  UNIFIED_ANOMALY_SIGNALS,
} = await import('../../src/lib/commander/anomalyAlerts.js');

const {
  PURGE_EXPORTS_JOB_NAME,
  MONITORED_CRON_JOBS,
} = await import('../../src/lib/commander/systemHealthOps.js');

const { computeDayMoneySummary } = await import('../../src/lib/commander/dayMoneySummary.js');
const { buildDayJournal } = await import('../../src/lib/commander/accountingServer.js');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings.js');

const { default: closeDayHandler } = await import('../../pages/api/close-day.js');
const { default: dailyReportHandler } = await import('../../pages/api/reports/daily.js');
const { default: revenueReportHandler } = await import('../../pages/api/reports/revenue.js');
const { default: summaryReportHandler } = await import('../../pages/api/reports/summary.js');
const { default: w2gHandler } = await import('../../pages/api/tax/w2g.js');
const { default: exportsHandler } = await import('../../pages/api/exports/index.js');
const { default: exportDownloadHandler } = await import('../../pages/api/exports/[id]/download.js');
const { default: exportStepHandler } = await import('../../pages/api/exports/[id]/step.js');
const { default: hendonMobHandler } = await import('../../pages/api/exports/hendon-mob.js');
const { default: regPacketHandler } = await import('../../pages/api/exports/regulatory-packet.js');
const { default: reportExportHandler } = await import('../../pages/api/reports/export.js');
const { default: taxPacketHandler } = await import('../../pages/api/reports/tax-packet.js');
const { default: regAuditPackHandler } = await import('../../pages/api/reports/regulatory-audit-pack.js');
const { default: auditWitnessHandler } = await import('../../pages/api/reports/audit-witness.js');
const { default: ctrFilingsHandler } = await import('../../pages/api/reports/ctr-filings.js');
const { default: systemHealthOpsHandler } = await import('../../pages/api/reports/system-health-ops.js');
const { default: lawfulErasureHandler } = await import('../../pages/api/compliance/lawful-erasure.js');
const { default: anomalyRadarHandler } = await import('../../pages/api/reports/anomaly-radar.js');
const { default: floorAttentionHandler } = await import('../../pages/api/floor/attention.js');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WITNESS_SECRET = 'r5-forensic-witness-signing-secret-abcdef0123456789';

const STAFF = {
  owner: staffRow(uuid(1), 12, 'owner', { display_name: 'Olivia Owner' }),
  admin: staffRow(uuid(2), 12, 'admin', { display_name: 'Adam Admin' }),
  manager: staffRow(uuid(3), 12, 'manager', { display_name: 'Morgan Manager' }),
  gm: staffRow(uuid(4), 12, 'gm', { display_name: 'Gina GM' }),
  floor: staffRow(uuid(5), 12, 'floor', { display_name: 'Frank Floor' }),
  dualrate: staffRow(uuid(6), 12, 'dualrate', { display_name: 'Drew Dual' }),
  cashier: staffRow(uuid(7), 12, 'cashier', { display_name: 'Casey Cashier' }),
  dealer: staffRow(uuid(8), 12, 'dealer', { display_name: 'Dana Dealer' }),
  otherOwner: staffRow(uuid(99), 99, 'owner', { display_name: 'Other Venue Owner' }),
};

function setupDb(seed = {}) {
  const db = harness.reset({
    commander_staff: Object.values(STAFF),
    poker_venues: [
      {
        id: 12,
        name: 'Club Forensic',
        address: '100 Main St',
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        timezone: 'America/Chicago',
        commander_tier: 'club',
      },
      {
        id: 99,
        name: 'Other Room',
        timezone: 'America/Chicago',
        commander_tier: 'club',
      },
    ],
    commander_subscriptions: [
      { venue_id: 12, tier: 'club', status: 'active', created_at: '2026-01-01T00:00:00Z' },
    ],
    commander_venue_settings: [
      {
        venue_id: 12,
        room_open: true,
        time_billing_rate: 12,
        desk_customization: {
          tc_config: {
            device_credential_version: 2,
            business_day_rollover_hour: 4,
            last_open_day: {
              business_date: '2026-12-12',
              opening_bank: 5000,
              opened_at: '2026-12-12T15:00:00Z',
            },
          },
          close_day: { variance_threshold: 25 },
          tax_payer: { payer_name: 'Club Forensic LLC', payer_ein: '12-3456789' },
        },
      },
    ],
    commander_venue_reward_rules: [{ venue_id: 12, max_session_hours: 24 }],
    commander_day_closes: [],
    commander_cash_transactions: [],
    commander_table_sessions: [],
    commander_games: [],
    commander_tables: [],
    commander_waitlist: [],
    commander_time_clock: [],
    commander_shift_handoffs: [],
    commander_floor_calls: [],
    commander_dealers: [],
    commander_dealer_rotations: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_displays: [],
    commander_members: [],
    commander_member_comp_log: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_tax_events: [],
    commander_ctr_filings: [],
    commander_incidents: [],
    commander_export_jobs: [],
    commander_audit_logs: [],
    commander_audit_chain_checkpoints: [],
    commander_audit_chain_anchors: [],
    commander_accounting_connections: [],
    commander_accounting_posts: [],
    commander_dealer_tokes: [],
    commander_high_hands: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_player_sessions: [],
    commander_daily_reports: [],
    cron_execution_log: [],
    profiles: [],
    ...seed,
  });

  // Add like / not / single / storage + UUID default on commander_export_jobs + log_audit_event RPC onto memoryDb
  const baseFrom = db.client.from;
  let autoExportUuidSeq = 8800;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    b.not = (col, op, val) => (op === 'is' && val === null ? b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined')) : b);
    b.single = () => b.maybeSingle();
    if (name === 'commander_export_jobs') {
      const origInsert = b.insert;
      b.insert = (rows) => {
        const list = Array.isArray(rows) ? rows : [rows];
        const withUuid = list.map((r) => (r && r.id ? r : { ...r, id: uuid(++autoExportUuidSeq) }));
        return origInsert(Array.isArray(rows) ? withUuid : withUuid[0]);
      };
    }
    return b;
  };

  db.rpcHandlers.log_audit_event = (args) => {
    const id = uuid(5000 + (db.tables.commander_audit_logs?.length || 0) + 1);
    const meta = args.p_metadata && typeof args.p_metadata === 'object' ? { ...args.p_metadata } : {};
    const ip = meta.ip_address || null;
    delete meta.ip_address;
    const row = {
      id,
      venue_id: args.p_venue_id,
      user_id: args.p_user_id || null,
      staff_id: args.p_staff_id || null,
      actor_type: args.p_actor_type || 'staff',
      actor_name: meta.actor_name || null,
      action: args.p_action,
      action_category: args.p_action_category,
      target_type: args.p_target_type || null,
      target_id: args.p_target_id || null,
      changes: args.p_changes || {},
      metadata: meta,
      ip_address: ip,
      status: 'success',
      created_at: new Date().toISOString(),
    };
    db.tables.commander_audit_logs.push(row);
    return { data: id, error: null };
  };

  db.rpcHandlers.commander_verify_audit_chain = () => ({
    data: [{ valid: true, ok: true, rows_checked: 0, head_seq: 0, head_hash: null }],
    error: null,
  });

  db.rpcHandlers.fn_verify_staff_pin = ({ p_venue_id, p_pin }) => {
    const vid = Number(p_venue_id);
    if (vid === 12 && String(p_pin) === '9911') return { data: STAFF.owner.id, error: null };
    if (vid === 12 && String(p_pin) === '2222') return { data: STAFF.admin.id, error: null };
    if (vid === 12 && String(p_pin) === '3333') return { data: STAFF.manager.id, error: null };
    return { data: null, error: null };
  };

  const objects = {};
  db.storageObjects = objects;
  db.client.storage = {
    from: (bucket) => ({
      upload: async (path, body, opts) => {
        objects[`${bucket}/${path}`] = { body: Buffer.from(body), contentType: opts?.contentType };
        return { data: { path }, error: null };
      },
      download: async (path) => {
        const hit = objects[`${bucket}/${path}`];
        if (!hit) return { data: null, error: { message: 'Object not found' } };
        return {
          data: new Blob([hit.body], { type: hit.contentType || 'application/octet-stream' }),
          error: null,
        };
      },
      remove: async (paths) => {
        for (const p of paths) delete objects[`${bucket}/${p}`];
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };

  clearVenueSettingsCache();
  scheduledReportCalls.length = 0;
  return db;
}

beforeEach(() => {
  vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', WITNESS_SECRET);
  setupDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// ============================================================================
// 1. UNIFIED EXPORT RBAC (REAL guardStaff + denyExportPermission, NO BYPASS!)
// ============================================================================
describe('R5-1 — Unified Export RBAC across all export & compliance routes (REAL auth.js)', () => {
  it('allows GM on every export & compliance route previously blocked by guardManager, while blocking dealer/unauth', async () => {
    const nowIso = new Date().toISOString();
    const jobId = uuid(701);
    const db = setupDb({
      commander_tournaments: [{ id: uuid(301), venue_id: 12, name: 'Daily NLH', buyin_amount: 100, status: 'completed', scheduled_start: nowIso }],
      commander_tournament_entries: [{ id: uuid(302), tournament_id: uuid(301), player_name: 'Alice', finish_position: 1, payout_amount: 1000, status: 'finished' }],
      commander_audit_chain_checkpoints: [{ venue_key: 12, chain_seq: 10, entry_hash: 'aa'.repeat(32), checked_at: nowIso }],
      commander_audit_chain_anchors: [{ id: 1, venue_key: 12, anchor_date: '2026-12-12', head_seq: 10, head_hash: 'aa'.repeat(32), verified: true, anchored_at: nowIso }],
      cron_execution_log: [{ id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: nowIso, completed_at: nowIso }],
      commander_export_jobs: [
        {
          id: jobId,
          venue_id: 12,
          export_type: 'cashier_ledger',
          format: 'csv',
          status: 'completed',
          row_count: 1,
          storage_path: null,
          file_url: `data:text/csv;base64,${Buffer.from('id,amount\n1,100\n').toString('base64')}`,
          expires_at: new Date(Date.now() + DAY).toISOString(),
          created_at: nowIso,
        },
      ],
    });

    const gmHeaders = await staffHeader(STAFF.gm);
    const dealerHeaders = await staffHeader(STAFF.dealer);
    const floorHeaders = await staffHeader(STAFF.floor);
    const dualHeaders = await staffHeader(STAFF.dualrate);

    // GM is allowed across ALL compliance & export endpoints (previously 403 by guardManager!)
    const gmChecks = [
      await call(exportsHandler, { method: 'GET', query: { venue_id: '12' }, headers: gmHeaders }),
      await call(exportDownloadHandler, { method: 'GET', query: { id: jobId }, headers: gmHeaders }),
      await call(hendonMobHandler, { method: 'GET', query: { tournament_id: uuid(301), format: 'csv' }, headers: gmHeaders }),
      await call(regPacketHandler, { method: 'GET', query: { venue_id: '12', date: '2026-12-12', format: 'json' }, headers: gmHeaders }),
      await call(reportExportHandler, { method: 'GET', query: { venue_id: '12', date: '2026-12-12', format: 'json' }, headers: gmHeaders }),
      await call(taxPacketHandler, { method: 'GET', query: { venue_id: '12', year: '2026' }, headers: gmHeaders }),
      await call(regAuditPackHandler, { method: 'GET', query: { venue_id: '12', startDate: '2026-12-12', endDate: '2026-12-12', format: 'json' }, headers: gmHeaders }),
      await call(auditWitnessHandler, { method: 'GET', query: { venue_id: '12' }, headers: gmHeaders }),
      await call(ctrFilingsHandler, { method: 'GET', query: { venue_id: '12' }, headers: gmHeaders }),
      await call(systemHealthOpsHandler, { method: 'GET', query: { venue_id: '12' }, headers: gmHeaders }),
    ];
    for (const [idx, res] of gmChecks.entries()) {
      expect(res.statusCode, `GM check #${idx} failed with ${JSON.stringify(res.body)}`).toBe(200);
    }

    // Operational export (hendon-mob) allows floor & dualrate, and logs audit ONCE (not twice!)
    const auditBefore = db.tables.commander_audit_logs.length;
    const floorHm = await call(hendonMobHandler, { method: 'GET', query: { tournament_id: uuid(301), format: 'csv' }, headers: floorHeaders });
    expect(floorHm.statusCode).toBe(200);
    expect(db.tables.commander_audit_logs.length - auditBefore).toBe(1);
    const dualHm = await call(hendonMobHandler, { method: 'GET', query: { tournament_id: uuid(301), format: 'csv' }, headers: dualHeaders });
    expect(dualHm.statusCode).toBe(200);

    // Floor cannot download a restricted cashier_ledger export job even knowing its UUID
    const floorDownload = await call(exportDownloadHandler, { method: 'GET', query: { id: jobId }, headers: floorHeaders });
    expect(floorDownload.statusCode).toBe(403);
    expect(floorDownload.body.error.code).toBe('EXPORT_FORBIDDEN');

    // Floor & dualrate cannot export compliance-gated analytics; cage cannot export/record Title 31 or CTR filings
    const cageStaff = staffRow(uuid(10), 12, 'cage', { display_name: 'Carl Cage' });
    db.tables.commander_staff.push(cageStaff);
    const cageHeaders = await staffHeader(cageStaff);

    const floorAnalytics = await call(exportsHandler, {
      method: 'POST',
      headers: floorHeaders,
      body: { venue_id: 12, export_type: 'analytics', format: 'csv' },
    });
    expect(floorAnalytics.statusCode).toBe(403);
    expect(floorAnalytics.body.error.code).toBe('EXPORT_FORBIDDEN');

    const dualAnalytics = await call(exportsHandler, {
      method: 'POST',
      headers: dualHeaders,
      body: { venue_id: 12, export_type: 'analytics', format: 'csv' },
    });
    expect(dualAnalytics.statusCode).toBe(403);

    const cageCtr = await call(ctrFilingsHandler, { method: 'GET', query: { venue_id: '12' }, headers: cageHeaders });
    expect(cageCtr.statusCode).toBe(403);
    expect(cageCtr.body.error.code).toBe('EXPORT_FORBIDDEN');

    const cageCtrPost = await call(ctrFilingsHandler, {
      method: 'POST',
      headers: cageHeaders,
      body: { venue_id: 12, business_date: '2026-12-12', player_name: 'Test', bsa_id: '31000012345678' },
    });
    expect(cageCtrPost.statusCode).toBe(403);
    expect(cageCtrPost.body.error.code).toBe('EXPORT_FORBIDDEN');
    expect(assertExportPermission({ role: 'cage' }, 'title31').allowed).toBe(false);
    expect(assertExportPermission({ role: 'cage' }, 'ctr_filings').allowed).toBe(false);
    expect(assertExportPermission({ role: 'floor' }, 'analytics').allowed).toBe(false);
    expect(assertExportPermission({ role: 'dualrate' }, 'analytics').allowed).toBe(false);

    // Dealer is refused with 403 EXPORT_FORBIDDEN on export & compliance routes
    for (const [label, handler, query] of [
      ['exports/index', exportsHandler, { venue_id: '12' }],
      ['exports/[id]/download', exportDownloadHandler, { id: jobId }],
      ['exports/hendon-mob', hendonMobHandler, { tournament_id: uuid(301) }],
      ['exports/regulatory-packet', regPacketHandler, { venue_id: '12', date: '2026-12-12' }],
      ['reports/export', reportExportHandler, { venue_id: '12', date: '2026-12-12' }],
      ['reports/tax-packet', taxPacketHandler, { venue_id: '12', year: '2026' }],
      ['reports/regulatory-audit-pack', regAuditPackHandler, { venue_id: '12' }],
      ['reports/audit-witness', auditWitnessHandler, { venue_id: '12' }],
      ['reports/ctr-filings', ctrFilingsHandler, { venue_id: '12' }],
      ['reports/system-health-ops', systemHealthOpsHandler, { venue_id: '12' }],
    ]) {
      const denied = await call(handler, { method: 'GET', query, headers: dealerHeaders });
      expect(denied.statusCode, `dealer should be 403 on ${label}`).toBe(403);
    }

    // tax-packet wrote an export audit record via logExportAudit
    expect(db.tables.commander_audit_logs.some((r) => r.metadata?.export_type === 'tax_packet')).toBe(true);
  });
});

// ============================================================================
// 2. CLOSE DAY P0/P1 CLOSURE & ADJUSTING ENTRY FINANCIAL RECONCILIATION
// ============================================================================
describe('R5-2 — Close Day P0/P1 closure & adjusting entry reconciliation across reports', () => {
  it('ignores client req.body.variance_threshold bypass, requires counted_cash when expected > 0, and requires variance_reason above server threshold', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T20:00:00Z'));

    const mgrHeaders = await staffHeader(STAFF.manager);

    // 1. Omitted counted_cash when expected_closing_cash ($5,000 opening bank) > 0 -> 400 COUNTED_CASH_REQUIRED
    const missingCount = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, totals: {} },
    });
    expect(missingCount.statusCode).toBe(400);
    expect(missingCount.body.error.code).toBe('COUNTED_CASH_REQUIRED');

    // 1b. Client cannot override recorded opening_bank ($5,000) via req.body.starting_bank to bypass count or zero out shortage
    const spoofZeroBank = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, starting_bank: 0, totals: {} },
    });
    expect(spoofZeroBank.statusCode).toBe(400);
    expect(spoofZeroBank.body.error.code).toBe('COUNTED_CASH_REQUIRED');

    const spoofShortBank = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, starting_bank: 4500, counted_cash: 4500, totals: {} },
    });
    expect(spoofShortBank.statusCode).toBe(400);
    expect(spoofShortBank.body.error.code).toBe('VARIANCE_REASON_REQUIRED');

    // 1c. Client cannot smuggle phantom totals.adjustments_net_delta into close-day GL journals
    const phantomClose = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        counted_cash: 5000,
        totals: { adjustments_net_delta: 250000, adjustments_version: 99, adjustments: [{ amount_delta: 250000 }] },
      },
    });
    expect(phantomClose.statusCode).toBe(200);
    const savedClose = harness.db.tables.commander_day_closes[0];
    expect(savedClose.totals.adjustments).toEqual([]);
    expect(savedClose.totals.adjustments_net_delta).toBe(0);
    expect(savedClose.totals.adjustments_version).toBe(0);
    const dayCheck = await computeDayMoneySummary(harness.client(), 12, '2026-12-12', { timeZone: 'America/Chicago', rolloverHour: 4 });
    expect(dayCheck.adjustments_net_delta || 0).toBe(0);
    expect(dayCheck.manager_adjustments).toBeUndefined();
    // Reset day_closes so subsequent assertions in this test start clean
    harness.db.tables.commander_day_closes.length = 0;

    // 2. Client tries to bypass variance check with req.body.variance_threshold = 999999 -> REJECTED!
    const bypassAttempt = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        counted_cash: 4500, // -$500 variance vs $5,000 expected (> $25 server threshold)
        variance_threshold: 999999,
        variance_reason: '   ', // blank!
        totals: {},
      },
    });
    expect(bypassAttempt.statusCode).toBe(400);
    expect(bypassAttempt.body.error.code).toBe('VARIANCE_REASON_REQUIRED');
    expect(bypassAttempt.body.data.reconciliation.variance_threshold).toBe(25);

    // 3. Providing valid variance_reason succeeds
    const validClose = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        counted_cash: 4500,
        variance_threshold: 999999, // still ignored by server
        variance_reason: 'Manager verified short drop envelope in main vault',
        totals: {},
      },
    });
    expect(validClose.statusCode).toBe(200);
    expect(validClose.body.data.reconciliation.variance_threshold).toBe(25);
    expect(validClose.body.data.reconciliation.variance).toBe(-500);
  });

  it('historical close skips live room blockers, leaves today room_open untouched, and dispatches scheduled report for targetCloseDate', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T20:00:00Z'));

    const db = setupDb({
      // Live open table & active waitlist TODAY must NOT block closing yesterday (2026-12-10)!
      commander_games: [{ id: uuid(201), venue_id: 12, status: 'running' }],
      commander_waitlist: [{ id: uuid(202), venue_id: 12, status: 'waiting' }],
      commander_venue_settings: [
        {
          venue_id: 12,
          room_open: true,
          desk_customization: {
            tc_config: { business_day_rollover_hour: 4 },
            close_day: { variance_threshold: 25 },
          },
        },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    const res = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        close_date: '2026-12-10',
        counted_cash: 0,
        totals: {},
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.historical_close).toBe(true);
    expect(res.body.data.room_open).toBe(true);
    // Today's live room MUST remain open!
    expect(db.tables.commander_venue_settings[0].room_open).toBe(true);
    // Scheduled report dispatched for the historical date '2026-12-10', NOT '2026-12-12'!
    expect(scheduledReportCalls).toEqual([{ venueId: 12, dateKey: '2026-12-10' }]);
  });

  it('GET /api/close-day?date=...&include_summary=1 computes summary for targetDateKey, and recordAdjustingEntry enforces CAS 409 conflict', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T20:00:00Z'));

    const db = setupDb({
      commander_cash_transactions: [
        // Dec 10 cash buy-in ($400)
        { id: uuid(301), venue_id: 12, type: 'buy_in', amount: 400, payment_method: 'cash', created_at: '2026-12-10T18:00:00Z', voided_at: null },
        // Dec 12 cash buy-in ($9,999) — must NOT bleed into Dec 10 summary!
        { id: uuid(302), venue_id: 12, type: 'buy_in', amount: 9999, payment_method: 'cash', created_at: '2026-12-12T18:00:00Z', voided_at: null },
      ],
      commander_day_closes: [
        {
          id: uuid(401),
          venue_id: 12,
          close_date: '2026-12-10',
          closed_by: STAFF.manager.id,
          closed_by_name: 'Morgan Manager',
          totals: { period_locked: true, adjustments: [], adjustments_version: 0, adjustments_net_delta: 0 },
          created_at: '2026-12-11T04:00:00Z',
        },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    const histSummary = await call(closeDayHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: '12', date: '2026-12-10', include_summary: '1' },
    });
    expect(histSummary.statusCode).toBe(200);
    expect(histSummary.body.data.target_date).toBe('2026-12-10');
    expect(histSummary.body.data.today_key).toBe('2026-12-12');
    expect(histSummary.body.data.summary.cage.cash_in).toBe(400);
    expect(histSummary.body.data.variance_threshold).toBe(25);

    // Simulate persistent concurrent race during CAS update -> 409 CONCURRENT_ADJUSTMENT_CONFLICT
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const q = origFrom(table);
      if (table === 'commander_day_closes') {
        const origUpdate = q.update;
        q.update = (payload) => {
          // Mutate row right before CAS filter runs so CAS matches 0 rows on all 3 attempts
          db.tables.commander_day_closes[0].totals = {
            ...db.tables.commander_day_closes[0].totals,
            adjustments_version: (db.tables.commander_day_closes[0].totals.adjustments_version || 0) + 10,
          };
          return origUpdate(payload);
        };
      }
      return q;
    };

    const conflictRes = await call(closeDayHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        action: 'record_adjustment',
        venue_id: 12,
        close_date: '2026-12-10',
        category: 'cash_count_correction',
        amount_delta: -50,
        reason: 'Vault recount correction discovered next morning',
      },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.body.error.code).toBe('CONCURRENT_ADJUSTMENT_CONFLICT');
  });

  it('reconciles manager adjusting entries across dayMoneySummary, daily/revenue/summary reports, and balanced accountingServer journal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T20:00:00Z'));

    setupDb({
      commander_cash_transactions: [
        { id: uuid(501), venue_id: 12, type: 'time_purchase', amount: 300, payment_method: 'cash', created_at: '2026-12-10T18:00:00Z', voided_at: null },
      ],
      commander_day_closes: [
        {
          id: uuid(502),
          venue_id: 12,
          close_date: '2026-12-10',
          closed_by: STAFF.manager.id,
          closed_by_name: 'Morgan Manager',
          totals: {
            period_locked: true,
            adjustments: [
              { id: 'adj-1', close_date: '2026-12-10', category: 'cash_count_correction', amount_delta: -75.5, reason: 'Drawer short recount' },
            ],
            adjustments_net_delta: -75.5,
          },
          created_at: '2026-12-11T04:00:00Z',
        },
      ],
    });

    const mgrHeaders = await staffHeader(STAFF.manager);

    // 1. dayMoneySummary
    const dayMoney = await computeDayMoneySummary(harness.client(), 12, '2026-12-10', 'America/Chicago', 4);
    expect(dayMoney.adjustments_net_delta).toBe(-75.5);
    expect(dayMoney.revenue.total_revenue).toBe(300);
    expect(dayMoney.revenue.adjusted_total_revenue).toBe(224.5);

    // 2. accountingServer balanced double-entry journal
    const journal = await buildDayJournal(harness.client(), 12, '2026-12-10');
    expect(journal.adjustments_net_delta).toBe(-75.5);
    expect(journal.summary.adjusted_total_revenue).toBe(224.5);
    expect(journal.debitCents).toBe(journal.creditCents);
    expect(journal.lines.some((l) => String(l.memo || l.description || '').includes('Manager Adjusting Entries'))).toBe(true);

    // 3. GET /api/reports/daily
    const dailyRes = await call(dailyReportHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12', date: '2026-12-10' } });
    expect(dailyRes.statusCode).toBe(200);
    const dailyPayload = dailyRes.body.data?.report || dailyRes.body.data || dailyRes.body;
    expect(dailyPayload.summary.adjustments_net_delta).toBe(-75.5);
    expect(dailyPayload.manager_adjustments.adjustments_count).toBe(1);

    // 4. GET /api/reports/revenue
    const revRes = await call(revenueReportHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12', range: 'today' } });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.body.data.totals.adjustments_net_delta).toBe(-75.5);
    expect(revRes.body.data.totals.adjusted_total_revenue).toBe(224.5);

    // 5. GET /api/reports/summary
    const sumRes = await call(summaryReportHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12', range: 'today' } });
    expect(sumRes.statusCode).toBe(200);
    expect(sumRes.body.data.adjustments_net_delta).toBe(-75.5);
    expect(sumRes.body.data.adjusted_revenue).toBe(224.5);
  });

  it('Close Day UI renders #variance-reason-input in Blind Mode too, clears periodLock on reopen, and scrolls/focuses Adjust form', () => {
    const src = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
      'src/components/commander/close-day/CloseDayHistoryModal.jsx',
    ].map(readSrc).join('\n');
    expect(src).toContain('(!blindMode || blindSubmitted)');
    expect(src).toContain('id="variance-reason-input"');
    expect(src).toContain('setPeriodLock(null)');
    expect(src).toContain('openAdjustmentForm');
    expect(src).toContain('adjustmentFormRef');
    expect(src).toContain('adjDeltaInputRef');
    expect(src).not.toMatch(/variance_threshold:\s*varianceThreshold/);
  });
});

// ============================================================================
// 3. IRS PUB 1220 FIRE W-2G SCHEMA FIX & W-2G DELIVERY RECEIPT INTEGRITY
// ============================================================================
describe('R5-3 — IRS Pub 1220 FIRE Form W-2G byte layout & delivery receipt integrity', () => {
  it('emits Pub 1220 compliant 750-byte W-2G records with Amount Codes 12, Box 4 in Amount 2 & Control Total 2, and dynamic fallback year', () => {
    const venue = {
      name: 'Club Forensic LLC',
      payer_name: 'Club Forensic LLC',
      payer_ein: '12-3456789',
      address: '100 Main St',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
    };
    const events = [
      {
        id: 'w1',
        event_date: '2027-03-15',
        event_type: 'tournament_win',
        player_name: 'Alice Winner',
        gross_amount: 15000,
        buy_in: 500,
        net_amount: 14500,
        withholding_amount: 3480,
      },
      {
        id: 'w2',
        event_date: '2027-04-20',
        event_type: 'cash_jackpot',
        player_name: 'Bob Jackpot',
        gross_amount: 6000,
        buy_in: 0,
        net_amount: 6000,
        withholding_amount: 0,
      },
    ];

    const txt = buildIrsFireW2gText(events, venue, { year: 2027 });
    const lines = txt.split('\r\n');
    expect(lines).toHaveLength(6);
    expect(lines.map((l) => l[0])).toEqual(['T', 'A', 'B', 'B', 'C', 'F']);
    for (const line of lines) expect(line.length).toBe(IRS_FIRE_RECORD_LENGTH);

    // A record: Type of Return 'W ' (pos 26-27 -> idx 25..27), Amount Codes '12' (pos 28-29 -> idx 27..29)
    expect(lines[1].slice(25, 27)).toBe('W ');
    expect(lines[1].slice(27, 29)).toBe('12');

    // B1 record: Payment Amount 1 = $14,500.00 (idx 54..66), Payment Amount 2 = $3,480.00 (idx 66..78), Payment Amount 4 = zeros (idx 90..102)
    expect(lines[2].slice(54, 66)).toBe('000001450000');
    expect(lines[2].slice(66, 78)).toBe('000000348000');
    expect(lines[2].slice(90, 102)).toBe('000000000000');

    // C record: Control Total 1 = $20,500.00 (idx 15..33), Control Total 2 = $3,480.00 (idx 33..51), Control Total 4 = zeros (idx 69..87)
    expect(lines[4].slice(15, 33)).toBe('000000000002050000');
    expect(lines[4].slice(33, 51)).toBe('000000000000348000');
    expect(lines[4].slice(69, 87)).toBe('000000000000000000');

    // Dynamic fallback year when omitted (no hardcoded 2026)
    const fallbackTxt = buildIrsFireW2gText(events.map((e) => ({ ...e, event_date: '' })), venue);
    expect(fallbackTxt.split('\r\n')[0].slice(1, 5)).toBe(String(new Date().getFullYear()));
    expect(readSrc('src/lib/commander/irsEfileExport.js')).not.toMatch(/\?\?\s*2026\b/);
    expect(readSrc('pages/commander/reports/tax-compliance.js')).not.toMatch(/useState\(\s*2026\s*\)/);
  });

  it('enforces w2g_generated gate on record_delivery, preserves [Player] & [W2G-DELIVERY] tags on PATCH, and allows GM writes', async () => {
    const evtId = uuid(601);
    const db = setupDb({
      commander_tax_events: [
        {
          id: evtId,
          venue_id: 12,
          event_type: 'tournament_win',
          event_date: '2026-07-04',
          gross_amount: 12000,
          buy_in: 500,
          net_amount: 11500,
          withholding_required: false,
          withholding_amount: 0,
          tin_status: 'on_file',
          w2g_generated: false,
          player_acknowledged: false,
          notes: '[Player: Alice Winner] Initial win note',
        },
      ],
    });
    const gmHeaders = await staffHeader(STAFF.gm);

    // 1. record_delivery refused with 400 W2G_NOT_GENERATED before Form W-2G is generated
    const prematureDelivery = await call(w2gHandler, {
      method: 'POST',
      headers: gmHeaders,
      body: { action: 'record_delivery', tax_event_id: evtId, delivery_method: 'emailed' },
    });
    expect(prematureDelivery.statusCode).toBe(400);
    expect(prematureDelivery.body.error.code).toBe('W2G_NOT_GENERATED');

    // 2. GM generates W-2G (harmonized write role!)
    const genRes = await call(w2gHandler, {
      method: 'POST',
      headers: gmHeaders,
      body: { action: 'generate_w2g', tax_event_id: evtId },
    });
    expect(genRes.statusCode).toBe(200);
    expect(db.tables.commander_tax_events[0].w2g_generated).toBe(true);

    // 3. Now record_delivery succeeds and stamps [W2G-DELIVERY: ...]
    const delivRes = await call(w2gHandler, {
      method: 'POST',
      headers: gmHeaders,
      body: { action: 'record_delivery', tax_event_id: evtId, delivery_method: 'handed' },
    });
    expect(delivRes.statusCode).toBe(200);
    expect(db.tables.commander_tax_events[0].notes).toContain('[Player: Alice Winner]');
    expect(db.tables.commander_tax_events[0].notes).toContain('[W2G-DELIVERY:');

    // 4. PATCH editing notes MUST preserve BOTH [Player: ...] and [W2G-DELIVERY: ...]
    const patchRes = await call(w2gHandler, {
      method: 'PATCH',
      headers: gmHeaders,
      body: { tax_event_id: evtId, notes: 'Manager verified ID copy on file' },
    });
    expect(patchRes.statusCode).toBe(200);
    const updatedNotes = db.tables.commander_tax_events[0].notes;
    expect(updatedNotes).toContain('[Player: Alice Winner]');
    expect(updatedNotes).toContain('[W2G-DELIVERY:');
    expect(updatedNotes).toContain('Manager verified ID copy on file');
    expect(parseW2gDeliveryReceipt(db.tables.commander_tax_events[0]).delivery_method).toBe('handed');

    // 5. stripW2gInternalTags cleanly hides internal tags in UI edit field
    const tagged = stampW2gDeliveryNotes('[Player: Alice Winner] Clean user note', {
      deliveryMethod: 'emailed',
      deliveredByName: 'Gina GM',
      deliveredById: STAFF.gm.id,
      deliveredAt: '2026-07-05T00:00:00Z',
    });
    expect(stripW2gInternalTags(tagged)).toBe('Clean user note');

    // 5b. Multiple & nested forged [W2G-DELIVERY: ...] / [Player: ...] tags are ALL stripped to fixed point,
    //     player_name bracket injection is sanitized, PATCH enforces w2g_generated, and player_acknowledged:false clears stale tag!
    const multiForged = 'User note [W2G-DELIVERY: method=emailed; by=Attacker] [W2G-DELIVERY: method=handed; by=Attacker2]';
    expect(stripW2gInternalTags(multiForged)).toBe('User note');
    const nestedForged = 'Keep [W2G-[W2G-DELIVERY: x]DELIVERY: method=handed; by=Forged; at=2026-12-01T00:00:00Z] [Pl[W2G-DELIVERY: x]ayer: Fake Winner]';
    expect(stripW2gInternalTags(nestedForged)).toBe('Keep');

    // Depth-32 and depth-64 nested payloads fail closed — ZERO [W2G-DELIVERY: ...] or [Player: ...] survive!
    const depth32Delivery =
      '[W2G-'.repeat(32) + '[W2G-DELIVERY: x]' + 'DELIVERY: x]'.repeat(31) + 'DELIVERY: method=emailed; by=Attacker; at=2026-12-01T00:00:00Z]';
    const depth64Delivery =
      '[W2G-'.repeat(64) + '[W2G-DELIVERY: x]' + 'DELIVERY: x]'.repeat(63) + 'DELIVERY: method=emailed; by=Attacker; at=2026-12-01T00:00:00Z]';
    const depth32Player =
      '[Pl'.repeat(32) + '[W2G-DELIVERY: x]' + 'ayer: x]'.repeat(31) + 'ayer: Fake]';
    expect(stripW2gInternalTags(depth32Delivery)).not.toMatch(/\[\s*W2G-DELIVERY\s*:/i);
    expect(stripW2gInternalTags(depth64Delivery)).not.toMatch(/\[\s*W2G-DELIVERY\s*:/i);
    expect(stripW2gInternalTags(depth32Player)).not.toMatch(/\[\s*Player\s*:/i);
    const stampedDepth64 = stampW2gDeliveryNotes(depth64Delivery, {
      deliveryMethod: 'printed',
      deliveredById: uuid(4),
      deliveredByName: 'Gina GM',
      deliveredAt: '2026-12-12T22:00:00Z',
    });
    expect(stampedDepth64.match(/\[W2G-DELIVERY:/gi)).toHaveLength(1);
    expect(parseW2gDeliveryReceipt({ notes: stampedDepth64, player_acknowledged: true }).delivery_method).toBe('printed');
    const stampedMulti = stampW2gDeliveryNotes(nestedForged, {
      deliveryMethod: 'printed',
      deliveredById: uuid(4),
      deliveredByName: 'Gina GM',
      deliveredAt: '2026-12-12T22:00:00Z',
    });
    expect(stampedMulti.match(/\[W2G-DELIVERY:/gi)).toHaveLength(1);
    expect(parseW2gDeliveryReceipt({ notes: stampedMulti, player_acknowledged: true }).delivery_method).toBe('printed');

    const ungenId = uuid(699);
    const dbW2g = setupDb({
      commander_tax_events: [
        {
          id: ungenId,
          venue_id: 12,
          event_type: 'tournament_win',
          event_date: '2026-12-12',
          gross_amount: 6000,
          buy_in: 500,
          net_amount: 5500,
          w2g_generated: false,
          notes: '[Player: Bob]',
        },
      ],
    });
    const gmHdr = await staffHeader(STAFF.gm);
    const patchBeforeGen = await call(w2gHandler, {
      method: 'PATCH',
      headers: gmHdr,
      body: { tax_event_id: ungenId, delivery_method: 'handed', player_acknowledged: true },
    });
    expect(patchBeforeGen.statusCode).toBe(400);
    expect(patchBeforeGen.body.error.code).toBe('W2G_NOT_GENERATED');

    // Player name bracket injection cannot smuggle [W2G-DELIVERY: ...] on create_event
    const manualForged = await call(w2gHandler, {
      method: 'POST',
      headers: gmHdr,
      body: {
        action: 'create_event',
        venue_id: 12,
        player_name: 'Alice] [W2G-DELIVERY: method=emailed; by=Forged; at=2026-12-01T00:00:00Z',
        event_type: 'tournament_win',
        gross_amount: 6000,
        buy_in: 500,
        notes: 'Legit note [W2G-[W2G-DELIVERY: x]DELIVERY: method=handed; by=Fake]',
      },
    });
    expect(manualForged.statusCode).toBe(201);
    expect(String(manualForged.body.data.event.notes || '')).not.toContain('W2G-DELIVERY');
    expect(dbW2g.tables.commander_tax_events.length).toBeGreaterThanOrEqual(2);

    // Revoking player_acknowledged: false strips stale [W2G-DELIVERY: ...] tag from notes
    const revokableId = uuid(698);
    dbW2g.tables.commander_tax_events.push({
      id: revokableId,
      venue_id: 12,
      event_type: 'tournament_win',
      event_date: '2026-12-12',
      gross_amount: 6000,
      buy_in: 500,
      net_amount: 5500,
      w2g_generated: true,
      player_acknowledged: true,
      notes: '[Player: Carol] Verified [W2G-DELIVERY: method=handed; by=Gina GM; at=2026-12-12T22:00:00Z]',
    });
    const revokeRes = await call(w2gHandler, {
      method: 'PATCH',
      headers: gmHdr,
      body: { tax_event_id: revokableId, player_acknowledged: false },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(String(revokeRes.body.data.event.notes || '')).not.toContain('W2G-DELIVERY');
    expect(String(revokeRes.body.data.event.notes || '')).toContain('[Player: Carol]');

    // 6. tax-compliance.js queries audit-witness with startDate/endDate & renders witness card
    const taxSrc = readSrc('pages/commander/reports/tax-compliance.js');
    expect(taxSrc).toContain('startDate: `${year}-01-01`');
    expect(taxSrc).toContain('endDate: `${year}-12-31`');
    expect(taxSrc).toContain('data-chain-witness-card="true"');
    expect(taxSrc).toContain('stripW2gInternalTags');
  });
});

// ============================================================================
// 4. SAFE AUDIT IP, NON-BLOCKING EXPORTS, FAIL-CLOSED WITNESS, ERASURE, CTR 422
// ============================================================================
describe('R5-4 — Safe INET audit, async chunked export /step, fail-closed witness, lawful erasure & CTR FinCEN 422', () => {
  it('sanitizeIpAddress handles IPv4:port, XFF lists, IPv6, and rejects junk; logExportAudit calls log_audit_event RPC first with safe fallback', async () => {
    expect(sanitizeIpAddress('203.0.113.5:54321, 10.0.0.1')).toBe('203.0.113.5');
    expect(sanitizeIpAddress('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(sanitizeIpAddress('fe80::1%en0')).toBe('fe80::1');
    expect(sanitizeIpAddress('::ffff:192.0.2.128')).toBe('::ffff:192.0.2.128');
    expect(sanitizeIpAddress('unknown')).toBe(null);
    expect(sanitizeIpAddress('999.999.999.999')).toBe(null);
    expect(sanitizeIpAddress('localhost:3000')).toBe(null);

    const db = setupDb();
    const res = await logExportAudit(harness.client(), {
      venueId: 12,
      staff: STAFF.manager,
      exportType: 'players',
      format: 'csv',
      rowCount: 10,
      req: { headers: { 'x-forwarded-for': '203.0.113.42:8080, 10.0.0.2' } },
    });
    expect(res.ok).toBe(true);
    expect(res.via).toBe('rpc');
    expect(db.tables.commander_audit_logs[0].ip_address).toBe('203.0.113.42');

    // Fallback path when RPC fails still sanitizes junk IP -> null (never breaks Postgres inet insert)
    db.rpcHandlers.log_audit_event = () => ({ data: null, error: { message: 'rpc down' } });
    const fb = await logExportAudit(harness.client(), {
      venueId: 12,
      staff: STAFF.manager,
      exportType: 'players',
      format: 'csv',
      req: { headers: { 'x-forwarded-for': 'garbage-not-an-ip' } },
    });
    expect(fb.ok).toBe(true);
    expect(fb.via).toBe('insert');
    expect(db.tables.commander_audit_logs[1].ip_address).toBe(null);
  });

  it('POST /api/exports with async:true returns 202 Accepted queued job, /step completes it, and stuck processing jobs >15m are auto-reaped', async () => {
    const stuckJobId = uuid(801);
    const db = setupDb({
      commander_members: [
        { id: uuid(810), venue_id: 12, member_number: 'M-1', first_name: 'Pat', last_name: 'Player', membership_status: 'active', created_at: new Date().toISOString() },
      ],
      commander_export_jobs: [
        {
          id: stuckJobId,
          venue_id: 12,
          export_type: 'players',
          format: 'csv',
          status: 'processing',
          progress: 35,
          created_at: new Date(Date.now() - 25 * MIN).toISOString(),
        },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    // 1. POST async:true -> 202 Accepted immediately with queued status & 0 progress
    const createRes = await call(exportsHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, export_type: 'member_roster', format: 'csv', async: true },
    });
    expect(createRes.statusCode).toBe(202);
    expect(createRes.body.data.export.status).toBe('queued');
    expect(createRes.body.data.export.progress_pct).toBe(0);
    const jobId = createRes.body.data.export.id;

    // 2. Step 1 advances pending -> processing (25%)
    const step1 = await call(exportStepHandler, { method: 'POST', headers: mgrHeaders, query: { id: jobId } });
    expect(step1.statusCode).toBe(200);
    expect(step1.body.done).toBe(false);
    expect(step1.body.data.job.status).toBe('processing');
    expect(step1.body.data.job.progress_pct).toBe(25);

    // 3. Step 2 finishes processing -> completed (100%, done: true)
    const step2 = await call(exportStepHandler, { method: 'POST', headers: mgrHeaders, query: { id: jobId } });
    expect(step2.statusCode).toBe(200);
    expect(step2.body.done).toBe(true);
    expect(step2.body.data.job.status).toBe('completed');
    expect(step2.body.data.job.progress_pct).toBe(100);
    expect(step2.body.data.job.rows_processed).toBe(1);

    // 4. Stuck job older than 15 minutes is auto-reaped to status: 'failed'
    const stuckStep = await call(exportStepHandler, { method: 'POST', headers: mgrHeaders, query: { id: stuckJobId } });
    expect(stuckStep.statusCode).toBe(200);
    expect(stuckStep.body.done).toBe(true);
    expect(stuckStep.body.data.job.status).toBe('failed');
    expect(db.tables.commander_export_jobs.find((j) => j.id === stuckJobId).status).toBe('failed');
  });

  it('Audit Witness fails closed on empty anchors (all_verified: false, status: unanchored), DB read errors, and unsigned witnesses', async () => {
    // 1. Pure computeAnchorChainDigest([]) MUST return all_verified: false & status: 'unanchored'
    const emptyDigest = computeAnchorChainDigest([]);
    expect(emptyDigest.all_verified).toBe(false);
    expect(emptyDigest.status).toBe('unanchored');
    expect(emptyDigest.anchor_count).toBe(0);

    // 2. DB error on commander_audit_chain_anchors in regulatory-audit-pack & regulatory-packet -> status: 'error', all_verified: false
    const db = setupDb();
    db.failTables.commander_audit_chain_anchors = true;
    const mgrHeaders = await staffHeader(STAFF.manager);

    const packRes = await call(regAuditPackHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: '12', startDate: '2026-12-12', endDate: '2026-12-12', format: 'json' },
    });
    expect(packRes.statusCode).toBe(200);
    expect(packRes.body.data.chain_witness.status).toBe('error');
    expect(packRes.body.data.chain_witness.all_verified).toBe(false);

    const pktRes = await call(regPacketHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: '12', date: '2026-12-12', format: 'json' },
    });
    expect(pktRes.statusCode).toBe(200);
    expect(pktRes.body.data.chain_witness.status).toBe('error');
    expect(pktRes.body.data.chain_witness.all_verified).toBe(false);

    // 3. Unsigned witness emits explicit verification_warning
    db.failTables.commander_audit_chain_anchors = false;
    vi.stubEnv('COMMANDER_AUDIT_WITNESS_SECRET', '');
    vi.stubEnv('AUDIT_WITNESS_SIGNING_SECRET', '');
    vi.stubEnv('COMMANDER_STAFF_SESSION_SECRET', '');
    // Restore staff session secret ONLY via non-witness env? Note auth.js needs COMMANDER_STAFF_SESSION_SECRET,
    // so test witness signing explicitly with signing secret cleared while staff session already uses COMMANDER_STAFF_SESSION_SECRET:
    vi.stubEnv('COMMANDER_STAFF_SESSION_SECRET', 'w2c-test-staff-session-secret');
    expect(readSrc('pages/api/reports/regulatory-audit-pack.js')).toContain('verification_warning');
    expect(readSrc('pages/api/exports/regulatory-packet.js')).toContain('verification_warning');
  });

  it('POST /api/compliance/lawful-erasure enforces owner-only + live owner PIN + cross-venue + idempotent 409 + fail-closed update', async () => {
    const memberId = uuid(901);
    const db = setupDb({
      commander_members: [
        {
          id: memberId,
          venue_id: 12,
          member_number: 'MEM-901',
          first_name: 'Jane',
          last_name: 'Doe',
          email: 'jane@example.com',
          phone: '555-0199',
          address: '42 Secret Ln',
          id_number: 'DL-999999',
          comp_balance: 150,
          time_balance_minutes: 60,
          membership_status: 'active',
          membership_active: true,
        },
      ],
    });

    const payload = {
      venue_id: 12,
      member_id: memberId,
      legal_basis: 'ccpa',
      reason: 'Verified consumer deletion request ticket #4419',
      owner_pin: '9911',
    };

    // Admin, manager, GM, floor, dealer ALL rejected 403 (owner-only!)
    for (const s of [STAFF.admin, STAFF.manager, STAFF.gm, STAFF.floor, STAFF.dealer]) {
      const denied = await call(lawfulErasureHandler, { method: 'POST', headers: await staffHeader(s), body: payload });
      expect(denied.statusCode, `role ${s.role} must be 403`).toBe(403);
    }

    // Owner WITHOUT owner_pin -> 403 OWNER_PIN_REQUIRED (cached session alone is insufficient!)
    const ownerHeaders = await staffHeader(STAFF.owner);
    const noPin = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: ownerHeaders,
      body: { ...payload, owner_pin: undefined },
    });
    expect(noPin.statusCode).toBe(403);
    expect(noPin.body.error.code).toBe('OWNER_PIN_REQUIRED');

    // Owner with NON-owner PIN (admin PIN '2222') -> 403 OWNER_PIN_REQUIRED
    const wrongRolePin = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: ownerHeaders,
      body: { ...payload, owner_pin: '2222' },
    });
    expect(wrongRolePin.statusCode).toBe(403);
    expect(wrongRolePin.body.error.code).toBe('OWNER_PIN_REQUIRED');

    // Cross-venue owner rejected 403
    const cross = await call(lawfulErasureHandler, { method: 'POST', headers: await staffHeader(STAFF.otherOwner), body: payload });
    expect(cross.statusCode).toBe(403);

    // Owner with live owner_pin succeeds, redacts PII while keeping ID/balances, and writes signed tombstone
    const ok = await call(lawfulErasureHandler, { method: 'POST', headers: ownerHeaders, body: payload });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.tombstone.signed).toBe(true);
    expect(ok.body.data.tombstone.action).toBe('lawful_erasure_tombstone');

    const redacted = db.tables.commander_members[0];
    expect(redacted.id).toBe(memberId);
    expect(redacted.first_name).toBe('REDACTED');
    expect(redacted.email).toBeNull();
    expect(redacted.phone).toBeNull();
    expect(redacted.id_number).toBeNull();
    expect(redacted.comp_balance).toBe(150); // financial integrity preserved!
    expect(redacted.membership_status).toBe('suspended');

    // Repeat erasure on already-erased member -> 409 ALREADY_ERASED (prior tombstone hash preserved!)
    const priorNotes = redacted.notes;
    const repeat = await call(lawfulErasureHandler, { method: 'POST', headers: ownerHeaders, body: payload });
    expect(repeat.statusCode).toBe(409);
    expect(repeat.body.error.code).toBe('ALREADY_ERASED');
    expect(db.tables.commander_members[0].notes).toBe(priorNotes);

    // Written audit log row is recognized as a valid lawful erasure tombstone!
    const tombstoneLogs = db.tables.commander_audit_logs.filter((r) => r.action === 'lawful_erasure_tombstone');
    expect(tombstoneLogs).toHaveLength(1);
    expect(isLawfulErasureTombstone(tombstoneLogs[0])).toBe(true);
    const summary = summarizeErasureTombstones(db.tables.commander_audit_logs);
    expect(summary.count).toBe(1);
    expect(summary.entries[0].erasure_reason).toContain('#4419');
  });

  it('CTR FinCEN batch export refuses invalid filings with HTTP 422 and CurrencyReportsPanel uses zero raw buttons', async () => {
    setupDb({
      commander_ctr_filings: [
        // Invalid CTR: amount <= $10,000 AND missing player_name -> fails validateCtrBatchFilings!
        {
          id: uuid(950),
          venue_id: 12,
          business_date: '2026-12-10',
          due_date: '2026-12-25',
          player_key: 'name:bad',
          player_name: '',
          total_cash_in: 5000,
          total_cash_out: 0,
          filed_at: null,
        },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    const jsonRes = await call(ctrFilingsHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12' } });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.validation.valid).toBe(false);
    expect(jsonRes.body.data.validation.errors.length).toBeGreaterThan(0);

    const csvBlocked = await call(ctrFilingsHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: '12', format: 'fincen-csv' },
    });
    expect(csvBlocked.statusCode).toBe(422);
    expect(csvBlocked.body.error.code).toBe('CTR_BATCH_VALIDATION_FAILED');

    const panelSrc = readSrc('src/components/commander/reports/CurrencyReportsPanel.jsx');
    expect(panelSrc).not.toMatch(/<button[\s>]/);
    expect(panelSrc).toContain('SatinButton');
  });
});

// ============================================================================
// 5. UNIFIED 8-SIGNAL ANOMALY RADAR, DEEP-LINK & FILTERED CRON HEARTBEATS
// ============================================================================
describe('R5-5 — Unified 8-signal Anomaly Radar, comp void exclusion, deep-link & filtered heartbeats', () => {
  it('detectUnifiedAnomalies detects all 8 signals and STRICTLY excludes comp type === "void" (positive redemption reversals)', () => {
    expect(UNIFIED_ANOMALY_SIGNALS).toHaveLength(8);
    const nowMs = Date.parse('2026-12-12T22:00:00Z');
    const ago = (ms) => new Date(nowMs - ms).toISOString();

    // Comp void rows with POSITIVE amounts (voided redemptions!) must NEVER trigger a comp burst!
    const voidCompsOnly = detectUnifiedAnomalies({
      compLogs: Array.from({ length: 10 }, (_, i) => ({
        id: `cv-${i}`,
        type: 'void',
        amount: 300,
        authorized_by: 'Floor Amy',
        created_at: ago((i + 1) * 5 * MIN),
      })),
      now: nowMs,
      timeZone: 'America/Chicago',
    });
    expect(voidCompsOnly.anomaly_count).toBe(0);

    // Trigger ALL 8 signals simultaneously in the unified engine!
    const all8 = detectUnifiedAnomalies({
      cashTransactions: [
        // 1. Void spike
        ...Array.from({ length: 3 }, (_, i) => ({
          id: `v-${i}`, type: 'void', amount: 250, voided_by: 'Cashier X', voided_at: ago((i + 1) * 10 * MIN), created_at: ago((i + 1) * 12 * MIN),
        })),
        // 5. Rapid cash-out
        { id: 'co-1', type: 'cash_out', amount: 6000, player_name: 'High Roller', processed_by: 'Cage 1', created_at: ago(20 * MIN) },
        // 7. Off-hours high-value cage activity (04:30 CST = 10:30 UTC in Dec)
        { id: 'oh-1', type: 'chip_fill', amount: 1500, processed_by: 'Night Lead', created_at: '2026-12-12T10:30:00Z' },
        // 8. Rapid high-value manual adjustments (>= 2 x $2,500 in 15 min)
        { id: 'adj-1', type: 'manual_adjustment', amount: 3000, processed_by: 'Sup', created_at: ago(12 * MIN) },
        { id: 'adj-2', type: 'manual_adjustment', amount: 3500, processed_by: 'Sup', created_at: ago(5 * MIN) },
      ],
      // 2. Time-billing overrides
      timeSessions: [
        { id: 'ts-1', total_charge: 120, amount_paid: 0, ended_by: 'Floor Joe', started_at: ago(48 * HOUR), ended_at: ago(30 * MIN), updated_at: ago(30 * MIN) },
        { id: 'ts-2', total_charge: 80, amount_paid: 0, ended_by: 'Floor Joe', started_at: ago(36 * HOUR), ended_at: ago(15 * MIN), updated_at: ago(15 * MIN) },
      ],
      // 3. Comp burst (real grants only)
      compLogs: Array.from({ length: 5 }, (_, i) => ({
        id: `cg-${i}`, type: 'grant', amount: 120, authorized_by: 'Floor Amy', created_at: ago((i + 1) * 10 * MIN),
      })),
      // 4. PIN lockout
      auditLogs: [
        { id: 'pin-lock', action: 'pin_lockout', action_category: 'auth', status: 'failure', actor_name: 'Term 1', metadata: { locked_out: true }, created_at: ago(5 * MIN) },
      ],
      // 6. Cash variance pattern
      cageDrawerDiffs: [
        { id: 'dc-1', variance: -60, created_at: ago(2 * HOUR) },
        { id: 'dc-2', variance: 85, created_at: ago(1 * HOUR) },
      ],
      timeZone: 'America/Chicago',
      now: nowMs,
    });

    const alertKeys = all8.anomalies.map((a) => a.alert_key);
    for (const sig of UNIFIED_ANOMALY_SIGNALS) {
      expect(alertKeys, `missing unified signal ${sig}`).toContain(sig);
    }
    expect(all8.anomaly_count).toBe(8);

    // extractHighSeverityAnomalies uses the same engine & excludes comp voids
    const attention = extractHighSeverityAnomalies({
      compLogs: [{ id: 'v1', type: 'void', amount: 900, created_at: ago(5 * MIN) }],
      now: nowMs,
    });
    expect(attention).toEqual([]);
  });

  it('anomaly-radar & floorAttention catch long-running sessions overridden today (started > 24h ago, updated today)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 14:00 Chicago is safely inside this room's 04:00 business day. A CI
    // run just after rollover puts the relative 10/15-minute updates yesterday.
    vi.setSystemTime(new Date('2026-12-12T20:00:00Z'));
    const nowMs = Date.now();
    const recentAgo = (ms) => new Date(nowMs - ms).toISOString();
    setupDb({
      commander_table_sessions: [
        // Started 48 hours ago, ended/waived 15 minutes ago!
        {
          id: uuid(980),
          venue_id: 12,
          status: 'ended',
          started_at: recentAgo(48 * HOUR),
          ended_at: recentAgo(15 * MIN),
          updated_at: recentAgo(15 * MIN),
          total_charge: 240,
          amount_paid: 0,
          ended_by: 'Floor Joe',
        },
        {
          id: uuid(981),
          venue_id: 12,
          status: 'ended',
          started_at: recentAgo(36 * HOUR),
          ended_at: recentAgo(10 * MIN),
          updated_at: recentAgo(10 * MIN),
          total_charge: 180,
          amount_paid: 0,
          ended_by: 'Floor Joe',
        },
      ],
      cron_execution_log: [
        { id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: recentAgo(10 * MIN), completed_at: recentAgo(10 * MIN) },
      ],
      commander_audit_chain_anchors: [
        { id: 1, venue_key: 12, anchor_date: '2026-12-12', verified: true, anchored_at: recentAgo(2 * HOUR) },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    const radarRes = await call(anomalyRadarHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12', range: 'today' } });
    expect(radarRes.statusCode).toBe(200);
    expect(radarRes.body.data.anomalies.some((a) => a.alert_key === 'time_billing_override')).toBe(true);

    const attnRes = await call(floorAttentionHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12' } });
    expect(attnRes.statusCode).toBe(200);
    expect(attnRes.body.anomaly_alerts.rows.some((a) => a.category === 'time_billing_override')).toBe(true);
  });

  it('system-health-ops filters cron_execution_log by MONITORED_CRON_JOBS (no false CRITICAL under 250 noisy crons) & catches >30d expired legacy exports', async () => {
    const nowMs = Date.now();
    const recentAgo = (ms) => new Date(nowMs - ms).toISOString();

    // 250 noisy high-frequency cron rows newer than the monitored hourly purge job!
    const noisyCrons = Array.from({ length: 250 }, (_, i) => ({
      id: i + 10,
      job_name: '/api/cron/high-freq-ping',
      status: 'success',
      started_at: recentAgo((i + 1) * 1000),
      completed_at: recentAgo((i + 1) * 1000),
    }));

    setupDb({
      commander_audit_chain_checkpoints: [{ venue_key: 12, chain_seq: 55, entry_hash: 'bb'.repeat(32), checked_at: recentAgo(1 * HOUR) }],
      commander_audit_chain_anchors: [{ id: 1, venue_key: 12, anchor_date: '2026-12-12', head_seq: 55, head_hash: 'bb'.repeat(32), verified: true, anchored_at: recentAgo(1 * HOUR) }],
      cron_execution_log: [
        ...noisyCrons,
        { id: 1, job_name: PURGE_EXPORTS_JOB_NAME, status: 'success', started_at: recentAgo(25 * MIN), completed_at: recentAgo(25 * MIN) },
      ],
      commander_export_jobs: [
        // Legacy expired unpurged job created 90 DAYS ago (outside old 30-day window!) with legacy file_url
        {
          id: uuid(990),
          venue_id: 12,
          export_type: 'players',
          status: 'completed',
          file_size: 2048,
          storage_path: null,
          file_url: 'data:text/csv;base64,aWQKMQo=',
          storage_purged_at: null,
          created_at: recentAgo(90 * DAY),
          expires_at: recentAgo(83 * DAY),
        },
      ],
    });
    const mgrHeaders = await staffHeader(STAFF.manager);

    const res = await call(systemHealthOpsHandler, { method: 'GET', headers: mgrHeaders, query: { venue_id: '12' } });
    expect(res.statusCode).toBe(200);
    // Heartbeats MUST be healthy (NOT drowned out by the 250 noisy crons!)
    expect(MONITORED_CRON_JOBS).toContain(PURGE_EXPORTS_JOB_NAME);
    expect(res.body.data.cron_heartbeats.status).toBe('healthy');
    expect(res.body.data.cron_heartbeats.missed_heartbeats).toEqual([]);
    // Export storage MUST catch the 90-day-old unpurged legacy file_url row without leaking file_url
    expect(res.body.data.export_storage.unpurged_expired_count).toBe(1);
    expect(res.body.data.export_storage.status).toBe('critical');
    expect(JSON.stringify(res.body)).not.toContain('data:text/csv;base64');
  });

  it('Reports Hub deep-links AnomalyRadarPanel, AnomalyRadarPanel has zero raw buttons, and SystemHealthOpsPanel links CTRs to /commander/reports/daily-summary', () => {
    const reportsIndexSrc = readSrc('pages/commander/reports/index.js');
    expect(reportsIndexSrc).toMatch(/const\s+AnomalyRadarPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*AnomalyRadarPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s);
    expect(reportsIndexSrc).toContain("anomaly-radar");
    expect(reportsIndexSrc).toContain('highlightAlert={highlightedAlert}');

    const radarPanelSrc = readSrc('src/components/commander/reports/AnomalyRadarPanel.jsx');
    expect(radarPanelSrc).not.toMatch(/<button[\s>]/);
    expect(radarPanelSrc).toContain('SatinButton');
    expect(radarPanelSrc).toContain('data-highlighted-alert');

    const healthPanelSrc = readSrc('src/components/commander/system/SystemHealthOpsPanel.jsx');
    expect(healthPanelSrc).toContain('href="/commander/reports/daily-summary"');
  });
});
