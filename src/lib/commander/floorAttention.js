// A paired tablet on an open table that has not checked in for this long is
// shown in Needs Attention. Tablets heartbeat well inside it while their page
// is open, and the registry already calls them Offline after two minutes.
export const TABLET_STALE_MS = 5 * 60 * 1000;

// A dealer still on the same table this long is due a push. Dealer Rotation
// marks the card Push Due at the same point, so both screens agree.
export const DEALER_PUSH_DUE_MINUTES = 30;

export const floorFeeds = [
  { key: 'calls', label: 'Floor Calls', route: '/commander/floor-calls', endpoint: 'floor-calls', field: null },
  { key: 'dealers', label: 'Dealer Coverage', route: '/commander/dealer-rotation', endpoint: 'dealers/push-string', field: 'string_slots' },
  { key: 'moves', label: 'Must-Move Transfers', route: '/commander/must-move', endpoint: 'games/must-move-status', field: 'move_alerts' },
  // Reads the same two endpoints the Table Tablets page reads: the paired
  // tablet registry and the table list (for which tables are open).
  // Tablet health is floor-lead work and needs the table list, so this feed also
  // requires Tables access. A dealer can open Table Tablets to use a tablet but
  // does not get this feed (it would only show as Unavailable for them).
  { key: 'tablets', label: 'Table Tablets', route: '/commander/table-tablets', alsoRequires: ['/commander/tables'], endpoint: 'displays/status', tablesEndpoint: 'tables', field: null },
];

const PRIORITY_LABELS = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const REASON_LABELS = {
  chip_fill: 'Chip Fill', seat_change: 'Seat Change', dispute: 'Dispute', ruling: 'Ruling',
  new_deck: 'New Deck', deck_change: 'Deck Change', service: 'Service', food: 'Food', drink: 'Drink',
  table_change: 'Table Change', player_dispute: 'Player Dispute', dealer_error: 'Dealer Error',
  floor_call: 'Floor Call', other: 'Other',
};

// Title Case for any raw enum ('urgent_seat_change' -> 'Urgent Seat Change').
export function titleCaseEnum(value, fallback = '') {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim().replace(/\s+/g, ' ');
  if (!text) return fallback;
  return text.split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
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

// data = { devices, tables }. Only open (in_use) tables with at least one
// paired tablet are considered; a table is flagged when none of its paired
// tablets has checked in within TABLET_STALE_MS (or ever).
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
  return rows;
}

export function floorAttentionRows(feed, data, handoff, now) {
  if (feed.key === 'tablets') return tabletRows(feed, data, now);
  const rows = feed.field ? data?.[feed.field] : data;
  if (!Array.isArray(rows)) throw new Error('Incomplete Floor Response');
  if (feed.key === 'calls') {
    return rows.filter(call => call?.id && ['pending', 'acknowledged', 'en_route'].includes(call.status) &&
      (handoff || (call.priority === 'urgent' && call.status === 'pending'))).map(call => {
      const minutes = Math.floor((now - Date.parse(call.created_at)) / 60000);
      const age = Number.isFinite(minutes) ? ' · ' + Math.max(0, minutes) + ' min' : '';
      return {
        href: feed.route + '?callId=' + encodeURIComponent(call.id),
        label: 'Table ' + call.table_number + ' · ' + priorityLabel(call.priority) + ' ' + reasonLabel(call.reason),
        detail: (call.responded_by_name || 'Unclaimed') + age,
        rank: call.priority === 'urgent' ? 0 : 2,
        since: Date.parse(call.created_at) || 0,
      };
    });
  }
  if (feed.key === 'dealers') {
    const uncovered = rows.filter(slot => slot?.table_id && !slot.dealer_id).map(slot => ({
      href: feed.route + '?tableId=' + encodeURIComponent(slot.table_id),
      label: 'Table ' + slot.table_number + ' Needs A Dealer', detail: slot.game_label, rank: 1,
    }));
    // A dealer who has been down longer than the push point is waiting on relief.
    const dueRelief = rows.filter(slot => slot?.table_id && slot.dealer_id && slot.started_at).flatMap(slot => {
      const since = Date.parse(slot.started_at);
      const minutes = Math.floor((now - since) / 60000);
      if (!Number.isFinite(minutes) || minutes < DEALER_PUSH_DUE_MINUTES) return [];
      return [{
        href: feed.route + '?tableId=' + encodeURIComponent(slot.table_id),
        label: 'Table ' + slot.table_number + ' Dealer Push Due',
        detail: (slot.dealer_name || 'Dealer') + ' · ' + minutes + ' Min On Table',
        rank: 1,
        since,
      }];
    });
    return [...uncovered, ...dueRelief];
  }
  return rows.filter(move => move?.must_move_game_id).map(move => ({
    href: feed.route + '?gameId=' + encodeURIComponent(move.must_move_game_id),
    label: 'Table ' + move.from_table + ' to Table ' + move.to_table,
    detail: 'Seat Available For ' + (move.player_name || 'Next Player'), rank: 3,
  }));
}

// Read one feed through load(endpoint, URLSearchParams) -> data. Any failed
// read or incomplete answer is reported as unavailable, never as zero rows.
export async function readFloorFeed(feed, load, venue, handoff, now) {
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
      const [devices, tablesData] = await Promise.all([
        load(feed.endpoint, params),
        load(feed.tablesEndpoint, new URLSearchParams({ venue_id: venue })),
      ]);
      const tables = Array.isArray(tablesData) ? tablesData : tablesData?.tables;
      return { rows: floorAttentionRows(feed, { devices, tables }, handoff, now) };
    }
    return { rows: floorAttentionRows(feed, await load(feed.endpoint, params), handoff, now) };
  } catch { return { unavailable: feed.label }; }
}

// Routes a staff member needs for a feed: its own page plus any data it reads.
export function feedRoutes(feed) {
  return [feed.route, ...(feed.alsoRequires || [])];
}
