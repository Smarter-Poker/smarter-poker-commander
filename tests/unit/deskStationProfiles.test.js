/**
 * Per-Desk Hardware Station Profiles & Scanner Health Telemetry (roadmap item 9).
 * Validation / normalisation, apply-profile, the 100-event ring buffer and the
 * per-station summary.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_STATION_PROFILE,
  MAX_DESK_STATIONS,
  ACTIVE_DESK_STATION_KEY,
  CARD_PRINT_PREFS_KEY,
  PRINTER_PROTOCOL_KEY,
  LAN_PRINTER_STORAGE_KEY,
  SCANNER_BAUD_PREF_KEY,
  SCANNER_TYPE_PREF_KEY,
  FLATBED_AUTO_TRIGGER_KEY,
  SCANNER_TELEMETRY_KEY,
  validateDeskStations,
  normalizeDeskStations,
  normalizeStationPairCode,
  extractDeskStations,
  applyStationProfileLocally,
  clearActiveDeskStation,
  resolveActiveStation,
  slugifyStationId,
  getActiveDeskStationId,
  recordScannerTelemetryEvent,
  readScannerTelemetryEvents,
  getScannerTelemetrySummary,
  summarizeScannerTelemetry,
  buildScannerTelemetryEvent,
  clearScannerTelemetry,
  MAX_TELEMETRY_EVENTS,
} from '../../src/lib/commander/deskStationProfiles';
import * as escpos from '../../src/lib/commander/escposPrinter';
import { CARD_PRINT_PREFS_KEY as CARD_KEY_SOURCE } from '../../src/lib/commander/memberCardPrint';
import { FLATBED_AUTO_TRIGGER_KEY as FLATBED_KEY_SOURCE, readFlatbedAutoTrigger } from '../../src/lib/commander/flatbedAutoTrigger';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');

function memStorage(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

const station = (over = {}) => ({ ...DEFAULT_STATION_PROFILE, ...over });

describe('station profile keys match the code that reads them', () => {
  it('uses the printer, card and flatbed keys the existing modules read', () => {
    expect(PRINTER_PROTOCOL_KEY).toBe(escpos.PRINTER_PROTOCOL_KEY);
    expect(LAN_PRINTER_STORAGE_KEY).toBe(escpos.LAN_PRINTER_STORAGE_KEY);
    expect(CARD_PRINT_PREFS_KEY).toBe(CARD_KEY_SOURCE);
    expect(FLATBED_AUTO_TRIGGER_KEY).toBe(FLATBED_KEY_SOURCE);
    for (const f of ['src/components/commander/members/AddMemberModal.jsx', 'pages/commander/members.js']) {
      expect(fs.readFileSync(path.join(root, f), 'utf8')).toContain(`'${SCANNER_BAUD_PREF_KEY}'`);
    }
  });

  it('does not depend on the counter-display module another lane owns', () => {
    const src = fs.readFileSync(path.join(root, 'src/lib/commander/deskStationProfiles.js'), 'utf8');
    expect(src).not.toMatch(/deskDisplayMirror/);
  });
});

describe('validateDeskStations', () => {
  it('accepts null, an empty list and a full valid list', () => {
    expect(validateDeskStations(null)).toBeNull();
    expect(validateDeskStations(undefined)).toBeNull();
    expect(validateDeskStations([])).toBeNull();
    const list = Array.from({ length: 12 }, (_, i) => station({ id: `desk-${i + 1}`, name: `Desk ${i + 1}` }));
    expect(validateDeskStations(list)).toBeNull();
  });

  it('rejects more than 12 stations, non-lists and non-objects', () => {
    const list = Array.from({ length: 13 }, (_, i) => station({ id: `d${i}`, name: `D ${i}` }));
    expect(validateDeskStations(list)).toMatch(/Cannot Exceed 12/);
    expect(validateDeskStations({})).toMatch(/Must Be A List/);
    expect(validateDeskStations(['x'])).toMatch(/Must Be An Object/);
  });

  it('rejects bad ids, duplicate ids (any case) and duplicate names', () => {
    expect(validateDeskStations([station({ id: 'bad id!' })])).toMatch(/Invalid Station ID/);
    expect(validateDeskStations([station({ id: 'a', name: 'A' }), station({ id: 'A', name: 'B' })])).toMatch(/IDs Must Be Unique/);
    expect(validateDeskStations([station({ id: 'a', name: 'Cage' }), station({ id: 'b', name: 'cage' })])).toMatch(/Names Must Be Unique/);
    expect(validateDeskStations([station({ name: '' })])).toMatch(/Name Must Be/);
    expect(validateDeskStations([station({ name: 'x'.repeat(65) })])).toMatch(/Name Must Be/);
  });

  it('rejects every bad hardware field', () => {
    const bad = [
      [{ role: 'bar' }, /Role/],
      [{ printer_mode: 'fax' }, /Card Print Mode/],
      [{ printer_format: 'a4' }, /80mm Or CR80/],
      [{ printer_protocol: 'zpl' }, /Printer Protocol/],
      [{ lan_printer_ip: '192.168.1.300' }, /IPv4/],
      [{ lan_printer_ip: '010.0.0.1' }, /IPv4/],
      [{ lan_printer_port: 80 }, /9100 And 9109/],
      [{ lan_printer_port: true }, /Port/],
      [{ scanner_type: 'laser' }, /Scanner Type/],
      [{ scanner_baud: 4800 }, /Baud/],
      [{ desk_pair_code: 'ABC10O' }, /Pair Code/],
      [{ card_theme: 'neon' }, /Card Theme/],
      [{ card_density: 'heavy' }, /Card Density/],
      [{ card_copies: 6 }, /Card Copies/],
      [{ card_copies: 1.5 }, /Card Copies/],
      [{ flatbed_auto_trigger: 'yes' }, /Hands-Free Flatbed/],
      [{ auto_print_on_enroll: 1 }, /Auto-Print/],
      [{ enabled: 'true' }, /Enabled/],
    ];
    for (const [over, re] of bad) {
      expect(validateDeskStations([station(over)]), JSON.stringify(over)).toMatch(re);
    }
  });

  it('accepts blank optional fields and the legacy protocol spelling', () => {
    expect(validateDeskStations([station({ lan_printer_ip: '', lan_printer_port: '', desk_pair_code: ' ', scanner_baud: null })])).toBeNull();
    expect(validateDeskStations([station({ printer_protocol: 'star_graphic' })])).toBeNull();
  });
});

describe('normalizeDeskStations', () => {
  it('drops unknown fields, fills defaults and caps at 12', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, hacker: '<script>' }));
    const out = normalizeDeskStations(many);
    expect(out).toHaveLength(MAX_DESK_STATIONS);
    expect(out[0].hacker).toBeUndefined();
    expect(out[0]).toEqual({ ...DEFAULT_STATION_PROFILE, id: 's0', name: 'S0' });
  });

  it('maps the legacy protocol, keeps valid values and clamps invalid ones', () => {
    const [a] = normalizeDeskStations([{
      id: 'cage', name: 'Cage', role: 'CAGE', printer_protocol: 'star_graphic', lan_printer_ip: '10.0.0.5',
      lan_printer_port: 9101, scanner_type: 'eseek_m280', scanner_baud: '9600', flatbed_auto_trigger: false,
      desk_pair_code: 'ab c2d3', card_copies: 3, card_theme: 'by_tier', enabled: false,
    }]);
    expect(a).toMatchObject({
      role: 'cage', printer_protocol: 'star-graphic', lan_printer_ip: '10.0.0.5', lan_printer_port: 9101,
      scanner_type: 'eseek_m280', scanner_baud: 9600, flatbed_auto_trigger: false, desk_pair_code: 'ABC2D3',
      card_copies: 3, card_theme: 'by_tier', enabled: false,
    });
    const [b] = normalizeDeskStations([{ id: 'x', name: 'X', lan_printer_port: 22, card_copies: 9, scanner_baud: 1 }]);
    expect(b.lan_printer_port).toBe(9100);
    expect(b.card_copies).toBe(1);
    expect(b.scanner_baud).toBe(115200);
  });

  it('keeps the first of duplicate ids and re-ids broken ones that collide', () => {
    const out = normalizeDeskStations([
      { id: 'desk-1', name: 'One' },
      { id: 'DESK-1', name: 'Dup' },
      { id: 'bad id', name: 'Front Desk 2' },
      { id: '???', name: 'Broken' },
    ]);
    expect(out.map((s) => s.name)).toEqual(['One', 'Front Desk 2', 'Broken']);
    expect(new Set(out.map((s) => s.id.toLowerCase())).size).toBe(3);
  });

  it('reads the list out of a settings payload', () => {
    expect(extractDeskStations({ desk_customization: { desk_stations: [{ id: 'k', name: 'Kiosk' }] } })[0].name).toBe('Kiosk');
    expect(extractDeskStations({})).toEqual([]);
    expect(extractDeskStations(null)).toEqual([]);
  });

  it('pair codes and slugs', () => {
    expect(normalizeStationPairCode(' abc 234 ')).toBe('ABC234');
    expect(normalizeStationPairCode('ABCDE1')).toBe('');
    expect(normalizeStationPairCode('ABCDEFG')).toBe('');
    expect(slugifyStationId('Front Desk 1', [])).toBe('front-desk-1');
    expect(slugifyStationId('Front Desk 1', ['front-desk-1'])).toBe('front-desk-1-2');
    expect(slugifyStationId('!!!', [])).toBe('desk');
  });
});

describe('applyStationProfileLocally', () => {
  it('writes every printer, card and scanner setting plus the station id in one step', () => {
    const ls = memStorage({ [CARD_PRINT_PREFS_KEY]: JSON.stringify({ format: '80mm', extra: 'kept' }) });
    const result = applyStationProfileLocally(station({
      id: 'cage', name: 'Cage', printer_format: 'cr80', printer_mode: 'print_station', card_theme: 'dark',
      card_density: 'bold', card_copies: 2, auto_print_on_enroll: false, printer_protocol: 'star-graphic',
      lan_printer_ip: '192.168.1.40', lan_printer_port: 9100, scanner_type: 'usb_serial', scanner_baud: 9600,
      flatbed_auto_trigger: false,
    }), ls);
    expect(result.applied).toBe(true);
    expect(result.stationId).toBe('cage');
    const d = ls.dump();
    expect(JSON.parse(d[CARD_PRINT_PREFS_KEY])).toEqual({
      format: 'cr80', mode: 'print_station', theme: 'dark', density: 'bold', copies: 2, autoPrintOnEnroll: false, extra: 'kept',
    });
    expect(d[PRINTER_PROTOCOL_KEY]).toBe('star-graphic');
    expect(JSON.parse(d[LAN_PRINTER_STORAGE_KEY])).toMatchObject({ host: '192.168.1.40', port: 9100, protocol: 'star-graphic', fromStation: 'cage' });
    expect(d[SCANNER_BAUD_PREF_KEY]).toBe('9600');
    expect(d[SCANNER_TYPE_PREF_KEY]).toBe('usb_serial');
    expect(d[FLATBED_AUTO_TRIGGER_KEY]).toBe('0');
    expect(readFlatbedAutoTrigger(ls)).toBe(false);
    expect(d[ACTIVE_DESK_STATION_KEY]).toBe('cage');
    expect(getActiveDeskStationId(ls)).toBe('cage');
  });

  it('switching to a station without a network printer drops only a station-set printer', () => {
    const ls = memStorage();
    applyStationProfileLocally(station({ id: 'a', name: 'A', lan_printer_ip: '10.0.0.9' }), ls);
    applyStationProfileLocally(station({ id: 'b', name: 'B', lan_printer_ip: '' }), ls);
    expect(ls.getItem(LAN_PRINTER_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(FLATBED_AUTO_TRIGGER_KEY)).toBe('1');

    const manual = memStorage({ [LAN_PRINTER_STORAGE_KEY]: JSON.stringify({ host: '10.1.1.1', port: 9100, name: 'Hand Set' }) });
    applyStationProfileLocally(station({ id: 'b', name: 'B' }), manual);
    expect(JSON.parse(manual.getItem(LAN_PRINTER_STORAGE_KEY)).name).toBe('Hand Set');
  });

  it('refuses a profile without a valid id and survives storage errors', () => {
    const ls = memStorage();
    expect(applyStationProfileLocally({ name: 'No Id' }, ls).applied).toBe(false);
    expect(applyStationProfileLocally(null, ls).applied).toBe(false);
    expect(ls.dump()).toEqual({});
    const broken = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(applyStationProfileLocally(station(), broken).applied).toBe(false);
    expect(applyStationProfileLocally(station(), null).applied).toBe(false);
  });

  it('resolves and clears the active station', () => {
    const ls = memStorage();
    const list = normalizeDeskStations([{ id: 'front', name: 'Front' }, { id: 'cage', name: 'Cage' }]);
    applyStationProfileLocally(list[1], ls);
    expect(resolveActiveStation(list, ls).name).toBe('Cage');
    expect(resolveActiveStation([list[0]], ls)).toBeNull();
    clearActiveDeskStation(ls);
    expect(resolveActiveStation(list, ls)).toBeNull();
  });
});

describe('scanner health telemetry', () => {
  it('builds clean events with no personal data', () => {
    const ev = buildScannerTelemetryEvent({
      success: true, method: 'MRZ', capture_ms: 812.4, scanner_type: 'eseek_m280', first_name: 'Jane', error_code: '<b>x</b>',
    }, 'cage');
    expect(ev).toMatchObject({ station_id: 'cage', method: 'mrz', success: true, capture_ms: 812, scanner_type: 'eseek_m280', hardware_error: false });
    expect(ev.first_name).toBeUndefined();
    expect(ev.error_code).toBe('bxb');
    expect(Object.keys(ev).sort()).toEqual(['capture_ms', 'error_code', 'hardware_error', 'method', 'scanner_type', 'station_id', 'success', 'ts']);
    const hw = buildScannerTelemetryEvent({ success: true, hardware_error: true, capture_ms: -5, method: 'laser' });
    expect(hw).toMatchObject({ success: false, hardware_error: true, capture_ms: null, method: 'barcode', station_id: 'unassigned' });
    expect(buildScannerTelemetryEvent({}).success).toBe(false);
    expect(buildScannerTelemetryEvent({ capture_ms: 999999 }).capture_ms).toBeNull();
  });

  it('tags events with this computer\'s station and keeps only the newest 100', () => {
    const ls = memStorage();
    applyStationProfileLocally(station({ id: 'front', name: 'Front' }), ls);
    for (let i = 0; i < 130; i += 1) {
      recordScannerTelemetryEvent({ success: i % 2 === 0, capture_ms: i, ts: new Date(Date.UTC(2026, 11, 13, 0, 0, i)).toISOString() }, ls);
    }
    const events = readScannerTelemetryEvents(ls);
    expect(events).toHaveLength(MAX_TELEMETRY_EVENTS);
    expect(events[0].capture_ms).toBe(30);
    expect(events[99].capture_ms).toBe(129);
    expect(events.every((e) => e.station_id === 'front')).toBe(true);
  });

  it('summarises success rate, average capture time and recent hardware errors per station', () => {
    const ls = memStorage();
    const rec = (e) => recordScannerTelemetryEvent(e, ls);
    rec({ station_id: 'cage', success: true, method: 'barcode', capture_ms: 400, scanner_type: 'eseek_m280' });
    rec({ station_id: 'cage', success: true, method: 'ocr', capture_ms: 800, scanner_type: 'eseek_m280' });
    rec({ station_id: 'cage', success: false, method: 'barcode', capture_ms: 5000, error_code: 'no_id_detected' });
    rec({ station_id: 'cage', hardware_error: true, error_code: 'USB Disconnected', scanner_type: 'eseek_m280' });
    rec({ station_id: 'front', success: true, method: 'mrz', capture_ms: 100 });
    const cage = getScannerTelemetrySummary('cage', ls);
    expect(cage).toMatchObject({
      totalScans: 4, successCount: 2, failedCount: 2, successRatePct: 50, avgCaptureMs: 600,
      hardwareErrorCount: 1, ocrCount: 1, barcodeCount: 3,
    });
    expect(cage.recentHardwareErrors).toHaveLength(1);
    expect(cage.recentHardwareErrors[0].error_code).toBe('USB Disconnected');
    expect(cage.byScannerType.eseek_m280).toBe(3);
    expect(getScannerTelemetrySummary('front', ls)).toMatchObject({ totalScans: 1, successRatePct: 100, avgCaptureMs: 100, mrzCount: 1 });
    expect(getScannerTelemetrySummary(null, ls).totalScans).toBe(5);
    expect(summarizeScannerTelemetry([], 'x')).toMatchObject({ totalScans: 0, successRatePct: 0, avgCaptureMs: null, lastScanAt: null });

    clearScannerTelemetry('cage', ls);
    expect(getScannerTelemetrySummary(null, ls).totalScans).toBe(1);
    clearScannerTelemetry(null, ls);
    expect(ls.getItem(SCANNER_TELEMETRY_KEY)).toBeNull();
  });

  it('never throws on corrupt or missing storage', () => {
    const ls = memStorage({ [SCANNER_TELEMETRY_KEY]: '{not json' });
    expect(readScannerTelemetryEvents(ls)).toEqual([]);
    expect(() => recordScannerTelemetryEvent({ success: true }, ls)).not.toThrow();
    expect(readScannerTelemetryEvents(ls)).toHaveLength(1);
    expect(recordScannerTelemetryEvent({ success: true }, null).success).toBe(true);
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => {} };
    expect(() => recordScannerTelemetryEvent({ success: true }, broken)).not.toThrow();
  });
});
