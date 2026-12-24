/**
 * Station Check (2026-12-18): does the cage work on THIS device?
 *
 * Every cashier feature is proven in test browsers. Whether a room's own iPad,
 * printer, drawer and customer screen do their part can only be seen in the
 * room, so the cashier walks through these once and the answers are kept.
 * Pure: shared by the window and the route.
 */
export const STATION_CHECK_EVENT = 'station_check';

export const STATION_STEPS = Object.freeze([
  { id: 'pin', title: 'Fast PIN', failed: 'A Quickly Typed PIN Lost Digits' },
  { id: 'scan', title: 'Card Scan', failed: 'A Member Card Was Not Read' },
  { id: 'printer', title: 'Receipt Printer', failed: 'No Receipt Came Out' },
  { id: 'drawer', title: 'Cash Drawer', failed: 'The Cash Drawer Did Not Open' },
  { id: 'display', title: 'Customer Screen', failed: 'The Customer Screen Did Not Change' },
  { id: 'network', title: 'Connection', failed: 'The Connection Is Slow Or Failing' },
]);
export const STATION_STATUSES = Object.freeze(['pass', 'fail', 'not_used']);
const STEP_IDS = new Set(STATION_STEPS.map((step) => step.id));
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** A finished check: every step answered once. Returns { check } or { error }. */
export function readStationCheck(body) {
  const station = clean(body?.station, 60);
  if (!station) return { error: 'Name This Station' };
  const rows = Array.isArray(body?.results) ? body.results : [];
  const results = [];
  for (const row of rows) {
    if (!STEP_IDS.has(row?.id) || !STATION_STATUSES.includes(row?.status) || results.some((r) => r.id === row.id)) return { error: 'The Check Could Not Be Read' };
    results.push({ id: row.id, status: row.status, detail: clean(row.detail, 120) });
  }
  if (results.length !== STATION_STEPS.length) return { error: 'Answer Every Step First' };
  return { check: { station, device: clean(body?.device, 60) || 'Unknown Device', results } };
}

export const failedSteps = (results) => STATION_STEPS
  .filter((step) => (results || []).some((row) => row.id === step.id && row.status === 'fail'))
  .map((step) => step.failed);

/** The newest check of each station, newest first. */
export function latestByStation(rows) {
  const seen = new Map();
  for (const row of [...(rows || [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    const station = row?.metadata?.station;
    if (station && !seen.has(station.toLowerCase())) {
      seen.set(station.toLowerCase(), {
        station, device: row.metadata.device || '', checked_at: row.created_at, checked_by: row.actor_name || '',
        results: row.metadata.results || [], failed: failedSteps(row.metadata.results),
      });
    }
  }
  return [...seen.values()];
}

/** "iPad, Safari": enough to tell two stations apart, nothing that tracks one. */
export function deviceName(userAgent = '', touchPoints = 0) {
  const ua = String(userAgent);
  const kind = /ClubCommander\//i.test(ua) ? 'Commander Desktop' : /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1) ? 'iPad'
    : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${kind}, ${browser}` : kind;
}
