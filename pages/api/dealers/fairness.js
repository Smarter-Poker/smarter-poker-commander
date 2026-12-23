/**
 * Dealer Push-Schedule & Down-Time Fairness Optimizer API
 * GET  /api/commander/dealers/fairness - Compute dealer fairness metrics & recommended push
 * POST /api/commander/dealers/fairness - Preview or apply optimal fair dealer rotation push
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  DEFAULT_BREAK_POLICY,
  computeDealerFairnessMetrics,
  computeOptimalDealerPush,
} from '../../../src/lib/commander/dealerFairness';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { dealersInPool } from '../../../src/lib/commander/dealerPool';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/fairness');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function buildPolicyOverride(input) {
  if (!input || typeof input !== 'object') return DEFAULT_BREAK_POLICY;
  const parseOptional = (val, fallback) => {
    if (val === undefined || val === null || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };
  return {
    maxConsecutiveDowns: parseOptional(
      input.maxConsecutiveDowns ?? input.max_consecutive_downs,
      DEFAULT_BREAK_POLICY.maxConsecutiveDowns
    ),
    maxMinutesWithoutBreak: parseOptional(
      input.maxMinutesWithoutBreak ?? input.max_minutes_without_break,
      DEFAULT_BREAK_POLICY.maxMinutesWithoutBreak
    ),
    minBreakMinutes: parseOptional(
      input.minBreakMinutes ?? input.min_break_minutes,
      DEFAULT_BREAK_POLICY.minBreakMinutes
    ),
    downDurationMinutes: parseOptional(
      input.downDurationMinutes ?? input.down_duration_minutes,
      DEFAULT_BREAK_POLICY.downDurationMinutes
    ),
  };
}

function filterActiveTables(tables, games) {
  const activeGameTableIds = new Set(
    games.map((g) => g?.table_id).filter(Boolean).map(String)
  );
  return tables.filter((t) => {
    if (!t) return false;
    return t.status === 'in_use' || activeGameTableIds.has(String(t.id));
  });
}

async function loadVenueFairnessContext(sb, venueId, todayStartIso) {
  const [dealersRes, rotationsRes, tablesRes, gamesRes] = await Promise.all([
    sb
      .from('commander_dealers')
      .select('id, name, employee_id, skill_level, certified_games, current_status, break_started_at, is_active')
      .eq('venue_id', venueId)
      .neq('is_active', false)
      .order('name', { ascending: true }),
    sb
      .from('commander_dealer_rotations')
      .select('id, dealer_id, dealer_name, table_id, table_number, game_id, rotation_date, started_at, ended_at, duration_minutes, break_after')
      .eq('venue_id', venueId)
      .or(`ended_at.is.null,started_at.gte.${todayStartIso}`)
      .order('started_at', { ascending: true }),
    sb
      .from('commander_tables')
      .select('id, table_number, table_name, table_purpose, game_type, stakes, status, mode, tournament_id')
      .eq('venue_id', venueId)
      .order('table_number', { ascending: true }),
    sb
      .from('commander_games')
      .select('id, table_id, game_type, stakes, status')
      .eq('venue_id', venueId)
      .in('status', ['running', 'waiting']),
  ]);

  if (dealersRes.error) {
    console.error('[dealers/fairness] Dealers query failed:', dealersRes.error.message || dealersRes.error);
    throw dealersRes.error;
  }
  if (rotationsRes.error) {
    console.error('[dealers/fairness] Rotations query failed:', rotationsRes.error.message || rotationsRes.error);
    throw rotationsRes.error;
  }
  if (tablesRes.error) {
    console.error('[dealers/fairness] Tables query failed:', tablesRes.error.message || tablesRes.error);
    throw tablesRes.error;
  }
  if (gamesRes.error) {
    console.error('[dealers/fairness] Games query failed:', gamesRes.error.message || gamesRes.error);
    throw gamesRes.error;
  }

  const dealers = Array.isArray(dealersRes.data) ? dealersRes.data : [];
  const rotations = Array.isArray(rotationsRes.data) ? rotationsRes.data : [];
  const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
  const games = Array.isArray(gamesRes.data) ? gamesRes.data : [];
  const activeTables = filterActiveTables(tables, games);

  return { dealers, rotations, tables, games, activeTables };
}

async function writeFairnessAuditLog(sb, { venueId, staff, businessDate, assignments, breakDealerIds, policy }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || null;

    if (staff?.id) {
      const { data: staffRow, error: staffLookupErr } = await sb
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffLookupErr) {
        console.error('[dealers/fairness] Staff lookup warning:', staffLookupErr.message || staffLookupErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await sb
      .from('commander_audit_logs')
      .insert({
        venue_id: venueId,
        staff_id: staffId,
        user_id: userId,
        actor_type: 'staff',
        actor_name: staff?.display_name || staff?.name || null,
        action: 'dealer_fairness_push_applied',
        action_category: normalizeAuditCategory('dealers'),
        target_type: 'dealer_rotation',
        target_id: String(venueId),
        target_name: `Fairness Push (${businessDate})`,
        status: 'success',
        metadata: {
          category_detail: 'dealers',
          business_date: businessDate,
          applied_count: assignments.length,
          breaks_applied: breakDealerIds.length,
          assignments,
          policy,
        },
      });
    if (auditErr) {
      console.error('[dealers/fairness] Audit log insert error:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.error('[dealers/fairness] Audit log exception:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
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
    console.error('[dealers/fairness] Unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res, staff) {
  const venueId = req.query?.venue_id || staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Fairness')) return;

  try {
    const sb = getSupabase();
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const businessDate = businessDateKey(nowDate, timeZone, rolloverHour);
    const todayStartIso = businessDayStartISO(nowDate, timeZone, rolloverHour);
    const policy = buildPolicyOverride(req.query);

    const { dealers: roster, rotations, tables, games, activeTables } = await loadVenueFairnessContext(
      sb,
      venueId,
      todayStartIso
    );
    const dealers = await dealersInPool(sb, venueId, roster);

    const metrics = computeDealerFairnessMetrics({
      dealers,
      rotations,
      tables,
      games,
      policy,
      nowMs,
    });

    const recommendedPush = computeOptimalDealerPush({
      dealers,
      activeTables,
      rotations,
      games,
      policy,
      nowMs,
    });

    return res.status(200).json({
      success: true,
      data: {
        metrics,
        recommended_push: recommendedPush,
        policy: metrics.policy,
        business_date: businessDate,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[dealers/fairness] GET failed:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Database Error' },
    });
  }
}

async function handlePost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { action, venue_id, assignments: requestedAssignments, breaks_required: requestedBreaks, policy: requestedPolicy } = body;

  // 2026-12-10 route audit (CMD-F): applying a push reassigns dealers across
  // the room and stopped at a staff session. The optimizer is on Dealer
  // Rotation and Dealers, pages for owner, manager, dual rate and floor.
  // The preview writes nothing and is unchanged.
  if (action === 'apply_push' && denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Applying A Dealer Push')) return;
  if (action !== 'preview_push' && action !== 'apply_push') {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be Preview Push Or Apply Push' },
    });
  }

  const venueId = venue_id || staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Fairness')) return;

  try {
    const sb = getSupabase();
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const businessDate = businessDateKey(nowDate, timeZone, rolloverHour);
    const todayStartIso = businessDayStartISO(nowDate, timeZone, rolloverHour);
    const policy = buildPolicyOverride(requestedPolicy);

    const { dealers: roster, rotations, tables, games, activeTables } = await loadVenueFairnessContext(
      sb,
      venueId,
      todayStartIso
    );
    const dealers = await dealersInPool(sb, venueId, roster);

    const metrics = computeDealerFairnessMetrics({
      dealers,
      rotations,
      tables,
      games,
      policy,
      nowMs,
    });

    const recommendedPush = computeOptimalDealerPush({
      dealers,
      activeTables,
      rotations,
      games,
      policy,
      nowMs,
    });

    if (action === 'preview_push') {
      return res.status(200).json({
        success: true,
        data: {
          metrics,
          recommended_push: recommendedPush,
          policy: metrics.policy,
          business_date: businessDate,
        },
      });
    }

    // apply_push: validate assignments and mandatory breaks against live venue records
    // (the whole roster: a supervisor may place any staff member by hand)
    const dealerById = new Map(roster.map((d) => [String(d.id), d]));
    const tableById = new Map(tables.map((t) => [String(t.id), t]));
    const tableByNumber = new Map(tables.map((t) => [String(t.table_number), t]));

    const sourceAssignments = Array.isArray(requestedAssignments) && requestedAssignments.length > 0
      ? requestedAssignments
      : recommendedPush.assignments;

    const seenDealers = new Set();
    const seenTables = new Set();
    const validatedAssignments = [];

    for (const item of sourceAssignments) {
      if (!item || !item.dealer_id) continue;
      const dealer = dealerById.get(String(item.dealer_id));
      if (!dealer) continue;
      const table = (item.table_id != null ? tableById.get(String(item.table_id)) : null)
        || (item.table_number != null ? tableByNumber.get(String(item.table_number)) : null);
      if (!table) continue;

      const dKey = String(dealer.id);
      const tKey = String(table.id);
      if (seenDealers.has(dKey) || seenTables.has(tKey)) continue;
      seenDealers.add(dKey);
      seenTables.add(tKey);

      validatedAssignments.push({
        dealer_id: dealer.id,
        dealer_name: dealer.name,
        table_id: table.id,
        table_number: table.table_number,
        table_tier: item.table_tier || 'standard',
        reason: item.reason || 'Fairness Optimizer Assignment',
      });
    }

    const sourceBreaks = Array.isArray(requestedBreaks)
      ? requestedBreaks
      : recommendedPush.breaks_required;
    const breakDealerIds = [];
    for (const br of sourceBreaks) {
      const bid = typeof br === 'object' ? br?.dealer_id : br;
      if (!bid) continue;
      const bKey = String(bid);
      if (seenDealers.has(bKey)) continue;
      const dealer = dealerById.get(bKey);
      if (!dealer) continue;
      seenDealers.add(bKey);
      breakDealerIds.push(dealer.id);
    }

    if (validatedAssignments.length === 0 && breakDealerIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_ASSIGNMENTS', message: 'No Valid Dealer Assignments To Apply' },
      });
    }

    const activeRotations = rotations.filter((r) => !r.ended_at);
    const affectedDealerIds = [
      ...validatedAssignments.map((a) => a.dealer_id),
      ...breakDealerIds,
    ];
    const affectedTableIds = validatedAssignments.map((a) => a.table_id);
    const affectedTableNumbers = validatedAssignments
      .map((a) => a.table_number)
      .filter((n) => n !== null && n !== undefined);

    const affectedDealerSet = new Set(affectedDealerIds.map(String));
    const affectedTableIdSet = new Set(affectedTableIds.map(String));
    const affectedTableNumSet = new Set(affectedTableNumbers.map(String));

    const previouslyOpenRotationIds = activeRotations
      .filter((r) => (
        (r.dealer_id && affectedDealerSet.has(String(r.dealer_id)))
        || (r.table_id && affectedTableIdSet.has(String(r.table_id)))
        || (r.table_number != null && affectedTableNumSet.has(String(r.table_number)))
      ))
      .map((r) => r.id)
      .filter(Boolean);

    // Close open rotations for affected dealers and destination tables
    if (affectedDealerIds.length > 0) {
      const { error: endDealerErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('dealer_id', affectedDealerIds)
        .is('ended_at', null);
      if (endDealerErr) {
        console.error('[dealers/fairness] End dealer rotations error:', endDealerErr.message || endDealerErr);
        throw endDealerErr;
      }
    }

    if (affectedTableIds.length > 0) {
      const { error: endTableErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('table_id', affectedTableIds)
        .is('ended_at', null);
      if (endTableErr) {
        console.error('[dealers/fairness] End table rotations error:', endTableErr.message || endTableErr);
        throw endTableErr;
      }
    }

    // Older tablets record a down by table number only.
    if (affectedTableNumbers.length > 0) {
      const { error: endNumberErr } = await sb
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', venueId)
        .in('table_number', affectedTableNumbers)
        .is('ended_at', null);
      if (endNumberErr) {
        console.error('[dealers/fairness] End table number rotations error:', endNumberErr.message || endNumberErr);
        throw endNumberErr;
      }
    }

    if (validatedAssignments.length > 0) {
      const newRows = validatedAssignments.map((a) => ({
        venue_id: venueId,
        dealer_id: a.dealer_id,
        dealer_name: a.dealer_name,
        table_id: a.table_id,
        table_number: a.table_number,
        rotation_date: businessDate,
        started_at: nowIso,
      }));

      const { error: insertErr } = await sb
        .from('commander_dealer_rotations')
        .insert(newRows);
      if (insertErr) {
        console.error('[dealers/fairness] Insert fair rotations error:', insertErr.message || insertErr);
        if (previouslyOpenRotationIds.length > 0) {
          const { error: rollbackErr } = await sb
            .from('commander_dealer_rotations')
            .update({ ended_at: null })
            .eq('venue_id', venueId)
            .in('id', previouslyOpenRotationIds);
          if (rollbackErr) {
            console.error('[dealers/fairness] Rollback warning:', rollbackErr.message || rollbackErr);
          }
        }
        throw insertErr;
      }

      // A dealer moved off a table and given no new one goes back in line. Left
      // "dealing" with no table, they were in nobody's list.
      const displacedIds = [...new Set(activeRotations
        .filter((r) => previouslyOpenRotationIds.includes(r.id) && r.dealer_id && !affectedDealerSet.has(String(r.dealer_id)))
        .map((r) => r.dealer_id))];
      if (displacedIds.length > 0) {
        const { error: displacedErr } = await sb
          .from('commander_dealers')
          .update({ current_status: 'available', break_started_at: null })
          .eq('venue_id', venueId)
          .in('id', displacedIds);
        if (displacedErr) {
          console.error('[dealers/fairness] Free displaced dealers error:', displacedErr.message || displacedErr);
        }
      }

      const assignedIds = validatedAssignments.map((a) => a.dealer_id);
      const { error: dealingStatusErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'dealing', break_started_at: null })
        .eq('venue_id', venueId)
        .in('id', assignedIds);
      if (dealingStatusErr) {
        console.error('[dealers/fairness] Update dealing status error:', dealingStatusErr.message || dealingStatusErr);
      }
    }

    if (breakDealerIds.length > 0) {
      const { error: breakStatusErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'on_break', break_started_at: nowIso })
        .eq('venue_id', venueId)
        .in('id', breakDealerIds);
      if (breakStatusErr) {
        console.error('[dealers/fairness] Update break status error:', breakStatusErr.message || breakStatusErr);
      }
    }

    await writeFairnessAuditLog(sb, {
      venueId,
      staff,
      businessDate,
      assignments: validatedAssignments,
      breakDealerIds,
      policy: metrics.policy,
    });
    await broadcastDealerRotationSync({ venueId, reason: 'dealer_fair_push' });

    return res.status(200).json({
      success: true,
      data: {
        applied_count: validatedAssignments.length,
        assignments: validatedAssignments,
        breaks_applied: breakDealerIds.length,
        business_date: businessDate,
        message: `Applied Fair Rotation Across ${validatedAssignments.length} ${validatedAssignments.length === 1 ? 'Table' : 'Tables'}`,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[dealers/fairness] POST failed:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Database Error' },
    });
  }
}
