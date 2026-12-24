/**
 * Wave 6 — Complete QR Ecosystem Completeness & Regression Law Test
 *
 * Permanent hardening guards for:
 *  1. Every STRUCTURED_SCAN_KINDS kind has active runtime consumers
 *  2. All 11 global keyboard shortcut files guard against isHardwareWedgeBurstActive()
 *  3. Cryptographic HMAC round-trips & tamper rejection for SAT1, BOUNTY1, and cashier receipts
 *  4. classifyHardwareScan() for SAT-, SAT1., BOUNTY-, BOUNTY1., SP-HUB-, /hub/user/...,
 *     while preserving SP-<venueId>-<hex> as member_card
 *  5. evaluateCardSharingAnomaly() dual-station <= 20s and active-seat-elsewhere detection
 *  6. cameraLifecycle.js torch capability detection & toggle helpers
 *  7. deskDisplayMirror.js 'checkin' mode exact DESK_SNAPSHOT_KEYS & privacy invariants
 *  8. autoReconnectDirectSerialScanner() via navigator.serial.getPorts()
 *  9. Bundle-budget structural invariants (tables.js zero static hardwareWedge import;
 *     waitlistGameChoices.js imports ./waitEstimateClient)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  classifyHardwareScan,
  extractSatelliteVoucherToken,
  isSatelliteVoucherScan,
  extractBountyEnvelopeToken,
  isBountyEnvelopeScan,
  extractWorldHubProfileRef,
  isWorldHubProfileScan,
  autoReconnectDirectSerialScanner,
  DIRECT_SCANNER_PREF_KEY,
} = await import('../../src/lib/commander/hardwareWedge.js');

const {
  RECEIPT_KINDS,
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  signSatelliteVoucherToken,
  verifySatelliteVoucherToken,
  signBountyEnvelopeToken,
  verifyBountyEnvelopeToken,
} = await import('../../src/lib/commander/receiptVerification.js');

const {
  evaluateCardSharingAnomaly,
  resetCardSharingTrackerForTests,
  ALERTABLE_BLOCK_CODES,
} = await import('../../src/lib/commander/blockedScanAlert.js');

const {
  isCameraTorchSupported,
  setCameraTorch,
} = await import('../../src/lib/commander/cameraLifecycle.js');

const {
  DESK_DISPLAY_MODES,
  DESK_SNAPSHOT_KEYS,
  sanitizeDeskSnapshot,
} = await import('../../src/lib/commander/deskDisplayMirror.js');

const { evaluateMemberScanAlerts } = await import('../../src/lib/commander/scanFeedback.js');
const { isSensitivePrintJob } = await import('../../src/components/commander/print/PrintStationQrBar.jsx');

describe('1. Hardware wedge classification — Wave 6 kinds & SP- member card preservation', () => {
  it('classifies plain SAT- vouchers, SAT1 signed tokens, and voucher query URLs as satellite_voucher', () => {
    const plain = classifyHardwareScan('SAT-1996-main01');
    expect(plain.kind).toBe('satellite_voucher');
    expect(isSatelliteVoucherScan(plain)).toBe(true);
    expect(extractSatelliteVoucherToken('SAT-1996-main01')).toBe('SAT-1996-MAIN01');

    const urlScan = classifyHardwareScan('https://commander.smarter.poker/cashier?voucher=SAT-1996-main02');
    expect(urlScan.kind).toBe('satellite_voucher');
    expect(urlScan.code || urlScan.token).toBe('SAT-1996-MAIN02');
  });

  it('classifies plain BOUNTY- envelopes, BOUNTY1 signed tokens, and bounty query URLs as bounty_envelope', () => {
    const plain = classifyHardwareScan('BOUNTY-main-tier1');
    expect(plain.kind).toBe('bounty_envelope');
    expect(isBountyEnvelopeScan(plain)).toBe(true);
    expect(extractBountyEnvelopeToken('BOUNTY-main-tier1')).toBe('BOUNTY-MAIN-TIER1');

    const urlScan = classifyHardwareScan('https://commander.smarter.poker/td/t-1/players?bounty=BOUNTY-main-tier2');
    expect(urlScan.kind).toBe('bounty_envelope');
    expect(urlScan.code || urlScan.token).toBe('BOUNTY-MAIN-TIER2');
  });

  it('classifies SP-HUB-, SP-USER-, HUB-USER-, and /hub/user/... as world_hub_profile while preserving SP-<venueId>-<hex> as member_card', () => {
    const hubCode = classifyHardwareScan('SP-HUB-player42');
    expect(hubCode.kind).toBe('world_hub_profile');
    expect(isWorldHubProfileScan(hubCode)).toBe(true);
    expect(extractWorldHubProfileRef('SP-HUB-player42')).toBe('player42');

    const hubUrl = classifyHardwareScan('https://smarter.poker/hub/user/alex-rivera');
    expect(hubUrl.kind).toBe('world_hub_profile');
    expect(hubUrl.profileRef || hubUrl.code).toBe('alex-rivera');

    // Critical regression guard: SP-<venueId>-<hex> MUST remain member_card
    const spMemberCard = classifyHardwareScan('SP-88-abcdef12');
    expect(spMemberCard.kind).toBe('member_card');
    expect(isWorldHubProfileScan(spMemberCard)).toBe(false);
  });
});

describe('2. Cryptographic HMAC tokens — SAT1, BOUNTY1, and cashier receipts', () => {
  const prevSecret = process.env.COMMANDER_RECEIPT_SIGNING_SECRET;

  beforeEach(() => {
    process.env.COMMANDER_RECEIPT_SIGNING_SECRET = 'unit-test-wave6-signing-key-only';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.COMMANDER_RECEIPT_SIGNING_SECRET;
    else process.env.COMMANDER_RECEIPT_SIGNING_SECRET = prevSecret;
  });

  it('signs and verifies SAT1 satellite voucher tokens and rejects tampering', () => {
    const token = signSatelliteVoucherToken({
      ticketId: 'ticket-sat-01',
      voucherCode: 'SAT-1996-test01',
      venueId: 990001,
      sourceTournamentId: 'tourney-sat-01',
      targetTournamentId: 'tourney-main-01',
      amountCents: 25000,
    });
    expect(token.startsWith('SAT1.')).toBe(true);
    expect(classifyHardwareScan(token).kind).toBe('satellite_voucher');

    const ok = verifySatelliteVoucherToken(token);
    expect(ok.valid).toBe(true);
    expect(ok.payload.v).toBe(990001);
    expect(ok.payload.id).toBe('ticket-sat-01');
    expect(ok.payload.c).toBe('SAT-1996-TEST01');
    expect(ok.payload.tt).toBe('tourney-main-01');
    expect(ok.payload.a).toBe(25000);

    const tampered = `${token.slice(0, -4)}xxxx`;
    const bad = verifySatelliteVoucherToken(tampered);
    expect(bad.valid).toBe(false);
  });

  it('signs and verifies BOUNTY1 mystery bounty envelope tokens and rejects tampering', () => {
    const token = signBountyEnvelopeToken({
      envelopeCode: 'BOUNTY-main-01',
      venueId: 990001,
      tournamentId: 'tourney-mb-01',
      tierIndex: 0,
    });
    expect(token.startsWith('BOUNTY1.')).toBe(true);
    expect(classifyHardwareScan(token).kind).toBe('bounty_envelope');

    const ok = verifyBountyEnvelopeToken(token);
    expect(ok.valid).toBe(true);
    expect(ok.payload.v).toBe(990001);
    expect(ok.payload.t).toBe('tourney-mb-01');
    expect(ok.payload.c).toBe('BOUNTY-MAIN-01');
    expect(ok.payload.ti).toBe(0);

    const tampered = `${token.slice(0, -4)}zzzz`;
    const bad = verifyBountyEnvelopeToken(tampered);
    expect(bad.valid).toBe(false);
  });

  it('supports cashier receipt kind in signReceiptVerificationToken / verifyReceiptVerificationToken', () => {
    expect(RECEIPT_KINDS).toContain('cashier');
    const token = signReceiptVerificationToken({
      kind: 'cashier',
      venueId: 990001,
      id: 'tx-cashier-01',
      amountCents: 50000,
    });
    const res = verifyReceiptVerificationToken(token);
    expect(res.valid).toBe(true);
    expect(res.payload.k).toBe('cashier');
    expect(res.payload.id).toBe('tx-cashier-01');
    expect(res.payload.a).toBe(50000);
  });
});

function makeAlertMockSupabase(inserted) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    gte: () => chain,
    order: () => chain,
    limit: async () => ({ data: [], error: null }),
    maybeSingle: async () => ({ data: null, error: null }),
    insert: async (row) => {
      inserted.push({ row });
      return { data: [row], error: null };
    },
  };
  return {
    from: (table) => ({
      ...chain,
      insert: async (row) => {
        inserted.push({ table, row });
        return { data: [row], error: null };
      },
    }),
  };
}

describe('3. Card-sharing anomaly detection — evaluateCardSharingAnomaly()', () => {
  beforeEach(() => {
    resetCardSharingTrackerForTests();
  });

  it('registers CARD_SHARING_SUSPECTED and emits a high-severity floor alert on <= 20s dual-station scans', async () => {
    expect(ALERTABLE_BLOCK_CODES).toContain('CARD_SHARING_SUSPECTED');

    const inserted = [];
    const mockSupabase = makeAlertMockSupabase(inserted);

    const member = { id: 'mem-anomaly-1', first_name: 'Sam', last_name: 'Rivera', member_number: 'CMD-1996-sam01' };

    const first = await evaluateCardSharingAnomaly(mockSupabase, {
      venueId: 990001,
      member,
      stationId: 'desk-1',
      nowMs: 100000,
    });
    expect(first).toBeNull();

    const second = await evaluateCardSharingAnomaly(mockSupabase, {
      venueId: 990001,
      member,
      stationId: 'cashier-2',
      nowMs: 108000, // 8s later on a different station
    });
    expect(second).not.toBeNull();
    expect(second.code).toBe('CARD_SHARING_SUSPECTED');
    expect(second.detail).toMatch(/cashier-2/i);
    expect(inserted.length).toBeGreaterThanOrEqual(1);
    expect(inserted[0].row.priority || inserted[0].row.severity).toBe('high');
  });

  it('flags active-seat conflict when member is seated at a table and scanned at a different table station', async () => {
    const inserted = [];
    const mockSupabase = makeAlertMockSupabase(inserted);

    const member = { id: 'mem-anomaly-2', first_name: 'Pat', last_name: 'Lee', member_number: 'CMD-1996-pat02' };
    const result = await evaluateCardSharingAnomaly(mockSupabase, {
      venueId: 990001,
      member,
      tableNumber: 7,
      activeTableNumber: 3,
      activeSeatState: 'active',
      nowMs: 200000,
    });
    expect(result).not.toBeNull();
    expect(result.code).toBe('CARD_SHARING_SUSPECTED');
    expect(result.detail).toMatch(/Table 7.*Table 3/i);
    expect(inserted.length).toBeGreaterThanOrEqual(1);
  });
});

describe('4. Camera torch lifecycle helpers', () => {
  it('detects torch capability safely and calls applyConstraints with torch advanced flag', async () => {
    const applyConstraints = vi.fn(async () => {});
    const track = {
      getCapabilities: () => ({ torch: true }),
      applyConstraints,
    };
    const stream = { getVideoTracks: () => [track] };

    expect(isCameraTorchSupported(null)).toBe(false);
    expect(isCameraTorchSupported(stream)).toBe(true);

    const res = await setCameraTorch(stream, true);
    expect(res).toEqual({ ok: true, torch: true });
    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
  });
});

describe('5. Desk Display mirror — checkin mode & privacy invariants', () => {
  it('supports checkin mode while preserving exact DESK_SNAPSHOT_KEYS and zero localStorage.setItem', () => {
    expect(DESK_DISPLAY_MODES).toContain('checkin');
    const src = read('src/lib/commander/deskDisplayMirror.js');
    expect(src).not.toMatch(/localStorage\.setItem/);

    const checkinSnap = sanitizeDeskSnapshot({
      mode: 'checkin',
      member_number: 'CMD-1996-alex01',
      digital_pass_url: 'https://commander.smarter.poker/check-in/CMD-1996-alex01',
      first_name: 'Alex',
      last_name: 'Rivera',
      membership_tier: 'vip',
      membership_status: 'active',
    });
    expect(checkinSnap.mode).toBe('checkin');
    expect(checkinSnap.member_number).toBe('CMD-1996-alex01');
    expect(checkinSnap.digital_pass_url).toBe('https://commander.smarter.poker/check-in/CMD-1996-alex01');
    expect(Object.keys(checkinSnap).sort()).toEqual([...DESK_SNAPSHOT_KEYS].sort());

    // Privacy invariant: details mode must still strip member_number & digital_pass_url
    const detailsSnap = sanitizeDeskSnapshot({
      mode: 'details',
      member_number: 'CMD-1996-alex01',
      digital_pass_url: 'https://commander.smarter.poker/check-in/CMD-1996-alex01',
      first_name: 'Alex',
    });
    expect(detailsSnap.member_number).toBeNull();
    expect(detailsSnap.digital_pass_url).toBeNull();
  });
});

describe('6. Web Serial auto-reconnect helper', () => {
  it('returns null gracefully when preference is not enabled or navigator.serial is absent', async () => {
    const res = await autoReconnectDirectSerialScanner({ onScan: vi.fn() });
    expect(res).toBeNull();
    expect(DIRECT_SCANNER_PREF_KEY).toBe('commander_direct_serial_scanner_enabled');
  });
});

describe('7. Structural laws — shortcut burst guards, consumers, and bundle-budget invariants', () => {
  it('guards all 12 global keyboard shortcut files against isHardwareWedgeBurstActive', () => {
    const shortcutFiles = [
      'src/components/commander/shared/CommanderPowerHost.jsx',
      'src/components/commander/dashboard/DashboardPulseBar.jsx',
      'src/components/commander/floor/FloorQuickJumpBar.jsx',
      'src/components/commander/shared/StaffPinModal.jsx',
      'pages/commander/cashier.js',
      'src/components/commander/cashier/useCashierShortcuts.js',
      'pages/commander/close-day.js',
      'pages/commander/shift-handoff.js',
      'pages/commander/td/[tournamentId]/clock.js',
      'pages/commander/td/[tournamentId]/register.js',
      'pages/commander/tournaments/[id]/clock-display.js',
      'pages/commander/dealer/[tableNumber].js',
    ];
    for (const rel of shortcutFiles) {
      const src = read(rel);
      expect(src, `${rel} must guard keyboard shortcuts with isHardwareWedgeBurstActive (PIN pads: usePinPadKeys)`).toMatch(/isHardwareWedgeBurstActive|usePinPadKeys\(/);
    }
  });

  it('wires every new Wave 6 scan kind and feature to active runtime files', () => {
    const expectedFiles = [
      'pages/api/tournaments/satellite-voucher.js',
      'pages/api/receipts/sign-cashier.js',
      'src/components/commander/tables/FloorQrSpotlightBar.jsx',
      'src/components/commander/promotions/BbjTableShareScanner.jsx',
      'src/components/commander/print/PrintStationQrBar.jsx',
      'src/components/commander/settings/ComplianceScanAuditFleetPanel.jsx',
    ];
    for (const rel of expectedFiles) {
      expect(existsSync(join(ROOT, rel)), `${rel} must exist`).toBe(true);
    }

    const powerHost = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(powerHost).toContain('satellite_voucher');
    expect(powerHost).toContain('world_hub_profile');

    const tdPlayers = read('pages/commander/td/[tournamentId]/players.js');
    expect(tdPlayers).toContain('bounty_envelope');
    expect(tdPlayers).toContain('rapidKoMode');

    const verifyReceipt = read('pages/api/public/verify-receipt.js');
    expect(verifyReceipt).toContain("k === 'cashier'");
  });

  it('preserves bundle-budget structural invariants on tables.js and waitlistGameChoices.js', () => {
    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).not.toMatch(/from\s+['"][^'"]*hardwareWedge/);

    const waitlistChoicesSrc = read('src/lib/commander/waitlistGameChoices.js');
    expect(waitlistChoicesSrc).toContain('./waitEstimateClient');
    expect(waitlistChoicesSrc).not.toMatch(/from\s+['"]\.\/waitEstimate['"]/);
  });
});

describe('8. Forensic Hardening Laws — Permanent Regression Guards', () => {
  const prevSecret = process.env.COMMANDER_RECEIPT_SIGNING_SECRET;

  beforeEach(() => {
    process.env.COMMANDER_RECEIPT_SIGNING_SECRET = 'unit-test-wave6-signing-key-only';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.COMMANDER_RECEIPT_SIGNING_SECRET;
    else process.env.COMMANDER_RECEIPT_SIGNING_SECRET = prevSecret;
  });

  it('never coerces empty-string tierIndex to ti: 0 (top prize) in BOUNTY1 tokens', () => {
    const token = signBountyEnvelopeToken({
      envelopeCode: 'BOUNTY-rand-01',
      venueId: 990001,
      tournamentId: 'tourney-mb-01',
      tierIndex: '',
    });
    const verified = verifyBountyEnvelopeToken(token);
    expect(verified.valid).toBe(true);
    expect(verified.payload.ti).toBeUndefined();
  });

  it('never emits false-positive NO_TIME alert when time_balance_minutes is null or undefined', () => {
    const alertsNull = evaluateMemberScanAlerts({ id: 'm1', time_balance_minutes: null });
    const alertsUndef = evaluateMemberScanAlerts({ id: 'm2' });
    const alertsZero = evaluateMemberScanAlerts({ id: 'm3', time_balance_minutes: 0 });
    expect(alertsNull.some((a) => a.code === 'NO_TIME')).toBe(false);
    expect(alertsUndef.some((a) => a.code === 'NO_TIME')).toBe(false);
    expect(alertsZero.some((a) => a.code === 'NO_TIME')).toBe(true);
  });

  it('classifies custom W-2G / tax / payout print jobs as sensitive for Follow-Me Hold', () => {
    expect(isSensitivePrintJob({ job_type: 'w2g' })).toBe(true);
    expect(isSensitivePrintJob({ job_type: 'custom', payload: { receipts: [{ receipt_kind: 'w2g' }] } })).toBe(true);
    expect(isSensitivePrintJob({ job_type: 'custom', payload: { receipts: [{ receipt_kind: 'payout_w2g_slip' }] } })).toBe(true);
    expect(isSensitivePrintJob({ job_type: 'custom', payload: { receipts: [{ receipt_kind: 'member_card' }] } })).toBe(false);
  });

  it('locks down mystery-bounty replay stamping, cashier voided_at checks, and satellite CAS guards', () => {
    const mb = read('pages/api/tournaments/[id]/mystery-bounty.js');
    expect(mb).not.toContain('i === arr.length - 1');
    expect(mb).toContain('d?.id === result.draw.id');
    expect(mb).toContain('BOUNTY_TIER_MISMATCH');
    expect(mb).toContain('INVALID_BOUNTY_TIER');

    const vr = read('pages/api/public/verify-receipt.js');
    expect(vr).toContain('voided_at');
    expect(vr).toContain('Boolean(data.voided_at)');

    const sc = read('pages/api/receipts/sign-cashier.js');
    expect(sc).toContain('voided_at');
    expect(sc).toContain('Cannot Sign Receipt For Voided Transaction');

    const sv = read('pages/api/tournaments/satellite-voucher.js');
    expect(sv).toContain("neq('status', 'redeemed')");
    expect(sv).toContain('rollbackClaimedVoucher');

    const st = read('pages/api/tournaments/[id]/satellite-tickets.js');
    expect(st).toContain('SATELLITE_CONCURRENT_MODIFICATION');
  });

  it('locks down all UI/wiring forensic fixes against regression', () => {
    // 1. table-assignments.js uses assignmentRefresh.current?.refresh?.()
    const ta = read('pages/commander/table-assignments.js');
    expect(ta).not.toContain('assignmentRefresh.current?.()');
    expect(ta).toContain('assignmentRefresh.current?.refresh?.()');

    // 2. freerolls.js uses PATCH with qualification_id and broadcasts freeroll-attendance
    const fr = read('pages/commander/freerolls.js');
    expect(fr).toContain("method: 'PATCH'");
    expect(fr).toContain('qualification_id: matchedQual.id');
    expect(fr).toContain("broadcastChange('freeroll-attendance')");

    // 3. qr-code.js includes venue= on Seat Plaque URLs
    const qr = read('pages/commander/qr-code.js');
    expect(qr).toContain('venue=${encodeURIComponent(String(vid))}');
    expect(qr).toContain('venue=${encodeURIComponent(String(venueId))}');

    // 4. cashier.js calls signCashierReceiptUrl (/api/commander/receipts/sign-cashier) & guards modal ref
    const cashier = read('pages/commander/cashier.js');
    const cashierUtils = read('src/components/commander/cashier/cashierUtils.js');
    expect(read('src/components/commander/cashier/cashierChipActions.js')).toContain('signCashierReceiptUrl');
    expect(cashierUtils).toContain('/api/commander/receipts/sign-cashier');
    expect(cashier).toContain('seatOrTournModeRef.current');

    // 5. desk-display.js renders QR in checkin mode & members.js emits mode: 'checkin'
    const desk = read('pages/commander/desk-display.js');
    expect(desk).toContain("snap.mode !== 'complete' && snap.mode !== 'checkin'");
    const members = read('pages/commander/members.js');
    expect(members).toContain("mode: 'checkin'");
    expect(members).toContain('showAddModalRef.current || showScanModalRef.current');

    // 6. ComplianceScanAuditFleetPanel.jsx uses /api/commander/displays and sections (never /devices or bodyHtml)
    const fleet = read('src/components/commander/settings/ComplianceScanAuditFleetPanel.jsx');
    expect(fleet).toContain('/api/commander/displays');
    expect(fleet).not.toContain('/api/commander/devices');
    expect(fleet).not.toContain('bodyHtml');
    expect(fleet).toContain('sections:');

    // 7. CagePayoutsCard.jsx tracks lastHandledNonceRef and skips projected rows
    const cage = read('src/components/commander/tournaments/CagePayoutsCard.jsx');
    expect(cage).toContain('lastHandledNonceRef');
    expect(cage).toContain('!r.projected');

    // 8. staff-activity.js switches to audit tab and triggers fetchAuditLogsRef
    const staffAct = read('pages/commander/reports/staff-activity.js');
    expect(staffAct).toContain("setActiveTab('audit')");
    expect(staffAct).toContain('fetchAuditLogsRef.current?.');

    // 9. blockedScanAlert.js never falls back to free-text r?.detail for station comparison
    const bsa = read('src/lib/commander/blockedScanAlert.js');
    expect(bsa).not.toContain('|| r?.detail');

    // 10. hardwareWedge.js supports STAFF-, DLR-, EMP- in badge override
    const hw = read('src/lib/commander/hardwareWedge.js');
    expect(hw).toContain("['STAFF-', 'DLR-', 'EMP-']");
  });
});
