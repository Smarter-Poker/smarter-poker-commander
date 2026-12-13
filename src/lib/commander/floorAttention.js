import { canRoleAccessRoute } from './roleAccess';
import { canAccessRoute } from './tierConfig';

// A paired tablet on an open table that has not checked in for this long is
// shown in Needs Attention. Tablets heartbeat well inside it while their page
// is open, and the registry already calls them Offline after two minutes.
export const TABLET_STALE_MS = 5 * 60 * 1000;

// An unplugged paired tablet below this percentage is flagged in Needs Attention
// so staff can plug it in before the battery dies mid-shift.
export const TABLET_LOW_BATTERY_THRESHOLD = 15;

// A dealer still on the same table this long is due a push. Dealer Rotation
// marks the card Push Due at the same point, so both screens agree.
export const DEALER_PUSH_DUE_MINUTES = 30;

// A timed seat whose clock has run longer than the room's longest sitting
// (Settings, Rewards: Longest Sitting Counted) was most likely left running.
export const DEFAULT_MAX_SESSION_HOURS = 24;
export const DEFAULT_SEAT_HOLD_ALERT_MINUTES = 15;
export const DEFAULT_MEAL_BREAK_ALERT_MINUTES = 45;
export const DEFAULT_RUNNER_SLA_ALERT_MINUTES = 5;
export const DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES = 10;
const CLOCK_STATUSES = ['active', 'paused', 'meal_break'];
const CLOCK_STATUS_NOTES = { paused: ' · Paused', meal_break: ' · Meal Break' };
const SEAT_HOLD_STATUSES = new Set(['away', 'reserved', 'held']);
const ACTIVE_CHIP_FILL_STAGES = new Set(['requested', 'cage_counting', 'runner_en_route']);
const CHIP_FILL_STAGE_LABELS = {
  requested: 'Requested',
  cage_counting: 'Cage Counting',
  runner_en_route: 'Runner En Route',
  delivered: 'Delivered',
};

function clampInt(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

/**
 * Resolve per-room Wave 3 floor alert switches and minute thresholds from
 * settings, desk_customization, or tc_config. Defaults stay safe when unset.
 */
export function floorAlertThresholds(source) {
  const src = source && typeof source === 'object'
    ? (source.desk_customization?.tc_config && typeof source.desk_customization.tc_config === 'object'
      ? { ...source.desk_customization.tc_config, ...source }
      : (source.tc_config && typeof source.tc_config === 'object'
        ? { ...source.tc_config, ...source }
        : source))
    : {};
  return {
    floor_alert_overdue_holds_enabled: src.floor_alert_overdue_holds_enabled !== false,
    seat_hold_alert_minutes: clampInt(src.seat_hold_alert_minutes, 5, 120, DEFAULT_SEAT_HOLD_ALERT_MINUTES),
    meal_break_alert_minutes: clampInt(src.meal_break_alert_minutes, 10, 180, DEFAULT_MEAL_BREAK_ALERT_MINUTES),
    floor_alert_runner_sla_enabled: src.floor_alert_runner_sla_enabled !== false,
    runner_sla_alert_minutes: clampInt(src.runner_sla_alert_minutes, 1, 30, DEFAULT_RUNNER_SLA_ALERT_MINUTES),
  };
}

export function extractTabletOps(source) {
  if (!source || typeof source !== 'object') return {};
  const raw = source.tablet_ops ?? source.desk_customization?.tablet_ops;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function resolveUnverifiedAlertMinutes(source) {
  if (!source || typeof source !== 'object') return DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES;
  const raw = source.tablet_ops?.unverified_alert_minutes
    ?? source.desk_customization?.tablet_ops?.unverified_alert_minutes
    ?? source.unverified_alert_minutes;
  return clampInt(raw, 3, 60, DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES);
}

// Per-room switches (Settings, Waitlist & Floor). A switch that was never
// saved is ON. Floor Calls, Dealer Coverage and Must-Move are always on.
export const FLOOR_ALERT_SWITCHES = [
  { key: 'floor_alert_push_due', label: 'Push Due', description: 'Show Dealers Past The Push Point In Needs Attention And Shift Handoff' },
  { key: 'floor_alert_tablets', label: 'Table Tablets', description: 'Show Paired Tablets On Open Tables That Stopped Checking In' },
  { key: 'floor_alert_clocks', label: 'Clocks Running', description: 'Show Timed Seats Running Past The Longest Sitting Counted' },
];

export function floorAlertSwitches(settings) {
  const out = {};
  for (const item of FLOOR_ALERT_SWITCHES) out[item.key] = settings?.[item.key] !== false;
  return out;
}

export const floorFeeds = [
  { key: 'calls', label: 'Floor Calls', route: '/commander/floor-calls', endpoint: 'floor-calls', field: null },
  { key: 'dealers', label: 'Dealer Coverage', route: '/commander/dealer-rotation', endpoint: 'dealers/push-string', field: 'string_slots' },
  { key: 'moves', label: 'Must-Move Transfers', route: '/commander/must-move', endpoint: 'games/must-move-status', field: 'move_alerts' },
  // Reads the same two endpoints the Table Tablets page reads: the paired
  // tablet registry and the table list (for which tables are open).
  // Tablet health is floor-lead work and needs the table list, so this feed also
  // requires Tables access. A dealer can open Table Tablets to use a tablet but
  // does not get this feed (it would only show as Unavailable for them).
  { key: 'tablets', label: 'Table Tablets', route: '/commander/table-tablets', alsoRequires: ['/commander/tables'], endpoint: 'displays/status', tablesEndpoint: 'tables', field: null, switch: 'floor_alert_tablets' },
  // Timed seats left running. Staff end a seat's clock from its seat on Tables.
  { key: 'clocks', label: 'Clocks Running', route: '/commander/tables', endpoint: 'floor/clocks', field: null, switch: 'floor_alert_clocks' },
];

const PRIORITY_LABELS = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const REASON_LABELS = {
  chip_fill: 'Chip Fill', seat_change: 'Seat Change', dispute: 'Dispute', ruling: 'Ruling',
  new_deck: 'New Deck', deck_change: 'Deck Change', service: 'Service', food: 'Food', drink: 'Drink',
  table_change: 'Table Change', player_dispute: 'Player Dispute', dealer_error: 'Dealer Error',
  floor_call: 'Floor Call', other: 'Other',
};

// Title Case for any raw enum ('urgent_seat_change' -> 'Urgent Seat Change').
const UPPERCASE_TOKENS = new Set(['RFID', 'USB', 'TV', 'AC', 'DC', 'LED', 'NFC', 'QR', 'PIN', 'ID', 'POS', 'HD', 'WIFI', 'NLH', 'PLO', 'PLO8', 'LHE']);

export function titleCaseEnum(value, fallback = '') {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim().replace(/\s+/g, ' ');
  if (!text) return fallback;
  return text.split(' ').map(word => {
    const upper = word.toUpperCase();
    if (UPPERCASE_TOKENS.has(upper) && word === upper) return upper;
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }).join(' ');
}

export function priorityLabel(priority) {
  return PRIORITY_LABELS[priority] || titleCaseEnum(priority, 'Normal');
}

export function reasonLabel(reason) {
  return REASON_LABELS[reason] || titleCaseEnum(reason, 'Floor Call');
}

export function tabletNumber(deviceId) {
  return String(deviceId || '').match(/-table-(\d+)-v/)?.[1] || null;
}

// A tablet that has never sent a heartbeat has a null last_heartbeat, which
// new Date() would show as 1970 or Invalid Date.
export function formatLastSeen(lastHeartbeat, now = Date.now()) {
  const at = lastHeartbeat ? Date.parse(lastHeartbeat) : NaN;
  if (!Number.isFinite(at)) return 'Never Connected';
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  const relative = minutes < 1 ? 'Just Now'
    : minutes < 60 ? `${minutes} Min Ago`
    : minutes < 1440 ? `${Math.floor(minutes / 60)} Hr Ago`
    : `${Math.floor(minutes / 1440)} ${Math.floor(minutes / 1440) === 1 ? 'Day' : 'Days'} Ago`;
  return `Last Seen ${relative} (${new Date(at).toLocaleString()})`;
}

function minutesAgo(now, since) {
  const minutes = Math.max(0, Math.floor((now - since) / 60000));
  return minutes === 1 ? '1 Min Ago' : minutes + ' Min Ago';
}

function parseTableNumberFromKey(value) {
  const str = String(value ?? '').trim();
  if (!str) return null;
  const fromDevice = tabletNumber(str);
  if (fromDevice) return fromDevice;
  const match = str.match(/^(?:table[-_\s]*)?(\d+)$/i);
  return match ? match[1] : null;
}

function parseBatteryReading(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const sources = [entry, entry.config, entry.config?.telemetry, entry.telemetry, entry.battery];
  let level = null;
  let isCharging = null;
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (level === null && src.battery_pct !== undefined && src.battery_pct !== null && src.battery_pct !== '') {
      const n = Number(src.battery_pct);
      if (Number.isFinite(n)) level = n;
    }
    if (level === null && src.battery_level !== undefined && src.battery_level !== null && src.battery_level !== '') {
      const n = Number(src.battery_level);
      if (Number.isFinite(n)) level = n;
    }
    if (isCharging === null && typeof src.battery_charging === 'boolean') {
      isCharging = src.battery_charging;
    }
    if (isCharging === null && typeof src.is_charging === 'boolean') {
      isCharging = src.is_charging;
    }
  }
  if (level === null || isCharging !== false) return null;
  if (level < 0) return null;
  if (level > TABLET_LOW_BATTERY_THRESHOLD) return null;
  return { level, isCharging };
}

function parseSyncModeReading(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const sources = [entry, entry.config, entry.config?.telemetry, entry.telemetry];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (typeof src.sync_mode === 'string' && src.sync_mode.trim()) {
      return src.sync_mode.trim().toLowerCase();
    }
  }
  return null;
}

function collectTcTabletEntries(tcConfig) {
  if (!tcConfig || typeof tcConfig !== 'object') return [];
  const entries = [];
  const candidateKeys = [
    'tablet_telemetry',
    'tablet_health',
    'tablet_battery',
    'paired_tablets',
    'table_tablets',
    'tablets',
  ];
  const pushEntry = (rawKey, item) => {
    if (!item || typeof item !== 'object') return;
    if (
      item.active === false
      || item.is_active === false
      || item.paired === false
      || item.revoked === true
      || ['revoked', 'unpaired', 'inactive'].includes(String(item.status || '').trim().toLowerCase())
    ) {
      return;
    }
    const tableNum = parseTableNumberFromKey(item.table_number ?? item.tableNumber ?? item.device_id ?? rawKey);
    if (!tableNum) return;
    entries.push({ tableNumber: tableNum, record: item });
  };
  for (const key of candidateKeys) {
    const bucket = tcConfig[key];
    if (Array.isArray(bucket)) {
      for (const item of bucket) pushEntry(null, item);
    } else if (bucket && typeof bucket === 'object') {
      for (const [k, item] of Object.entries(bucket)) pushEntry(k, item);
    }
  }
  return entries;
}

export function lowBatteryTabletRows(devices, tcConfig = null, tables = null) {
  const openTables = Array.isArray(tables)
    ? new Set(
      tables
        .filter((t) => t && t.status === 'in_use')
        .map((t) => String(t.table_number ?? t.number ?? ''))
        .filter(Boolean)
    )
    : null;
  const lowByTable = new Map();
  const consider = (tableNum, record) => {
    if (openTables && !openTables.has(String(tableNum))) return;
    const reading = parseBatteryReading(record);
    if (!reading) return;
    const observed = Date.parse(
      record.config?.telemetry?.telemetry_at
      || record.telemetry?.telemetry_at
      || record.updated_at
      || record.last_heartbeat
      || record.reported_at
      || ''
    ) || 0;
    const prev = lowByTable.get(tableNum);
    if (!prev || reading.level < prev.level) {
      lowByTable.set(tableNum, { tableNumber: tableNum, level: reading.level, since: observed });
    }
  };
  if (Array.isArray(devices)) {
    for (const device of devices) {
      const tableNum = parseTableNumberFromKey(device?.device_id || device?.table_number);
      if (tableNum) consider(tableNum, device);
    }
  }
  for (const entry of collectTcTabletEntries(tcConfig)) {
    consider(entry.tableNumber, entry.record);
  }
  return [...lowByTable.values()]
    .sort((a, b) => Number(a.tableNumber) - Number(b.tableNumber))
    .map(item => ({
      id: 'tablet-battery:' + item.tableNumber,
      kind: 'tablet_low_battery',
      href: '/commander/table-tablets?table=' + encodeURIComponent(item.tableNumber),
      label: 'Table ' + item.tableNumber + ' Tablet Low Battery (' + Math.round(item.level) + '%)',
      detail: 'Unplugged · Plug In Charger',
      priority: 'high',
      severity: item.level <= 5 ? 'critical' : 'high',
      rank: 1,
      since: item.since,
    }));
}

export function syncDegradedTabletRows(devices, tables = null, tcConfig = null) {
  const openTables = Array.isArray(tables)
    ? new Set(
      tables
        .filter((t) => t && t.status === 'in_use')
        .map((t) => String(t.table_number ?? t.number ?? ''))
        .filter(Boolean)
    )
    : null;
  const degradedByTable = new Map();
  const consider = (tableNum, record) => {
    if (openTables && !openTables.has(String(tableNum))) return;
    const syncMode = parseSyncModeReading(record);
    if (syncMode !== 'offline') return;
    const observed = Date.parse(
      record.config?.telemetry?.telemetry_at
      || record.telemetry?.telemetry_at
      || record.updated_at
      || record.last_heartbeat
      || record.reported_at
      || ''
    ) || 0;
    if (!degradedByTable.has(tableNum)) {
      degradedByTable.set(tableNum, { tableNumber: tableNum, syncMode, since: observed });
    }
  };
  if (Array.isArray(devices)) {
    for (const device of devices) {
      const tableNum = parseTableNumberFromKey(device?.device_id || device?.table_number);
      if (tableNum) consider(tableNum, device);
    }
  }
  for (const entry of collectTcTabletEntries(tcConfig)) {
    consider(entry.tableNumber, entry.record);
  }
  return [...degradedByTable.values()]
    .sort((a, b) => Number(a.tableNumber) - Number(b.tableNumber))
    .map(item => ({
      id: 'tablet-sync:' + item.tableNumber,
      kind: 'tablet_sync_degraded',
      href: '/commander/table-tablets?table=' + encodeURIComponent(item.tableNumber),
      label: 'Table ' + item.tableNumber + ' Tablet Sync Offline',
      detail: 'Realtime Sync Disconnected · Check Tablet Network',
      priority: 'medium',
      severity: 'medium',
      rank: 2,
      since: item.since,
      tableNumber: Number(item.tableNumber),
      syncMode: item.syncMode,
    }));
}

/**
 * Unverified tournament seat alerts: entries with `status = 'seated'` and no
 * `metadata.verified_at` whose registration / tournament start exceeds
 * `unverified_alert_minutes` while the tournament is `'running'`.
 */
export function unverifiedTournamentSeatRows(data, now = Date.now(), options = {}) {
  if (!data || typeof data !== 'object') throw new Error('Incomplete Floor Response');
  const tournaments = Array.isArray(data.tournaments) ? data.tournaments : [];
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const alertMinutes = clampInt(
    options?.unverifiedAlertMinutes
      ?? data?.unverifiedAlertMinutes
      ?? resolveUnverifiedAlertMinutes(data?.desk_customization || options?.desk_customization || options),
    3,
    60,
    DEFAULT_UNVERIFIED_TOURNAMENT_MINUTES
  );

  const runningById = new Map();
  for (const t of tournaments) {
    if (!t || !t.id) continue;
    if (String(t.status || '').trim().toLowerCase() !== 'running') continue;
    runningById.set(String(t.id), t);
  }
  if (runningById.size === 0) return [];

  const rows = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (String(entry.status || '').trim().toLowerCase() !== 'seated') continue;
    const tournament = runningById.get(String(entry.tournament_id || ''));
    if (!tournament) continue;
    const meta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
    if (meta.verified_at) continue;

    const tableNum = Number(entry.table_number);
    if (!Number.isInteger(tableNum) || tableNum < 1) continue;

    const regMs = entry.registered_at ? Date.parse(entry.registered_at) : NaN;
    const startMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
    let sinceMs = NaN;
    if (Number.isFinite(regMs) && Number.isFinite(startMs)) {
      sinceMs = Math.max(regMs, startMs);
    } else if (Number.isFinite(regMs)) {
      sinceMs = regMs;
    } else if (Number.isFinite(startMs)) {
      sinceMs = startMs;
    }
    if (!Number.isFinite(sinceMs)) continue;

    const elapsedMinutes = Math.floor((now - sinceMs) / 60000);
    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < alertMinutes) continue;

    const seatNum = Number(entry.seat_number);
    const hasSeat = Number.isInteger(seatNum) && seatNum > 0;
    const seatSuffix = hasSeat ? ` Seat ${seatNum}` : '';
    const playerName = String(entry.player_name || 'Player').trim() || 'Player';
    const href = `/commander/td/${encodeURIComponent(tournament.id)}/tables?table=${encodeURIComponent(tableNum)}`;

    rows.push({
      id: `unverified-tournament-seat:${entry.id || `${tournament.id}:${tableNum}:${seatNum || 0}`}`,
      kind: 'unverified_tournament_seat',
      href,
      label: `Table ${tableNum}${seatSuffix} Unverified Player (${elapsedMinutes} Min)`,
      detail: `${playerName}${tournament.name ? ` · ${tournament.name}` : ''}`,
      priority: elapsedMinutes >= alertMinutes * 2 ? 'urgent' : 'high',
      severity: elapsedMinutes >= alertMinutes * 2 ? 'critical' : 'high',
      rank: 1,
      since: sinceMs,
      tournamentId: tournament.id,
      entryId: entry.id || null,
      tableNumber: tableNum,
      seatNumber: hasSeat ? seatNum : null,
      playerName,
      elapsedMinutes,
    });
  }

  return rows.sort(
    (a, b) => (b.elapsedMinutes - a.elapsedMinutes)
      || (a.tableNumber - b.tableNumber)
      || ((a.seatNumber || 0) - (b.seatNumber || 0))
  );
}

// data = { devices, tables, tc_config? }. Only open (in_use) tables with at
// least one paired tablet are considered for heartbeat staleness; low-battery
// unplugged paired tablets (<= 15% battery_pct and battery_charging === false)
// and sync_mode === 'offline' tablets on open tables are also flagged.
function tabletRows(feed, data, now) {
  const devices = data?.devices;
  const tables = data?.tables;
  if (!Array.isArray(devices) || !Array.isArray(tables)) throw new Error('Incomplete Floor Response');
  const byNumber = new Map();
  for (const device of devices) {
    const number = tabletNumber(device?.device_id);
    if (!number) continue;
    if (!byNumber.has(number)) byNumber.set(number, []);
    byNumber.get(number).push(device);
  }
  const rows = [];
  for (const table of tables) {
    if (!table?.id || table.status !== 'in_use') continue;
    const number = String(table.table_number ?? table.number ?? '');
    const paired = byNumber.get(number);
    if (!number || !paired?.length) continue;
    const seen = paired.map(d => Date.parse(d.last_heartbeat)).filter(Number.isFinite);
    const last = seen.length ? Math.max(...seen) : null;
    if (last !== null && now - last < TABLET_STALE_MS) continue;
    rows.push({
      href: feed.route + '?tableId=' + encodeURIComponent(table.id) + '&panel=tablets',
      label: 'Table ' + number + ' Tablet Not Checking In',
      detail: last === null ? 'Never Connected' : 'Last Seen ' + minutesAgo(now, last),
      rank: 2,
      since: last ?? 0,
    });
  }
  const tcSource = data?.tc_config || data?.tablet_telemetry || null;
  const lowBattery = lowBatteryTabletRows(devices, tcSource, tables);
  const syncDegraded = syncDegradedTabletRows(devices, tables, tcSource);
  return [...rows, ...lowBattery, ...syncDegraded];
}

// Tables in maintenance status with an unresolved features.maintenance_issue.
export function tableMaintenanceRows(tables, now = Date.now()) {
  if (!Array.isArray(tables)) throw new Error('Incomplete Floor Response');
  const rows = [];
  for (const table of tables) {
    if (!table?.id || table.status !== 'maintenance') continue;
    const features = table.features && typeof table.features === 'object' ? table.features : null;
    if (!features || !features.maintenance_issue) continue;
    if (features.maintenance_resolved === true || features.maintenance_resolved_at) continue;

    const rawIssue = features.maintenance_issue;
    let issueText = '';
    let reportedAt = 0;
    let reporter = '';
    let severity = 'high';

    if (typeof rawIssue === 'string') {
      issueText = rawIssue.trim();
      reportedAt = Date.parse(features.maintenance_reported_at || '') || 0;
    } else if (rawIssue && typeof rawIssue === 'object') {
      const issueStatus = String(rawIssue.status || '').trim().toLowerCase();
      if (
        rawIssue.resolved === true
        || Boolean(rawIssue.resolved_at)
        || ['resolved', 'closed', 'fixed', 'cleared'].includes(issueStatus)
      ) {
        continue;
      }
      issueText = String(
        rawIssue.title
        || rawIssue.summary
        || rawIssue.label
        || rawIssue.issue
        || rawIssue.reason
        || rawIssue.description
        || rawIssue.category
        || rawIssue.type
        || ''
      ).trim();
      reportedAt = Date.parse(rawIssue.reported_at || rawIssue.created_at || features.maintenance_reported_at || '') || 0;
      reporter = String(rawIssue.reported_by_name || rawIssue.reported_by || '').trim();
      if (String(rawIssue.severity || '').trim().toLowerCase() === 'critical') severity = 'critical';
    }

    if (!issueText) continue;
    const number = String(table.table_number ?? table.number ?? '').trim();
    if (!number) continue;
    const formattedIssue = titleCaseEnum(issueText, 'Maintenance Issue');
    const ageDetail = reportedAt ? 'Reported ' + minutesAgo(now, reportedAt) : 'Table Out Of Service';
    const detail = reporter ? reporter + ' · ' + ageDetail : ageDetail;

    rows.push({
      id: 'maintenance:' + table.id,
      kind: 'table_maintenance',
      href: '/commander/tables?tableId=' + encodeURIComponent(table.id),
      label: 'Table ' + number + ' Maintenance: ' + formattedIssue,
      detail,
      severity,
      rank: 2,
      since: reportedAt,
    });
  }
  return rows;
}

export function maxSessionHours(value) {
  const hours = Number(value);
  return Number.isInteger(hours) && hours >= 1 && hours <= 72 ? hours : DEFAULT_MAX_SESSION_HOURS;
}

/**
 * Overdue seat-hold & meal-break attention rows, deduplicated per table + seat.
 * Merges away/reserved/held rows from `commander_seats`, paused/meal_break rows
 * from `commander_table_seats`, and paused/meal_break rows from `commander_table_sessions`.
 */
export function overdueSeatHoldRows(data, now = Date.now(), thresholds = {}) {
  if (!data || typeof data !== 'object') throw new Error('Incomplete Floor Response');
  const resolved = floorAlertThresholds({ ...data, ...thresholds });
  const seatHoldMinutes = clampInt(
    thresholds?.seatHoldMinutes ?? data?.seatHoldMinutes ?? resolved.seat_hold_alert_minutes,
    5,
    120,
    DEFAULT_SEAT_HOLD_ALERT_MINUTES
  );
  const mealBreakMinutes = clampInt(
    thresholds?.mealBreakMinutes ?? data?.mealBreakMinutes ?? resolved.meal_break_alert_minutes,
    10,
    180,
    DEFAULT_MEAL_BREAK_ALERT_MINUTES
  );

  const tables = Array.isArray(data.tables) ? data.tables : [];
  const games = Array.isArray(data.games) ? data.games : [];
  const seats = Array.isArray(data.seats) ? data.seats : [];
  const tableSeats = Array.isArray(data.tableSeats) ? data.tableSeats : [];
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];

  const tableById = new Map();
  const tableByNum = new Map();
  for (const t of tables) {
    if (!t) continue;
    const tNum = Number(t.table_number ?? t.number);
    if (t.id) tableById.set(String(t.id), t);
    if (Number.isInteger(tNum) && tNum > 0) tableByNum.set(tNum, t);
  }

  const gameById = new Map();
  const gameByTableNum = new Map();
  for (const g of games) {
    if (!g || !g.id) continue;
    gameById.set(String(g.id), g);
    const tbl = g.table_id ? tableById.get(String(g.table_id)) : null;
    const tNum = Number(g.table_number ?? tbl?.table_number ?? tbl?.number);
    if (Number.isInteger(tNum) && tNum > 0 && !gameByTableNum.has(tNum)) {
      gameByTableNum.set(tNum, g);
    }
  }

  const bySeatKey = new Map();
  const upsertCandidate = ({
    tableNumber,
    tableId = null,
    seatNumber,
    seatId = null,
    gameId = null,
    sessionId = null,
    playerName = '',
    holdType = 'seat_hold',
    sinceMs,
  }) => {
    const tNum = Number(tableNumber);
    const sNum = Number(seatNumber);
    if (!Number.isInteger(tNum) || tNum < 1 || !Number.isInteger(sNum) || sNum < 1) return;
    if (!Number.isFinite(sinceMs) || sinceMs <= 0) return;

    const key = `${tNum}:${sNum}`;
    const existing = bySeatKey.get(key);
    const tbl = tableByNum.get(tNum) || (tableId ? tableById.get(String(tableId)) : null);
    const gMatch = (gameId ? gameById.get(String(gameId)) : null) || gameByTableNum.get(tNum) || null;
    const cleanName = String(playerName || '').trim();

    if (!existing) {
      bySeatKey.set(key, {
        tableNumber: tNum,
        tableId: tableId || tbl?.id || null,
        seatNumber: sNum,
        seatId: seatId || null,
        gameId: gameId || gMatch?.id || null,
        sessionId: sessionId || null,
        playerName: cleanName || 'Player',
        holdType: holdType === 'meal_break' ? 'meal_break' : 'seat_hold',
        since: sinceMs,
      });
      return;
    }

    // Meal breaks carry the longer break threshold; preserve meal_break if any source marks it.
    if (holdType === 'meal_break') existing.holdType = 'meal_break';
    if (!existing.tableId && (tableId || tbl?.id)) existing.tableId = tableId || tbl?.id;
    if (!existing.seatId && seatId) existing.seatId = seatId;
    if (!existing.gameId && (gameId || gMatch?.id)) existing.gameId = gameId || gMatch?.id;
    if (!existing.sessionId && sessionId) existing.sessionId = sessionId;
    if (existing.playerName === 'Player' && cleanName) existing.playerName = cleanName;
    if (sinceMs < existing.since) existing.since = sinceMs;
  };

  for (const seat of seats) {
    if (!seat) continue;
    const status = String(seat.status || '').trim().toLowerCase();
    if (!SEAT_HOLD_STATUSES.has(status)) continue;
    const game = seat.game_id ? gameById.get(String(seat.game_id)) : null;
    const tbl = game?.table_id ? tableById.get(String(game.table_id)) : null;
    const tableNum = seat.table_number ?? game?.table_number ?? tbl?.table_number ?? tbl?.number;
    const sinceMs = Date.parse(seat.away_since || seat.seated_at || '');
    upsertCandidate({
      tableNumber: tableNum,
      tableId: tbl?.id || null,
      seatNumber: seat.seat_number,
      seatId: seat.id || null,
      gameId: seat.game_id || null,
      sessionId: seat.session_id || null,
      playerName: seat.player_name,
      holdType: 'seat_hold',
      sinceMs,
    });
  }

  for (const ts of tableSeats) {
    if (!ts) continue;
    const status = String(ts.status || '').trim().toLowerCase();
    const awayStatus = String(ts.away_status || '').trim().toLowerCase();
    const isAwayDeskSeat = status === 'occupied' && (awayStatus === 'paused' || awayStatus === 'meal_break');
    const isDirectHold = SEAT_HOLD_STATUSES.has(status);
    if (!isAwayDeskSeat && !isDirectHold) continue;
    const sinceMs = Date.parse(ts.away_since || (isDirectHold ? ts.seated_at : '') || '');
    upsertCandidate({
      tableNumber: ts.table_number,
      seatNumber: ts.seat_number,
      playerName: ts.player_name,
      holdType: awayStatus === 'meal_break' ? 'meal_break' : 'seat_hold',
      sinceMs,
    });
  }

  for (const session of sessions) {
    if (!session) continue;
    const status = String(session.status || '').trim().toLowerCase();
    if (status !== 'paused' && status !== 'meal_break') continue;
    const sinceMs = Date.parse(session.paused_at || '');
    if (!Number.isFinite(sinceMs)) continue;
    upsertCandidate({
      tableNumber: session.table_number,
      seatNumber: session.seat_number,
      sessionId: session.id || null,
      playerName: session.player_name,
      holdType: status === 'meal_break' ? 'meal_break' : 'seat_hold',
      sinceMs,
    });
  }

  const rows = [];
  for (const item of bySeatKey.values()) {
    const elapsedMinutes = Math.floor((now - item.since) / 60000);
    if (!Number.isFinite(elapsedMinutes)) continue;
    const limitMinutes = item.holdType === 'meal_break' ? mealBreakMinutes : seatHoldMinutes;
    if (elapsedMinutes < limitMinutes) continue;

    const params = new URLSearchParams();
    if (item.tableId) params.set('tableId', String(item.tableId));
    params.set('table', String(item.tableNumber));
    params.set('seat', String(item.seatNumber));
    params.set('focus', 'seat-hold');

    const isMealBreak = item.holdType === 'meal_break';
    const actionBase = {
      tableNumber: item.tableNumber,
      seatNumber: item.seatNumber,
      seatId: item.seatId,
      gameId: item.gameId,
      sessionId: item.sessionId,
      playerName: item.playerName,
    };

    rows.push({
      id: `overdue-seat-hold:${item.tableNumber}:${item.seatNumber}`,
      kind: 'overdue_seat_hold',
      href: '/commander/tables?' + params.toString(),
      label: isMealBreak
        ? `Table ${item.tableNumber} Seat ${item.seatNumber} Meal Break Overdue (${elapsedMinutes} Min)`
        : `Table ${item.tableNumber} Seat ${item.seatNumber} Hold Overdue (${elapsedMinutes} Min)`,
      detail: `${item.playerName} · ${isMealBreak ? 'Meal Break' : 'Seat Hold'} Limit ${limitMinutes} Min`,
      severity: elapsedMinutes >= limitMinutes * 2 ? 'critical' : 'high',
      rank: 1,
      since: item.since,
      tableNumber: item.tableNumber,
      seatNumber: item.seatNumber,
      seatId: item.seatId,
      gameId: item.gameId,
      sessionId: item.sessionId,
      playerName: item.playerName,
      elapsedMinutes,
      holdType: item.holdType,
      inlineActions: [
        {
          type: 'extend_seat_hold',
          label: 'Extend 15 Min',
          extendMinutes: 15,
          ...actionBase,
        },
        {
          type: 'pickup_seat_hold',
          label: 'Pick Up Seat',
          ...actionBase,
        },
      ],
    });
  }

  return rows.sort(
    (a, b) => (b.elapsedMinutes - a.elapsedMinutes)
      || (a.tableNumber - b.tableNumber)
      || (a.seatNumber - b.seatNumber)
  );
}

/**
 * Overdue chip-fill runner SLA attention rows, deduplicated per callId.
 * Flags active fills (`requested`, `cage_counting`, `runner_en_route`) past
 * `runner_sla_alert_minutes` and links directly to the Runner Queue tab.
 */
export function overdueChipFillRows(data, now = Date.now(), thresholds = {}) {
  const rawFills = Array.isArray(data)
    ? data
    : (Array.isArray(data?.fills)
      ? data.fills
      : (data?.fills && typeof data.fills === 'object'
        ? Object.entries(data.fills).map(([id, entry]) => ({ call_id: id, ...(entry || {}) }))
        : (data && typeof data === 'object' && !Array.isArray(data) && !('fills' in data)
          ? Object.entries(data).map(([id, entry]) => ({ call_id: id, ...(entry || {}) }))
          : [])));

  const resolved = floorAlertThresholds({ ...(data && typeof data === 'object' ? data : {}), ...thresholds });
  const runnerSlaMinutes = clampInt(
    thresholds?.runnerSlaMinutes ?? data?.runnerSlaMinutes ?? resolved.runner_sla_alert_minutes,
    1,
    30,
    DEFAULT_RUNNER_SLA_ALERT_MINUTES
  );

  const byCallId = new Map();
  for (const entry of rawFills) {
    if (!entry || typeof entry !== 'object') continue;
    const callId = String(entry.call_id || entry.callId || '').trim();
    if (!callId || byCallId.has(callId)) continue;
    const stage = String(entry.stage || 'requested').trim().toLowerCase();
    if (!ACTIVE_CHIP_FILL_STAGES.has(stage)) continue;
    const sinceMs = Date.parse(entry.created_at || entry.updated_at || '');
    if (!Number.isFinite(sinceMs)) continue;
    const elapsedMinutes = Math.floor((now - sinceMs) / 60000);
    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < runnerSlaMinutes) continue;

    const tableNumber = entry.table_number ?? entry.tableNumber ?? null;
    const runnerName = String(entry.runner_name || entry.runnerName || '').trim() || null;
    const stageLabel = CHIP_FILL_STAGE_LABELS[stage] || titleCaseEnum(stage, 'Requested');
    const tablePrefix = tableNumber != null ? `Table ${tableNumber}` : 'Floor';

    byCallId.set(callId, {
      id: `overdue-chip-fill:${callId}`,
      kind: 'overdue_chip_fill',
      href: '/commander/floor-calls?tab=runner&callId=' + encodeURIComponent(callId),
      label: `${tablePrefix} Chip Fill Overdue (${elapsedMinutes} Min)`,
      detail: `${stageLabel}${runnerName ? ` · Runner ${runnerName}` : ' · Unassigned'}`,
      severity: elapsedMinutes >= runnerSlaMinutes * 2 ? 'critical' : 'high',
      rank: 0,
      since: sinceMs,
      callId,
      tableNumber,
      stage,
      runnerName,
      elapsedMinutes,
    });
  }

  return [...byCallId.values()].sort(
    (a, b) => (b.elapsedMinutes - a.elapsedMinutes) || (a.since - b.since)
  );
}

// data = { sessions, tables, max_session_hours }. A live timed session is
// flagged once its clock has run longer than the room's longest sitting.
function clockRows(feed, data, now) {
  const sessions = data?.sessions;
  const tables = data?.tables;
  if (!Array.isArray(sessions) || !Array.isArray(tables)) throw new Error('Incomplete Floor Response');
  const limitMs = maxSessionHours(data.max_session_hours) * 3600000;
  const byNumber = new Map(tables.filter(t => t?.id).map(t => [String(t.table_number), t]));
  return sessions.filter(s => s?.id && CLOCK_STATUSES.includes(s.status)).flatMap(session => {
    const since = Date.parse(session.started_at);
    if (!Number.isFinite(since) || now - since < limitMs) return [];
    const table = byNumber.get(String(session.table_number));
    const params = new URLSearchParams();
    if (table) params.set('tableId', table.id);
    if (session.seat_number != null) params.set('seat', String(session.seat_number));
    params.set('sessionId', session.id);
    params.set('focus', 'end-session');
    const seat = session.seat_number != null ? ' · Seat ' + session.seat_number : '';
    return [{
      href: feed.route + '?' + params,
      label: 'Table ' + session.table_number + ' Clock Running ' + Math.floor((now - since) / 3600000) + ' Hr',
      detail: (session.player_name || 'Player') + seat + (CLOCK_STATUS_NOTES[session.status] || ''),
      rank: 2,
      since,
    }];
  });
}

// switches: floorAlertSwitches(room settings). Only Push Due is applied here;
// a feed that is switched off is not read at all.
export function floorAttentionRows(feed, data, handoff, now, switches = {}) {
  if (feed.key === 'tablets') return tabletRows(feed, data, now);
  if (feed.key === 'clocks') return clockRows(feed, data, now);
  if (feed.key === 'maintenance') return tableMaintenanceRows(Array.isArray(data) ? data : data?.tables, now);
  if (feed.key === 'overdue_holds') return overdueSeatHoldRows(data, now, switches);
  if (feed.key === 'overdue_fills') return overdueChipFillRows(data, now, switches);
  if (feed.key === 'unverified_tournament') return unverifiedTournamentSeatRows(data, now, switches);
  const rows = feed.field ? data?.[feed.field] : data;
  if (!Array.isArray(rows)) throw new Error('Incomplete Floor Response');
  if (feed.key === 'calls') {
    return rows.filter(call => call?.id && ['pending', 'acknowledged', 'en_route'].includes(call.status) &&
      (handoff || (call.priority === 'urgent' && call.status === 'pending'))).map(call => {
      const minutes = Math.floor((now - Date.parse(call.created_at)) / 60000);
      const age = Number.isFinite(minutes) ? ' · ' + Math.max(0, minutes) + ' Min' : '';
      const unclaimed = call.status === 'pending' && !call.responded_by && !call.responded_by_name;
      return {
        id: call.id,
        table_number: call.table_number ?? null,
        priority: call.priority || 'normal',
        reason: call.reason || null,
        status: call.status || 'pending',
        created_at: call.created_at || null,
        responded_by_name: call.responded_by_name || null,
        href: feed.route + '?callId=' + encodeURIComponent(call.id),
        label: 'Table ' + call.table_number + ' · ' + priorityLabel(call.priority) + ' ' + reasonLabel(call.reason),
        detail: (call.responded_by_name || 'Unclaimed') + age,
        rank: call.priority === 'urgent' ? 0 : 2,
        since: Date.parse(call.created_at) || 0,
        ...(unclaimed ? {
          inlineAction: {
            type: 'claim_call',
            label: 'Claim Call',
            callId: call.id,
            tableNumber: call.table_number,
            priority: call.priority || 'normal',
          },
        } : {}),
      };
    });
  }
  if (feed.key === 'dealers') {
    const uncovered = rows.filter(slot => slot?.table_id && !slot.dealer_id).map(slot => ({
      href: feed.route + '?tableId=' + encodeURIComponent(slot.table_id) + '&focus=assign-dealer',
      label: 'Table ' + slot.table_number + ' Needs A Dealer', detail: slot.game_label, rank: 1,
    }));
    // A dealer who has been down longer than the push point is waiting on relief.
    const dueRelief = switches.floor_alert_push_due === false ? [] : rows.filter(slot => slot?.table_id && slot.dealer_id && slot.started_at).flatMap(slot => {
      const since = Date.parse(slot.started_at);
      const minutes = Math.floor((now - since) / 60000);
      if (!Number.isFinite(minutes) || minutes < DEALER_PUSH_DUE_MINUTES) return [];
      return [{
        href: feed.route + '?tableId=' + encodeURIComponent(slot.table_id) + '&focus=push',
        label: 'Table ' + slot.table_number + ' Dealer Push Due',
        detail: (slot.dealer_name || 'Dealer') + ' · ' + minutes + ' Min On Table',
        rank: 1,
        since,
        inlineAction: {
          type: 'advance_push',
          label: 'Advance Push',
          tableNumber: slot.table_number,
          tableId: slot.table_id,
        },
      }];
    });
    return [...uncovered, ...dueRelief];
  }
  return rows.filter(move => move?.must_move_game_id).map(move => {
    const href = feed.route + '?gameId=' + encodeURIComponent(move.must_move_game_id) + '&focus=' + encodeURIComponent('move-' + move.must_move_game_id);
    return {
      href,
      label: 'Table ' + move.from_table + ' To Table ' + move.to_table,
      detail: 'Seat Available For ' + (move.player_name || 'Next Player'),
      rank: 3,
      inlineAction: {
        type: 'open_transfer',
        label: 'Open Transfer',
        href,
      },
    };
  });
}

// Read one feed through load(endpoint, URLSearchParams) -> data. Any failed
// read or incomplete answer is reported as unavailable, never as zero rows.
export async function readFloorFeed(feed, load, venue, handoff, now, switches = {}) {
  try {
    const params = new URLSearchParams({ venue_id: venue });
    if (feed.key === 'moves') params.set('view', 'attention');
    if (feed.key === 'calls') {
      params.set('status', handoff ? 'pending,acknowledged,en_route' : 'pending');
      if (!handoff) params.set('priority', 'urgent');
      params.set('limit', '500');
    }
    if (feed.key === 'tablets') {
      params.set('kind', 'paired_tablets');
      const [devicesData, tablesData] = await Promise.all([
        load(feed.endpoint, params),
        load(feed.tablesEndpoint, new URLSearchParams({ venue_id: venue })),
      ]);
      const devices = Array.isArray(devicesData) ? devicesData : devicesData?.devices;
      const tables = Array.isArray(tablesData) ? tablesData : tablesData?.tables;
      const tcConfig = (!Array.isArray(devicesData) && devicesData?.tc_config)
        || (!Array.isArray(tablesData) && tablesData?.tc_config)
        || null;
      return { rows: floorAttentionRows(feed, { devices, tables, tc_config: tcConfig }, handoff, now) };
    }
    return { rows: floorAttentionRows(feed, await load(feed.endpoint, params), handoff, now, switches) };
  } catch { return { unavailable: feed.label }; }
}

// Routes a staff member needs for a feed: its own page plus any data it reads.
export function feedRoutes(feed) {
  return [feed.route, ...(feed.alsoRequires || [])];
}

// The feeds a role may see on a plan: every route the feed needs must be open
// to both. The combined endpoint applies the same filter on the server.
export function allowedFloorFeeds(role, tier) {
  return floorFeeds.filter(feed => feedRoutes(feed).every(route => canRoleAccessRoute(role, route) && canAccessRoute(tier, route)));
}

// The combined endpoint's feeds, in the order this screen shows them, as
// { rows } or { unavailable: label }. A feed the server left out (switched
// off for the room, or not open to this role or plan) is not shown at all;
// with no answer at all every feed the screen expected is unavailable.
export function floorAttentionItems(expected, feeds) {
  if (!feeds || typeof feeds !== 'object') return expected.map(feed => ({ unavailable: feed.label }));
  return floorFeeds.filter(feed => feeds[feed.key]).map(feed => {
    const entry = feeds[feed.key];
    return !entry.unavailable && Array.isArray(entry.rows) ? { rows: entry.rows } : { unavailable: feed.label };
  });
}

// Device registry events arrive in bursts; refetch for them at most once per
// windowMs, with one trailing refetch for the last burst. Other entities pass
// straight through.
export function createEntityThrottle(refresh, entity, windowMs, { now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let last = -Infinity;
  let timer = null;
  const fire = () => {
    timer = null;
    last = now();
    refresh();
  };
  return {
    onChange(changed) {
      if (changed !== entity) return refresh();
      if (timer) return undefined;
      const wait = last + windowMs - now();
      if (wait <= 0) return fire();
      timer = setTimer(fire, wait);
      return undefined;
    },
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}
