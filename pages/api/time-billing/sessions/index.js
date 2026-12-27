/**
 * Time Billing Sessions API
 * GET /api/commander/time-billing/sessions - List sessions (supports member_id, status, table_number, limit)
 * POST /api/commander/time-billing/sessions - Start new session
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { effectiveVenueSettings, timeRateFor } from '../../../../src/lib/commander/venueSettings';
import { denyUnlessRole, TIME_BILLING_VIEW_ROLES, CASHIER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { resolveEffectiveMemberPerks } from '../../../../src/lib/commander/rewardTierEvents';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { ensureActivePlayerSession } from '../../../../src/lib/commander/resolveMemberUserId';
import { refuseIfDayClosed } from '../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { derivedOperationId, readOperationId } from '../../../../src/lib/commander/operationId';
import { recordFinancialRollbackFailure } from '../../../../src/lib/commander/rollbackAudit';
import { fetchOccupiedCashSeats } from '../../dealer/player-scan-in';
import { isTournamentTableRow, broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { resolveEffectiveSeatRateAndComps } from '../../../../src/lib/commander/yieldPricingEngine';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { denyIfTrainingOnlyStaff, loadAndDenyIfTrainingOnly } from '../../../../src/lib/commander/trainingCertificationGate';
import { computeShorthandedRates, extractVenueShorthandedConfig } from '../../../../src/lib/commander/shorthandedRules';

const MAX_ALLOCATED_MINUTES = 100000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-billing/sessions/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session (PIN or owner JWT)
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    try {
      if (req.method === 'GET') {
        // Time billing is a cage/floor record: a dealer or security session is
        // refused, like the screens that show it (wave-2 QA D-4).
        if (denyUnlessRole(res, staff, TIME_BILLING_VIEW_ROLES, 'Time Billing Sessions')) return;
        const { venue_id, member_id, status, table_number, limit: rawLimit } = req.query;

        // Enforce venue ownership if venue_id query param is supplied
        if (venue_id !== undefined && venue_id !== '' && denyCrossVenue(res, staff, { venue_id }, 'Venue')) {
          return;
        }

        const parsedLimit = Math.min(Math.max(parseInt(rawLimit, 10) || 100, 1), 200);

        let query = getSupabase()
          .from('commander_table_sessions')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .order('started_at', { ascending: false })
          .limit(parsedLimit);

        // P0 Fix (MD-P0-1): Filter by member_id so member profiles never receive other patrons' sessions
        if (member_id && String(member_id).trim()) {
          query = query.eq('member_id', String(member_id).trim());
        }

        if (status && String(status).trim()) {
          const statuses = String(status).split(',').map(s => s.trim()).filter(Boolean);
          if (statuses.length === 1) {
            query = query.eq('status', statuses[0]);
          } else if (statuses.length > 1) {
            query = query.in('status', statuses);
          }
        }

        if (table_number !== undefined && table_number !== '') {
          const tNum = parseInt(table_number, 10);
          if (Number.isFinite(tNum)) {
            query = query.eq('table_number', tNum);
          }
        }

        const { data: sessions, error } = await query;

        if (error) {
          console.warn('Time sessions list error:', error);
          return res.status(500).json({ success: false, error: 'Failed To Load Time Billing Sessions' });
        }

        const rows = Array.isArray(sessions) ? sessions : [];

        // Enrich linked member sessions with live prepaid time & comp balances (non-fatal)
        const memberIds = [...new Set(rows.filter(s => s.member_id).map(s => s.member_id))];
        let memberMap = {};
        if (memberIds.length > 0) {
          try {
            const { data: members, error: membersErr } = await getSupabase()
              .from('commander_members')
              .select('id, time_balance_minutes, comp_balance, membership_tier, membership_status, member_number')
              .eq('venue_id', staff.venue_id)
              .in('id', memberIds);
            if (membersErr) console.error('[time-billing/sessions] members enrichment lookup failed:', membersErr.message || membersErr);
            if (Array.isArray(members)) {
              memberMap = Object.fromEntries(members.map(m => [m.id, m]));
            }
          } catch (enrichErr) {
            console.warn('Time sessions member enrich failed:', enrichErr?.message || enrichErr);
          }
        }

        // Minutes added as a time limit only are not prepaid (prepaidSession.js).
        const unfundedBySession = {};
        const addedIds = rows.filter(s => s.member_id && Number(s.time_added_minutes) > 0
          && ['active', 'paused', 'meal_break'].includes(s.status)).map(s => s.id);
        if (addedIds.length > 0) {
          const { data: adds, error: addsErr } = await getSupabase()
            .from('commander_session_time_adds').select('session_id, minutes').in('session_id', addedIds).eq('deducted', false);
          if (addsErr) console.warn('[time-billing/sessions] added minutes lookup failed:', addsErr.message || addsErr);
          for (const add of Array.isArray(adds) ? adds : []) {
            unfundedBySession[add.session_id] = (unfundedBySession[add.session_id] || 0) + (Number(add.minutes) || 0);
          }
        }

        const enriched = rows.map(row => {
          const s = unfundedBySession[row.id] ? { ...row, unfunded_added_minutes: unfundedBySession[row.id] } : row;
          const m = s.member_id ? memberMap[s.member_id] : null;
          if (!m) return s;
          return {
            ...s,
            member_time_balance_minutes: m.time_balance_minutes ?? 0,
            member_comp_balance: m.comp_balance ?? 0,
            member_number: s.member_number || m.member_number || null,
            membership_tier: s.membership_tier || m.membership_tier || null,
            membership_status: m.membership_status || null,
          };
        });

        return res.status(200).json({ success: true, data: enriched });
      }

      if (req.method === 'POST') {
        // 2026-12-10 (lane CMD-C). Starting a billed session is cage work
        // (the Time Billing page: owner, manager, admin, dual rate, cashier).
        // It answered any staff session, so a dealer or brush session could
        // start one, at any rate it named (see below).
        if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Time Billing')) return;
        if (denyIfTrainingOnlyStaff(res, staff, 'Start Time Billing Session')) return;
        if (await loadAndDenyIfTrainingOnly(getSupabase(), res, staff, 'Start Time Billing Session')) return;
        // No time billing writes into a business day Close Day has filed (O-6).
        if (await refuseIfDayClosed(getSupabase(), res, staff.venue_id)) return;
        const {
          player_name,
          member_id,
          table_number,
          seat_number,
          rate_per_hour,
          time_allocated_minutes,
        } = req.body || {};

        // 2026-12-23: the press's own id is the session's id. A retry after a
        // lost answer finds the session it already started, before any check
        // that the running session itself would now fail (the seat is taken).
        const operationId = readOperationId(req);
        if (!operationId) {
          return res.status(400).json({ success: false, code: 'OPERATION_REQUIRED', error: 'Refresh Time Billing Before Starting A Session' });
        }
        const replayStarted = async () => {
          const { data: started, error: startedErr } = await getSupabase()
            .from('commander_table_sessions').select('*').eq('id', operationId).maybeSingle();
          if (startedErr) throw startedErr;
          if (!started) return false;
          const same = String(started.venue_id) === String(staff.venue_id)
            && Number(started.table_number) === parseInt(table_number, 10)
            && Number(started.seat_number) === parseInt(seat_number, 10)
            && String(started.member_id || '') === String(member_id || '')
            && (Number(started.time_allocated_minutes) || 0) === (parseInt(time_allocated_minutes, 10) || 0);
          if (same) {
            res.status(200).json({
              success: true, data: started, replayed: true,
              deducted_prepaid_minutes: started.member_id ? Number(started.time_allocated_minutes) || 0 : 0,
            });
          } else {
            res.status(409).json({ success: false, error: 'This Request Was Already Used For Another Session' });
          }
          return true;
        };
        if (await replayStarted()) return;

        const trimmedName = typeof player_name === 'string' ? player_name.trim() : '';
        if (!trimmedName) {
          return res.status(400).json({ success: false, error: 'Player Name Required' });
        }

        // Optional member verification scoped to staff's venue (banned, suspended, and self-excluded check)
        let resolvedMemberId = null;
        let resolvedPlayerId = null;
        let memberNumber = null;
        let resolvedMemberRow = null;
        if (member_id) {
          if (String(member_id).startsWith('wl-')) {
            return res.status(400).json({ success: false, error: 'Waitlist Guest Must Be Registered As A Member First' });
          }
          const { data: memberRow, error: memberErr } = await getSupabase()
            .from('commander_members')
            .select('id, venue_id, user_id, member_number, membership_tier, membership_status, membership_active, membership_expires, notes, time_balance_minutes')
            .eq('id', member_id)
            .maybeSingle();

          if (memberErr) {
            console.warn('Time session member lookup error:', memberErr);
            return res.status(500).json({ success: false, error: 'Failed To Verify Member' });
          }
          if (!memberRow) {
            return res.status(404).json({ success: false, error: 'Member Not Found' });
          }
          if (denyCrossVenue(res, staff, memberRow, 'Member')) {
            return;
          }
          const statusLower = String(memberRow.membership_status || '').toLowerCase();
          if (statusLower === 'banned') {
            return res.status(403).json({ success: false, error: 'Member Is Banned - Cannot Start Session' });
          }
          if (statusLower === 'suspended') {
            return res.status(403).json({ success: false, error: 'Member Is Suspended - Cannot Start Session' });
          }

          // Refuse members marked self_excluded or carrying an active [SELF_EXCLUSION:...] note tag
          const memberLevelVerdict = evaluateMemberExclusionRecord({ member: memberRow });
          if (memberLevelVerdict.excluded) {
            return res.status(403).json({
              success: false,
              code: 'SELF_EXCLUDED',
              error: 'Member Is Self-Excluded - Cannot Start Session',
            });
          }

          // Fail-closed responsible gaming self-exclusion check (checks both player_id and member_id)
          const candidateIds = Array.from(new Set([memberRow.id, memberRow.user_id].filter(Boolean).map(String)));
          let combinedExclusions = [];
          try {
            const [byPlayerRes, byMemberRes] = await Promise.all([
              candidateIds.length > 0
                ? getSupabase()
                    .from('commander_self_exclusions')
                    .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
                    .in('player_id', candidateIds)
                    .is('lifted_at', null)
                    .limit(20)
                : Promise.resolve({ data: [], error: null }),
              getSupabase()
                .from('commander_self_exclusions')
                .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
                .eq('member_id', memberRow.id)
                .is('lifted_at', null)
                .limit(20),
            ]);

            if (byPlayerRes.error || byMemberRes.error) {
              const exErr = byPlayerRes.error || byMemberRes.error;
              console.warn('Time session self-exclusion check error:', exErr);
              return res.status(503).json({
                success: false,
                code: 'EXCLUSION_CHECK_UNAVAILABLE',
                error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
              });
            }
            combinedExclusions = [...(byPlayerRes.data || []), ...(byMemberRes.data || [])];
          } catch (exErr) {
            console.warn('Time session self-exclusion check exception:', exErr?.message || exErr);
            return res.status(503).json({
              success: false,
              code: 'EXCLUSION_CHECK_UNAVAILABLE',
              error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
            });
          }

          const nowMs = Date.now();
          const hasActiveExclusion = combinedExclusions.some(
            (ex) => exclusionAppliesToVenue(ex, staff.venue_id)
              && evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs }).excluded
          );

          if (hasActiveExclusion) {
            return res.status(403).json({
              success: false,
              code: 'SELF_EXCLUDED',
              error: 'Member Is Self-Excluded - Cannot Start Session',
            });
          }

          resolvedMemberId = memberRow.id;
          resolvedPlayerId = memberRow.user_id || null;
          memberNumber = memberRow.member_number || null;
          resolvedMemberRow = memberRow;
        }

        // If no valid rate provided, look up venue's saved time_billing_rate
        // 2026-12-10 (lane CMD-C). THE RATE IS THE PRICE, AND THE ROOM SETS IT.
        // rate_per_hour from the request was stored as the session's rate and
        // the stop route bills at it, so a session could be started at one
        // cent an hour. The Time Billing page sends the room's saved Time
        // Billing Rate and nothing else, so a request may now only name a rate
        // the room has saved: its base rate, or its rate for the game at that
        // table. Any other figure is refused, and a rate that cannot be read
        // refuses the start. With no rate in the request the room's rate for
        // the table applies, as before.
        const { data: settings, error: settingsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('time_billing_rate, auto_comp_rate, shorthanded_max_seats, shorthanded_rate_discount_pct, shorthanded_comp_multiplier, desk_customization, yield_pricing_rules')
          .eq('venue_id', staff.venue_id)
          .maybeSingle();
        if (settingsErr) {
          console.warn('[time-billing] rate lookup error:', settingsErr.message || settingsErr);
          return res.status(503).json({ success: false, code: 'RATE_UNAVAILABLE', error: 'Failed To Load Time Billing Rate' });
        }
        let tableGame = req.body?.game_type || null;
        let tableStakes = req.body?.stakes || null;
        const tNumForRate = parseInt(table_number, 10);
        if (Number.isInteger(tNumForRate)) {
          const { data: tRow, error: tRowErr } = await getSupabase()
            .from('commander_tables')
            .select('game_type, stakes')
            .eq('venue_id', staff.venue_id)
            .eq('table_number', tNumForRate)
            .maybeSingle();
          if (tRowErr) console.warn('[time-billing] table lookup warning:', tRowErr.message || tRowErr);
          // The table's own game decides the rate; the request's is only a
          // fallback for a table with none on record.
          if (tRow?.game_type) {
            tableGame = tRow.game_type;
            tableStakes = tRow.stakes || null;
          }
        }
        const baseRate = timeRateFor(effectiveVenueSettings(settings), null, null);
        const tableRate = timeRateFor(effectiveVenueSettings(settings), tableGame, tableStakes);
        const savedRate = Number.isFinite(tableRate) && tableRate >= 0 ? tableRate : 0;
        const sameMoney = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

        // Evaluate active Happy-Hour / Off-Peak Yield Pricing rules when configured (Phase 4 - P4-12)
        const yieldRules = Array.isArray(settings?.yield_pricing_rules) ? settings.yield_pricing_rules : [];
        let yieldTableEval = null;
        let yieldBaseEval = null;
        if (yieldRules.length > 0) {
          try {
            const [{ timeZone }, { data: venueTables, error: venueTablesErr }] = await Promise.all([
              fetchVenueBusinessContext(getSupabase(), staff.venue_id),
              getSupabase()
                .from('commander_tables')
                .select('id, status, mode')
                .eq('venue_id', staff.venue_id)
                .limit(500),
            ]);
            if (venueTablesErr) {
              console.warn('[time-billing] yield tables lookup warning:', venueTablesErr.message || venueTablesErr);
            }
            const cashTables = (Array.isArray(venueTables) ? venueTables : []).filter(
              (t) => t && String(t.mode || 'cash').toLowerCase() !== 'tournament' && String(t.status || '').toLowerCase() !== 'maintenance',
            );
            const activeCashTables = cashTables.filter((t) => String(t.status || '').toLowerCase() === 'in_use');
            const occupancyPct = cashTables.length > 0
              ? Math.round((activeCashTables.length / cashTables.length) * 1000) / 10
              : 0;
            const seatedOrderIndex = req.body?.seated_order_index !== undefined && req.body?.seated_order_index !== null
              ? Number(req.body.seated_order_index)
              : null;
            yieldTableEval = resolveEffectiveSeatRateAndComps({
              baseHourlyRate: savedRate,
              baseCompRate: 1,
              seatedOrderIndex,
              occupancyPct,
              rules: yieldRules,
              timezone: timeZone || 'America/Chicago',
              gameType: tableGame,
            });
            yieldBaseEval = resolveEffectiveSeatRateAndComps({
              baseHourlyRate: Number.isFinite(baseRate) && baseRate >= 0 ? baseRate : savedRate,
              baseCompRate: 1,
              seatedOrderIndex,
              occupancyPct,
              rules: yieldRules,
              timezone: timeZone || 'America/Chicago',
              gameType: null,
            });
          } catch (yieldErr) {
            console.warn('[time-billing] yield evaluation warning:', yieldErr?.message || yieldErr);
          }
        }

        // Apply member's highest seat-fee discount (Earned Venue Rewards tier or active unexpired paid plan).
        let seatFeeDiscountPct = 0;
        let seatFeeDiscountSource = null;
        if (resolvedMemberId) {
          try {
            const perks = await resolveEffectiveMemberPerks(getSupabase(), {
              venueId: staff.venue_id,
              memberId: resolvedMemberId,
              member: resolvedMemberRow,
            });
            if (perks.seat_fee_discount_pct > 0) {
              seatFeeDiscountPct = perks.seat_fee_discount_pct;
              seatFeeDiscountSource = perks.sources.seat_fee_discount_pct;
            }
          } catch { /* non-fatal: fall back to full room rate */ }
        }
        const applyDiscount = (r) => (
          seatFeeDiscountPct > 0 && Number.isFinite(r) && r > 0
            ? Math.round(r * (1 - seatFeeDiscountPct / 100) * 100) / 100
            : r
        );

        const shorthandedCfg = extractVenueShorthandedConfig(settings);
        const shorthandedPreview = computeShorthandedRates({
          occupiedSeats: 1,
          shorthandedMaxSeats: shorthandedCfg.shorthandedMaxSeats,
          rateDiscountPct: shorthandedCfg.enabled ? shorthandedCfg.rateDiscountPct : 0,
          compMultiplier: shorthandedCfg.enabled ? shorthandedCfg.compMultiplier : 1,
          baseTimeRate: savedRate,
          baseCompRate: Number(settings?.auto_comp_rate) || 0,
        });

        const defaultMemberDiscounted = applyDiscount(savedRate);
        let finalRate = yieldTableEval?.is_yield_active
          ? Math.min(defaultMemberDiscounted, yieldTableEval.effective_hourly_rate)
          : defaultMemberDiscounted;
        if (yieldTableEval?.is_yield_active && yieldTableEval.discount_pct_applied > seatFeeDiscountPct) {
          seatFeeDiscountPct = yieldTableEval.discount_pct_applied;
          seatFeeDiscountSource = 'yield_pricing_rule';
        }
        const requestedRate = Number(rate_per_hour);
        const hasZeroYieldOrPerk = seatFeeDiscountPct >= 100 || yieldTableEval?.effective_hourly_rate === 0;
        if (rate_per_hour !== undefined && rate_per_hour !== null && rate_per_hour !== ''
          && Number.isFinite(requestedRate) && (requestedRate > 0 || (requestedRate === 0 && hasZeroYieldOrPerk))) {
          const baseAllowed = [baseRate, tableRate].filter((r) => Number.isFinite(r) && r > 0);
          const yieldAllowed = [
            yieldTableEval?.is_yield_active ? yieldTableEval.effective_hourly_rate : null,
            yieldBaseEval?.is_yield_active ? yieldBaseEval.effective_hourly_rate : null,
          ].filter((r) => r !== null && Number.isFinite(r) && r >= 0);
          const discountedAllowed = [
            ...(seatFeeDiscountPct > 0 ? baseAllowed.map(applyDiscount).filter((r) => Number.isFinite(r) && r >= 0) : []),
            ...yieldAllowed,
            ...(seatFeeDiscountPct > 0 ? yieldAllowed.map(applyDiscount).filter((r) => Number.isFinite(r) && r >= 0) : []),
            ...(shorthandedCfg.enabled && shorthandedPreview.isShorthanded ? [shorthandedPreview.effectiveTimeRate] : []),
          ].filter((r) => Number.isFinite(r) && r >= 0);
          const matchesUndiscounted = baseAllowed.some((r) => sameMoney(r, requestedRate));
          const matchesDiscounted = discountedAllowed.some((r) => sameMoney(r, requestedRate));
          if (!matchesUndiscounted && !matchesDiscounted) {
            return res.status(409).json({
              success: false,
              code: 'PRICE_MISMATCH',
              error: 'The Time Billing Rate Has Changed. Refresh And Start The Session Again',
            });
          }
          if (matchesDiscounted) {
            finalRate = requestedRate;
          } else {
            const afterMember = applyDiscount(requestedRate);
            finalRate = yieldTableEval?.is_yield_active
              ? Math.min(afterMember, yieldTableEval.effective_hourly_rate)
              : afterMember;
          }
        }

        const parsedTable = table_number !== undefined && table_number !== null && table_number !== ''
          ? parseInt(table_number, 10)
          : null;
        const parsedSeat = seat_number !== undefined && seat_number !== null && seat_number !== ''
          ? parseInt(seat_number, 10)
          : null;
        // commander_table_sessions.table_number and seat_number are NOT NULL:
        // a missing seat used to reach the insert and come back as a 500.
        if (!Number.isInteger(parsedTable) || parsedTable <= 0) {
          return res.status(400).json({ success: false, error: 'Table Number Required' });
        }
        if (!Number.isInteger(parsedSeat) || parsedSeat <= 0) {
          return res.status(400).json({ success: false, error: 'Seat Number Required' });
        }

        // H-07: Verify target table exists, is NOT a tournament table, and seat is NOT already occupied across ALL THREE cash seat stores BEFORE deducting prepaid minutes!
        const { data: targetTableRow, error: targetTableErr } = await getSupabase()
          .from('commander_tables')
          .select('id, table_number, max_seats, status, mode, table_purpose, tournament_id')
          .eq('venue_id', staff.venue_id)
          .eq('table_number', parsedTable)
          .maybeSingle();
        if (targetTableErr) {
          console.error('[time-billing/sessions] target table lookup error:', targetTableErr.message || targetTableErr);
          return res.status(503).json({ success: false, error: 'Could Not Verify Table State - Try Again' });
        }
        if (!targetTableRow) {
          return res.status(404).json({ success: false, error: `Table ${parsedTable} Not Found` });
        }
        if (isTournamentTableRow(targetTableRow)) {
          return res.status(409).json({
            success: false,
            code: 'TOURNAMENT_TABLE',
            error: 'Cannot Start A Cash Time-Billing Session On A Tournament Table',
          });
        }
        const maxTableSeats = Number(targetTableRow.max_seats) || 10;
        if (parsedSeat > maxTableSeats) {
          return res.status(400).json({
            success: false,
            error: `Seat Number Must Be Between 1 And ${maxTableSeats}`,
          });
        }
        let occupiedSeatCount = 0;
        try {
          const occupiedSeats = await fetchOccupiedCashSeats(getSupabase(), {
            venueId: staff.venue_id,
            tableId: targetTableRow.id,
            tableNumber: parsedTable,
          });
          if (occupiedSeats.has(parsedSeat)) {
            return res.status(409).json({
              success: false,
              code: 'SEAT_TAKEN',
              error: `Table ${parsedTable} Seat ${parsedSeat} Is Already Occupied`,
            });
          }
          occupiedSeatCount = occupiedSeats.size;
        } catch (occErr) {
          console.error('[time-billing/sessions] seat occupancy verification failed:', occErr?.message || occErr);
          return res.status(503).json({
            success: false,
            code: 'OCCUPANCY_CHECK_UNAVAILABLE',
            error: 'Could Not Verify Seat Occupancy - Try Again',
          });
        }

        const shorthanded = computeShorthandedRates({
          occupiedSeats: occupiedSeatCount + 1,
          shorthandedMaxSeats: shorthandedCfg.shorthandedMaxSeats,
          rateDiscountPct: shorthandedCfg.enabled ? shorthandedCfg.rateDiscountPct : 0,
          compMultiplier: shorthandedCfg.enabled ? shorthandedCfg.compMultiplier : 1,
          baseTimeRate: savedRate,
          baseCompRate: Number(settings?.auto_comp_rate) || 0,
        });
        const appliedSeatDiscountPct = Math.max(seatFeeDiscountPct, shorthanded.discountPctApplied);
        if (shorthandedCfg.enabled && shorthanded.isShorthanded && shorthanded.discountPctApplied > seatFeeDiscountPct) {
          finalRate = shorthanded.effectiveTimeRate;
          seatFeeDiscountSource = 'shorthanded';
        }
        const parsedAllocated = time_allocated_minutes !== undefined && time_allocated_minutes !== null && time_allocated_minutes !== ''
          ? parseInt(time_allocated_minutes, 10)
          : null;
        // The same ceiling other routes put on one grant of prepaid minutes.
        if (Number.isFinite(parsedAllocated) && parsedAllocated > MAX_ALLOCATED_MINUTES) {
          return res.status(400).json({
            success: false,
            error: `Allocated Time May Not Exceed ${MAX_ALLOCATED_MINUTES.toLocaleString()} Minutes`,
          });
        }

        const insertPayload = {
          id: operationId,
          venue_id: staff.venue_id,
          player_name: trimmedName,
          table_number: Number.isFinite(parsedTable) ? parsedTable : null,
          seat_number: Number.isFinite(parsedSeat) ? parsedSeat : null,
          rate_per_hour: finalRate,
          ...(appliedSeatDiscountPct > 0 ? { applied_seat_discount_pct: appliedSeatDiscountPct } : {}),
          status: 'active',
          started_at: new Date().toISOString(),
          started_by: staff.id,
          amount_paid: 0,
          total_charge: 0,
        };
        if (resolvedMemberId) {
          insertPayload.member_id = resolvedMemberId;
          if (memberNumber) insertPayload.member_number = memberNumber;
          if (resolvedMemberRow?.membership_tier) insertPayload.membership_tier = resolvedMemberRow.membership_tier;
        }
        if (Number.isFinite(parsedAllocated) && parsedAllocated > 0) {
          insertPayload.time_allocated_minutes = parsedAllocated;
        }

        let deductedPrepaidMinutes = 0;
        // 2026-12-10 (lane CMD-C). A member's allocated minutes ARE prepaid
        // minutes: they come off the member's balance. `deduct_prepaid: false`
        // in the request used to skip that, leaving a prepaid session nobody
        // paid for; Close Day's force close then ended it at no charge and
        // credited the "unused" minutes to the member, which minted prepaid
        // time. The page always deducts in this case; the request no longer
        // has a say.
        if (resolvedMemberId && Number.isFinite(parsedAllocated) && parsedAllocated > 0) {
          // Under the press's id the card is charged once, however often it is sent.
          const { data: taken, error: deductErr } = await getSupabase().rpc('commander_adjust_card_minutes', {
            p_venue: staff.venue_id,
            p_member: resolvedMemberId,
            p_delta: -parsedAllocated,
            p_updates: {},
            p_actor: staff.id || null,
            p_actor_name: staff.display_name || 'Staff',
            p_kind: 'adjustment',
            p_reason: 'Time Billing Session Started',
            p_operation: operationId,
            p_reverses: null,
          });
          if (deductErr) {
            if (deductErr.code === '22023') {
              return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
            }
            console.warn('Start session prepaid deduction error:', deductErr);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          if (taken?.replayed) {
            // An earlier try took the minutes and started nothing. If it also
            // gave them back, this id is spent: starting on it would be free.
            const { data: givenBack, error: givenBackErr } = await getSupabase()
              .from('commander_card_time_receipts').select('id').eq('operation_id', derivedOperationId(operationId, 'returned')).maybeSingle();
            if (givenBackErr) throw givenBackErr;
            if (givenBack) {
              return res.status(409).json({ success: false, error: 'That Session Did Not Start And The Minutes Were Returned. Start It Again' });
            }
          }
          deductedPrepaidMinutes = parsedAllocated;
        }

        const { data: session, error } = await getSupabase()
          .from('commander_table_sessions')
          .insert(insertPayload)
          .select()
          .maybeSingle();

        if (error || !session) {
          // The same press sent twice: the other copy started the session.
          if (await replayStarted()) return;
          let rollbackFailed = false;
          if (deductedPrepaidMinutes > 0 && resolvedMemberId) {
            try {
              const { error: rollbackError } = await getSupabase().rpc('commander_adjust_card_minutes', {
                p_venue: staff.venue_id,
                p_member: resolvedMemberId,
                p_delta: deductedPrepaidMinutes,
                p_updates: {},
                p_actor: staff.id || null,
                p_actor_name: staff.display_name || 'Staff',
                p_kind: 'adjustment',
                p_reason: 'Time Billing Session Did Not Start',
                p_operation: derivedOperationId(operationId, 'returned'),
                p_reverses: null,
              });
              if (rollbackError) {
                rollbackFailed = true;
                await recordFinancialRollbackFailure(getSupabase(), {
                  route: 'time-billing/sessions',
                  action: 'time_session_start_rollback_failed',
                  venueId: staff.venue_id,
                  staffId: staff?.id || null,
                  actorName: staff?.display_name || null,
                  memberId: resolvedMemberId,
                  minutes: deductedPrepaidMinutes,
                  error: rollbackError,
                });
              }
            } catch (rbErr) {
              rollbackFailed = true;
              await recordFinancialRollbackFailure(getSupabase(), {
                route: 'time-billing/sessions',
                action: 'time_session_start_rollback_failed',
                venueId: staff.venue_id,
                staffId: staff?.id || null,
                actorName: staff?.display_name || null,
                memberId: resolvedMemberId,
                minutes: deductedPrepaidMinutes,
                error: rbErr,
              });
            }
          }
          if (error) {
            console.warn('Time session create error:', error);
          }
          if (rollbackFailed) {
            return res.status(500).json({
              success: false,
              rollback_failed: true,
              error: 'Failed To Create Session And Prepaid Balance Rollback Could Not Be Confirmed. Supervisor Reconciliation Required.',
            });
          }
          if (error?.code === '23505') {
            return res.status(409).json({ success: false, error: 'That Seat Or Player Already Has An Active Session' });
          }
          if (error) {
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          return res.status(500).json({ success: false, error: 'Failed To Create Session' });
        }
        if (resolvedPlayerId) {
          await ensureActivePlayerSession(getSupabase(), {
            venueId: staff.venue_id,
            playerId: resolvedPlayerId,
            playerName: trimmedName,
            nowIso: session.started_at || insertPayload.started_at,
          });
        }

        // When seat (shorthanded_max_seats + 1) starts on a short-handed table, revert
        // existing short-handed sessions on that table back to the full room rate.
        if (shorthandedCfg.enabled && savedRate > 0 && !shorthanded.isShorthanded) {
          try {
            const { error: revertErr } = await getSupabase()
              .from('commander_table_sessions')
              .update({ rate_per_hour: savedRate, applied_seat_discount_pct: 0 })
              .eq('venue_id', staff.venue_id)
              .eq('table_number', parsedTable)
              .in('status', ['active', 'paused', 'meal_break'])
              .gt('applied_seat_discount_pct', 0);
            if (revertErr) {
              console.warn('[time-billing/sessions] short-handed revert warning:', revertErr.message || revertErr);
            }
          } catch {
            // Non-fatal
          }
        }

        broadcastTableSync({
          venueId: staff.venue_id,
          tableNumber: parsedTable,
          reason: 'session_started',
        });

        return res.status(201).json({
          success: true,
          data: session,
          deducted_prepaid_minutes: deductedPrepaidMinutes,
          shorthanded,
          ...(appliedSeatDiscountPct > 0
            ? { seat_fee_discount_pct: appliedSeatDiscountPct, discount_source: seatFeeDiscountSource }
            : {}),
        });
      }

      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Time billing error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
