/**
 * Dealer 30-Minute Push Schedule, String Rotation & Shift Down-Log API
 * GET  /api/commander/dealers/rotation - Generate live 30m push schedule + string rotation + shift down summary
 * POST /api/commander/dealers/rotation - Record a dealer push down in `commander_dealer_rotations`
 *
 * Auth: STAFF (GET via `guardStaff`, POST via `guardWriteStaff` + venue scoping)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { floorTransaction } from '../../../src/lib/commander/floorOperationServer';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  DEFAULT_PUSH_INTERVAL_MINUTES,
  calculateStringRotation,
  generatePushSchedule,
  summarizeShiftDowns,
} from '../../../src/lib/commander/dealerRotation';
import { dealersInPool } from '../../../src/lib/commander/dealerPool';
import { dealerRestScore, isOnTimedBreak } from '../../../src/lib/commander/dealerString';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation } from '../../../src/lib/commander/dealerRotationSync';
import { loadRoomDownMinutes } from './push-string';
import { settleBreakTableBreaks } from '../../../src/lib/commander/dealerBreakTable';

const BREAK_GAP_MS = 10 * 60 * 1000;
const OVERDUE_CONSECUTIVE_DOWNS = 4;
const OVERDUE_MINUTES_SINCE_BREAK = 120;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/rotation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeGameFamily(gameType) {
  const raw = String(gameType || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'nlh' || raw === 'nlhe' || raw.includes('no limit') || raw.includes('hold')) {
    if (raw.includes('limit') && !raw.includes('no limit')) return 'limit';
    return 'nlh';
  }
  if (raw.startsWith('plo') || raw === 'o8' || raw === 'omaha' || raw === 'bigo' || raw.includes('omaha')) {
    return 'plo';
  }
  if (raw.includes('mix') || raw === 'horse' || raw === '8game' || raw === '8-game') return 'mixed';
  if (raw.includes('stud') || raw === 'razz') return 'stud';
  if (raw === 'limit' || raw === 'lhe' || raw === 'flhe') return 'limit';
  return raw;
}

function isDealerCertifiedForGame(dealer, gameType) {
  const family = normalizeGameFamily(gameType);
  if (!family) return true;
  const certs = Array.isArray(dealer?.certified_games) ? dealer.certified_games : [];
  if (certs.length === 0) return true;
  return new Set(certs.map(normalizeGameFamily)).has(family);
}

export function isTournamentPoolTable(table) {
  if (!table || typeof table !== 'object') return false;
  return (
    String(table.mode || '').toLowerCase() === 'tournament'
    || String(table.table_purpose || '').toLowerCase() === 'tournament'
    || table.tournament_id != null
  );
}

/**
 * Pure helper: computes today's dealer break queue and suggests the longest-idle
 * available relief dealer certified for the top break-queue dealer's current game.
 */
export function computeBreakQueueAndRelief({
  dealers = [],
  rotations = [],
  tables = [],
  nowMs = Date.now(),
} = {}) {
  const dealerList = Array.isArray(dealers) ? dealers : [];
  const rotList = Array.isArray(rotations) ? rotations : [];
  const tableList = Array.isArray(tables) ? tables : [];

  const tableById = new Map(tableList.map((t) => [String(t.id), t]));
  const tableByNum = new Map(tableList.map((t) => [String(t.table_number), t]));

  // Group today's rotations by dealer_id
  const rotsByDealer = new Map();
  const activeByDealer = new Map();
  const lastEndedByDealer = new Map();

  for (const r of rotList) {
    if (!r?.dealer_id) continue;
    const did = String(r.dealer_id);
    if (!rotsByDealer.has(did)) rotsByDealer.set(did, []);
    rotsByDealer.get(did).push(r);

    if (!r.ended_at && !activeByDealer.has(did)) {
      activeByDealer.set(did, r);
    }
    if (r.ended_at) {
      const endTs = Date.parse(r.ended_at);
      if (Number.isFinite(endTs) && endTs > (lastEndedByDealer.get(did) || 0)) {
        lastEndedByDealer.set(did, endTs);
      }
    }
  }

  const breakQueue = [];
  for (const dealer of dealerList) {
    if (!dealer || dealer.is_active === false) continue;
    const did = String(dealer.id);
    const activeRot = activeByDealer.get(did) || null;
    const isDealing = Boolean(activeRot) || String(dealer.current_status || '').toLowerCase() === 'dealing';
    if (!isDealing) continue;

    const historyAsc = (rotsByDealer.get(did) || [])
      .slice()
      .sort((a, b) => (Date.parse(a.started_at || '') || 0) - (Date.parse(b.started_at || '') || 0));

    let consecutiveDowns = 0;
    let streakStartMs = null;

    if (historyAsc.length > 0) {
      consecutiveDowns = 1;
      streakStartMs = Date.parse(historyAsc[historyAsc.length - 1].started_at || '') || nowMs;

      for (let i = historyAsc.length - 2; i >= 0; i -= 1) {
        const prev = historyAsc[i];
        const next = historyAsc[i + 1];
        if (prev.break_after === true) break;
        const prevEnd = Date.parse(prev.ended_at || '');
        const nextStart = Date.parse(next.started_at || '');
        if (Number.isFinite(prevEnd) && Number.isFinite(nextStart) && nextStart - prevEnd >= BREAK_GAP_MS) {
          break;
        }
        consecutiveDowns += 1;
        const prevStart = Date.parse(prev.started_at || '');
        if (Number.isFinite(prevStart)) streakStartMs = prevStart;
      }
    } else {
      consecutiveDowns = 1;
      streakStartMs = nowMs;
    }

    const minutesSinceLastBreak = Math.max(0, Math.round((nowMs - (streakStartMs ?? nowMs)) / 60000));
    const matchedTable = activeRot
      ? ((activeRot.table_id ? tableById.get(String(activeRot.table_id)) : null)
        || (activeRot.table_number != null ? tableByNum.get(String(activeRot.table_number)) : null))
      : null;

    breakQueue.push({
      dealer_id: dealer.id,
      dealer_name: dealer.name || activeRot?.dealer_name || 'Dealer',
      consecutive_downs: consecutiveDowns,
      minutes_since_last_break: minutesSinceLastBreak,
      current_table: activeRot?.table_number ?? matchedTable?.table_number ?? null,
      current_table_id: activeRot?.table_id ?? matchedTable?.id ?? null,
      current_game_type: matchedTable?.game_type || null,
      overdue_for_break:
        consecutiveDowns >= OVERDUE_CONSECUTIVE_DOWNS
        || minutesSinceLastBreak >= OVERDUE_MINUTES_SINCE_BREAK,
    });
  }

  breakQueue.sort((a, b) => (
    b.minutes_since_last_break - a.minutes_since_last_break
    || b.consecutive_downs - a.consecutive_downs
    || String(a.dealer_name).localeCompare(String(b.dealer_name))
  ));

  // Suggest longest-idle available dealer certified for the top break-queue dealer's game
  let suggestedRelief = null;
  if (breakQueue.length > 0) {
    const topDealer = breakQueue[0];
    const targetGame = topDealer.current_game_type || '';
    const candidates = dealerList
      .filter((d) => {
        if (!d || d.is_active === false) return false;
        const did = String(d.id);
        if (activeByDealer.has(did)) return false;
        const status = String(d.current_status || 'available').toLowerCase();
        if (status === 'off_duty' || status === 'dealing' || isOnTimedBreak(d)) return false;
        return isDealerCertifiedForGame(d, targetGame);
      })
      .sort((a, b) => {
        // Prefer explicitly available dealers over on_break, then longest rested first
        const aBreak = String(a.current_status || '').toLowerCase() === 'on_break' ? 1 : 0;
        const bBreak = String(b.current_status || '').toLowerCase() === 'on_break' ? 1 : 0;
        if (aBreak !== bBreak) return aBreak - bBreak;
        const scoreA = dealerRestScore(a, lastEndedByDealer.get(String(a.id)));
        const scoreB = dealerRestScore(b, lastEndedByDealer.get(String(b.id)));
        return scoreA - scoreB;
      });

    if (candidates.length > 0) {
      const picked = candidates[0];
      const restScore = dealerRestScore(picked, lastEndedByDealer.get(String(picked.id)));
      const idleMinutes = restScore > 0 ? Math.max(0, Math.round((nowMs - restScore) / 60000)) : null;
      suggestedRelief = {
        dealer_id: picked.id,
        dealer_name: picked.name || 'Dealer',
        current_status: picked.current_status || 'available',
        idle_minutes: idleMinutes,
        certified_games: Array.isArray(picked.certified_games) ? picked.certified_games : [],
        for_dealer_id: topDealer.dealer_id,
        for_dealer_name: topDealer.dealer_name,
        for_table_number: topDealer.current_table,
        for_table_id: topDealer.current_table_id,
      };
    }
  }

  return {
    break_queue: breakQueue,
    suggested_relief_dealer: suggestedRelief,
  };
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId)
      .catch(() => ({ timeZone: 'America/Chicago', rolloverHour: 0 }));
    const now = new Date();
    const todayKey = businessDateKey(now, timeZone, rolloverHour);
    const todayStart = businessDayStartISO(now, timeZone, rolloverHour);

    if (req.method === 'GET') {
      const shiftMinutes = Math.max(30, Math.min(720, Number(req.query?.shift_minutes) || 240));
      const pushInterval = Math.max(15, Math.min(60, Number(req.query?.push_interval_minutes)
        || await loadRoomDownMinutes(supabase, venueId)));
      const includeTournaments = ['1', 'true'].includes(String(req.query?.include_tournaments || '').toLowerCase());

      // Dealers whose break-table break is over come back before the roster is read.
      const timedBreaks = await settleBreakTableBreaks(supabase, venueId);
      const [dealersRes, tablesRes, rotationsRes] = await Promise.all([
        supabase
          .from('commander_dealers')
          .select('id, name, employee_id, certified_games, current_status, break_started_at, is_active')
          .eq('venue_id', venueId)
          .eq('is_active', true)
          .limit(200),
        supabase
          .from('commander_tables')
          .select('id, table_number, table_name, game_type, stakes, status, mode, tournament_id, table_purpose, max_seats')
          .eq('venue_id', venueId)
          .in('status', ['in_use', 'reserved'])
          .order('table_number', { ascending: true })
          .limit(200),
        supabase
          .from('commander_dealer_rotations')
          .select('id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, duration_minutes, hands_dealt, tips_reported, break_after, rotation_date')
          .eq('venue_id', venueId)
          .gte('started_at', todayStart)
          .order('started_at', { ascending: false })
          .limit(500),
      ]);

      if (dealersRes.error || tablesRes.error || rotationsRes.error) {
        console.error(
          '[dealers/rotation] Query failed:',
          dealersRes.error?.message,
          tablesRes.error?.message,
          rotationsRes.error?.message
        );
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dealer Rotation Data' },
        });
      }

      const rawDealers = (await dealersInPool(supabase, venueId, dealersRes.data || []))
        .map((d) => (timedBreaks.has(String(d.id)) ? { ...d, break_ends_at: timedBreaks.get(String(d.id)) } : d));
      const dealers = staff.isTvDevice
        ? rawDealers.map(({ employee_id: _omit, ...rest }) => rest)
        : rawDealers;
      const fetchedTables = tablesRes.data || [];
      const rotations = rotationsRes.data || [];

      const tournamentTables = fetchedTables
        .filter((t) => isTournamentPoolTable(t) && (t.status === 'in_use' || t.status === 'reserved'))
        .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
      const cashTables = fetchedTables
        .filter((t) => t.status === 'in_use' && !isTournamentPoolTable(t))
        .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
      const poolTables = includeTournaments
        ? [...cashTables, ...tournamentTables].sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0))
        : cashTables;

      const currentString = calculateStringRotation({
        dealers,
        tables: poolTables,
        stepOffset: 0,
      });
      const schedule = generatePushSchedule({
        dealers,
        tables: poolTables,
        startIso: now.toISOString(),
        shiftMinutes,
        pushIntervalMinutes: pushInterval,
      });
      const downSummary = summarizeShiftDowns(rotations);
      const { break_queue: breakQueue, suggested_relief_dealer: suggestedReliefDealer } = computeBreakQueueAndRelief({
        dealers,
        rotations,
        tables: [...cashTables, ...tournamentTables],
        nowMs: now.getTime(),
      });

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          rotation_date: todayKey,
          time_zone: timeZone,
          current_string: currentString,
          schedule,
          down_summary: downSummary,
          break_queue: breakQueue,
          suggested_relief_dealer: suggestedReliefDealer,
          cash_tables: cashTables,
          tournament_tables: tournamentTables,
          pool_tables: poolTables,
          include_tournaments: includeTournaments,
        },
      });
    }

    // POST — record a dealer push / rotation down
    // 2026-12-10 route audit (CMD-F): this records a rotation row for any
    // dealer, or for a typed name, from any staff session. The toke pool
    // counts rotation rows as downs. No screen sends this POST (the schedule
    // panel only reads); it now answers the roles /dealers/schedule does.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Recording A Dealer Rotation')) { timer.flush(); return; }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const dealerId = typeof body.dealer_id === 'string' ? body.dealer_id.trim() : null;
    const dealerName = typeof body.dealer_name === 'string' ? body.dealer_name.trim().slice(0, 80) : '';
    const requestedTableId = typeof body.table_id === 'string' && body.table_id.trim() ? body.table_id.trim() : null;
    const rawTableNumber = parseInt(body.table_number, 10);
    const durationMinutes = Math.max(1, Math.min(180, Number(body.duration_minutes) || DEFAULT_PUSH_INTERVAL_MINUTES));

    if ((!dealerId && !dealerName) || (!requestedTableId && (!Number.isInteger(rawTableNumber) || rawTableNumber <= 0))) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Dealer And Valid Table Are Required' },
      });
    }

    let resolvedDealerName = dealerName;
    if (dealerId) {
      // Always verify dealer ownership against the staff member's venue (fail closed) BEFORE any table lookup,
      // even when dealer_name is also supplied in the request body.
      const { data: dRow, error: dErr } = await supabase
        .from('commander_dealers')
        .select('id, name, venue_id')
        .eq('id', dealerId)
        .maybeSingle();
      if (dErr) {
        console.error('[dealers/rotation] Dealer lookup error:', dErr.message || dErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Dealer Record' },
        });
      }
      if (!dRow) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dealer Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, dRow, 'Dealer')) return;
      if (!resolvedDealerName) {
        resolvedDealerName = dRow.name || 'Dealer';
      }
    }

    let resolvedTableRow = null;
    if (requestedTableId) {
      const { data: tblRow, error: tblErr } = await supabase
        .from('commander_tables')
        .select('id, table_number, venue_id')
        .eq('venue_id', venueId)
        .eq('id', requestedTableId)
        .maybeSingle();
      if (tblErr) {
        console.warn('[dealers/rotation] Table lookup warning:', tblErr.message || tblErr);
      } else if (tblRow) {
        resolvedTableRow = tblRow;
      }
    }
    const tableNumber = Number(resolvedTableRow?.table_number) || rawTableNumber;

    // H-08: When explicit table_id is supplied for a live floor push, route through atomic commander_floor_dealer
    // so open rotations, current_table_id, and dealer status stay synchronized!
    if (dealerId && requestedTableId && resolvedTableRow?.id && typeof supabase.rpc === 'function') {
      const requestId = typeof body.request_id === 'string' && body.request_id.trim()
        ? body.request_id.trim()
        : crypto.randomUUID();
      let committed = false;
      let syncedTableNum = tableNumber;
      timer.flush();
      const txRes = await floorTransaction(
        res,
        requestId,
        async (p_key) => {
          const rpcRes = await supabase.rpc('commander_floor_dealer', {
            p_key,
            p_venue: venueId,
            p_change: {
              action: body.action || 'assign',
              dealer_id: dealerId,
              table_id: resolvedTableRow.id,
            },
          });
          if (!rpcRes?.error) {
            committed = true;
            const tNum = rpcRes?.data?.table_number ?? rpcRes?.data?.rotation?.table_number;
            if (Number.isInteger(Number(tNum)) && Number(tNum) > 0) syncedTableNum = Number(tNum);
          }
          return rpcRes;
        },
        201
      );
      if (committed) {
        broadcastTableSync({
          venueId,
          tableNumber: syncedTableNum,
          reason: 'dealer_rotation_recorded',
          event_type: 'dealer_rotation',
        });
        await broadcastTvDealerRotation({ venueId, reason: 'dealer_rotation_recorded' });
      }
      return txRes;
    }

    const nowIso = new Date().toISOString();
    const { data: created, error: insertErr } = await supabase
      .from('commander_dealer_rotations')
      .insert({
        venue_id: venueId,
        dealer_id: dealerId || null,
        dealer_name: resolvedDealerName || 'Dealer',
        table_number: tableNumber,
        started_at: nowIso,
        duration_minutes: durationMinutes,
        break_after: Boolean(body.break_after),
        rotation_date: todayKey,
      })
      .select('id, venue_id, dealer_id, dealer_name, table_number, started_at, duration_minutes, break_after, rotation_date')
      .maybeSingle();

    if (insertErr || !created) {
      console.error('[dealers/rotation] Insert error:', insertErr?.message || insertErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Dealer Rotation' },
      });
    }

    broadcastTableSync({
      venueId,
      tableNumber,
      reason: 'dealer_rotation_recorded',
      event_type: 'dealer_rotation',
    });
    // Wall TVs: the same change, on the channel they listen to. Awaited (2 s cap):
    // a serverless function can stop as soon as its handler returns.
    await broadcastTvDealerRotation({ venueId, reason: 'dealer_rotation_recorded' });

    timer.flush();
    return res.status(201).json({
      success: true,
      data: { rotation: created },
      message: 'Dealer Push Rotation Recorded',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[dealers/rotation] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
