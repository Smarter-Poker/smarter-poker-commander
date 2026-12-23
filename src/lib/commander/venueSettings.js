/**
 * The room settings that other routes obey, with their defaults (2026-12-07,
 * wave-2 QA D-8). Settings used to save and then do nothing: the waitlist had
 * no size limit, new tables ignored the default seat count, new tournaments
 * ignored the default stack, and so on. Every consumer reads the same effective
 * values from here. A stored null means "not set" and takes the default.
 */
import { createClient } from '../supabaseServerClient';
import { requireServiceRoleKey } from './serviceRoleKey';
import {
  clearVenueSettingsCache,
  cloneVenueSettingsValue,
  readVenueSettingsWithCache,
} from './venueSettingsCache';

export { clearVenueSettingsCache };

export const VENUE_SETTINGS_SELECT_COLUMNS = [
  'default_wait_time_per_player',
  'auto_refresh_interval',
  'late_reg_levels',
  'default_starting_chips',
  'max_waitlist_size',
  'max_tables',
  'default_seats_per_table',
  'show_player_names_on_display',
  'default_game_type',
  'default_stakes',
  'time_billing_rate',
  'sms_notifications_enabled',
  'push_notifications_enabled',
  'call_timeout_minutes',
  'tc_config:desk_customization->tc_config',
].join(', ');

export const SETTING_DEFAULTS = Object.freeze({
  default_wait_time_per_player: 15,
  auto_refresh_interval: 30,
  late_reg_levels: 6,
  default_starting_chips: 20000,
  max_waitlist_size: null, // no limit unless the room sets one
  max_tables: null, // no limit unless the room sets one
  default_seats_per_table: 9,
  show_player_names_on_display: true,
  default_game_type: 'NLH',
  default_stakes: '1/3',
  time_billing_rate: 0,
  sms_notifications_enabled: true,
  push_notifications_enabled: true,
  sms_cooldown_minutes: 5,
  call_timeout_minutes: 5,
});

export const DEFAULT_FLOOR_CALL_TYPES = Object.freeze(['Floor', 'Brush', 'Chip Runner', 'Security', 'Food & Drink', 'Cage']);
export const DEFAULT_SMS_SEAT_CALL_TEMPLATE =
  'Your seat is ready at {{venue}}. Please check in at the brush desk within {{timeout}} minutes.';
export const DEFAULT_SMS_TIMEOUT_TEMPLATE =
  'Your seat call at {{venue}} has timed out. Visit the front desk to rejoin the waitlist.';

function num(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Normalise per-game rate overrides: a list, or an object keyed by game. */
export function normalizeGameRateOverrides(raw) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object') {
    list = Object.entries(raw).map(([k, v]) => {
      const entry = v && typeof v === 'object' ? { ...v } : { time_rate: v };
      if (!entry.game) {
        const [game, ...rest] = String(k).trim().split(/\s+/);
        entry.game = game;
        if (!entry.stakes && rest.length) entry.stakes = rest.join(' ');
      }
      return entry;
    });
  }
  return list
    .filter((o) => o && typeof o === 'object' && String(o.game || '').trim())
    .slice(0, 50)
    .map((o, idx) => ({
      id: String(o.id || `ovr-${idx + 1}`).slice(0, 60),
      game: String(o.game).trim().toUpperCase().slice(0, 20),
      stakes: String(o.stakes || '').trim().slice(0, 20),
      time_rate: Math.max(0, Math.min(500, num(o.time_rate, 0))),
      comp_rate: Math.max(0, Math.min(100, num(o.comp_rate, 0))),
    }));
}

const normStakes = (s) => String(s || '').replace(/[$\s]/g, '').toLowerCase();

/**
 * The hourly time rate for a game: an override matching game and stakes, else
 * one matching the game with no stakes, else the room rate.
 */
export function timeRateFor(settings, gameType, stakes) {
  const base = num(settings?.time_billing_rate, 0);
  const g = String(gameType || '').trim().toUpperCase();
  if (!g) return base;
  const list = normalizeGameRateOverrides(settings?.game_rate_overrides);
  const exact = list.find((o) => o.game === g && o.stakes && normStakes(o.stakes) === normStakes(stakes));
  if (exact) return exact.time_rate;
  const gameOnly = list.find((o) => o.game === g && !o.stakes);
  return gameOnly ? gameOnly.time_rate : base;
}

/** Floor call categories as the room set them. */
export function floorCallTypes(settings) {
  const list = Array.isArray(settings?.floor_call_types) ? settings.floor_call_types : [];
  const clean = [...new Set(list.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 30);
  return clean.length ? clean : [...DEFAULT_FLOOR_CALL_TYPES];
}

/** Fill {{venue}} and {{timeout}} into an SMS template. */
export function renderSmsTemplate(template, { venue, timeout } = {}) {
  return String(template || '')
    .replace(/\{\{\s*venue\s*\}\}/gi, String(venue || 'the poker room'))
    .replace(/\{\{\s*timeout\s*\}\}/gi, String(timeout ?? ''))
    .slice(0, 480);
}

/** Effective settings from a commander_venue_settings row (pure). */
export function effectiveVenueSettings(row) {
  const r = row && typeof row === 'object' ? row : {};
  const rawTc = r.tc_config !== undefined
    ? r.tc_config
    : (r.desk_customization && typeof r.desk_customization === 'object'
        ? r.desk_customization.tc_config
        : null);
  const tc = rawTc && typeof rawTc === 'object' && !Array.isArray(rawTc) ? rawTc : {};
  const d = SETTING_DEFAULTS;
  const maxWait = num(r.max_waitlist_size, d.max_waitlist_size);
  const maxTables = num(r.max_tables, d.max_tables);
  return {
    default_wait_time_per_player: num(r.default_wait_time_per_player, d.default_wait_time_per_player),
    auto_refresh_interval: num(r.auto_refresh_interval, d.auto_refresh_interval),
    late_reg_levels: num(r.late_reg_levels, d.late_reg_levels),
    default_starting_chips: num(r.default_starting_chips, d.default_starting_chips),
    max_waitlist_size: maxWait && maxWait > 0 ? maxWait : null,
    max_tables: maxTables && maxTables > 0 ? maxTables : null,
    default_seats_per_table: num(r.default_seats_per_table, d.default_seats_per_table),
    show_player_names_on_display: r.show_player_names_on_display !== false,
    default_game_type: String(r.default_game_type || '').trim() || d.default_game_type,
    default_stakes: String(r.default_stakes || '').trim() || d.default_stakes,
    time_billing_rate: num(r.time_billing_rate, d.time_billing_rate),
    game_rate_overrides: normalizeGameRateOverrides(tc.game_rate_overrides),
    floor_call_types: floorCallTypes(tc),
    sms_notifications_enabled: r.sms_notifications_enabled !== false,
    push_notifications_enabled: r.push_notifications_enabled !== false,
    sms_cooldown_minutes: num(tc.sms_cooldown_minutes, d.sms_cooldown_minutes),
    sms_seat_call_template: String(tc.sms_seat_call_template || '').trim() || DEFAULT_SMS_SEAT_CALL_TEMPLATE,
    sms_timeout_template: String(tc.sms_timeout_template || '').trim() || DEFAULT_SMS_TIMEOUT_TEMPLATE,
    call_timeout_minutes: num(r.call_timeout_minutes, d.call_timeout_minutes),
    // Needs Attention alert switches (Settings, Waitlist & Floor). ON unless saved off.
    floor_alert_push_due: tc.floor_alert_push_due !== false,
    floor_alert_tablets: tc.floor_alert_tablets !== false,
    floor_alert_clocks: tc.floor_alert_clocks !== false,
    urgent_call_phone_alerts: tc.urgent_call_phone_alerts !== false,
    // Text a feeder player when a main seat opens for them. OFF unless the room saved it on.
    feeder_move_text_enabled: tc.feeder_move_text_enabled === true,
  };
}

let _sb = null;
function sb() {
  if (!_sb) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venueSettings');
    _sb = createClient(url, key);
  }
  return _sb;
}

/** Load a room's effective settings. Never throws: a failed read gives defaults. */
export async function loadVenueSettings(venueId, client = null) {
  const key = String(venueId ?? '').trim();
  if (!key) return cloneVenueSettingsValue(effectiveVenueSettings(null));
  try {
    const db = client || sb();
    return await readVenueSettingsWithCache(db, key, Date.now(), async () => {
      try {
        const { data, error } = await db
          .from('commander_venue_settings')
          .select(VENUE_SETTINGS_SELECT_COLUMNS)
          .eq('venue_id', venueId)
          .maybeSingle();
        if (error) throw error;
        return { cacheable: true, value: effectiveVenueSettings(data) };
      } catch (err) {
        console.warn('[venueSettings] read failed, using defaults:', err?.message || err);
        return { cacheable: false, value: effectiveVenueSettings(null) };
      }
    });
  } catch (err) {
    console.warn('[venueSettings] read failed, using defaults:', err?.message || err);
    return cloneVenueSettingsValue(effectiveVenueSettings(null));
  }
}

/**
 * Whether the room's waitlist is at its "Max Waitlist Size" (all games, names
 * waiting or called). Returns { full, max, count }. A failed count never
 * blocks a join.
 */
export async function waitlistCapacity(client, venueId) {
  const st = await loadVenueSettings(venueId, client);
  if (!st.max_waitlist_size) return { full: false, max: null, count: null };
  try {
    const { count, error } = await client
      .from('commander_waitlist')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'called']);
    if (error) throw error;
    const n = Number(count) || 0;
    return { full: n >= st.max_waitlist_size, max: st.max_waitlist_size, count: n };
  } catch (err) {
    console.warn('[venueSettings] waitlist count failed:', err?.message || err);
    return { full: false, max: st.max_waitlist_size, count: null };
  }
}

export const WAITLIST_FULL_MESSAGE = 'The Waitlist Is Full Right Now - Please See The Front Desk';
