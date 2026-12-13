/**
 * Regression & Contract Suite — Socket Mobile S740 Bluetooth HID QR Scanner,
 * Front-Desk Snap-Open, Cashier Tournament Registration, and Table Tablet Camera Seating
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  classifyHardwareScan,
  createHardwareWedgeDetector,
  DEFAULT_MAX_INTERKEY_MS,
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
} from '../../src/lib/commander/hardwareWedge';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. Socket Mobile S740 Bluetooth HID & USB Keyboard Wedge Detector', () => {
  it('captures Bluetooth HID bursts (75-110ms/char) with interleaved Shift packets', () => {
    expect(DEFAULT_MAX_INTERKEY_MS).toBeGreaterThanOrEqual(120);
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scans.push(p) });

    let ts = 1000;
    const payload = 'https://commander.smarter.poker/check-in/CMD-1996-AbC12345';
    for (const ch of payload) {
      if (/[A-Z:/?]/.test(ch)) {
        // Socket Mobile S740 sends a Shift keydown HID packet before shifted chars
        detector.handleKeyDown({ key: 'Shift' }, (ts += 70));
      }
      detector.handleKeyDown({ key: ch }, (ts += 85));
    }
    const matched = detector.handleKeyDown({ key: 'Enter' }, (ts += 90));

    expect(matched).toBe(true);
    expect(scans).toHaveLength(1);
    expect(scans[0].kind).toBe('member_card');
    expect(scans[0].code).toBe('CMD-1996-AbC12345');
    expect(isMemberCardScan(scans[0])).toBe(true);
  });

  it('still ignores slow human typing (250ms/char)', () => {
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scans.push(p) });

    let ts = 5000;
    for (const ch of 'CMD-1996-ABC12345') {
      detector.handleKeyDown({ key: ch }, (ts += 250));
    }
    const matched = detector.handleKeyDown({ key: 'Enter' }, (ts += 250));

    expect(matched).toBe(false);
    expect(scans).toHaveLength(0);
  });

  it('auto-flushes structured Commander QR tokens without Enter via flushIfStructured, but rejects unstructured text', () => {
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scans.push(p) });

    let ts = 1000;
    for (const ch of 'CMD-1996-a1b2c3d4') {
      detector.handleKeyDown({ key: ch }, (ts += 40));
    }
    expect(detector.flushIfStructured()).toBe(true);
    expect(scans).toHaveLength(1);
    expect(scans[0].code).toBe('CMD-1996-a1b2c3d4');

    // Unstructured barcode_id or random words must NOT auto-flush without Enter
    ts = 5000;
    for (const ch of 'hellothere') {
      detector.handleKeyDown({ key: ch }, (ts += 40));
    }
    expect(detector.flushIfStructured()).toBe(false);
    expect(scans).toHaveLength(1);
  });

  it('classifies check-in URLs, CMD/STAFF/MBR/SP tokens, and strips control chars cleanly', () => {
    expect(classifyHardwareScan('  \x02CMD-1996-a1b2c3d4\x03 ').code).toBe('CMD-1996-a1b2c3d4');
    expect(classifyHardwareScan('https://smarter.poker/commander/check-in/STAFF-101-deadbeef').code).toBe('STAFF-101-deadbeef');
    expect(classifyHardwareScan('https://commander.smarter.poker/commander/members?code=MBR-4421').code).toBe('MBR-4421');
  });
});

describe('2. Front Desk Snap-Open, Cashier Tournament Flow, and Table Tablet Camera Seating Contracts', () => {
  it('CommanderPowerHost uses capture-phase attachWindowHardwareWedge and snaps unhandled member scans to /commander/members/[id]', () => {
    const src = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).toContain('attachWindowHardwareWedge');
    expect(src).toContain('/api/commander/members/scan');
    expect(src).toContain('/commander/members/${encodeURIComponent(scannedMember.id)}');
    expect(src).toContain('HARDWARE_SCAN_EVENT');
  });

  it('Members page snaps open to /commander/members/[id] on wedge scan, Search Enter, and ScanMemberModal match', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain('HARDWARE_SCAN_EVENT');
    expect(src).toContain('setShowScanModal(false)');
    expect(src).toContain('/commander/members/${encodeURIComponent(scanned.id)}');
    expect(src).toContain('onMemberFound={handleScanMemberFound}');
  });

  it('Cashier page pulls player account AND auto-opens Tournament Registration on QR scan', () => {
    const cashier = read('pages/commander/cashier.js');
    expect(cashier).toContain('selectMember(scannedMember, { fromQrScan: true })');
    expect(cashier).toContain("setSeatOrTournMode('register_tournament')");
    expect(cashier).toContain('onChangeMode={setSeatOrTournMode}');

    const modal = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(modal).toContain('onChangeMode');
    expect(modal).toContain('Tournament Registration');
    expect(modal).toContain('Seat In Cash Game');
  });

  it('Table Tablet (/commander/tablet/[tableNumber]) exposes Sit Player camera QR modal and empty-seat tap', () => {
    const tablet = read('pages/commander/tablet/[tableNumber].js');
    expect(tablet).toContain('TabletSeatScanModal');
    expect(tablet).toContain('Sit Player');
    expect(tablet).toContain('setSeatScanTarget(seat.number)');

    const modal = read('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(modal).toContain('id="tablet-seat-scan-modal"');
    expect(modal).toContain('decodeQrFromSource');
    expect(modal).toContain('ensureQrFallbackInstalled');
    expect(modal).toContain('/api/commander/dealer/player-scan-in');
    expect(modal).toContain('attachWindowHardwareWedge');
    expect(modal).toContain('Flip Camera');

    const registry = read('src/components/commander/shared/staffRouteRegistry.js');
    expect(registry).toContain("'tablet-seat-scan-modal'");
  });

  it('Dealer Tablet attaches video stream via useEffect (no null-ref black camera), auto-starts camera, and mounts standalone wedge', () => {
    const dealer = read('pages/commander/dealer/[tableNumber].js');
    expect(dealer).toContain('attachWindowHardwareWedge');
    expect(dealer).toContain('Flip Camera');
    expect(dealer).toContain('videoEl.srcObject = streamRef.current');
    expect(dealer).not.toMatch(/if\s*\(\s*videoRef\.current\s*\)\s*\{\s*videoRef\.current\.srcObject\s*=\s*stream;\s*await videoRef\.current\.play\(\);\s*\}\s*\n\s*setScanning\(true\)/);
  });

  it('SeatActionDrawer, Comps, Time Billing, and Kiosk all support QR scanning seamlessly', () => {
    expect(read('src/components/commander/tables/SeatActionDrawer.jsx')).toContain('Sit Player By Member QR');
    expect(read('src/components/commander/tables/SeatActionDrawer.jsx')).toContain('/api/commander/dealer/player-scan-in');
    expect(read('pages/commander/comps.js')).toContain('HARDWARE_SCAN_EVENT');
    expect(read('pages/commander/time-billing.js')).toContain('HARDWARE_SCAN_EVENT');
    expect(read('pages/commander/kiosk.js')).toContain('attachWindowHardwareWedge');
  });

  it('player-scan-in API supports paired table tablet credentials locked strictly to caller.device.table_number', () => {
    const apiSrc = read('pages/api/dealer/player-scan-in.js');
    expect(apiSrc).toContain('resolveFloorCaller');
    expect(apiSrc).toContain('DEVICE_CREDENTIAL_HEADER');
    expect(apiSrc).toContain('WRONG_TABLE');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('checkMemberScanEligibility');
  });

  it('audit regressions stay permanently closed (silent serial/flatbed reconnect, SatinButton variant, SatinChip selected, tournament register payload, live currentTarget.value)', () => {
    // 1. Silent auto-reconnect prevents "Scanner Port Is Busy Or Disconnected" toast spam on /commander/members
    expect(read('vendor/commander-shared/src/lib/idscan/serialScanner.mjs')).toContain('openPort(chosen, baudRate, { silent: true })');
    expect(read('vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs')).toContain('openDevice(chosen, { silent: true })');

    // 2. SatinButton uses variant= (never tone=), SatinChip uses selected= (never active=)
    const tabletModal = read('src/components/commander/tablets/TabletSeatScanModal.jsx');
    const cashierModal = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(tabletModal).not.toMatch(/<SatinButton[^>]*\btone=/);
    expect(cashierModal).not.toMatch(/<SatinButton[^>]*\btone=/);
    expect(cashierModal).not.toMatch(/<SatinChip[^>]*\bactive=/);

    // 3. Cashier tournament register sends player_id + player_name (what /api/tournaments/[id]/register reads)
    expect(cashierModal).toContain('player_id:');
    expect(cashierModal).toContain('player_name: playerDisplayName');
    expect(read('pages/commander/cashier.js')).toContain('handleScanResultRef.current?.(val)');

    // 4. All QR inputs read live e.currentTarget.value on Enter and respect defaultPrevented
    expect(read('pages/commander/members.js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/members.js')).toContain('event?.defaultPrevented');
    expect(read('src/components/commander/cashier/CashierSecondaryModals.jsx')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/td/[tournamentId]/register.js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/kiosk.js')).toContain('handleScanCheckIn(e.currentTarget.value)');
    expect(read('vendor/commander-shared/src/components/commander/members/ScanMemberModal.jsx')).toContain('e.currentTarget?.value');

    // 5. Consecutive QR scans on /commander/members/[id] clear prior member state cleanly
    expect(read('pages/commander/members/[id].js')).toContain('setMember(null);');
  });
});

describe('3. Paired Table Tablet Auth Enforcement on POST /api/commander/dealer/player-scan-in', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('refuses a paired table tablet attempting to seat a player on a different table (403 WRONG_TABLE)', async () => {
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: () => 'test-service-role-key',
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({}),
    }));
    vi.doMock('../../src/lib/commander/deviceCredential', () => ({
      DEVICE_CREDENTIAL_HEADER: 'x-device-credential',
      resolveFloorCaller: vi.fn(async () => ({
        kind: 'device',
        venue_id: 1996,
        device: { kind: 'tablet', table_number: 5, venue_id: 1996 },
      })),
    }));

    const { default: handler } = await import('../../pages/api/dealer/player-scan-in.js');
    const req = {
      method: 'POST',
      headers: { 'x-device-credential': 'signed-tablet-token' },
      body: { qr_code: 'CMD-1996-a1b2c3d4', table_number: 7, seat_number: 2, venue_id: 1996 },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body?.code).toBe('WRONG_TABLE');
  });
});
