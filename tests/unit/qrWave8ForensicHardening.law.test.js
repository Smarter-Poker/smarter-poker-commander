import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  signCustodyTicketToken,
  verifyCustodyTicketToken,
  signSeatReadyPassToken,
  verifySeatReadyPassToken,
} from '../../src/lib/commander/receiptVerification';
import {
  classifyHardwareScan,
  normalizeHardwareToken,
} from '../../src/lib/commander/hardwareWedge';
import { evaluateSisterClubExclusion } from '../../src/lib/commander/sisterClubFederation';
import { sanitizeMemberForScanCache } from '../../src/lib/commander/scanCache';
import { resolveSandboxScanFixture } from '../../src/lib/commander/sandboxMode';

const REPO_ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const ORIG_ENV = {
  COMMANDER_STAFF_SESSION_SECRET: process.env.COMMANDER_STAFF_SESSION_SECRET,
  COMMANDER_STAFF_SESSION_SECRET_PREVIOUS: process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS,
  COMMANDER_RECEIPT_SIGNING_KEYS: process.env.COMMANDER_RECEIPT_SIGNING_KEYS,
  COMMANDER_RECEIPT_ACTIVE_KID: process.env.COMMANDER_RECEIPT_ACTIVE_KID,
};

afterEach(() => {
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('QR Wave 8 Forensic Hardening Laws (Zero-Regression Guarantees)', () => {
  it('zero-downtime rotation: tokens signed under old primary secret verify when moved to COMMANDER_STAFF_SESSION_SECRET_PREVIOUS', () => {
    const oldSecret = 'test-rotation-old-secret-0123456789abcdef';
    const newSecret = 'test-rotation-new-secret-fedcba9876543210';
    process.env.COMMANDER_STAFF_SESSION_SECRET = oldSecret;
    delete process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS;
    delete process.env.COMMANDER_RECEIPT_SIGNING_KEYS;
    delete process.env.COMMANDER_RECEIPT_ACTIVE_KID;

    const receiptTok = signReceiptVerificationToken({ kind: 'cashier', id: 'tx-rot-1', venueId: 101, amountCents: 25000 });
    const custodyTok = signCustodyTicketToken({ type: 'table_fill', id: 'fill-rot-1', venueId: 101, tableNumber: 4, amountCents: 100000 });
    const seatReadyTok = signSeatReadyPassToken({ waitlistId: 'wl-rot-1', venueId: 101, tableNumber: 4, ttlSeconds: 600 });

    // Rotate: old secret -> _PREVIOUS, new secret -> primary
    process.env.COMMANDER_STAFF_SESSION_SECRET = newSecret;
    process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS = oldSecret;

    const vReceipt = verifyReceiptVerificationToken(receiptTok);
    expect(vReceipt.valid).toBe(true);
    expect(vReceipt.rotatedKeyUsed).toBe(true);

    const vCustody = verifyCustodyTicketToken(custodyTok);
    expect(vCustody.valid).toBe(true);
    expect(vCustody.rotatedKeyUsed).toBe(true);

    const vSeatReady = verifySeatReadyPassToken(seatReadyTok);
    expect(vSeatReady.valid).toBe(true);
    expect(vSeatReady.rotatedKeyUsed).toBe(true);
  });

  it('receiptVerification fails closed on malformed keyring JSON, unknown active kid, null options, NaN time, and negative string venueId', () => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-secret-fail-closed-0123456789abcdef';
    const tok = signSeatReadyPassToken({ waitlistId: 'wl-1', venueId: 42, tableNumber: 3, ttlSeconds: 0 });
    // ttlSeconds: 0 must clamp to 60s (not default to 900s)
    const nowSec = Math.floor(Date.now() / 1000);
    const ok = verifySeatReadyPassToken(tok, null);
    expect(ok.valid).toBe(true);
    expect(ok.payload.exp - nowSec).toBeLessThanOrEqual(65);

    // NaN nowMs must fail closed (never fail open on expiry)
    expect(verifySeatReadyPassToken(tok, { nowMs: Number.NaN })).toEqual({ valid: false, reason: 'INVALID_TIME' });

    // Negative / float string venueId rejected consistently with numeric
    expect(() => signSeatReadyPassToken({ waitlistId: 'wl-2', venueId: '-1' })).toThrow();
    expect(() => signSeatReadyPassToken({ waitlistId: 'wl-2', venueId: '1.5' })).toThrow();

    // Malformed COMMANDER_RECEIPT_SIGNING_KEYS JSON fails closed
    process.env.COMMANDER_RECEIPT_SIGNING_KEYS = '{bad-json';
    expect(() => signSeatReadyPassToken({ waitlistId: 'wl-3', venueId: 42 })).toThrow();
    delete process.env.COMMANDER_RECEIPT_SIGNING_KEYS;

    // Unknown COMMANDER_RECEIPT_ACTIVE_KID fails closed
    process.env.COMMANDER_RECEIPT_ACTIVE_KID = 'nonexistent-kid';
    expect(() => signSeatReadyPassToken({ waitlistId: 'wl-4', venueId: 42 })).toThrow();
  });

  it('hardwareWedge priority, SEAT-MOVE isolation, S740 command barcode filtering, and noise normalization', () => {
    // v1 SEAT-MOVE with 2-digit memberId must NEVER be hijacked as seat_plaque
    const moveScan = classifyHardwareScan('SEAT-MOVE-101-2-5-3-12');
    expect(moveScan.kind).toBe('seat_transfer');

    // URL with both ?code= and ?seat_ready= must classify as seat_ready_pass (not member_card)
    const fakeSr = 'SEATREADY1.eyJ3aWQiOiIxIn0.abcdefghijklmnop123456';
    const urlScan = classifyHardwareScan(`https://commander.smarter.poker/commander/waitlist/status/1?code=CMD-101-abc&seat_ready=${fakeSr}`);
    expect(urlScan.kind).toBe('seat_ready_pass');

    // S740 command barcode must classify as scanner_command (never member_card or raw_scan)
    expect(classifyHardwareScan('#FNB00F40001#').kind).toBe('scanner_command');

    // Noise stripping & prefix casing for CUST1, SEATREADY1, GUEST-DEALER, V1
    expect(normalizeHardwareToken('?cust1.abc12345.def1234567890123456')).toBe('CUST1.abc12345.def1234567890123456');
    expect(normalizeHardwareToken(']seatready1.abc12345.def1234567890123456')).toBe('SEATREADY1.abc12345.def1234567890123456');
    expect(normalizeHardwareToken('~guest-dealer.abc.def')).toBe('GUEST-DEALER.abc.def');
    expect(normalizeHardwareToken('V1.abc12345.def1234567890123456')).toBe('v1.abc12345.def1234567890123456');

    const wedgeSrc = readRepo('src/lib/commander/hardwareWedge.js');
    expect(wedgeSrc).toContain("'seat_plaque'");
    expect(wedgeSrc).toContain("'custody_ticket'");
    expect(wedgeSrc).toContain("'seat_ready_pass'");
    expect(wedgeSrc).toContain("'GUEST-DEALER.'");
  });

  it('CommanderPowerHost & ScanResultHud enforce hard-stop non-auto-dismiss, scan overwrite lock, MTL audio, offline safety, and full scan routing', () => {
    const hostSrc = readRepo('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(hostSrc).toContain('if (isHardStopHud(scanHud)) return undefined');
    expect(hostSrc).toContain('if (hardStopActiveRef.current)');
    expect(hostSrc).toContain("parsed?.kind === 'scanner_command'");
    expect(hostSrc).toContain('isSeatReadyPassScan(parsed)');
    expect(hostSrc).toContain('isCustodyTicketScan(parsed)');
    expect(hostSrc).toContain('isBountyEnvelopeScan(parsed)');
    expect(hostSrc).toContain('isSeatPlaqueScan(parsed)');
    expect(hostSrc).toContain("parsed.kind === 'seat_transfer'");
    expect(hostSrc).toContain("parsed.kind === 'bag_tag'");
    expect(hostSrc).toContain('TITLE31_APPROACHING_MTL');
    expect(hostSrc).toContain('TITLE31_APPROACHING_CTR');
    expect(hostSrc).toContain('snap.member.is_banned || snap.member.self_excluded');
    expect(hostSrc).toContain('enqueueIdbMutation');

    const hudSrc = readRepo('src/components/commander/scanner/ScanResultHud.jsx');
    expect(hudSrc).toContain("'MEMBER_BANNED'");
  });

  it('Wave 7/8 critical crash, schema, print, promo QR, idempotency, Title 31, federation, BLE, and sandbox fixes remain intact', () => {
    // 1. ChipFillRunnerDrawer TDZ crash fixed: notify declared BEFORE HARDWARE_SCAN_EVENT useEffect
    const drawerSrc = readRepo('src/components/commander/cashier/ChipFillRunnerDrawer.jsx');
    expect(drawerSrc.indexOf('const notify = useCallback')).toBeGreaterThan(-1);
    expect(drawerSrc.indexOf('const notify = useCallback')).toBeLessThan(drawerSrc.indexOf('HARDWARE_SCAN_EVENT, onCustodyScan'));

    // 2. sign-ticket.js includes NOT NULL message column
    const custodyApi = readRepo('pages/api/custody/sign-ticket.js');
    expect(custodyApi).toContain('message: handoffMessage');

    // 3. scanner-health.js queries commander_table_displays and reads avg_interkey_ms
    const healthApi = readRepo('pages/api/reports/scanner-health.js');
    expect(healthApi).toContain("'commander_table_displays'");
    expect(healthApi).not.toContain("'commander_displays'");
    expect(healthApi).toContain('meta.avg_interkey_ms');

    // 4. SignedScanReconciliationPanel uses title (not heading) for openPrintReport
    const reconSrc = readRepo('src/components/commander/reports/SignedScanReconciliationPanel.jsx');
    expect(reconSrc).toContain("title: 'Cryptographic Witness'");
    expect(reconSrc).not.toContain("heading: 'Cryptographic Witness'");

    // 5. high-hands.js wires verification_url & verification_qr_data_url to SignedPromoPassModal
    const hhSrc = readRepo('pages/commander/high-hands.js');
    expect(hhSrc).toContain('promoPassHand.verification_url');
    expect(hhSrc).toContain('promoPassHand.verification_qr_data_url');

    // 6. QuickCompSpendModal updates comp_balance & guards defaultPrevented
    const compSrc = readRepo('src/components/commander/comps/QuickCompSpendModal.jsx');
    expect(compSrc).toContain('if (ev?.defaultPrevented) return');
    expect(compSrc).toContain('comp_balance: Number(json.data.new_balance)');

    // 7. checkin.js scopes idempotency key AFTER denyCrossVenue & wires federation
    const checkinSrc = readRepo('pages/api/members/checkin.js');
    expect(checkinSrc.indexOf('denyCrossVenue')).toBeLessThan(checkinSrc.indexOf('scopedIdempotencyKey'));
    expect(checkinSrc).toContain('evaluateSisterClubExclusion');

    // 8. buy-time.js enforces Mode 1 idempotency
    const buyTimeSrc = readRepo('pages/api/kiosk/buy-time.js');
    expect(buyTimeSrc).toContain('recentCreditTransfers');

    // 9. members/scan.js escapes ILIKE, filters cash-only, excludes chip fills, returns top-level title31_rolling_24h
    const scanSrc = readRepo('pages/api/members/scan.js');
    expect(scanSrc).toContain('escapedFullName');
    expect(scanSrc).toContain("pm !== 'cash'");
    expect(scanSrc).toContain('[CHIP FILL]');
    expect(scanSrc).toContain('title31_rolling_24h: title31Rolling24h');
    const cached = sanitizeMemberForScanCache({ id: 'm-1', title31_rolling_24h: { max_side: 3000 } });
    expect(cached.title31_rolling_24h).toEqual({ max_side: 3000 });

    // 10. Sister-club federation skips 'cancelled' and is wired into memberQrLookup & self-exclusion
    expect(evaluateSisterClubExclusion({
      exclusions: [{ venue_id: 1, exclusion_status: 'cancelled', scope: 'network' }],
      venueId: 1,
    }).excluded).toBe(false);
    expect(readRepo('src/lib/commander/memberQrLookup.js')).toContain('evaluateSisterClubExclusion');
    expect(readRepo('pages/api/compliance/self-exclusion.js')).toContain('sister_clubs');

    // 11. BLE GATT battery cleans up on unmount & partial failure
    expect(readRepo('src/lib/commander/bleScannerBattery.js')).toContain('stopNotifications');
    expect(readRepo('src/components/commander/settings/VenueScannerHealthDashboard.jsx')).toContain('bleConnRef');

    // 12. SEATREADY1 minted before SMS with ?k= and verified by verify-seat-ready.js
    const callSrc = readRepo('pages/api/waitlist/call.js');
    expect(callSrc.indexOf('signSeatReadyPassToken(')).toBeLessThan(callSrc.indexOf('recordSeatSms('));
    expect(callSrc).toContain('?k=${encodeURIComponent(selfToken)}&seat_ready=');
    expect(readRepo('pages/api/waitlist/verify-seat-ready.js')).toContain('verifySeatReadyPassToken');

    // 13. Sandbox SEAT-1-4-6 resolves as Seat Plaque (not Jordan Taylor)
    const seatFx = resolveSandboxScanFixture('SEAT-1-4-6');
    expect(seatFx.seatPlaque).toEqual({ venueId: '1', tableNumber: 4, seatNumber: 6 });
  });
});
