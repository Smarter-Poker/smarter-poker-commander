/**
 * Wave 7 QR & Hardware Ecosystem — Permanent Hardening & Wiring Laws
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  signCustodyTicketToken,
  verifyCustodyTicketToken,
  signScanReconciliationDigest,
} from '../../src/lib/commander/receiptVerification';
import {
  classifyHardwareScan,
  parseSeatPlaqueScan,
  isSeatPlaqueScan,
  extractCustodyTicketToken,
  isCustodyTicketScan,
  getActiveDirectSerialScanners,
} from '../../src/lib/commander/hardwareWedge';
import {
  evaluateScanVelocityLock,
  clearScanVelocityLock,
  resetCardSharingTrackerForTests,
  VELOCITY_CARD_LOCK_THRESHOLD,
} from '../../src/lib/commander/blockedScanAlert';
import {
  SCAN_AUDIO_PACKS,
  getScanAudioPrefs,
  setScanAudioPrefs,
} from '../../src/lib/commander/scanFeedback';
import {
  SANDBOX_SCAN_FIXTURES,
  resolveSandboxScanFixture,
  evaluateCertificationDrill,
} from '../../src/lib/commander/sandboxMode';
import { OFFLINE_ACTION_ROUTE_MAP } from '../../src/lib/commander/offlineQueue';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave 7 QR Ecosystem — Crypto, Security, Hardware & Wiring Laws', () => {
  const prevEnv = {
    COMMANDER_STAFF_SESSION_SECRET: process.env.COMMANDER_STAFF_SESSION_SECRET,
    COMMANDER_RECEIPT_SIGNING_KEYS: process.env.COMMANDER_RECEIPT_SIGNING_KEYS,
    COMMANDER_RECEIPT_ACTIVE_KID: process.env.COMMANDER_RECEIPT_ACTIVE_KID,
    COMMANDER_STAFF_SESSION_SECRET_PREVIOUS: process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS,
  };

  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave7-primary-secret-0123456789abcdef';
    delete process.env.COMMANDER_RECEIPT_SIGNING_KEYS;
    delete process.env.COMMANDER_RECEIPT_ACTIVE_KID;
    delete process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS;
    resetCardSharingTrackerForTests();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetCardSharingTrackerForTests();
  });

  it('supports zero-downtime kid signing key rotation across v1 receipts and CUST1 custody tickets', () => {
    // 1. Mint token on primary k1
    const legacyToken = signReceiptVerificationToken({ kind: 'hh', id: 'hh-100', venueId: 42, amount: 500 });
    const legacyCheck = verifyReceiptVerificationToken(legacyToken);
    expect(legacyCheck.valid).toBe(true);
    expect(legacyCheck.payload).toEqual({ k: 'hh', id: 'hh-100', v: 42, a: 50000 });

    // 2. Rotate active key to k2 while retaining k1 in ring
    process.env.COMMANDER_RECEIPT_SIGNING_KEYS = JSON.stringify({
      k2: 'wave7-rotated-secret-k2-9876543210',
    });
    const newToken = signReceiptVerificationToken({ kind: 'jackpot', id: 'jp-200', venueId: 42, amount: 2500 });
    const newCheck = verifyReceiptVerificationToken(newToken);
    expect(newCheck.valid).toBe(true);
    expect(newCheck.kid).toBe('k2');
    expect(newCheck.rotatedKeyUsed).toBe(false);

    // 3. Old k1 token STILL verifies with rotatedKeyUsed = true
    const oldAfterRotation = verifyReceiptVerificationToken(legacyToken);
    expect(oldAfterRotation.valid).toBe(true);
    expect(oldAfterRotation.kid).toBe('k1');
    expect(oldAfterRotation.rotatedKeyUsed).toBe(true);

    // 4. CUST1 custody ticket signing + verification
    const custToken = signCustodyTicketToken({
      id: 'fill-9001',
      type: 'table_fill',
      venueId: 42,
      tableNumber: 7,
      amount: 1500,
    });
    expect(custToken.startsWith('CUST1.')).toBe(true);
    const custCheck = verifyCustodyTicketToken(custToken);
    expect(custCheck.valid).toBe(true);
    expect(custCheck.payload).toEqual({
      id: 'fill-9001',
      t: 'table_fill',
      v: 42,
      tb: 7,
      a: 150000,
    });

    // 5. Reconciliation digest witness
    const witness = signScanReconciliationDigest('{"venue_id":42,"total":15}');
    expect(witness.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(witness.signature.length).toBeGreaterThan(20);
    expect(witness.kid).toBe('k2');
  });

  it('classifies Seat Plaque QRs and Custody Ticket QRs cleanly in hardwareWedge', () => {
    const urlPlaque = classifyHardwareScan('https://commander.smarter.poker/commander/player/7?venue=1996&seat=4');
    expect(isSeatPlaqueScan(urlPlaque)).toBe(true);
    expect(urlPlaque.seatPlaque).toMatchObject({ venueId: '1996', tableNumber: 7, seatNumber: 4 });

    const compactPlaque = parseSeatPlaqueScan('SEAT-1996-12-9');
    expect(compactPlaque).toMatchObject({ venueId: '1996', tableNumber: 12, seatNumber: 9 });

    const custToken = signCustodyTicketToken({ id: 'drop-4', type: 'drop_box', venueId: 1996, tableNumber: 4, amount: 0 });
    const custScan = classifyHardwareScan(custToken);
    expect(isCustodyTicketScan(custScan)).toBe(true);
    expect(extractCustodyTicketToken(custToken)).toBe(custToken);

    const legacyFill = classifyHardwareScan('FILL-1996-0042');
    expect(isCustodyTicketScan(legacyFill)).toBe(true);

    expect(Array.isArray(getActiveDirectSerialScanners())).toBe(true);
  });

  it('triggers Velocity Anomaly Auto-Lock on rapid burst and unlocks cleanly with manager override', async () => {
    const fakeSb = null;
    const now = Date.now();
    let last = { locked: false };
    for (let i = 0; i < VELOCITY_CARD_LOCK_THRESHOLD; i += 1) {
      last = await evaluateScanVelocityLock(fakeSb, {
        venueId: 1996,
        memberId: 'mem-burst-1',
        stationId: 'desk-1',
        nowMs: now + i * 500,
      });
    }
    expect(last.locked).toBe(true);
    expect(last.code).toBe('CARD_VELOCITY_LOCKED');
    expect(last.requiresManagerOverride).toBe(true);

    // Subsequent scan remains locked
    const stillLocked = await evaluateScanVelocityLock(fakeSb, {
      venueId: 1996,
      memberId: 'mem-burst-1',
      stationId: 'desk-1',
      nowMs: now + 5000,
    });
    expect(stillLocked.locked).toBe(true);

    // Manager override unlocks immediately
    const unlocked = await evaluateScanVelocityLock(fakeSb, {
      venueId: 1996,
      memberId: 'mem-burst-1',
      stationId: 'desk-1',
      overrideGranted: true,
      nowMs: now + 6000,
    });
    expect(unlocked.locked).toBe(false);
    expect(unlocked.unlockedByOverride).toBe(true);
    expect(clearScanVelocityLock({ venueId: 1996, memberId: 'mem-burst-1' })).toBe(false);
  });

  it('exposes role audio packs, sandbox scan fixtures, scanner certification drill, and offline checkin map', () => {
    expect(Object.keys(SCAN_AUDIO_PACKS)).toEqual(
      expect.arrayContaining(['default', 'front_desk', 'cage', 'floor', 'dealer', 'td', 'loud_room', 'quiet_vip'])
    );
    expect(getScanAudioPrefs()).toHaveProperty('loudRoomFlash');
    expect(setScanAudioPrefs({ audioPack: 'loud_room', loudRoomFlash: true }).audioPack).toBe('loud_room');

    expect(Object.keys(SANDBOX_SCAN_FIXTURES).length).toBeGreaterThanOrEqual(6);
    expect(resolveSandboxScanFixture('CMD-SANDBOX-EXCLUDED')).toMatchObject({
      outcome: 'blocked',
      blockCode: 'SELF_EXCLUDED',
      isSandbox: true,
    });
    const drill = evaluateCertificationDrill('scanner_certification', [
      'scan_active_member',
      'scan_vip_member',
      'scan_blocked_exclusion',
      'scan_seat_plaque',
    ]);
    expect(drill.passed).toBe(true);
    expect(OFFLINE_ACTION_ROUTE_MAP.member_checkin).toBe('/api/commander/members/checkin');
  });

  it('permanently wires all Wave 7 APIs, security doors, and UI workflows', () => {
    // New safe APIs exist & enforce guardStaff + denyCrossVenue
    for (const apiPath of [
      'pages/api/reports/scan-reconciliation.js',
      'pages/api/reports/scanner-health.js',
      'pages/api/custody/sign-ticket.js',
    ]) {
      const src = readRepo(apiPath);
      expect(src).toContain('guardStaff');
      expect(src).toContain('denyCrossVenue');
    }

    // Security doors enforce unified compliance + alerts + velocity lock
    expect(readRepo('pages/api/members/scan.js')).toContain('evaluateScanVelocityLock');
    expect(readRepo('pages/api/members/checkin.js')).toContain('emitBlockedScanSecurityAlert');
    expect(readRepo('pages/api/kiosk/buy-time.js')).toContain('checkMemberScanEligibility');
    expect(readRepo('pages/api/comps/kiosk-redeem.js')).toContain('emitBlockedScanSecurityAlert');

    // UI wiring invariants
    expect(readRepo('src/components/commander/scanner/ScanResultHud.jsx')).toContain('commander-compliance-hard-stop');
    expect(readRepo('src/components/commander/scanner/ScanResultHud.jsx')).toContain('commander-loud-room-flash');
    expect(readRepo('src/components/commander/shared/CommanderPowerHost.jsx')).toContain('resolveSandboxScanFixture');
    expect(readRepo('src/components/commander/tables/FloorQrSpotlightBar.jsx')).toContain('isSeatPlaqueScan');
    expect(readRepo('src/components/commander/cashier/ChipFillRunnerDrawer.jsx')).toContain('isCustodyTicketScan');
    expect(readRepo('pages/commander/td/[tournamentId]/register.js')).toContain('td-rush-checkin-toggle');
    expect(readRepo('pages/commander/qr-code.js')).toContain('VenueCalibrationSheetPanel');
    expect(readRepo('pages/commander/high-hands.js')).toContain('SignedPromoPassModal');
    expect(readRepo('pages/commander/comps.js')).toContain('QuickCompSpendModal');
    expect(readRepo('pages/commander/reports/staff-activity.js')).toContain('SignedScanReconciliationPanel');
    expect(readRepo('pages/commander/system-info.js')).toContain('VenueScannerHealthDashboard');
    expect(readRepo('pages/commander/floor.js')).toContain('TableConciergeQueuePanel');
    expect(readRepo('pages/commander/kiosk.js')).toContain('kiosk-checkin-join-game-cta');
    expect(readRepo('pages/commander/dealer/[tableNumber].js')).toContain('Hands-Free Always-Armed Player QR Seat-In');
    expect(readRepo('src/components/commander/cashier/PrintMemberCardModal.jsx')).toContain('revoke-reissue-lost-card-btn');
    expect(readRepo('pages/commander/pass/[token].js')).toContain('digital-member-pass-homescreen-guide');
  });
});
