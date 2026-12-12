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
import { readDeviceCredentialVersion, DEVICE_CREDENTIAL_TTL_MS } from './deviceCredential';
import { loadVenueSettings } from './venueSettings';
import {
  allowedFloorFeeds, floorAlertSwitches, maxSessionHours, readFloorFeed, tableMaintenanceRows,
} from './floorAttention';
import { sanitizeFloorRoleOverrides } from './floorPermissions';
import { readAllPages } from './pagedRead';
import {
  canViewAnomalyAlerts,
  extractHighSeverityAnomalies,
  formatMissedHeartbeatAttentionRows,
} from './anomalyAlerts';
import { evaluateCronHeartbeats, MONITORED_CRON_JOBS } from './systemHealthOps';

const ANOMALY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ANOMALY_MAX_ROWS = 5000;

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
async function readPairedTablets(sb, venueId, now) {
  const current = await readDeviceCredentialVersion(sb, venueId);
  if (current.error) throw current.error;
  const rows = await rowsOf(sb.from('commander_table_displays')
    .select('device_id, device_type, last_heartbeat, config')
    .eq('venue_id', venueId)
    .eq('device_type', 'tablet')
    .like('device_id', `paired-${venueId}-table-%-v${current.version}-%`)
    .gte('last_heartbeat', new Date(now - DEVICE_CREDENTIAL_TTL_MS).toISOString())
    .order('last_heartbeat', { ascending: false })
    .limit(1000));
  return rows.filter(d => {
    const issuedAt = Number(String(d.device_id).split('-').at(-1));
    return issuedAt > 0 && now - issuedAt < DEVICE_CREDENTIAL_TTL_MS;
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
  const paged = (buildQuery) => readAllPages(buildQuery, { maxRows: ANOMALY_MAX_ROWS }).then((r) => r.rows);
  try {
    const [cashTx, auditLogs, compLogs, timeSessions] = await Promise.all([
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
        .select('id, amount, type, authorized_by, processed_by, reason, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', sinceIso)),
      paged(() => sb
        .from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, status, started_at, ended_at, ended_by, total_charge, amount_paid, updated_at')
        .eq('venue_id', venueId)
        .or(`started_at.gte.${sinceIso},ended_at.gte.${sinceIso},updated_at.gte.${sinceIso}`)),
    ]);
    const rows = extractHighSeverityAnomalies({ cashTx, auditLogs, compLogs, timeSessions, now });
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
      rowsOf(sb
        .from('cron_execution_log')
        .select('id, job_name, status, started_at, completed_at, duration_ms, error')
        .in('job_name', MONITORED_CRON_JOBS)
        .order('started_at', { ascending: false })
        .limit(100)),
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
    includeExecutiveAlerts ? readSystemHeartbeatAlerts(sb, venueId, now) : Promise.resolve(null),
  ]);
  const tcConfig = deskCustomization?.tc_config && typeof deskCustomization.tc_config === 'object'
    ? deskCustomization.tc_config
    : {};
  const floorRolePermissions = sanitizeFloorRoleOverrides(deskCustomization);
  const switches = floorAlertSwitches(settings);
  const feeds = {};
  const canRoleViewTables = canRoleAccessRoute(staff.role, '/commander/tables');
  const maintenanceSwitchOn = tcConfig.floor_alert_maintenance !== false;
  const executiveExtras = includeExecutiveAlerts
    ? { anomaly_alerts: anomalyAlerts, system_alerts: systemAlerts }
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
  const [results, maintenanceAlerts] = await Promise.all([
    Promise.all(chosen.map(feed => readFloorFeed(feed, load, venueId, handoff, now, switches))),
    includeMaintenanceAlerts
      ? getTables()
        .then(tables => ({ rows: tableMaintenanceRows(tables, now) }))
        .catch(() => ({ unavailable: true }))
      : Promise.resolve(null),
  ]);
  chosen.forEach((feed, index) => {
    const result = results[index];
    feeds[feed.key] = result.unavailable ? { unavailable: true } : { rows: result.rows };
  });
  return {
    feeds,
    ...(includeMaintenanceAlerts ? { maintenance_alerts: maintenanceAlerts } : {}),
    floor_role_permissions: floorRolePermissions,
    ...executiveExtras,
    generated_at: new Date(now).toISOString(),
  };
}
