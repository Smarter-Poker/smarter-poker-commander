/**
 * Floor records: closeout checklist, one timeline per table and the
 * end-of-shift floor report (2026-12-11).
 *
 * Pure functions over rows the routes already read; no database access here,
 * so the math is tested without a client. Every figure comes from a stored
 * record: when a historical call has no resolved_at timestamp, time to
 * resolve is reported as not recorded rather than estimated.
 */
import {
  addDaysToKey, businessDateKey, businessDayRange, diffDaysKeys, isDateKey, zonedParts, zonedTimeToDate,
} from './businessDate';

export const PUSH_GRACE_MINUTES = 5;
// A seat that opened more than this long before a transfer filled it is not
// counted as that transfer's wait: the record no longer shows what opened it.
export const MUST_MOVE_FILL_WINDOW_MINUTES = 60;
export const TABLET_ONLINE_MS = 5 * 60 * 1000;
export const MAX_TIMELINE_DAYS = 7;
export const LIVE_GAME_STATUSES = ['running', 'breaking', 'waiting'];
export const OPEN_CALL_STATUSES = ['pending', 'acknowledged', 'en_route'];

const toMs = (value) => {
  if (value === null || value === undefined || value === '') return NaN;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

/**
 * Percentile with linear interpolation between closest ranks (the method of
 * PERCENTILE.INC in a spreadsheet), so the median of [1, 2, 3, 4] is 2.5.
 * Null when there are no finite values.
 */
export function percentile(values, p) {
  const list = (Array.isArray(values) ? values : [])
    .filter((v) => v !== null && v !== undefined && v !== '')
    .map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (list.length === 0) return null;
  const rank = (Math.min(100, Math.max(0, Number(p) || 0)) / 100) * (list.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return list[lo] + (list[hi] - list[lo]) * (rank - lo);
}

export function median(values) {
  return percentile(values, 50);
}

const round1 = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10) / 10);

/**
 * The report window: a venue business day, or one shift inside it given as
 * venue wall-clock times (HH:MM). A shift that ends at or before its start
 * runs past midnight. The window never leaves the business day.
 */
export function resolveReportWindow({ date, startTime, endTime, timeZone, rolloverHour = 0, now = new Date() }) {
  const key = isDateKey(date) ? date : businessDateKey(now, timeZone, rolloverHour);
  const day = businessDayRange(key, timeZone, rolloverHour);
  if (!day) return null;
  const dayStart = toMs(day.start);
  const dayEnd = toMs(day.end);
  const parse = (v) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ''));
    if (!m) return null;
    const h = Number(m[1]); const mi = Number(m[2]);
    return h <= 23 && mi <= 59 ? { h, mi } : null;
  };
  const rawStart = startTime !== null && startTime !== undefined ? String(startTime).trim() : '';
  const rawEnd = endTime !== null && endTime !== undefined ? String(endTime).trim() : '';
  const s = rawStart ? parse(rawStart) : null;
  const e = rawEnd ? parse(rawEnd) : null;
  if ((rawStart && !s) || (rawEnd && !e)) return null;
  if (!s && !e) return { key, start: day.start, end: day.end, shift: null };
  if (s && e && s.h === e.h && s.mi === e.mi) return null;
  // A wall time before the rollover hour belongs to the next calendar day.
  const calendarFor = (t) => (t.h < rolloverHour ? addDaysToKey(key, 1) : key);
  const instant = (t, calendar = calendarFor(t)) => zonedTimeToDate(calendar, timeZone, t.h, t.mi).getTime();
  let startMs = s ? instant(s) : dayStart;
  let endMs = e ? instant(e) : dayEnd;
  if (e && endMs <= startMs) {
    // Advance one calendar day in the venue timezone (not fixed +24h) so
    // DST fall-back (25h) and spring-forward (23h) shifts hit the exact wall time.
    endMs = instant(e, addDaysToKey(calendarFor(e), 1));
  }
  startMs = Math.max(dayStart, startMs);
  endMs = Math.min(dayEnd, endMs);
  if (endMs <= startMs) return null;
  return {
    key,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    shift: { start_time: s ? rawStart : null, end_time: e ? rawEnd : null },
  };
}

/** A from/to business-day range for the table timeline (at most MAX_TIMELINE_DAYS). */
export function resolveDayRange({ from, to, timeZone, rolloverHour = 0, now = new Date() }) {
  const today = businessDateKey(now, timeZone, rolloverHour);
  const fromKey = isDateKey(from) ? from : (isDateKey(to) ? to : today);
  const toKey = isDateKey(to) ? to : fromKey;
  const span = diffDaysKeys(fromKey, toKey);
  if (!Number.isFinite(span) || span < 0) return { error: 'The End Date Must Be On Or After The Start Date' };
  if (span >= MAX_TIMELINE_DAYS) return { error: `Choose ${MAX_TIMELINE_DAYS} Days Or Fewer` };
  const first = businessDayRange(fromKey, timeZone, rolloverHour);
  const last = businessDayRange(toKey, timeZone, rolloverHour);
  return { from: fromKey, to: toKey, start: first.start, end: last.end };
}

/* ------------------------------------------------------------------ */
/* Floor calls                                                         */
/* ------------------------------------------------------------------ */

/**
 * Counts and time to claim and resolve. responded_at is the first claim
 * (acknowledge, en route, or direct resolve); resolved_at is stamped by the
 * floor-call trigger when the call becomes resolved.
 */
export function floorCallStats(calls) {
  const list = Array.isArray(calls) ? calls : [];
  const byStatus = {};
  const byReason = {};
  const claimSec = [];
  const resolveSec = [];
  for (const c of list) {
    const status = String(c?.status || 'pending');
    byStatus[status] = (byStatus[status] || 0) + 1;
    const reason = String(c?.reason || 'other');
    byReason[reason] = (byReason[reason] || 0) + 1;
    const created = toMs(c?.created_at);
    const claimed = toMs(c?.responded_at);
    if (Number.isFinite(created) && Number.isFinite(claimed) && claimed >= created) claimSec.push((claimed - created) / 1000);
    const resolved = toMs(c?.resolved_at);
    if (Number.isFinite(created) && Number.isFinite(resolved) && resolved >= created) resolveSec.push((resolved - created) / 1000);
  }
  return {
    total: list.length,
    by_status: byStatus,
    by_reason: byReason,
    open: OPEN_CALL_STATUSES.reduce((n, s) => n + (byStatus[s] || 0), 0),
    claim: { measured: claimSec.length, median_sec: round1(median(claimSec)), p90_sec: round1(percentile(claimSec, 90)) },
    resolve: {
      recorded: resolveSec.length > 0,
      measured: resolveSec.length,
      median_sec: round1(median(resolveSec)),
      p90_sec: round1(percentile(resolveSec, 90)),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Dealer pushes                                                       */
/* ------------------------------------------------------------------ */

/**
 * A push is a dealer starting on a table that already had a dealer start
 * earlier in the window. It is on time when the gap between the two starts is
 * no more than the push interval plus PUSH_GRACE_MINUTES. The first dealer of
 * a table in the window is not a push. Tables are matched by number, then id.
 */
export function dealerPushStats(rotations, intervalMinutes = 30, graceMinutes = PUSH_GRACE_MINUTES, { windowStart = null } = {}) {
  const limitMin = Number(intervalMinutes) + Number(graceMinutes);
  const minAt = toMs(windowStart);
  const byTable = new Map();
  for (const r of Array.isArray(rotations) ? rotations : []) {
    const at = toMs(r?.started_at);
    if (!Number.isFinite(at)) continue;
    // Some rotation rows carry only the table number (the push RPC matches
    // either), so the number is the key whenever it is present.
    const key = r.table_number !== null && r.table_number !== undefined ? `n:${r.table_number}` : (r.table_id ? `id:${r.table_id}` : null);
    if (!key) continue;
    if (!byTable.has(key)) byTable.set(key, []);
    byTable.get(key).push({ ...r, at });
  }
  let onTime = 0;
  const late = [];
  for (const list of byTable.values()) {
    list.sort((a, b) => a.at - b.at);
    for (let i = 1; i < list.length; i += 1) {
      if (Number.isFinite(minAt) && list[i].at < minAt) continue;
      const gapMin = (list[i].at - list[i - 1].at) / 60000;
      if (gapMin <= limitMin) onTime += 1;
      else late.push({
        table_number: list[i].table_number ?? null,
        dealer_name: list[i].dealer_name || null,
        previous_dealer_name: list[i - 1].dealer_name || null,
        started_at: list[i].started_at,
        gap_minutes: round1(gapMin),
      });
    }
  }
  const total = onTime + late.length;
  late.sort((a, b) => toMs(a.started_at) - toMs(b.started_at));
  return {
    interval_minutes: Number(intervalMinutes),
    grace_minutes: Number(graceMinutes),
    total,
    on_time: onTime,
    late: late.length,
    on_time_pct: total > 0 ? round1((onTime / total) * 100) : null,
    late_pushes: late,
  };
}

/* ------------------------------------------------------------------ */
/* Must-move fills                                                     */
/* ------------------------------------------------------------------ */

/**
 * Fill time of each must-move transfer: from the most recent time session
 * that ended on the receiving table (the seat that opened) to the transfer
 * that filled it. A seat already credited to an earlier transfer is not used
 * twice, and a gap over MUST_MOVE_FILL_WINDOW_MINUTES is not measured.
 */
export function mustMoveFillStats(transfers, sessions, windowMinutes = MUST_MOVE_FILL_WINDOW_MINUTES) {
  const endsByTable = new Map();
  let seq = 0;
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const ended = toMs(s?.ended_at);
    if (!Number.isFinite(ended) || s?.table_number === null || s?.table_number === undefined) continue;
    const k = String(s.table_number);
    if (!endsByTable.has(k)) endsByTable.set(k, []);
    endsByTable.get(k).push({ ended, marker: s.id ? `id:${s.id}` : `${k}:${ended}:${seq += 1}` });
  }
  for (const list of endsByTable.values()) list.sort((a, b) => a.ended - b.ended);
  const used = new Set();
  const rows = [];
  const fills = [];
  const ordered = (Array.isArray(transfers) ? transfers : [])
    .map((t) => ({ ...t, at: toMs(t?.created_at) }))
    .filter((t) => Number.isFinite(t.at))
    .sort((a, b) => a.at - b.at);
  for (const t of ordered) {
    const meta = t.metadata && typeof t.metadata === 'object' ? t.metadata : {};
    const toTable = meta.to_table ?? null;
    let fillSec = null;
    if (toTable !== null) {
      const ends = endsByTable.get(String(toTable)) || [];
      for (let i = ends.length - 1; i >= 0; i -= 1) {
        const { ended: endMs, marker } = ends[i];
        if (endMs > t.at) continue;
        if (used.has(marker)) continue;
        if ((t.at - endMs) / 60000 <= windowMinutes) {
          used.add(marker);
          fillSec = (t.at - endMs) / 1000;
        }
        break;
      }
    }
    if (fillSec !== null) fills.push(fillSec);
    rows.push({
      at: t.created_at,
      player_name: meta.player_name || null,
      from_table: meta.from_table ?? null,
      to_table: toTable,
      fill_sec: fillSec === null ? null : round1(fillSec),
    });
  }
  return {
    transfers: rows.length,
    measured: fills.length,
    median_sec: round1(median(fills)),
    p90_sec: round1(percentile(fills, 90)),
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* Occupancy by hour                                                   */
/* ------------------------------------------------------------------ */

const overlapMs = (aStart, aEnd, bStart, bEnd) => Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));

/**
 * Hour by hour across the window: tables with a game open at any point in the
 * hour, and the average number of seated players (time-session minutes in the
 * hour / 60). Open games and sessions run to `now` (or the window end).
 */
export function occupancyByHour({ start, end, games = [], sessions = [], timeZone, now = Date.now() }) {
  const startMs = toMs(start);
  const endMs = toMs(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const cap = Math.min(endMs, Number(now) || endMs);
  const spans = (rows, from, to) => rows.map((r) => {
    const s = toMs(r?.[from[0]] ?? r?.[from[1]]);
    const e = toMs(r?.[to]);
    return { r, s, e: Number.isFinite(e) ? e : cap };
  }).filter((x) => Number.isFinite(x.s) && x.e > x.s);
  const gameSpans = spans(Array.isArray(games) ? games : [], ['started_at', 'created_at'], 'closed_at');
  const sessionSpans = spans(Array.isArray(sessions) ? sessions : [], ['started_at', 'created_at'], 'ended_at');
  const out = [];
  for (let h = startMs; h < endMs; h += 60 * 60 * 1000) {
    const hEnd = Math.min(endMs, h + 60 * 60 * 1000);
    const tables = new Set();
    for (const g of gameSpans) {
      if (overlapMs(g.s, g.e, h, hEnd) > 0) tables.add(String(g.r.table_id ?? g.r.table_number ?? g.r.id));
    }
    let seatMs = 0;
    for (const s of sessionSpans) seatMs += overlapMs(s.s, s.e, h, hEnd);
    const p = zonedParts(new Date(h), timeZone);
    const label = p ? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` : '';
    const future = h >= cap;
    out.push({
      hour_start: new Date(h).toISOString(),
      label,
      tables_open: future ? null : tables.size,
      seated_avg: future ? null : round1(seatMs / (hEnd - h)),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Closeout checklist                                                  */
/* ------------------------------------------------------------------ */

/** Seats with a hold that has not run out, per table. */
export function activeHeldSeats(table, nowMs = Date.now()) {
  const held = table?.features && typeof table.features === 'object' ? table.features.held_seats : null;
  if (!held || typeof held !== 'object') return [];
  return Object.entries(held)
    .filter(([, v]) => v && !(Number.isFinite(toMs(v.expires_at)) && toMs(v.expires_at) <= nowMs))
    .map(([seat, v]) => ({ seat: Number(seat) || seat, player_name: v?.player_name || null }))
    .sort((a, b) => Number(a.seat) - Number(b.seat));
}

/** Table number from a tablet's device id ('...-table-7-v2' -> '7'). */
export function tabletTableNumber(deviceId) {
  return String(deviceId || '').match(/-table-(\d+)-v/)?.[1] || null;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * One list of everything still open before the room closes. `blocking` items
 * are the ones the close-day route refuses (src/lib/commander/roomClear.js):
 * open tables, live time sessions and the waitlist. The rest are shown so the
 * floor can clear them, without stopping the close. A source that could not be
 * read is reported as such; a blocking one stays blocking.
 */
export function buildCloseoutChecklist(sources, nowMs = Date.now()) {
  const src = sources || {};
  const items = [];
  const add = (item) => items.push({ entries: [], ...item });
  const fail = (key) => src.unavailable && src.unavailable.includes(key);

  // Open tables and their games (blocking).
  const tables = Array.isArray(src.openTables) ? src.openTables : [];
  add({
    key: 'open_tables', label: 'Tables Still Open', blocking: true, unavailable: fail('open_tables'),
    count: tables.length,
    detail: tables.length === 0 ? 'Every Table Is Closed' : `${plural(tables.length, 'Table', 'Tables')} Still Assigned Or Running A Game`,
    action: { label: 'Close Tables', href: '/commander/tables' },
    entries: tables.slice(0, 20).map((t) => ({
      label: `Table ${t.table_number}${t.game_type ? ` (${t.game_type}${t.stakes ? ` ${t.stakes}` : ''})` : ''}`,
      href: `/commander/floor?tableId=${encodeURIComponent(t.id)}`,
    })),
  });

  const sessions = Array.isArray(src.sessions) ? src.sessions : [];
  add({
    key: 'timed_sessions', label: 'Timed Sessions Running', blocking: true, unavailable: fail('timed_sessions'),
    count: sessions.length,
    detail: sessions.length === 0 ? 'No Time Session Is Running' : `${plural(sessions.length, 'Session', 'Sessions')} Active, Paused Or On A Break`,
    action: { label: 'Stop Sessions', href: '/commander/time-billing' },
    entries: sessions.slice(0, 20).map((s) => ({
      label: `${s.player_name || 'Player'}, Table ${s.table_number ?? '-'} Seat ${s.seat_number ?? '-'}`,
      href: '/commander/time-billing',
    })),
  });

  const drawers = Array.isArray(src.drawers) ? src.drawers : [];
  items.push({
    key: 'cashier_drawers', label: 'Cashier Drawers Not Closed', blocking: true, unavailable: fail('cashier_drawers'),
    count: drawers.length,
    detail: drawers.length === 0 ? 'Every Cashier Drawer Is Closed' : `${plural(drawers.length, 'Drawer', 'Drawers')} To Count And Close`,
    action: { label: 'Open Cashier', href: '/commander/cashier' },
    items: drawers.map((d) => ({ label: `${d.staff_name || 'Cashier'}'s Drawer`, href: '/commander/cashier' })),
  });
  const waitlist = Array.isArray(src.waitlist) ? src.waitlist : [];
  add({
    key: 'waitlist', label: 'Waitlist Not Cleared', blocking: true, unavailable: fail('waitlist'),
    count: waitlist.length,
    detail: waitlist.length === 0 ? 'No Player Waiting Or Called' : `${plural(waitlist.length, 'Player', 'Players')} Waiting Or Called`,
    action: { label: 'Open Waitlist', href: '/commander/waitlist/desk' },
  });

  const calls = Array.isArray(src.floorCalls) ? src.floorCalls : [];
  add({
    key: 'floor_calls', label: 'Unresolved Floor Calls', blocking: false, unavailable: fail('floor_calls'),
    count: calls.length,
    detail: calls.length === 0 ? 'No Floor Call Is Open' : `${plural(calls.length, 'Call', 'Calls')} Not Resolved Or Cancelled`,
    action: { label: 'Resolve Calls', href: '/commander/floor-calls' },
    entries: calls.slice(0, 20).map((c) => ({
      label: `Table ${c.table_number ?? '-'}: ${String(c.reason || 'other').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())}`,
      href: c.id ? `/commander/floor-calls?callId=${encodeURIComponent(c.id)}` : '/commander/floor-calls',
    })),
  });

  const allTables = Array.isArray(src.heldTables) ? src.heldTables : [];
  const held = allTables.map((t) => ({ t, seats: activeHeldSeats(t, nowMs) })).filter((x) => x.seats.length > 0);
  const heldCount = held.reduce((n, x) => n + x.seats.length, 0);
  add({
    key: 'held_seats', label: 'Held Seats', blocking: false, unavailable: fail('held_seats'),
    count: heldCount,
    detail: heldCount === 0 ? 'No Seat Is Held' : `${plural(heldCount, 'Seat', 'Seats')} Held On ${plural(held.length, 'Table', 'Tables')}`,
    action: { label: 'Release Holds', href: '/commander/floor' },
    entries: held.slice(0, 20).map((x) => ({
      label: `Table ${x.t.table_number}: Seat ${x.seats.map((s) => s.seat).join(', ')}`,
      href: `/commander/floor?tableId=${encodeURIComponent(x.t.id)}`,
    })),
  });

  const moves = Array.isArray(src.mustMoveGames) ? src.mustMoveGames : [];
  add({
    key: 'must_move', label: 'Must-Move Games Running', blocking: false, unavailable: fail('must_move'),
    count: moves.length,
    detail: moves.length === 0 ? 'No Must-Move Game Is Running' : `${plural(moves.length, 'Must-Move Game', 'Must-Move Games')} Still Feeding A Main Game`,
    action: { label: 'Open Must-Move', href: '/commander/must-move' },
  });

  const tablets = (Array.isArray(src.tablets) ? src.tablets : [])
    .filter((d) => Number.isFinite(toMs(d.last_heartbeat)) && nowMs - toMs(d.last_heartbeat) <= TABLET_ONLINE_MS);
  add({
    key: 'tablets_online', label: 'Paired Tablets Online', blocking: false, informational: true, unavailable: fail('tablets_online'),
    count: tablets.length,
    detail: tablets.length === 0 ? 'No Paired Tablet Has Checked In In 5 Minutes' : `${plural(tablets.length, 'Tablet', 'Tablets')} Checked In In The Last 5 Minutes`,
    action: { label: 'Open Table Tablets', href: '/commander/table-tablets' },
    entries: tablets.slice(0, 20).map((d) => {
      const n = tabletTableNumber(d.device_id);
      return { label: n ? `Table ${n} Tablet` : (d.device_name || 'Tablet'), href: '/commander/table-tablets' };
    }),
  });

  const blockingOpen = items.filter((i) => i.blocking && (i.unavailable || i.count > 0)).length;
  return {
    items: items.map((i) => ({ ...i, open: Boolean(i.unavailable) || i.count > 0 })),
    blocking_count: blockingOpen,
    clear: blockingOpen === 0,
  };
}

/* ------------------------------------------------------------------ */
/* Table timeline                                                      */
/* ------------------------------------------------------------------ */

const titleWords = (s) => String(s || '').replace(/[_-]+/g, ' ').trim().replace(/\s+/g, ' ')
  .split(' ').map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');

function holdSummary(held) {
  if (!held || typeof held !== 'object') return 'All Seat Holds Released';
  const seats = Object.entries(held).filter(([, v]) => v).map(([seat, v]) => `Seat ${seat}${v?.player_name ? ` For ${v.player_name}` : ''}`);
  return seats.length === 0 ? 'All Seat Holds Released' : `Held: ${seats.join(', ')}`;
}

/**
 * Every recorded event of one table, oldest first, inside [start, end).
 * `staffNames` maps staff ids to display names (floor call responders).
 */
export function buildTableTimeline({
  table, start, end, games = [], rotations = [], calls = [], sessions = [], transfers = [], audits = [], staffNames = {},
}) {
  const s = toMs(start);
  const e = toMs(end);
  const n = table?.table_number;
  const events = [];
  const push = (at, kind, title, detail = null, actor = null) => {
    const ms = toMs(at);
    if (!Number.isFinite(ms) || ms < s || ms >= e) return;
    events.push({ at: new Date(ms).toISOString(), kind, title, detail, actor });
  };
  const who = (id) => (id ? staffNames[String(id)] || 'Floor Staff' : null);

  for (const g of games) {
    const label = [g.game_type, g.stakes].filter(Boolean).join(' ');
    push(g.started_at || g.created_at, 'game_opened', `Game Opened${label ? `: ${label}` : ''}`, g.is_must_move ? 'Must-Move Game' : null);
    if (g.closed_at) push(g.closed_at, 'game_closed', `Game Closed${label ? `: ${label}` : ''}`);
  }
  for (const r of rotations) {
    push(r.started_at, 'dealer_in', `Dealer In: ${r.dealer_name || 'Dealer'}`);
    if (r.ended_at) push(r.ended_at, 'dealer_out', `Dealer Out: ${r.dealer_name || 'Dealer'}`);
  }
  for (const c of calls) {
    const reason = titleWords(c.reason || 'floor call');
    const outcome = c.status === 'resolved' ? `Resolved${c.responded_by ? ` By ${who(c.responded_by)}` : ''}`
      : c.status === 'cancelled' ? 'Cancelled'
      : `Still Open (${titleWords(c.status || 'pending')})`;
    push(c.created_at, 'call_created', `Floor Call: ${reason}`, outcome, c.called_by || null);
    if (c.responded_at) push(c.responded_at, 'call_claimed', `Floor Call Claimed: ${reason}`, null, who(c.responded_by));
    if (c.resolved_at) push(c.resolved_at, 'call_resolved', `Floor Call Resolved: ${reason}`, null, who(c.responded_by));
  }
  for (const x of sessions) {
    const seat = x.seat_number !== null && x.seat_number !== undefined ? `Seat ${x.seat_number}` : 'Seat';
    push(x.started_at, 'session_started', `Session Started: ${x.player_name || 'Player'}`, seat);
    if (x.ended_at) push(x.ended_at, 'session_ended', `Session Ended: ${x.player_name || 'Player'}`, seat);
  }
  for (const t of transfers) {
    const m = t.metadata && typeof t.metadata === 'object' ? t.metadata : {};
    const player = m.player_name || 'Player';
    const actor = t.actor_name || who(t.actor_id);
    if (String(m.to_table) === String(n)) {
      push(t.created_at, 'transfer_in', `Must-Move In: ${player}`, `From Table ${m.from_table ?? '-'}${m.to_seat ? `, To Seat ${m.to_seat}` : ''}`, actor);
    } else if (String(m.from_table) === String(n)) {
      push(t.created_at, 'transfer_out', `Must-Move Out: ${player}`, `To Table ${m.to_table ?? '-'}`, actor);
    }
  }
  for (const a of audits) {
    const features = a?.changes && typeof a.changes === 'object' ? a.changes.features : null;
    if (!features || typeof features !== 'object' || !('held_seats' in features)) continue;
    push(a.created_at, 'hold_changed', 'Seat Holds Changed', holdSummary(features.held_seats), a.actor_name || null);
  }
  const order = { game_opened: 0, dealer_in: 1, session_started: 2, transfer_in: 3, call_created: 4, call_claimed: 5, call_resolved: 6, hold_changed: 7, transfer_out: 8, session_ended: 9, dealer_out: 10, game_closed: 11 };
  events.sort((a, b) => (toMs(a.at) - toMs(b.at)) || ((order[a.kind] ?? 50) - (order[b.kind] ?? 50)));
  return events;
}

/* ------------------------------------------------------------------ */
/* Floor report export                                                 */
/* ------------------------------------------------------------------ */

/** '45s', '3m 05s', '1h 02m'; 'No Data' for null. */
export function formatDurationSec(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return 'No Data';
  const total = Math.max(0, Math.round(Number(sec)));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** CSV / print sections for the end-of-shift floor report. */
export function floorReportSections(report) {
  const r = report || {};
  const calls = r.floor_calls || {};
  const pushes = r.dealer_pushes || {};
  const moves = r.must_move || {};
  const fmtTime = (at) => {
    try { return new Date(at).toLocaleString('en-US', { timeZone: r.time_zone || undefined, hour: 'numeric', minute: '2-digit' }); } catch { return String(at || ''); }
  };
  return [
    {
      title: 'Floor Calls',
      headers: ['Measure', 'Value'],
      rows: [
        ['Total Calls', calls.total ?? 0],
        ['Still Open', calls.open ?? 0],
        ['Calls Claimed', calls.claim?.measured ?? 0],
        ['Median Time To Claim', formatDurationSec(calls.claim?.median_sec)],
        ['90th Percentile Time To Claim', formatDurationSec(calls.claim?.p90_sec)],
        ['Median Time To Resolve', calls.resolve?.recorded ? formatDurationSec(calls.resolve.median_sec) : 'Not Recorded'],
        ['90th Percentile Time To Resolve', calls.resolve?.recorded ? formatDurationSec(calls.resolve.p90_sec) : 'Not Recorded'],
        ...Object.entries(calls.by_status || {}).map(([k, v]) => [`Status: ${titleWords(k)}`, v]),
        ...Object.entries(calls.by_reason || {}).map(([k, v]) => [`Reason: ${titleWords(k)}`, v]),
      ],
    },
    {
      title: `Dealer Pushes (${pushes.interval_minutes ?? 30} Minute Interval, ${pushes.grace_minutes ?? PUSH_GRACE_MINUTES} Minute Grace)`,
      headers: ['Measure', 'Value'],
      rows: [
        ['Pushes', pushes.total ?? 0],
        ['On Time', pushes.on_time ?? 0],
        ['Late', pushes.late ?? 0],
        ['On Time Percent', pushes.on_time_pct === null || pushes.on_time_pct === undefined ? 'No Data' : `${pushes.on_time_pct}%`],
      ],
    },
    {
      title: 'Late Pushes',
      headers: ['Time', 'Table', 'Dealer In', 'Dealer Out', 'Minutes Since Last Push'],
      rows: (pushes.late_pushes || []).map((p) => [fmtTime(p.started_at), p.table_number ?? '', p.dealer_name || '', p.previous_dealer_name || '', p.gap_minutes ?? '']),
    },
    {
      title: 'Must-Move Fills',
      headers: ['Time', 'Player', 'From Table', 'To Table', 'Fill Time'],
      rows: (moves.rows || []).map((m) => [fmtTime(m.at), m.player_name || '', m.from_table ?? '', m.to_table ?? '', m.fill_sec === null ? 'Not Measured' : formatDurationSec(m.fill_sec)]),
    },
    {
      title: 'Table Occupancy By Hour',
      headers: ['Hour', 'Tables Open', 'Average Seated Players'],
      rows: (r.occupancy || []).map((o) => [o.label, o.tables_open ?? '', o.seated_avg ?? '']),
    },
  ];
}
