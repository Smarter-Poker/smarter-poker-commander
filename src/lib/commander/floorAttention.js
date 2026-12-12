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
const CLOCK_STATUSES = ['active', 'paused', 'meal_break'];
const CLOCK_STATUS_NOTES = { paused: ' · Paused', meal_break: ' · Meal Break' };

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
  const sources = [entry, entry.config, entry.telemetry, entry.battery];
  let level = null;
  let isCharging = null;
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (level === null && src.battery_level !== undefined && src.battery_level !== null && src.battery_level !== '') {
      const n = Number(src.battery_level);
      if (Number.isFinite(n)) level = n;
    }
    if (isCharging === null && typeof src.is_charging === 'boolean') {
      isCharging = src.is_charging;
    }
  }
  if (level === null || isCharging !== false) return null;
  if (level < 0 || level >= TABLET_LOW_BATTERY_THRESHOLD) return null;
  return { level, isCharging };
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

export function lowBatteryTabletRows(devices, tcConfig = null) {
  const lowByTable = new Map();
  const consider = (tableNum, record) => {
    const reading = parseBatteryReading(record);
    if (!reading) return;
    const observed = Date.parse(record.updated_at || record.last_heartbeat || record.reported_at || '') || 0;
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
      severity: item.level <= 5 ? 'critical' : 'high',
      rank: 1,
      since: item.since,
    }));
}

// data = { devices, tables, tc_config? }. Only open (in_use) tables with at
// least one paired tablet are considered for heartbeat staleness; low-battery
// unplugged paired tablets (< 15% and is_charging === false) are also flagged.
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
  const lowBattery = lowBatteryTabletRows(devices, data?.tc_config || data?.tablet_telemetry || null);
  return [...rows, ...lowBattery];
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
  const rows = feed.field ? data?.[feed.field] : data;
  if (!Array.isArray(rows)) throw new Error('Incomplete Floor Response');
  if (feed.key === 'calls') {
    return rows.filter(call => call?.id && ['pending', 'acknowledged', 'en_route'].includes(call.status) &&
      (handoff || (call.priority === 'urgent' && call.status === 'pending'))).map(call => {
      const minutes = Math.floor((now - Date.parse(call.created_at)) / 60000);
      const age = Number.isFinite(minutes) ? ' · ' + Math.max(0, minutes) + ' Min' : '';
      const unclaimed = call.status === 'pending' && !call.responded_by && !call.responded_by_name;
      return {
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
