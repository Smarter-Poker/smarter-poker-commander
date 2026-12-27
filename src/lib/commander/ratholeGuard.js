/**
 * Automated House Rathole Timer Enforcement & Cashier Denomination Street-Float Guard
 * (P2-12 & P2-09).
 *
 * Centralizes cashier buy-in / cash-out rathole lock checks and physical chip
 * denomination street-float verification so `pages/api/cashier.js` stays concise
 * and below the cashier file-size ceiling.
 */
import { refuseWithoutDualCustody } from './dualCustody';
import { buildNvrClipJumpUrl, resolveNvrCameraTarget } from './nvrDeepLink';

export const STANDARD_CHIP_DENOMINATIONS_CENTS = Object.freeze([
  100,    // $1
  500,    // $5
  2500,   // $25
  10000,  // $100
  50000,  // $500
  100000, // $1,000
  500000, // $5,000
]);

export function normalizeChipDenominations(rawList) {
  if (!Array.isArray(rawList)) return [];
  const byDenom = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rawCents = item.denomination_cents !== undefined
      ? Number(item.denomination_cents)
      : (item.denomination_dollars !== undefined
        ? Math.round(Number(item.denomination_dollars) * 100)
        : (item.denomination !== undefined ? Math.round(Number(item.denomination) * 100) : NaN));
    const count = Math.trunc(Number(item.count ?? item.qty ?? 0));
    if (!Number.isInteger(rawCents) || rawCents <= 0 || !Number.isInteger(count) || count <= 0) {
      continue;
    }
    byDenom.set(rawCents, (byDenom.get(rawCents) || 0) + count);
  }
  return [...byDenom.entries()]
    .map(([denomination_cents, count]) => ({ denomination_cents, count }))
    .sort((a, b) => a.denomination_cents - b.denomination_cents);
}

function normalizeGameKey(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
}

function normalizeStakesKey(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
}

function hasDualCustodyPinOrOverride(req) {
  if (!req) return false;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const headers = req.headers || {};
  return Boolean(
    body.dual_custody_pin
    || body.second_manager_pin
    || body.approver_pin
    || body.manager_pin
    || body.second_staff_session
    || body.approver_session
    || headers['x-approver-pin']
    || headers['x-manager-pin']
    || headers['x-second-staff-session']
    || headers['x-approver-session']
  );
}

async function resolveSessionOrTableGameContext(supabase, {
  venueId,
  gameType = null,
  stakes = null,
  tableNumber = null,
  sessionId = null,
} = {}) {
  let resolvedGame = gameType ? String(gameType).trim() : '';
  let resolvedStakes = stakes ? String(stakes).trim() : '';
  if (resolvedGame && resolvedStakes) {
    return { gameType: normalizeGameKey(resolvedGame), stakes: resolvedStakes };
  }

  let effectiveTableNumber = tableNumber;
  if (!effectiveTableNumber && sessionId && supabase && typeof supabase.from === 'function') {
    try {
      const sessRes = await supabase
        .from('commander_table_sessions')
        .select('table_number')
        .eq('id', sessionId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (!sessRes?.error && sessRes?.data?.table_number) {
        effectiveTableNumber = sessRes.data.table_number;
      }
    } catch { /* ignore */ }
  }

  if (effectiveTableNumber && supabase && typeof supabase.from === 'function') {
    try {
      const tblRes = await supabase
        .from('commander_tables')
        .select('game_type, stakes')
        .eq('venue_id', venueId)
        .eq('table_number', Number(effectiveTableNumber))
        .maybeSingle();
      if (!tblRes?.error && tblRes?.data) {
        if (!resolvedGame && tblRes.data.game_type) resolvedGame = String(tblRes.data.game_type).trim();
        if (!resolvedStakes && tblRes.data.stakes) resolvedStakes = String(tblRes.data.stakes).trim();
      }
    } catch { /* ignore */ }
  }

  if (!resolvedGame || !resolvedStakes) return null;
  return {
    gameType: normalizeGameKey(resolvedGame),
    stakes: resolvedStakes,
  };
}

/**
 * Enforce unexpired rathole lock before a cashier `buy_in` completes, and verify
 * denomination street-float anomalies before a `cash_out` completes.
 * Returns `true` when it has sent an HTTP refusal (`409` or `403`); `false` to proceed.
 */
export async function enforceCashierPreWriteGuards(supabase, req, res, {
  venueId,
  type,
  amount,
  memberId = null,
  playerId = null,
  tableNumber = null,
  sessionId = null,
  actorStaff = null,
  terminalStaff = null,
  approvalOut = null,
} = {}) {
  const body = req?.body && typeof req.body === 'object' ? req.body : {};
  const numericVenueId = Number(venueId);
  const safeVenueId = Number.isInteger(numericVenueId) && numericVenueId > 0 ? numericVenueId : venueId;

  // 1. P2-12: Buy-in rathole minimum return stack enforcement
  if (type === 'buy_in' && (memberId || playerId)) {
    const ctx = await resolveSessionOrTableGameContext(supabase, {
      venueId: safeVenueId,
      gameType: body.game_type,
      stakes: body.stakes,
      tableNumber,
      sessionId,
    });
    if (ctx) {
      try {
        const nowIso = new Date().toISOString();
        let q = supabase
          .from('commander_rathole_locks')
          .select('id, venue_id, member_id, player_id, game_type, stakes, departing_stack_cents, consumed_at, expires_at')
          .eq('venue_id', safeVenueId)
          .gt('expires_at', nowIso);
        if (typeof q?.order === 'function') q = q.order('expires_at', { ascending: false });
        if (typeof q?.limit === 'function') q = q.limit(25);
        const lockRes = await q;
        const rows = !lockRes?.error && Array.isArray(lockRes?.data) ? lockRes.data : [];
        const matchedLocks = rows.filter((row) => {
          if (!row || row.consumed_at) return false;
          const samePerson =
            (memberId && row.member_id && String(row.member_id) === String(memberId))
            || (playerId && row.player_id && String(row.player_id) === String(playerId));
          if (!samePerson) return false;
          return (
            normalizeGameKey(row.game_type) === ctx.gameType
            && normalizeStakesKey(row.stakes) === normalizeStakesKey(ctx.stakes)
            && new Date(row.expires_at).getTime() > Date.now()
          );
        });
        if (matchedLocks.length > 0) {
          matchedLocks.sort((a, b) => Number(b.departing_stack_cents || 0) - Number(a.departing_stack_cents || 0));
          const activeLock = matchedLocks[0];
          const minBuyin = (Number(activeLock.departing_stack_cents) || 0) / 100;
          if (Number(amount) < minBuyin) {
            if (hasDualCustodyPinOrOverride(req)) {
              const refused = await refuseWithoutDualCustody(supabase, res, {
                venueId: safeVenueId,
                amount: minBuyin,
                actorStaff,
                terminalStaff,
                req,
                forceDualCustody: true,
                what: 'A Rathole Minimum Buy-In Override',
                approvalOut,
              });
              if (refused) return true;
            } else {
              res.status(409).json({
                success: false,
                code: 'RATHOLE_MIN_BUYIN_REQUIRED',
                error: `House Rathole Timer Active Until ${activeLock.expires_at}: Minimum Return Buy-In Is $${minBuyin.toFixed(2)}`,
                min_return_buyin: minBuyin,
                expires_at: activeLock.expires_at,
              });
              return true;
            }
          }
        }
      } catch {
        // Non-fatal in legacy isolated mocks without rathole table
      }
    }
  }

  // 2. P2-09: Cash-out counterfeit / excess street-float detector
  const chipDenoms = normalizeChipDenominations(body.chip_denominations);
  if (type === 'cash_out' && chipDenoms.length > 0 && typeof supabase?.rpc === 'function') {
    const { data: floatCheck, error: floatErr } = await supabase.rpc('commander_check_chip_float_redemption', {
      p_venue_id: Number(safeVenueId),
      p_denominations: chipDenoms,
    });
    if (!floatErr && floatCheck?.counterfeit_or_excess_float === true) {
      const anomalies = Array.isArray(floatCheck.anomalies) ? floatCheck.anomalies : [];
      if (hasDualCustodyPinOrOverride(req)) {
        const refused = await refuseWithoutDualCustody(supabase, res, {
          venueId: safeVenueId,
          amount: Number(amount) || 0,
          actorStaff,
          terminalStaff,
          req,
          forceDualCustody: true,
          what: 'A Chip Street-Float Anomaly Override',
          approvalOut,
        });
        if (refused) return true;
      } else {
        try {
          let nvrMap = {};
          const setRes = await supabase
            .from('commander_venue_settings')
            .select('nvr_camera_map')
            .eq('venue_id', safeVenueId)
            .maybeSingle();
          if (!setRes?.error && setRes?.data?.nvr_camera_map) nvrMap = setRes.data.nvr_camera_map;
          const nowIso = new Date().toISOString();
          const cam = resolveNvrCameraTarget(nvrMap, { cageWindow: 'main' });
          const clipUrl = buildNvrClipJumpUrl(nvrMap, { cageWindow: 'main', eventUtc: nowIso, preRollSeconds: 30 });
          const { error: bmErr } = await supabase.from('commander_surveillance_bookmarks').insert({
            venue_id: safeVenueId,
            cage_window: 'main',
            camera_channel: cam.cameraChannel || 'CAM-CAGE-MAIN',
            event_type: 'security_incident',
            severity: 'critical',
            reference_id: 'chip_float_anomaly',
            event_utc: nowIso,
            vms_provider: cam.provider || 'generic',
            clip_jump_url: clipUrl,
            notes: `Counterfeit Or Excess Street-Float Chip Redemption Attempt (${JSON.stringify(anomalies).slice(0, 260)})`,
            created_by_staff_id: actorStaff?.id || null,
            created_by_name: actorStaff?.display_name || 'Cashier',
          });
          if (bmErr) { /* non-fatal bookmark warning */ }
        } catch { /* best-effort surveillance bookmark */ }

        res.status(409).json({
          success: false,
          code: 'CHIP_FLOAT_ANOMALY',
          error: 'Presented High-Denomination Chips Exceed Active Room Street Float. Two-Person Supervisor Verification Required.',
          anomalies,
        });
        return true;
      }
    }
  }

  return false;
}

/**
 * After a cashier `buy_in` / `add_on` or `cash_out` commits:
 *   1. Record denomination movements in `commander_chip_inventory_ledger` when `chip_denominations` provided.
 *   2. Insert `commander_rathole_locks` on `cash_out` when `rathole_hours > 0`.
 */
export async function recordCashierPostWriteSideEffects(supabase, req, {
  venueId,
  type,
  amount,
  memberId = null,
  playerId = null,
  tableNumber = null,
  sessionId = null,
  actorStaff = null,
  dualCustodyApproverId = null,
} = {}) {
  const body = req?.body && typeof req.body === 'object' ? req.body : {};
  const numericVenueId = Number(venueId);
  const safeVenueId = Number.isInteger(numericVenueId) && numericVenueId > 0 ? numericVenueId : venueId;

  // 1. P2-09: Denomination street-float ledger movement
  const chipDenoms = normalizeChipDenominations(body.chip_denominations);
  if (chipDenoms.length > 0 && (type === 'buy_in' || type === 'add_on' || type === 'cash_out')) {
    try {
      const isOutToStreet = type === 'buy_in' || type === 'add_on';
      const eventType = isOutToStreet ? 'drawer_to_street_buyin' : 'street_to_drawer_cashout';
      const ledgerRows = [];
      for (const item of chipDenoms) {
        ledgerRows.push(
          {
            venue_id: safeVenueId,
            location_type: 'drawer',
            location_ref: 'main',
            denomination_cents: item.denomination_cents,
            delta_count: isOutToStreet ? -item.count : item.count,
            event_type: eventType,
            actor_staff_id: actorStaff?.id || null,
            dual_custody_staff_id: dualCustodyApproverId || null,
            notes: `Cashier ${type}`,
          },
          {
            venue_id: safeVenueId,
            location_type: 'street_float',
            location_ref: 'floor',
            denomination_cents: item.denomination_cents,
            delta_count: isOutToStreet ? item.count : -item.count,
            event_type: eventType,
            actor_staff_id: actorStaff?.id || null,
            dual_custody_staff_id: dualCustodyApproverId || null,
            notes: `Cashier ${type}`,
          },
        );
      }
      const { error: chipLedErr } = await supabase.from('commander_chip_inventory_ledger').insert(ledgerRows);
      if (chipLedErr) { /* non-fatal in legacy mocks */ }
    } catch { /* non-fatal in legacy mocks */ }
  }

  // 2. P2-12: Insert rathole lock on cash_out
  if (type === 'cash_out' && Number(amount) > 0 && (memberId || playerId)) {
    try {
      let ratholeHours = 2;
      const setRes = await supabase
        .from('commander_venue_settings')
        .select('rathole_hours')
        .eq('venue_id', safeVenueId)
        .maybeSingle();
      if (!setRes?.error && setRes?.data && setRes.data.rathole_hours !== undefined && setRes.data.rathole_hours !== null) {
        ratholeHours = Number(setRes.data.rathole_hours);
      }
      if (Number.isFinite(ratholeHours) && ratholeHours > 0) {
        const ctx = await resolveSessionOrTableGameContext(supabase, {
          venueId: safeVenueId,
          gameType: body.game_type,
          stakes: body.stakes,
          tableNumber,
          sessionId,
        });
        if (ctx) {
          const expiresAt = new Date(Date.now() + ratholeHours * 3_600_000).toISOString();
          const { error: rhInsErr } = await supabase.from('commander_rathole_locks').insert({
            venue_id: safeVenueId,
            member_id: memberId || null,
            player_id: playerId || null,
            player_name: String(body.player_name || 'Player').trim() || 'Player',
            table_number: tableNumber ? Number(tableNumber) : null,
            game_type: ctx.gameType,
            stakes: ctx.stakes,
            departing_stack_cents: Math.round(Number(amount) * 100),
            expires_at: expiresAt,
          });
          if (rhInsErr) { /* non-fatal in legacy mocks */ }
        }
      }
    } catch { /* non-fatal in legacy mocks */ }
  }
}

export default {
  STANDARD_CHIP_DENOMINATIONS_CENTS,
  normalizeChipDenominations,
  enforceCashierPreWriteGuards,
  recordCashierPostWriteSideEffects,
};
