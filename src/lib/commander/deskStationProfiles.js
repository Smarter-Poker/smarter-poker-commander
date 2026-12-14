/**
 * Per-Desk Hardware Station Profiles (client + server safe).
 *
 * A venue defines up to 12 desk stations (Front Desk 1, Cage, Kiosk...) in
 * `commander_venue_settings.desk_customization.desk_stations`. Each station
 * carries its thermal printer, member-card print and ID scanner settings.
 * Each physical computer picks which station it is ("This Computer Is:"),
 * and applyStationProfileLocally() writes every one of the station's
 * settings into the same local preference keys the printer, card printing
 * and scanner code already read, in one step.
 *
 * Scanner health telemetry lives in scannerHealthTelemetry.js (re-exported
 * here) so scan screens can record events without loading this module.
 */
import { FLATBED_AUTO_TRIGGER_KEY, writeFlatbedAutoTrigger } from './flatbedAutoTrigger';
import { ACTIVE_DESK_STATION_KEY, STATION_ID_RE, SCANNER_TYPES, getActiveDeskStationId } from './scannerHealthTelemetry';

export {
  ACTIVE_DESK_STATION_KEY,
  SCANNER_TELEMETRY_KEY,
  SCANNER_TELEMETRY_EVENT,
  MAX_TELEMETRY_EVENTS,
  UNASSIGNED_STATION_ID,
  getActiveDeskStationId,
  readScannerTelemetryEvents,
  recordScannerTelemetryEvent,
  buildScannerTelemetryEvent,
  summarizeScannerTelemetry,
  getScannerTelemetrySummary,
  clearScannerTelemetry,
} from './scannerHealthTelemetry';
export { FLATBED_AUTO_TRIGGER_KEY };

export const DESK_STATION_CHANGE_EVENT = 'commander-desk-station-change';
// Same keys the existing code reads (memberCardPrint.js, escposPrinter.js,
// AddMemberModal.jsx / members.js). Guarded by tests/unit/deskStationProfiles.test.js.
export const CARD_PRINT_PREFS_KEY = 'commander_card_print_prefs';
export const PRINTER_PROTOCOL_KEY = 'commander_thermal_printer_protocol';
export const LAN_PRINTER_STORAGE_KEY = 'commander_lan_printer_config';
export const SCANNER_BAUD_PREF_KEY = 'commander_id_scanner_baud';
export const SCANNER_TYPE_PREF_KEY = 'commander_id_scanner_type';

export const MAX_DESK_STATIONS = 12;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PAIR_CODE_ALPHABET_RE = /^[A-HJ-NP-Z2-9]{6}$/;

export const STATION_ROLES = Object.freeze(['front_desk', 'cage', 'kiosk', 'tournament']);
export const CARD_PRINT_MODES = Object.freeze(['auto', 'print_station', 'browser']);
export const CARD_PRINT_FORMATS = Object.freeze(['80mm', 'cr80']);
export const PRINTER_PROTOCOLS = Object.freeze(['auto', 'star-graphic', 'escpos']);
export const STATION_SCANNER_TYPES = SCANNER_TYPES;
export const SCANNER_BAUDS = Object.freeze([9600, 19200, 38400, 57600, 115200]);
export const CARD_THEMES = Object.freeze(['light', 'dark', 'by_tier']);
export const CARD_DENSITIES = Object.freeze(['normal', 'crisp', 'bold']);
export const LAN_PORT_MIN = 9100;
export const LAN_PORT_MAX = 9109;
export const CARD_COPIES_MAX = 5;

const ROLE_SET = new Set(STATION_ROLES);
const MODE_SET = new Set(CARD_PRINT_MODES);
const FORMAT_SET = new Set(CARD_PRINT_FORMATS);
const PROTOCOL_SET = new Set(PRINTER_PROTOCOLS);
const SCANNER_SET = new Set(SCANNER_TYPES);
const BAUD_SET = new Set(SCANNER_BAUDS);
const THEME_SET = new Set(CARD_THEMES);
const DENSITY_SET = new Set(CARD_DENSITIES);
// Older drafts spelled the protocol with an underscore; the printer code reads a hyphen.
const PROTOCOL_ALIASES = { star_graphic: 'star-graphic', star: 'star-graphic', 'esc/pos': 'escpos', browser: 'auto' };

export const DEFAULT_STATION_PROFILE = Object.freeze({
  id: 'desk-1',
  name: 'Front Desk 1',
  role: 'front_desk',
  printer_mode: 'auto',
  printer_format: '80mm',
  printer_protocol: 'auto',
  lan_printer_ip: '',
  lan_printer_port: 9100,
  scanner_type: 'camera',
  scanner_baud: 115200,
  flatbed_auto_trigger: true,
  desk_pair_code: '',
  card_theme: 'light',
  card_density: 'crisp',
  card_copies: 1,
  auto_print_on_enroll: true,
  enabled: true,
});

/** Counter-display pair code: 6 characters from A-H J-N P-Z 2-9 (no 0/O/1/I), uppercase, spaces removed. */
export function normalizeStationPairCode(raw) {
  if (raw === null || raw === undefined) return '';
  const code = String(raw).replace(/[\s-]+/g, '').toUpperCase();
  return PAIR_CODE_ALPHABET_RE.test(code) ? code : '';
}

export function isValidIpv4(ip) {
  const m = IPV4_RE.exec(String(ip ?? '').trim());
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) {
    const part = m[i];
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  return true;
}

function lowerStr(v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

function normalizeProtocol(v) {
  const s = lowerStr(v);
  const mapped = PROTOCOL_ALIASES[s] || s;
  return PROTOCOL_SET.has(mapped) ? mapped : '';
}

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/** Make a URL-safe station id from a name ("Front Desk 1" -> "front-desk-1"). */
export function slugifyStationId(name, taken = []) {
  const used = new Set((Array.isArray(taken) ? taken : []).map((t) => String(t).toLowerCase()));
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'desk';
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`.slice(0, 40);
    n += 1;
  }
  return candidate;
}

/** Returns an error message (Title Case) or null when the list is acceptable. */
export function validateDeskStations(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return 'Desk Stations Must Be A List Of Station Profiles';
  if (raw.length > MAX_DESK_STATIONS) return `Desk Stations Cannot Exceed ${MAX_DESK_STATIONS} Station Profiles`;

  const seenIds = new Set();
  const seenNames = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    const label = `Desk Station #${i + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return `${label} Must Be An Object`;

    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || !STATION_ID_RE.test(id)) return `${label} Has An Invalid Station ID`;
    if (seenIds.has(id.toLowerCase())) return 'Desk Station IDs Must Be Unique';
    seenIds.add(id.toLowerCase());

    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 64) return `${label} Name Must Be Between 1 And 64 Characters`;
    if (seenNames.has(name.toLowerCase())) return 'Desk Station Names Must Be Unique';
    seenNames.add(name.toLowerCase());

    if (item.role !== undefined && !ROLE_SET.has(lowerStr(item.role))) return `${label} Role Is Invalid`;
    if (item.printer_mode !== undefined && !MODE_SET.has(lowerStr(item.printer_mode))) return `${label} Card Print Mode Is Invalid`;
    if (item.printer_format !== undefined && !FORMAT_SET.has(lowerStr(item.printer_format))) return `${label} Card Format Must Be 80mm Or CR80`;
    if (item.printer_protocol !== undefined && !normalizeProtocol(item.printer_protocol)) return `${label} Printer Protocol Is Invalid`;
    if (!isBlank(item.lan_printer_ip) && (typeof item.lan_printer_ip !== 'string' || !isValidIpv4(item.lan_printer_ip))) {
      return `${label} LAN Printer IP Must Be A Valid IPv4 Address`;
    }
    if (!isBlank(item.lan_printer_port)) {
      const p = Number(item.lan_printer_port);
      if (typeof item.lan_printer_port === 'boolean' || !Number.isInteger(p) || p < LAN_PORT_MIN || p > LAN_PORT_MAX) {
        return `${label} LAN Printer Port Must Be Between ${LAN_PORT_MIN} And ${LAN_PORT_MAX}`;
      }
    }
    if (item.scanner_type !== undefined && !SCANNER_SET.has(lowerStr(item.scanner_type))) return `${label} Scanner Type Is Invalid`;
    if (!isBlank(item.scanner_baud)) {
      if (typeof item.scanner_baud === 'boolean' || !BAUD_SET.has(Number(item.scanner_baud))) return `${label} Scanner Baud Rate Is Invalid`;
    }
    if (!isBlank(item.desk_pair_code) && !normalizeStationPairCode(item.desk_pair_code)) {
      return `${label} Pair Code Must Be 6 Valid Characters`;
    }
    if (item.card_theme !== undefined && !THEME_SET.has(lowerStr(item.card_theme))) return `${label} Card Theme Is Invalid`;
    if (item.card_density !== undefined && !DENSITY_SET.has(lowerStr(item.card_density))) return `${label} Card Density Is Invalid`;
    if (!isBlank(item.card_copies)) {
      const c = Number(item.card_copies);
      if (typeof item.card_copies === 'boolean' || !Number.isInteger(c) || c < 1 || c > CARD_COPIES_MAX) {
        return `${label} Card Copies Must Be Between 1 And ${CARD_COPIES_MAX}`;
      }
    }
    for (const [field, fieldLabel] of [
      ['flatbed_auto_trigger', 'Hands-Free Flatbed'],
      ['auto_print_on_enroll', 'Auto-Print On Enroll'],
      ['enabled', 'Enabled'],
    ]) {
      if (item[field] !== undefined && typeof item[field] !== 'boolean') return `${label} ${fieldLabel} Must Be True Or False`;
    }
  }
  return null;
}

/** Clean one station (or null when it cannot be a station). */
export function normalizeDeskStation(item, index = 0) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const d = DEFAULT_STATION_PROFILE;
  const rawId = typeof item.id === 'string' ? item.id.trim() : '';
  const id = STATION_ID_RE.test(rawId) ? rawId : `desk-${index + 1}`;
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 64) : `Desk ${index + 1}`;
  const pick = (v, set, fallback) => (set.has(lowerStr(v)) ? lowerStr(v) : fallback);
  const port = Number(item.lan_printer_port);
  const baud = Number(item.scanner_baud);
  const copies = Number(item.card_copies);
  return {
    id,
    name,
    role: pick(item.role, ROLE_SET, d.role),
    printer_mode: pick(item.printer_mode, MODE_SET, d.printer_mode),
    printer_format: pick(item.printer_format, FORMAT_SET, d.printer_format),
    printer_protocol: normalizeProtocol(item.printer_protocol) || d.printer_protocol,
    lan_printer_ip: typeof item.lan_printer_ip === 'string' && isValidIpv4(item.lan_printer_ip) ? item.lan_printer_ip.trim() : '',
    lan_printer_port: Number.isInteger(port) && port >= LAN_PORT_MIN && port <= LAN_PORT_MAX ? port : d.lan_printer_port,
    scanner_type: pick(item.scanner_type, SCANNER_SET, d.scanner_type),
    scanner_baud: BAUD_SET.has(baud) ? baud : d.scanner_baud,
    flatbed_auto_trigger: item.flatbed_auto_trigger !== false,
    desk_pair_code: normalizeStationPairCode(item.desk_pair_code),
    card_theme: pick(item.card_theme, THEME_SET, d.card_theme),
    card_density: pick(item.card_density, DENSITY_SET, d.card_density),
    card_copies: Number.isInteger(copies) && copies >= 1 && copies <= CARD_COPIES_MAX ? copies : d.card_copies,
    auto_print_on_enroll: item.auto_print_on_enroll !== false,
    enabled: item.enabled !== false,
  };
}

/** Clean a station list: max 12, unique ids (case-insensitive), unknown fields dropped. */
export function normalizeDeskStations(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (out.length >= MAX_DESK_STATIONS) break;
    const clean = normalizeDeskStation(item, out.length);
    if (!clean) continue;
    let { id } = clean;
    if (seen.has(id.toLowerCase())) {
      // A broken id fell back to desk-N and collided: give it a free one.
      if (STATION_ID_RE.test(typeof item.id === 'string' ? item.id.trim() : '')) continue;
      id = slugifyStationId(clean.name, [...seen]);
    }
    seen.add(id.toLowerCase());
    out.push({ ...clean, id });
  }
  return out;
}

/** The station list saved for the venue, from a settings payload. */
export function extractDeskStations(settings) {
  const desk = settings && typeof settings === 'object' ? settings.desk_customization : null;
  return normalizeDeskStations(desk && typeof desk === 'object' ? desk.desk_stations : null);
}

function safeStorage(storage) {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

function readJsonKey(ls, key) {
  try {
    const raw = ls.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Forget which station this computer is (its printer/scanner settings stay as they are). */
export function clearActiveDeskStation(storage) {
  const ls = safeStorage(storage);
  if (!ls) return false;
  try {
    ls.removeItem(ACTIVE_DESK_STATION_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Make this computer the given station: writes the station id plus every
 * printer, card and scanner preference in one step.
 * Returns { applied, stationId, profile, written: [keys] }.
 */
export function applyStationProfileLocally(profile, storage) {
  const clean = normalizeDeskStation(profile, 0);
  if (!clean || !profile || typeof profile.id !== 'string' || !STATION_ID_RE.test(profile.id.trim())) {
    return { applied: false, stationId: null, profile: null, written: [] };
  }
  const ls = safeStorage(storage);
  if (!ls) return { applied: false, stationId: clean.id, profile: clean, written: [] };

  const written = [];
  try {
    // 1. Member card print settings (memberCardPrint.js shape).
    const card = readJsonKey(ls, CARD_PRINT_PREFS_KEY);
    ls.setItem(CARD_PRINT_PREFS_KEY, JSON.stringify({
      ...card,
      format: clean.printer_format,
      mode: clean.printer_mode,
      theme: clean.card_theme,
      density: clean.card_density,
      copies: clean.card_copies,
      autoPrintOnEnroll: clean.auto_print_on_enroll,
    }));
    written.push(CARD_PRINT_PREFS_KEY);

    // 2. Thermal printer protocol + network printer (escposPrinter.js shape).
    ls.setItem(PRINTER_PROTOCOL_KEY, clean.printer_protocol);
    written.push(PRINTER_PROTOCOL_KEY);
    const lan = readJsonKey(ls, LAN_PRINTER_STORAGE_KEY);
    if (clean.lan_printer_ip) {
      const sameHost = lan.host === clean.lan_printer_ip && Number(lan.port || 9100) === clean.lan_printer_port;
      ls.setItem(LAN_PRINTER_STORAGE_KEY, JSON.stringify({
        ...(sameHost ? lan : {}),
        host: clean.lan_printer_ip,
        port: clean.lan_printer_port,
        name: sameHost && lan.name ? lan.name : `${clean.name} Printer (${clean.lan_printer_ip})`,
        protocol: clean.printer_protocol === 'star-graphic' ? 'star-graphic' : (sameHost && lan.protocol ? lan.protocol : 'escpos'),
        fromStation: clean.id,
      }));
      written.push(LAN_PRINTER_STORAGE_KEY);
    } else if (lan.fromStation) {
      // The network printer came from another station's profile: drop it.
      // A printer staff set up by hand on this computer is left alone.
      ls.removeItem(LAN_PRINTER_STORAGE_KEY);
      written.push(LAN_PRINTER_STORAGE_KEY);
    }

    // 3. ID scanner: type, serial speed and the M280 hands-free switch.
    ls.setItem(SCANNER_TYPE_PREF_KEY, clean.scanner_type);
    ls.setItem(SCANNER_BAUD_PREF_KEY, String(clean.scanner_baud));
    writeFlatbedAutoTrigger(clean.flatbed_auto_trigger, ls);
    written.push(SCANNER_TYPE_PREF_KEY, SCANNER_BAUD_PREF_KEY, FLATBED_AUTO_TRIGGER_KEY);

    // 4. Last: which station this computer is.
    ls.setItem(ACTIVE_DESK_STATION_KEY, clean.id);
    written.push(ACTIVE_DESK_STATION_KEY);
  } catch {
    return { applied: false, stationId: clean.id, profile: clean, written };
  }

  if (storage === undefined && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(DESK_STATION_CHANGE_EVENT, { detail: { stationId: clean.id } }));
    } catch { /* ignore */ }
  }
  return { applied: true, stationId: clean.id, profile: clean, written };
}

/** Which saved station this computer is (null when unset or the station was removed). */
export function resolveActiveStation(stations, storage) {
  const id = getActiveDeskStationId(safeStorage(storage));
  if (!id) return null;
  const list = Array.isArray(stations) ? stations : [];
  return list.find((s) => s && String(s.id).toLowerCase() === id.toLowerCase()) || null;
}
