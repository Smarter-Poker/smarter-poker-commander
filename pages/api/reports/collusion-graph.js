// @ts-check
/**
 * Co-Seating Collusion & Bum-Hunt Graph Analytics API (P2-13 & P2-14)
 * GET /api/commander/reports/collusion-graph?venue_id=X&days=30
 *
 * Analyzes co-seated table intervals and synchronized departures / table-change
 * requests across `commander_table_sessions`, `commander_player_sessions`,
 * `commander_seats`, and `commander_waitlist` (`notes` table-change requests)
 * over a configurable 7..90 day window.
 *
 * Flags statistically abnormal pairs:
 *   - `shared_sessions >= 4` AND `jaccard_overlap >= 0.65`, OR
 *   - Synchronized table-change / session departure within `<= 5 minutes` (`>= 2` times with `>= 2` shared sessions)
 * Attaches HTTPS `T - 30s` NVR clip jump links (`buildNvrClipJumpUrl`) when `nvr_camera_map` is configured.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildNvrClipJumpUrl } from '../../../src/lib/commander/nvrDeepLink';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/collusion-graph');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MIN_OVERLAP_MS = 5 * 60_000;
const SYNC_DEPARTURE_WINDOW_MS = 5 * 60_000;

function patronKeyOf(row) {
  if (row?.member_id) return `member:${row.member_id}`;
  if (row?.player_id) return `player:${row.player_id}`;
  const cleanName = String(row?.player_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return cleanName ? `name:${cleanName}` : null;
}

function normalizeIntervals(rows = [], nowMs = Date.now()) {
  const intervals = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const key = patronKeyOf(r);
    if (!key) continue;
    const startMs = Date.parse(String(r.started_at || r.check_in_at || r.seated_at || r.created_at || ''));
    if (!Number.isFinite(startMs)) continue;
    const rawEndMs = r.ended_at || r.check_out_at
      ? Date.parse(String(r.ended_at || r.check_out_at))
      : nowMs;
    const endMs = Number.isFinite(rawEndMs) && rawEndMs > startMs ? rawEndMs : Math.max(startMs + 15 * 60_000, nowMs);
    const hasDeparture = Boolean(r.ended_at || r.check_out_at);
    const tableNum = r.table_number !== null && r.table_number !== undefined && r.table_number !== ''
      ? Number(r.table_number)
      : null;

    intervals.push({
      id: r.id || `${key}:${startMs}`,
      patronKey: key,
      playerName: String(r.player_name || 'Unknown Patron').trim() || 'Unknown Patron',
      memberId: r.member_id || null,
      playerId: r.player_id || null,
      tableNumber: Number.isInteger(tableNum) && tableNum > 0 ? tableNum : null,
      startMs,
      endMs,
      hasDeparture,
    });
  }
  return intervals;
}

/**
 * Pure co-seating collusion & bum-hunt pair graph analyzer.
 */
export function analyzeCoSeatingCollusionGraph({
  tableSessions = [],
  playerSessions = [],
  tableChanges = [],
  nvrCameraMap = {},
  minSharedSessions = 4,
  minJaccardOverlap = 0.65,
  syncWindowMs = SYNC_DEPARTURE_WINDOW_MS,
  nowMs = Date.now(),
} = {}) {
  const combined = normalizeIntervals([...tableSessions, ...playerSessions], nowMs);
  const byPatron = new Map();

  for (const iv of combined) {
    if (!byPatron.has(iv.patronKey)) {
      byPatron.set(iv.patronKey, {
        patronKey: iv.patronKey,
        playerName: iv.playerName,
        memberId: iv.memberId,
        playerId: iv.playerId,
        intervals: [],
      });
    }
    byPatron.get(iv.patronKey).intervals.push(iv);
  }

  // Index table-change request timestamps per patron
  const changeTimesByPatron = new Map();
  for (const tc of Array.isArray(tableChanges) ? tableChanges : []) {
    const key = patronKeyOf(tc);
    const ts = Date.parse(String(tc?.created_at || tc?.requested_at || ''));
    if (!key || !Number.isFinite(ts)) continue;
    if (!changeTimesByPatron.has(key)) changeTimesByPatron.set(key, []);
    changeTimesByPatron.get(key).push({
      ts,
      tableNumber: tc.from_table_number ?? tc.table_number ?? null,
    });
  }

  const patrons = [...byPatron.values()];
  const flaggedPairs = [];

  for (let i = 0; i < patrons.length; i += 1) {
    for (let j = i + 1; j < patrons.length; j += 1) {
      const a = patrons[i];
      const b = patrons[j];

      let sharedSessions = 0;
      let sharedOverlapMs = 0;
      let syncDepartures = 0;
      let latestEventMs = 0;
      let latestTableNumber = null;
      const matchedA = new Set();
      const matchedB = new Set();

      for (const ia of a.intervals) {
        for (const ib of b.intervals) {
          // If both sessions carry explicit table numbers, require matching table_number
          if (ia.tableNumber !== null && ib.tableNumber !== null && ia.tableNumber !== ib.tableNumber) {
            continue;
          }
          const overlapStart = Math.max(ia.startMs, ib.startMs);
          const overlapEnd = Math.min(ia.endMs, ib.endMs);
          const overlap = overlapEnd - overlapStart;
          if (overlap < MIN_OVERLAP_MS) continue;

          if (!matchedA.has(ia.id) || !matchedB.has(ib.id)) {
            sharedSessions += 1;
            matchedA.add(ia.id);
            matchedB.add(ib.id);
          }
          sharedOverlapMs += overlap;

          if (ia.hasDeparture && ib.hasDeparture && Math.abs(ia.endMs - ib.endMs) <= syncWindowMs) {
            syncDepartures += 1;
          }
          if (overlapEnd > latestEventMs) {
            latestEventMs = overlapEnd;
            latestTableNumber = ia.tableNumber ?? ib.tableNumber ?? latestTableNumber;
          }
        }
      }

      // Also check synchronized explicit table-change requests within <= 5 minutes
      const changesA = changeTimesByPatron.get(a.patronKey) || [];
      const changesB = changeTimesByPatron.get(b.patronKey) || [];
      let syncTableChanges = 0;
      for (const ca of changesA) {
        for (const cb of changesB) {
          if (Math.abs(ca.ts - cb.ts) <= syncWindowMs) {
            syncTableChanges += 1;
            if (Math.max(ca.ts, cb.ts) > latestEventMs) {
              latestEventMs = Math.max(ca.ts, cb.ts);
              latestTableNumber = ca.tableNumber ?? cb.tableNumber ?? latestTableNumber;
            }
          }
        }
      }

      const unionCount = a.intervals.length + b.intervals.length - sharedSessions;
      const jaccard = unionCount > 0 ? Math.min(1, Math.round((sharedSessions / unionCount) * 1000) / 1000) : 0;
      const syncEventsTotal = syncDepartures + syncTableChanges;

      const highOverlapTrigger = sharedSessions >= minSharedSessions && jaccard >= minJaccardOverlap;
      const syncBumHuntTrigger = (sharedSessions >= 2 && syncEventsTotal >= 2) || syncTableChanges >= 2;

      if (!highOverlapTrigger && !syncBumHuntTrigger) continue;

      const eventIso = new Date(latestEventMs || nowMs).toISOString();
      const clipJumpUrl = buildNvrClipJumpUrl(nvrCameraMap, {
        tableNumber: latestTableNumber,
        eventUtc: eventIso,
        preRollSeconds: 30,
      });

      const flags = [];
      if (highOverlapTrigger) flags.push('abnormal_coseating_jaccard');
      if (syncDepartures >= 2) flags.push('synchronized_departure_5m');
      if (syncTableChanges >= 1) flags.push('synchronized_table_change_5m');

      flaggedPairs.push({
        pair_key: `${a.patronKey}::${b.patronKey}`,
        player_a: {
          key: a.patronKey,
          name: a.playerName,
          member_id: a.memberId,
          player_id: a.playerId,
          total_sessions: a.intervals.length,
        },
        player_b: {
          key: b.patronKey,
          name: b.playerName,
          member_id: b.memberId,
          player_id: b.playerId,
          total_sessions: b.intervals.length,
        },
        shared_sessions: sharedSessions,
        shared_hours: Math.round((sharedOverlapMs / 3_600_000) * 100) / 100,
        jaccard_overlap: jaccard,
        synchronized_departures: syncDepartures,
        synchronized_table_changes: syncTableChanges,
        latest_table_number: latestTableNumber,
        latest_event_utc: eventIso,
        nvr_clip_url: clipJumpUrl,
        risk_level: highOverlapTrigger && syncEventsTotal >= 2 ? 'critical' : 'high',
        flags,
      });
    }
  }

  flaggedPairs.sort((x, y) => (
    y.jaccard_overlap - x.jaccard_overlap
    || y.shared_sessions - x.shared_sessions
    || (y.synchronized_departures + y.synchronized_table_changes) - (x.synchronized_departures + x.synchronized_table_changes)
  ));

  return {
    patrons_analyzed: patrons.length,
    sessions_analyzed: combined.length,
    flagged_pairs_count: flaggedPairs.length,
    flagged_pairs: flaggedPairs,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Collusion Graph Report')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Collusion Graph Report')) return;

    const rawDays = parseInt(String(req.query?.days ?? ''), 10);
    const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(7, rawDays)) : 30;
    const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString();

    const supabase = getSupabase();
    const [tableSessPages, playerSessPages, wlChangesPages, settingsRes] = await Promise.all([
      readAllPages(() =>
        supabase
          .from('commander_table_sessions')
          .select('id, venue_id, member_id, player_name, table_number, seat_number, started_at, ended_at, status')
          .eq('venue_id', venueId)
          .gte('started_at', sinceIso)
      ),
      readAllPages(() =>
        supabase
          .from('commander_player_sessions')
          .select('id, venue_id, player_id, player_name, check_in_at, check_out_at, total_time_minutes')
          .eq('venue_id', venueId)
          .gte('check_in_at', sinceIso)
      ),
      readAllPages(() =>
        supabase
          .from('commander_waitlist')
          .select('id, venue_id, player_id, player_name, signup_method, notes, created_at, seated_at')
          .eq('venue_id', venueId)
          .ilike('notes', '%table%change%')
          .gte('created_at', sinceIso)
      ),
      supabase
        .from('commander_venue_settings')
        .select('nvr_camera_map, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (settingsRes.error) throw settingsRes.error;

    const tcQueue = Array.isArray(settingsRes.data?.desk_customization?.tc_config?.table_changes)
      ? settingsRes.data.desk_customization.tc_config.table_changes
      : [];
    const nvrCameraMap = settingsRes.data?.nvr_camera_map || {};

    const analysis = analyzeCoSeatingCollusionGraph({
      tableSessions: tableSessPages.rows || [],
      playerSessions: playerSessPages.rows || [],
      tableChanges: [...(wlChangesPages.rows || []), ...tcQueue],
      nvrCameraMap,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        window_days: days,
        since_utc: sinceIso,
        nvr_configured: Boolean(nvrCameraMap?.base_url),
        ...analysis,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[reports/collusion-graph] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Compute Co-Seating Collusion Graph' },
      });
    }
  }
}
