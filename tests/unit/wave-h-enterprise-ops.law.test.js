/**
 * Wave H — Enterprise Poker Room Operations Law & Unit Test Suite (2026-12-02)
 *
 * Verifies every Wave H deliverable and pins permanent zero-regression laws:
 *  1. Open Room Morning Pre-Flight Wizard (`evaluateOpenReadiness`, `pages/api/open-day.js`, lazy wiring)
 *  2. Dealer Toke Pool & ADP / Gusto Payroll Export (`calculateTokeDistribution`, `buildPayrollCsv`,
 *     CSV formula-injection neutralization, `pages/api/dealers/toke-pool.js`, lazy wiring)
 *  3. Searchable 2024/2026 Poker TDA Rulebook & Citation (`TDA_RULES`, `searchTdaRules`,
 *     `formatRuleCitation`, Cmd+K + Floor Calls + Incidents wiring)
 *  4. Staff And Floor SLA Scorecards (`computeStaffSlaScorecards`, `gradeSlaSeconds`,
 *     `computeStaffSlaSummary`, `pages/api/reports/staff-sla.js`, `staff-activity.js` wiring)
 *  5. Sister-Venue Operator Coalition Alerts (`sanitizeCoalitionSummary`,
 *     `pages/api/responsible-gaming/coalition-alerts.js`, `responsible-gaming.js` wiring)
 *  6. Cross-Device Cashier Customer Display Mirror (Supabase Realtime broadcast + cleanup)
 *  7. Global Wave H #SMARTERDESIGN, apiShape, zero-emoji, zero-native-dialog, and API security laws
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { evaluateOpenReadiness } from '../../src/components/commander/ops/OpenRoomWizardModal.jsx';
import {
  calculateTokeDistribution,
  buildPayrollCsv,
  escapePayrollCsvCell,
} from '../../pages/api/dealers/toke-pool.js';
import {
  TDA_RULES,
  TDA_RULE_CATEGORIES,
  searchTdaRules,
  formatRuleCitation,
} from '../../src/lib/commander/tdaRules.js';
import {
  computeStaffSlaScorecards,
  gradeSlaSeconds,
  computeStaffSlaSummary,
} from '../../pages/api/reports/staff-sla.js';
import {
  VALID_COALITION_CATEGORIES,
  VALID_COALITION_SEVERITIES,
  normalizeCategory,
  normalizeSeverity,
  sanitizeCoalitionSummary,
} from '../../pages/api/responsible-gaming/coalition-alerts.js';
import { CASHIER_WINDOWS } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_H_API_FILES = [
  'pages/api/open-day.js',
  'pages/api/dealers/toke-pool.js',
  'pages/api/reports/staff-sla.js',
  'pages/api/responsible-gaming/coalition-alerts.js',
];

const WAVE_H_NEW_UI_FILES = [
  'src/components/commander/ops/OpenRoomWizardModal.jsx',
  'src/components/commander/dealers/TokePoolModal.jsx',
  'src/lib/commander/tdaRules.js',
  'src/components/commander/ops/RulebookLookupModal.jsx',
];

const WAVE_H_MODIFIED_UI_FILES = [
  'pages/commander/dashboard.js',
  'pages/commander/room-presets.js',
  'pages/commander/dealers.js',
  'pages/commander/time-clock.js',
  'src/components/commander/shared/CommanderPowerHost.jsx',
  'pages/commander/floor-calls.js',
  'pages/commander/incidents.js',
  'pages/commander/reports/staff-activity.js',
  'pages/commander/responsible-gaming.js',
  'pages/commander/displays/cashier-customer.js',
  ...CASHIER_WINDOWS.page,
];

const ALL_WAVE_H_FILES = [
  ...WAVE_H_API_FILES,
  ...WAVE_H_NEW_UI_FILES,
  ...WAVE_H_MODIFIED_UI_FILES,
];

describe('Wave H.1 — Open Room Morning Pre-Flight Wizard', () => {
  it('evaluateOpenReadiness reports incomplete state and all missing steps when empty or invalid', () => {
    const empty = evaluateOpenReadiness({});
    expect(empty.ready).toBe(false);
    expect(empty.completed).toBe(0);
    expect(empty.total).toBe(4);
    expect(empty.percent).toBe(0);
    expect(empty.presetSelected).toBe(false);
    expect(empty.missing).toEqual([
      'Opening Cage Bank',
      'Fleet Health Check',
      'Promo And Jackpot Snapshot',
      'Staff Clock-In Check',
    ]);

    const negativeBank = evaluateOpenReadiness({
      opening_bank: -250,
      verified_devices: true,
      verified_promos: true,
      verified_staff: true,
    });
    expect(negativeBank.ready).toBe(false);
    expect(negativeBank.steps.bank).toBe(false);
    expect(negativeBank.completed).toBe(3);
    expect(negativeBank.percent).toBe(75);
    expect(negativeBank.missing).toEqual(['Opening Cage Bank']);
  });

  it('evaluateOpenReadiness accepts zero or positive opening bank and snake_case / camelCase keys', () => {
    const zeroBankReady = evaluateOpenReadiness({
      opening_bank: 0,
      preset_id: null,
      verified_devices: true,
      verified_promos: true,
      verified_staff: true,
    });
    expect(zeroBankReady.ready).toBe(true);
    expect(zeroBankReady.completed).toBe(4);
    expect(zeroBankReady.percent).toBe(100);
    expect(zeroBankReady.missing).toEqual([]);
    expect(zeroBankReady.presetSelected).toBe(false);

    const camelReady = evaluateOpenReadiness({
      openingBank: '50000',
      presetId: 'preset-friday-night',
      verifiedDevices: true,
      verifiedPromos: true,
      verifiedStaff: true,
    });
    expect(camelReady.ready).toBe(true);
    expect(camelReady.presetSelected).toBe(true);
    expect(camelReady.steps).toEqual({
      bank: true,
      preset: true,
      devices: true,
      promos: true,
      staff: true,
    });
  });

  it('pages/api/open-day.js enforces staff auth, role check, venue scope, rate limit, audit logging, and no-store cache', () => {
    const src = read('pages/api/open-day.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('guardStaff(req, res)');
    expect(src).toContain('guardWriteStaff(req, res)');
    expect(src).toContain('denyCrossVenue(res, staff');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.write)');
    expect(src).toContain('reportApiError(err, req)');
    expect(src).toContain('logAction(');
    expect(src).toContain("from '../../src/lib/supabaseServerClient'");
    expect(src).toContain('OPEN_ROOM_ROLES');
  });

  it('dashboard.js and room-presets.js lazy-load OpenRoomWizardModal via next/dynamic({ ssr: false })', () => {
    for (const file of ['pages/commander/dashboard.js', 'pages/commander/room-presets.js']) {
      const src = read(file);
      expect(src, `${file} must dynamically import OpenRoomWizardModal`).toMatch(
        /const OpenRoomWizardModal = dynamic\(\s*\(\) => import\(['"][^'"]*OpenRoomWizardModal['"]\),\s*\{\s*ssr:\s*false\s*\}/
      );
      expect(src, `${file} must render OpenRoomWizardModal`).toContain('<OpenRoomWizardModal');
    }
  });
});

describe('Wave H.2 — Dealer Toke Pool & ADP / Gusto Payroll Export', () => {
  it('calculateTokeDistribution reconciles penny remainders so sum === exact total pool', () => {
    const dealers = [
      { dealer_id: 'd1', dealer_name: 'Alice Dealer', cash_downs: 7, tournament_downs: 3, hours_worked: 8 },
      { dealer_id: 'd2', dealer_name: 'Bob Dealer', cash_downs: 5, tournament_downs: 2, hours_worked: 6 },
      { dealer_id: 'd3', dealer_name: 'Cara Dealer', cash_downs: 3, tournament_downs: 1, hours_worked: 4 },
    ];
    const result = calculateTokeDistribution({
      dealers,
      cashTokePool: 1000.01,
      tournamentStaffPool: 333.33,
    });

    const cashCentsSum = result.rows.reduce((sum, r) => sum + r.cash_share_cents, 0);
    const tournCentsSum = result.rows.reduce((sum, r) => sum + r.tournament_share_cents, 0);
    const totalCentsSum = result.rows.reduce((sum, r) => sum + r.total_payout_cents, 0);
    const dollarSumCents = Math.round(result.rows.reduce((sum, r) => sum + r.total_payout, 0) * 100);

    expect(cashCentsSum).toBe(100001);
    expect(tournCentsSum).toBe(33333);
    expect(totalCentsSum).toBe(133334);
    expect(dollarSumCents).toBe(133334);
    expect(result.summary.total_pool_cents).toBe(133334);
    expect(result.summary.distributed_total_cents).toBe(result.summary.total_pool_cents);
    expect(result.summary.reconciled).toBe(true);
    expect(result.rows[0].total_payout_cents).toBeGreaterThan(result.rows[1].total_payout_cents);
    expect(result.rows[1].total_payout_cents).toBeGreaterThan(result.rows[2].total_payout_cents);
  });

  it('calculateTokeDistribution reconciles equal 3-way split of $100.00 and handles zero-pool edge cases', () => {
    const equalSplit = calculateTokeDistribution({
      dealers: [
        { id: '1', name: 'One', cash_downs: 1 },
        { id: '2', name: 'Two', cash_downs: 1 },
        { id: '3', name: 'Three', cash_downs: 1 },
      ],
      cashTokePool: 100,
      tournamentStaffPool: 0,
    });
    expect(equalSplit.rows.reduce((s, r) => s + r.cash_share_cents, 0)).toBe(10000);
    expect(equalSplit.summary.reconciled).toBe(true);

    const empty = calculateTokeDistribution({ dealers: [], cashTokePool: 0, tournamentStaffPool: 0 });
    expect(empty.rows).toEqual([]);
    expect(empty.summary.distributed_total_cents).toBe(0);
    expect(empty.summary.reconciled).toBe(true);
  });

  it('buildPayrollCsv outputs valid ADP and Gusto CSV formats and neutralizes CSV formula injection (=, +, -, @)', () => {
    expect(escapePayrollCsvCell('=cmd|\'/C calc\'!A0')).toBe('"\'=cmd|\'/C calc\'!A0"');
    expect(escapePayrollCsvCell('+123')).toBe('"\'+123"');
    expect(escapePayrollCsvCell('-456')).toBe('"\'-456"');
    expect(escapePayrollCsvCell('@sum(A1:A5)')).toBe('"\'@sum(A1:A5)"');
    expect(escapePayrollCsvCell('\tmalicious')).toBe('"\'\tmalicious"');

    const maliciousRows = [
      {
        dealer_id: 'd-eq',
        employee_id: '+123',
        dealer_name: '=cmd LastName',
        regular_hours: 8,
        overtime_hours: 1.5,
        cash_downs: 10,
        tournament_downs: 2,
        total_downs: 12,
        cash_share: 245.5,
        tournament_share: 54.5,
        total_payout: 300,
      },
      {
        dealer_id: 'd-at',
        employee_id: '-456',
        dealer_name: '@sum(A1:A9) Dealer',
        regular_hours: 6,
        overtime_hours: 0,
        cash_downs: 6,
        tournament_downs: 0,
        total_downs: 6,
        cash_share: 150,
        tournament_share: 0,
        total_payout: 150,
      },
    ];

    const adpCsv = buildPayrollCsv(maliciousRows, 'adp', '2026-12-02');
    const adpLines = adpCsv.split('\n');
    expect(adpLines).toHaveLength(3);
    expect(adpLines[0]).toContain('Co Code,Batch ID,File #,Employee Name,Pay Period');
    expect(adpLines[0]).toContain('Cash Toke Earnings,Tournament Staff Earnings,Total Toke Earnings');
    expect(adpCsv).toContain('"\'=cmd LastName"');
    expect(adpCsv).toContain('"\'+123"');
    expect(adpCsv).toContain('"\'-456"');
    expect(adpCsv).toContain('"\'@sum(A1:A9) Dealer"');
    expect(adpCsv).not.toMatch(/(?:^|,)=cmd/);
    expect(adpCsv).not.toMatch(/(?:^|,)\+123/);
    expect(adpCsv).not.toMatch(/(?:^|,)-456/);
    expect(adpCsv).not.toMatch(/(?:^|,)@sum/);

    const gustoCsv = buildPayrollCsv(maliciousRows, 'gusto', '2026-12-02');
    const gustoLines = gustoCsv.split('\n');
    expect(gustoLines).toHaveLength(3);
    expect(gustoLines[0]).toBe(
      'first_name,last_name,employee_id,pay_period,regular_hours,overtime_hours,cash_tips,tournament_bonus,total_toke_payout,total_downs'
    );
    expect(gustoLines[1]).toContain('"\'=cmd",LastName,"\'+123",2026-12-02,8.00,1.50,245.50,54.50,300.00,12');
    expect(gustoLines[2]).toContain('"\'@sum(A1:A9)",Dealer,"\'-456",2026-12-02,6.00,0.00,150.00,0.00,150.00,6');
  });

  it('pages/api/dealers/toke-pool.js enforces staff auth, venue scope, rate limit, audit log, and no-store cache', () => {
    const src = read('pages/api/dealers/toke-pool.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('guardStaff(req, res)');
    expect(src).toContain('guardWriteStaff(req, res)');
    expect(src).toContain('denyCrossVenue(res, staff');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.write)');
    expect(src).toContain('reportApiError(err, req)');
    expect(src).toContain('logAction(');
    expect(src).toContain("from '../../../src/lib/supabaseServerClient'");
  });

  it('dealers.js and time-clock.js lazy-load TokePoolModal via next/dynamic({ ssr: false })', () => {
    for (const file of ['pages/commander/dealers.js', 'pages/commander/time-clock.js']) {
      const src = read(file);
      expect(src, `${file} must dynamically import TokePoolModal`).toMatch(
        /const TokePoolModal = dynamic\(\s*\(\) => import\(['"][^'"]*TokePoolModal['"]\),\s*\{\s*ssr:\s*false\s*\}/
      );
      expect(src, `${file} must render TokePoolModal`).toContain('<TokePoolModal');
      expect(src, `${file} must expose Toke Pool trigger`).toContain('Toke Pool');
    }
  });
});

describe('Wave H.3 — Searchable 2024/2026 Poker TDA Rulebook & Ruling Citation', () => {
  it('TDA_RULES contains at least 30 well-formed rules spanning all defined categories', () => {
    expect(TDA_RULES.length).toBeGreaterThanOrEqual(30);
    expect(TDA_RULE_CATEGORIES).toContain('All');
    expect(TDA_RULE_CATEGORIES).toContain('Color-Up And Chips');
    for (const rule of TDA_RULES) {
      expect(rule.id).toBeTruthy();
      expect(rule.number).toBeTruthy();
      expect(rule.title).toBeTruthy();
      expect(rule.summary.length).toBeGreaterThan(20);
      expect(rule.rulingGuidance.length).toBeGreaterThan(20);
      expect(TDA_RULE_CATEGORIES).toContain(rule.category);
    }
  });

  it('searchTdaRules finds Rule 27 for "color up" and formats citations cleanly', () => {
    const colorUpHits = searchTdaRules('color up');
    expect(colorUpHits.length).toBeGreaterThan(0);
    const rule27 = colorUpHits.find((r) => r.number === '27');
    expect(rule27).toBeDefined();
    expect(colorUpHits[0].number).toBe('27');
    expect(formatRuleCitation(rule27)).toBe('[TDA Rule 27 — Odd Chip Color-Up Race]');

    const houseHits = searchTdaRules('going south');
    const ruleC4 = houseHits.find((r) => r.number === 'C4');
    expect(ruleC4).toBeDefined();
    expect(formatRuleCitation(ruleC4)).toBe('[House Rule C4 — Table Stakes And Going South]');

    const categoryFiltered = searchTdaRules('', 'Color-Up And Chips');
    expect(categoryFiltered.length).toBeGreaterThanOrEqual(2);
    expect(categoryFiltered.every((r) => r.category === 'Color-Up And Chips')).toBe(true);
    expect(formatRuleCitation(null)).toBe('');
  });

  it('CommanderPowerHost.jsx, floor-calls.js, and incidents.js lazy-load RulebookLookupModal and wire citations', () => {
    const hostSrc = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(hostSrc).toMatch(
      /const RulebookLookupModal = dynamic\(\s*\(\) => import\(['"][^'"]*RulebookLookupModal['"]\),\s*\{\s*ssr:\s*false\s*\}/
    );
    expect(hostSrc).toContain('searchTdaRules');
    expect(hostSrc).toContain('formatRuleCitation');
    expect(hostSrc).toContain('<RulebookLookupModal');

    for (const file of ['pages/commander/floor-calls.js', 'pages/commander/incidents.js']) {
      const src = read(file);
      expect(src, `${file} must dynamically import RulebookLookupModal`).toMatch(
        /const RulebookLookupModal = dynamic\(\s*\(\) => import\(['"][^'"]*RulebookLookupModal['"]\),\s*\{\s*ssr:\s*false\s*\}/
      );
      expect(src, `${file} must render RulebookLookupModal`).toContain('<RulebookLookupModal');
      expect(src, `${file} must expose TDA Rulebook button`).toContain('TDA Rulebook');
      expect(src, `${file} must expose Cite TDA Rule action`).toContain('Cite TDA Rule');
    }
  });
});

describe('Wave H.4 — Staff And Floor SLA Scorecards', () => {
  it('gradeSlaSeconds enforces A <= 60s, B <= 120s, C <= 240s, D > 240s, and N/A for missing/invalid', () => {
    expect(gradeSlaSeconds(0)).toBe('A');
    expect(gradeSlaSeconds(60)).toBe('A');
    expect(gradeSlaSeconds(60.1)).toBe('B');
    expect(gradeSlaSeconds(120)).toBe('B');
    expect(gradeSlaSeconds(121)).toBe('C');
    expect(gradeSlaSeconds(240)).toBe('C');
    expect(gradeSlaSeconds(241)).toBe('D');
    expect(gradeSlaSeconds(null)).toBe('N/A');
    expect(gradeSlaSeconds(undefined)).toBe('N/A');
    expect(gradeSlaSeconds(-10)).toBe('N/A');
  });

  it('computeStaffSlaScorecards grades A/B/C/D accurately and computes downs, punctuality, cage accuracy, and summary', () => {
    const scorecards = computeStaffSlaScorecards({
      staff: [
        { id: 's-a', display_name: 'Alpha Floor', role: 'floor' },
        { id: 's-b', display_name: 'Bravo Floor', role: 'floor' },
        { id: 's-c', display_name: 'Charlie Floor', role: 'manager' },
        { id: 's-d', display_name: 'Delta Floor', role: 'cashier' },
        { id: 's-na', display_name: 'Echo Dealer', role: 'dealer' },
      ],
      floorCalls: [
        { responded_by: 's-a', created_at: '2026-12-02T10:00:00Z', responded_at: '2026-12-02T10:00:45Z' },
        { responded_by: 's-b', created_at: '2026-12-02T10:00:00Z', responded_at: '2026-12-02T10:01:40Z' },
        { responded_by: 's-c', response_sec: 180 },
        { responded_by: 's-d', response_sec: 320 },
      ],
      rotations: [
        { dealer_id: 's-na', downs_count: 14 },
        { dealer_id: 's-a' },
      ],
      timeEntries: [
        { staff_id: 's-a', on_time: true },
        { staff_id: 's-a', on_time: false },
        { staff_id: 's-d', late_minutes: 0 },
      ],
      cashierTxns: [
        { processed_by: 's-d', type: 'buyin', status: 'completed' },
        { processed_by: 's-d', type: 'buyin', status: 'completed' },
        { processed_by: 's-d', type: 'buyin', status: 'completed' },
        { processed_by: 's-d', type: 'buyin', status: 'voided', voided_at: '2026-12-02T11:00:00Z' },
      ],
    });

    expect(scorecards.map((s) => s.sla_grade)).toEqual(['A', 'B', 'C', 'D', 'N/A']);

    const byId = Object.fromEntries(scorecards.map((s) => [s.staff_id, s]));
    expect(byId['s-a'].avg_floor_call_sla_sec).toBe(45);
    expect(byId['s-a'].downs_dealt).toBe(1);
    expect(byId['s-a'].shifts_worked).toBe(2);
    expect(byId['s-a'].punctuality_pct).toBe(50);

    expect(byId['s-b'].avg_floor_call_sla_sec).toBe(100);
    expect(byId['s-c'].avg_floor_call_sla_sec).toBe(180);
    expect(byId['s-d'].avg_floor_call_sla_sec).toBe(320);
    expect(byId['s-d'].cage_accuracy_pct).toBe(75);
    expect(byId['s-na'].downs_dealt).toBe(14);
    expect(byId['s-na'].avg_floor_call_sla_sec).toBeNull();

    const summary = computeStaffSlaSummary(scorecards);
    expect(summary.total_staff).toBe(5);
    expect(summary.graded_staff).toBe(4);
    expect(summary.grade_counts).toEqual({ A: 1, B: 1, C: 1, D: 1 });
    expect(summary.total_downs_dealt).toBe(15);
    expect(summary.avg_floor_call_sla_sec).toBe(161.3);
    expect(summary.venue_sla_grade).toBe('C');
  });

  it('pages/api/reports/staff-sla.js enforces staff auth, venue scope, rate limit, and no-store cache', () => {
    const src = read('pages/api/reports/staff-sla.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toMatch(/guard(?:Staff|Manager)\(req, res\)/);
    expect(src).toContain('denyCrossVenue(res, staffSession');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(src).toContain('reportApiError(err, req)');
    expect(src).toContain("from '../../../src/lib/supabaseServerClient'");
  });

  it('pages/commander/reports/staff-activity.js wires /api/commander/reports/staff-sla via commanderFetch and apiShape', () => {
    const src = read('pages/commander/reports/staff-activity.js');
    expect(src).toContain('/api/commander/reports/staff-sla');
    expect(src).toContain('commanderFetch');
    expect(src).toContain('Staff And Floor SLA Scorecards');
    expect(src).toContain('SLA Grade');
    expect(src).toContain('asArray(payload.scorecards)');
    expect(src).toContain('asObject(payload.summary)');
  });
});

describe('Wave H.5 — Sister-Venue Operator Coalition Alerts', () => {
  it('sanitizeCoalitionSummary strips raw PII (emails, phone numbers, SSNs, long numeric IDs) and validates enums', () => {
    const raw = 'Trespass alert: suspect emailed bad@actor.io, called (512) 555-0199, SSN 123-45-6789, ID 987654321.';
    const clean = sanitizeCoalitionSummary(raw);
    expect(clean).not.toContain('bad@actor.io');
    expect(clean).not.toContain('555-0199');
    expect(clean).not.toContain('123-45-6789');
    expect(clean).not.toContain('987654321');
    expect(clean).toContain('[Redacted Email]');
    expect(clean).toContain('[Redacted Phone]');
    expect(clean).toContain('[Redacted ID]');
    expect(clean).toContain('[Redacted Number]');

    expect(VALID_COALITION_CATEGORIES).toEqual([
      'trespass',
      'angle_shooting',
      'counterfeit_chips',
      'collusion',
      'other',
    ]);
    expect(VALID_COALITION_SEVERITIES).toEqual(['low', 'medium', 'high', 'critical']);
    expect(normalizeCategory('Angle Shooting')).toBe('angle_shooting');
    expect(normalizeCategory('unknown_cat')).toBe('');
    expect(normalizeSeverity('HIGH')).toBe('high');
    expect(normalizeSeverity('extreme')).toBe('');
  });

  it('pages/api/responsible-gaming/coalition-alerts.js enforces auth, venue scope, opt-in isolation, and immutable audit logging', () => {
    const src = read('pages/api/responsible-gaming/coalition-alerts.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('guardStaff(req, res)');
    expect(src).toContain('guardWriteStaff(req, res)');
    expect(src).toContain('denyCrossVenue(res, staff');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(src).toContain('applyRateLimit(req, res, LIMITS.write)');
    expect(src).toContain('reportApiError(err, req)');
    expect(src).toContain("from('commander_audit_logs').insert");
    expect(src).toContain('coalition_opt_in_enabled');
    expect(src).toContain('coalition_alert_broadcast');
    expect(src).toContain('operator_group_id');
  });

  it('pages/commander/responsible-gaming.js wires Sister-Venue Coalition Alerts UI and actions', () => {
    const src = read('pages/commander/responsible-gaming.js');
    expect(src).toContain('/api/commander/responsible-gaming/coalition-alerts');
    expect(src).toContain('Sister-Venue Coalition Alerts');
    expect(src).toContain("action: 'toggle_opt_in'");
    expect(src).toContain("action: 'broadcast_alert'");
    expect(src).toContain('Broadcast Coalition Alert');
  });
});

describe('Wave H.6 — Cross-Device Cashier Customer Display Mirror', () => {
  it('pages/commander/displays/cashier-customer.js preserves BroadcastChannel + localStorage and subscribes/cleans up Supabase Realtime', () => {
    const src = read('pages/commander/displays/cashier-customer.js');
    expect(src).toContain('commander_cashier_customer_display');
    expect(src).toContain('cashierSnapshotKey(resolvedVenueId)');
    expect(read('src/lib/commander/cashierMirror.js')).toContain('commander_cashier_customer_snapshot:');
    expect(src).toContain('commander-cashier-mirror-');
    expect(src).toContain("CASHIER_MIRROR_EVENT = 'cashier_snapshot'");
    expect(src).toContain(".on('broadcast', { event: CASHIER_MIRROR_EVENT }");
    expect(src).toContain('.subscribe(');
    expect(src).toContain('supabase.removeChannel(rtChannel)');
    expect(src).toContain('Cross-Device Live');
    expect(src).toContain('Local Mirror');
  });

  it('pages/commander/cashier.js broadcasts dual-layer snapshots over BroadcastChannel and Supabase Realtime with unmount cleanup', () => {
    const src = read('src/components/commander/cashier/useCustomerDisplayMirror.js');
    expect(src).toContain("new BroadcastChannel('commander_cashier_customer_display')");
    expect(src).toContain('supabase.channel(`commander-cashier-mirror-${venueId}`)');
    expect(src).toContain("event: 'cashier_snapshot'");
    expect(src).toContain('supabase.removeChannel(rt)');
  });
});

describe('Wave H.7 — Global #SMARTERDESIGN, ApiShape, Zero-Emoji & Security Laws', () => {
  const PROHIBITED_HEX = /#(?:F59E0B|F97316|A855F7|D97706|EAB308|1877F2|B0B3B8|3A3B3C|242526|18191A)\b/gi;
  const RAW_JSON_DATA = /\bjson\.data(?:\?\.|\.)[A-Za-z_]/g;
  const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;

  it('all 19 Wave H files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of ALL_WAVE_H_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 19 Wave H files contain ZERO raw json.data field accesses', () => {
    const hits = [];
    for (const file of ALL_WAVE_H_FILES) {
      const m = read(file).match(RAW_JSON_DATA);
      if (m) hits.push(`${file}: ${m.join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 19 Wave H files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of ALL_WAVE_H_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${em.join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });

  it('every Wave H API route enforces Cache-Control private no-store, rate limiting, error reporting, and venue-scoped staff auth', () => {
    for (const route of WAVE_H_API_FILES) {
      const src = read(route);
      expect(src, `${route} missing Cache-Control private, no-store`).toContain(
        "res.setHeader('Cache-Control', 'private, no-store')"
      );
      expect(src, `${route} missing applyRateLimit`).toContain('applyRateLimit');
      expect(src, `${route} missing reportApiError`).toContain('reportApiError');
      expect(src, `${route} missing denyCrossVenue`).toContain('denyCrossVenue');
      expect(src, `${route} missing guardStaff or guardManager`).toMatch(/guardStaff|guardManager/);
      expect(src, `${route} missing supabaseServerClient`).toContain('supabaseServerClient');
    }
  });

  it('every new Wave H client component uses commanderFetch instead of raw browser fetch', () => {
    for (const file of ['src/components/commander/ops/OpenRoomWizardModal.jsx', 'src/components/commander/dealers/TokePoolModal.jsx']) {
      const src = read(file);
      expect(src, `${file} must import commanderFetch`).toContain('commanderFetch');
      expect(src, `${file} must not call raw fetch()`).not.toMatch(/(?<![.\w])fetch\(/);
    }
  });
});
