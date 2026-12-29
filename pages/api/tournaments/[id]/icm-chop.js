// @ts-check
/**
 * Built-In Final-Table ICM & Chip-Chop API (P5-10)
 * POST /api/commander/tournaments/[id]/icm-chop
 *
 * Modes:
 *   - `preview`: Computes exact Malmuth-Harville ICM + Chip-Chop payouts,
 *     reconciles entered chips against expected chips in play, and flags W-2G
 *     threshold payouts (>= $5,000 net win). Rejects 409 NOT_IN_THE_MONEY if
 *     the tournament is not active/paused/final_table or remaining > paidPlaces.
 *   - `commit`: Restricted to TD / Floor / Manager / Owner / Admin. Persists
 *     locked agreement into `commander_tournament_chop_agreements`, updates
 *     agreed entry payouts & W-2G metadata, and writes an audit record.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import {
  computeIcmPayouts,
  computeChipChopPayouts,
  validateChipsInPlay,
  isInTheMoneyForIcm,
} from '../../../../src/lib/commander/icmCalculator';

const PREVIEW_ROLES = ['owner', 'manager', 'floor', 'td', 'dealer', 'admin'];
const COMMIT_ROLES = ['owner', 'manager', 'floor', 'td', 'admin'];
const ACTIVE_ENTRY_STATUSES = new Set(['active', 'seated', 'registered']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/icm-chop');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveRemainingPrizes(tournament, bodyPrizes, remainingCount) {
  if (Array.isArray(bodyPrizes) && bodyPrizes.length >= remainingCount) {
    return bodyPrizes.slice(0, remainingCount).map((v) => Math.max(0, Number(v) || 0));
  }
  const structure = Array.isArray(tournament?.payout_structure) ? tournament.payout_structure : [];
  const prizePool = Number(tournament?.actual_prizepool || tournament?.guaranteed_pool || 0);
  if (structure.length >= remainingCount) {
    return structure.slice(0, remainingCount).map((slot) => {
      if (typeof slot === 'number') return Math.max(0, slot);
      if (Number(slot?.amount) > 0) return Number(slot.amount);
      if (Number(slot?.percentage) > 0 && prizePool > 0) {
        return Math.round((prizePool * Number(slot.percentage)) / 100);
      }
      return 0;
    });
  }
  return [];
}

function resolvePaidPlaces(tournament, bodyPaidPlaces, bodyPrizes) {
  if (Number.isInteger(Number(bodyPaidPlaces)) && Number(bodyPaidPlaces) > 0) {
    return Number(bodyPaidPlaces);
  }
  if (Array.isArray(tournament?.payout_structure) && tournament.payout_structure.length > 0) {
    return tournament.payout_structure.length;
  }
  if (Number.isInteger(Number(tournament?.paying_places)) && Number(tournament.paying_places) > 0) {
    return Number(tournament.paying_places);
  }
  if (Array.isArray(bodyPrizes) && bodyPrizes.length > 0) {
    return bodyPrizes.length;
  }
  return 0;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Is Supported On ICM Chop Endpoint' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, PREVIEW_ROLES, 'ICM Chop Calculator')) return;

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const mode = String(body.mode || 'preview').trim().toLowerCase();
    if (mode !== 'preview' && mode !== 'commit') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Mode Must Be Preview Or Commit' },
      });
    }

    if (mode === 'commit' && denyUnlessRole(res, staff, COMMIT_ROLES, 'Commit ICM Chop Deal')) {
      return;
    }

    const supabase = getSupabase();
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, buyin_amount, buyin_fee, starting_chips, rebuy_chips, addon_chips, actual_prizepool, guaranteed_pool, payout_structure, players_remaining, paying_places')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'ICM Chop Calculator')) return;

    const { data: entriesRaw, error: eErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, status, current_chips, seat_number, table_number, rebuy_count, addon_taken, total_invested, metadata')
      .eq('tournament_id', tournamentId);

    if (eErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament Entries' },
      });
    }

    const allEntries = Array.isArray(entriesRaw) ? entriesRaw : [];
    const activeEntries = allEntries.filter((e) => ACTIVE_ENTRY_STATUSES.has(String(e.status || '').toLowerCase()));
    const submittedPlayers = Array.isArray(body.players) ? body.players : [];

    const remainingPlayersCount = submittedPlayers.length > 0
      ? submittedPlayers.length
      : (activeEntries.length || Number(tournament.players_remaining) || 0);
    const paidPlaces = resolvePaidPlaces(tournament, body.paid_places, body.remaining_prizes);

    if (!isInTheMoneyForIcm({
      remainingPlayers: remainingPlayersCount,
      paidPlaces,
      status: tournament.status,
    })) {
      return res.status(409).json({
        success: false,
        code: 'NOT_IN_THE_MONEY',
        error: {
          code: 'NOT_IN_THE_MONEY',
          message: 'ICM Chop Is Only Available While The Tournament Is Active And Players Are In The Money',
        },
        details: {
          status: tournament.status,
          remaining_players: remainingPlayersCount,
          paid_places: paidPlaces,
        },
      });
    }

    const entryById = new Map(allEntries.map((e) => [String(e.id), e]));
    const defaultBuyIn = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);

    const players = (submittedPlayers.length > 0 ? submittedPlayers : activeEntries).map((p, idx) => {
      const entryId = String(p.entry_id || p.entryId || p.id || `slot-${idx + 1}`);
      const dbEntry = entryById.get(entryId);
      const chips = Number(p.chips ?? p.current_chips ?? dbEntry?.current_chips ?? 0);
      const buyIn = Number(p.buy_in ?? p.buyIn ?? dbEntry?.total_invested ?? defaultBuyIn) || 0;
      return {
        entryId,
        playerId: p.player_id || p.playerId || dbEntry?.player_id || null,
        playerName: String(p.player_name || p.playerName || dbEntry?.player_name || `Player ${idx + 1}`).trim(),
        seatNumber: p.seat_number ?? p.seatNumber ?? dbEntry?.seat_number ?? null,
        tableNumber: p.table_number ?? p.tableNumber ?? dbEntry?.table_number ?? null,
        chips,
        buyIn,
      };
    });

    const remainingPrizes = resolveRemainingPrizes(tournament, body.remaining_prizes, players.length);
    if (remainingPrizes.length < players.length || remainingPrizes.reduce((a, b) => a + b, 0) <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Remaining Prizes Must Be Provided And Positive' },
      });
    }

    // Compute expected chips in play from opening stacks + rebuys + add-ons (or explicit override)
    const computedExpectedChips = allEntries.reduce((sum, e) => {
      if (String(e.status || '').toLowerCase() === 'cancelled') return sum;
      const start = Number(tournament.starting_chips) || 0;
      const rebuys = (Number(e.rebuy_count) || 0) * (Number(tournament.rebuy_chips) || start);
      const addon = e.addon_taken ? (Number(tournament.addon_chips) || 0) : 0;
      return sum + start + rebuys + addon;
    }, 0);
    const expectedTotalChips = Number(body.expected_total_chips ?? computedExpectedChips) || 0;
    const tolerancePct = Number(body.tolerance_pct ?? 2);

    const chipValidation = validateChipsInPlay({
      enteredStacks: players.map((p) => p.chips),
      expectedTotalChips,
      tolerancePct,
    });

    const saveForFirst = Math.max(0, Number(body.save_for_first ?? body.saveForFirst ?? 0) || 0);
    const precision = body.precision === 'cents' ? 'cents' : 'dollars';

    let icm;
    let chipChop;
    try {
      icm = computeIcmPayouts({ players, remainingPrizes, saveForFirst, precision });
      chipChop = computeChipChopPayouts({ players, remainingPrizes, saveForFirst, precision });
    } catch (calcErr) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: calcErr.message || 'Invalid ICM Calculation Inputs' },
      });
    }

    if (mode === 'preview') {
      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          tournament_name: tournament.name,
          status: tournament.status,
          in_the_money: true,
          remaining_players: players.length,
          paid_places: paidPlaces,
          remaining_prizes: remainingPrizes,
          save_for_first: saveForFirst,
          chip_validation: chipValidation,
          icm,
          chip_chop: chipChop,
        },
      });
    }

    // mode === 'commit'
    const tdOverrideReason = String(body.td_override_reason || '').trim();
    if (chipValidation.requiresTdOverride && tdOverrideReason.length < 5) {
      return res.status(400).json({
        success: false,
        code: 'CHIP_VARIANCE_OVERRIDE_REQUIRED',
        error: {
          code: 'CHIP_VARIANCE_OVERRIDE_REQUIRED',
          message: 'Chip Count Variance Exceeds Tolerance; A TD Override Reason Is Required To Commit',
        },
        details: { chip_validation: chipValidation },
      });
    }

    const dealMethod = body.deal_method === 'chip_chop' ? 'chip_chop' : 'icm';
    const selected = dealMethod === 'chip_chop' ? chipChop : icm;
    const payoutVector = selected.players.map((p, idx) => ({
      position: idx + 1,
      entry_id: p.entryId,
      player_id: p.playerId,
      player_name: p.playerName,
      chips: p.chips,
      amount: p.payout,
      amount_cents: Math.round(p.payout * 100),
      w2g_required: p.w2gRequired,
      net_win: p.netWin,
    }));

    const agreementHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({
        v: 1,
        tournament_id: tournamentId,
        venue_id: tournament.venue_id,
        deal_method: dealMethod,
        distributable_pool: selected.distributablePool,
        left_to_play_amount: selected.saveForFirst,
        payout_vector: payoutVector,
      }))
      .digest('hex');

    const nowIso = new Date().toISOString();
    const { data: agreement, error: insErr } = await supabase
      .from('commander_tournament_chop_agreements')
      .insert({
        tournament_id: tournamentId,
        venue_id: tournament.venue_id,
        deal_method: dealMethod,
        distributable_pool: selected.distributablePool,
        left_to_play_amount: selected.saveForFirst,
        payout_vector: payoutVector,
        player_consents: Array.isArray(body.player_consents) ? body.player_consents : [],
        agreement_hash: agreementHash,
        approved_by_staff_id: staff.id ? String(staff.id) : null,
        approved_by_name: staff.display_name || staff.name || null,
        status: 'locked',
        locked_at: nowIso,
      })
      .select('id, agreement_hash, deal_method, distributable_pool, left_to_play_amount, status, locked_at')
      .maybeSingle();

    if (insErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Persist ICM Chop Agreement' },
      });
    }

    // Update each remaining entry with agreed payout & W-2G flag
    for (const p of selected.players) {
      const dbEntry = entryById.get(String(p.entryId));
      if (!dbEntry) continue;
      const existingMeta = dbEntry.metadata && typeof dbEntry.metadata === 'object' ? dbEntry.metadata : {};
      const { error: entryUpdErr } = await supabase
        .from('commander_tournament_entries')
        .update({
          current_chips: p.chips,
          payout_amount: p.payout,
          metadata: {
            ...existingMeta,
            chop_w2g_required: p.w2gRequired,
            icm_chop: {
              agreement_id: agreement?.id || null,
              agreement_hash: agreementHash,
              deal_method: dealMethod,
              locked_at: nowIso,
              save_for_first: selected.saveForFirst,
              td_override_reason: tdOverrideReason || null,
            },
          },
        })
        .eq('id', dbEntry.id)
        .eq('tournament_id', tournamentId);
      if (entryUpdErr) {
        console.warn('[icm-chop] entry payout update failed:', entryUpdErr.message || entryUpdErr);
      }
    }

    try {
      await logAction(
        { action: 'tournament_icm_chop_committed', category: 'tournament' },
        {
          venueId: tournament.venue_id,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'tournament',
          targetId: tournamentId,
          metadata: {
            agreement_id: agreement?.id || null,
            agreement_hash: agreementHash,
            deal_method: dealMethod,
            remaining_players: selected.players.length,
            distributable_pool: selected.distributablePool,
            save_for_first: selected.saveForFirst,
            chip_validation: chipValidation,
            td_override_reason: tdOverrideReason || null,
          },
        },
      );
    } catch {
      // Non-fatal audit write failure
    }

    return res.status(200).json({
      success: true,
      data: {
        agreement: agreement || {
          agreement_hash: agreementHash,
          deal_method: dealMethod,
          distributable_pool: selected.distributablePool,
          left_to_play_amount: selected.saveForFirst,
          status: 'locked',
          locked_at: nowIso,
        },
        selected,
        icm,
        chip_chop: chipChop,
        chip_validation: chipValidation,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'ICM Chop Calculation Failed' },
    });
  }
}
