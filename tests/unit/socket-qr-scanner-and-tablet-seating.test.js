/**
 * Regression & Contract Suite - Socket Mobile S740 Bluetooth HID QR Scanner,
 * Multi-Line AAMVA PDF417, Face-Match HUD, Code 128B Setup Barcodes,
 * Waitlist/Cashier/Comps/Time/TD/Staff Flows, and Table Tablet Transfers
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSeatTransferToken,
  classifyHardwareScan,
  createHardwareWedgeDetector,
  DEFAULT_MAX_INTERKEY_MS,
  DIRECT_SCANNER_PREF_KEY,
  HARDWARE_SCAN_EVENT,
  isDriverLicenseScan,
  isHardwareWedgeIgnoredTarget,
  isMemberCardScan,
  isSeatTransferScan,
  isStaffBadgeScan,
  normalizeHardwareToken,
  parseSeatTransferToken,
} from '../../src/lib/commander/hardwareWedge';
import {
  evaluateMemberScanAlerts,
  getLocalScannerTestResult,
  getScanAudioPrefs,
  isInQuietHours,
  recordLocalScannerTestResult,
  SCAN_TELEMETRY_EVENT_TYPES,
  setScanAudioPrefs,
} from '../../src/lib/commander/scanFeedback';
import {
  clearMemoryScanCache,
  getCachedMemberScan,
  invalidateMemberScanCache,
  putCachedMemberScan,
  sanitizeMemberForScanCache,
  syncScanCacheScope,
} from '../../src/lib/commander/scanCache';
import { emitBlockedScanSecurityAlert } from '../../src/lib/commander/blockedScanAlert';
import { isCameraStreamLive, releaseCameraStream } from '../../src/lib/commander/cameraLifecycle';
import { normalizeReceiptKind } from '../../src/lib/commander/receiptVerification';
import { encodeCode128B, buildCode128Svg } from '../../src/lib/commander/code128Svg';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. Socket Mobile S740 Bluetooth HID & USB Keyboard Wedge Detector', () => {
  it('captures Bluetooth HID bursts (75-110ms/char) with interleaved Shift packets and emits timing stats', () => {
    expect(DEFAULT_MAX_INTERKEY_MS).toBeGreaterThanOrEqual(120);
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scans.push(p) });

    let ts = 1000;
    const payload = 'https://commander.smarter.poker/check-in/CMD-1996-AbC12345';
    for (const ch of payload) {
      if (/[A-Z:/?]/.test(ch)) {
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
    expect(scans[0].stats.charCount).toBe(payload.length);
    expect(scans[0].stats.endedWithEnter).toBe(true);
    expect(scans[0].stats.avgInterKeyMs).toBeGreaterThan(0);
  });

  it('captures multi-line AAMVA PDF417 driver license bursts without splitting on embedded Enter keys', () => {
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scans.push(p) });
    const lines = [
      '@',
      'ANSI 636014080001DL00410099DLDAQNV778899',
      'DCSRIVERA',
      'DACMAYA',
      'DBB04181992',
      'DAJNV',
    ];
    let ts = 2000;
    for (const line of lines) {
      for (const ch of line) {
        detector.handleKeyDown({ key: ch }, (ts += 20));
      }
      detector.handleKeyDown({ key: 'Enter' }, (ts += 20));
    }
    expect(scans).toHaveLength(0); // Still buffering until idle flush
    expect(detector.flushIfStructured(ts + 350)).toBe(true);
    expect(scans).toHaveLength(1);
    expect(scans[0].kind).toBe('aamva_id');
    expect(isDriverLicenseScan(scans[0])).toBe(true);
    expect(scans[0].firstName).toBe('MAYA');
    expect(scans[0].lastName).toBe('RIVERA');
    expect(scans[0].idNumber).toBe('NV778899');
  });

  it('enforces duplicate-scan cooldown within 1500ms and invokes onDuplicate instead of double-firing', () => {
    const scans = [];
    const dupes = [];
    const detector = createHardwareWedgeDetector({
      onScan: (p) => scans.push(p),
      onDuplicate: (p) => dupes.push(p),
      duplicateWindowMs: 1500,
    });
    const sendBurst = (startTs) => {
      let ts = startTs;
      for (const ch of 'CMD-1996-DUP12345') {
        detector.handleKeyDown({ key: ch }, (ts += 25));
      }
      detector.handleKeyDown({ key: 'Enter' }, (ts += 25));
      return ts;
    };
    const end1 = sendBurst(1000);
    sendBurst(end1 + 400); // within 1500ms -> duplicate
    sendBurst(end1 + 2200); // after 1500ms -> allowed again

    expect(scans).toHaveLength(2);
    expect(dupes).toHaveLength(1);
    expect(dupes[0].isDuplicate).toBe(true);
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

    ts = 5000;
    for (const ch of 'hellothere') {
      detector.handleKeyDown({ key: ch }, (ts += 40));
    }
    expect(detector.flushIfStructured()).toBe(false);
    expect(scans).toHaveLength(1);
  });

  it('normalizes stray prefix/suffix chars, Caps-Lock prefixes, check-in URLs, and staff badges', () => {
    expect(normalizeHardwareToken('?cmd-1996-a1b2c3d4?')).toBe('CMD-1996-a1b2c3d4');
    expect(classifyHardwareScan('  \x02CMD-1996-a1b2c3d4\x03 ').code).toBe('CMD-1996-a1b2c3d4');
    const staffScan = classifyHardwareScan('https://smarter.poker/commander/check-in/STAFF-101-deadbeef');
    expect(staffScan.code).toBe('STAFF-101-deadbeef');
    expect(isStaffBadgeScan(staffScan)).toBe(true);
    expect(classifyHardwareScan('https://commander.smarter.poker/commander/members?code=MBR-4421').code).toBe('MBR-4421');
  });
});

describe('2. Scan Compliance Alerts & Code 128B Barcode Generator', () => {
  it('evaluateMemberScanAlerts flags expired ID, low time, comp balance, VIP, and bans accurately', () => {
    const now = new Date('2026-12-13T00:00:00Z');
    const alerts = evaluateMemberScanAlerts(
      {
        membership_status: 'active',
        membership_tier: 'vip',
        id_expiry: '2026-01-01',
        time_balance_minutes: 10,
        comp_balance: 42.5,
      },
      now
    );
    const codes = alerts.map((a) => a.code);
    expect(codes).toContain('ID_EXPIRED');
    expect(codes).toContain('LOW_TIME');
    expect(codes).toContain('COMP_READY');
    expect(codes).toContain('VIP');

    const bannedAlerts = evaluateMemberScanAlerts({ membership_status: 'banned', is_banned: true }, now);
    expect(bannedAlerts.some((a) => a.code === 'BANNED' && a.severity === 'danger')).toBe(true);
  });

  it('encodeCode128B computes valid ISO-15417 mod-103 checksums and renders crisp SVG for Socket S740 commands', () => {
    const encoded = encodeCode128B('#FNB00F40001#');
    expect(encoded.codes[0]).toBe(104); // Start B
    expect(encoded.codes[encoded.codes.length - 1]).toBe(106); // Stop
    expect(encoded.checksum).toBeGreaterThanOrEqual(0);
    expect(encoded.checksum).toBeLessThan(103);
    // 13 data chars + Start(1) + Checksum(1) = 15 * 11 = 165 modules + Stop(13) = 178 modules
    expect(encoded.totalModules).toBe(178);

    const svg = buildCode128Svg('#FNB00F0#');
    expect(svg).toContain('<svg ');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('fill="#000000"');
  });
});

describe('3. Full-Suite Operational QR Wiring Contracts', () => {
  it('CommanderPowerHost wires Face-Match HUD, AAMVA PDF417 walk-in handoff, duplicate cooldown, and telemetry', () => {
    const src = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).toContain('attachWindowHardwareWedge');
    expect(src).toContain('ScanResultHud');
    expect(src).toContain('isDriverLicenseScan');
    expect(src).toContain('stashPendingAamvaMember');
    expect(src).toContain('recordScanTelemetry');
    expect(src).toContain('onDuplicate');
    expect(src).toContain('/commander/members/${encodeURIComponent(scannedMember.id)}');
    expect(src).toContain('HARDWARE_SCAN_EVENT');
  });

  it('Members page handles QR snap-open, S740 AAMVA PDF417 direct scan, and ?add_from_id=1 handoff', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain('HARDWARE_SCAN_EVENT');
    expect(src).toContain('consumePendingIdScan');
    expect(src).toContain('isDriverLicenseScan');
    expect(src).toContain('setShowScanModal(false)');
    expect(src).toContain('/commander/members/${encodeURIComponent(scanned.id)}');
    expect(src).toContain('onMemberFound={handleScanMemberFound}');

    const profile = read('pages/commander/members/[id].js');
    expect(profile).toContain('Temp QR Pass');
    expect(profile).toContain('Mobile Pass Link');
    expect(profile).toContain('setMember(null);');
  });

  it('Cashier modal includes smart routing, Title 31 MTL/CTR alert, Rebuy, and the room seat ticket setting', () => {
    const cashier = read('pages/commander/cashier.js');
    expect(cashier).toContain('selectMember(scannedMember, { fromQrScan: true })');
    expect(cashier).toContain("setSeatOrTournMode('register_tournament')");
    expect(cashier).toContain('businessDate={businessDate}');

    // The window and the pieces it renders (split 2026-12-18).
    const modal = readCashierWindow('registration');
    expect(modal).toContain('cashier-title31-scan-alert');
    expect(modal).toContain('/api/commander/cashier/title31');
    expect(modal).toContain('cashier-seat-tourn-rebuy');
    expect(modal).not.toMatch(/\/addon|Record Add-On/);
    // Seat ticket printing follows the room setting; the window has no toggle for it (2026-12-24).
    expect(modal).toContain('auto_print_seat_ticket');
    expect(modal).toContain('player_id:');
    expect(modal).toContain('player_name: playerDisplayName');
    expect(modal).not.toMatch(/<SatinButton[^>]*\btone=/);
    expect(modal).not.toMatch(/<SatinChip[^>]*\bactive=/);
  });

  it('Table Tablet & Dealer Tablet support Rapid-Seat, 1-Tap Transfer, Torch, Camera Memory, Wake Lock, and Dealer Badge QR', () => {
    const tablet = read('pages/commander/tablet/[tableNumber].js');
    expect(tablet).toContain('TabletSeatScanModal');
    expect(tablet).toContain('Sit Player');

    const modal = read('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(modal).toContain('id="tablet-seat-scan-modal"');
    expect(modal).toContain('Rapid-Seat');
    expect(modal).toContain('tablet-transfer-prompt');
    expect(modal).toContain('move_existing: true');
    expect(modal).toContain('/api/commander/tables/dealer-scan');
    expect(modal).toContain('getPreferredTabletCameraFacing');
    expect(modal).toContain('setPreferredTabletCameraFacing');
    expect(modal).toContain('visibilitychange');
    expect(modal).toContain('torch');
    expect(modal).not.toMatch(/<SatinButton[^>]*\btone=/);

    const dealer = read('pages/commander/dealer/[tableNumber].js');
    expect(dealer).toContain('getPreferredTabletCameraFacing');
    expect(dealer).toContain('setPreferredTabletCameraFacing');
    expect(dealer).toContain('videoEl.srcObject = streamRef.current');
  });

  it('Waitlist Desk, Comps, Time Billing, TD Desk, High Hands, Staff, and Settings Diagnostics are all wired cleanly', () => {
    expect(read('pages/commander/waitlist/desk.js')).toContain('WaitlistQrActionBar');
    expect(read('src/components/commander/comps/tabs/CompsIssueTab.jsx')).toContain('CompQuickRedeemBar');
    expect(read('src/components/commander/comps/tabs/CompsRedeemTab.jsx')).toContain('CompQuickRedeemBar');
    expect(read('pages/commander/time-billing.js')).toContain('TimeScanActionBar');
    expect(read('pages/commander/td/[tournamentId]/index.js')).toContain('TdQrActionBar');
    expect(read('pages/commander/high-hands.js')).toContain('HARDWARE_SCAN_EVENT');
    expect(read('pages/commander/staff.js')).toContain('isStaffBadgeScan');
    expect(read('src/components/commander/settings/SettingsMorePanel.jsx')).toContain('ScannerHardwarePanel');
    expect(read('src/components/commander/settings/ScannerHardwarePanel.jsx')).toContain('#FNB00F40001#');
  });

  it('audit regressions stay permanently closed (silent serial/flatbed reconnect, shortcut burst guards, seat mirror sync on move, receipt fields, diagnostics isolation)', () => {
    expect(read('vendor/commander-shared/src/lib/idscan/serialScanner.mjs')).toContain('openPort(chosen, baudRate, { silent: true })');
    expect(read('vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs')).toContain('openDevice(chosen, { silent: true })');
    expect(read('pages/commander/cashier.js')).toContain('handleScanResultRef.current?.(value)');
    expect(read('pages/commander/members.js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/members.js')).toContain('event?.defaultPrevented');
    expect(read('src/components/commander/cashier/CashierSecondaryModals.jsx')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/td/[tournamentId]/register.js')).toContain('e.currentTarget?.value');
    expect(read('pages/commander/kiosk.js')).toContain('handleScanCheckIn(e.currentTarget.value)');
    expect(read('vendor/commander-shared/src/components/commander/members/ScanMemberModal.jsx')).toContain('e.currentTarget?.value');

    // Forensic hardening checks:
    // A. Single-key shortcuts on Waitlist Desk, Cashier, Tables, and PowerHost guard against S740 hardware bursts
    expect(read('pages/commander/waitlist/desk.js')).toContain('__commanderWedgeBurstUntil');
    expect(read('pages/commander/tables.js')).toContain('__commanderWedgeBurstUntil');
    expect(read('src/components/commander/cashier/useCashierShortcuts.js')).toContain('isHardwareWedgeBurstActive');
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toContain('isHardwareWedgeBurstActive');
    // B. Budget-tight pages (tables, waitlist/desk) must NOT statically import hardwareWedge.js
    expect(read('pages/commander/tables.js')).not.toContain('lib/commander/hardwareWedge');
    expect(read('pages/commander/waitlist/desk.js')).not.toContain('lib/commander/hardwareWedge');
    // C. 1-Tap transfer on player-scan-in releases & occupies both commander_table_seats and commander_seats
    const scanInApi = read('pages/api/dealer/player-scan-in.js');
    expect(scanInApi).toContain('releaseGameSeatForTableSeat');
    expect(scanInApi).toContain('dealer/player-scan-in:move:commander_table_seats.release');
    expect(scanInApi).toContain('dealer/player-scan-in:move:commander_seats.occupy');
    // D. Tournament seat receipts pass buyinAmount + buyinFee (what buildBuyinReceiptHtml reads)
    expect(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx')).toContain('buyinAmount:');
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('buyinAmount:');
    // E. High Hands POST includes member_id & player_id from QR pre-fill
    expect(read('pages/commander/high-hands.js')).toContain('member_id: form.member_id');
    // F. Settings diagnostics intercepts HARDWARE_SCAN_EVENT so test QR never fires /api/commander/members/scan
    const diagPanel = read('src/components/commander/settings/ScannerHardwarePanel.jsx');
    expect(diagPanel).toContain('HARDWARE_SCAN_EVENT');
    expect(diagPanel).toContain('event.preventDefault()');
    // G. Cashier selectMember preserves photo_url & id_expiry for Face-Match + Expired ID alerts
    const cashierSrc = read('pages/commander/cashier.js');
    expect(cashierSrc).toContain('photo_url: member.photo_url || null');
    expect(cashierSrc).toContain('id_expiry: member.id_expiry || null');
    // H. SeatActionDrawer supports 1-tap ALREADY_SEATED transfer
    expect(read('src/components/commander/tables/SeatActionDrawer.jsx')).toContain('move_existing: true');
  });
});

describe('4. Paired Table Tablet Auth & 1-Tap Transfer Enforcement on POST /api/commander/dealer/player-scan-in', () => {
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

  it('returns structured ALREADY_SEATED without move_existing and moves session + seat mirrors without double-claiming time when move_existing is true', async () => {
    const rpcSpy = vi.fn(async () => ({ data: 60, error: null }));
    const releaseSpy = vi.fn(async () => ({ error: null }));
    const occupySpy = vi.fn(async () => ({ error: null }));
    const updatedSessions = [];
    const releasedTableSeats = [];
    const upsertedTableSeats = [];

    const makeChain = (tableName) => {
      const state = { filters: {}, op: 'select', payload: null };
      const chain = {
        select: () => chain,
        eq: (col, val) => { state.filters[col] = val; return chain; },
        in: (col, vals) => { state.filters[col] = vals; return chain; },
        limit: () => {
          if (tableName === 'commander_table_sessions' && state.filters.member_id) {
            return Promise.resolve({
              data: [{
                id: 'sess-existing-1',
                venue_id: 1996,
                table_number: 3,
                seat_number: 4,
                time_allocated_minutes: 90,
                started_at: '2026-12-13T01:00:00Z',
              }],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
        update: (payload) => {
          state.op = 'update';
          state.payload = payload;
          if (tableName === 'commander_table_sessions') {
            updatedSessions.push(payload);
            const moveChain = {
              eq: () => moveChain,
              in: () => moveChain,
              select: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'sess-existing-1',
                    player_name: 'Devon Cross',
                    member_id: 'mem-devon-1',
                    table_number: payload.table_number,
                    seat_number: payload.seat_number,
                    time_allocated_minutes: 90,
                    started_at: '2026-12-13T01:00:00Z',
                  },
                  error: null,
                }),
              }),
            };
            return moveChain;
          }
          if (tableName === 'commander_table_seats') {
            releasedTableSeats.push(payload);
            return { eq: () => ({ eq: () => ({ eq: async () => ({ data: null, error: null }) }) }) };
          }
          return chain;
        },
        upsert: async (payload) => {
          if (tableName === 'commander_table_seats') upsertedTableSeats.push(payload);
          return { data: null, error: null };
        },
        maybeSingle: async () => {
          if (tableName === 'commander_tables') {
            return { data: { id: 'tbl-1', venue_id: 1996, max_seats: 9, mode: 'cash', table_purpose: 'cash' }, error: null };
          }
          if (tableName === 'commander_venue_settings') {
            return { data: { venue_type: 'texas', time_billing_rate: 12 }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      return chain;
    };

    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: () => 'test-service-role-key',
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({ from: makeChain, rpc: rpcSpy }),
    }));
    vi.doMock('../../src/lib/commander/deviceCredential', () => ({
      DEVICE_CREDENTIAL_HEADER: 'x-device-credential',
      resolveFloorCaller: vi.fn(async () => ({
        kind: 'staff',
        venue_id: 1996,
        staff: { id: 'staff-1', venue_id: 1996, role: 'floor' },
      })),
    }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: vi.fn(async () => ({ id: 'staff-1', venue_id: 1996, role: 'floor' })),
    }));
    vi.doMock('../../src/lib/commander/memberQrLookup', () => ({
      lookupVenueMemberByScan: vi.fn(async () => ({
        ok: true,
        member: {
          id: 'mem-devon-1',
          user_id: 'usr-devon-1',
          venue_id: 1996,
          first_name: 'Devon',
          last_name: 'Cross',
          membership_status: 'active',
          time_balance_minutes: 0,
          photo_url: 'https://example.com/devon.jpg',
        },
      })),
      checkMemberScanEligibility: vi.fn(async () => ({ ok: true })),
    }));
    vi.doMock('../../src/lib/commander/tableSeatMirror', () => ({
      occupyGameSeatForTableSeat: occupySpy,
      releaseGameSeatForTableSeat: releaseSpy,
    }));

    const { default: handler } = await import('../../pages/api/dealer/player-scan-in.js');

    const makeRes = () => ({
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    });

    // Step 1: Without move_existing -> 400 ALREADY_SEATED with transfer metadata
    const res1 = makeRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'valid' },
        body: { qr_code: 'CMD-1996-DEVON1', table_number: 1, seat_number: 2, venue_id: 1996 },
        socket: { remoteAddress: '127.0.0.1' },
      },
      res1
    );
    expect(res1.statusCode).toBe(400);
    expect(res1.body?.error_code).toBe('ALREADY_SEATED');
    expect(res1.body?.current_table_number).toBe(3);
    expect(res1.body?.current_seat_number).toBe(4);
    expect(res1.body?.same_table).toBe(false);

    // Step 2: With move_existing: true -> moves session + syncs both seat mirrors without double-claiming time
    const res2 = makeRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'valid' },
        body: { qr_code: 'CMD-1996-DEVON1', table_number: 1, seat_number: 2, venue_id: 1996, move_existing: true },
        socket: { remoteAddress: '127.0.0.1' },
      },
      res2
    );
    expect(res2.statusCode).toBe(200);
    expect(res2.body?.success).toBe(true);
    expect(res2.body?.data?.moved).toBe(true);
    expect(res2.body?.data?.from_table).toBe(3);
    expect(res2.body?.data?.from_seat).toBe(4);
    expect(res2.body?.data?.table_number).toBe(1);
    expect(res2.body?.data?.seat_number).toBe(2);
    expect(updatedSessions).toEqual([{ table_number: 1, seat_number: 2 }]);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(occupySpy).toHaveBeenCalledTimes(1);
    expect(releasedTableSeats).toHaveLength(1);
    expect(upsertedTableSeats).toHaveLength(1);
    expect(rpcSpy).not.toHaveBeenCalled(); // NEVER double-claims minutes on a table move!
  });
});

describe('5. Wave 4 Enterprise QR Suite (Lost-Card Rotation, Rotating Mobile Pass, Signed Receipts, Badge Overrides, Rapid Reg, Offline Queue & Floor Flows)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('../../src/lib/commander/auth');
    vi.doUnmock('../../src/lib/commander/deviceCredential');
    vi.doUnmock('../../src/lib/commander/memberQrLookup');
    vi.doUnmock('../../src/lib/commander/serviceRoleKey');
    vi.doUnmock('../../src/lib/supabaseServerClient');
    vi.doUnmock('../../src/lib/commander/tableSeatMirror');
    vi.doUnmock('../../src/lib/commander/audit');
  });

  it('mints and verifies rotating CMDV2 mobile pass tokens and fails closed on tampering, wrong venue, or expired screenshots', async () => {
    const prevSecret = process.env.COMMANDER_STAFF_SESSION_SECRET;
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave4-unit-test-secret-0123456789abcdef';
    try {
      const {
        isMobilePassTokenFormat,
        mintMobilePassToken,
        verifyMobilePassToken,
      } = await import('../../src/lib/commander/mobilePassToken.js');

      const t0 = 1_797_150_000_000;
      const minted = mintMobilePassToken({ venueId: 1996, memberId: 'mem-abc-123', nowMs: t0 });
      expect(isMobilePassTokenFormat(minted.token)).toBe(true);
      expect(minted.token.startsWith('CMDV2.1996.mem-abc-123.')).toBe(true);

      // Valid within same window and +-1 window tolerance
      expect(verifyMobilePassToken(minted.token, { expectedVenueId: 1996, nowMs: t0 }).ok).toBe(true);
      expect(verifyMobilePassToken(minted.token, { expectedVenueId: 1996, nowMs: t0 + 60_000 }).ok).toBe(true);

      // Expired screenshot (3 minutes later) fails closed
      const expired = verifyMobilePassToken(minted.token, { expectedVenueId: 1996, nowMs: t0 + 180_000 });
      expect(expired.ok).toBe(false);
      expect(expired.code).toBe('MOBILE_PASS_EXPIRED');

      // Wrong venue fails closed
      const wrongVenue = verifyMobilePassToken(minted.token, { expectedVenueId: 2042, nowMs: t0 });
      expect(wrongVenue.ok).toBe(false);
      expect(wrongVenue.code).toBe('CARD_OTHER_VENUE');

      // Tampered signature fails closed
      const tampered = `${minted.token.slice(0, -1)}${minted.token.endsWith('0') ? '1' : '0'}`;
      const badSig = verifyMobilePassToken(tampered, { expectedVenueId: 1996, nowMs: t0 });
      expect(badSig.ok).toBe(false);
      expect(badSig.code).toBe('INVALID_MOBILE_PASS');
    } finally {
      if (prevSecret === undefined) delete process.env.COMMANDER_STAFF_SESSION_SECRET;
      else process.env.COMMANDER_STAFF_SESSION_SECRET = prevSecret;
    }
  });

  it('classifies signed receipt/voucher URLs and rotating CMDV2 mobile pass QR tokens in hardwareWedge', async () => {
    const {
      classifyHardwareScan,
      extractReceiptVerifyToken,
      isMemberCardScan,
      isReceiptVerifyScan,
    } = await import('../../src/lib/commander/hardwareWedge.js');

    const receiptUrl = 'https://commander.smarter.poker/commander/verify-receipt?t=v1.eyJrIjoiY29tcCJ9.abcdef0123456789ABCDEF';
    expect(extractReceiptVerifyToken(receiptUrl)).toBe('v1.eyJrIjoiY29tcCJ9.abcdef0123456789ABCDEF');
    const parsedReceipt = classifyHardwareScan(receiptUrl);
    expect(isReceiptVerifyScan(parsedReceipt)).toBe(true);
    expect(parsedReceipt.kind).toBe('receipt_verify');
    expect(parsedReceipt.token).toBe('v1.eyJrIjoiY29tcCJ9.abcdef0123456789ABCDEF');

    const mobilePass = 'cmdv2.1996.mem-99.29952500.0123456789abcdef';
    const parsedPass = classifyHardwareScan(mobilePass);
    expect(isMemberCardScan(parsedPass)).toBe(true);
    expect(parsedPass.code).toBe('CMDV2.1996.mem-99.29952500.0123456789abcdef');
  });

  it('POST /api/commander/members/[id]/rotate-qr revokes old QR, invalidates in-flight CMDV2 passes, validates UUID, and lookupVenueMemberByScan rejects both with 403 CARD_REVOKED', async () => {
    const prevSecret = process.env.COMMANDER_STAFF_SESSION_SECRET;
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave4-test-secret-for-rotate-cmdv2';
    try {
      const updatedPayloads = [];
      const activityInserts = [];
      const auditLog = vi.fn().mockResolvedValue(null);
      const memberUuid = '11111111-2222-4333-8444-555555555555';
      const oldQr = 'CMD-1996-OLD12345';
      let liveMember = {
        id: memberUuid,
        venue_id: 1996,
        first_name: 'Marcus',
        last_name: 'Vance',
        membership_status: 'active',
        qr_code: oldQr,
        notes: 'VIP Regular',
      };

      const makeChain = (tableName) => {
        const state = { filters: {} };
        const chain = {
          select: () => chain,
          eq: (col, val) => { state.filters[col] = val; return chain; },
          is: (col, val) => { state.filters[`is_${col}`] = val; return chain; },
          in: (col, val) => { state.filters[`in_${col}`] = val; return chain; },
          ilike: (col, val) => { state.filters[`ilike_${col}`] = val; return chain; },
          neq: () => chain,
          limit: () => {
            if (tableName === 'commander_self_exclusions') {
              return Promise.resolve({ data: [], error: null });
            }
            if (tableName === 'commander_members') {
              if (state.filters.ilike_qr_code && String(liveMember.qr_code).toLowerCase() === String(state.filters.ilike_qr_code).replace(/\\/g, '').toLowerCase()) {
                return Promise.resolve({ data: [liveMember], error: null });
              }
              if (state.filters.ilike_notes) {
                const needle = String(state.filters.ilike_notes).replace(/^%|%$/g, '').replace(/\\/g, '').toLowerCase();
                if (String(liveMember.notes || '').toLowerCase().includes(needle)) {
                  return Promise.resolve({ data: [{ id: liveMember.id, first_name: liveMember.first_name, last_name: liveMember.last_name }], error: null });
                }
              }
            }
            return Promise.resolve({ data: [], error: null });
          },
          maybeSingle: async () => {
            if (tableName === 'commander_members' && state.filters.id === memberUuid) {
              return { data: { ...liveMember }, error: null };
            }
            return { data: null, error: null };
          },
          update: (payload) => {
            updatedPayloads.push(payload);
            const uFilters = {};
            const uChain = {
              eq: (col, val) => { uFilters[col] = val; return uChain; },
              is: (col, val) => { uFilters[col] = val; return uChain; },
              select: () => ({
                maybeSingle: async () => {
                  // Enforce optimistic lock on qr_code
                  if (uFilters.qr_code !== undefined && uFilters.qr_code !== liveMember.qr_code) {
                    return { data: null, error: null };
                  }
                  liveMember = { ...liveMember, qr_code: payload.qr_code, notes: payload.notes };
                  return { data: { ...liveMember }, error: null };
                },
              }),
            };
            return uChain;
          },
          insert: async (payload) => {
            if (tableName === 'commander_activity_log') activityInserts.push(payload);
            return { data: payload, error: null };
          },
        };
        return chain;
      };

      vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
        requireServiceRoleKey: () => 'test-service-role-key',
      }));
      vi.doMock('../../src/lib/supabaseServerClient', () => ({
        createClient: () => ({ from: makeChain }),
      }));
      // The shared audit writer has its own client; assert the call without
      // making an external request from this QR-rotation unit test.
      vi.doMock('../../src/lib/commander/audit', () => ({ logAudit: auditLog }));
      vi.doMock('../../src/lib/commander/auth', async (importOriginal) => {
        const actual = await importOriginal();
        return {
          ...actual,
          guardStaff: vi.fn(async () => ({ id: 'staff-1', venue_id: 1996, role: 'cashier', display_name: 'Alex' })),
        };
      });

      const { mintMobilePassToken } = await import('../../src/lib/commander/mobilePassToken.js');
      const { lookupVenueMemberByScan } = await import('../../src/lib/commander/memberQrLookup.js');
      const { default: rotateHandler } = await import('../../pages/api/members/[id]/rotate-qr.js');

      // Mint an in-flight CMDV2 mobile pass bound to oldQr BEFORE rotation
      const inFlightMobilePass = mintMobilePassToken({
        venueId: 1996,
        memberId: memberUuid,
        cardQrCode: oldQr,
      });
      const beforeRotate = await lookupVenueMemberByScan({ from: makeChain }, { venueId: 1996, rawInput: inFlightMobilePass.token });
      expect(beforeRotate.ok).toBe(true);

      // Invalid non-UUID member id returns 400 (never 500)
      const badRes = { statusCode: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
      await rotateHandler(
        { method: 'POST', query: { id: 'not-a-uuid' }, headers: { 'x-staff-session': 'valid' }, body: {}, socket: { remoteAddress: '127.0.0.1' } },
        badRes
      );
      expect(badRes.statusCode).toBe(400);

      // Rotate card for valid UUID
      const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(k, v) { this.headers[k] = v; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
      };
      await rotateHandler(
        {
          method: 'POST',
          query: { id: memberUuid },
          headers: { 'x-staff-session': 'valid' },
          body: { reason: 'Lost Card' },
          socket: { remoteAddress: '127.0.0.1' },
        },
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body?.success).toBe(true);
      expect(res.body?.data?.revoked_qr).toBe(oldQr);
      expect(res.body?.data?.new_qr).toMatch(/^CMD-1996-[a-f0-9]{16}$/i);
      expect(updatedPayloads[0]?.notes).toContain(`[REVOKED_QR:${oldQr}]`);
      expect(activityInserts[0]?.event_type).toBe('qr_card_revoked');
      expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
        venueId: 1996,
        actorType: 'staff',
        action: 'member_card_rotated',
        targetType: 'member',
        targetId: memberUuid,
        changes: expect.objectContaining({
          previous_qr_code: oldQr,
          new_qr_code: res.body.data.new_qr,
          reason: 'Lost Card',
        }),
      }));

      // 1. Old static QR is immediately rejected with 403 CARD_REVOKED
      const staticLookupRes = await lookupVenueMemberByScan({ from: makeChain }, { venueId: 1996, rawInput: oldQr });
      expect(staticLookupRes.ok).toBe(false);
      expect(staticLookupRes.status).toBe(403);
      expect(staticLookupRes.code).toBe('CARD_REVOKED');

      // 2. Previously minted in-flight CMDV2 mobile pass is ALSO immediately rejected with 403 CARD_REVOKED
      const mobileLookupRes = await lookupVenueMemberByScan({ from: makeChain }, { venueId: 1996, rawInput: inFlightMobilePass.token });
      expect(mobileLookupRes.ok).toBe(false);
      expect(mobileLookupRes.status).toBe(403);
      expect(mobileLookupRes.code).toBe('CARD_REVOKED');

      // 3. Newly minted CMDV2 mobile pass bound to the NEW card succeeds
      const newMobilePass = mintMobilePassToken({
        venueId: 1996,
        memberId: memberUuid,
        cardQrCode: res.body.data.new_qr,
      });
      const newMobileLookupRes = await lookupVenueMemberByScan({ from: makeChain }, { venueId: 1996, rawInput: newMobilePass.token });
      expect(newMobileLookupRes.ok).toBe(true);
    } finally {
      if (prevSecret === undefined) delete process.env.COMMANDER_STAFF_SESSION_SECRET;
      else process.env.COMMANDER_STAFF_SESSION_SECRET = prevSecret;
    }
  });

  it('embeds inline SVG QR code into buildBagTagsHtml AND qrCode into buildThermalReceiptsForJob', async () => {
    const { buildBagTagsHtml, buildThermalReceiptsForJob } = await import('../../src/lib/commander/receiptTemplates.js');
    const bagPayload = {
      receipt_kind: 'bag_tag',
      venue_name: 'Club JAQK',
      tournament_name: 'Main Event',
      day: 1,
      total_days: 2,
      player_name: 'Elena Vance',
      table_number: 4,
      seat_number: 7,
      chips: 145000,
      qr_payload: 'BAG-T1-E99',
      timestamp: '2026-12-13T05:00:00Z',
    };
    const html = buildBagTagsHtml([bagPayload]);
    expect(html).toContain('<svg ');
    expect(html).toContain('BAG-T1-E99');
    expect(html).toContain('Elena Vance');

    const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [bagPayload] } });
    expect(thermal.length).toBeGreaterThan(0);
    expect(thermal[0].qrCode).toBe('BAG-T1-E99');
  });

  it('forensic regression locks: disjoint STAFF/BAG classification, focused PIN badge capture, credential stripping, and URL/CMDV2 parsing', async () => {
    const wedge = await import('../../src/lib/commander/hardwareWedge.js');
    const nfc = await import('../../src/lib/commander/nfcReader.js');
    const queue = await import('../../src/lib/commander/offlineActionQueue.js');

    // 1. STAFF- badges MUST NEVER classify as member_card (prevents Comps/HighHands/PowerHost steal)
    const staffParsed = wedge.classifyHardwareScan('STAFF-1996-a1b2c3d4');
    expect(staffParsed.kind).toBe('staff_badge');
    expect(wedge.isStaffBadgeScan(staffParsed)).toBe(true);
    expect(wedge.isMemberCardScan(staffParsed)).toBe(false);

    // 2. BAG- tags MUST classify as bag_tag (scannable on Day 2 chip count screen)
    const bagParsed = wedge.classifyHardwareScan('BAG-11111111-2222-4333-8444-555555555555-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    expect(bagParsed.kind).toBe('bag_tag');
    expect(wedge.isBagTagScan(bagParsed)).toBe(true);
    expect(wedge.isMemberCardScan(bagParsed)).toBe(false);

    // 3. nfcReader parseCardPayload extracts ?code=CMDV2... and ?qr_code=STAFF-...
    expect(nfc.parseCardPayload('https://commander.smarter.poker/commander/check-in?code=CMDV2.1996.mem-99.29952500.0123456789abcdef'))
      .toBe('CMDV2.1996.mem-99.29952500.0123456789abcdef');
    expect(nfc.parseCardPayload('https://commander.smarter.poker/commander/check-in?qr_code=STAFF-1996-abc123'))
      .toBe('STAFF-1996-abc123');

    // 4. offlineActionQueue strips approver_qr, second_staff_pin, dual_custody_pin, x-approver-qr
    expect(queue.SENSITIVE_BODY_KEYS).toContain('approver_qr');
    expect(queue.SENSITIVE_BODY_KEYS).toContain('second_staff_pin');
    expect(queue.SENSITIVE_BODY_KEYS).toContain('dual_custody_pin');
    expect(queue.SENSITIVE_HEADER_KEYS).toContain('x-approver-qr');
    expect(queue.SENSITIVE_HEADER_KEYS).toContain('x-approver-pin');
  });

  it('forensic regression locks: Dual-Custody self-approval block via user_id on badge QR + wrong-venue refusal', async () => {
    const { enforcePromoDualCustody } = await import('../../src/lib/commander/promotionCompliance.js');
    const makeDb = (badgeStaffRow) => ({
      from: (table) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (table === 'commander_venue_settings') return { data: { desk_customization: { dual_custody_promo_threshold: 600 } }, error: null };
              return { data: null, error: null };
            },
            ilike: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: badgeStaffRow, error: null }),
              }),
            }),
          }),
        }),
      }),
      rpc: async () => ({ data: 0, error: null }),
    });

    // 1. Same user scanning their own STAFF- badge (matching via user_id even when staff.id differs) MUST be refused
    const resSelf = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
    const selfCheck = await enforcePromoDualCustody(
      makeDb({ id: 'staff-row-2', venue_id: 1996, user_id: 'owner-auth-uuid', role: 'owner', is_active: true, display_name: 'Dan' }),
      { body: { approver_qr: 'STAFF-1996-dan0001' }, headers: {} },
      resSelf,
      { venueId: 1996, amount: 1000, actorStaff: { id: 'owner-auth-uuid', user_id: 'owner-auth-uuid', role: 'owner', venue_id: 1996 } }
    );
    expect(selfCheck.ok).toBe(false);
    expect(resSelf.statusCode).toBe(403);
    expect(resSelf.body?.code).toBe('DUAL_CUSTODY_SAME_STAFF');

    // 2. Cross-club STAFF- badge returns 403 DUAL_CUSTODY_WRONG_VENUE (not INVALID_APPROVER_PIN)
    const resOther = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
    const otherCheck = await enforcePromoDualCustody(
      makeDb(null),
      { body: { approver_qr: 'STAFF-9999-other01' }, headers: {} },
      resOther,
      { venueId: 1996, amount: 1000, actorStaff: { id: 'staff-1', role: 'manager', venue_id: 1996 } }
    );
    expect(otherCheck.ok).toBe(false);
    expect(resOther.statusCode).toBe(403);
    expect(resOther.body?.code).toBe('DUAL_CUSTODY_WRONG_VENUE');
  });

  it('wires all Wave 4 + forensic-hardened QR surfaces cleanly without breaking budgets or offline laws', () => {
    expect(read('pages/api/members/[id].js')).toContain('REVOKED_QR');
    expect(read('pages/commander/members/[id].js')).toContain('/rotate-qr');
    expect(read('pages/commander/members/[id].js')).toContain('Replace Lost Card');
    expect(read('pages/api/checkin/self.js')).toContain('mintMobilePassToken');
    expect(read('pages/api/checkin/self.js')).toContain('checkMemberScanEligibility');
    expect(read('pages/commander/check-in/[code].js')).toContain('mobile-pass-qr-card');
    expect(read('pages/commander/check-in/[code].js')).toMatch(/visibilitychange|useVisibilityPolling/);
    expect(read('pages/commander/verify-receipt.js')).toContain('extractReceiptVerifyToken');
    expect(read('pages/commander/verify-receipt.js')).toContain('attachWindowHardwareWedge');
    const powerHostSrc = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(powerHostSrc).toContain('isReceiptVerifyScan');
    expect(powerHostSrc).toContain('isStaffBadgeScan');
    expect(powerHostSrc).toContain('commander-scanner-armed-pill');
    expect(powerHostSrc).toContain('data-scanner-status-row');
    expect(powerHostSrc).toContain('pointer-events-none');
    expect(powerHostSrc).toContain('CARD_REVOKED');
    expect(read('src/components/commander/settings/ScannerHardwarePanel.jsx')).toContain('scanner-health-telemetry');
    expect(read('src/components/commander/settings/ScannerHardwarePanel.jsx')).toContain('scanner-bench-checklist');
    expect(read('src/components/commander/system/SystemHealthOpsPanel.jsx')).toContain('ScannerHardwarePanel');
    expect(read('pages/commander/cashier.js')).toContain('onMirrorDisplay={emitCustomerDisplay}');
    expect(read('pages/commander/cashier.js')).toContain('if (!member)');
    expect(read('pages/commander/cashier.js')).toContain('user_id: member.user_id || null');
    expect(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx')).toContain('onNextPlayer={handleNextPlayer}');
    expect(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx')).toContain('entry?.entry_id || entry?.id');
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('td-rapid-reg-toggle');
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('entry?.entry_id || entry?.id');
    expect(read('pages/api/dealer/player-scan-in.js')).toContain('ALREADY_SEATED_OTHER_TABLE');
    expect(read('pages/api/dealer/player-scan-in.js')).toContain('beginPromoIdempotency');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('commander_pending_actions_v1:');
    expect(read('src/components/commander/tablets/TabletSeatScanModal.jsx')).toContain('tablet-wrong-tournament-table-alert');
    expect(read('src/components/commander/tablets/TabletSeatScanModal.jsx')).toContain('tablet-offline-scan-queue');
    expect(read('pages/commander/td/[tournamentId]/chips.js')).toContain('chips-print-bag-tags-btn');
    expect(read('pages/commander/td/[tournamentId]/chips.js')).toContain('isBagTagScan');
    expect(read('pages/api/time-clock.js')).toContain('lookupVenueMemberByScan');
    expect(read('pages/commander/time-clock.js')).toContain('usePinPadKeys');
    expect(read('pages/commander/dealers.js')).toContain('enrichedDealersRef');
    expect(read('pages/api/staff/verify-pin.js')).toContain('STAFF_SESSION_REQUIRED');
    expect(read('src/components/commander/comps/tabs/CompsModals.jsx')).toContain('data-wedge-allow-badge="true"');
    expect(read('src/components/commander/promotions/PromoDualCustodyModal.jsx')).toContain('data-wedge-allow-badge="true"');
    expect(read('pages/commander/comps.js')).toContain('isStaffBadgeScan');
    expect(read('src/lib/commander/promotionCompliance.js')).toContain('user_id, linked_user_id');
    expect(read('pages/commander/incidents.js')).toContain('scannedPlayer={scannedIncidentSeed}');
    expect(read('pages/commander/responsible-gaming.js')).toContain('skipNextDebounceRef');
    expect(read('pages/api/responsible-gaming/check/[playerId].js')).toContain("in('member_id', candidateIds)");
    expect(read('pages/commander/floor-calls.js')).toContain('active_table_number');
    expect(read('pages/commander/floor-calls.js')).not.toContain('/api/commander/dealer/sessions?venue_id=');
    expect(read('pages/commander/time-billing.js')).toContain("['ended', 'completed'].includes(session.status)");
    expect(read('pages/api/kiosk/account.js')).toContain('lookupVenueMemberByScan');
    expect(read('pages/commander/kiosk.js')).toContain('kiosk-join-name-scan-error');
  });
});

describe('9. Wave 5 Full QR Ecosystem (LRU Cache, Seat Transfer QR, Security Floor Alerts, Audio Profiles, Camera Lifecycle & Contract Locks)', () => {
  beforeEach(() => {
    clearMemoryScanCache();
  });

  it('builds, classifies, and parses SEAT-MOVE transfer QR tickets cleanly and rejects malformed payloads', () => {
    const token = buildSeatTransferToken({
      venueId: 1996,
      fromTable: 3,
      toTable: 7,
      toSeat: 4,
      memberId: 'mem-transfer-42',
    });
    expect(token).toBe('SEAT-MOVE-1996-3-7-4-mem-transfer-42');

    const classified = classifyHardwareScan(token);
    expect(classified.kind).toBe('seat_transfer');
    expect(isSeatTransferScan(classified)).toBe(true);

    const parsed = parseSeatTransferToken(token);
    expect(parsed).toEqual({
      code: token,
      version: 1,
      signed: false,
      venueId: 1996,
      fromTable: 3,
      toTable: 7,
      toSeat: 4,
      memberId: 'mem-transfer-42',
    });

    expect(parseSeatTransferToken('SEAT-MOVE-invalid')).toBeNull();
    expect(parseSeatTransferToken('CMD-1996-member01')).toBeNull();
    expect(DIRECT_SCANNER_PREF_KEY).toBeTruthy();

    // <select> dropdown focus must NEVER swallow Socket S740 hardware scans
    expect(isHardwareWedgeIgnoredTarget({ tagName: 'SELECT' })).toBe(false);
    expect(isHardwareWedgeIgnoredTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isHardwareWedgeIgnoredTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isHardwareWedgeIgnoredTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('sanitizes PII out of scanCache, enforces LRU & TTL, and purges on scope change or invalidation', () => {
    syncScanCacheScope(1996, 'staff-1');
    const sanitized = sanitizeMemberForScanCache({
      id: 'mem-1',
      venue_id: 1996,
      first_name: 'Elena',
      last_name: 'Vargas',
      member_number: 'CMD-1996-ELENA1',
      qr_code: 'CMD-1996-ELENA1',
      membership_status: 'active',
      membership_tier: 'vip',
      time_balance_minutes: 45,
      comp_balance: 20,
      email: 'secret@example.com',
      phone: '555-0199',
      id_number: 'DL-999999',
      notes: 'private staff note',
    });
    expect(sanitized.first_name).toBe('Elena');
    expect(sanitized.email).toBeUndefined();
    expect(sanitized.phone).toBeUndefined();
    expect(sanitized.id_number).toBeUndefined();
    expect(sanitized.notes).toBeUndefined();

    const t0 = 1_700_000_000_000;
    putCachedMemberScan(1996, 'CMD-1996-ELENA1', sanitized, { now: t0 });
    expect(getCachedMemberScan(1996, 'cmd-1996-elena1', { now: t0 + 10_000 })?.id).toBe('mem-1');
    // Different venue must never leak cached entries
    expect(getCachedMemberScan(9999, 'CMD-1996-ELENA1', { now: t0 + 10_000 })).toBeNull();
    // TTL expiration (90s)
    expect(getCachedMemberScan(1996, 'CMD-1996-ELENA1', { now: t0 + 95_000 })).toBeNull();

    // Re-insert and verify explicit invalidation by memberId
    putCachedMemberScan(1996, 'CMD-1996-ELENA1', sanitized, { now: t0 });
    invalidateMemberScanCache(1996, { memberId: 'mem-1' });
    expect(getCachedMemberScan(1996, 'CMD-1996-ELENA1', { now: t0 + 1000 })).toBeNull();

    // Staff/venue switch purges cache immediately
    putCachedMemberScan(1996, 'CMD-1996-ELENA1', sanitized, { now: t0 });
    syncScanCacheScope(1996, 'staff-2');
    expect(getCachedMemberScan(1996, 'CMD-1996-ELENA1', { now: t0 + 1000 })).toBeNull();
  });

  it('emits 60s-deduped security floor calls for CARD_REVOKED (high) and MEMBER_BANNED/SELF_EXCLUDED (urgent) without throwing', async () => {
    const inserts = [];
    const recentRows = [];
    const makeSb = (shouldThrow = false) => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                in: () => ({
                  gte: () => ({
                    limit: async () => {
                      if (shouldThrow) throw new Error('table missing');
                      return { data: recentRows, error: null };
                    },
                  }),
                }),
              }),
            }),
          }),
        }),
        insert: async (row) => {
          if (shouldThrow) throw new Error('insert failed');
          inserts.push(row);
          recentRows.push({ id: `fc-${inserts.length}`, description: row.description });
          return { error: null };
        },
      }),
    });

    const sb = makeSb(false);
    const r1 = await emitBlockedScanSecurityAlert(sb, {
      venueId: 1996,
      code: 'CARD_REVOKED',
      memberName: 'Lost Card Holder',
      memberId: 'mem-lost-1',
      tableNumber: null,
      doorLabel: 'Player Kiosk',
    });
    expect(r1.emitted).toBe(true);
    expect(inserts[0].priority).toBe('high');
    expect(inserts[0].table_number).toBe(0);
    expect(inserts[0].reason).toBe('security');

    // Duplicate scan within 60s dedupes cleanly
    const rDup = await emitBlockedScanSecurityAlert(sb, {
      venueId: 1996,
      code: 'CARD_REVOKED',
      memberName: 'Lost Card Holder',
      memberId: 'mem-lost-1',
      tableNumber: null,
      doorLabel: 'Player Kiosk',
    });
    expect(rDup.emitted).toBe(false);
    expect(rDup.reason).toBe('deduped');

    // Banned scan at Table 5 escalates to urgent with table_number = 5
    const rBan = await emitBlockedScanSecurityAlert(sb, {
      venueId: 1996,
      code: 'MEMBER_BANNED',
      memberName: 'Banned Player',
      memberId: 'mem-ban-1',
      tableNumber: 5,
      doorLabel: 'Table 5 Tablet',
    });
    expect(rBan.emitted).toBe(true);
    expect(inserts[1].priority).toBe('urgent');
    expect(inserts[1].table_number).toBe(5);

    // Non-alertable code or DB error never throws
    const rSkip = await emitBlockedScanSecurityAlert(sb, { venueId: 1996, code: 'NOT_FOUND' });
    expect(rSkip.emitted).toBe(false);
    const rErr = await emitBlockedScanSecurityAlert(makeSb(true), {
      venueId: 1996,
      code: 'SELF_EXCLUDED',
      memberId: 'mem-ex-1',
    });
    expect(rErr.emitted).toBe(false);
  });

  it('tracks Wave 5 telemetry event types, quiet hours wrap-around, audio volume prefs, camera lifecycle, and promo receipt aliases', () => {
    for (const evt of [
      'runner_qr_deliver',
      'player_box_qr_custody',
      'bag_unbag_verify',
      'payout_qr_scan',
      'card_pickup_verify',
      'cashier_preorder_qr_dispense',
      'incident_qr_scan',
      'tablet_qr_transfer',
      'high_hand_qr_scan',
      'dealer_qr_seat',
      'promo_voucher_claim',
    ]) {
      expect(SCAN_TELEMETRY_EVENT_TYPES).toContain(evt);
    }

    // Quiet hours: overnight window 22:00 -> 06:00
    expect(isInQuietHours({ quietEnabled: true, quietStart: '22:00', quietEnd: '06:00' }, new Date(2026, 11, 13, 23, 30))).toBe(true);
    expect(isInQuietHours({ quietEnabled: true, quietStart: '22:00', quietEnd: '06:00' }, new Date(2026, 11, 13, 2, 15))).toBe(true);
    expect(isInQuietHours({ quietEnabled: true, quietStart: '22:00', quietEnd: '06:00' }, new Date(2026, 11, 13, 14, 0))).toBe(false);
    expect(isInQuietHours({ quietEnabled: false, quietStart: '22:00', quietEnd: '06:00' }, new Date(2026, 11, 13, 23, 30))).toBe(false);

    // Camera lifecycle liveness and clean stop
    const stopSpy = vi.fn();
    const liveTrack = { readyState: 'live', stop: stopSpy, onended: vi.fn() };
    const stream = { getVideoTracks: () => [liveTrack], getTracks: () => [liveTrack] };
    expect(isCameraStreamLive(stream)).toBe(true);
    const fakeVideo = { srcObject: stream };
    releaseCameraStream(stream, fakeVideo);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(liveTrack.onended).toBeNull();
    expect(fakeVideo.srcObject).toBeNull();

    // Receipt verification promo/voucher aliases
    expect(normalizeReceiptKind('promo')).toBe('award');
    expect(normalizeReceiptKind('voucher')).toBe('award');
    expect(normalizeReceiptKind('promo_voucher')).toBe('award');

    // Local audio prefs & station self-test helpers are callable even in node env
    expect(typeof getScanAudioPrefs).toBe('function');
    expect(typeof setScanAudioPrefs).toBe('function');
    expect(typeof recordLocalScannerTestResult).toBe('function');
    expect(typeof getLocalScannerTestResult).toBe('function');
  });

  it('locks every Wave 5 wiring contract and First-Load JS split across Commander', () => {
    // Budget splits
    expect(read('src/lib/commander/floorAttentionConfig.js')).toContain('extractTabletOps');
    expect(read('pages/commander/settings.js')).toContain('floorAttentionConfig');
    expect(read('src/lib/commander/tabletCredentialClient.js')).toContain('getDeviceCredential');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('tabletCredentialClient');

    // Shared ScanMemberModal Wave 5 upgrades synced from upstream
    const sharedScanModal = read('vendor/commander-shared/src/components/commander/members/ScanMemberModal.jsx');
    expect(sharedScanModal).toContain('CMDV2\\.');
    expect(sharedScanModal).toContain('visibilitychange');
    expect(sharedScanModal).toContain('Resume Camera');
    expect(sharedScanModal).toContain('effective_photo_url');

    // Core power host, HUD, settings hardware ops
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toContain('scanCache');
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toContain('OFFLINE_SNAPSHOT');
    expect(read('src/components/commander/scanner/ScanResultHud.jsx')).toContain('scan-hud-offline-snapshot');
    expect(read('src/components/commander/settings/ScannerHardwarePanel.jsx')).toContain('Shift Hardware Setup');
    expect(read('src/components/commander/settings/ScannerHardwarePanel.jsx')).toContain('connectDirectSerialScanner');

    // Blocked scan alerts + seat transfer + dealer push-string + tablet offline felt banner
    expect(read('pages/api/members/scan.js')).toContain('emitBlockedScanSecurityAlert');
    expect(read('pages/api/kiosk/account.js')).toContain('emitBlockedScanSecurityAlert');
    expect(read('pages/api/dealer/player-scan-in.js')).toContain('WRONG_TRANSFER_TABLE');
    expect(read('pages/api/dealer/player-scan-in.js')).toContain('parseSeatTransferToken');
    expect(read('pages/api/dealer/scan-in.js')).toContain('push_string_warning');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('push_string_warning');
    expect(read('src/components/commander/tablets/TabletSeatScanModal.jsx')).toContain('tablet-camera-resume-overlay');
    expect(read('src/components/commander/tablets/TabletSeatScanModal.jsx')).toContain('tablet-waitlist-cleared-badge');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('tablet-offline-queue-felt-banner');
    expect(read('pages/commander/must-move.js')).toContain('buildSeatTransferToken');
    expect(read('src/lib/commander/receiptTemplates.js')).toContain('seat_transfer');
    expect(read('pages/commander/floor-calls.js')).toContain('Desk / Kiosk');
    expect(read('pages/commander/floor-calls.js')).toContain('runner_qr_deliver');

    // Cashier, Player Boxes, Verify-Receipt, TD Chips/Payouts, Promos/High-Hands, Incidents, Kiosk, Displays, Wallet, Members, Shift Handoff
    expect(read('src/components/commander/cashier/CashierToolsPanel.jsx')).toContain('cashier-station-scan-mode');
    expect(read('pages/commander/cashier.js')).toContain('<CashierToolsPanel');
    expect(read('pages/commander/cashier.js')).toContain('<CashierPreorderPickupBanner');
    expect(read('src/components/commander/cashier/CashierPreorderPickupBanner.jsx')).toContain('cashier-preorder-pickup-banner');
    expect(read('src/components/commander/cashier/CagePlayerChipVaultTab.jsx')).toContain('player-box-dual-custody-strip');
    expect(read('pages/commander/verify-receipt.js')).toContain('verify-receipt-supervisor-actions');
    expect(read('pages/commander/td/[tournamentId]/chips.js')).toContain('chips-bag-unbag-toggle');
    expect(read('pages/commander/td/[tournamentId]/payouts.js')).toContain('payout_qr_scan');
    expect(read('pages/api/high-hands/index.js')).toContain('createSignedReceiptVerification');
    expect(read('pages/api/promotions/[id]/awards.js')).toContain('createSignedReceiptVerification');
    expect(read('pages/commander/high-hands.js')).toContain('verifyHighHandSupervisorBadge');
    expect(read('pages/commander/high-hands.js')).toContain('high_hand_qr_scan');
    expect(read('pages/commander/incidents.js')).toContain('incident-suspend-card-checkbox');
    expect(read('pages/commander/kiosk.js')).toContain('kiosk-seated-express-actions');
    expect(read('pages/commander/displays/floor-wallboard.js')).toContain('wallboard-lobby-qr-badge');
    expect(read('pages/commander/check-in/[code].js')).toContain('mobile-wallet-pass-btn');
    expect(read('pages/commander/members.js')).toContain('members-batch-print-cards-btn');
    expect(read('pages/commander/members.js')).toContain('members-verify-pickup-toggle');
    expect(read('pages/commander/shift-handoff.js')).toContain('ShiftHardwareScanSummaryCard');
    expect(read('src/components/commander/close-day/CloseDayStep2ZReport.jsx')).toContain('ShiftHardwareScanSummaryCard');
  });
});
