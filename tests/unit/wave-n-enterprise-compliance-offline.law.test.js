/**
 * Wave N — Enterprise Multi-Property Command, Tamper-Evident Compliance & Offline Continuity Law Suite (2026-12-02)
 *
 * Verifies every Wave N deliverable and pins permanent zero-regression laws:
 *  1. Wave N.1 (Enterprise Group Command Center & Unified Loyalty Wallet Pass):
 *     - `aggregateGroupMetrics` in `pages/api/admin/group-dashboard.js`
 *       (multi-property rollups, busiest property, online/quiet status, operational alerts,
 *       empty/quiet venues, malformed inputs, zero NaN/Infinity)
 *     - `computeUnifiedLoyaltyTier` & `buildDigitalWalletPass` in `pages/api/members/loyalty-sync.js`
 *       (all 5 tiers Bronze -> Silver -> Gold -> Platinum -> Diamond, points-to-next-tier,
 *       standards-structured Apple/Google Wallet pass payload, zero sensitive PII leakage)
 *     - Staff/admin auth, venue isolation, `applyRateLimit`, `reportApiError`,
 *       `Cache-Control: private, no-store`, zero raw error leaks, and lazy
 *       `next/dynamic(..., { ssr: false })` wiring in `admin/index.js` and `members/[id].js`
 *  2. Wave N.2 (Tamper-Evident Audit Hash Chain, Dual-Approval Thresholds, Anomaly Radar & Regulatory Audit Pack):
 *     - `src/lib/commander/auditChain.js`: `DEFAULT_DUAL_APPROVAL_THRESHOLDS`,
 *       `normalizeDualApprovalThresholds`, `requiresDualApproval`, `computeAuditEntryHash`,
 *       `buildAuditHashChain`, and `verifyAuditHashChain` (proving untouched chain passes AND
 *       mutating 1 byte, deleting 1 entry, or reordering entries causes `valid: false` with exact `brokenIndex`)
 *     - `detectOperationalAnomalies` in `pages/api/reports/anomaly-radar.js`
 *       (repeated voids, comp spikes, cage variances, off-hours activity, rapid high-value adjustments,
 *       clean room = `low` risk, score capping, zero NaN/Infinity)
 *     - Security, formula-safe CSV escaping, and SHA-256 checksum contract on
 *       `pages/api/reports/regulatory-audit-pack.js`, plus wiring in `tax-compliance.js`,
 *       `settings.js`, `pages/api/settings.js`, `close-day.js`, and lazy
 *       `next/dynamic(..., { ssr: false })` wiring in `dashboard.js`
 *  3. Wave N.3 (Offline IndexedDB Reconciliation, Player Mobile Companion, Hardware Checkup & Staff Certification Drills):
 *     - `reconcileOfflineMutations` in `src/lib/commander/offlineQueue.js`
 *       (`apply`, `conflict_server_newer`, `duplicate_skipped`, additive offline actions)
 *       plus SSR/Node-safe IndexedDB helper exports (`enqueueIdbMutation`, `listIdbMutations`,
 *       `removeIdbMutation`, `getOfflineQueueStats`)
 *     - `CERTIFICATION_DRILLS` (4 drills) & `evaluateCertificationDrill` in `src/lib/commander/sandboxMode.js`
 *     - `HARDWARE_CHECKUP_STEPS` (5 checks), `classifyNetworkLatency`, & `evaluateHardwareCheckup`
 *       in `src/lib/commander/hardwareCheckup.js`
 *     - Wiring of `On My Way`, `Pass / Stay On List`, `My Live Stack`, and `Digital Membership Pass`
 *       in `pages/commander/waitlist/status/[id].js`, Certification Drills in `pages/commander/onboarding.js`,
 *       and 5-Minute Room Hardware Checkup in `pages/commander/system-info.js`
 *  4. Wave N.4 (Global Hygiene):
 *     - Zero prohibited #SMARTERDESIGN hex colors, zero emojis, zero native `alert()`/`confirm()`/`prompt()`,
 *       zero `desk_customization` mentions in non-API Wave N UI pages/components, and zero bare UTC
 *       `T00:00:00` / `T23:59:59` / `toISOString().split('T')[0]` date bounds in Wave N API routes
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { aggregateGroupMetrics } from '../../pages/api/admin/group-dashboard.js';
import {
  computeUnifiedLoyaltyTier,
  buildDigitalWalletPass,
} from '../../pages/api/members/loyalty-sync.js';
import {
  DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  normalizeDualApprovalThresholds,
  requiresDualApproval,
  computeAuditEntryHash,
  buildAuditHashChain,
  verifyAuditHashChain,
} from '../../src/lib/commander/auditChain.js';
import { detectOperationalAnomalies } from '../../pages/api/reports/anomaly-radar.js';
import { escapeCsvCell } from '../../pages/api/reports/regulatory-audit-pack.js';
import {
  IDB_DB_NAME,
  IDB_STORE_NAME,
  ADDITIVE_OFFLINE_ACTIONS,
  reconcileOfflineMutations,
  enqueueIdbMutation,
  listIdbMutations,
  removeIdbMutation,
  getOfflineQueueStats,
  clearOfflineQueue,
} from '../../src/lib/commander/offlineQueue.js';
import {
  CERTIFICATION_DRILLS,
  evaluateCertificationDrill,
} from '../../src/lib/commander/sandboxMode.js';
import {
  HARDWARE_CHECKUP_STEPS,
  classifyNetworkLatency,
  evaluateHardwareCheckup,
} from '../../src/lib/commander/hardwareCheckup.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_N_API_FILES = [
  'pages/api/admin/group-dashboard.js',
  'pages/api/members/loyalty-sync.js',
  'pages/api/reports/anomaly-radar.js',
  'pages/api/reports/regulatory-audit-pack.js',
  'pages/api/settings.js',
];

const WAVE_N_UI_FILES = [
  'src/components/commander/admin/EnterpriseGroupDashboardPanel.jsx',
  'pages/commander/admin/index.js',
  'src/components/commander/members/LoyaltyWalletPassCard.jsx',
  'pages/commander/members/[id].js',
  'src/components/commander/reports/AnomalyRadarPanel.jsx',
  'pages/commander/dashboard.js',
  'pages/commander/close-day.js',
  'pages/commander/reports/tax-compliance.js',
  'pages/commander/settings.js',
  'pages/commander/waitlist/status/[id].js',
  'pages/commander/onboarding.js',
  'pages/commander/system-info.js',
  'src/components/commander/system/SystemInfoDetails.jsx',
];

const WAVE_N_LIB_FILES = [
  'src/lib/commander/auditChain.js',
  'src/lib/commander/offlineQueue.js',
  'src/lib/commander/sandboxMode.js',
  'src/lib/commander/hardwareCheckup.js',
];

const WAVE_N_FILES = [
  ...WAVE_N_API_FILES,
  ...WAVE_N_UI_FILES,
  ...WAVE_N_LIB_FILES,
];

function assertAllNumbersFinite(obj, label) {
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number') {
      expect(Number.isFinite(val), `${label}.${key} must be finite (got ${val})`).toBe(true);
      expect(Number.isNaN(val), `${label}.${key} must not be NaN`).toBe(false);
    } else if (Array.isArray(val)) {
      val.forEach((item, idx) => {
        if (item && typeof item === 'object') assertAllNumbersFinite(item, `${label}.${key}[${idx}]`);
      });
    } else if (val && typeof val === 'object') {
      assertAllNumbersFinite(val, `${label}.${key}`);
    }
  }
}

describe('Wave N.1 — Enterprise Group Command Center & Unified Loyalty Wallet Pass', () => {
  it('aggregateGroupMetrics computes accurate multi-property rollups, busiest property, alerts, quiet venues, and zero NaN', () => {
    const venues = [
      { id: 101, name: 'Austin Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', commander_tier: 'enterprise' },
      { id: 102, name: 'Dallas Poker Club', city: 'Dallas', state: 'TX', timezone: 'America/Chicago', commander_tier: 'club' },
      { id: 103, name: 'Waco Social Club', city: 'Waco', state: 'TX', timezone: 'America/Chicago', commander_tier: 'standard' },
    ];

    const waitlist = [
      ...Array.from({ length: 11 }, (_, i) => ({
        id: `wl-101-${i}`,
        venue_id: 101,
        status: i === 0 ? 'called' : 'waiting',
      })),
      // Ignored statuses
      { id: 'wl-101-seated', venue_id: 101, status: 'seated' },
      { id: 'wl-102-1', venue_id: 102, status: 'waiting' },
      { id: 'wl-102-2', venue_id: 102, status: 'waiting' },
    ];

    const result = aggregateGroupMetrics(venues, {
      activeGames: [
        { id: 'g-1', venue_id: 101, status: 'running', current_players: 9 },
        { id: 'g-2', venue_id: 101, status: 'waiting', current_players: 6 },
        { id: 'g-3', venue_id: 101, status: 'closed', current_players: 9 }, // ignored
        { id: 'g-4', venue_id: 102, status: 'running', current_players: 8 },
        { id: 'g-5', venue_id: 102, status: 'running', current_players: Number.NaN }, // sanitized
      ],
      waitlist,
      tournaments: [
        { id: 't-1', venue_id: 101, status: 'running' },
        { id: 't-2', venue_id: 101, status: 'completed' }, // ignored
      ],
      cageSummary: [
        { id: 'c-1', venue_id: 101, type: 'buy_in', amount: 5000 },
        { id: 'c-2', venue_id: 101, type: 'add_on', amount: 1200.5 },
        { id: 'c-3', venue_id: 101, type: 'buy_in', amount: 999, voided_at: '2026-12-02T12:00:00Z' }, // ignored
        { id: 'c-4', venue_id: 101, type: 'cash_out', amount: 4000 }, // ignored (not drop)
        { id: 'c-5', venue_id: 102, type: 'time_purchase', amount: 480 },
        { id: 'c-6', venue_id: 102, type: 'buy_in', amount: -250 }, // clamped to 0
      ],
    });

    expect(result.total_properties).toBe(3);
    expect(result.total_active_tables).toBe(4);
    expect(result.total_seated_players).toBe(23);
    expect(result.total_waitlist).toBe(13);
    expect(result.total_active_tournaments).toBe(1);
    expect(result.total_daily_drop).toBe(6680.5);
    expect(result.totals.total_daily_drop).toBe(6680.5);

    expect(result.busiest_property).not.toBeNull();
    expect(result.busiest_property.venue_id).toBe(101);
    expect(result.busiest_property.venue_name).toBe('Austin Card House');

    const austin = result.properties.find((p) => p.venue_id === 101);
    expect(austin.status).toBe('online');
    expect(austin.active_tables).toBe(2);
    expect(austin.seated_players).toBe(15);
    expect(austin.waitlist_count).toBe(11);
    expect(austin.active_tournaments).toBe(1);
    expect(austin.daily_drop).toBe(6200.5);
    expect(austin.alerts.map((a) => a.code)).toEqual(['high_waitlist', 'open_table_recommended']);

    const waco = result.properties.find((p) => p.venue_id === 103);
    expect(waco.status).toBe('quiet');
    expect(waco.active_tables).toBe(0);
    expect(waco.daily_drop).toBe(0);
    expect(waco.alerts).toEqual([{ code: 'quiet_floor', label: 'Quiet Floor' }]);

    assertAllNumbersFinite(result, 'groupMetrics');

    // Empty venues & malformed inputs produce clean zeroed totals with zero NaN
    const empty = aggregateGroupMetrics([], {});
    expect(empty.total_properties).toBe(0);
    expect(empty.total_active_tables).toBe(0);
    expect(empty.total_seated_players).toBe(0);
    expect(empty.total_waitlist).toBe(0);
    expect(empty.total_active_tournaments).toBe(0);
    expect(empty.total_daily_drop).toBe(0);
    expect(empty.busiest_property).toBeNull();
    assertAllNumbersFinite(empty, 'emptyGroupMetrics');

    const allQuiet = aggregateGroupMetrics([
      { id: 201, name: 'Quiet Alpha' },
      { id: 202, name: 'Quiet Beta' },
    ]);
    expect(allQuiet.properties.every((p) => p.status === 'quiet')).toBe(true);
    expect(allQuiet.total_daily_drop).toBe(0);
    assertAllNumbersFinite(allQuiet, 'allQuietGroupMetrics');
  });

  it('computeUnifiedLoyaltyTier covers all 5 tiers, points-to-next-tier, and invalid input safety, and buildDigitalWalletPass omits all sensitive PII', () => {
    // 1. Bronze (0 - 199)
    const bronze = computeUnifiedLoyaltyTier({ liveHours: 5, onlinePoints: 100, tournamentsPlayed: 1 });
    expect(bronze.tier).toBe('Bronze');
    expect(bronze.combinedScore).toBe(125);
    expect(bronze.nextTier).toBe('Silver');
    expect(bronze.pointsToNextTier).toBe(75);
    assertAllNumbersFinite(bronze, 'bronze');

    // 2. Silver (200 - 599)
    const silver = computeUnifiedLoyaltyTier({ liveHours: 20, onlinePoints: 0, tournamentsPlayed: 0 });
    expect(silver.tier).toBe('Silver');
    expect(silver.combinedScore).toBe(200);
    expect(silver.nextTier).toBe('Gold');
    expect(silver.pointsToNextTier).toBe(400);
    assertAllNumbersFinite(silver, 'silver');

    // 3. Gold (600 - 1499)
    const gold = computeUnifiedLoyaltyTier({ liveHours: 40, onlinePoints: 400, tournamentsPlayed: 0 });
    expect(gold.tier).toBe('Gold');
    expect(gold.combinedScore).toBe(600);
    expect(gold.nextTier).toBe('Platinum');
    expect(gold.pointsToNextTier).toBe(900);
    assertAllNumbersFinite(gold, 'gold');

    // 4. Platinum (1500 - 3499)
    const platinum = computeUnifiedLoyaltyTier({ liveHours: 100, onlinePoints: 500, tournamentsPlayed: 10 });
    expect(platinum.tier).toBe('Platinum');
    expect(platinum.combinedScore).toBe(1500);
    expect(platinum.nextTier).toBe('Diamond');
    expect(platinum.pointsToNextTier).toBe(2000);
    assertAllNumbersFinite(platinum, 'platinum');

    // 5. Diamond (3500+)
    const diamond = computeUnifiedLoyaltyTier({ liveHours: 250, onlinePoints: 2000, tournamentsPlayed: 20 });
    expect(diamond.tier).toBe('Diamond');
    expect(diamond.combinedScore).toBe(4000);
    expect(diamond.nextTier).toBeNull();
    expect(diamond.pointsToNextTier).toBe(0);
    assertAllNumbersFinite(diamond, 'diamond');

    // Malformed / negative inputs -> safe Bronze baseline with zero NaN
    const malformed = computeUnifiedLoyaltyTier({
      liveHours: -25,
      onlinePoints: Number.NaN,
      tournamentsPlayed: 'bad',
    });
    expect(malformed.tier).toBe('Bronze');
    expect(malformed.combinedScore).toBe(0);
    expect(malformed.pointsToNextTier).toBe(200);
    assertAllNumbersFinite(malformed, 'malformedTier');

    // Digital Wallet Pass: standards-structured & zero sensitive PII
    const walletPass = buildDigitalWalletPass({
      member: {
        id: 'mem-abc-1234',
        first_name: 'Jordan',
        last_name: 'Vega',
        member_number: 'MEM-9001',
        qr_code: 'QR-SMARTER-9001',
        // Sensitive PII fields that MUST NEVER appear in the generated pass
        ssn: '123-45-6789',
        tax_id: '987-65-4321',
        phone: '512-555-0199',
        email: 'jordan.vega@private.example',
        address: '742 Evergreen Terrace',
        date_of_birth: '1988-04-12',
        dob: '1988-04-12',
        drivers_license: 'TX-DL-99887766',
        id_number: 'GOV-ID-554433',
      },
      venue: { id: 42, name: 'Austin Card House', city: 'Austin', state: 'TX' },
      tierInfo: platinum,
    });

    expect(walletPass.formatVersion).toBe(1);
    expect(walletPass.passTypeIdentifier).toBe('pass.poker.smarter.commander.loyalty');
    expect(walletPass.serialNumber).toBe('SMARTER-42-MEM-9001');
    expect(walletPass.organizationName).toBe('Austin Card House');
    expect(walletPass.memberName).toBe('Jordan Vega');
    expect(walletPass.memberNumber).toBe('MEM-9001');
    expect(walletPass.tier).toBe('Platinum');
    expect(walletPass.combinedScore).toBe(1500);
    expect(walletPass.barcodeValue).toBe('QR-SMARTER-9001');
    expect(walletPass.barcodeFormat).toBe('PKBarcodeFormatQR');
    expect(walletPass.walletCompatibility).toEqual(['Apple Wallet', 'Google Wallet']);

    const serialized = JSON.stringify(walletPass);
    for (const forbiddenPii of [
      'ssn',
      '123-45-6789',
      'tax_id',
      '987-65-4321',
      'phone',
      '512-555-0199',
      'email',
      'jordan.vega@private.example',
      'address',
      '742 Evergreen Terrace',
      'date_of_birth',
      '1988-04-12',
      'drivers_license',
      'TX-DL-99887766',
      'id_number',
      'GOV-ID-554433',
    ]) {
      expect(serialized.includes(forbiddenPii), `walletPass must not leak PII token "${forbiddenPii}"`).toBe(false);
    }
  });

  it('enforces API security, Cache-Control, zero raw error leak on Wave N.1 APIs and lazy next/dynamic({ ssr: false }) wiring in admin & member pages', () => {
    const rawErrorLeakRe = /status\(\s*5\d\d\s*\)\.json\([^)]*(?:err|error)\.message/;

    const groupApi = read('pages/api/admin/group-dashboard.js');
    expect(groupApi).toContain('resolveAdminScope');
    expect(groupApi).toContain('applyRateLimit');
    expect(groupApi).toContain('reportApiError');
    expect(groupApi).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(groupApi).not.toMatch(rawErrorLeakRe);

    const loyaltyApi = read('pages/api/members/loyalty-sync.js');
    expect(loyaltyApi).toContain('guardStaff');
    expect(loyaltyApi).toContain('guardWriteStaff');
    expect(loyaltyApi).toContain('denyCrossVenue');
    expect(loyaltyApi).toContain('applyRateLimit');
    expect(loyaltyApi).toContain('reportApiError');
    expect(loyaltyApi).toContain('commander_audit_logs');
    expect(loyaltyApi).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(loyaltyApi).not.toMatch(rawErrorLeakRe);

    const adminPage = read('pages/commander/admin/index.js');
    expect(adminPage, 'admin/index.js must lazy-load EnterpriseGroupDashboardPanel with ssr: false').toMatch(
      /const\s+EnterpriseGroupDashboardPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*EnterpriseGroupDashboardPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
    );
    expect(adminPage, 'admin/index.js must not eagerly import EnterpriseGroupDashboardPanel').not.toMatch(
      /^\s*import\s+[^;\n]*EnterpriseGroupDashboardPanel[^;\n]*from\s+['"]/m
    );
    expect(adminPage, 'admin/index.js must lazy-load AnomalyRadarPanel with ssr: false').toMatch(
      /const\s+AnomalyRadarPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*AnomalyRadarPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
    );
    expect(adminPage).toContain('Enterprise Command');
    expect(adminPage).toContain('Anomaly Radar');

    const memberPage = read('pages/commander/members/[id].js');
    expect(memberPage, 'members/[id].js must lazy-load LoyaltyWalletPassCard with ssr: false').toMatch(
      /const\s+LoyaltyWalletPassCard\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*LoyaltyWalletPassCard['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
    );
    expect(memberPage, 'members/[id].js must not eagerly import LoyaltyWalletPassCard').not.toMatch(
      /^\s*import\s+[^;\n]*LoyaltyWalletPassCard[^;\n]*from\s+['"]/m
    );
    expect(memberPage).toContain('<LoyaltyWalletPassCard');
  });
});

describe('Wave N.2 — Tamper-Evident Audit Hash Chain, Dual-Approval Thresholds, Anomaly Radar & Regulatory Audit Pack', () => {
  it('normalizeDualApprovalThresholds and requiresDualApproval enforce configurable thresholds and safe fallbacks', () => {
    expect(DEFAULT_DUAL_APPROVAL_THRESHOLDS).toEqual({
      cage_fill_usd: 1000,
      payout_usd: 5000,
      comp_award_usd: 250,
      void_adjustment_usd: 500,
      variance_tolerance_usd: 25,
    });

    const normalized = normalizeDualApprovalThresholds({
      cage_fill_usd: 2500,
      payout_usd: -50,
      comp_award_usd: 'invalid',
      void_adjustment_usd: 9999999,
      variance_tolerance_usd: 0,
    });
    expect(normalized).toEqual({
      cage_fill_usd: 2500,
      payout_usd: 5000,
      comp_award_usd: 250,
      void_adjustment_usd: 1000000,
      variance_tolerance_usd: 0,
    });

    expect(requiresDualApproval('cage_fill', 999.99).required).toBe(false);
    expect(requiresDualApproval('cage_fill', 1000).required).toBe(true);
    expect(requiresDualApproval('payout', 4999.99).required).toBe(false);
    expect(requiresDualApproval('payout', 5000).required).toBe(true);
    expect(requiresDualApproval('comp_award', 250).required).toBe(true);
    expect(requiresDualApproval('void_adjustment', 500).required).toBe(true);
    expect(requiresDualApproval('variance', -30).required).toBe(true);
    expect(requiresDualApproval('variance', -30).amountUsd).toBe(30);
    expect(requiresDualApproval('variance', 0, { variance_tolerance_usd: 0 }).required).toBe(false);
    expect(requiresDualApproval('variance', 0.01, { variance_tolerance_usd: 0 }).required).toBe(true);
  });

  it('buildAuditHashChain and verifyAuditHashChain verify intact chains and catch 1-byte tampering, deletions, and reordering with exact brokenIndex', () => {
    // Empty chain
    expect(verifyAuditHashChain([])).toEqual({
      valid: true,
      brokenIndex: -1,
      checkedCount: 0,
      headHash: 'GENESIS',
    });

    // Key-order independent canonical SHA-256 hashing
    const hA = computeAuditEntryHash({ b: 2, a: 1, nested: { y: true, x: 'ok' } }, 'GENESIS');
    const hB = computeAuditEntryHash({ nested: { x: 'ok', y: true }, a: 1, b: 2 }, 'GENESIS');
    expect(hA).toBe(hB);
    expect(hA).toMatch(/^[a-f0-9]{64}$/);

    const rawEntries = [
      { id: 'aud-1', action: 'cage_fill', actor_name: 'Alice', amount: 1500, created_at: '2026-12-02T14:00:00Z' },
      { id: 'aud-2', action: 'payout', actor_name: 'Bob', amount: 6200, created_at: '2026-12-02T14:15:00Z' },
      { id: 'aud-3', action: 'close_day', actor_name: 'Carol', amount: 0, created_at: '2026-12-02T23:55:00Z' },
    ];

    const chain = buildAuditHashChain(rawEntries);
    expect(chain.count).toBe(3);
    expect(chain.entries[0].previous_hash).toBe('GENESIS');
    expect(chain.entries[1].previous_hash).toBe(chain.entries[0].entry_hash);
    expect(chain.entries[2].previous_hash).toBe(chain.entries[1].entry_hash);
    expect(chain.head_hash).toBe(chain.entries[2].entry_hash);

    // 1. Untouched chain passes
    expect(verifyAuditHashChain(chain.entries)).toEqual({
      valid: true,
      brokenIndex: -1,
      checkedCount: 3,
      headHash: chain.head_hash,
    });

    // 2. Mutating 1 byte (amount 6200 -> 6201) fails at exact brokenIndex 1
    const tamperedByte = chain.entries.map((e, i) => (i === 1 ? { ...e, amount: 6201 } : { ...e }));
    const tamperedByteRes = verifyAuditHashChain(tamperedByte);
    expect(tamperedByteRes.valid).toBe(false);
    expect(tamperedByteRes.brokenIndex).toBe(1);

    // 3. Deleting middle entry fails at exact brokenIndex 1 (previous_hash mismatch)
    const deletedMiddle = [chain.entries[0], chain.entries[2]];
    const deletedRes = verifyAuditHashChain(deletedMiddle);
    expect(deletedRes.valid).toBe(false);
    expect(deletedRes.brokenIndex).toBe(1);

    // 4. Reordering entries fails at exact brokenIndex 0
    const reordered = [chain.entries[1], chain.entries[0], chain.entries[2]];
    const reorderedRes = verifyAuditHashChain(reordered);
    expect(reorderedRes.valid).toBe(false);
    expect(reorderedRes.brokenIndex).toBe(0);
  });

  it('detectOperationalAnomalies detects repeated voids, comp spikes, cage variances, off-hours activity, rapid adjustments, and scores clean rooms as low risk', () => {
    // Clean room -> low risk, score 0
    const clean = detectOperationalAnomalies({
      cashTransactions: [
        { id: 'tx-clean-1', type: 'buy_in', amount: 500, processed_by: 'Dana', created_at: '2026-12-02T20:00:00Z' },
        { id: 'tx-clean-2', type: 'buy_in', amount: 1500, processed_by: 'Dana', created_at: '2026-12-02T20:30:00Z' }, // 14:30 CST (in-hours)
      ],
      auditLogs: [],
      cageDrawerDiffs: [{ id: 'dc-1', variance: 10, created_at: '2026-12-02T23:00:00Z' }],
      timeClockEntries: [],
      timeZone: 'America/Chicago',
    });
    expect(clean.risk_score).toBe(0);
    expect(clean.risk_level).toBe('low');
    expect(clean.anomaly_count).toBe(0);
    expect(clean.anomalies).toEqual([]);
    expect(clean.evaluated_counts.cash_transactions).toBe(2);
    assertAllNumbersFinite(clean, 'cleanAnomalyRadar');

    // Trigger all 5 operational anomaly patterns
    const risky = detectOperationalAnomalies({
      cashTransactions: [
        // 3 voids by same staff within 24h -> repeated_voids
        { id: 'v-1', type: 'void', amount: 200, voided_by: 'Cashier Dana', voided_at: '2026-12-02T18:00:00Z', created_at: '2026-12-02T17:55:00Z' },
        { id: 'v-2', type: 'void', amount: 300, voided_by: 'Cashier Dana', voided_at: '2026-12-02T19:00:00Z', created_at: '2026-12-02T18:55:00Z' },
        { id: 'v-3', type: 'refund', amount: 150, voided_by: 'Cashier Dana', voided_at: '2026-12-02T20:00:00Z', created_at: '2026-12-02T19:55:00Z' },
        // Comp spike >= $500 single shift -> unusual_comp_spike
        { id: 'cmp-1', type: 'comp_award', amount: 650, processed_by: 'Floor Mike', created_at: '2026-12-02T21:00:00Z' },
        // Off-hours cage activity >= $1,000 at 04:30 CST (10:30 UTC in December) -> off_hours_cage_activity
        { id: 'oh-1', type: 'chip_fill', amount: 1500, processed_by: 'Night Lead', created_at: '2026-12-02T10:30:00Z' },
        // Rapid high-value manual adjustments (>= 2 events >= $2,500 within 15 min) -> rapid_high_value_adjustments
        { id: 'adj-1', type: 'manual_adjustment', amount: 3000, processed_by: 'Shift Sup', created_at: '2026-12-02T22:00:00Z' },
        { id: 'adj-2', type: 'manual_adjustment', amount: 3200, processed_by: 'Shift Sup', created_at: '2026-12-02T22:07:00Z' },
      ],
      auditLogs: [],
      cageDrawerDiffs: [
        // 2 variances exceeding $25 default tolerance -> cash_variance_pattern
        { id: 'dc-a', variance: -45, created_at: '2026-12-01T23:55:00Z', closed_by_name: 'Manager Lee' },
        { id: 'dc-b', variance: 60, created_at: '2026-12-02T23:55:00Z', closed_by_name: 'Manager Lee' },
      ],
      timeClockEntries: [],
      timeZone: 'America/Chicago',
    });

    const categories = risky.anomalies.map((a) => a.category);
    expect(categories).toContain('repeated_voids');
    expect(categories).toContain('unusual_comp_spike');
    expect(categories).toContain('cash_variance_pattern');
    expect(categories).toContain('off_hours_cage_activity');
    expect(categories).toContain('rapid_high_value_adjustments');
    expect(risky.anomaly_count).toBe(5);
    expect(risky.risk_score).toBeGreaterThanOrEqual(60);
    expect(risky.risk_score).toBeLessThanOrEqual(100);
    expect(risky.risk_level).toBe('critical');
    // Critical anomalies sorted ahead of warnings
    expect(risky.anomalies[0].severity).toBe('critical');
    assertAllNumbersFinite(risky, 'riskyAnomalyRadar');
  });

  it('enforces regulatory-audit-pack SHA-256 contract, CSV formula neutralization, and wiring across compliance, settings, close-day, and lazy dashboard', () => {
    // Formula-injection CSV escaping on regulatory-audit-pack
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(escapeCsvCell('+100')).toBe(`"'+100"`);
    expect(escapeCsvCell('-250')).toBe(`"'-250"`);
    expect(escapeCsvCell('@SUM(A1:A9)')).toBe(`"'@SUM(A1:A9)"`);

    const rawErrorLeakRe = /status\(\s*5\d\d\s*\)\.json\([^)]*(?:err|error)\.message/;

    const packApi = read('pages/api/reports/regulatory-audit-pack.js');
    expect(packApi).toMatch(/guardStaff|guardManager/);
    expect(packApi).toContain('denyCrossVenue');
    expect(packApi).toContain('applyRateLimit');
    expect(packApi).toContain('reportApiError');
    expect(packApi).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    // 2026-12-11: the chain is stored when each row is written and the
    // database verifies it; the pack no longer builds one at export time.
    expect(packApi).toContain("rpc('commander_verify_audit_chain'");
    expect(packApi).not.toContain('buildAuditHashChain(');
    expect(packApi).toContain('chain_break');
    expect(packApi).toContain('pack_checksum_sha256');
    expect(packApi).toContain('X-Audit-Pack-SHA256');
    expect(packApi).toContain('X-Audit-Chain-Head');
    expect(packApi).toContain('businessDayRange');
    expect(packApi).not.toMatch(rawErrorLeakRe);

    const anomalyApi = read('pages/api/reports/anomaly-radar.js');
    expect(anomalyApi).toContain('guardStaff');
    expect(anomalyApi).toContain('denyCrossVenue');
    expect(anomalyApi).toContain('applyRateLimit');
    expect(anomalyApi).toContain('reportApiError');
    expect(anomalyApi).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(anomalyApi).toContain('reportRangeStartISO');
    expect(anomalyApi).toMatch(/fetchVenueTimeZone|fetchVenueBusinessContext/); // 2026-12-11: zone and rollover hour
    expect(anomalyApi).not.toMatch(rawErrorLeakRe);

    const settingsApi = read('pages/api/settings.js');
    expect(settingsApi).toContain('normalizeDualApprovalThresholds');
    expect(settingsApi).toContain('dual_approval_thresholds');
    expect(settingsApi).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);

    const taxPage = read('pages/commander/reports/tax-compliance.js');
    expect(taxPage).toContain('/api/commander/reports/regulatory-audit-pack');
    expect(taxPage).toContain('Download Regulatory Audit Pack');
    expect(taxPage).toContain('pack_checksum_sha256');
    expect(taxPage).toContain('chain_head_hash');

    const settingsPage = read('pages/commander/settings.js');
    expect(read('src/components/commander/settings/SettingsSecondarySections.jsx')).toContain('Dual-Approval Thresholds');
    expect(settingsPage).toContain('cage_fill_usd');
    expect(settingsPage).toContain('payout_usd');
    expect(settingsPage).toContain('comp_award_usd');
    expect(settingsPage).toContain('void_adjustment_usd');
    expect(settingsPage).toContain('variance_tolerance_usd');
    expect(settingsPage).toContain('/api/commander/reports/regulatory-audit-pack');

    const closeDayPage = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep3BlindCount.jsx',
    ].map(read).join('\n');
    expect(closeDayPage, 'close-day.js must lazy-load AnomalyRadarPanel with ssr: false').toMatch(
      /const\s+AnomalyRadarPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*AnomalyRadarPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
    );
    expect(closeDayPage).toContain('Pre-Close Anomaly Check');
    expect(closeDayPage).toContain('<AnomalyRadarPanel');

    const dashboardPage = read('pages/commander/dashboard.js');
    expect(dashboardPage, 'dashboard.js must lazy-load AnomalyRadarPanel with ssr: false').toMatch(
      /const\s+AnomalyRadarPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*AnomalyRadarPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
    );
    expect(dashboardPage, 'dashboard.js must not eagerly import AnomalyRadarPanel').not.toMatch(
      /^\s*import\s+[^;\n]*AnomalyRadarPanel[^;\n]*from\s+['"]/m
    );
    expect(dashboardPage).toContain('Anomaly Radar');
    expect(dashboardPage).toContain('<AnomalyRadarPanel');
  });
});

describe('Wave N.3 — Offline IndexedDB Reconciliation, Player Mobile Companion, Hardware Checkup & Staff Certification Drills', () => {
  it('reconcileOfflineMutations classifies apply, conflict_server_newer, duplicate_skipped, and additive actions, and IDB helpers run safely in Node', async () => {
    expect(IDB_DB_NAME).toBe('commander_offline_v1');
    expect(IDB_STORE_NAME).toBe('mutation_queue');
    expect(ADDITIVE_OFFLINE_ACTIONS).toContain('waitlist_join');
    expect(ADDITIVE_OFFLINE_ACTIONS).toContain('chip_fill_log');

    const reconciled = reconcileOfflineMutations(
      [
        // 1. Newer than server -> apply
        {
          id: 'mut-1',
          idempotency_key: 'idem-seat-1',
          entity_key: 'seat:t1:s3',
          action_type: 'seat_update',
          client_timestamp: '2026-12-02T15:00:00Z',
        },
        // 2. Duplicate idempotency_key -> duplicate_skipped
        {
          id: 'mut-2',
          idempotency_key: 'idem-seat-1',
          entity_key: 'seat:t1:s3',
          action_type: 'seat_update',
          client_timestamp: '2026-12-02T15:01:00Z',
        },
        // 3. Mutable entity where server is newer -> conflict_server_newer
        {
          id: 'mut-3',
          idempotency_key: 'idem-table-2',
          entity_key: 'table:t2',
          action_type: 'table_status_update',
          client_timestamp: '2026-12-02T15:00:00Z',
        },
        // 4. Additive action even if server timestamp is newer -> apply
        {
          id: 'mut-4',
          idempotency_key: 'idem-wl-join',
          entity_key: 'waitlist:1_3_nlh',
          action_type: 'waitlist_join',
          client_timestamp: '2026-12-02T15:00:00Z',
        },
      ],
      {
        'seat:t1:s3': { server_updated_at: '2026-12-02T14:55:00Z', seat_status: 'open' },
        'table:t2': { server_updated_at: '2026-12-02T15:05:00Z', table_status: 'closed' },
        'waitlist:1_3_nlh': { server_updated_at: '2026-12-02T15:05:00Z' },
      }
    );

    expect(reconciled.summary).toEqual({
      total: 4,
      applyCount: 2,
      conflictCount: 1,
      duplicateCount: 1,
    });
    expect(reconciled.toApply.map((m) => m.id)).toEqual(['mut-1', 'mut-4']);
    expect(reconciled.duplicatesSkipped.map((d) => d.id)).toEqual(['mut-2']);
    expect(reconciled.duplicatesSkipped[0].status).toBe('duplicate_skipped');
    expect(reconciled.conflicts).toHaveLength(1);
    expect(reconciled.conflicts[0].id).toBe('mut-3');
    expect(reconciled.conflicts[0].status).toBe('conflict_server_newer');
    expect(reconciled.conflicts[0].conflict.delta_ms).toBe(5 * 60 * 1000);
    expect(reconciled.conflicts[0].conflict.reason).toContain('Server State Is Newer');

    // SSR / Node-safe IndexedDB helpers (no window / indexedDB in Vitest Node env)
    clearOfflineQueue();
    const enqueued = await enqueueIdbMutation({
      id: 'node-test-mut-1',
      url: '/api/commander/waitlist',
      method: 'POST',
      action_type: 'waitlist_join',
      body: { player_name: 'Test Player' },
    });
    expect(enqueued).not.toBeNull();
    expect(enqueued.id).toBe('node-test-mut-1');

    const listed = await listIdbMutations();
    expect(listed.some((m) => m.id === 'node-test-mut-1')).toBe(true);

    const stats = await getOfflineQueueStats();
    expect(stats.dbName).toBe(IDB_DB_NAME);
    expect(stats.storeName).toBe(IDB_STORE_NAME);
    expect(stats.idbCount).toBeGreaterThanOrEqual(1);

    const removed = await removeIdbMutation('node-test-mut-1');
    expect(removed).toEqual({ removed: true, id: 'node-test-mut-1' });
    clearOfflineQueue();
  });

  it('CERTIFICATION_DRILLS defines 4 drills and evaluateCertificationDrill scores 0%, partial, full, and unknown drills accurately', () => {
    expect(CERTIFICATION_DRILLS).toHaveLength(4);
    expect(CERTIFICATION_DRILLS.map((d) => d.id)).toEqual([
      'drill_waitlist_rush',
      'drill_cage_close',
      'drill_tournament_bubble',
      'drill_high_hand_tv',
    ]);
    expect(CERTIFICATION_DRILLS.every((d) => Array.isArray(d.steps) && d.steps.length >= 4)).toBe(true);

    // 0% complete
    const zero = evaluateCertificationDrill('drill_waitlist_rush', []);
    expect(zero.drillId).toBe('drill_waitlist_rush');
    expect(zero.completedCount).toBe(0);
    expect(zero.totalSteps).toBe(5);
    expect(zero.percentComplete).toBe(0);
    expect(zero.passed).toBe(false);
    expect(zero.missingSteps).toHaveLength(5);

    // Partial (with duplicate and invalid step IDs ignored)
    const partial = evaluateCertificationDrill('drill_waitlist_rush', [
      'add_walk_in',
      'text_call_in',
      'add_walk_in',
      'bogus_step_id',
    ]);
    expect(partial.completedCount).toBe(2);
    expect(partial.totalSteps).toBe(5);
    expect(partial.percentComplete).toBe(40);
    expect(partial.passed).toBe(false);
    expect(partial.missingSteps).toHaveLength(3);

    // 100% certified
    const highHandSteps = CERTIFICATION_DRILLS.find((d) => d.id === 'drill_high_hand_tv').steps.map((s) => s.id);
    const passed = evaluateCertificationDrill('drill_high_hand_tv', highHandSteps);
    expect(passed.completedCount).toBe(4);
    expect(passed.totalSteps).toBe(4);
    expect(passed.percentComplete).toBe(100);
    expect(passed.passed).toBe(true);
    expect(passed.missingSteps).toEqual([]);

    // Unknown drill
    const unknown = evaluateCertificationDrill('drill_nonexistent', ['step_a']);
    expect(unknown.passed).toBe(false);
    expect(unknown.totalSteps).toBe(0);
    expect(unknown.percentComplete).toBe(0);
  });

  it('HARDWARE_CHECKUP_STEPS defines 5 checks and evaluateHardwareCheckup scores ready, degraded, and action_required states deterministically', () => {
    expect(HARDWARE_CHECKUP_STEPS).toHaveLength(5);
    expect(HARDWARE_CHECKUP_STEPS.map((s) => s.id)).toEqual([
      'network_realtime',
      'display_tv_sync',
      'thermal_printer',
      'barcode_nfc_scanner',
      'offline_idb_storage',
    ]);
    const totalWeight = HARDWARE_CHECKUP_STEPS.reduce((sum, s) => sum + s.weight, 0);
    expect(totalWeight).toBe(100);

    expect(classifyNetworkLatency(120, true)).toBe('pass');
    expect(classifyNetworkLatency(299, true)).toBe('pass');
    expect(classifyNetworkLatency(300, true)).toBe('warn');
    expect(classifyNetworkLatency(799, true)).toBe('warn');
    expect(classifyNetworkLatency(800, true)).toBe('fail');
    expect(classifyNetworkLatency(50, false)).toBe('fail');
    expect(classifyNetworkLatency(Number.NaN, true)).toBe('fail');

    // Explicit verified results can pass; browser capability alone cannot.
    const ready = evaluateHardwareCheckup({
      network_realtime: { ok: true, latencyMs: 85 },
      display_tv_sync: { totalDisplays: 4, onlineCount: 4, offlineCount: 0, realtimeStatus: 'healthy' },
      thermal_printer: { connected: true, webUsb: true, webSerial: false, browserPrint: true },
      barcode_nfc_scanner: { status: 'pass', detail: 'Successful Scan Verified In Fixture' },
      offline_idb_storage: { status: 'pass', detail: 'Persistent Write Verified In Fixture' },
    });
    expect(ready.readinessScore).toBe(100);
    expect(ready.status).toBe('ready');
    expect(ready.passedCount).toBe(5);
    expect(ready.warnCount).toBe(0);
    expect(ready.failedCount).toBe(0);
    expect(ready.totalCount).toBe(5);
    expect(ready.items.every((i) => i.remediation === null)).toBe(true);
    assertAllNumbersFinite(ready, 'hardwareReady');

    // 4 pass + 1 warn -> degraded with remediation only on warned item
    const degraded = evaluateHardwareCheckup({
      network_realtime: { ok: true, latencyMs: 110 },
      display_tv_sync: { totalDisplays: 2, onlineCount: 2, offlineCount: 0, realtimeStatus: 'healthy' },
      thermal_printer: { webUsb: false, webSerial: false, browserPrint: true }, // warn (weight 20 -> 10)
      barcode_nfc_scanner: { status: 'pass', detail: 'Successful Scan Verified In Fixture' },
      offline_idb_storage: { status: 'pass', detail: 'Persistent Write Verified In Fixture' },
    });
    expect(degraded.readinessScore).toBe(90);
    expect(degraded.status).toBe('degraded');
    expect(degraded.passedCount).toBe(4);
    expect(degraded.warnCount).toBe(1);
    expect(degraded.failedCount).toBe(0);
    const printerItem = degraded.items.find((i) => i.id === 'thermal_printer');
    expect(printerItem.status).toBe('warn');
    expect(printerItem.remediation).toBeTruthy();
    assertAllNumbersFinite(degraded, 'hardwareDegraded');

    // Any failure -> action_required
    const failed = evaluateHardwareCheckup({
      network_realtime: { ok: false, latencyMs: 1200 },
      display_tv_sync: { totalDisplays: 2, onlineCount: 2, offlineCount: 0 },
      thermal_printer: { webUsb: true },
      barcode_nfc_scanner: { webNfc: true },
      offline_idb_storage: { idbAvailable: true },
    });
    expect(failed.readinessScore).toBe(48);
    expect(failed.status).toBe('action_required');
    expect(failed.failedCount).toBe(1);
    expect(failed.items.find((i) => i.id === 'network_realtime').remediation).toBeTruthy();
    assertAllNumbersFinite(failed, 'hardwareFailed');
  });

  it('wires Player Companion actions, Staff Certification Drills, and 5-Min Hardware Checkup into their target pages', () => {
    const statusPage = read('pages/commander/waitlist/status/[id].js');
    expect(statusPage).toContain('On My Way');
    expect(statusPage).toContain('Pass / Stay On List');
    expect(statusPage).toContain('My Live Stack');
    expect(statusPage).toContain('Digital Membership Pass');
    // Public player page must never import staff commanderFetch
    expect(statusPage).not.toMatch(/import\s+[^;\n]*commanderFetch/);

    const onboardingPage = read('pages/commander/onboarding.js');
    expect(onboardingPage).toContain('CERTIFICATION_DRILLS');
    expect(onboardingPage).toContain('evaluateCertificationDrill');
    expect(onboardingPage).toContain('setSandboxMode');
    expect(onboardingPage).toContain('Guided Staff Certification Drills');
    expect(onboardingPage).toContain('Certified');

    const sysInfoPage = read('pages/commander/system-info.js');
    expect(sysInfoPage).toContain("import('../../src/components/commander/system/SystemInfoDetails')");
    expect(sysInfoPage).toContain('<SystemInfoDetails');
    const sysInfoDetails = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysInfoDetails).toMatch(/SystemDiagnosticsPanels\s*=\s*dynamic\([\s\S]*?\.\/SystemDiagnosticsPanels['"][\s\S]*?ssr:\s*false/);
    expect(sysInfoDetails).toContain('<SystemDiagnosticsPanels');
    const sysDiagPanel = read('src/components/commander/system/SystemDiagnosticsPanels.jsx');
    expect(sysDiagPanel).toContain('HARDWARE_CHECKUP_STEPS');
    expect(sysDiagPanel).toContain('evaluateHardwareCheckup');
    expect(sysDiagPanel).toContain('getOfflineQueueStats');
    expect(sysDiagPanel).toContain('getOfflineQueueStats({ readOnly: true })');
    expect(sysDiagPanel).toContain('5-Minute Room Hardware Checkup');
    expect(sysDiagPanel).toContain('/api/commander/health');
    expect(sysDiagPanel).toContain('Readiness Score');
  });
});

describe('Wave N.4 — Global #SMARTERDESIGN Palette, Zero-Emoji, Zero-Native-Dialog, Desk-Customization & Timezone Hygiene', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' +
      [
        'F59E0B',
        'F97316',
        'A855F7',
        'D97706',
        'EAB308',
        '1877F2',
        'B0B3B8',
        '3A3B3C',
        '242526',
        '18191A',
        '8B5CF6',
        'EC4899',
        '6366F1',
        'FBBF24',
        'FFD700',
        'D4AF37',
        '00FF00',
      ].join('|') +
      ')\\b',
    'gi'
  );
  const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;
  const BARE_UTC_BOUND_RE = /T00:00:00|T23:59:59|toISOString\(\)\.split\(\s*['"]T['"]\s*\)\[0\]/g;

  it('all 21 Wave N files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of WAVE_N_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 21 Wave N files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of WAVE_N_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${[...new Set(em)].join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });

  it('Wave N UI pages/components contain ZERO desk_customization references and Wave N API routes contain ZERO bare UTC date bounds', () => {
    const deskHits = [];
    for (const file of WAVE_N_UI_FILES) {
      if (read(file).includes('desk_customization')) {
        deskHits.push(file);
      }
    }
    expect(deskHits).toEqual([]);

    const utcHits = [];
    for (const file of WAVE_N_API_FILES) {
      const m = read(file).match(BARE_UTC_BOUND_RE);
      if (m) utcHits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(utcHits).toEqual([]);
  });
});
