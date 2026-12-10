/**
 * Dealer Push String API
 * GET  /api/commander/dealers/push-string - Load active table push-string state, on-deck & on-break dealers
 * POST /api/commander/dealers/push-string - Atomically advance the entire dealer rotation string
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { dealerRestScore, pickIncomingDealer } from '../../../src/lib/commander/dealerString';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const DEFAULT_PUSH_INTERVAL_MINUTES = 30;
const MIN_PUSH_INTERVAL_MINUTES = 10;
const MAX_PUSH_INTERVAL_MINUTES = 120;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/push-string');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function clampPushInterval(raw) {
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_PUSH_INTERVAL_MINUTES;
  return Math.min(MAX_PUSH_INTERVAL_MINUTES, Math.max(MIN_PUSH_INTERVAL_MINUTES, parsed));
}

function formatGameLabel(table) {
  const stakes = table?.stakes ? String(table.stakes).trim() : '';
  const gameType = table?.game_type ? String(table.game_type).trim().toUpperCase() : '';
  if (stakes && gameType) return `${stakes} ${gameType}`;
  if (gameType) return gameType;
  if (stakes) return stakes;
  return 'Cash Game';
}

// One rest rule for the server and both displays (src/lib/commander/dealerString).
function buildRestScore(dealer, lastEndedByDealer) {
  return dealerRestScore(dealer, lastEndedByDealer.get(String(dealer.id)));
}

function findRotationForTable(activeRots, table) {
  return activeRots.find((r) => (
    (r.table_id && String(r.table_id) === String(table.id))
    || (r.table_number != null && table.table_number != null && String(r.table_number) === String(table.table_number))
  )) || null;
}

async function loadVenueStringContext(venueId) {
  const sb = getSupabase();
  const [tablesRes, activeRotRes, dealersRes, recentRotRes] = await Promise.all([
    sb
      .from('commander_tables')
      .select('id, table_number, game_type, stakes, status')
      .eq('venue_id', venueId)
      .eq('status', 'in_use')
      .order('table_number', { ascending: true }),
    sb
      .from('commander_dealer_rotations')
      .select('id, dealer_id, dealer_name, table_id, table_number, started_at')
      .eq('venue_id', venueId)
      .is('ended_at', null)
      .order('started_at', { ascending: false }),
    sb
      .from('commander_dealers')
      .select('id, name, employee_id, current_status, break_started_at, is_active, certified_games')
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .order('name', { ascending: true }),
    sb
      .from('commander_dealer_rotations')
      .select('dealer_id, ended_at')
      .eq('venue_id', venueId)
      .not('ended_at', 'is', null)
      .order('ended_at', { ascending: false })
      .limit(200),
  ]);

  if (tablesRes.error) throw tablesRes.error;
  if (activeRotRes.error) throw activeRotRes.error;
  if (dealersRes.error) throw dealersRes.error;
  if (recentRotRes.error) throw recentRotRes.error;

  const tables = (Array.isArray(tablesRes.data) ? tablesRes.data : [])
    .slice()
    .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
  const activeRots = Array.isArray(activeRotRes.data) ? activeRotRes.data : [];
  const dealers = Array.isArray(dealersRes.data) ? dealersRes.data : [];
  const recentRots = Array.isArray(recentRotRes.data) ? recentRotRes.data : [];

  const dealerById = new Map(dealers.map((d) => [String(d.id), d]));
  const lastEndedByDealer = new Map();
  for (const r of recentRots) {
    const key = String(r.dealer_id);
    if (!lastEndedByDealer.has(key) && r.ended_at) {
      const ts = new Date(r.ended_at).getTime();
      if (Number.isFinite(ts)) {
        lastEndedByDealer.set(key, ts);
      }
    }
  }

  return { tables, activeRots, dealers, dealerById, lastEndedByDealer };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      return await handleGet(req, res, staff);
    }

    return await handlePost(req, res, staff);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[PushString API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res, staff) {
  const requestedVenueId = req.query?.venue_id;
  const venueId = requestedVenueId || staff.venue_id;

  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Push String')) return;

  const pushIntervalMinutes = clampPushInterval(req.query?.push_interval_minutes);

  try {
    const { tables, activeRots, dealers, dealerById, lastEndedByDealer } = await loadVenueStringContext(venueId);

    const dealingIds = new Set(activeRots.map((r) => String(r.dealer_id)));

    const stringSlots = tables.map((tbl) => {
      const rot = findRotationForTable(activeRots, tbl);
      const matchedDealer = rot ? dealerById.get(String(rot.dealer_id)) : null;
      return {
        table_id: tbl.id,
        table_number: tbl.table_number,
        game_label: formatGameLabel(tbl),
        dealer_id: rot ? rot.dealer_id : null,
        dealer_name: rot ? (matchedDealer?.name || rot.dealer_name || 'Dealer') : null,
        started_at: rot ? rot.started_at : null,
        rotation_id: rot ? rot.id : null,
      };
    });

    const onDeck = dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status !== 'off_duty' && d.current_status !== 'on_break')
      .sort((a, b) => buildRestScore(a, lastEndedByDealer) - buildRestScore(b, lastEndedByDealer))
      .map((d) => ({
        id: d.id,
        name: d.name,
        employee_id: d.employee_id || null,
        current_status: d.current_status || 'available',
        certified_games: Array.isArray(d.certified_games) ? d.certified_games : [],
      }));

    const onBreak = dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status === 'on_break')
      .sort((a, b) => buildRestScore(a, lastEndedByDealer) - buildRestScore(b, lastEndedByDealer))
      .map((d) => ({
        id: d.id,
        name: d.name,
        employee_id: d.employee_id || null,
        current_status: 'on_break',
        break_started_at: d.break_started_at || null,
        certified_games: Array.isArray(d.certified_games) ? d.certified_games : [],
      }));

    let lastPushAt = null;
    let latestTs = 0;
    const timestampSources = stringSlots.some((s) => s.started_at) ? stringSlots : activeRots;
    for (const item of timestampSources) {
      if (!item?.started_at) continue;
      const ts = new Date(item.started_at).getTime();
      if (Number.isFinite(ts) && ts > latestTs) {
        latestTs = ts;
        lastPushAt = item.started_at;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        string_slots: stringSlots,
        on_deck: onDeck,
        on_break: onBreak,
        push_interval_minutes: pushIntervalMinutes,
        last_push_at: lastPushAt,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[PushString GET Error]', err);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Dealer Push String' },
    });
  }
}

async function handlePost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { action, venue_id, push_interval_minutes } = body;

  if (action !== 'advance') {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be Advance' },
    });
  }

  const venueId = venue_id || staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Push String')) return;
  // 2026-12-10 route audit (CMD-F): advancing the string moves every dealer
  // in the room and stopped at a staff session. The panel is on Dealer
  // Rotation and Dealers, pages for owner, manager, dual rate and floor.
  // A dealer tablet pushes one dealer through /dealers/rotations, unchanged.
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Advancing The Dealer String')) return;

  const pushIntervalMinutes = clampPushInterval(push_interval_minutes);

  try {
    const sb = getSupabase();
    const { tables, activeRots, dealers, dealerById, lastEndedByDealer } = await loadVenueStringContext(venueId);

    if (tables.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_ACTIVE_TABLES', message: 'No Active Tables Found In Rotation String' },
      });
    }

    const dealingAnywhereIds = new Set(activeRots.map((r) => String(r.dealer_id)));

    const currentDealersInString = tables.map((tbl) => {
      const rot = findRotationForTable(activeRots, tbl);
      if (!rot) return null;
      return dealerById.get(String(rot.dealer_id)) || {
        id: rot.dealer_id,
        name: rot.dealer_name || 'Dealer',
      };
    });

    const lastIdx = tables.length - 1;
    const dealerToBreak = currentDealersInString[lastIdx] || null;

    const incomingDealer = pickIncomingDealer({
      dealers,
      dealingIds: dealingAnywhereIds,
      goingToBreakId: dealerToBreak?.id || null,
      lastEnded: lastEndedByDealer,
    });

    const hasAnyDealerInString = currentDealersInString.some(Boolean);
    if (!hasAnyDealerInString && !incomingDealer) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_DEALERS', message: 'No Active Or Available Dealers To Advance' },
      });
    }

    const nowIso = new Date().toISOString();

    const stringTableIds = tables.map((t) => t.id).filter(Boolean);
    const stringTableNumbers = tables
      .map((t) => t.table_number)
      .filter((n) => n !== null && n !== undefined);
    const movingDealerIds = [
      ...currentDealersInString.filter(Boolean).map((d) => d.id),
      ...(incomingDealer ? [incomingDealer.id] : []),
    ];

    const stringTableIdSet = new Set(stringTableIds.map(String));
    const stringTableNumSet = new Set(stringTableNumbers.map(String));
    const movingDealerIdSet = new Set(movingDealerIds.map(String));

    const affectedRotations = activeRots.filter((r) => (
      (r.table_id && stringTableIdSet.has(String(r.table_id)))
      || (r.table_number != null && stringTableNumSet.has(String(r.table_number)))
      || (r.dealer_id && movingDealerIdSet.has(String(r.dealer_id)))
    ));
    const previouslyOpenRotationIds = affectedRotations.map((r) => r.id).filter(Boolean);
    const displacedDealerIds = Array.from(new Set(
      affectedRotations.map((r) => r.dealer_id).filter(Boolean)
    ));

    // Close existing open rotations across string tables & moving dealers
    if (stringTableIds.length > 0) {
      const { error: endTableIdErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('table_id', stringTableIds)
        .is('ended_at', null);
      if (endTableIdErr) throw endTableIdErr;
    }

    if (stringTableNumbers.length > 0) {
      const { error: endTableNumErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('table_number', stringTableNumbers)
        .is('ended_at', null);
      if (endTableNumErr) throw endTableNumErr;
    }

    if (movingDealerIds.length > 0) {
      const { error: endDealerErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('dealer_id', movingDealerIds)
        .is('ended_at', null);
      if (endDealerErr) throw endDealerErr;
    }

    // Build shifted rotations: incomingDealer -> Table 1 (index 0), T_i -> T_{i+1}
    const newRows = [];
    if (incomingDealer) {
      const firstTbl = tables[0];
      newRows.push({
        venue_id: venueId,
        dealer_id: incomingDealer.id,
        dealer_name: incomingDealer.name,
        table_id: firstTbl.id,
        table_number: firstTbl.table_number,
        started_at: nowIso,
      });
    }

    for (let i = 0; i < lastIdx; i += 1) {
      const d = currentDealersInString[i];
      if (!d) continue;
      const nextTbl = tables[i + 1];
      newRows.push({
        venue_id: venueId,
        dealer_id: d.id,
        dealer_name: d.name,
        table_id: nextTbl.id,
        table_number: nextTbl.table_number,
        started_at: nowIso,
      });
    }

    const dealingIds = newRows.map((r) => r.dealer_id);

    if (newRows.length > 0) {
      const { error: insertErr } = await sb
        .from('commander_dealer_rotations')
        .insert(newRows);
      if (insertErr) {
        if (previouslyOpenRotationIds.length > 0) {
          const { error: rollbackErr } = await sb
            .from('commander_dealer_rotations')
            .update({ ended_at: null })
            .eq('venue_id', venueId)
            .in('id', previouslyOpenRotationIds);
          if (rollbackErr) {
            console.warn('[PushString] Rollback warning:', rollbackErr?.message || rollbackErr);
          }
        }
        throw insertErr;
      }

      const { error: dealingStatusErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'dealing', break_started_at: null })
        .eq('venue_id', venueId)
        .in('id', dealingIds);
      if (dealingStatusErr) throw dealingStatusErr;
    }

    if (dealerToBreak) {
      const { error: breakStatusErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'on_break', break_started_at: nowIso })
        .eq('venue_id', venueId)
        .eq('id', dealerToBreak.id);
      if (breakStatusErr) throw breakStatusErr;
    }

    const excludeResetIds = new Set([
      ...dealingIds.map(String),
      ...(dealerToBreak ? [String(dealerToBreak.id)] : []),
    ]);
    const resetAvailableIds = displacedDealerIds.filter((id) => !excludeResetIds.has(String(id)));
    if (resetAvailableIds.length > 0) {
      const { error: resetErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'available', break_started_at: null })
        .eq('venue_id', venueId)
        .in('id', resetAvailableIds);
      if (resetErr) throw resetErr;
    }

    const movedToBreak = dealerToBreak
      ? { id: dealerToBreak.id, name: dealerToBreak.name }
      : null;
    const enteredTable1 = incomingDealer
      ? { id: incomingDealer.id, name: incomingDealer.name, table_number: tables[0].table_number }
      : null;

    // Best-effort activity log entry (never blocks successful rotation response)
    try {
      const summaryParts = [`${newRows.length} Rotated`];
      if (enteredTable1) summaryParts.push(`${enteredTable1.name} To Table ${enteredTable1.table_number}`);
      if (movedToBreak) summaryParts.push(`${movedToBreak.name} To Break`);

      const { error: logErr } = await sb
        .from('commander_activity_log')
        .insert({
          venue_id: venueId,
          event_type: 'dealer_push_string',
          message: `Dealer Push String Advanced (${summaryParts.join(', ')})`,
          detail: `Interval ${pushIntervalMinutes} Min · Tables ${tables.map((t) => `T${t.table_number}`).join(' -> ')}`,
          actor_id: staff.id || null,
          actor_name: staff.display_name || null,
          table_number: tables[0]?.table_number ?? null,
          metadata: {
            rotated_count: newRows.length,
            moved_to_break: movedToBreak,
            entered_table_1: enteredTable1,
            push_interval_minutes: pushIntervalMinutes,
            pushed_at: nowIso,
          },
        });
      if (logErr) {
        console.warn('[PushString] Activity log insert warning:', logErr?.message || logErr);
      }
    } catch (logErr) {
      console.warn('[PushString] Activity log exception:', logErr?.message || logErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        rotated_count: newRows.length,
        moved_to_break: movedToBreak,
        entered_table_1: enteredTable1,
        pushed_at: nowIso,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[PushString POST Error]', err);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Advance Dealer Push String' },
    });
  }
}
