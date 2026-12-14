/**
 * Sponsor screen time (Tournament Clock Builder, Phase 5, 2026-12-13).
 *
 * What a sponsor was actually shown, on which room TV, for how long, so a room
 * can sell placements. Only a paired room TV records: a screen with no TV
 * credential, a staff screen, a preview and a rehearsal record nothing (the
 * clock and the slide pages never start a meter there, and the server refuses
 * anything but a paired, registered TV).
 *
 * The TV keeps a meter per surface (the clock's Sponsor Logos tile, the
 * Promotions and Combined sponsor slides). The board tells it which sponsor is
 * on screen through one window event; time stops while the page is hidden.
 * Every ten minutes (and when the page is closed) the TV sends what it measured
 * as one row; the server stores it as one commander_system_log row
 * (action `sponsor_airtime`, details { device_id, screen, surface, sponsors }).
 * No player data is involved at any point.
 */

export const SPONSOR_SHOWN_EVENT = 'commander:sponsor-shown';
export const SPONSOR_AIRTIME_ACTION = 'sponsor_airtime';
export const SPONSOR_AIRTIME_SURFACES = Object.freeze(['clock', 'slides']);
export const SPONSOR_AIRTIME_FLUSH_MS = 10 * 60 * 1000;
/** One row never claims more than this much time per surface. */
export const SPONSOR_AIRTIME_ROW_MAX_SECONDS = 15 * 60;
export const SPONSOR_AIRTIME_MAX_SPONSORS = 20;
export const SPONSOR_REPORT_MAX_DAYS = 92;

const SLIDE_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// What each surface of this page shows now, so a meter that starts after the board
// (a parent's effect runs after its children's) still begins with the right sponsor.
const lastShown = new Map();

/** The sponsor a surface of this page last said it was showing, or null. */
export function currentSponsorShown(surface) {
  return lastShown.get(surface) || null;
}

/** Tell this page's meter which sponsor a surface is showing now (null: none). Browser only. */
export function announceSponsorShown(surface, sponsorId) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (sponsorId) lastShown.set(surface, sponsorId); else lastShown.delete(surface);
  try {
    window.dispatchEvent(new CustomEvent(SPONSOR_SHOWN_EVENT, { detail: { surface, id: sponsorId || null } }));
  } catch { /* an old engine without CustomEvent records nothing */ }
}

/**
 * The meter. Pure apart from the times it is given.
 * show(surface, id, ms): that sponsor is on screen from ms (null hides).
 * setVisible(visible, ms): the page was hidden or shown again.
 * drain(ms): everything measured up to ms, as { surface: { id: [seconds, appearances] } };
 * the measured totals are cleared, what is on screen keeps running.
 */
export function createAirtimeMeter() {
  const open = new Map(); // surface -> { id, since }
  const totals = new Map(); // surface -> Map(id -> { ms, appearances })
  let visible = true;

  const bucket = (surface, id) => {
    if (!totals.has(surface)) totals.set(surface, new Map());
    const map = totals.get(surface);
    if (!map.has(id)) map.set(id, { ms: 0, appearances: 0 });
    return map.get(id);
  };
  const close = (surface, ms) => {
    const seg = open.get(surface);
    if (!seg) return;
    if (visible && Number.isFinite(seg.since) && ms > seg.since) bucket(surface, seg.id).ms += ms - seg.since;
    seg.since = ms;
  };

  return {
    show(surface, id, ms) {
      if (!SPONSOR_AIRTIME_SURFACES.includes(surface)) return;
      const cleanId = typeof id === 'string' && SLIDE_ID_RE.test(id) ? id : null;
      const current = open.get(surface);
      if (current && current.id === cleanId) return;
      close(surface, ms);
      if (!cleanId) { open.delete(surface); return; }
      open.set(surface, { id: cleanId, since: ms });
      if (visible) bucket(surface, cleanId).appearances += 1;
    },
    setVisible(next, ms) {
      if (Boolean(next) === visible) return;
      for (const surface of open.keys()) close(surface, ms);
      visible = Boolean(next);
      if (visible) for (const [surface, seg] of open) { seg.since = ms; bucket(surface, seg.id).appearances += 1; }
    },
    drain(ms) {
      for (const surface of open.keys()) close(surface, ms);
      const out = {};
      for (const [surface, map] of totals) {
        const rows = {};
        for (const [id, value] of map) {
          const seconds = Math.floor(value.ms / 1000);
          if (seconds > 0 || value.appearances > 0) rows[id] = [seconds, value.appearances];
          value.ms -= seconds * 1000;
          value.appearances = 0;
          if (value.ms <= 0) map.delete(id);
        }
        if (Object.keys(rows).length) out[surface] = rows;
      }
      return out;
    },
    current(surface) { return open.get(surface)?.id || null; },
  };
}

/**
 * Server check of one TV report against the room's own sponsor records.
 * `slides` are the room's slides now; an id that is not one of them is
 * dropped. `allowedSeconds` caps the whole row (the time since this TV's last
 * row on this surface). Returns { ok, surface, sponsors: [{ id, name, seconds, appearances }], error }.
 */
export function cleanAirtimeReport(body, { slides = [], allowedSeconds = SPONSOR_AIRTIME_ROW_MAX_SECONDS } = {}) {
  const surface = typeof body?.surface === 'string' ? body.surface : '';
  if (!SPONSOR_AIRTIME_SURFACES.includes(surface)) return { ok: false, error: 'Unknown Sponsor Surface' };
  const raw = body?.sponsors;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Sponsors Are Required' };
  const byId = new Map((Array.isArray(slides) ? slides : []).filter(s => s && typeof s.id === 'string').map(s => [s.id, s]));
  let budget = Math.max(0, Math.min(SPONSOR_AIRTIME_ROW_MAX_SECONDS, Math.floor(Number(allowedSeconds) || 0)));
  const sponsors = [];
  for (const [id, pair] of Object.entries(raw).slice(0, SPONSOR_AIRTIME_MAX_SPONSORS)) {
    const slide = byId.get(id);
    if (!slide || !Array.isArray(pair)) continue;
    const seconds = Math.min(budget, Math.max(0, Math.floor(Number(pair[0]) || 0)));
    const appearances = Math.min(500, Math.max(0, Math.floor(Number(pair[1]) || 0)));
    if (seconds <= 0 && appearances <= 0) continue;
    budget -= seconds;
    sponsors.push({ id, name: sponsorNameOf(slide), seconds, appearances });
  }
  if (!sponsors.length) return { ok: false, error: 'Nothing To Record' };
  return { ok: true, surface, sponsors, error: '' };
}

/** The registered TV a device credential speaks for, or null (tablets and kiosks that are not TVs). */
export function boundTvDeviceId(device) {
  if (!device || (device.table_number !== null && device.table_number !== undefined)) return null;
  if (device.kind === 'tv' && typeof device.device_id === 'string' && device.device_id) return device.device_id;
  if (device.kind === 'kiosk' && typeof device.pairing_id === 'string' && device.pairing_id.startsWith('tv-')) return device.pairing_id;
  return null;
}

/** The name a sponsor is reported under: its sponsor name, else its headline. */
export function sponsorNameOf(slide) {
  const name = String(slide?.sponsor_name || slide?.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || 'Sponsor';
}

/**
 * The room's business date (YYYY-MM-DD) of an instant: its time zone, with the
 * room's rollover hour (a 4 AM rollover keeps 2 AM in the night before), UTC
 * when the zone is unknown.
 */
export function dayInZone(iso, timeZone = null, rolloverHour = 0) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const shifted = new Date(ms - Math.max(0, Math.min(12, Number(rolloverHour) || 0)) * 3600000);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(shifted);
  } catch {
    const pad = n => String(n).padStart(2, '0');
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  }
}

/** Milliseconds of 00:00 UTC on a YYYY-MM-DD date (NaN when malformed). Only used to pad and count days. */
export function utcDayStartMs(day) {
  const m = DAY_RE.test(String(day || '')) ? String(day).split('-').map(Number) : null;
  return m ? Date.UTC(m[0], m[1] - 1, m[2]) : NaN;
}

/** Validate a report range. Returns { ok, from, to, days, error }. */
export function cleanReportRange(fromRaw, toRaw) {
  const from = String(fromRaw || '').trim(), to = String(toRaw || '').trim();
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) return { ok: false, error: 'Choose A From And To Date' };
  const a = utcDayStartMs(from), b = utcDayStartMs(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { ok: false, error: 'Choose A From And To Date' };
  if (b < a) return { ok: false, error: 'The To Date Must Be On Or After The From Date' };
  const days = Math.round((b - a) / 86400000) + 1;
  if (days > SPONSOR_REPORT_MAX_DAYS) return { ok: false, error: `Choose ${SPONSOR_REPORT_MAX_DAYS} Days Or Fewer` };
  return { ok: true, from, to, days, error: '' };
}

const sponsorKey = name => String(name || '').trim().toLowerCase();

/**
 * Report totals from stored rows (commander_system_log rows with details).
 * Rows outside [from, to] by the room's business date are left out. A sponsor is
 * grouped by name, so two slides for one sponsor count together.
 */
export function summarizeSponsorAirtime(rows, { from, to, timeZone = null, rolloverHour = 0 } = {}) {
  const sponsors = new Map();
  const screens = new Set();
  let totalSeconds = 0, totalAppearances = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const day = dayInZone(row?.created_at, timeZone, rolloverHour);
    if (!day || (from && day < from) || (to && day > to)) continue;
    const d = row?.details && typeof row.details === 'object' ? row.details : {};
    const screen = String(d.screen || d.device_id || 'Room TV').slice(0, 80);
    const surface = SPONSOR_AIRTIME_SURFACES.includes(d.surface) ? d.surface : 'clock';
    for (const s of Array.isArray(d.sponsors) ? d.sponsors : []) {
      const seconds = Math.max(0, Math.floor(Number(s?.seconds) || 0));
      const appearances = Math.max(0, Math.floor(Number(s?.appearances) || 0));
      if (!seconds && !appearances) continue;
      const name = String(s?.name || 'Sponsor').slice(0, 80);
      const key = sponsorKey(name);
      if (!sponsors.has(key)) sponsors.set(key, { name, seconds: 0, appearances: 0, clockSeconds: 0, slideSeconds: 0, screens: new Map(), days: new Set() });
      const entry = sponsors.get(key);
      entry.seconds += seconds;
      entry.appearances += appearances;
      if (surface === 'clock') entry.clockSeconds += seconds; else entry.slideSeconds += seconds;
      entry.days.add(day);
      const sc = entry.screens.get(screen) || { name: screen, seconds: 0, appearances: 0 };
      sc.seconds += seconds;
      sc.appearances += appearances;
      entry.screens.set(screen, sc);
      screens.add(screen);
      totalSeconds += seconds;
      totalAppearances += appearances;
    }
  }
  const list = [...sponsors.values()].map(entry => ({
    name: entry.name,
    seconds: entry.seconds,
    appearances: entry.appearances,
    clockSeconds: entry.clockSeconds,
    slideSeconds: entry.slideSeconds,
    days: entry.days.size,
    screens: [...entry.screens.values()].sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)),
    share: 0,
  })).sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
  for (const entry of list) entry.share = totalSeconds ? Math.round((entry.seconds / totalSeconds) * 1000) / 10 : 0;
  return { from: from || null, to: to || null, sponsors: list, totalSeconds, totalAppearances, screenCount: screens.size };
}

/** 3725 -> "1h 02m 05s"; 65 -> "1m 05s". */
export function formatAirtime(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

function csvCell(raw) {
  const s = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Sponsor Report CSV: one row per sponsor per screen, then one total row per sponsor. Formula-safe. */
export function buildSponsorReportCsv(summary) {
  const header = ['From', 'To', 'Sponsor', 'Screen', 'Screen Time (Seconds)', 'Screen Time', 'Appearances', 'Share Of Screen Time (%)', 'Days Shown'];
  const lines = [header.join(',')];
  const from = summary?.from || '', to = summary?.to || '';
  for (const s of Array.isArray(summary?.sponsors) ? summary.sponsors : []) {
    for (const sc of s.screens || []) {
      lines.push([from, to, s.name, sc.name, sc.seconds, formatAirtime(sc.seconds), sc.appearances, '', ''].map(csvCell).join(','));
    }
    lines.push([from, to, s.name, 'All Screens', s.seconds, formatAirtime(s.seconds), s.appearances, s.share, s.days].map(csvCell).join(','));
  }
  return lines.join('\n');
}
