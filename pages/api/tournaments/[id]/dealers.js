/**
 * Tournament Dealer Rotation API
 * GET  /api/commander/tournaments/[id]/dealers
 * POST /api/commander/tournaments/[id]/dealers
 *
 * WHY THIS EXISTS
 * commander_dealer_rotations has always been room-wide: a dealer, a table and
 * a start time. Nothing tied a rotation to a TOURNAMENT, so the TD running an
 * event had no way to see who was down at their tables, how long they had been
 * there, or who was coming in next. The rotation screen at
 * /commander/dealer-rotation is a cash-room view and shows the whole floor.
 *
 * The link is commander_tables: a tournament's tables are the rows with
 * tournament_id set, and a rotation points at a table through table_id. No
 * schema change is needed to scope a rotation to an event.
 *
 * GET returns, per assigned table: the dealer down, how long they have been
 * down, and who pushes in next.
 *
 * POST bodies:
 *   { action: 'push_all' }                       every dealer moves up one table
 *   { action: 'push_table', table_number, dealer_id? }  one table only
 *   Add { force: true } to push while the clock is on break.
 *
 * Auth: STAFF at the tournament's venue.
 */
import { dealerStrings } from '../../../../src/lib/commander/dealerStrings';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { dealersInPool } from '../../../../src/lib/commander/dealerPool';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { computeDealerStringRotationAndTokes } from '../../../../src/lib/commander/tournamentAnalytics';
import { broadcastDealerRotationSync } from '../../../../src/lib/commander/dealerRotationSync';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { pickIncomingDealer } from '../../../../src/lib/commander/dealerString';
import {
  BREAK_TABLE_BREAK_MINUTES,
  isBreakTable,
  sendRelievedDealerToBreak,
  settleBreakTableBreaks,
} from '../../../../src/lib/commander/dealerBreakTable';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dealers');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Default push interval in minutes; venues can override per-tournament via
// settings.dealer_push_interval_minutes (5..120).
const DOWN_TIME_LIMIT_MINUTES = 30;

function resolveDownTimeLimit(tournament) {
  const raw = Number(
    tournament?.settings?.dealer_push_interval_minutes ??
    tournament?.settings?.down_time_limit_minutes
  );
  if (Number.isFinite(raw) && raw >= 5 && raw <= 120) return Math.round(raw);
  return DOWN_TIME_LIMIT_MINUTES;
}

function minutesSince(ts) {
  if (!ts) return null;
  const t = new Date(ts).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 60000));
}

async function resolveTournamentTokePool(supabase, tournament) {
  const explicitPool = Number(tournament?.settings?.dealer_bonus_toke_pool);
  if (Number.isFinite(explicitPool) && explicitPool >= 0) {
    return Math.round((explicitPool + Number.EPSILON) * 100) / 100;
  }
  const defaultBonusCost = Math.max(
    0,
    Number(
      tournament?.settings?.dealer_bonus?.cost
      ?? tournament?.settings?.dealer_bonus?.price
      ?? tournament?.settings?.dealer_bonus?.amount
    ) || 0
  );
  try {
    const { data: bonusRows, error: bonusErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, status, metadata')
      .eq('tournament_id', tournament.id)
      .neq('status', 'cancelled')
      .limit(1000);
    if (bonusErr) {
      console.warn('[tournaments/dealers] dealer bonus toke pool lookup warning:', bonusErr.message || bonusErr);
      return 0;
    }
    const sum = (bonusRows || [])
      .filter((e) => e?.metadata?.dealer_bonus_paid === true)
      .reduce((s, e) => s + Math.max(0, Number(e?.metadata?.dealer_bonus_cost ?? defaultBonusCost) || 0), 0);
    return Math.round((sum + Number.EPSILON) * 100) / 100;
  } catch (err) {
    console.warn('[tournaments/dealers] dealer bonus toke pool lookup skipped:', err?.message || err);
    return 0;
  }
}

function resolveDealerStringRoster(tournament, rotations = []) {
  const saved = tournament?.settings?.dealer_string_roster;
  if (Array.isArray(saved) && saved.length > 0) {
    return saved.filter(Boolean).map((d, idx) => ({
      dealer_id: d.dealer_id || d.id || `dealer-${idx + 1}`,
      dealer_name: d.dealer_name || d.name || `Dealer ${idx + 1}`,
      downs_dealt: Math.max(0, Number(d.downs_dealt ?? d.downs ?? 0) || 0),
      current_table: d.current_table != null ? Number(d.current_table) : null,
    }));
  }
  const seen = new Set();
  const fromRotations = [];
  const ordered = [...(Array.isArray(rotations) ? rotations : [])].sort(
    (a, b) => (Number(a?.table_number) || 0) - (Number(b?.table_number) || 0)
  );
  for (const r of ordered) {
    if (!r) continue;
    const key = String(r.dealer_id || r.dealer_name || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    fromRotations.push({
      dealer_id: r.dealer_id || key,
      dealer_name: r.dealer_name || 'Dealer',
      downs_dealt: 0,
      current_table: r.table_number != null ? Number(r.table_number) : null,
    });
  }
  return fromRotations;
}

/** The tournament's tables, in push order (ascending table number). */
async function fetchTournamentTables(supabase, tournament) {
  const { data, error } = await supabase
    .from('commander_tables')
    .select('id, table_number, table_name, status, mode, features')
    .eq('tournament_id', tournament.id)
    .order('table_number', { ascending: true });

  if (error) {
    console.error('[tournaments/dealers] table read failed', {
      tournamentId: tournament.id, code: error.code, message: error.message, details: error.details,
    });
    return [];
  }
  const ends = tournament.settings?.dealer_string_ends;
  // Keep an explicitly marked short circular rotation intact. Longer
  // unconfigured runs need the same break boundaries as the displays.
  if (!ends?.length && (data || []).length < 6 && data?.some(isBreakTable)) return data;
  if ((data || []).length < 2 && !ends?.length) return data || [];
  const marks = new Set(dealerStrings(data, ends).map(group => group.at(-1)));
  return (data || []).map(t => marks.has(t.table_number)
    ? { ...t, features: { ...t.features, dealer_break_table: true } } : t);
}

/**
 * Live rotations (ended_at IS NULL) sitting on this tournament's tables.
 *
 * Matching is on table_number, NOT table_id. Verified against production
 * 2026-08-20: of 42 open rotations, all 42 carry venue_id + table_number and
 * only 12 carry table_id, because the dealer tablet writes the number and the
 * rotation screen writes the id. Filtering on table_id alone would have found
 * roughly a quarter of the dealers actually down. table_id is still matched as
 * a second key so a row with a number that drifted is not lost.
 */
async function fetchActiveRotations(supabase, venueId, tables) {
  if (!tables || tables.length === 0) return [];

  const { data, error } = await supabase
    .from('commander_dealer_rotations')
    .select('id, dealer_id, dealer_name, table_id, table_number, started_at')
    .eq('venue_id', venueId)
    .is('ended_at', null)
    .order('started_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error('[tournaments/dealers] rotation read failed', {
      code: error.code, message: error.message, details: error.details,
    });
    return [];
  }

  const idSet = new Set(tables.map(t => t.id));
  const numberSet = new Set(tables.map(t => t.table_number));
  // Stamp the resolved table id on each row so every consumer below can key on
  // it whether or not the writer set it.
  const byNumber = new Map(tables.map(t => [t.table_number, t.id]));

  return (data || [])
    .filter(r => (r.table_id && idSet.has(r.table_id)) || (r.table_number != null && numberSet.has(r.table_number)))
    .map(r => ({ ...r, table_id: r.table_id || byNumber.get(r.table_number) || null }));
}

/**
 * End every live rotation on these tables, stamping the down time so the
 * duration is recoverable from the row itself instead of a subtraction nobody
 * can see. Returns the rows that were ended.
 */
/**
 * Rested dealers who can open a table, longest rested first: active, in the
 * dealer pool, not dealing anywhere in the room and not off duty.
 */
async function readRestedDealers(supabase, venueId) {
  try {
    const [rosterRes, openRes] = await Promise.all([
      supabase
        .from('commander_dealers')
        .select('id, name, current_status, break_started_at, is_active')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(500),
      supabase
        .from('commander_dealer_rotations')
        .select('dealer_id')
        .eq('venue_id', venueId)
        .is('ended_at', null)
        .limit(500),
    ]);
    if (rosterRes.error) throw rosterRes.error;
    if (openRes.error) throw openRes.error;
    const timedBreaks = await settleBreakTableBreaks(supabase, venueId);
    const pool = (await dealersInPool(supabase, venueId, rosterRes.data || []))
      .map((d) => (timedBreaks.has(String(d.id)) ? { ...d, break_ends_at: timedBreaks.get(String(d.id)) } : d));
    const dealingIds = new Set((openRes.data || []).map((r) => String(r.dealer_id)));
    const picked = [];
    for (;;) {
      const next = pickIncomingDealer({
        dealers: pool.filter((d) => !picked.some((p) => String(p.id) === String(d.id))),
        dealingIds,
      });
      if (!next) break;
      picked.push(next);
    }
    return picked;
  } catch (err) {
    console.warn('[tournaments/dealers] rested dealer read failed:', err?.message || err);
    return [];
  }
}

async function endRotations(supabase, rotations) {
  const endedAt = new Date().toISOString();
  const results = [];
  for (const r of rotations) {
    const { error } = await supabase
      .from('commander_dealer_rotations')
      .update({
        ended_at: endedAt,
        duration_minutes: minutesSince(r.started_at)
      })
      .eq('id', r.id)
      .is('ended_at', null);
    if (error) {
      console.error('[tournaments/dealers] failed to end rotation', {
        rotation_id: r.id, code: error.code, message: error.message,
      });
    } else {
      results.push(r);
    }
  }
  return results;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (req.method !== 'GET' && denyNonDirector(res, staff)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id: tournamentId } = req.query;

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, tournament)) return;

    if (req.method === 'GET') return getDealers(req, res, tournament);
    if (req.method === 'POST') return pushDealers(req, res, tournament, staff);

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[tournaments/dealers] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

async function getDealers(req, res, tournament) {
  const supabase = getSupabase();
  const tables = await fetchTournamentTables(supabase, tournament);
  const rotations = await fetchActiveRotations(supabase, tournament.venue_id, tables);
  // Dealers whose break-table break is over come back before the roster is read.
  const timedBreaks = await settleBreakTableBreaks(supabase, tournament.venue_id);

  // Whole roster, so the screen can offer who to bring in.
  const { data: roster, error: rosterErr } = await supabase
    .from('commander_dealers')
    .select('id, name, employee_id, skill_level, current_status, break_started_at')
    .eq('venue_id', tournament.venue_id)
    .eq('is_active', true)
    .order('name', { ascending: true });

  if (rosterErr) {
    console.error('[dealers] Roster lookup error:', rosterErr.message || rosterErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dealer Roster.' }
    });
  }

  // One rotation per table: the newest wins if an old one was never ended.
  const byTable = new Map();
  rotations.forEach(r => { if (!byTable.has(r.table_id)) byTable.set(r.table_id, r); });

  // Push order is ascending table number, wrapping at the end. The dealer who
  // pushes INTO table i is the one currently on table i-1.
  const downTimeLimit = resolveDownTimeLimit(tournament);
  const n = tables.length;
  const shaped = tables.map((t, i) => {
    const current = byTable.get(t.id) || null;
    const behind = tables[(i - 1 + n) % n];
    const prev = isBreakTable(behind) ? null : byTable.get(behind.id);
    const down = current ? minutesSince(current.started_at) : null;

    return {
      table_id: t.id,
      table_number: t.table_number,
      table_name: t.table_name || `Table ${t.table_number}`,
      status: t.status || null,
      is_break_table: isBreakTable(t),
      from_relief: isBreakTable(behind),
      current_dealer: current
        ? {
          rotation_id: current.id,
          dealer_id: current.dealer_id,
          dealer_name: current.dealer_name || 'Dealer',
          started_at: current.started_at,
          minutes_down: down,
          over_limit: down != null && down > downTimeLimit
        }
        : null,
      // Null when the table behind is empty too, which is the honest answer:
      // there is nobody to push in and the floor has to fill it.
      next_dealer: (prev && n > 1 && prev.id !== current?.id)
        ? {
          dealer_id: prev.dealer_id,
          dealer_name: prev.dealer_name || 'Dealer',
          from_table_number: prev.table_number
        }
        : null
    };
  });

  const assignedDealerIds = new Set(rotations.map(r => r.dealer_id).filter(Boolean));
  const available = (roster || [])
    .filter(d => !assignedDealerIds.has(d.id) && d.current_status !== 'on_break')
    .map(d => ({ id: d.id, name: d.name, employee_id: d.employee_id, current_status: d.current_status || 'available' }));
  const onBreak = (roster || [])
    .filter(d => !assignedDealerIds.has(d.id) && d.current_status === 'on_break')
    .map(d => ({
      id: d.id, name: d.name, employee_id: d.employee_id,
      minutes_on_break: minutesSince(d.break_started_at),
      ...(timedBreaks.has(String(d.id)) ? { break_ends_at: timedBreaks.get(String(d.id)) } : {})
    }));

  const clockState = (tournament.settings || {}).clock_state || {};
  const dealerBonusTokePool = await resolveTournamentTokePool(supabase, tournament);
  const stringRoster = resolveDealerStringRoster(tournament, rotations);
  const activeStringTables = tables.filter((t) => t && t.status !== 'maintenance');
  const brokenStringTables = tables.filter((t) => t && t.status === 'maintenance').map((t) => t.table_number);
  const dealerStringPlan = computeDealerStringRotationAndTokes({
    dealers: stringRoster,
    activeTables: activeStringTables,
    brokenTables: brokenStringTables,
    tokePool: dealerBonusTokePool,
    rotationMinutes: downTimeLimit,
  });

  return res.status(200).json({
    success: true,
    data: {
      tournament: {
        id: tournament.id,
        venue_id: tournament.venue_id,
        name: tournament.name,
        status: tournament.status,
        on_break: !!clockState.on_break
      },
      down_time_limit_minutes: downTimeLimit,
      break_table_minutes: BREAK_TABLE_BREAK_MINUTES,
      tables: shaped,
      available_dealers: available,
      on_break_dealers: onBreak,
      dealer_bonus_toke_pool: dealerBonusTokePool,
      dealer_string_plan: dealerStringPlan,
      dealer_toke_settlement: tournament.settings?.dealer_toke_settlement || null,
      alerts: {
        on_break: !!clockState.on_break,
        // The whole point of the screen: who has been down too long.
        over_limit: shaped
          .filter(t => t.current_dealer?.over_limit)
          .map(t => ({
            table_number: t.table_number,
            dealer_name: t.current_dealer.dealer_name,
            minutes_down: t.current_dealer.minutes_down
          })),
        unmanned_tables: shaped.filter(t => !t.current_dealer).map(t => t.table_number)
      }
    }
  });
}

async function pushDealers(req, res, tournament, staff) {
  const supabase = getSupabase();
  const action = req.body?.action || 'push_all';
  const force = req.body?.force === true;

  if (!['push_all', 'push_table', 'send_on_break', 'clear_table', 'set_interval', 'advance_dealer_string', 'settle_dealer_tokes'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Dealer Rotation Action.' }
    });
  }

  // Wave 4: Automated Dealer String Rotation & Penny-Exact Down-Weighted Toke Settlement
  if (action === 'advance_dealer_string' || action === 'settle_dealer_tokes') {
    const { data: freshRow, error: freshErr } = await supabase
      .from('commander_tournaments')
      .select('settings')
      .eq('id', tournament.id)
      .maybeSingle();
    if (freshErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Settings.' },
      });
    }
    const latestSettings = (freshRow?.settings && typeof freshRow.settings === 'object' && !Array.isArray(freshRow.settings))
      ? freshRow.settings
      : ((tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings)) ? tournament.settings : {});
    const tables = await fetchTournamentTables(supabase, tournament);
    const rotations = await fetchActiveRotations(supabase, tournament.venue_id, tables);
    const activeStringTables = tables.filter((t) => t && t.status !== 'maintenance');
    const brokenStringTables = tables.filter((t) => t && t.status === 'maintenance').map((t) => t.table_number);
    const computedPool = await resolveTournamentTokePool(supabase, { ...tournament, settings: latestSettings });
    const tokePool = (req.body?.toke_pool !== undefined && req.body?.toke_pool !== null && Number.isFinite(Number(req.body.toke_pool)))
      ? Math.max(0, Number(req.body.toke_pool))
      : computedPool;
    const rawBodyRoster = [
      req.body?.roster,
      req.body?.assignments,
      req.body?.settlement?.rows,
    ].find((arr) => Array.isArray(arr) && arr.length > 0) || null;
    let seedRoster = rawBodyRoster
      ? rawBodyRoster.filter(Boolean).map((d, idx) => ({
          dealer_id: d.dealer_id || d.id || `dealer-${idx + 1}`,
          dealer_name: d.dealer_name || d.name || `Dealer ${idx + 1}`,
          downs_dealt: Math.max(0, Number(d.downs_dealt ?? d.downs ?? 0) || 0),
          current_table: d.current_table != null
            ? Number(d.current_table)
            : (d.assigned_table != null ? Number(d.assigned_table) : null),
        }))
      : resolveDealerStringRoster({ settings: latestSettings }, rotations);
    if (seedRoster.length === 0) {
      const { data: venueDealers, error: vdErr } = await supabase
        .from('commander_dealers')
        .select('id, name, employee_id')
        .eq('venue_id', tournament.venue_id)
        .eq('is_active', true)
        .order('name', { ascending: true })
        .limit(200);
      if (vdErr) {
        console.warn('[tournaments/dealers] venue dealer roster fallback warning:', vdErr.message || vdErr);
      } else if (Array.isArray(venueDealers) && venueDealers.length > 0) {
        const stringPool = await dealersInPool(supabase, tournament.venue_id, venueDealers);
        seedRoster = stringPool.map((d, idx) => ({
          dealer_id: d.id || `dealer-${idx + 1}`,
          dealer_name: d.name || `Dealer ${idx + 1}`,
          downs_dealt: 0,
          current_table: null,
        }));
      }
    }

    if (action === 'advance_dealer_string') {
      if (seedRoster.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'NO_DEALERS_IN_STRING', message: 'No Dealers Are Assigned To The Tournament Dealer String.' },
        });
      }
      const activeSlots = activeStringTables.length > 0
        ? Math.min(activeStringTables.length, seedRoster.length)
        : seedRoster.length;
      const incremented = seedRoster.map((d, idx) => ({
        ...d,
        downs_dealt: idx < activeSlots ? (Number(d.downs_dealt) || 0) + 1 : (Number(d.downs_dealt) || 0),
      }));
      const rotatedRoster = incremented.length > 1
        ? [incremented[incremented.length - 1], ...incremented.slice(0, -1)]
        : incremented;
      const plan = computeDealerStringRotationAndTokes({
        dealers: rotatedRoster,
        activeTables: activeStringTables,
        brokenTables: brokenStringTables,
        tokePool,
        rotationMinutes: resolveDownTimeLimit({ settings: latestSettings }),
      });
      const syncedRoster = rotatedRoster.map((d, idx) => ({
        ...d,
        current_table: plan.stringAssignments[idx]?.assigned_table ?? null,
      }));
      const patched = await applyTournamentSettingsPatch(supabase, {
        tournamentId: tournament.id,
        venueId: tournament.venue_id,
        patch: { dealer_string_roster: syncedRoster },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found.' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Save Dealer String Rotation.' },
        });
      }
      await logAction({ action: 'advance_tournament_dealer_string', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: staff.id,
        targetId: tournament.id,
        targetType: 'commander_tournaments',
        targetName: tournament.name || 'Tournament',
        metadata: { dealer_count: syncedRoster.length, total_downs: plan.totalDowns },
        req,
      });
      return res.status(200).json({
        success: true,
        data: {
          dealer_string_roster: syncedRoster,
          dealer_string_plan: plan,
          message: 'Dealer String Rotation Advanced.',
        },
      });
    }

    // action === 'settle_dealer_tokes'
    const plan = computeDealerStringRotationAndTokes({
      dealers: seedRoster,
      activeTables: activeStringTables,
      brokenTables: brokenStringTables,
      tokePool,
      rotationMinutes: resolveDownTimeLimit({ settings: latestSettings }),
    });
    const settlement = {
      settled_at: new Date().toISOString(),
      settled_by: staff.id || null,
      toke_pool: plan.tokePool,
      total_distributed: plan.totalDistributed,
      total_downs: plan.totalDowns,
      payouts: plan.tokeSettlement,
    };
    const patched = await applyTournamentSettingsPatch(supabase, {
      tournamentId: tournament.id,
      venueId: tournament.venue_id,
      computePatch: (fresh) => ({
        dealer_toke_settlement: settlement,
        ...(seedRoster.length > 0 && !Array.isArray(fresh.dealer_string_roster)
          ? { dealer_string_roster: seedRoster }
          : {}),
      }),
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found.' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Dealer Toke Settlement.' },
      });
    }
    await logAction({ action: 'settle_tournament_dealer_tokes', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournament.id,
      targetType: 'commander_tournaments',
      targetName: tournament.name || 'Tournament',
      metadata: { toke_pool: settlement.toke_pool, total_distributed: settlement.total_distributed, total_downs: settlement.total_downs },
      req,
    });
    return res.status(200).json({
      success: true,
      data: {
        dealer_toke_settlement: settlement,
        payouts: plan.tokeSettlement,
        dealer_string_plan: plan,
        message: 'Dealer Tokes Settled.',
      },
    });
  }

  // P1-21: Configurable down-time push interval (persisted on tournament.settings)
  if (action === 'set_interval') {
    const minutes = parseInt(req.body?.down_time_limit_minutes, 10);
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Push Interval Must Be Between 5 And 120 Minutes.' }
      });
    }
    const patched = await applyTournamentSettingsPatch(supabase, {
      tournamentId: tournament.id,
      venueId: tournament.venue_id,
      patch: { dealer_push_interval_minutes: minutes },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found.' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Push Interval.' }
      });
    }
    return res.status(200).json({
      success: true,
      data: {
        down_time_limit_minutes: minutes,
        message: `Push Interval Updated To ${minutes} Minutes.`
      }
    });
  }

  // P1-21: Send Dealer On Break or Dead Spread (Clear Table)
  if (action === 'send_on_break' || action === 'clear_table') {
    const tableNumber = parseInt(req.body?.table_number, 10);
    // Wave 2: a call without a table answered "Table undefined Is Not Assigned".
    if (!Number.isInteger(tableNumber) || tableNumber < 1) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose The Table Whose Dealer Goes On Break.' }
      });
    }
    const tables = await fetchTournamentTables(supabase, tournament);
    const table = tables.find(t => t.table_number === tableNumber);
    if (!table) {
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: `Table ${req.body?.table_number} Is Not Assigned To This Tournament.` }
      });
    }
    const rotations = await fetchActiveRotations(supabase, tournament.venue_id, [table]);
    const current = rotations.find(r => r.table_id === table.id || r.table_number === table.table_number);
    if (!current) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_DEALER_DOWN', message: `No Dealer Is Currently Down On Table ${table.table_number}.` }
      });
    }
    await endRotations(supabase, [current]);
    if (current.dealer_id) {
      const nextStatus = action === 'send_on_break' ? 'on_break' : 'available';
      const dealerPatch = action === 'send_on_break'
        ? { current_status: nextStatus, break_started_at: new Date().toISOString() }
        : { current_status: nextStatus, break_started_at: null };
      noteWrite(await supabase
        .from('commander_dealers')
        .update(dealerPatch)
        .eq('id', current.dealer_id)
        .eq('venue_id', tournament.venue_id), 'tournaments/[id]/dealers:commander_dealers.update');
    }
    await logAction({ action: `tournament_dealer_${action}`, category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournament.id,
      targetType: 'commander_tournaments',
      targetName: tournament.name || 'Tournament',
      metadata: { table_number: table.table_number, dealer_id: current.dealer_id, dealer_name: current.dealer_name },
      req
    });
    await broadcastDealerRotationSync({ venueId: tournament.venue_id, reason: `tournament_dealer_${action}` });
    return res.status(200).json({
      success: true,
      data: {
        table_number: table.table_number,
        dealer_name: current.dealer_name || 'Dealer',
        message: action === 'send_on_break'
          ? `${current.dealer_name || 'Dealer'} Sent On Break From Table ${table.table_number}.`
          : `Table ${table.table_number} Marked Dead Spread. ${current.dealer_name || 'Dealer'} Is Now Available.`
      }
    });
  }

  // Break gate. Dealers do push on breaks, so this is refusable rather than
  // absolute: the TD gets told, and can send it again with force.
  const clockState = (tournament.settings || {}).clock_state || {};
  if (clockState.on_break && !force) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'ON_BREAK',
        message: 'The Clock Is On Break. Push Again With Force To Rotate During The Break.'
      }
    });
  }

  const tables = await fetchTournamentTables(supabase, tournament);
  if (tables.length === 0) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'NO_TABLES',
        message: 'No Tables Are Assigned To This Tournament Yet.'
      }
    });
  }

  const rotations = await fetchActiveRotations(supabase, tournament.venue_id, tables);
  const byTable = new Map();
  rotations.forEach(r => { if (!byTable.has(r.table_id)) byTable.set(r.table_id, r); });

  const startedAt = new Date().toISOString();
  const inserts = [];
  const moves = [];
  // Dealers relieved at a break table by this push; they go on a timed break
  // once the new rotations are written (src/lib/commander/dealerBreakTable.js).
  const relievedAtBreakTables = [];

  if (action === 'push_table') {
    const tableNumber = parseInt(req.body?.table_number, 10);
    if (!Number.isInteger(tableNumber) || tableNumber < 1) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose The Table To Push A Dealer To.' }
      });
    }
    const table = tables.find(t => t.table_number === tableNumber);
    if (!table) {
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: `Table ${req.body?.table_number} Is Not Assigned To This Tournament.` }
      });
    }

    // Explicit dealer, or the one on the table behind this one.
    let dealerId = (typeof req.body?.dealer_id === 'string' && req.body.dealer_id.trim())
      ? req.body.dealer_id.trim()
      : null;
    let dealerName = null;

    if (!dealerId) {
      const i = tables.findIndex(t => t.id === table.id);
      const behind = tables[(i - 1 + tables.length) % tables.length];
      const prev = isBreakTable(behind) ? null : byTable.get(behind.id);
      if (!prev || prev.table_id === table.id) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'NO_NEXT_DEALER',
            message: 'There Is No Dealer On The Table Behind This One. Choose A Dealer To Bring In.'
          }
        });
      }
      dealerId = prev.dealer_id;
      dealerName = prev.dealer_name;
    }

    const { data: dealer, error: dealerErr } = await supabase
      .from('commander_dealers')
      .select('id, name')
      .eq('id', dealerId)
      .eq('venue_id', tournament.venue_id)
      .eq('is_active', true)
      .maybeSingle();

    if (dealerErr) {
      console.error('[dealers] Dealer lookup error:', dealerErr.message || dealerErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!dealer) {
      return res.status(404).json({
        success: false,
        error: { code: 'DEALER_NOT_FOUND', message: 'That Dealer Was Not Found At This Venue.' }
      });
    }

    // End the rotation on the target table AND every open rotation this dealer
    // holds anywhere in the room, or they end up recorded at two tables at
    // once. The second read is venue-wide on purpose: a dealer pulled off a
    // cash table into the tournament still has that cash rotation open.
    const onTarget = byTable.get(table.id);
    const toEnd = onTarget ? [onTarget] : [];

    const { data: dealerOpen, error: dealerOpenErr } = await supabase
      .from('commander_dealer_rotations')
      .select('id, started_at, table_number')
      .eq('venue_id', tournament.venue_id)
      .eq('dealer_id', dealer.id)
      .is('ended_at', null)
      .limit(50);

    if (dealerOpenErr) {
      console.error('[dealers] Open rotations lookup error:', dealerOpenErr.message || dealerOpenErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    (dealerOpen || []).forEach(r => {
      if (!toEnd.some(x => x.id === r.id)) toEnd.push(r);
    });

    await endRotations(supabase, toEnd);

    inserts.push({
      venue_id: tournament.venue_id,
      dealer_id: dealer.id,
      dealer_name: dealer.name || dealerName || 'Dealer',
      table_id: table.id,
      table_number: table.table_number,
      started_at: startedAt
    });
    const relievesBreakTable = Boolean(onTarget?.dealer_id)
      && String(onTarget.dealer_id) !== String(dealer.id) && isBreakTable(table);
    if (relievesBreakTable) relievedAtBreakTables.push(onTarget);
    moves.push({
      table_number: table.table_number,
      dealer_name: dealer.name || dealerName || 'Dealer',
      replaced: onTarget?.dealer_name || null,
      ...(relievesBreakTable ? { replaced_to_break_minutes: BREAK_TABLE_BREAK_MINUTES } : {})
    });
  } else {
    // push_all: everyone advances one table in ascending table order, and the
    // dealer on the last table wraps to the first. Empty slots stay empty
    // rather than being silently filled, so the floor sees the hole.
    const n = tables.length;
    if (n === 1) {
      // With one table a push has nowhere to go, and re-inserting the same
      // dealer would reset their down time and hide an overdue push.
      return res.status(400).json({
        success: false,
        error: {
          code: 'SINGLE_TABLE',
          message: 'Only One Table Is Assigned. Use Bring A Dealer In To Change Who Is Down.'
        }
      });
    }
    if (rotations.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_DEALERS_DOWN',
          message: 'No Dealers Are Currently On This Tournament\'s Tables. Assign Dealers Before Pushing.'
        }
      });
    }

    // A dealer leaving a break table goes on break instead of to the next
    // table, and a rested dealer opens the next table when there is one.
    const rested = tables.some((t) => isBreakTable(t) && byTable.get(t.id))
      ? await readRestedDealers(supabase, tournament.venue_id)
      : [];

    await endRotations(supabase, rotations);

    tables.forEach((t, i) => {
      const behind = tables[(i - 1 + n) % n];
      const from = byTable.get(behind.id);
      if (!from) return;
      if (isBreakTable(behind)) {
        if (from.dealer_id) relievedAtBreakTables.push(from);
        const fresh = rested.shift();
        // Nobody rested: the table stays open so the floor sees the hole.
        if (!fresh) return;
        inserts.push({
          venue_id: tournament.venue_id,
          dealer_id: fresh.id,
          dealer_name: fresh.name || 'Dealer',
          table_id: t.id,
          table_number: t.table_number,
          started_at: startedAt
        });
        moves.push({
          table_number: t.table_number,
          dealer_name: fresh.name || 'Dealer',
          from_break_or_deck: true,
          sent_to_break: from.dealer_name || 'Dealer'
        });
        return;
      }
      inserts.push({
        venue_id: tournament.venue_id,
        dealer_id: from.dealer_id,
        dealer_name: from.dealer_name || 'Dealer',
        table_id: t.id,
        table_number: t.table_number,
        started_at: startedAt
      });
      moves.push({
        table_number: t.table_number,
        dealer_name: from.dealer_name || 'Dealer',
        from_table_number: from.table_number
      });
    });
  }

  if (inserts.length === 0 && relievedAtBreakTables.length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'NOTHING_TO_PUSH', message: 'There Was Nothing To Push.' }
    });
  }

  const { error: insertErr } = inserts.length > 0
    ? await supabase.from('commander_dealer_rotations').insert(inserts)
    : { error: null };

  if (insertErr) {
    console.error('[tournaments/dealers] rotation insert failed', {
      tournament_id: tournament.id, rows: inserts.length,
      code: insertErr.code, message: insertErr.message, details: insertErr.details,
    });
    return res.status(500).json({
      success: false,
      error: {
        code: 'DB_ERROR',
        message: 'The Old Rotations Were Closed But The New Ones Could Not Be Written. Re-Assign The Dealers On The Rotation Screen.'
      }
    });
  }

  // Clear on_break status & break_started_at for every dealer just pushed onto a table
  // so dealers pulled back from break are never left permanently flagged on_break.
  const pushedDealerIds = [...new Set(inserts.map(r => r.dealer_id).filter(Boolean))];
  if (pushedDealerIds.length > 0) {
    const { error: dealerStatusErr } = await supabase
      .from('commander_dealers')
      .update({ current_status: 'dealing', break_started_at: null })
      .eq('venue_id', tournament.venue_id)
      .in('id', pushedDealerIds);
    if (dealerStatusErr) {
      console.warn('[tournaments/dealers] failed to clear dealer break status:', dealerStatusErr.message);
    }
  }

  const sentToBreak = [];
  for (const relieved of relievedAtBreakTables) {
    const rest = await sendRelievedDealerToBreak(supabase, {
      venueId: tournament.venue_id,
      dealerId: relieved.dealer_id,
      rotationId: relieved.id,
    });
    if (rest.onBreak) {
      sentToBreak.push({
        dealer_id: relieved.dealer_id,
        dealer_name: relieved.dealer_name || 'Dealer',
        from_table_number: relieved.table_number,
        break_minutes: BREAK_TABLE_BREAK_MINUTES,
        break_ends_at: rest.break_ends_at,
      });
    }
  }

  await logAction({ action: 'push_tournament_dealers', category: 'tournament' }, {
    venueId: tournament.venue_id,
    staffId: staff.id,
    targetId: tournament.id,
    targetType: 'commander_tournaments',
    targetName: tournament.name || 'Tournament',
    metadata: { tournament_id: tournament.id, action, forced: force || undefined, moves, sent_to_break: sentToBreak.length ? sentToBreak : undefined },
    req
  });
  await broadcastDealerRotationSync({ venueId: tournament.venue_id, reason: 'tournament_dealer_push' });

  return res.status(200).json({
    success: true,
    data: {
      moves,
      sent_to_break: sentToBreak,
      forced_during_break: (force && clockState.on_break) || undefined,
      message: `${action === 'push_all'
        ? `${moves.length.toLocaleString()} Dealer${moves.length === 1 ? '' : 's'} Pushed One Table.`
        : `${moves[0].dealer_name} Is Now On Table ${moves[0].table_number}.`}${sentToBreak.length > 0
        ? ` ${sentToBreak.map((d) => d.dealer_name).join(', ')} On Break For ${BREAK_TABLE_BREAK_MINUTES} Minutes.`
        : ''}`
    }
  });
}
