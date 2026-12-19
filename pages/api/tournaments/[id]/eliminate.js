/**
 * Tournament Elimination API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3
 * POST /api/commander/tournaments/[id]/eliminate - Eliminate a player
 * 
 * Push Notifications: Fires on elimination (ITM/bust/winner)
 * Auto-Stories: Creates tournament stories for ITM and winner milestones
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import {
  sendPushNotification,
  isOneSignalConfigured
} from '../../../../src/lib/commander/pushNotifications';
import { checkAndExecuteAutoBreak } from '../../../../src/lib/commander/tournamentAutoBreak';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import { promoteNextAlternate } from '../../../../src/lib/commander/tournamentSeating';
import { notifyNextAlternates } from '../../../../src/lib/commander/alternateNotifications';
import { isUniqueViolation, isStaleWrite, conflictError, conflictMessage } from '../../../../src/lib/commander/dbErrors';
// Shared pure payout-math helpers (same math the payout screen uses, so the
// winner's payout here always matches position 1 there).
import { applyTournamentToLeagues } from '../../../../src/lib/commander/leagueStandings';
import { releaseEventTables } from '../../../../src/lib/commander/releaseEventTables';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { enqueueRecordedBustPayout } from '../../../../src/lib/commander/tournamentPayoutReceipt.server';
import { buildPayoutTable, collectedPrizePool, effectivePrizePool as poolFor, recordPayoutsLocked, awardTournamentPoints } from './payout';
import { applyKnockoutBounty, hasBounties } from '../../../../src/lib/commander/tournamentBounty';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyTableStaff } from '../../../../src/lib/commander/tournamentRoles';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { isWithinConfiguredRegistrationWindow } from '../../../../src/lib/parseBlindStructure';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { resolveAuditActor } from '../../../../src/lib/commander/auditActor';
import {
  resolveSimultaneousBubbleBusts,
  detectMilestoneQualifiers,
  buildBustToCashConversionOffer,
  evaluateBubbleProtectionAndVipAlerts,
} from '../../../../src/lib/commander/tournamentAnalytics';


let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/eliminate');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: an active staff session for THIS venue (guardStaff + denyCrossVenue).
// Mystery draws also require table access. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
function resolvePlacesPaid(tourney) {
  let rawStruct = tourney?.payout_structure;
  if (typeof rawStruct === 'string' && rawStruct.trim()) {
    try {
      rawStruct = JSON.parse(rawStruct);
    } catch {
      rawStruct = null;
    }
  }
  if (Array.isArray(rawStruct)) {
    const validEntries = rawStruct.filter(
      (row) =>
        row &&
        typeof row === 'object' &&
        (Number(row.place ?? row.position) > 0 ||
          Number(row.percentage ?? row.pct) > 0 ||
          Number(row.amount) > 0)
    );
    if (validEntries.length > 0) return validEntries.length;
  }
  return Number(tourney?.settings?.places_paid) || Number(tourney?.paying_places) || 0;
}

async function awardSeasonPointsForFinishedEvent(tournament, tournamentId) {
  try {
    const { data: placed, error: placedErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, finish_position, rebuy_count, addon_taken, status')
      .eq('tournament_id', tournamentId)
      .not('finish_position', 'is', null);
    if (placedErr) {
      console.error('[eliminate.js] season points: entry read failed', placedErr.message || placedErr);
      return;
    }
    for (const entry of placed || []) {
      if (entry.status === 'cancelled') continue;
      await awardTournamentPoints(tournament, tournamentId, entry);
    }
  } catch (err) {
    console.warn('[eliminate.js] season points failed:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // guardStaff, not guardWriteStaff. This route only accepts POST (it 405s
    // everything else immediately below), so the GET pass-through in
    // guardWriteStaff buys nothing here - it just means _g is the BOOLEAN true
    // on a path that can still be reached if the method check is ever moved or
    // reordered. Two routes already read _g.id to attribute money
    // (rebuy/addon p_processed_by), which would silently become undefined.
    // guardStaff always returns the staff row or ends the request.
    const _g = await guardStaff(req, res); if (!_g) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { id: tournamentId } = req.query;

    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    try {
      // Staff is already validated by guardWriteStaff at the handler level

      const {
        action,
        entry_id,
        eliminated_by_id,
        eliminated_by_entry_id,
        eliminated_by_seat,
        retry_payout_receipt,
        expected_seat,
      } = req.body || {};

      // Wave 3: TDA Rule #17 simultaneous Hand-For-Hand multi-table bubble bust resolution
      if (typeof action === 'string' && action.trim().toLowerCase() === 'resolve_h4h_busts') {
        const {
          busted_players,
          payout_slots,
          next_paid_position,
          tie_break_mode,
        } = req.body || {};

        if (!Array.isArray(busted_players) || busted_players.length === 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'busted_players Array Is Required' },
          });
        }

        const { data: h4hTournament, error: h4hTErr } = await getSupabase()
          .from('commander_tournaments')
          .select('*')
          .eq('id', tournamentId)
          .maybeSingle();

        if (h4hTErr || !h4hTournament) {
          return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
        }
        if (denyCrossVenue(res, _g, h4hTournament)) return;

        const resolution = resolveSimultaneousBubbleBusts(busted_players, {
          payoutSlots: Array.isArray(payout_slots) ? payout_slots : [],
          nextPaidPosition: next_paid_position ?? 1,
          tieBreakMode: tie_break_mode || 'starting_stack',
        });

        const placementEntryIds = resolution.placements
          .map((p) => p.entry_id)
          .filter(Boolean)
          .map(String);

        let persistedCount = 0;
        let payoutWriteFailure = null;

        if (placementEntryIds.length > 0) {
          const { data: matchedEntries, error: matchErr } = await getSupabase()
            .from('commander_tournament_entries')
            .select('id, tournament_id, status, current_chips, metadata')
            .eq('tournament_id', tournamentId)
            .in('id', placementEntryIds);

          if (matchErr) {
            console.error('[eliminate.js] h4h entries lookup failed:', matchErr.message || matchErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Simultaneous Bust Entries' },
            });
          }

          const matchedById = new Map((matchedEntries || []).map((e) => [String(e.id), e]));
          const validPlacements = resolution.placements.filter((p) => p.entry_id && matchedById.has(String(p.entry_id)));

          if (validPlacements.length > 0) {
            const payoutRows = validPlacements.map((p) => ({
              entry_id: String(p.entry_id),
              finish_position: p.finish_position,
              payout_amount: p.payout_amount,
              payout_position: p.payout_amount > 0 ? p.finish_position : null,
              status: 'eliminated',
            }));

            const lockedOut = await recordPayoutsLocked(getSupabase(), tournamentId, payoutRows);
            if (lockedOut.refused) {
              return res.status(lockedOut.refused.status).json(lockedOut.refused.body);
            }

            const resolvedAt = new Date().toISOString();
            for (const p of validPlacements) {
              const baseEntry = matchedById.get(String(p.entry_id));
              const prevMeta = (baseEntry?.metadata && typeof baseEntry.metadata === 'object' && !Array.isArray(baseEntry.metadata))
                ? baseEntry.metadata
                : {};
              const { error: metaErr } = await getSupabase()
                .from('commander_tournament_entries')
                .update({
                  current_chips: 0,
                  table_number: null,
                  seat_number: null,
                  eliminated_at: resolvedAt,
                  metadata: {
                    ...prevMeta,
                    h4h_simultaneous_bust: true,
                    h4h_rule_note: p.rule_note,
                    pre_hand_chips: p.pre_hand_chips,
                    resolved_at: resolvedAt,
                  },
                })
                .eq('id', p.entry_id)
                .eq('tournament_id', tournamentId);
              if (metaErr) {
                console.warn('[eliminate.js] h4h metadata update warning:', metaErr.message || metaErr);
                payoutWriteFailure = 'One Or More Entry Metadata Updates Failed';
              } else {
                persistedCount += 1;
              }
            }

            broadcastTableSync({
              venueId: h4hTournament.venue_id,
              tournamentId,
              tableNumber: null,
              reason: 'h4h_busts_resolved',
            });
          }
        }

        let milestoneQualifiers;
        if (
          String(h4hTournament.tournament_type || '').toLowerCase() === 'satellite'
          && Number(h4hTournament.settings?.milestone_chip_target) > 0
        ) {
          const { rows: liveSatEntries } = await readAllPages(
            () => getSupabase()
              .from('commander_tournament_entries')
              .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
              .eq('tournament_id', tournamentId)
              .in('status', LIVE_ENTRY_STATUSES),
            { maxRows: 50000 }
          );
          milestoneQualifiers = detectMilestoneQualifiers(
            liveSatEntries || [],
            Number(h4hTournament.settings.milestone_chip_target)
          );
        }

        return res.status(200).json({
          success: true,
          data: {
            resolution,
            placements: resolution.placements,
            mode: resolution.mode,
            total_pool_distributed: resolution.totalPoolDistributed,
            persisted_count: persistedCount,
            payoutWriteFailure,
            ...(milestoneQualifiers !== undefined ? { milestone_qualifiers: milestoneQualifiers } : {}),
          },
        });
      }

      if (!entry_id) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Entry ID Required' } });
      }

      const explicitKillerEntryId = eliminated_by_entry_id || eliminated_by_id || null;
      const hasKillerSeat =
        eliminated_by_seat !== undefined && eliminated_by_seat !== null && eliminated_by_seat !== '';

      if (explicitKillerEntryId && String(explicitKillerEntryId) === String(entry_id)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_KNOCKOUT_SOURCE', message: 'A Player Cannot Eliminate Themselves' },
        });
      }

      // Get tournament
      const { data: tournament, error: tournamentError } = await getSupabase()
        .from('commander_tournaments')
        .select('*')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tournamentError || !tournament) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }
      
      // Venue scope: a valid session for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, _g, tournament)) return;



      // Get entry being eliminated
      const { data: entry, error: entryError } = await getSupabase()
        .from('commander_tournament_entries')
        .select('*')
        .eq('id', entry_id)
        .eq('tournament_id', tournamentId)
        .maybeSingle();

      if (entryError || !entry) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entry Not Found' } });
      }

      if (retry_payout_receipt === true) {
        if (denyUnlessRole(res, _g, CASHIER_VIEW_ROLES, 'Retrying A Payout Due Receipt')) return;
        const printed = await enqueueRecordedBustPayout(getSupabase(), { tournament, entry, staffId: _g.id });
        if (!printed.job) {
          return res.status(printed.error ? 503 : 409).json({
            success: false,
            error: { code: 'PAYOUT_RECEIPT_UNAVAILABLE', message: printed.error || 'No Current Unpaid Cash Payout To Print.' }
          });
        }
        const response = { success: true, data: { payout_receipt: printed.job } };
        return res.status(200).json(response);
      }

      const mystery = String(tournament.tournament_type || '').trim().toLowerCase() === 'mystery_bounty';
      if (mystery && denyTableStaff(res, _g)) return;

      if (entry.status === 'eliminated') {
        return res.status(400).json({ success: false, error: { code: 'ALREADY_ELIMINATED', message: 'Player Already Eliminated' } });
      }

      // Guard against Move-vs-Bust race: if the caller supplied expected_seat,
      // require a valid object containing at least one valid integer table/seat
      // (reject empty `{}` or malformed inputs with 400 INVALID_EXPECTED_SEAT)
      // and reject with 409 SEAT_CHANGED when the TD just moved the player elsewhere.
      if (expected_seat !== undefined && expected_seat !== null) {
        const expObj =
          expected_seat && typeof expected_seat === 'object' && !Array.isArray(expected_seat)
            ? expected_seat
            : null;
        const rawExpTable = expObj
          ? (expObj.table !== undefined ? expObj.table : expObj.table_number)
          : undefined;
        const rawExpSeat = expObj
          ? (expObj.seat !== undefined ? expObj.seat : expObj.seat_number)
          : undefined;
        const hasExpTable = rawExpTable !== undefined && rawExpTable !== null && rawExpTable !== '';
        const hasExpSeat = rawExpSeat !== undefined && rawExpSeat !== null && rawExpSeat !== '';
        const expTableNum = hasExpTable ? Number(rawExpTable) : null;
        const expSeatNum = hasExpSeat ? Number(rawExpSeat) : null;
        const tableArgValid = !hasExpTable || (Number.isInteger(expTableNum) && expTableNum >= 1 && expTableNum <= 9999);
        const seatArgValid = !hasExpSeat || (Number.isInteger(expSeatNum) && expSeatNum >= 1 && expSeatNum <= 12);

        if (!expObj || (!hasExpTable && !hasExpSeat) || !tableArgValid || !seatArgValid) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_EXPECTED_SEAT',
              message: 'expected_seat Must Be An Object With A Valid Table Or Seat Number',
            },
          });
        }

        const tableMatches = !hasExpTable
          || (entry.table_number != null && Number(entry.table_number) === expTableNum);
        const seatMatches = !hasExpSeat
          || (entry.seat_number != null && Number(entry.seat_number) === expSeatNum);
        if (!tableMatches || !seatMatches) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'SEAT_CHANGED',
              message: `Player Seat Changed To Table ${entry.table_number ?? 'Unassigned'}, Seat ${entry.seat_number ?? 'Unassigned'}. Refresh Before Eliminating.`,
              current_seat: {
                table: entry.table_number ?? null,
                seat: entry.seat_number ?? null,
              },
            },
          });
        }
      }

      // Resolve optional knockout killer entry by eliminated_by_entry_id / eliminated_by_id
      // or eliminated_by_seat (live seated/active entry in this tournament, never self).
      let killerEntry = null;
      if (explicitKillerEntryId || hasKillerSeat) {
        let killerById = null;
        if (explicitKillerEntryId) {
          const { data: kRow, error: kErr } = await getSupabase()
            .from('commander_tournament_entries')
            .select('id, tournament_id, player_id, player_name, table_number, seat_number, status, bounties_collected, bounty_value, bounty_winnings, metadata')
            .eq('id', explicitKillerEntryId)
            .eq('tournament_id', tournamentId)
            .in('status', ['seated', 'active'])
            .maybeSingle();
          if (kErr) {
            console.error('[eliminate.js] killer lookup by entry id failed:', kErr.message || kErr);
            return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Knockout Player' } });
          }
          if (!kRow || String(kRow.id) === String(entry.id)) {
            return res.status(400).json({
              success: false,
              error: { code: 'INVALID_KNOCKOUT_SOURCE', message: 'Eliminating Player Must Be A Different Live Seated Entry In This Tournament' },
            });
          }
          killerById = kRow;
        }

        let killerBySeat = null;
        if (hasKillerSeat) {
          const seatNum = Number(eliminated_by_seat);
          if (
            !Number.isInteger(seatNum) ||
            seatNum < 1 ||
            seatNum > 12 ||
            entry.table_number == null ||
            (entry.seat_number != null && Number(entry.seat_number) === seatNum)
          ) {
            return res.status(400).json({
              success: false,
              error: { code: 'INVALID_KNOCKOUT_SOURCE', message: 'Eliminating Seat Must Be A Valid Occupied Seat At The Same Table' },
            });
          }
          const { data: seatRows, error: seatErr } = await getSupabase()
            .from('commander_tournament_entries')
            .select('id, tournament_id, player_id, player_name, table_number, seat_number, status, bounties_collected, bounty_value, bounty_winnings, metadata')
            .eq('tournament_id', tournamentId)
            .eq('table_number', entry.table_number)
            .eq('seat_number', seatNum)
            .in('status', ['seated', 'active'])
            .neq('id', entry.id)
            .limit(1);
          if (seatErr) {
            console.error('[eliminate.js] killer lookup by seat failed:', seatErr.message || seatErr);
            return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Knockout Seat' } });
          }
          killerBySeat = seatRows?.[0] || null;
          if (!killerBySeat) {
            return res.status(400).json({
              success: false,
              error: { code: 'INVALID_KNOCKOUT_SOURCE', message: `No Live Player Found At Table ${entry.table_number}, Seat ${seatNum}` },
            });
          }
        }

        if (killerById && killerBySeat && String(killerById.id) !== String(killerBySeat.id)) {
          return res.status(400).json({
            success: false,
            error: { code: 'INVALID_KNOCKOUT_SOURCE', message: 'Eliminating Entry And Seat Do Not Match' },
          });
        }
        killerEntry = killerById || killerBySeat;
      }

      if (mystery && killerEntry && (
        !(Number(entry.table_number) > 0)
        || Number(killerEntry.table_number) !== Number(entry.table_number)
        || !(Number(killerEntry.seat_number) > 0)
        || Number(killerEntry.seat_number) === Number(entry.seat_number)
        || (entry.player_id && killerEntry.player_id === entry.player_id)
      )) {
        return res.status(409).json({
          success: false,
          error: { code: 'MYSTERY_WINNER_INVALID', message: 'Choose A Different Live Player At This Table.' },
        });
      }

      const resolvedEliminatorEntryId = killerEntry?.id || null;

      // Count remaining players to determine finish position (this entry
      // included, so with 5 left the bust takes 5th).
      // FIELD COUNT, not seat occupancy: a 'bagged' player (multi-day, chips
      // in a bag overnight) is still alive and MUST count. Leaving them out
      // shortened the field and handed every subsequent bust a finish position
      // that was already taken, corrupting the finishing order and the payouts
      // derived from it.
      // 2026-08-20: the count and the "is this place already taken" probe used
      // to be separate statements, so two players busting at the same instant
      // on different tables could both read the same remaining count, both find
      // the place unclaimed (neither had written yet), and both be recorded in
      // it. The finishing order was then wrong, and since payouts are derived
      // from finish position, so was the money. commander_claim_finish_position
      // counts the field, picks the highest unclaimed place and performs the
      // elimination in ONE statement behind a lock on the tournament row, so
      // concurrent busts serialize instead of colliding.
      // The mystery wrapper checks the gate and both seats under the same
      // tournament lock, then claims the finish and queues one draw together.
      // Never fall back to a plain claim after a refusal or lost reply.
      const { data: claimRows, error: claimError } = await (mystery
        ? getSupabase().rpc('commander_claim_mystery_finish', {
          p_entry_id: entry_id,
          p_tournament_id: tournamentId,
          p_eliminated_by: resolvedEliminatorEntryId,
          p_table_number: entry.table_number ?? null,
          p_seat_number: entry.seat_number ?? null,
          p_winner_seat: killerEntry?.seat_number ?? null,
        })
        : getSupabase().rpc('commander_claim_finish_position', {
          p_entry_id: entry_id,
          p_tournament_id: tournamentId,
          p_eliminated_by: resolvedEliminatorEntryId
        }));

      // uq_commander_entries_finish_position now rejects a duplicate place. The
      // RPC walks down from the field count looking for a free place, so a
      // violation here means another bust took the place inside the same
      // instant. Retrying the bust is correct and safe, so say that instead of
      // returning an opaque 500.
      if (claimError) {
        if (mystery) {
          const code = claimError.message;
          const reasons = {
            MYSTERY_WINNER_REQUIRED: 'Select The Player Who Won The Knockout On The Table Tablet.',
            MYSTERY_WINNER_INVALID: 'Refresh The Table And Select The Knockout Winner Again.',
            MYSTERY_SEAT_CHANGED: 'A Player Changed Seats. Refresh The Table Before Eliminating.',
            MYSTERY_POOL_EMPTY: 'No Mystery Prizes Remain. Ask The Tournament Director To Check The Vault.',
          };
          if (Object.hasOwn(reasons, code)) {
            return res.status(409).json({ success: false, error: { code, message: reasons[code] } });
          }
        }
        if (isUniqueViolation(claimError)) {
          return res.status(409).json({
            success: false,
            error: conflictError(claimError, { playerName: entry.player_name, action: 'Elimination' })
          });
        }
        throw claimError;
      }

      const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
      if (!claim || claim.finish_position == null) {
        return res.status(409).json({
          success: false,
          error: { code: 'ALREADY_ELIMINATED', message: 'Player Was Already Eliminated By Another Request' }
        });
      }

      const finishPosition = claim.finish_position;
      const remainingCount = (claim.remaining_after ?? 0) + 1;

      // ── Prize pool + payout structure (single source of math, shared with
      // payout.js so the amounts always agree) ──
      // collected = entries*buyin + rebuys*rebuy_amount + addons*addon_amount;
      // pool = actual_prizepool when set, else max(collected, guaranteed_pool).
      const [totalEntries, totalRebuys, totalAddons] = await Promise.all([
        getTotalEntries(tournamentId),
        getTotalRebuys(tournamentId),
        getTotalAddons(tournamentId)
      ]);
      // The bounty slice of each buy-in is NOT prize money (house rule:
      // charge = buyin + fee, prize = buyin - bounty), so collectedPrizePool
      // takes it out for bounty and PKO events.
      const collectedPool = collectedPrizePool(tournament, {
        entries: totalEntries, rebuys: totalRebuys, addons: totalAddons
      });
      const effectivePool = poolFor(tournament, collectedPool);

      // ONE payout table, built by the shared helper: the saved structure (or
      // the standard field-size band), the satellite seat schedule, and the
      // room's denomination rounding. The TD payouts screen and the public
      // live page build theirs the same way, so a bust can never be paid a
      // different number from the one on the display.
      const payoutTable = buildPayoutTable(tournament, effectivePool, totalEntries);

      const payoutForPosition = (position) => {
        const slot = payoutTable.rows.find(p => p.position === position);
        if (!slot) return 0;
        return Math.max(0, Number(slot.amount) || 0);
      };
      // A satellite seat winner is paid the seat value, which is exactly what
      // the table above holds for those places, so the money reconciles.
      const seatForPosition = (position) => {
        const slot = payoutTable.rows.find(p => p.position === position);
        return !!(slot && slot.is_seat);
      };

      // Calculate payout if in the money.
      // 2026-08-20 fix: when a deal/chop has been recorded (final_payouts, or
      // an amount already stamped on the entry by the Deal Calculator), that
      // agreed amount WINS. Previously every bust after a deal overwrote the
      // negotiated figure with the structure amount for that finish position,
      // silently paying players something other than what they agreed to.
      const dealTable = Array.isArray(tournament.final_payouts) ? tournament.final_payouts : [];
      const dealRow = dealTable.find(d =>
        (d.entry_id && String(d.entry_id) === String(entry_id)) ||
        (d.player_id && entry.player_id && String(d.player_id) === String(entry.player_id))
      );
      const dealAmount = dealRow != null ? Number(dealRow.amount) || 0 : null;
      const preRecordedAmount = dealTable.length > 0 ? Number(entry.payout_amount) || 0 : 0;

      const payoutAmount = dealAmount != null
        ? dealAmount
        : (preRecordedAmount > 0 ? preRecordedAmount : payoutForPosition(finishPosition));
      const payoutPosition = payoutAmount > 0 ? finishPosition : null;
      // Satellite: this finish won a SEAT, not cash. payout_amount still holds
      // the seat value so the money reconciles against the prize pool, and the
      // flag is what the results sheet and the live page label "Seat" from.
      // A recorded deal always wins, so it turns the seat flag off.
      const wonSeat = dealAmount == null && preRecordedAmount <= 0 && seatForPosition(finishPosition);

      // Update eliminated player. The status predicate makes a double-tap
      // safe: only an entry still in the tournament can be eliminated, so of
      // two racing requests exactly one wins and the other gets a 409.
      // The RPC above already set status, eliminated_at, eliminated_by,
      // finish_position and released the seat, and it only ever matches an
      // entry that was still in the tournament. All that is left is the money,
      // which is computed in JS because it needs the structure, the pool, the
      // guarantee and any recorded deal.
      //
      // 2026-12-10 (lane CMD-RPC): the money goes through the same locked
      // function as the payout screen (fn_commander_record_tournament_payouts
      // via recordPayoutsLocked), so a bust and a payout save for the same
      // event can no longer both read the recorded total and together pass the
      // prize pool. The bust itself is already recorded by the claim above, so
      // a refusal here does not undo it: it is reported on the response and
      // the payout screen records the amount once the pool allows it.
      let payoutWriteFailure = null;
      const bustPayout = await recordPayoutsLocked(getSupabase(), tournamentId, [{
        entry_id: String(entry_id),
        payout_amount: payoutAmount,
        payout_position: payoutPosition
      }]);
      if (bustPayout.refused) {
        payoutWriteFailure = bustPayout.refused.body?.error || { code: 'PAYOUT_NOT_RECORDED', message: 'The Payout Could Not Be Recorded' };
        console.error('[eliminate.js] bust payout refused', { tournamentId, entry_id, payoutAmount, refusal: payoutWriteFailure.code });
      }

      const freshBaseMeta =
        claim.entry?.metadata && typeof claim.entry.metadata === 'object'
          ? claim.entry.metadata
          : (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {});
      const bustChips = Number.isFinite(Number(claim.entry?.current_chips))
        ? Number(claim.entry.current_chips)
        : (Number.isFinite(Number(entry.current_chips)) ? Number(entry.current_chips) : null);

      // Wave 4: Stone-bubble protection evaluation (finish_position === paying_places + 1)
      const payingPlacesCount = (payoutTable?.rows || []).filter((r) => Number(r?.amount) > 0).length
        || Number(tournament.paying_places)
        || 0;
      const bubbleProtectionEnabled = Boolean(tournament.settings?.bubble_protection_enabled);
      let bubbleProtectionAward = null;
      let bubbleProtectionVoucher = null;
      if (bubbleProtectionEnabled && payingPlacesCount > 0 && finishPosition === payingPlacesCount + 1) {
        const bubbleEval = evaluateBubbleProtectionAndVipAlerts({
          bustedPosition: finishPosition,
          payingPlaces: payingPlacesCount,
          entryMeta: {
            ...freshBaseMeta,
            online_prereg: Boolean(freshBaseMeta?.online_prereg || freshBaseMeta?.converted_from_entry_id),
            bubble_protection_enrolled: Boolean(
              freshBaseMeta?.bubble_protection_enrolled
              || tournament.settings?.bubble_protection_all_entries
            ),
          },
          bubbleProtectionEnabled: true,
          buyinAmount: Number(tournament.buyin_amount) || 0,
        });
        if (bubbleEval.bubbleProtectionAwarded) {
          bubbleProtectionVoucher = {
            voucher_code: `BUB-${String(tournamentId).slice(0, 6).toUpperCase()}-${String(entry_id).slice(0, 6).toUpperCase()}`,
            value: bubbleEval.bubbleVoucherValue,
            finish_position: finishPosition,
            paying_places: payingPlacesCount,
            issued_at: new Date().toISOString(),
          };
        }
        bubbleProtectionAward = {
          ...bubbleEval,
          voucher: bubbleProtectionVoucher,
        };
      }

      const { data: eliminated, error: updateError } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          // B-08 (2026-12-07): a busted entry has no chips. It used to keep its
          // last count, which the chip totals, the average stack and the
          // players list then read as chips still in play. The count at the
          // bust is kept in metadata so Restore can hand it back.
          current_chips: 0,
          metadata: {
            ...freshBaseMeta,
            chips_at_bust: bustChips,
            ...(wonSeat ? { won_seat: true, seat_value: payoutAmount } : {}),
            ...(bubbleProtectionVoucher ? { bubble_protection_voucher: bubbleProtectionVoucher } : {}),
            ...(killerEntry ? {
              eliminated_by_entry_id: killerEntry.id,
              eliminated_by_name: killerEntry.player_name || null,
            } : {})
          }
        })
        .eq('id', entry_id)
        .eq('tournament_id', tournamentId)
        .select(`
          *,
          profiles (id, display_name, avatar_url)
        `)
        .maybeSingle();

      if (updateError) throw updateError;

      if (!eliminated) {
        // The elimination itself succeeded (the RPC returned a row), so this is
        // only the payout write failing to find the entry. Surface the claimed
        // row rather than telling the TD the bust did not happen.
        console.warn('[eliminate.js] payout write matched no row after a successful claim', { entry_id, tournamentId });
      }

      const payoutReceipt = payoutWriteFailure ? null : await enqueueRecordedBustPayout(getSupabase(), {
        tournament, entry: eliminated, staffId: _g.id,
      });
      let winnerPayoutReceipt = null;

      // Handle bounty if applicable. Runs AFTER the race-guarded elimination
      // update so the losing side of a double-tap can never award a second
      // bounty. Scoped to this tournament so a stray entry id from another
      // tournament can never collect it.
      //
      // 2026-08-21: this used to be a bare bounties_collected += 1, which
      // recorded that a knockout happened but never what it was WORTH, so the
      // cage had no figure to pay against and a PKO head never grew.
      //   bounty : the eliminator is paid the flat tournament.bounty_amount.
      //   pko    : the eliminator is paid HALF the busted player's head in
      //            cash and the other HALF is added to their own head.
      // The whole transfer lives in tournamentBounty.js, which shares its
      // money math with the payout screens.
      let bountiesCollected = 0;
      let bountyAward = null;
      try {
        // A mystery knockout earns a pick. The pick alone increments both
        // bounties_collected and bounty_winnings, including after a reconnect.
        bountyAward = mystery ? null : await applyKnockoutBounty(getSupabase(), {
          tournament,
          tournamentId,
          bustedEntry: eliminated || entry,
          eliminatorEntryId: resolvedEliminatorEntryId
        });
        if (bountyAward?.awarded) {
          bountiesCollected = 1;
        } else if (!mystery && !bountyAward && killerEntry && !hasBounties(tournament)) {
          // Non-bounty tournament knockout tracking only. Never award
          // bounty_winnings outside hasBounties(tournament) / applyKnockoutBounty.
          // Re-read the fresh killer row AFTER commander_claim_finish_position and
          // increment bounties_collected via optimistic CAS (up to 3 bounded retries)
          // so concurrent double knockouts by the same player never lose an increment.
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const { data: freshKiller, error: freshKillerErr } = await getSupabase()
              .from('commander_tournament_entries')
              .select('id, bounties_collected')
              .eq('id', killerEntry.id)
              .eq('tournament_id', tournamentId)
              .maybeSingle();
            if (freshKillerErr || !freshKiller) {
              console.warn(
                '[eliminate.js] Fresh knockout killer lookup failed:',
                freshKillerErr?.message || 'missing row'
              );
              break;
            }
            const prevIsNull = freshKiller.bounties_collected === null || freshKiller.bounties_collected === undefined;
            const freshPrevCount = Number(freshKiller.bounties_collected || 0);
            const nextCount = freshPrevCount + 1;
            let casQuery = getSupabase()
              .from('commander_tournament_entries')
              .update({ bounties_collected: nextCount })
              .eq('id', killerEntry.id)
              .eq('tournament_id', tournamentId);
            casQuery = prevIsNull
              ? casQuery.is('bounties_collected', null)
              : casQuery.eq('bounties_collected', freshPrevCount);
            const { data: casUpdated, error: killerUpErr } = await casQuery.select('id, bounties_collected');
            if (killerUpErr) {
              console.warn('[eliminate.js] Knockout count update failed:', killerUpErr.message || killerUpErr);
              break;
            }
            if (Array.isArray(casUpdated) && casUpdated.length > 0) {
              bountiesCollected = 1;
              break;
            }
          }
        }
      } catch (bountyErr) {
        // The elimination itself already stands. A failed bounty transfer is
        // reported, never allowed to roll the bust back.
        console.warn('[eliminate.js] Bounty transfer failed:', bountyErr?.message || bountyErr);
      }

      // Non-fatal immutable audit record & Realtime table sync broadcast.
      const auditActor = await resolveAuditActor(getSupabase(), _g);
      try {
        const { error: auditErr } = await getSupabase().from('commander_audit_logs').insert({
          venue_id: tournament.venue_id,
          staff_id: auditActor.staffId,
          user_id: auditActor.userId,
          actor_type: auditActor.actorType,
          actor_name: _g?.display_name || _g?.name || 'Staff',
          action: 'tournament_player_eliminated',
          action_category: 'tournament',
          target_type: 'commander_tournament_entries',
          target_id: String(entry_id),
          target_name: entry.player_name || null,
          metadata: {
            tournament_id: tournamentId,
            table_number: entry.table_number ?? null,
            seat_number: entry.seat_number ?? null,
            finish_position: finishPosition,
            payout_amount: payoutAmount,
            eliminated_by_entry_id: killerEntry?.id || null,
            eliminated_by_name: killerEntry?.player_name || null,
            bounties_awarded: bountiesCollected,
          },
        });
        if (auditErr) {
          console.warn('[eliminate.js] audit insert warning:', auditErr.message || auditErr);
        }
      } catch (auditErr) {
        console.warn('[eliminate.js] audit insert warning:', auditErr?.message || auditErr);
      }

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: entry.table_number ?? null,
        reason: 'player_eliminated',
      });

      // Award XP if player cashed
      if (payoutAmount > 0 && entry.player_id) {
        // XP system removed
      }

      // --- Push Notification: Eliminated player ---
      if (entry.player_id) {
        fireEliminationNotification(entry.player_id, tournament, finishPosition, payoutAmount).catch(err =>
          console.warn('[eliminate.js] Push notification failed:', err.message)
        );
      }

      // --- Auto-Story: ITM milestone ---
      if (payoutAmount > 0 && entry.player_id) {
        createAutoStory(entry.player_id, 'itm', tournament, finishPosition, payoutAmount).catch(err =>
          console.warn('[eliminate.js] Auto-story failed:', err.message)
        );
      }

      // Set when the last player could not be recorded as the winner (a place-1
      // collision, or any other rejected write). Reported to the TD so the
      // finishing order is repaired before anyone is paid.
      let winnerWriteFailure = null;

      // Check if tournament should end (only 1 player left)
      if (remainingCount <= 2) {
        // Mark the winner
        // Same field definition as remainingCount above. If the last two
        // players include one who is bagged, that bagged player is the winner
        // when the other busts - searching only seated players would find
        // nobody and the tournament would never be closed out.
        const { data: winner, error: winnerLookupErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('*')
          .eq('tournament_id', tournamentId)
          // 'registered' too (2026-12-07 wave 2): commander_claim_finish_position
          // counts a registered entry in the field, so an event played without
          // a seat draw reached its last bust with the survivor still
          // 'registered'; the lookup found nobody and the event never ended.
          .in('status', LIVE_ENTRY_STATUSES)
          .neq('id', entry_id)
          .maybeSingle();

        if (winnerLookupErr) {
          console.error('[eliminate.js] winner lookup failed:', winnerLookupErr.message || winnerLookupErr);
          winnerWriteFailure = 'The Winner Could Not Be Loaded. Check The Finishing Order Before Paying Out.';
        }

        if (winner) {
          // Winner payout: exactly position 1 of the same structure + pool
          // math used above (and by payout.js), so the numbers always agree.
          // A recorded deal wins over the structure, same as for busts.
          const winnerDealRow = dealTable.find(d =>
            (d.entry_id && String(d.entry_id) === String(winner.id)) ||
            (d.player_id && winner.player_id && String(d.player_id) === String(winner.player_id))
          );
          const winnerAmount = winnerDealRow != null
            ? (Number(winnerDealRow.amount) || 0)
            : (dealTable.length > 0 && Number(winner.payout_amount) > 0
                ? Number(winner.payout_amount)
                : payoutForPosition(1));

          // uq_commander_entries_finish_position rejects a second row claiming
          // place 1. This write used to discard its error entirely, so a
          // collision would leave the event with no recorded winner and nobody
          // would be told. Surface it on the response instead.
          // 2026-12-10 (lane CMD-RPC): status, place and prize through the same
          // locked function as every other payout write; the metadata after it.
          let winnerError = null;
          let winnerRefusal = null;
          let recordedWinner = null;
          const wonAt = new Date().toISOString();
          try {
            const winnerPayout = await recordPayoutsLocked(getSupabase(), tournamentId, [{
              entry_id: String(winner.id),
              payout_amount: winnerAmount,
              payout_position: 1,
              finish_position: 1,
              status: 'winner'
            }]);
            if (winnerPayout.refused) winnerRefusal = winnerPayout.refused.body?.error || null;
          } catch (rpcErr) {
            winnerError = rpcErr;
          }
          if (!winnerError && !winnerRefusal) {
            ({ data: recordedWinner, error: winnerError } = await getSupabase()
              .from('commander_tournament_entries')
              .update({
                metadata: {
                  ...(winner.metadata || {}),
                  won_at: wonAt,
                  prize_amount: winnerAmount,
                  // Satellite: 1st place wins a seat, not a cash first prize.
                  ...(winnerDealRow == null && seatForPosition(1)
                    ? { won_seat: true, seat_value: winnerAmount }
                    : {})
                }
              })
              .eq('id', winner.id)
              .select('*').maybeSingle());
            if (!winnerError && recordedWinner) {
              winnerPayoutReceipt = await enqueueRecordedBustPayout(getSupabase(), {
                tournament, entry: recordedWinner, staffId: _g.id,
              });
            }
          }
          if (winnerRefusal) {
            winnerWriteFailure = `The Winner Could Not Be Recorded: ${winnerRefusal.message || 'Payout Refused'}`;
            console.error('[eliminate.js] winner payout refused', { tournamentId, winner_id: winner.id, refusal: winnerRefusal.code });
          }

          if (winnerError) {
            winnerWriteFailure = isUniqueViolation(winnerError)
              ? conflictMessage(winnerError, { finishPosition: 1, playerName: winner.player_name, action: 'Winner Recording' })
              : 'The Winner Could Not Be Recorded. Check The Finishing Order Before Paying Out.';
            console.error('[eliminate.js] winner write failed', {
              tournamentId, winner_id: winner.id,
              code: winnerError.code, message: winnerError.message, details: winnerError.details,
            });
          }

          // Award XP to winner
          if (winner.player_id) {
            // XP system removed
          }

          // --- Push Notification: Winner ---
          if (winner.player_id) {
            fireEliminationNotification(winner.player_id, tournament, 1, winnerAmount, true).catch(err =>
              console.warn('[eliminate.js] Winner push failed:', err.message)
            );
            createAutoStory(winner.player_id, 'winner', tournament, 1, winnerAmount).catch(err =>
              console.warn('[eliminate.js] Winner auto-story failed:', err.message)
            );
          }

          // End tournament. Skipped when the winner could not be written: an
          // event closed out with no first place is far harder to repair than
          // one left running for another tap of the button.
          if (!winnerWriteFailure) {
            noteWrite(await getSupabase()
              .from('commander_tournaments')
              .update({
                status: 'completed',
                ended_at: new Date().toISOString()
              })
              .eq('id', tournamentId), 'tournaments/[id]/eliminate:commander_tournaments.update');

            // 2026-12-07 QA sweep: season points were only written by the
            // payout-screen save and by payout.js's single-pay route, so an
            // event played out on the TD screens and paid at the cage
            // (entries/[entryId]/pay) finished with NO points for anybody,
            // not even the per-entry points. The finishing order is final
            // here, so every placed entry scores now. awardTournamentPoints
            // upserts, so a later payout-screen save cannot double count.
            await awardSeasonPointsForFinishedEvent(tournament, tournamentId);
            // Wave 2: a finished event gives its tables back to the room.
            try {
              await releaseEventTables(getSupabase(), { tournamentId, venueId: tournament.venue_id });
            } catch (relErr) {
              console.error('[eliminate.js] releasing tables failed', relErr?.message || relErr);
            }
            // B-28 (2026-12-07): the finished event counts toward the room's
            // active leagues. Idempotent; a failure never undoes the finish.
            try {
              await applyTournamentToLeagues(getSupabase(), tournamentId);
            } catch (leagueErr) {
              console.error('[eliminate.js] league standings update failed', leagueErr?.message || leagueErr);
            }
          }
        }
      }

      // --- AUTO BREAK CHECK (post-elimination) ---
      // After a bust, there may now be enough open seats to consolidate a table.
      // This only fires if the re-entry period is already over.
      //
      // IMPORTANT: Re-fetch tournament here - the status may have changed to 'completed'
      // if this was the last elimination. checkAndExecuteAutoBreak gates on status,
      // so using a stale 'running' snapshot would incorrectly try to break the winner's table.
      const { data: freshTournament, error: freshTournamentErr } = await getSupabase()
        .from('commander_tournaments')
        .select('*')
        .eq('id', tournamentId)
        .maybeSingle();
      if (freshTournamentErr) {
        console.error('[eliminate.js] fresh tournament lookup failed:', freshTournamentErr.message || freshTournamentErr);
      }

      // --- ALTERNATE AUTO-SEAT (waitlist behavior) ---
      // While registration is still open, a bust frees a seat: the
      // longest-waiting alternate is seated into it automatically before any
      // table-consolidation logic runs.
      let promotedAlternate = null;
      if (freshTournament && freshTournament.status === 'running' &&
          isWithinConfiguredRegistrationWindow(freshTournament)) {
        try {
          promotedAlternate = await promoteNextAlternate(getSupabase(), freshTournament);
          if (promotedAlternate) {
            // Record WHICH bust freed this seat. Without it, an elimination
            // undo cannot tell that the field already absorbed a replacement,
            // and restoring the busted player silently grows the field by one -
            // which then shifts every finish position the RPC hands out.
            try {
              noteWrite(await getSupabase()
                .from('commander_tournament_entries')
                .update({
                  metadata: {
                    ...(promotedAlternate.metadata || {}),
                    promoted_for_entry: entry_id,
                    promoted_at: new Date().toISOString()
                  }
                })
                .eq('id', promotedAlternate.id)
                .eq('tournament_id', tournamentId), 'tournaments/[id]/eliminate:commander_tournament_entries.update');
            } catch (stampErr) {
              // Non-fatal: the seat is already taken and the bust is recorded.
              console.warn('[eliminate] could not stamp promoted alternate:', stampErr?.message || stampErr);
            }

            // The queue advanced. Tell the next few where they now stand.
            // Fire and forget: the bust is already recorded and a push outage
            // must not turn a successful elimination into a 500.
            notifyNextAlternates(getSupabase(), freshTournament);

            await logAction({ action: 'promote_alternate_auto', category: 'tournament' }, {
              venueId: freshTournament.venue_id,
              staffId: auditActor.staffId,
              userId: auditActor.userId,
              actorType: auditActor.actorType,
              targetId: promotedAlternate.id,
              targetType: 'commander_tournament_entries',
              targetName: promotedAlternate.player_name || 'Player',
              metadata: {
                tournament_id: tournamentId,
                table_number: promotedAlternate.table_number,
                seat_number: promotedAlternate.seat_number
              },
              req
            });

            if (promotedAlternate.table_number != null) {
              broadcastTableSync({
                venueId: freshTournament.venue_id,
                tournamentId,
                tableNumber: promotedAlternate.table_number,
                reason: 'alternate_promoted',
              });
            }
          }
        } catch (altErr) {
          console.warn('[eliminate.js] Alternate auto-seat failed:', altErr.message);
        }
      }

      const autoBreakResult = freshTournament?.status !== 'completed'
        ? await checkAndExecuteAutoBreak(tournamentId, freshTournament || tournament)
        : null;

      if (autoBreakResult && autoBreakResult.executed !== false) {
        const breakTables = new Set();
        if (autoBreakResult.break_table != null) breakTables.add(Number(autoBreakResult.break_table));
        for (const m of Array.isArray(autoBreakResult.moves) ? autoBreakResult.moves : []) {
          if (m?.from_table != null) breakTables.add(Number(m.from_table));
          if (m?.to_table != null) breakTables.add(Number(m.to_table));
        }
        for (const r of Array.isArray(autoBreakResult.receipts) ? autoBreakResult.receipts : []) {
          if (r?.from_table != null) breakTables.add(Number(r.from_table));
          if (r?.to_table != null) breakTables.add(Number(r.to_table));
        }
        for (const tblNum of breakTables) {
          if (Number.isInteger(tblNum) && tblNum > 0) {
            broadcastTableSync({
              venueId: (freshTournament || tournament).venue_id,
              tournamentId,
              tableNumber: tblNum,
              reason: 'auto_table_break',
            });
          }
        }
      }


      let activeTourney = freshTournament || tournament;
      if (autoBreakResult && autoBreakResult.executed !== false && activeTourney?.status !== 'completed') {
        const { data: postBreakTourney, error: postBreakErr } = await getSupabase()
          .from('commander_tournaments')
          .select('*')
          .eq('id', tournamentId)
          .maybeSingle();
        if (postBreakErr) {
          console.warn('[eliminate.js] post-break tournament reload warning:', postBreakErr.message || postBreakErr);
        } else if (postBreakTourney) {
          activeTourney = postBreakTourney;
        }
      }

      // --- MILESTONE AUTO-PAUSE & IN-THE-MONEY TRACKING (Item #6) ---
      const playersRemainingNow = Math.max(0, (remainingCount - 1) + (promotedAlternate ? 1 : 0));
      const placesPaid = resolvePlacesPaid(activeTourney);
      const reachedInTheMoney = Boolean(placesPaid > 0 && playersRemainingNow === placesPaid);
      let autoPaused = false;
      let autoPauseReason = null;
      let handForHandActivated = false;

      if (activeTourney && activeTourney.status !== 'completed') {
        let venueAutoPauseRules = {};
        if (activeTourney.venue_id != null) {
          try {
            const { data: vSettingsRow, error: vSettingsErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('desk_customization')
              .eq('venue_id', activeTourney.venue_id)
              .maybeSingle();
            if (vSettingsErr) {
              console.warn('[eliminate.js] venue auto-pause rules lookup warning:', vSettingsErr.message || vSettingsErr);
            } else if (
              vSettingsRow?.desk_customization?.tc_config?.auto_pause_rules
              && typeof vSettingsRow.desk_customization.tc_config.auto_pause_rules === 'object'
              && !Array.isArray(vSettingsRow.desk_customization.tc_config.auto_pause_rules)
            ) {
              venueAutoPauseRules = vSettingsRow.desk_customization.tc_config.auto_pause_rules;
            }
          } catch (vRuleErr) {
            console.warn('[eliminate.js] venue auto-pause rules exception:', vRuleErr?.message || vRuleErr);
          }
        }

        const buildMilestoneClockMutation = (tourneySnap) => {
          const snapSettings = (tourneySnap?.settings && typeof tourneySnap.settings === 'object')
            ? tourneySnap.settings
            : {};
          const tourneyRules = (
            snapSettings.auto_pause_rules
            && typeof snapSettings.auto_pause_rules === 'object'
            && !Array.isArray(snapSettings.auto_pause_rules)
          ) ? snapSettings.auto_pause_rules : {};
          const rules = { ...venueAutoPauseRules, ...tourneyRules };
          const prevClock = (snapSettings.clock_state && typeof snapSettings.clock_state === 'object')
            ? snapSettings.clock_state
            : {};
          const nowIso = new Date().toISOString();

          const shouldStampItm = Boolean(reachedInTheMoney && !prevClock.itm_reached_at);
          let triggerPause = false;
          let reason = null;
          let actorLabel = 'Auto-Pause';
          let activateH4h = false;
          const extraClockFields = {};

          if (['running', 'hand_for_hand'].includes(tourneySnap?.status) && prevClock.isRunning !== false) {
            const completedRedraws = Array.isArray(prevClock.completed_redraw_pauses)
              ? prevClock.completed_redraw_pauses.map(Number).filter(Number.isFinite)
              : [];
            const redrawTargets = Array.isArray(rules.redraw_at_players)
              ? rules.redraw_at_players.map(Number).filter(Number.isFinite)
              : [];
            const stopPct = Number(rules.stop_at_players_pct) || 0;
            const stopPlayersTarget = (stopPct > 0 && totalEntries > 0)
              ? Math.max(1, Math.ceil((totalEntries * stopPct) / 100))
              : 0;

            if (
              rules.on_bubble === true
              && placesPaid > 0
              && playersRemainingNow === placesPaid + 1
              && !prevClock.bubble_auto_paused
            ) {
              triggerPause = true;
              activateH4h = true;
              reason = 'Stone Bubble - Hand For Hand';
              actorLabel = 'Auto-Pause (Stone Bubble)';
              extraClockFields.hand_for_hand = true;
              extraClockFields.hand_for_hand_started_at = prevClock.hand_for_hand_started_at || nowIso;
              extraClockFields.bubble_auto_paused = true;
            } else if (
              redrawTargets.includes(playersRemainingNow)
              && !completedRedraws.includes(playersRemainingNow)
            ) {
              triggerPause = true;
              reason = `Table Redraw (${playersRemainingNow} Players)`;
              actorLabel = 'Auto-Pause (Table Redraw)';
              extraClockFields.completed_redraw_pauses = [...completedRedraws, playersRemainingNow];
            } else if (
              stopPlayersTarget > 0
              && playersRemainingNow <= stopPlayersTarget
              && !prevClock.bag_pct_auto_paused
            ) {
              triggerPause = true;
              reason = 'Day 1 Bag And Tag Target Reached';
              actorLabel = 'Auto-Pause (Day 1 Target)';
              extraClockFields.bag_pct_auto_paused = true;
            }
          }

          if (!triggerPause && !shouldStampItm) return null;

          const nextClockState = {
            ...prevClock,
            ...(shouldStampItm ? { itm_reached_at: nowIso } : {}),
            ...extraClockFields,
          };

          if (triggerPause) {
            const prevHistory = Array.isArray(prevClock.pause_history) ? prevClock.pause_history : [];
            nextClockState.isRunning = false;
            nextClockState.levelStartedAt = prevClock.levelStartedAt || nowIso;
            nextClockState.pausedAt = nowIso;
            nextClockState.pause_started_at = nowIso;
            nextClockState.pausedDuration = prevClock.pausedDuration || 0;
            nextClockState.pause_reason = reason;
            nextClockState.estimated_resume_at = null;
            nextClockState.pre_break_status = activateH4h ? 'hand_for_hand' : tourneySnap.status;
            nextClockState.pause_history = [
              ...prevHistory.slice(-24),
              {
                pausedAt: nowIso,
                resumedAt: null,
                reason,
                durationSeconds: null,
                actor: actorLabel,
              },
            ];
          }

          return {
            triggerPause,
            reason,
            activateH4h,
            rpcPayload: {
              p_tournament_id: tournamentId,
              p_clock_state: nextClockState,
              p_updates: triggerPause ? { status: 'paused' } : {},
              p_expected: {
                clock_state: snapSettings.clock_state ?? null,
                status: tourneySnap.status,
                current_level: tourneySnap.current_level ?? null,
              },
              p_actor_id: auditActor.staffId ?? null,
              p_actor_name: _g?.display_name || _g?.name || actorLabel,
              p_action: triggerPause ? 'pause' : 'itm_reached',
            },
          };
        };

        try {
          let mutation = buildMilestoneClockMutation(activeTourney);
          if (mutation) {
            let rpcRes = await getSupabase().rpc('commander_record_clock_correction', mutation.rpcPayload);
            if (isStaleWrite(rpcRes.error)) {
              const { data: retryTourney, error: retryErr } = await getSupabase()
                .from('commander_tournaments')
                .select('*')
                .eq('id', tournamentId)
                .maybeSingle();
              if (retryErr) {
                console.warn('[eliminate.js] milestone retry lookup warning:', retryErr.message || retryErr);
              } else if (retryTourney) {
                activeTourney = retryTourney;
                mutation = buildMilestoneClockMutation(retryTourney);
                if (mutation) {
                  rpcRes = await getSupabase().rpc('commander_record_clock_correction', mutation.rpcPayload);
                } else {
                  rpcRes = { data: null, error: null };
                }
              }
            }
            if (rpcRes.error) {
              console.warn('[eliminate.js] commander_record_clock_correction warning:', rpcRes.error.message || rpcRes.error);
            } else if (mutation) {
              autoPaused = mutation.triggerPause;
              autoPauseReason = mutation.reason;
              handForHandActivated = mutation.activateH4h;
              if (mutation.triggerPause) {
                broadcastTableSync({
                  venueId: activeTourney.venue_id,
                  tournamentId,
                  tableNumber: null,
                  reason: 'milestone_auto_pause',
                });
              }
            }
          }
        } catch (milestoneErr) {
          console.warn('[eliminate.js] milestone auto-pause warning:', milestoneErr?.message || milestoneErr);
        }
      }

      let milestoneQualifiers;
      if (
        String(activeTourney?.tournament_type || '').toLowerCase() === 'satellite'
        && Number(activeTourney?.settings?.milestone_chip_target) > 0
      ) {
        try {
          const { rows: liveSatEntries } = await readAllPages(
            () => getSupabase()
              .from('commander_tournament_entries')
              .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
              .eq('tournament_id', tournamentId)
              .in('status', LIVE_ENTRY_STATUSES),
            { maxRows: 50000 }
          );
          milestoneQualifiers = detectMilestoneQualifiers(
            liveSatEntries || [],
            Number(activeTourney.settings.milestone_chip_target)
          );
        } catch (msErr) {
          console.warn('[eliminate.js] milestone qualifiers lookup warning:', msErr?.message || msErr);
        }
      }

      // Wave 4: 1-Tap Busted -> Cash Game Waitlist & Express Re-Entry / Payout Offer
      let activeVenueCashGames = [];
      if (activeTourney?.venue_id != null) {
        try {
          const { data: cgRows, error: cgErr } = await getSupabase()
            .from('commander_games')
            .select('id, venue_id, game_type, stakes, max_players, current_players, status')
            .eq('venue_id', activeTourney.venue_id)
            .neq('status', 'closed')
            .limit(50);
          if (cgErr) {
            console.warn('[eliminate.js] cash games conversion lookup warning:', cgErr.message || cgErr);
          } else if (Array.isArray(cgRows)) {
            activeVenueCashGames = cgRows.map((g) => ({
              ...g,
              open_seats: g?.open_seats !== undefined
                ? Number(g.open_seats) || 0
                : Math.max(0, (Number(g?.max_players) || 9) - (Number(g?.current_players) || 0)),
              waitlist_count: Number(g?.waitlist_count ?? g?.waiting_count ?? 0) || 0,
            }));
          }
        } catch (cgCatchErr) {
          console.warn('[eliminate.js] cash games conversion lookup skipped:', cgCatchErr?.message || cgCatchErr);
        }
      }
      const lateRegOpenNow = Boolean(
        activeTourney
        && activeTourney.status !== 'completed'
        && isWithinConfiguredRegistrationWindow(activeTourney)
      );
      const canReenterNow = Boolean(
        lateRegOpenNow
        && (activeTourney?.allows_rebuys || activeTourney?.settings?.allows_reentry !== false)
      );
      const bustConversionOffer = buildBustToCashConversionOffer({
        tournament: activeTourney,
        bustedEntry: eliminated || claim.entry || entry,
        cashGames: activeVenueCashGames,
        canReenter: canReenterNow,
        lateRegOpen: lateRegOpenNow,
        payoutAmount,
        finishPosition,
      });

      return res.status(200).json({
        success: true,
        data: {
          // Fall back to the row the atomic claim returned if the payout write
          // could not re-read it, so the client always gets the busted entry.
          entry: eliminated || claim.entry,
          finishPosition,
          payoutAmount,
          // Set when the payout could not be recorded under the prize pool
          // lock (the bust itself is recorded). Null otherwise.
          payoutWriteFailure,
          payout_receipt: payoutReceipt?.job || null,
          payout_receipt_warning: payoutReceipt?.error || winnerPayoutReceipt?.error || null,
          winner_payout_receipt: winnerPayoutReceipt?.job || null,
          inTheMoney: payoutAmount > 0,
          // Satellite: this finish won a seat worth payoutAmount.
          wonSeat,
          bountiesAwarded: bountiesCollected,
          eliminated_by: killerEntry ? {
            entry_id: killerEntry.id,
            player_name: killerEntry.player_name || null,
            seat_number: killerEntry.seat_number ?? null,
          } : undefined,
          // Bounty / PKO detail so the TD can read the knockout out loud and
          // the cage knows what to hand over.
          bounty: bountyAward ? {
            mode: bountyAward.mode,
            awarded: bountyAward.awarded,
            cash: bountyAward.cash,
            to_head: bountyAward.to_head,
            head_claimed: bountyAward.head_claimed,
            eliminator_bounty_value: bountyAward.eliminator_bounty_value,
            eliminator_bounty_winnings: bountyAward.eliminator_bounty_winnings
          } : undefined,
          remainingPlayers: remainingCount - 1,
          auto_paused: autoPaused,
          auto_pause_reason: autoPauseReason,
          hand_for_hand_activated: handForHandActivated,
          in_the_money: reachedInTheMoney,
          // Present only when the last player could not be recorded as the
          // winner. The tournament is deliberately left open in that case.
          winner_warning: winnerWriteFailure || undefined,
          // Present when a waiting alternate was auto-seated into the freed seat
          promoted_alternate: promotedAlternate ? {
            entry_id: promotedAlternate.id,
            player_name: promotedAlternate.player_name,
            table_number: promotedAlternate.table_number,
            seat_number: promotedAlternate.seat_number
          } : undefined,
          // Included when a table was automatically broken - frontend uses this to print receipts
          auto_break: autoBreakResult || undefined,
          bust_conversion_offer: bustConversionOffer,
          ...(bubbleProtectionAward ? { bubble_protection_award: bubbleProtectionAward } : {}),
          ...(milestoneQualifiers !== undefined ? { milestone_qualifiers: milestoneQualifiers } : {})
        }
      });
    } catch (error) {
      console.warn('Eliminate player error:', error);
      // A unique violation anywhere in the bust path is a finishing-order or
      // seat collision, not a server fault.
      if (isUniqueViolation(error)) {
        return res.status(409).json({ success: false, error: conflictError(error, { action: 'Elimination' }) });
      }
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

// Field size: every non-cancelled entry (re-entries count as fresh entries).
async function getTotalEntries(tournamentId) {
  const { count, error } = await getSupabase()
    .from('commander_tournament_entries')
    .select('id', { count: 'exact', head: true })
    .eq('tournament_id', tournamentId)
    .neq('status', 'cancelled');

  if (error) {
    console.error('[eliminate] total entries read failed', {
      tournamentId, code: error.code, message: error.message
    });
    throw error;
  }

  return count || 0;
}

async function getTotalRebuys(tournamentId) {
  // Paged across all entries (r4 sweep): PostgREST caps single reads at 1,000
  // rows, so a single .limit(5000) silently undercounted rebuys on big fields.
  let data;
  try {
    ({ rows: data } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('id, rebuy_count')
        .eq('tournament_id', tournamentId),
      { maxRows: 50000 }
    ));
  } catch (error) {
    console.error('[eliminate] rebuy total read failed', {
      tournamentId, code: error.code, message: error.message
    });
    throw error;
  }

  return data?.reduce((sum, e) => sum + (e.rebuy_count || 0), 0) || 0;
}

async function getTotalAddons(tournamentId) {
  const { count, error } = await getSupabase()
    .from('commander_tournament_entries')
    .select('*', { count: 'exact', head: true })
    .eq('tournament_id', tournamentId)
    .eq('addon_taken', true);

  if (error) {
    console.error('[eliminate] total addons read failed', {
      tournamentId, code: error.code, message: error.message
    });
    throw error;
  }

  return count || 0;
}

// --- Push Notification Helper ---
async function fireEliminationNotification(playerId, tournament, position, payout, isWinner = false) {
  if (!isOneSignalConfigured()) return;

  const tournamentName = tournament.name || 'Tournament';
  let title, message;

  if (isWinner) {
    title = 'Tournament Winner!';
    message = payout
      ? `Congratulations! You Won ${tournamentName}! Prize: $${payout.toLocaleString()}`
      : `Congratulations! You Won ${tournamentName}!`;
  } else if (payout > 0) {
    title = 'In The Money!';
    message = `You Finished ${addOrdinalSuffix(position)} In ${tournamentName} And Won $${payout.toLocaleString()}!`;
  } else {
    title = 'Tournament Result';
    message = `Thanks For Playing ${tournamentName}! You Finished ${addOrdinalSuffix(position)}.`;
  }

  await sendPushNotification({
    externalUserIds: [playerId],
    title,
    message,
    url: `/hub/commander/tournament/${tournament.id}/my-status`,
    data: { type: 'tournament_elimination', tournament_id: tournament.id, position, payout }
  });
}

// --- Auto-Story Helper ---
async function createAutoStory(playerId, storyType, tournament, position, payout) {
  const contentMap = {
    itm: payout
      ? `IN THE MONEY! Finished ${addOrdinalSuffix(position)} In ${tournament.name}, $${payout.toLocaleString()}`
      : `IN THE MONEY! Cashed In ${tournament.name}!`,
    winner: payout
      ? `I WON ${tournament.name}! $${payout.toLocaleString()}`
      : `I WON ${tournament.name}!`
  };

  const gradients = {
    itm: 'var(--sd-cobalt, #1054AE)',
    winner: 'var(--sd-cobalt, #1054AE)'
  };

  // link_url ties the story to the event it is about. Two reasons, both real:
  // the story becomes clickable through to the public tournament page, AND an
  // elimination UNDO can find this row again. Until now the insert carried no
  // reference of any kind to the tournament or the entry, so a bust reversed
  // thirty seconds later left "IN THE MONEY! Finished 5th" permanently on that
  // player's public feed with nothing able to retract it.
  noteWrite(await getSupabase()
    .from('social_stories')
    .insert({
      author_id: playerId,
      content: contentMap[storyType] || `Playing In ${tournament.name}`,
      media_type: 'text',
      background_color: gradients[storyType] || gradients.itm,
      link_url: `/commander/tournaments/${tournament.id}/public`
    }), 'tournaments/[id]/eliminate:social_stories.insert');
}

function addOrdinalSuffix(n) {
  if (!n) return '';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
