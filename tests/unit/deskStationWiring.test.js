/**
 * Desk Station Profiles wiring (roadmap item 9):
 *  - every ID scan path (flatbed, USB serial, keyboard wedge, camera) on the
 *    Add Member dialog and the Members page records a scanner health event;
 *  - PUT /api/commander/settings validates desk_stations, stores the cleaned
 *    list, is owner/manager only, and hides the list from TV devices;
 *  - the Settings hardware panel loads the Desk Stations panel on demand.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: { action: 'update', category: 'settings' } },
}));

const { default: settingsHandler, settingsForRole } = await import('../../pages/api/settings.js');

const root = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const VENUE_ID = 3301;
const OWNER = staffRow('30000000-0000-4000-8000-000000000001', VENUE_ID, 'owner', { pin: '9911', display_name: 'Olive Owner' });
const MANAGER = staffRow('30000000-0000-4000-8000-000000000002', VENUE_ID, 'manager', { pin: '8822', display_name: 'Max Manager' });
const FLOOR = staffRow('30000000-0000-4000-8000-000000000003', VENUE_ID, 'floor', { pin: '5544', display_name: 'Flo Floor' });
const CASHIER = staffRow('30000000-0000-4000-8000-000000000004', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Cal Cashier' });

function setupDb() {
  const db = harness.reset({
    commander_staff: [OWNER, MANAGER, FLOOR, CASHIER],
    poker_venues: [{ id: VENUE_ID, name: 'Desk Club', city: 'Chicago', state: 'IL', commander_enabled: true, timezone: 'America/Chicago', is_active: true }],
    commander_venue_settings: [{
      venue_id: VENUE_ID,
      room_open: true,
      desk_customization: { tablet_ops: { auto_print_seat_ticket: true }, gameTypes: ['NLH'] },
    }],
    commander_audit_logs: [],
    commander_activity_log: [],
    staff_second_factor_policy: [],
  });
  installPinLimiter(db);
  return db;
}

describe('scan handlers record scanner health telemetry', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  const page = read('pages/commander/members.js');

  it('both screens import the small telemetry module, not the full station profiles module', () => {
    for (const src of [modal, page]) {
      expect(src).toMatch(/import \{ recordScannerTelemetryEvent, scanClockNow \} from '[./]+(src\/)?lib\/commander\/scannerHealthTelemetry'/);
      expect(src).not.toMatch(/deskStationProfiles/);
    }
  });

  it('Add Member: flatbed success, no-ID failure and hardware errors are logged with capture time', () => {
    const flatbed = modal.slice(modal.indexOf('const handleScanFlatbed'), modal.indexOf('const handleConnectFlatbed'));
    expect(flatbed).toContain('const scanStartedAt = scanClockNow();');
    expect(flatbed).toMatch(/capture_ms: scanClockNow\(\) - scanStartedAt/);
    expect(flatbed).toMatch(/logFlatbed\(\{ hardware_error: true, error_code: frame\.error \}\)/);
    expect(flatbed).toMatch(/logFlatbed\(\{ success: false, method: 'barcode', error_code: 'no_id_detected' \}\)/);
    expect(flatbed).toMatch(/logFlatbed\(\{\s*success: true,\s*method:/);
    expect(flatbed).toMatch(/logFlatbed\(\{ success: true, method: 'ocr' \}\)/);
    // The flatbed's own error callback logs a hardware error too.
    expect(flatbed).toMatch(/setFlatbedError\(msg\);\s*if \(msg\) recordScannerTelemetryEvent\(\{ hardware_error: true, method: 'barcode', scanner_type: 'eseek_m280'/);
  });

  it('Add Member: serial, wedge and camera scans are logged', () => {
    expect(modal).toMatch(/processScannerPayload = useCallback\(\(rawValue, scannerType = 'hid_wedge'\)/);
    expect(modal).toMatch(/error_code: 'id_parse_failed'/);
    expect(modal).toMatch(/recordScannerTelemetryEvent\(\{ success: true, method: 'barcode', scanner_type: scannerType \}\)/);
    expect(modal).toMatch(/scanner_type: 'usb_serial', error_code: 'not_an_id'/);
    expect(modal).toContain("processScannerPayload(payload, 'usb_serial');");
    expect(modal).toMatch(/setSerialError\(msg\);\s*if \(msg\) recordScannerTelemetryEvent\(\{ hardware_error: true/);
    const camera = modal.slice(modal.indexOf('<IdCaptureModal'));
    expect(camera).toMatch(/recordScannerTelemetryEvent\(\{[\s\S]*scanner_type: source === 'camera' \? 'camera' : 'hid_wedge'/);
  });

  it('Members page: flatbed, serial and wedge scans are logged', () => {
    const rec = page.slice(page.indexOf('const handleScannedIdRecord'), page.indexOf('const handleFlatbedScanOnPage'));
    expect(rec).toMatch(/\(rawValue, diag, scannerType = 'hid_wedge'\)/);
    expect(rec.match(/recordScannerTelemetryEvent\(/g)).toHaveLength(3);
    const flat = page.slice(page.indexOf('const handleFlatbedScanOnPage'), page.indexOf('const handleFlatbedScanOnPageRef'));
    expect(flat).toContain('const scanStartedAt = scanClockNow();');
    expect(flat).toMatch(/error_code: 'no_id_detected'/);
    expect(flat).toMatch(/logFlatbed\(\{\s*success: true/);
    expect(flat).toMatch(/hardware_error: true, error_code: frame\.error/);
    expect(page).toContain("handleScannedIdRecordRef.current?.(payload, diag, 'usb_serial');");
    expect(page.match(/recordScannerTelemetryEvent\(\{ hardware_error: true, method: 'barcode', scanner_type: '(eseek_m280|usb_serial)'/g)).toHaveLength(2);
  });

  it('the hardware panel loads the Desk Stations panel on demand and Spanish covers it', () => {
    const panel = read('src/components/commander/settings/ScannerHardwarePanel.jsx');
    expect(panel).toContain("dynamic(() => import('./DeskStationsPanel'), { ssr: false })");
    expect(panel).toContain('<DeskStationsPanel />');
    expect(read('pages/commander/settings.js')).not.toMatch(/DeskStationsPanel|deskStationProfiles/);
    expect(read('scripts/staff-spanish-coverage.mjs')).toContain("'src/components/commander/settings/DeskStationsPanel.jsx'");
    const ui = read('src/components/commander/settings/DeskStationsPanel.jsx');
    expect(ui).not.toMatch(/#(8B5CF6|A855F7|7C3AED|60A5FA|93C5FD|38BDF8|7DD3FC)/i);
    expect(ui).toContain('#2D53D3');
  });
});

describe('PUT /api/commander/settings desk_stations', () => {
  const good = [
    { id: 'front-desk-1', name: 'Front Desk 1', scanner_type: 'eseek_m280', flatbed_auto_trigger: false, printer_protocol: 'star-graphic', lan_printer_ip: '192.168.1.40', injected: 'x' },
    { id: 'cage', name: 'Cage', role: 'cage', scanner_type: 'usb_serial', scanner_baud: 9600, card_copies: 2 },
  ];

  it('rejects invalid station lists with 400 and leaves the row alone', async () => {
    const db = setupDb();
    for (const bad of [
      'nope',
      Array.from({ length: 13 }, (_, i) => ({ id: `d${i}`, name: `D${i}` })),
      [{ id: 'a b', name: 'Bad Id' }],
      [{ id: 'a', name: 'A' }, { id: 'A', name: 'B' }],
      [{ id: 'a', name: 'A', lan_printer_ip: '999.1.1.1' }],
      [{ id: 'a', name: 'A', scanner_baud: 1200 }],
      [{ id: 'a', name: 'A', flatbed_auto_trigger: 'on' }],
    ]) {
      const res = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(OWNER), body: { desk_customization: { desk_stations: bad } } });
      expect(res.statusCode, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect(db.tables.commander_venue_settings[0].desk_customization.desk_stations).toBeUndefined();
  });

  it('owner and manager save the cleaned list without touching sibling keys', async () => {
    const db = setupDb();
    const res = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(MANAGER), body: { desk_customization: { desk_stations: good } } });
    expect(res.statusCode).toBe(200);
    const desk = db.tables.commander_venue_settings[0].desk_customization;
    expect(desk.tablet_ops).toEqual({ auto_print_seat_ticket: true });
    expect(desk.gameTypes).toEqual(['NLH']);
    expect(desk.desk_stations).toHaveLength(2);
    expect(desk.desk_stations[0]).toMatchObject({ id: 'front-desk-1', scanner_type: 'eseek_m280', flatbed_auto_trigger: false, printer_protocol: 'star-graphic', lan_printer_ip: '192.168.1.40' });
    expect(desk.desk_stations[0].injected).toBeUndefined();
    expect(desk.desk_stations[1]).toMatchObject({ id: 'cage', role: 'cage', scanner_baud: 9600, card_copies: 2, printer_protocol: 'auto' });

    const clear = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(OWNER), body: { desk_customization: { desk_stations: [] } } });
    expect(clear.statusCode).toBe(200);
    expect(db.tables.commander_venue_settings[0].desk_customization.desk_stations).toEqual([]);
  });

  it('floor and cashier staff cannot change desk stations', async () => {
    for (const who of [FLOOR, CASHIER]) {
      const db = setupDb();
      const res = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(who), body: { desk_customization: { desk_stations: good } } });
      expect([401, 403]).toContain(res.statusCode);
      expect(db.tables.commander_venue_settings[0].desk_customization.desk_stations).toBeUndefined();
    }
    // Riding along with an interest-list change does not sneak stations in either.
    const db = setupDb();
    await call(settingsHandler, { method: 'PUT', headers: await staffHeader(FLOOR), body: { desk_customization: { gameTypes: ['NLH', 'PLO'], desk_stations: good } } });
    expect(db.tables.commander_venue_settings[0].desk_customization.desk_stations).toBeUndefined();
  });

  it('desk staff can read the station list (to pick their computer); TV devices cannot', () => {
    const data = { desk_customization: { desk_stations: [{ id: 'cage', name: 'Cage' }], gameTypes: [] } };
    expect(settingsForRole(data, { role: 'cashier', id: 'c1' }).desk_customization.desk_stations).toHaveLength(1);
    expect(settingsForRole(data, { role: 'floor', id: 'f1', isTvDevice: true }).desk_customization.desk_stations).toBeUndefined();
  });
});
