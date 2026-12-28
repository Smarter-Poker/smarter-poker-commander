/**
 * Phase 7 Lane A Forensic Root-Cause & Regression Law Suite (P7-01..P7-06, P7-23)
 *
 * Locks every financial, security, RBAC, cross-app producer contract, UI wiring,
 * WCAG landmark, `// @ts-check`, and Domain 1 Spanish coverage fix delivered in Lane A.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

import {
  aggregateVenuePayroll,
  formatPayrollCsv,
} from '../../pages/api/exports/payroll.js';
import {
  aggregateVenuePayroll as staffPayrollAggregator,
} from '../../pages/api/staff/payroll.js';
import {
  extractEmbargoClearedShowdownCards,
} from '../../src/lib/commander/rfidHandEmbargo.js';
import {
  extractSeatCardsArray,
  normalizeSupervisorSeatCards,
  scrubHandForPlayer,
} from '../../pages/api/hands/[handId]/index.js';
import {
  buildDeterministicHandAnalysis,
  formatHandAnalysisSummary,
  normalizeHandAnalysisPayload,
} from '../../pages/api/hands/[handId]/analyze.js';
import {
  buildTaxStatementCsv,
} from '../../pages/api/player/tax-statement.js';
import {
  buildPnmCalendarFeedUrl,
} from '../../src/lib/commander/publicEmbedUrls.js';
import {
  missingSpanish,
} from '../../scripts/staff-spanish-coverage.mjs';

const ROOT = process.cwd();
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walkJsxFiles(relDir) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const childRel = path.posix.join(relDir, ent.name);
    if (ent.isDirectory()) out.push(...walkJsxFiles(childRel));
    else if (/\.(js|jsx)$/.test(ent.name)) out.push(childRel);
  }
  return out;
}

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    headersSent: false,
    body: null,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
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
    end() {
      this.headersSent = true;
      return this;
    },
  };
}

describe('P7-01: Payroll Export Single-Bucket Toke Classification & Fallback Dealer Fields', () => {
  it('never double-counts settlement rows carrying both gross_amount_cents and declared_tips_cents', () => {
    expect(staffPayrollAggregator).toBe(aggregateVenuePayroll);

    const rows = aggregateVenuePayroll({
      staffRows: [
        {
          id: 'st-dealer-1',
          display_name: 'Alice Dealer',
          role: 'dealer',
          email: 'alice@club.test',
          hourly_rate_cents: 1500,
          dual_rate_floor_cents: 0,
        },
      ],
      clockRows: [
        {
          staff_id: 'st-dealer-1',
          hours_worked: 10,
        },
      ],
      tokeRows: [
        // Tournament toke pool row: toke-settlement.js writes declared_tips_cents = gross_amount_cents
        {
          staff_id: 'st-dealer-1',
          settlement_type: 'tournament_toke_pool',
          payment_method: 'payroll',
          gross_amount_cents: 40_000,
          declared_tips_cents: 40_000,
          downs_dealt: 8,
          dealer_acknowledged_at: '2026-12-28T06:00:00.000Z',
        },
        // Cash/chip tip-out row: also writes both gross_amount_cents & declared_tips_cents
        {
          staff_id: 'st-dealer-1',
          settlement_type: 'cash_chip_tipout',
          payment_method: 'cash',
          gross_amount_cents: 15_000,
          declared_tips_cents: 15_000,
          downs_dealt: 4,
          dealer_acknowledged_at: null,
        },
      ],
    });

    expect(rows).toHaveLength(1);
    const emp = rows[0];
    // Paycheck bucket = $400.00; Cash declared bucket = $150.00; Total tips = $550.00 (NEVER $1,100.00!)
    expect(emp.toke_pool_cents).toBe(40_000);
    expect(emp.cash_declared_tips_cents).toBe(15_000);
    expect(emp.toke_gross_cents).toBe(55_000);
    expect(emp.declared_tips_cents).toBe(55_000);
    expect(emp.toke_pool_tips_usd).toBe(400);
    expect(emp.declared_tips_usd).toBe(150);
    expect(emp.total_tips_usd).toBe(550);
    expect(emp.acknowledged_tips_cents).toBe(40_000);
    expect(emp.unacknowledged_toke_count).toBe(1);
    expect(emp.gross_wages_usd).toBe(150);
    expect(emp.total_compensation_usd).toBe(700);

    const gustoCsv = formatPayrollCsv(rows, 'gusto', { venueId: 1828, endDate: '2026-12-28' });
    expect(gustoCsv).toContain('400.00,150.00,700.00');
  });

  it('initializes acknowledged_tips_cents and unacknowledged_toke_count on fallback dealers without NaN', () => {
    const rows = aggregateVenuePayroll({
      staffRows: [],
      dealerRows: [],
      tokeRows: [
        {
          dealer_id: 'orphan-dlr-9',
          dealer_name: 'Fallback Dealer',
          settlement_type: 'cash_chip_tipout',
          payment_method: 'chip_exchange',
          gross_amount_cents: 22_500,
          declared_tips_cents: 22_500,
          downs_dealt: 6,
          dealer_acknowledged_at: '2026-12-28T07:30:00.000Z',
        },
        {
          dealer_id: 'orphan-dlr-9',
          dealer_name: 'Fallback Dealer',
          settlement_type: 'tournament_toke_pool',
          payment_method: 'payroll',
          gross_amount_cents: 10_000,
          declared_tips_cents: 10_000,
          downs_dealt: 3,
          dealer_acknowledged_at: null,
        },
      ],
    });

    expect(rows).toHaveLength(1);
    const emp = rows[0];
    expect(Number.isNaN(emp.acknowledged_tips_cents)).toBe(false);
    expect(Number.isNaN(emp.unacknowledged_toke_count)).toBe(false);
    expect(emp.acknowledged_tips_cents).toBe(22_500);
    expect(emp.acknowledged_tips_usd).toBe(225);
    expect(emp.unacknowledged_toke_count).toBe(1);
    expect(emp.total_tips_usd).toBe(325);
  });

  it('selects settlement_type in both payroll APIs and wires server payroll export formats in time-clock.js', () => {
    const exportsPayrollSrc = readRepo('pages/api/exports/payroll.js');
    const staffPayrollSrc = readRepo('pages/api/staff/payroll.js');
    expect(exportsPayrollSrc).toMatch(/commander_dealer_toke_settlements[\s\S]*?\.select\([^)]*settlement_type/);
    expect(staffPayrollSrc).toMatch(/commander_dealer_toke_settlements[\s\S]*?\.select\([^)]*settlement_type/);

    const timeClockSrc = readRepo('pages/commander/time-clock.js');
    expect(timeClockSrc).toContain("'admin'");
    expect(timeClockSrc).toContain('/api/commander/exports/payroll');
    expect(timeClockSrc).toContain('/api/commander/staff/payroll');
    for (const fmt of ['gusto', 'adp', 'paychex', 'json']) {
      expect(timeClockSrc).toContain(`value="${fmt}"`);
    }
  });
});

describe('P7-02: RFID Hand Embargo Fail-Closed Showdown Redaction, Supervisor Array Contract & Analyze Summary', () => {
  const NOW_MS = Date.parse('2026-12-28T20:00:00.000Z');
  const CLEARED_ISO = '2026-12-28T19:30:00.000Z';

  it('fails closed (returns []) when zero seats were shown at showdown in both object-map and seats-array envelopes', () => {
    const uncontestedObjectHand = {
      id: 'hand-uncontested-map',
      rfid_captured: true,
      embargo_until: CLEARED_ISO,
      player_cards: {
        1: ['As', 'Ad'],
        2: ['Kh', 'Kd'],
        3: ['7c', '2d'],
      },
      folded_seats: [2, 3],
      winners: [{ seat: 1, amount: 45, mucked: true, uncontested: true }],
    };
    expect(extractEmbargoClearedShowdownCards(uncontestedObjectHand, NOW_MS)).toEqual([]);

    const crossRefFoldedSeatsHand = {
      id: 'hand-seats-folded-via-actions',
      rfid_captured: true,
      player_cards: {
        embargo_until: CLEARED_ISO,
        seats: [
          // seatObj omits folded/mucked flags, but actions/players record fold & muck
          { seat: 1, cards: ['Ac', 'Kc'], player_id: 'secret-u1', email: 'u1@example.com' },
          { seat: 2, cards: ['Qh', 'Qs'], member_id: 'secret-m2' },
          { seat: 3, cards: ['Jd', 'Td'], shown: true, phone: '+15125550199' },
          { seat: 4, cards: ['9s', '8s'], shown: true },
        ],
      },
      actions: [
        { seat: 1, street: 'flop', action: 'fold' },
        { seat: 4, street: 'river', action: 'muck', mucked: true },
      ],
      players: [
        { seat: 2, status: 'mucked', mucked: true },
      ],
      winners: [{ seat: 3, hand_name: 'Queen-High Straight', shown: true }],
    };

    const visible = extractEmbargoClearedShowdownCards(crossRefFoldedSeatsHand, NOW_MS);
    expect(visible).toEqual([{ seat: 3, cards: ['Jd', 'Td'], shown: true }]);
    expect(JSON.stringify(visible)).not.toContain('Ac');
    expect(JSON.stringify(visible)).not.toContain('Qh');
    expect(JSON.stringify(visible)).not.toContain('9s');
    expect(JSON.stringify(visible)).not.toContain('secret');
  });

  it('supports player_cards.seats in scrubHandForPlayer & extractSeatCardsArray and keeps formattedHand.player_cards an Array for supervisors', () => {
    const rfidSeatsHand = {
      id: 'hand-rfid-seats-1',
      player_cards: {
        source: 'pokergfx',
        seats: [
          { seat: 2, cards: ['Ah', 'Kh'] },
          { seat: 5, cards: ['Qc', 'Qd'], folded: true },
          { seat: 7, cards: ['9d', '9c'], shown: true },
        ],
      },
      winners: [{ seat: 7, hand_name: 'Three Of A Kind', shown: true }],
    };

    const scrubbed = scrubHandForPlayer(rfidSeatsHand, new Set([2]));
    expect(extractSeatCardsArray(scrubbed.player_cards, 2)).toEqual(['Ah', 'Kh']);
    expect(extractSeatCardsArray(scrubbed.player_cards, 7)).toEqual(['9d', '9c']);
    expect(extractSeatCardsArray(scrubbed.player_cards, 5)).toEqual([]);
    expect(JSON.stringify(scrubbed)).not.toContain('Qc');

    // Unseated supervisor gets [] (an Array so cards.map never throws!) while supervisor_seat_cards holds full map
    expect(extractSeatCardsArray(rfidSeatsHand.player_cards, null)).toEqual([]);
    expect(normalizeSupervisorSeatCards(rfidSeatsHand.player_cards)).toEqual({
      2: ['Ah', 'Kh'],
      5: ['Qc', 'Qd'],
      7: ['9d', '9c'],
    });

    const handRouteSrc = readRepo('pages/api/hands/[handId]/index.js');
    expect(handRouteSrc).toContain('const playerCards = extractSeatCardsArray(viewHand.player_cards, playerSeat);');
    expect(handRouteSrc).toContain('supervisor_seat_cards');
  });

  it('includes a formatted human-readable summary string alongside structured fields in hands/[handId]/analyze.js', () => {
    const det = buildDeterministicHandAnalysis(
      {
        id: 'hand-det-1',
        stakes: '$2/$5',
        game_type: 'NLH',
        pot_size: 420,
        board: ['As', 'Kd', '7h', '2c'],
        actions: [
          { street: 'preflop', seat: 1, action: 'raise' },
          { street: 'flop', seat: 1, action: 'bet' },
        ],
      },
      'user-123'
    );
    expect(typeof det.summary).toBe('string');
    expect(det.summary.length).toBeGreaterThan(20);
    expect(det.summary).toContain('Overall Grade: B+');
    expect(det.summary).not.toMatch(/[\u2013\u2014]/);
    expect(det).toEqual(
      expect.objectContaining({
        overall_grade: 'B+',
        game_summary: expect.any(String),
        street_breakdown: expect.objectContaining({
          preflop: expect.any(String),
          flop: expect.any(String),
          turn: expect.any(String),
          river: expect.any(String),
        }),
        key_takeaways: expect.any(Array),
        ev_leak_warning: null,
        summary: expect.any(String),
      })
    );

    const normalizedAi = normalizeHandAnalysisPayload({
      overall_grade: 'A-',
      game_summary: ' Disciplined turn barrel on dry king-high texture.',
      street_breakdown: { preflop: 'Standard 3x open.', flop: 'Range c-bet.', turn: 'Double barrel.', river: 'Check back.' },
      key_takeaways: ['Good flop sizing.', 'Protected checking range on river.'],
      ev_leak_warning: 'Avoid over-folding to small river probes.',
    }, 'hand-ai-9');
    expect(normalizedAi.summary).toContain('Overall Grade: A-');
    expect(normalizedAi.summary).toContain('EV Leak Warning:');
    expect(formatHandAnalysisSummary({ summary: 'Custom summary text' })).toBe('Custom summary text');
  });
});

describe('P7-03: UUID Validation (400 Before .eq("id", ...)) & MANAGER_ROLES Parity', () => {
  it('enforces UUID_RE 400 validation before .eq("id", ...) in dispute-evidence-packet, lawful-erasure, and win-loss-statement', () => {
    for (const rel of [
      'pages/api/cashier/dispute-evidence-packet.js',
      'pages/api/compliance/lawful-erasure.js',
      'pages/api/members/[id]/win-loss-statement.js',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must define UUID_RE`).toMatch(/UUID_RE\s*=\s*\/\^\[0-9a-f\]\{8\}-/i);
      const uuidCheckIdx = src.indexOf('!UUID_RE.test(');
      const eqIdIdx = src.indexOf(".eq('id',");
      expect(uuidCheckIdx, `${rel} must test UUID_RE`).toBeGreaterThan(0);
      expect(eqIdIdx, `${rel} must query .eq('id', ...)`).toBeGreaterThan(uuidCheckIdx);
    }
  });

  it('guards DisputeEvidencePacketModal mount auto-fetch with UUID_RE.test and shows non-UUID hold reference hint', () => {
    const modalSrc = readRepo('src/components/commander/cashier/DisputeEvidencePacketModal.jsx');
    expect(modalSrc).toMatch(/UUID_RE\s*=\s*\/\^\[0-9a-f\]\{8\}-/i);
    expect(modalSrc).toContain('if (!open || !venueId || !UUID_RE.test(cleanInit)) return undefined;');
    expect(modalSrc).toContain('data-testid="dispute-packet-ref-hint"');
  });

  it('enforces MANAGER_ROLES parity across dispute-evidence-packet, FinancialHoldsConsolePanel, regulator-audit-binder, and responsible-gaming', () => {
    const disputeApiSrc = readRepo('pages/api/cashier/dispute-evidence-packet.js');
    expect(disputeApiSrc).toContain("denyUnlessRole(res, staff, MANAGER_ROLES, 'Dispute Defense Evidence Packet')");
    expect(disputeApiSrc).not.toContain('DISPUTE_AUTHORIZED_ROLES');

    const holdsPanelSrc = readRepo('src/components/commander/cashier/FinancialHoldsConsolePanel.jsx');
    expect(holdsPanelSrc).toContain('hasRole(staffData, MANAGER_ROLES)');
    expect(holdsPanelSrc).toMatch(/canExportDisputePacket\s*&&\s*\(\s*<DisputeEvidenceExportButton/);

    const binderSrc = readRepo('pages/api/compliance/regulator-audit-binder.js');
    expect(binderSrc).toContain("denyUnlessRole(res, staff, MANAGER_ROLES, 'Regulator Inspection Binder')");
    expect(binderSrc).not.toContain('BINDER_AUTHORIZED_ROLES');

    const rgSrc = readRepo('pages/commander/responsible-gaming.js');
    expect(rgSrc).toContain("['owner', 'manager', 'admin', 'super_admin', 'platform_admin']");
    expect(rgSrc).toContain("['owner', 'manager'].includes");
  });
});

describe('P7-04: Cross-App Producer Contracts', () => {
  it('append PROMO_1099_MISC_YTD rows in buildTaxStatementCsv before GRAND_TOTAL_CERTIFIED', () => {
    const csv = buildTaxStatementCsv({
      player_id: '11111111-1111-4111-8111-111111111111',
      year: 2026,
      verify_code: 'VER-TAX-ABCDEF0123456789',
      venues: [
        {
          venue_id: 1828,
          venue_name: 'Texas Card House',
          city: 'Austin',
          state: 'TX',
          cash_sessions_count: 3,
          cash_buyin_cents: 100_000,
          cash_out_cents: 145_000,
          cash_net_cents: 45_000,
          tournament_entries_count: 1,
          tournament_buyin_cents: 20_000,
          tournament_payout_cents: 0,
          tournament_net_cents: -20_000,
          w2g_gross_cents: 0,
          w2g_withheld_cents: 0,
        },
      ],
      w2g_events: [],
      active_satellite_vouchers: [],
      promo_1099_misc_ytd: {
        year: 2026,
        total_cents: 75_000,
        total_usd: 750,
        requires_tin: true,
        tin_on_file: true,
        venues: [
          {
            venue_id: 1828,
            ytd_cents: 75_000,
            ytd_usd: 750,
            requires_1099_misc: true,
            tin_on_file: true,
          },
        ],
      },
      totals: {
        cash_sessions_count: 3,
        tournament_entries_count: 1,
        total_buyin_cents: 120_000,
        total_payout_cents: 145_000,
        net_cents: 25_000,
        w2g_gross_cents: 0,
        w2g_withheld_cents: 0,
      },
    });

    const lines = csv.trim().split('\r\n');
    const promoLines = lines.filter((l) => l.startsWith('PROMO_1099_MISC_YTD,'));
    expect(promoLines.length).toBeGreaterThanOrEqual(2);
    expect(promoLines[0]).toContain('PROMO_1099_MISC_YTD,1828,Texas Card House,1099-MISC Reportable (W-9 On File),1,0,750,750,0,0,VER-TAX-ABCDEF0123456789');
    expect(promoLines[1]).toContain('PROMO_1099_MISC_YTD,ALL,IRS 1099-MISC Promotional Winnings YTD (2026)');
    expect(lines[lines.length - 1]).toMatch(/^GRAND_TOTAL_CERTIFIED,/);
  });

  it('verifies squads/my, freerolls/my, services/my, and public/calendar-feed producer contracts', () => {
    const squadsSrc = readRepo('pages/api/squads/my.js');
    expect(squadsSrc).toContain("new Set(['removed', 'declined', 'left'])");
    expect(squadsSrc).toContain("memberStatus === 'invited'");
    expect(squadsSrc).toContain('invitations,');
    expect(squadsSrc).toContain('leader_name: g.profiles?.display_name || null');

    const freerollsSrc = readRepo('pages/api/freerolls/my.js');
    expect(freerollsSrc).toContain(".from('poker_venues')");
    expect(freerollsSrc).toContain('venue_name:');

    const servicesMySrc = readRepo('pages/api/services/my.js');
    expect(servicesMySrc).toContain("query = query.eq('venue_id', parsedVenueId);");

    const calFeedSrc = readRepo('pages/api/public/calendar-feed.js');
    // Both leagueId and venueId tournament queries must apply .gte('scheduled_start', cutoffIso)
    const gteMatches = calFeedSrc.match(/\.gte\('scheduled_start',\s*cutoffIso\)/g) || [];
    expect(gteMatches.length).toBeGreaterThanOrEqual(2);
    expect(calFeedSrc).toContain('const list = linked;');
    expect(calFeedSrc).not.toContain('tournaments.slice(0, 25)');
  });
});

describe('P7-05: UI Bugs, Canonical URLs, Single-Prefixed apiError & Unwired Domain 1 Routes', () => {
  it('fixes blank tax-compliance toasts, SignedScanReconciliationPanel print headers & CSV errors, and duress error banner', () => {
    const taxCompSrc = readRepo('pages/commander/reports/tax-compliance.js');
    expect(taxCompSrc).toContain('{toast.msg || toast.text}');

    const w2gFireSrc = readRepo('src/components/commander/tax/PaperlessW2gFirePanel.jsx');
    expect(w2gFireSrc).toContain('msg: okMsg');
    expect(w2gFireSrc).toContain('msg: errMsg');

    const scanReconSrc = readRepo('src/components/commander/reports/SignedScanReconciliationPanel.jsx');
    const headersCount = (scanReconSrc.match(/headers:\s*\[/g) || []).length;
    expect(headersCount).toBe(3);
    expect(scanReconSrc).not.toMatch(/columns:\s*\[/);
    expect(scanReconSrc).toContain("Could Not Download Signed Scan Reconciliation CSV");

    const lossPrevSrc = readRepo('pages/commander/reports/loss-prevention.js');
    expect(lossPrevSrc).toContain("setDownloadError(apiError(json, 'Could Not Acknowledge Silent Duress Alert'))");
    expect(lossPrevSrc).toContain("setDownloadError('Network Error Acknowledging Silent Duress Alert')");
  });

  it('eliminates all 11 double-prefixed 3-argument apiError(res, json, "Could Not ..." | "Unable To ...") call sites', () => {
    const targetFiles = [
      'pages/commander/members/[id].js',
      'src/components/commander/cashier/BlindShiftCountModal.jsx',
      'src/components/commander/closeday/StaleSessionQuarantineCard.jsx',
      'src/components/commander/members/MemberWalletAndSeatPrefsModal.jsx',
      'src/components/commander/settings/DeskStationsPanel.jsx',
      'src/components/commander/settings/IdSecuritySettingsPanel.jsx',
      'src/components/commander/settings/SettingsTabletOpsPanel.jsx',
    ];
    for (const rel of targetFiles) {
      const src = readRepo(rel);
      expect(
        src,
        `${rel} must never pass 'Could Not ...', 'Unable To ...', or '... Failed' as 3rd arg to apiError(res, json, what)`
      ).not.toMatch(/apiError\(\s*res\s*,\s*json\s*,\s*['"`](?:Could Not|Unable To|ID Retention Purge Failed)/);
    }
  });

  it('uses canonical settings?billing=1 returnUrl, /hub/commander/venues QR URLs, and /api/commander/public/calendar-feed URLs', () => {
    const manageSubSrc = readRepo('pages/api/manage-subscription.js');
    expect(manageSubSrc).toContain('`${baseOrigin}/commander/settings?billing=1`');
    expect(manageSubSrc).not.toContain('/commander/admin/billing');

    const qrCodeSrc = readRepo('pages/commander/qr-code.js');
    expect(qrCodeSrc).toContain('https://smarter.poker/hub/commander/venues/${encodeURIComponent(String(vid))}');
    expect(qrCodeSrc).not.toContain('https://smarter.poker/hub/commander/lobby/');

    const calibSrc = readRepo('src/components/commander/qr/VenueCalibrationSheetPanel.jsx');
    expect(calibSrc).toContain('https://smarter.poker/hub/commander/venues/${safeVenue}');
    expect(calibSrc).not.toContain('/hub/commander/venue/');

    expect(buildPnmCalendarFeedUrl(1828)).toBe(
      'https://smarter.poker/api/commander/public/calendar-feed?venue_id=1828'
    );
    expect(buildPnmCalendarFeedUrl(1828, { webcal: true })).toBe(
      'webcal://smarter.poker/api/commander/public/calendar-feed?venue_id=1828'
    );
  });

  it('wires Annual CPA Win/Loss Statement, Corporate Group BOLO, Audited Daily CSV, and Note-Tagged Self-Exclusions', () => {
    const memberSrc = readRepo('pages/commander/members/[id].js');
    expect(memberSrc).toContain('/win-loss-statement?');
    expect(memberSrc).toContain('hasRole(staffSession, CASHIER_VIEW_ROLES)');
    expect(memberSrc).toContain('Annual CPA Win/Loss Statement');

    const incidentsSrc = readRepo('pages/commander/incidents.js');
    expect(incidentsSrc).toContain("'/api/commander/incidents/bolo-check'");
    expect(incidentsSrc).toContain('Promote To Corporate Group BOLO');
    expect(incidentsSrc).toContain('incident.is_group_bolo');
    expect(incidentsSrc).toContain('incident.nvr_bookmark_url');

    const dailySummarySrc = readRepo('pages/commander/reports/daily-summary.js');
    expect(dailySummarySrc).toContain('/api/commander/reports/export?');
    expect(dailySummarySrc).toContain('Export Audited Daily CSV');

    const rgSrc = readRepo('pages/commander/responsible-gaming.js');
    expect(rgSrc).toContain('/api/commander/compliance/self-exclusion?venue_id=');
    expect(rgSrc).toContain('excluded_members');
  });
});

describe('P7-06: WCAG <main> Landmarks, // @ts-check Across 33 Modules & Domain 1 Spanish Dictionary', () => {
  it('provides non-nested <main> landmarks across CobaltWorkspace, onboarding (submitted), PracticeCashier, choose-club, index, and rewards/[venueId]', () => {
    const cobaltSrc = readRepo('src/components/commander/shared/CobaltWorkspace.jsx');
    expect(cobaltSrc).toContain('containsMainLandmark');
    expect(cobaltSrc).toContain('<main className={styles.body} data-cobalt-content="">');

    const onboardingSrc = readRepo('pages/commander/onboarding.js');
    const submittedIdx = onboardingSrc.indexOf('if (submitted)');
    const secondReturnIdx = onboardingSrc.indexOf('title="Get Started | Club Commander"');
    const submittedBranch = onboardingSrc.slice(submittedIdx, secondReturnIdx);
    expect(submittedBranch).toContain('<main ');

    expect(readRepo('src/components/commander/cashier/PracticeCashier.jsx')).toContain('<main className={styles.page}>');

    const chooseClubSrc = readRepo('pages/commander/choose-club.js');
    expect(chooseClubSrc).toContain('asMain={false}');
    expect(chooseClubSrc).toContain('<main data-club-picker>');

    const indexSrc = readRepo('pages/commander/index.js');
    expect(indexSrc).toContain('asMain={false}');
    expect(indexSrc).toContain('<main>');

    expect(readRepo('pages/commander/rewards/[venueId].js')).toContain('<main className="max-w-2xl mx-auto space-y-5">');
  });

  it('enforces // @ts-check across all 33 target modules plus verifyPin in auth.d.ts and businessDate in strictExternalShims.d.ts', () => {
    const tsCheckedModules = [
      'src/lib/commander/accountingExport.js',
      'src/lib/commander/exportPermissions.js',
      'src/lib/commander/cashier/vaultMarkersActions.js',
      'src/lib/commander/jurisdictionCompliance.js',
      'src/lib/commander/periodComparison.js',
      'src/lib/commander/billingState.js',
      'src/lib/commander/cashierFailureLog.js',
      'src/lib/commander/tinCrypto.js',
      'src/lib/commander/w2gRules.js',
      'src/lib/commander/pinGuessBudget.js',
      'src/lib/commander/venueScope.js',
      'src/lib/commander/auditActor.js',
      'src/lib/commander/auditCategory.js',
      'src/lib/commander/staffAudit.js',
      'src/lib/commander/rollbackAudit.js',
      'src/lib/commander/cashierDrawers.js',
      'src/lib/commander/cashierDrawersRead.js',
      'src/lib/commander/cashier/cashierSaleRules.js',
      'src/lib/commander/cashier/cageDownSlip.js',
      'src/lib/commander/cashier/vaultMarkersHelpers.js',
      'src/lib/commander/cashier/vaultRequestKeys.js',
      'src/lib/commander/cashier/stationName.js',
      'src/lib/commander/cashierDialogRules.js',
      'src/lib/commander/cashierTournamentPayouts.js',
      'src/lib/commander/cashierVenueMode.js',
      'src/lib/commander/cashierReceiptDetails.js',
      'src/lib/commander/cashierReceiptDetails.server.js',
      'src/lib/commander/cashierMirror.js',
      'src/lib/commander/compRules.js',
      'src/lib/commander/compVoids.js',
      'src/lib/commander/compRedemptionReceipt.js',
      'src/lib/commander/timeBillingReceipt.js',
      'src/lib/commander/billingRelay.js',
    ];
    expect(tsCheckedModules).toHaveLength(33);
    for (const rel of tsCheckedModules) {
      const src = readRepo(rel);
      expect(src.startsWith('// @ts-check'), `${rel} must start with // @ts-check`).toBe(true);
    }
    expect(readRepo('src/lib/commander/auth.d.ts')).toContain('export function verifyPin(');
    expect(readRepo('src/lib/commander/strictExternalShims.d.ts')).toContain(
      "declare module '@smarter-poker/commander-shared/lib/commander/businessDate'"
    );
  });

  it('validates docs/phase7-es-lane-a.json invariants and proves zero missing Spanish strings across Lane A and Domain 1 surfaces', () => {
    const laneADict = JSON.parse(readRepo('docs/phase7-es-lane-a.json'));
    const baseDict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const entries = Object.entries(laneADict);
    expect(entries.length).toBeGreaterThan(800);

    const placeholdersOf = (s) => (String(s).match(/\{\{\w+\}\}/g) || []).sort().join(',');
    for (const [k, v] of entries) {
      expect(typeof v).toBe('string');
      expect(v.trim().length).toBeGreaterThan(0);
      expect(v, `Spanish translation must differ from English key: ${k}`).not.toBe(k);
      expect(placeholdersOf(v), `Placeholder mismatch for key: ${k}`).toBe(placeholdersOf(k));
      expect(v, `Forbidden < or > in Spanish value for ${k}`).not.toMatch(/[<>]/);
      expect(v, `Forbidden em/en dash in Spanish value for ${k}`).not.toMatch(/[\u2013\u2014]/);
    }

    const domain1Dirs = [
      'src/components/commander/settings',
      'src/components/commander/reports',
      'src/components/commander/tax',
      'src/components/commander/exports',
      'src/components/commander/members',
      'src/components/commander/system',
      'src/components/commander/security',
      'src/components/commander/close-day',
      'src/components/commander/closeday',
      'src/components/commander/comps',
      'src/components/commander/incidents',
      'src/components/commander/admin',
    ];
    const laneAEditedUi = [
      'pages/commander/time-clock.js',
      'pages/commander/responsible-gaming.js',
      'pages/commander/reports/tax-compliance.js',
      'pages/commander/reports/loss-prevention.js',
      'pages/commander/reports/daily-summary.js',
      'pages/commander/qr-code.js',
      'pages/commander/members/[id].js',
      'pages/commander/incidents.js',
      'pages/commander/onboarding.js',
      'pages/commander/choose-club.js',
      'pages/commander/index.js',
      'pages/commander/rewards/[venueId].js',
      'pages/commander/sar-vault.js',
      'src/components/commander/cashier/DisputeEvidencePacketModal.jsx',
      'src/components/commander/cashier/FinancialHoldsConsolePanel.jsx',
      'src/components/commander/cashier/BlindShiftCountModal.jsx',
      'src/components/commander/cashier/PracticeCashier.jsx',
      'src/components/commander/qr/VenueCalibrationSheetPanel.jsx',
      'src/components/commander/shared/CobaltWorkspace.jsx',
      'src/components/commander/auth/CommanderEntryShell.jsx',
    ];
    const allTargets = Array.from(
      new Set([
        ...laneAEditedUi,
        ...domain1Dirs.flatMap(walkJsxFiles),
      ])
    ).filter((rel) => fs.existsSync(path.join(ROOT, rel)) && !rel.endsWith('Promo1099MiscPanel.jsx'));

    const mergedDict = { ...baseDict, ...laneADict };
    const missing = missingSpanish(mergedDict, allTargets);
    expect(missing).toEqual([]);
  });
});
