/**
 * Needs Attention, read on the server in one request (2026-12-11).
 *
 * The Tables & Floor launcher and Shift Handoff used to make five requests per
 * refresh (calls, dealer string, must-move, tablet registry, table list). The
 * combined endpoint (pages/api/floor/attention.js) reads every feed here in
 * parallel with the service client and builds the rows with the same pure
 * functions the pages use (floorAttention.js), so both screens agree.
 *
 * Each feed is read on its own: one failing read reports that feed as
 * unavailable and never fails the others. A feed is returned only when the
 * caller's role and the room's plan may open every route it needs (the same
 * filter the client applied), and only when the room has not switched it off.
 */
import { canAccessRoute, normalizeTier } from './tierConfig';
import { canRoleAccessRoute } from './roleAccess';
import {
  readDeviceRevocationState,
  invalidateDeviceRevocationCache,
  isDeviceCredentialRevoked,
  parseHeartbeatDeviceId,
  DEVICE_CREDENTIAL_TTL_MS,
} from './deviceCredential';
import { isInternalPairingRow } from './tvPairing';
import { loadVenueSettings } from './venueSettings';
import {
  allowedFloorFeeds,
  floorAlertSwitches,
  floorAlertThresholds,
  maxSessionHours,
  overdueChipFillRows,
  overdueSeatHoldRows,
  readFloorFeed,
  resolveUnverifiedAlertMinutes,
  tableMaintenanceRows,
  unverifiedTournamentSeatRows,
} from './floorAttention';
import { sanitizeFloorRoleOverrides } from './floorPermissions';
import { eventNeedsResultRows, roomLeftOpenRows } from './roomOpening';
import { readAllPages } from './pagedRead';
import {
  canViewAnomalyAlerts,
  extractHighSeverityAnomalies,
  formatMissedHeartbeatAttentionRows,
} from './anomalyAlerts';
import { evaluateCronHeartbeats, readMonitoredCronLogs } from './systemHealthOps';

const ANOMALY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ANOMALY_MAX_ROWS = 5000;
const DISMISSED_ALERT_TTL_MS = 24 * 60 * 60 * 1000;
const DISMISSED_ALERT_MAX_ENTRIES = 300;

export function attentionAlertKey(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.id !== undefined && row.id !== null && String(row.id).trim()) {
    return String(row.id).trim().slice(0, 240);
  }
  const composite = [row.href || '', row.label || '', row.detail || '']
    .map((part) => String(part).trim())
    .join('|');
  return composite.slice(0, 240);
}

export function pruneDismissedFloorAlerts(rawMap, now = Date.now()) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const entries = [];
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    const key = String(rawKey || '').trim().slice(0, 240);
    if (!key) continue;
    const ts = typeof rawVal === 'number'
      ? rawVal
      : typeof rawVal === 'string'
        ? Date.parse(rawVal)
        : (rawVal && typeof rawVal === 'object' ? Date.parse(rawVal.dismissed_at || '') : NaN);
    if (!Number.isFinite(ts) || now - ts > DISMISSED_ALERT_TTL_MS) continue;
    entries.push([key, ts]);
  }
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, DISMISSED_ALERT_MAX_ENTRIES));
}

export function filterDismissedFeed(feed, dismissedMap) {
  if (!feed || typeof feed !== 'object' || feed.unavailable || !Array.isArray(feed.rows)) return feed;
  if (!dismissedMap || Object.keys(dismissedMap).length === 0) return feed;
  return {
    ...feed,
    rows: feed.rows.filter((row) => {
      const key = attentionAlertKey(row);
      return !key || !Object.prototype.hasOwnProperty.call(dismissedMap, key);
    }),
  };
}

export async function dismissFloorAttentionAlerts(sb, venueId, alertIds, staff = null, now = Date.now()) {
  const cleanIds = [...new Set(
    (Array.isArray(alertIds) ? alertIds : [])
      .map((id) => String(id || '').trim().slice(0, 240))
      .filter(Boolean)
  )].slice(0, 150);
  if (cleanIds.length === 0) return { dismissed: 0 };

  const { data: existingRow, error: readErr } = await sb
    .from('commander_venue_settings')
    .select('venue_id, desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (readErr) throw readErr;

  const currentDesk = existingRow?.desk_customization && typeof existingRow.desk_customization === 'object'
    ? existingRow.desk_customization
    : {};
  const nextDismissed = pruneDismissedFloorAlerts(currentDesk.dismissed_floor_alerts, now);
  for (const id of cleanIds) {
    nextDismissed[id] = now;
  }
  const pruned = pruneDismissedFloorAlerts(nextDismissed, now);
  const nextDesk = {
    ...currentDesk,
    dismissed_floor_alerts: pruned,
    dismissed_floor_alerts_updated_by: staff?.display_name || staff?.name || staff?.id || null,
    dismissed_floor_alerts_updated_at: new Date(now).toISOString(),
  };

  if (existingRow) {
    const { error: updErr } = await sb
      .from('commander_venue_settings')
      .update({ desk_customization: nextDesk })
      .eq('venue_id', venueId);
    if (updErr) throw updErr;
  } else {
    const { error: insErr } = await sb
      .from('commander_venue_settings')
      .insert({ venue_id: venueId, desk_customization: nextDesk });
    if (insErr) throw insErr;
  }
  invalidateDeviceRevocationCache(venueId);

  return { dismissed: cleanIds.length, total_dismissed: Object.keys(pruned).length };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE_SESSION_STATUSES = ['active', 'paused', 'meal_break'];

async function rowsOf(query) {
  const { data, error } = await query;
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/** The room's plan, as the billing page and sign-in read it. Throws when unreadable. */
export async function readVenueTier(sb, venueId) {
  const [subs, venue] = await Promise.all([
    rowsOf(sb.from('commander_subscriptions').select('tier, status, created_at').eq('venue_id', venueId)
      .order('created_at', { ascending: false }).limit(1)),
    sb.from('poker_venues').select('id, commander_tier').eq('id', venueId).maybeSingle(),
  ]);
  if (venue.error) throw venue.error;
  const sub = subs[0];
  // Sign-in hands out a subscription only while it is active or trialing.
  if (sub && ['active', 'trialing'].includes(sub.status)) return normalizeTier(sub.tier);
  return normalizeTier(sub ? null : venue.data?.commander_tier);
}

// The Floor Calls list read (pages/api/floor-calls.js GET) for one room.
async function readFloorCalls(sb, venueId, params) {
  const statuses = String(params.get('status') || '').split(',').map(s => s.trim()).filter(Boolean);
  let query = sb.from('commander_floor_calls').select('*').eq('venue_id', venueId)
    .in('status', statuses.length ? statuses : ['pending', 'acknowledged', 'en_route'])
    .order('created_at', { ascending: false })
    .limit(Math.min(parseInt(params.get('limit'), 10) || 50, 500));
  if (params.get('priority')) query = query.eq('priority', params.get('priority'));
  const calls = await rowsOf(query);
  const staffIds = [...new Set(calls.map(c => c.responded_by).filter(id => typeof id === 'string' && UUID_RE.test(id)))];
  const names = {};
  if (staffIds.length) {
    // Names are a courtesy: a failed lookup shows Floor Staff, as the list does.
    try {
      const staffRows = await rowsOf(sb.from('commander_staff').select('id, display_name, role').eq('venue_id', venueId).in('id', staffIds));
      for (const s of staffRows) names[s.id] = s.display_name || s.role || 'Floor Staff';
    } catch { /* keep Floor Staff */ }
  }
  return calls.map(call => ({
    ...call,
    responded_by_name: call.responded_by
      ? (names[call.responded_by] || (UUID_RE.test(String(call.responded_by)) ? 'Floor Staff' : String(call.responded_by)))
      : null,
  }));
}

// The paired tablet registry read (pages/api/displays/status.js, kind=paired_tablets).
const LEGACY_PAIRED_TABLET_RE = /^paired-[^-]+-table-(\d+)-v(\d+)-(\d+)$/;

async function readPairedTablets(sb, venueId, now) {
  const current = await readDeviceRevocationState(sb, venueId, now);
  if (current.error) throw current.error;
  const rows = await rowsOf(sb.from('commander_table_displays')
    .select('device_id, device_type, last_heartbeat, config')
    .eq('venue_id', venueId)
    .eq('device_type', 'tablet')
    .like('device_id', `paired-${venueId}-table-%-v${current.version}-%`)
    .gte('last_heartbeat', new Date(now - DEVICE_CREDENTIAL_TTL_MS).toISOString())
    .order('last_heartbeat', { ascending: false })
    .limit(1000));
  return rows.filter((d) => {
    if (isInternalPairingRow(d)) return false;
    const hb = parseHeartbeatDeviceId(d?.device_id);
    if (hb) {
      if (hb.issued_at <= 0 || now - hb.issued_at >= DEVICE_CREDENTIAL_TTL_MS) return false;
      const credLike = {
        kind: 'tablet',
        venue_id: String(venueId),
        table_number: hb.table_number,
        version: hb.version,
        issued_at: hb.issued_at,
        pairing_id: hb.pairing_id,
      };
      return !isDeviceCredentialRevoked(credLike, current, now).revoked;
    }
    const legacy = LEGACY_PAIRED_TABLET_RE.exec(String(d?.device_id || ''));
    if (!legacy) return false;
    const tableNum = Number(legacy[1]);
    const version = Number(legacy[2]);
    const issuedAt = Number(legacy[3]);
    if (issuedAt <= 0 || now - issuedAt >= DEVICE_CREDENTIAL_TTL_MS) return false;
    const credLike = {
      kind: 'tablet',
      venue_id: String(venueId),
      table_number: tableNum,
      version,
      issued_at: issuedAt,
      pairing_id: null,
    };
    return !isDeviceCredentialRevoked(credLike, current, now).revoked;
  });
}

function readTables(sb, venueId) {
  return rowsOf(sb.from('commander_tables').select('id, table_number, status, features').eq('venue_id', venueId)
    .order('table_number', { ascending: true }).limit(500));
}

async function readVenueDeskCustomization(sb, venueId) {
  const { data, error } = await sb
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.warn('[floorAttentionServer] desk_customization read warning:', error.message || error);
    return {};
  }
  return data?.desk_customization && typeof data.desk_customization === 'object'
    ? data.desk_customization
    : {};
}

// Live timed sessions older than the room's longest sitting.
async function readClocks(sb, venueId, now, getTables = null) {
  const rules = await sb.from('commander_venue_reward_rules').select('*').eq('venue_id', venueId).maybeSingle();
  if (rules.error) throw rules.error;
  const hours = maxSessionHours(rules.data?.max_session_hours);
  const [sessions, tables] = await Promise.all([
    rowsOf(sb.from('commander_table_sessions')
      .select('id, table_number, seat_number, player_name, started_at, status')
      .eq('venue_id', venueId)
      .in('status', LIVE_SESSION_STATUSES)
      .lte('started_at', new Date(now - hours * 3600000).toISOString())
      .order('started_at', { ascending: true })
      .limit(500)),
    getTables ? getTables() : readTables(sb, venueId),
  ]);
  return { sessions, tables, max_session_hours: hours };
}

// Overdue seat holds & meal breaks across commander_seats, commander_table_seats,
// and commander_table_sessions, strictly scoped to this venue.
async function readOverdueSeatHolds(sb, venueId, now, thresholds, getTables = null) {
  try {
    const [tables, games, sessions, tableSeats] = await Promise.all([
      getTables ? getTables() : readTables(sb, venueId),
      rowsOf(sb.from('commander_games')
        .select('id, table_id, status')
        .eq('venue_id', venueId)
        .in('status', ['running', 'breaking'])
        .limit(500)),
      rowsOf(sb.from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, status, paused_at, started_at')
        .eq('venue_id', venueId)
        .in('status', ['paused', 'meal_break'])
        .limit(500)),
      rowsOf(sb.from('commander_table_seats')
        .select('table_number, seat_number, status, player_name, away_status, away_since, seated_at')
        .eq('venue_id', venueId)
        .eq('status', 'occupied')
        .in('away_status', ['paused', 'meal_break'])
        .limit(500)),
    ]);

    const gameIds = games.map(g => g?.id).filter(Boolean);
    const seats = gameIds.length > 0
      ? await rowsOf(sb.from('commander_seats')
        .select('id, game_id, seat_number, status, player_id, player_name, away_since, seated_at, session_id')
        .in('game_id', gameIds)
        .in('status', ['away', 'reserved'])
        .limit(500))
      : [];

    const rows = overdueSeatHoldRows({ seats, tableSeats, sessions, games, tables }, now, thresholds);
    return { rows };
  } catch {
    return { unavailable: true };
  }
}

// Unverified tournament seats (status = 'seated', !metadata.verified_at) past
// desk_customization.tablet_ops.unverified_alert_minutes while tournament is running.
async function readUnverifiedTournamentSeats(sb, venueId, now, unverifiedAlertMinutes) {
  try {
    const tournaments = await rowsOf(
      sb.from('commander_tournaments')
        .select('id, venue_id, name, status, actual_start, scheduled_start')
        .eq('venue_id', venueId)
        .eq('status', 'running')
        .limit(50)
    );
    if (tournaments.length === 0) return { rows: [] };
    const tournamentIds = tournaments.map((t) => t.id).filter(Boolean);
    const entries = await rowsOf(
      sb.from('commander_tournament_entries')
        .select('id, tournament_id, player_name, table_number, seat_number, status, registered_at, metadata')
        .in('tournament_id', tournamentIds)
        .eq('status', 'seated')
        .limit(500)
    );
    const rows = unverifiedTournamentSeatRows(
      { tournaments, entries },
      now,
      { unverifiedAlertMinutes }
    );
    return { rows };
  } catch {
    return { unavailable: true };
  }
}

function captureRes() {
  const res = {
    statusCode: 200, body: null, headersSent: false,
    setHeader() { return res; },
    status(code) { res.statusCode = code; return res; },
    json(body) { res.body = body; res.headersSent = true; return res; },
  };
  return res;
}

// Run a route's own GET read after this endpoint's staff check.
async function viaRead(read, staff, query) {
  const res = captureRes();
  await read({ method: 'GET', query, headers: {} }, res, staff);
  if (res.statusCode !== 200 || res.body?.success !== true) throw new Error('Feed Unavailable');
  return res.body.data;
}

// Real-time high-severity shrinkage & anomaly signals (manager / GM / owner / admin only).
async function readAnomalyAlerts(sb, venueId, now) {
  const sinceIso = new Date(now - ANOMALY_WINDOW_MS).toISOString();
  const missingTableCodes = new Set(['42P01', 'PGRST205']);
  const venueNum = Number(venueId);
  const venueInt = Number.isInteger(venueNum) && venueNum > 0 ? venueNum : venueId;
  const paged = (buildQuery, { allowMissingTable = false } = {}) =>
    readAllPages(buildQuery, { maxRows: ANOMALY_MAX_ROWS })
      .then((r) => r.rows)
      .catch((err) => {
        if (allowMissingTable && err && missingTableCodes.has(String(err.code || ''))) return [];
        throw err;
      });
  try {
    const [cashTx, auditLogs, compLogs, timeSessions, promotionAwards, highHands, jackpotLedger] = await Promise.all([
      paged(() => sb
        .from('commander_cash_transactions')
        .select('id, type, amount, player_name, processed_by, voided_by, voided_at, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', sinceIso)),
      paged(() => sb
        .from('commander_audit_logs')
        .select('id, action, action_category, actor_name, staff_id, user_id, target_type, target_id, changes, metadata, status, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', sinceIso)),
      paged(() => sb
        .from('commander_member_comp_log')
        .select('id, member_id, amount, type, authorized_by, processed_by, reason, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', sinceIso)),
      paged(() => sb
        .from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, status, started_at, ended_at, ended_by, total_charge, amount_paid, updated_at')
        .eq('venue_id', venueId)
        .or(`started_at.gte.${sinceIso},ended_at.gte.${sinceIso},updated_at.gte.${sinceIso}`)),
      paged(() => sb
        .from('commander_promotion_awards')
        .select('id, player_id, player_name, award_type, prize_value, status, paid_at, created_at, notes, metadata')
        .eq('venue_id', venueId)
        .or(`created_at.gte.${sinceIso},paid_at.gte.${sinceIso}`), { allowMissingTable: true }),
      paged(() => sb
        .from('commander_high_hands')
        .select('id, player_id, player_name, table_id, table_number, prize_amount, status, updated_at, created_at, notes')
        .eq('venue_id', venueId)
        .or(`created_at.gte.${sinceIso},updated_at.gte.${sinceIso}`), { allowMissingTable: true }),
      paged(() => sb
        .from('commander_jackpot_ledger')
        .select('id, pool_key, entry_type, amount_cents, balance_after_cents, created_by, notes, created_at')
        .eq('venue_id', venueInt)
        .gte('created_at', sinceIso), { allowMissingTable: true }),
    ]);
    const rows = extractHighSeverityAnomalies({
      cashTx,
      auditLogs,
      compLogs,
      timeSessions,
      promotionAwards,
      highHands,
      jackpotLedger,
      now,
    });
    return { rows };
  } catch {
    return { unavailable: true };
  }
}

// Critical missed-heartbeat & audit-chain alerts (manager / GM / owner / admin only).
async function readSystemHeartbeatAlerts(sb, venueId, now) {
  try {
    const numericVenueId = Number(venueId);
    const [cronLogs, anchors] = await Promise.all([
      rowsOf(readMonitoredCronLogs(sb, 100)),
      Number.isInteger(numericVenueId) && numericVenueId > 0
        ? rowsOf(sb
          .from('commander_audit_chain_anchors')
          .select('id, venue_key, anchor_date, head_seq, head_hash, verified, reason, anchored_at')
          .eq('venue_key', numericVenueId)
          .order('anchored_at', { ascending: false })
          .limit(10))
        : Promise.resolve([]),
    ]);
    const evaluated = evaluateCronHeartbeats(cronLogs, now, { anchors });
    const rows = formatMissedHeartbeatAttentionRows(evaluated.alerts);
    return { rows };
  } catch {
    return { unavailable: true };
  }
}

// A day nobody closed and an event nobody finished. Read fresh, not from the settings cache.
async function readUnclosedWork(sb, venueId, now) {
  const [rooms, events] = await Promise.all([
    rowsOf(sb.from('commander_venue_settings')
      .select('room_open, desk_customization').eq('venue_id', venueId).limit(1)),
    rowsOf(sb.from('commander_tournaments')
      .select('id, name, status, settings, actual_start, scheduled_start')
      .eq('venue_id', venueId).in('status', ['running', 'paused', 'final_table']).limit(200)),
  ]);
  return [...roomLeftOpenRows(rooms[0], now), ...eventNeedsResultRows(events, now)];
}

/** The operations alerts a manager sees: unclosed work first, then missed heartbeats. */
async function readSystemAlerts(sb, venueId, now) {
  const [heartbeats, unclosed] = await Promise.all([
    readSystemHeartbeatAlerts(sb, venueId, now),
    readUnclosedWork(sb, venueId, now).catch(() => null),
  ]);
  if (heartbeats.unavailable || unclosed === null) {
    // Never hide the alert that could be read behind the one that could not.
    return unclosed?.length ? { rows: unclosed } : { unavailable: true };
  }
  return { rows: [...unclosed, ...heartbeats.rows] };
}

/**
 * Build the combined answer. deps.reads = { pushString, mustMove } are the
 * route reads (handleGet) of dealers/push-string and games/must-move-status.
 */
export async function buildFloorAttention({ sb, staff, handoff = false, now = Date.now(), reads }) {
  const venueId = staff.venue_id;
  const includeExecutiveAlerts = canViewAnomalyAlerts(staff.role);
  const [tier, settings, deskCustomization, anomalyAlerts, systemAlerts] = await Promise.all([
    readVenueTier(sb, venueId).catch(() => null),
    loadVenueSettings(venueId, sb),
    readVenueDeskCustomization(sb, venueId),
    includeExecutiveAlerts ? readAnomalyAlerts(sb, venueId, now) : Promise.resolve(null),
    includeExecutiveAlerts ? readSystemAlerts(sb, venueId, now) : Promise.resolve(null),
  ]);
  const tcConfig = deskCustomization?.tc_config && typeof deskCustomization.tc_config === 'object'
    ? deskCustomization.tc_config
    : {};
  const floorRolePermissions = sanitizeFloorRoleOverrides(deskCustomization);
  const switches = floorAlertSwitches(settings);
  const thresholds = floorAlertThresholds({ ...settings, ...tcConfig });
  const unverifiedAlertMinutes = resolveUnverifiedAlertMinutes(deskCustomization);
  const feeds = {};
  const canRoleViewTables = canRoleAccessRoute(staff.role, '/commander/tables');
  const canRoleViewCalls = canRoleAccessRoute(staff.role, '/commander/floor-calls');
  const maintenanceSwitchOn = tcConfig.floor_alert_maintenance !== false;
  const unverifiedSwitchOn = tcConfig.floor_alert_unverified_seats !== false
    && deskCustomization?.tablet_ops?.floor_alert_unverified_seats !== false;
  const dismissedMap = handoff ? {} : pruneDismissedFloorAlerts(deskCustomization?.dismissed_floor_alerts, now);
  const executiveExtras = includeExecutiveAlerts
    ? {
      anomaly_alerts: filterDismissedFeed(anomalyAlerts, dismissedMap),
      system_alerts: filterDismissedFeed(systemAlerts, dismissedMap),
    }
    : {};
  if (tier === null) {
    // The plan could not be read: report what the role could see as
    // unavailable rather than guess which feeds the plan opens.
    for (const feed of allowedFloorFeeds(staff.role, 'club')) {
      if (!feed.switch || switches[feed.switch]) feeds[feed.key] = { unavailable: true };
    }
    return {
      feeds,
      ...(canRoleViewTables && maintenanceSwitchOn ? { maintenance_alerts: { unavailable: true } } : {}),
      ...(canRoleViewTables && thresholds.floor_alert_overdue_holds_enabled ? { overdue_hold_alerts: { unavailable: true } } : {}),
      ...(canRoleViewCalls && thresholds.floor_alert_runner_sla_enabled ? { overdue_fill_alerts: { unavailable: true } } : {}),
      ...(canRoleViewTables && unverifiedSwitchOn ? { unverified_tournament_alerts: { unavailable: true } } : {}),
      alert_thresholds: thresholds,
      unverified_alert_minutes: unverifiedAlertMinutes,
      floor_role_permissions: floorRolePermissions,
      ...executiveExtras,
      generated_at: new Date(now).toISOString(),
    };
  }
  let tablesPromise = null;
  const getTables = () => {
    if (!tablesPromise) tablesPromise = readTables(sb, venueId);
    return tablesPromise;
  };
  const load = async (endpoint, params) => {
    switch (endpoint) {
      case 'floor-calls': return readFloorCalls(sb, venueId, params);
      case 'dealers/push-string': return viaRead(reads.pushString, staff, { venue_id: String(venueId) });
      case 'games/must-move-status': return viaRead(reads.mustMove, staff, { venue_id: String(venueId), view: 'attention' });
      case 'displays/status': return { devices: await readPairedTablets(sb, venueId, now), tc_config: tcConfig };
      case 'tables': return { tables: await getTables() };
      case 'floor/clocks': return readClocks(sb, venueId, now, getTables);
      default: throw new Error('Unknown Floor Feed');
    }
  };
  const chosen = allowedFloorFeeds(staff.role, tier).filter(feed => !feed.switch || switches[feed.switch]);
  const includeMaintenanceAlerts = canRoleViewTables && canAccessRoute(tier, '/commander/tables') && maintenanceSwitchOn;
  const includeOverdueHolds = canRoleViewTables && canAccessRoute(tier, '/commander/tables') && thresholds.floor_alert_overdue_holds_enabled;
  const includeOverdueFills = canRoleViewCalls && canAccessRoute(tier, '/commander/floor-calls') && thresholds.floor_alert_runner_sla_enabled;
  const includeUnverifiedTournamentSeats = canRoleViewTables && canAccessRoute(tier, '/commander/tables') && unverifiedSwitchOn;
  const rawFillMap = deskCustomization?.floor_call_fills || deskCustomization?.floor_call_fill_statuses || {};
  const [results, maintenanceAlerts, overdueHoldAlerts, unverifiedTournamentAlerts] = await Promise.all([
    Promise.all(chosen.map(feed => readFloorFeed(feed, load, venueId, handoff, now, switches))),
    includeMaintenanceAlerts
      ? getTables()
        .then(tables => ({ rows: tableMaintenanceRows(tables, now) }))
        .catch(() => ({ unavailable: true }))
      : Promise.resolve(null),
    includeOverdueHolds
      ? readOverdueSeatHolds(sb, venueId, now, thresholds, getTables)
      : Promise.resolve(null),
    includeUnverifiedTournamentSeats
      ? readUnverifiedTournamentSeats(sb, venueId, now, unverifiedAlertMinutes)
      : Promise.resolve(null),
  ]);
  const overdueFillAlerts = includeOverdueFills
    ? { rows: overdueChipFillRows({ fills: rawFillMap }, now, thresholds) }
    : null;
  chosen.forEach((feed, index) => {
    const result = results[index];
    feeds[feed.key] = result.unavailable ? { unavailable: true } : filterDismissedFeed({ rows: result.rows }, dismissedMap);
  });
  return {
    feeds,
    ...(includeMaintenanceAlerts ? { maintenance_alerts: filterDismissedFeed(maintenanceAlerts, dismissedMap) } : {}),
    ...(includeOverdueHolds ? { overdue_hold_alerts: filterDismissedFeed(overdueHoldAlerts, dismissedMap) } : {}),
    ...(includeOverdueFills ? { overdue_fill_alerts: filterDismissedFeed(overdueFillAlerts, dismissedMap) } : {}),
    ...(includeUnverifiedTournamentSeats ? { unverified_tournament_alerts: filterDismissedFeed(unverifiedTournamentAlerts, dismissedMap) } : {}),
    alert_thresholds: thresholds,
    unverified_alert_minutes: unverifiedAlertMinutes,
    floor_role_permissions: floorRolePermissions,
    ...executiveExtras,
    generated_at: new Date(now).toISOString(),
  };
}
