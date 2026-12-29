import { randomUUID } from 'node:crypto';
import { floorRejection, floorStepKey, floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
/**
 * Dealer Push String API
 * GET  /api/commander/dealers/push-string - Load active table push-string state, on-deck & on-break dealers
 * POST /api/commander/dealers/push-string - Atomically advance the entire dealer rotation string
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { dealerRestScore, pickIncomingDealer } from '../../../src/lib/commander/dealerString';
import { dealersInPool } from '../../../src/lib/commander/dealerPool';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation, broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  DEALER_DOWN_OPTIONS,
  LATE_PUSH_GRACE_MINUTES,
  dealerDownAlerts,
  normalizeDownMinutes,
} from '../../../src/lib/commander/dealerDownAlerts';
import { BREAK_TABLE_BREAK_MINUTES, isBreakTable, markBreakTableRotation, settleBreakTableBreaks, splitStringAtBreakTables } from '../../../src/lib/commander/dealerBreakTable';
import { evaluateBombPotOnDealerPush, normalizeBombPotConfig } from '../../../src/lib/commander/bombPotCadence';
import { clearVenueSettingsCache } from '../../../src/lib/commander/venueSettings';
import { computeTableActionWeight, buildBalancedPushOrder } from '../../../src/lib/commander/dealerStringEquity';
import { computePrePushPacingState, recalculateBreakReliefString } from '../../../src/lib/commander/dealerBreakRouter';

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

/**
 * The room's down length (desk_customization.dealer_rotation.down_minutes).
 * One value for the whole room: Dealer Rotation, the wall TVs and the table
 * tablets all count the same down. It used to live in each browser's
 * localStorage, so a floor on 20 minutes and a TV on 30 disagreed about who
 * was late. A failed read gives the default; it never fails the string.
 */
export async function loadRoomDownMinutes(sb, venueId) {
  try {
    const { data, error } = await sb
      .from('commander_venue_settings')
      .select('dealer_rotation:desk_customization->dealer_rotation')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) throw error;
    return normalizeDownMinutes(data?.dealer_rotation?.down_minutes);
  } catch (err) {
    console.warn('[PushString] room down length read failed, using default:', err?.message || err);
    return normalizeDownMinutes(null);
  }
}

async function resolveAndAdvanceBombPotTrigger(sb, venueId) {
  try {
    const { data, error } = await sb
      .from('commander_venue_settings')
      .select('bomb_pot_config')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error || !data?.bomb_pot_config) return null;
    const rawBombPot = data.bomb_pot_config && typeof data.bomb_pot_config === 'object' ? data.bomb_pot_config : {};
    const cfg = normalizeBombPotConfig(rawBombPot);
    if (!cfg.enabled) return null;
    const nowMs = Date.now();
    const triggeredAt = new Date(nowMs).toISOString();
    const nextCounter = cfg.push_counter + 1;
    const baseTrigger = evaluateBombPotOnDealerPush({
      bombPotConfig: cfg,
      pushIndex: nextCounter,
      nowMs,
    });
    const trigger = baseTrigger.triggered
      ? { ...baseTrigger, triggered_at: triggeredAt }
      : baseTrigger;
    const nextCfg = {
      ...rawBombPot,
      ...cfg,
      push_counter: nextCounter,
      ...(trigger.triggered && cfg.cadence_mode === 'top_of_hour'
        ? { last_top_of_hour_key: trigger.hour_bucket_key }
        : {}),
      ...(trigger.triggered ? { last_bomb_pot_trigger: trigger } : {}),
    };
    const { error: updErr } = await sb
      .from('commander_venue_settings')
      .update({ bomb_pot_config: nextCfg })
      .eq('venue_id', venueId);
    if (updErr) {
      console.warn('[PushString] bomb_pot_config counter update warning:', updErr?.message || updErr);
    } else {
      clearVenueSettingsCache(venueId);
    }
    return trigger;
  } catch {
    return null;
  }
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
  // Dealers whose break-table break is over come back before the roster is read.
  const timedBreaks = await settleBreakTableBreaks(sb, venueId);
  const [tablesRes, activeRotRes, dealersRes, recentRotRes, downMinutes] = await Promise.all([
    sb
      .from('commander_tables')
      .select('id, table_number, game_type, stakes, status, features')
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
      .select('dealer_id, table_id, table_number, started_at, ended_at')
      .eq('venue_id', venueId)
      .not('ended_at', 'is', null)
      .order('ended_at', { ascending: false })
      .limit(200),
    loadRoomDownMinutes(sb, venueId),
  ]);

  if (tablesRes.error) throw tablesRes.error;
  if (activeRotRes.error) throw activeRotRes.error;
  if (dealersRes.error) throw dealersRes.error;
  if (recentRotRes.error) throw recentRotRes.error;

  const tables = (Array.isArray(tablesRes.data) ? tablesRes.data : [])
    .slice()
    .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
  const activeRots = Array.isArray(activeRotRes.data) ? activeRotRes.data : [];
  const dealers = (await dealersInPool(sb, venueId, Array.isArray(dealersRes.data) ? dealersRes.data : []))
    .map((d) => (timedBreaks.has(String(d.id)) ? { ...d, break_ends_at: timedBreaks.get(String(d.id)) } : d));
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

  return { tables, activeRots, recentRots, dealers, dealerById, lastEndedByDealer, downMinutes, timedBreaks };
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

    const staff = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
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

  try {
    const { tables, activeRots, recentRots, dealers, dealerById, lastEndedByDealer, downMinutes, timedBreaks } = await loadVenueStringContext(venueId);
    // The room's saved down length is the answer. A screen can no longer ask
    // for its own (the old push_interval_minutes query value is ignored).
    const pushIntervalMinutes = clampPushInterval(downMinutes);

    const dealingIds = new Set(activeRots.map((r) => String(r.dealer_id)));
    const isTv = staff?.isTvDevice === true;

    const dealersForEquity = isTv
      ? dealers.map(({ employee_id: _empId, ...safeDealer }) => safeDealer)
      : dealers;
    const equityBalance = buildBalancedPushOrder(
      dealersForEquity,
      [...activeRots, ...(Array.isArray(recentRots) ? recentRots : [])],
      tables
    );

    const stringSlots = tables.map((tbl) => {
      const rot = findRotationForTable(activeRots, tbl);
      const matchedDealer = rot ? dealerById.get(String(rot.dealer_id)) : null;
      return {
        table_id: tbl.id,
        table_number: tbl.table_number,
        game_label: formatGameLabel(tbl),
        action_weight: computeTableActionWeight(tbl),
        is_break_table: isBreakTable(tbl),
        dealer_id: rot ? rot.dealer_id : null,
        dealer_name: rot ? (matchedDealer?.name || rot.dealer_name || 'Dealer') : null,
        started_at: rot ? rot.started_at : null,
        rotation_id: rot ? rot.id : null,
        pacing: computePrePushPacingState(rot ? rot.started_at : null, pushIntervalMinutes),
      };
    });

    const onDeck = dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status !== 'off_duty' && d.current_status !== 'on_break')
      .sort((a, b) => buildRestScore(a, lastEndedByDealer) - buildRestScore(b, lastEndedByDealer))
      .map((d) => ({
        id: d.id,
        name: d.name,
        ...(isTv ? {} : { employee_id: d.employee_id || null }),
        current_status: d.current_status || 'available',
        certified_games: Array.isArray(d.certified_games) ? d.certified_games : [],
      }));

    const onBreak = dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status === 'on_break')
      .sort((a, b) => buildRestScore(a, lastEndedByDealer) - buildRestScore(b, lastEndedByDealer))
      .map((d) => ({
        id: d.id,
        name: d.name,
        ...(isTv ? {} : { employee_id: d.employee_id || null }),
        current_status: 'on_break',
        break_started_at: d.break_started_at || null,
        ...(timedBreaks.has(String(d.id)) ? { break_ends_at: timedBreaks.get(String(d.id)) } : {}),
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
        down_minutes: pushIntervalMinutes,
        down_options: DEALER_DOWN_OPTIONS,
        late_push_grace_minutes: LATE_PUSH_GRACE_MINUTES,
        // Double downs and pushes 10+ minutes late, worked out once here so the
        // staff screen, Needs Attention and the TVs name the same dealers.
        alerts: dealerDownAlerts(stringSlots, Date.now(), pushIntervalMinutes),
        server_now: new Date().toISOString(),
        break_table_minutes: BREAK_TABLE_BREAK_MINUTES,
        last_push_at: lastPushAt,
        equity_balance: equityBalance,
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

  if (
    action !== 'advance' &&
    action !== 'set_down_minutes' &&
    action !== 'balance_equity' &&
    action !== 'apply_balanced_push' &&
    action !== 'break_relief_recalculate'
  ) {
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
  if (action === 'set_down_minutes') {
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Changing The Dealer Down Length')) return;
    return await saveRoomDownMinutes(res, venueId, staff, body.down_minutes ?? push_interval_minutes);
  }
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Advancing The Dealer String')) return;

  if (action === 'break_relief_recalculate') {
    const ctx = await loadVenueStringContext(venueId);
    const dealingIds = new Set(ctx.activeRots.map((r) => String(r.dealer_id)));
    const activeSlots = ctx.tables.map((tbl) => {
      const rot = findRotationForTable(ctx.activeRots, tbl);
      const matchedDealer = rot ? ctx.dealerById.get(String(rot.dealer_id)) : null;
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
    const onDeckDealers = ctx.dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status !== 'off_duty' && d.current_status !== 'on_break')
      .sort((a, b) => buildRestScore(a, ctx.lastEndedByDealer) - buildRestScore(b, ctx.lastEndedByDealer));
    const onBreakDealers = ctx.dealers
      .filter((d) => !dealingIds.has(String(d.id)) && d.current_status === 'on_break')
      .sort((a, b) => buildRestScore(a, ctx.lastEndedByDealer) - buildRestScore(b, ctx.lastEndedByDealer));

    const breakReliefPlan = recalculateBreakReliefString({
      activeSlots,
      onDeckDealers,
      onBreakDealers,
      eventType: body.event_type === 'table_open' ? 'table_open' : 'table_break',
      changedTableId: body.changed_table_id ?? null,
      changedTableNumber: body.changed_table_number ?? null,
      changedGameLabel: body.changed_game_label || 'Cash Game',
      downDurationMin: clampPushInterval(ctx.downMinutes),
    });

    return res.status(200).json({
      success: true,
      data: {
        break_relief_plan: breakReliefPlan,
      },
    });
  }

  if (action === 'balance_equity' || action === 'apply_balanced_push') {
    const ctx = await loadVenueStringContext(venueId);
    const equityPlan = buildBalancedPushOrder(
      ctx.dealers,
      [...ctx.activeRots, ...(Array.isArray(ctx.recentRots) ? ctx.recentRots : [])],
      ctx.tables
    );
    if (body.dry_run === true || action === 'balance_equity') {
      return res.status(200).json({
        success: true,
        data: {
          equity_balance: equityPlan,
          recommended_incoming_dealer: equityPlan.recommendedIncomingDealer,
          recommended_slots: equityPlan.recommendedSlots,
        },
      });
    }
    if (!body.incoming_dealer_id && equityPlan.recommendedIncomingDealer?.id) {
      req.body = {
        ...body,
        incoming_dealer_id: equityPlan.recommendedIncomingDealer.id,
      };
    }
  }

  return await advanceDealerString(req, res, venueId, staff);
}

/**
 * Save the room's down length and tell every tablet and TV at once. Only this
 * one key is written (the desk writer patches a single path under a row lock),
 * so a settings save, a chip fill and this never overwrite each other.
 */
async function saveRoomDownMinutes(res, venueId, staff, raw) {
  const minutes = Number(raw);
  if (!DEALER_DOWN_OPTIONS.includes(minutes)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: `Down Length Must Be ${DEALER_DOWN_OPTIONS.join(', ')} Minutes` },
    });
  }
  const saved = await setDeskKey(getSupabase(), {
    venueId,
    path: ['dealer_rotation', 'down_minutes'],
    value: minutes,
    updatedBy: staff.linked_user_id || staff.user_id || null,
  });
  if (!saved || saved.error || saved.conflict) {
    console.warn('[PushString] down length save failed:', saved?.error?.message || saved?.error || 'conflict');
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Could Not Save The Down Length' },
    });
  }
  await broadcastDealerRotationSync({
    venueId,
    tableNumber: null,
    reason: 'dealer_down_minutes',
    eventType: 'dealer_rotation',
    downMinutes: minutes,
  });
  return res.status(200).json({
    success: true,
    data: { down_minutes: minutes, push_interval_minutes: minutes },
    message: `Down Length Set To ${minutes} Minutes`,
  });
}

const SLOT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validOptionalUuid = (v) => v === null || v === undefined || v === '' || SLOT_UUID_RE.test(String(v));

export async function advanceDealerString(req, res, venueId, staff) {
  const { slots, table_ids, request_id, incoming_dealer_id } = req.body || {};
  if (!validOptionalUuid(incoming_dealer_id)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Incoming Dealer ID' } });
  }
  if (table_ids !== undefined && table_ids !== null && !Array.isArray(table_ids)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'table_ids Must Be An Array' } });
  }
  if (request_id && !isFloorRequestId(request_id)) return invalidRequestId(res);
  // The string's tables are read for every push: break tables decide where the
  // string is cut (src/lib/commander/dealerBreakTable.js).
  const context = await loadVenueStringContext(venueId);
  const { tables, activeRots, dealers, lastEndedByDealer } = context;
  const dealingIds = new Set(activeRots.map((r) => String(r.dealer_id)));
  let plan;
  if (Array.isArray(slots)) {
    const badSlot = slots.some((s) => !s || typeof s !== 'object'
      || !SLOT_UUID_RE.test(String(s.table_id || ''))
      || !validOptionalUuid(s.rotation_id)
      || !validOptionalUuid(s.dealer_id));
    if (badSlot) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Rotation Slot Data' } });
    }
    plan = { slots, incoming_id: incoming_dealer_id || null, all_tables: !table_ids };
  } else {
    // Older tablets do not send the preview. Validate their current positions in the same transaction.
    const ordered = table_ids ? table_ids.map(id => tables.find(t => t.id === id)) : tables;
    if (ordered.some(t => !t)) return res.status(409).json({ success: false, error: { code: 'ROTATION_TABLES_CHANGED', message: 'The Rotation Tables Changed.' } });
    const slotsNow = ordered.map(t => {
      const r = findRotationForTable(activeRots, t);
      return { table_id: t.id, rotation_id: r?.id || null, dealer_id: r?.dealer_id || null };
    });
    const incoming = pickIncomingDealer({ dealers, dealingIds,
      goingToBreakId: slotsNow.at(-1)?.dealer_id, lastEnded: lastEndedByDealer });
    plan = { slots: slotsNow, incoming_id: incoming_dealer_id || incoming?.id || null, all_tables: !table_ids };
  }
  plan.actor = staff.id || null;

  const breakTableIds = new Set(tables.filter(isBreakTable).map((t) => String(t.id)));
  const endsAtBreakTable = (part) => breakTableIds.has(String(part.at(-1)?.table_id));
  const parts = splitStringAtBreakTables(plan.slots, (slot) => breakTableIds.has(String(slot.table_id)));
  const successStatus = table_ids ? 201 : 200;
  // Tablets, then the wall TVs on the channel they listen to. Awaited (2 s cap):
  // a serverless function can stop as soon as its handler returns.
  const announce = async () => {
    broadcastTableSync({
      venueId,
      tableNumber: null,
      reason: 'dealer_push_string',
      event_type: 'dealer_push_string',
    });
    await broadcastTvDealerRotation({ venueId, reason: 'dealer_push_string' });
  };

  // No break table before the end of the string: one push, as it always was.
  if (parts.length <= 1) {
    let committed = false;
    const result = await floorTransaction(
      res,
      request_id,
      async (p_key) => {
        const rpcRes = await getSupabase().rpc('commander_floor_push', { p_key, p_venue: venueId, p_plan: plan });
        if (!rpcRes?.error) committed = true;
        return rpcRes;
      },
      successStatus,
      async (data) => {
        const bombPotTrigger = await resolveAndAdvanceBombPotTrigger(getSupabase(), venueId);
        if (bombPotTrigger && data && typeof data === 'object') {
          data.bomb_pot_trigger = bombPotTrigger;
        }
        // The last table is a break table: the dealer leaving it is on a timed break.
        const last = plan.slots.at(-1);
        const leavingId = data?.moved_to_break?.id;
        if (!leavingId || !last?.rotation_id || !endsAtBreakTable(plan.slots)) return;
        const breakEndsAt = await markBreakTableRotation(getSupabase(), { venueId, dealerId: leavingId, rotationId: last.rotation_id });
        if (breakEndsAt && data.moved_to_break) {
          data.moved_to_break = { ...data.moved_to_break, break_ends_at: breakEndsAt, break_minutes: BREAK_TABLE_BREAK_MINUTES };
          data.to_break = data.moved_to_break;
        }
      }
    );
    if (committed) await announce();
    return result;
  }

  // A break table in the middle cuts the string. Each part is its own push:
  // the dealer leaving its break table goes on break and a rested dealer opens
  // the next part. Every part has its own receipt, so a retry of the same
  // request answers finished parts from their receipts and runs only the rest.
  const sb = getSupabase();
  const key = request_id || randomUUID();
  const leavingIds = new Set(parts.map((part) => part.at(-1)?.dealer_id).filter(Boolean).map(String));
  const broughtIn = new Set(plan.incoming_id ? [String(plan.incoming_id)] : []);
  const answers = [];
  let anyCommitted = false;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const stepKey = floorStepKey(key, `string-part-${i}`);
    const { data: receipt, error: receiptErr } = await sb
      .from('commander_floor_operation_receipts')
      .select('result')
      .eq('venue_id', venueId)
      .eq('request_id', stepKey)
      .maybeSingle();
    if (receiptErr) throw receiptErr;
    let answer = receipt?.result || null;
    if (!answer) {
      // The parts are pushed separately, so the whole-room check that one push
      // makes in the database is made here before the first part is written.
      if (i === 0 && plan.all_tables && plan.slots.length !== tables.length) {
        return res.status(409).json({ success: false, error: { code: 'ROTATION_TABLES_CHANGED', message: 'The Active Tables Changed. Review The Rotation Again.' } });
      }
      let incomingId = plan.incoming_id;
      if (i > 0) {
        const rested = pickIncomingDealer({
          dealers: dealers.filter((d) => !broughtIn.has(String(d.id)) && !leavingIds.has(String(d.id))),
          dealingIds,
          lastEnded: lastEndedByDealer,
        });
        incomingId = rested?.id || null;
      }
      if (!incomingId && part.every((slot) => !slot.dealer_id)) {
        // Nobody seated on this stretch and nobody rested to open it: nothing to move.
        answers.push({ rotated_count: 0, moves: [] });
        continue;
      }
      if (incomingId) broughtIn.add(String(incomingId));
      const partPlan = { slots: part, incoming_id: incomingId || null, all_tables: false, actor: plan.actor };
      const rpcRes = await sb.rpc('commander_floor_push', { p_key: stepKey, p_venue: venueId, p_plan: partPlan });
      if (rpcRes?.error) {
        if (anyCommitted) await announce();
        const rejected = floorRejection(rpcRes.error);
        if (!rejected) throw rpcRes.error;
        return res.status(rejected.status).json({ success: false, error: rejected.error });
      }
      answer = rpcRes.data || {};
      anyCommitted = true;
    }
    const last = part.at(-1);
    const leavingId = answer?.moved_to_break?.id;
    if (leavingId && last?.rotation_id && endsAtBreakTable(part)) {
      const breakEndsAt = await markBreakTableRotation(sb, { venueId, dealerId: leavingId, rotationId: last.rotation_id });
      if (breakEndsAt) {
        answer = { ...answer, moved_to_break: { ...answer.moved_to_break, break_ends_at: breakEndsAt, break_minutes: BREAK_TABLE_BREAK_MINUTES } };
      }
    }
    answers.push(answer);
  }
  const bombPotTrigger = anyCommitted ? await resolveAndAdvanceBombPotTrigger(sb, venueId) : null;
  if (anyCommitted) await announce();
  const toBreak = answers.map((a) => a?.moved_to_break).filter(Boolean);
  const first = answers[0] || {};
  return res.status(successStatus).json({
    success: true,
    data: {
      rotated_count: answers.reduce((sum, a) => sum + (Number(a?.rotated_count) || 0), 0),
      entered_table_1: first.entered_table_1 || null,
      incoming_dealer: first.incoming_dealer || null,
      pushed_at: first.pushed_at || null,
      moves: answers.flatMap((a) => (Array.isArray(a?.moves) ? a.moves : [])),
      moved_to_break: toBreak.at(-1) || null,
      to_break: toBreak.at(-1) || null,
      to_break_all: toBreak,
      string_parts: parts.length,
      ...(bombPotTrigger ? { bomb_pot_trigger: bombPotTrigger } : {}),
      message: 'Dealer Push String Advanced',
    },
  });
}

// The combined Needs Attention read (pages/api/floor/attention.js) reuses this
// read after its own staff check, so both answers come from one place.
export { handleGet as readPushStringForStaff };
