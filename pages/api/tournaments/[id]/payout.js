/**
 * Tournament Payout API - Enhanced with Auto-Calculation & Live Override
 * GET /api/commander/tournaments/:id/payout - Get payouts (saved or auto-calc)
 * POST /api/commander/tournaments/:id/payout - Save individual payout or final overrides
 * PUT /api/commander/tournaments/:id/payout - Save bulk final payouts (override mode)
 */
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { parsePayoutStructure } from '../../../../src/lib/parseBlindStructure';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { notifySeatTables } from '../../../../src/lib/commander/seatTableSync';
import { applyTournamentToLeagues } from '../../../../src/lib/commander/leagueStandings';
import { roundPayoutsToDenomination } from '../../../../src/lib/commander/payoutRounding';
// W-2G is assessed on NET winnings (payout minus THAT ENTRY's own buy-in), not
// gross. See src/lib/commander/taxEvents.js for the rule and why one entry is
// one wager.
import { recordTournamentTaxEvent } from '../../../../src/lib/commander/taxEvents';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { isUniqueViolation } from '../../../../src/lib/commander/dbErrors';
import { businessDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { sendSMS, isTwilioConfigured } from '../../../../src/lib/commander/twilio';
import { sendPushNotification, isOneSignalConfigured } from '../../../../src/lib/commander/pushNotifications';
import { publishVenueSocialEvent } from '../../../../src/lib/commander/socialAutoPost';
import {
  evaluateW2GTournamentPayout,
  evaluateTournamentPayoutCompliance,
} from '../../../../src/lib/commander/complianceGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import {
  calculateIcmDeal,
  calculateSatellitePayouts as calculateWave3SatellitePayouts,
  detectMilestoneQualifiers,
  buildTaxComplianceFormsSummary,
  reconcileSplitTenderSettlement,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  buildFinalTableDealComparison,
  buildPreFinalTableActionSwaps,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';

// 2026-12-10 route audit (CMD-B). Recording what a place is paid, saving a
// deal and clearing one were open to every staff session: a dealer, brush or
// security session could write any payout amount onto any entry, and the cage
// then pays what is recorded (entries/[entryId]/pay caps at this amount).
// The screens that send these are the Tournament Director pages (owner,
// manager, dual rate, floor) and the TD Results page the cage works from
// (cashier), so the route now answers the same roles.
const PAYOUT_WRITE_ROLES = [...CASHIER_VIEW_ROLES, 'td'];
const DEAL_APPROVER_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'td'];

/**
 * Non-blocking Automated ITM Payout Cage-Window Slip Dispatch.
 * Sends SMS (when Twilio is configured and entry has player_phone), push
 * (when OneSignal is configured and entry has player_id), and records in-app
 * notification rows for cashable finishes. Never throws or blocks payouts.
 */
export async function dispatchPayoutSlips(supabase, { tournament, tournamentId, entries }) {
  try {
    const list = (Array.isArray(entries) ? entries : []).filter((e) => {
      const amt = Number(e?.payout_amount) || 0;
      const place = Number(e?.finish_position || e?.payout_position) || 0;
      return amt > 0 && place > 0;
    });
    if (list.length === 0) return 0;

    const smsReady = isTwilioConfigured();
    const pushReady = isOneSignalConfigured();
    const nowIso = new Date().toISOString();
    const tournamentName = tournament?.name || 'Tournament';

    const dispatchedIds = new Set();
    const deliveryTasks = [];
    const inAppRows = [];

    for (const e of list) {
      const entryKey = e.id || `${e.player_id || e.player_name || 'entry'}-${e.finish_position || e.payout_position}`;
      const place = Number(e.finish_position || e.payout_position);
      const amount = Math.round(Number(e.payout_amount) || 0);
      const title = `ITM Payout Ready — Place #${place}`;
      const message = `Place #${place} — $${amount.toLocaleString()} Ready At Cage Window (${tournamentName}).`;

      if (smsReady && e.player_phone) {
        deliveryTasks.push(
          sendSMS(e.player_phone, message)
            .then((smsRes) => {
              if (smsRes?.success) dispatchedIds.add(entryKey);
            })
            .catch((err) => {
              console.warn('[payout] ITM payout SMS failed:', err?.message || err);
            })
        );
      }

      if (pushReady && e.player_id) {
        deliveryTasks.push(
          sendPushNotification({
            externalUserIds: [e.player_id],
            title,
            message,
            url: `/hub/commander/tournament/${tournamentId}/my-status`,
            data: {
              type: 'itm_payout_slip',
              tournament_id: tournamentId,
              place,
              amount
            }
          })
            .then((pushRes) => {
              if (pushRes?.success) dispatchedIds.add(entryKey);
            })
            .catch((err) => {
              console.warn('[payout] ITM payout push failed:', err?.message || err);
            })
        );
      }

      if (e.player_id) {
        inAppRows.push({
          entryKey,
          row: {
            player_id: e.player_id,
            venue_id: tournament?.venue_id ?? null,
            notification_type: 'custom',
            title,
            message,
            channel: pushReady ? 'push' : (smsReady && e.player_phone ? 'sms' : 'in_app'),
            status: 'sent',
            sent_at: nowIso,
            metadata: {
              tournament_id: tournamentId,
              tournament_name: tournamentName,
              sub_type: 'itm_payout_slip',
              place,
              amount
            }
          }
        });
      }
    }

    if (deliveryTasks.length > 0) {
      await Promise.allSettled(deliveryTasks);
    }

    if (inAppRows.length > 0) {
      const { error: notifErr } = await supabase
        .from('commander_notifications')
        .insert(inAppRows.map((item) => item.row));

      if (notifErr) {
        console.error('[payout] commander_notifications insert failed', {
          tournamentId, rows: inAppRows.length, code: notifErr.code, message: notifErr.message
        });
      } else {
        for (const item of inAppRows) {
          dispatchedIds.add(item.entryKey);
        }
      }
    }

    return dispatchedIds.size;
  } catch (err) {
    console.warn('[payout] dispatchPayoutSlips failed:', err?.message || err);
    return 0;
  }
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/payout');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      // The GET recomputes the whole payout ladder over every entry in the
      // field. It was the only read in the tournament path with no limit at
      // all, while reconciliation, export and reports all apply LIMITS.read.
      return;
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id } = req.query;

    if (req.method === 'GET') return handleGetPayouts(req, res, id, _staff);
    if ((req.method === 'POST' || req.method === 'PUT')
      && denyUnlessRole(res, _staff, PAYOUT_WRITE_ROLES, 'Recording Tournament Payouts')) return;
    if (req.method === 'POST') return handlePayout(req, res, id, _staff);
    if (req.method === 'PUT') return handleBulkPayouts(req, res, id, _staff);

    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

// ---------------------------------------------------------------------------
// Pure payout-math helpers (shared by calculate mode below)
// ---------------------------------------------------------------------------

// Normalize a payout_structure row to { position, percentage, amount }.
// Accepts { position | place } and { percentage | pct | percent } shapes.
export function normalizePayoutSlot(slot, idx) {
  return {
    position: Number(slot?.position ?? slot?.place ?? (idx + 1)),
    percentage: Number(slot?.percentage ?? slot?.pct ?? slot?.percent ?? 0) || 0,
    amount: slot?.amount != null ? Number(slot.amount) : null
  };
}

// Standard percentage tables for 1-10 paid places.
const STANDARD_PAYOUT_TABLES = {
  1: [100],
  2: [65, 35],
  3: [50, 30, 20],
  4: [45, 27, 18, 10],
  5: [40, 25, 16, 11, 8],
  6: [38, 24, 15, 10, 7, 6],
  7: [36, 23, 15, 10, 7, 5, 4],
  8: [33.5, 21, 14, 10, 7.5, 6, 4.5, 3.5],
  9: [31.5, 20, 13.5, 10, 7.5, 6, 4.75, 3.75, 3],
  10: [30, 19.5, 13, 9.5, 7.25, 5.75, 4.5, 3.75, 3.5, 3.25]
};

// Field-size band -> number of paid places (roughly 10-15% of the field).
function payingPlacesForField(fieldSize) {
  const n = Math.max(1, Math.floor(Number(fieldSize) || 0) || 1);
  if (n <= 4) return 1;
  if (n <= 10) return 2;
  if (n <= 17) return 3;
  if (n <= 27) return 4;
  if (n <= 39) return 5;
  if (n <= 51) return 6;
  if (n <= 67) return 8;
  if (n <= 88) return 9;
  if (n <= 100) return 10;
  return Math.min(Math.ceil(n * 0.12), 100);
}

// Generate a standard payout table when a tournament has no payout_structure.
// Returns [{ position, percentage }] whose percentages total exactly 100.
export function generatePayoutTable(fieldSize, payingPlaces = null) {
  const places = Math.max(1, Math.floor(Number(payingPlaces) || 0) || payingPlacesForField(fieldSize));
  if (STANDARD_PAYOUT_TABLES[places]) {
    return STANDARD_PAYOUT_TABLES[places].map((pct, i) => ({ position: i + 1, percentage: pct }));
  }
  // Larger fields: smooth decay curve, normalized to exactly 100.
  const weights = [];
  let total = 0;
  for (let i = 1; i <= places; i++) {
    const w = 1 / Math.pow(i, 0.82);
    weights.push(w);
    total += w;
  }
  const pcts = weights.map(w => Math.floor((w / total) * 10000) / 100);
  const used = pcts.reduce((s, p) => s + p, 0);
  pcts[0] = Math.round((pcts[0] + (100 - used)) * 100) / 100; // remainder to 1st place
  return pcts.map((pct, i) => ({ position: i + 1, percentage: pct }));
}

function entryBuyinCost(tournament, entry) {
  const stored = Number(entry?.total_invested);
  if (Number.isFinite(stored) && stored > 0) return stored;
  const buyin = Math.max(0, Number(tournament?.buyin_amount) || 0);
  const fee = Math.max(0, Number(tournament?.buyin_fee) || 0);
  const rebuyAmt = Math.max(0, Number(tournament?.rebuy_amount) || 0);
  const addonAmt = Math.max(0, Number(tournament?.addon_amount) || 0);
  const rebuys = Math.max(0, Number(entry?.rebuy_count) || 0);
  const addons = entry?.addon_taken ? 1 : 0;
  return buyin + fee + (rebuys * rebuyAmt) + (addons * addonAmt);
}

// Effective prize pool: actual_prizepool (when set) wins, otherwise
// max(collected, guaranteed_pool).
export function effectivePrizePool(tournament, collected) {
  const actual = Number(tournament?.actual_prizepool) || 0;
  if (actual > 0) return actual;
  return Math.max(collected, Number(tournament?.guaranteed_pool) || 0);
}

// Allocate whole-dollar amounts from percentage slots so they sum to the pool.
// Each slot is floored; when the structure totals ~100%, the rounding
// remainder is added to 1st place so the amounts sum to the pool exactly.
export function allocateAmounts(slots, pool) {
  const amounts = slots.map(s => Math.floor(pool * (s.percentage || 0) / 100));
  const totalPct = slots.reduce((s, p) => s + (p.percentage || 0), 0);
  if (amounts.length > 0 && Math.abs(totalPct - 100) <= 0.5) {
    const remainder = Math.round(pool - amounts.reduce((s, a) => s + a, 0));
    if (remainder > 0) amounts[0] += remainder;
  }
  return amounts;
}

// ---------------------------------------------------------------------------
// Denomination rounding
// ---------------------------------------------------------------------------

// Cash denominations a room can round payouts to. 1 means no rounding.

// Default when a tournament has no settings.payout_denomination. Real rooms
// pay in $5 notes, so $5 is the house default rather than exact dollars.
export const DEFAULT_PAYOUT_DENOMINATION = 5;

/**
 * The denomination this tournament rounds payouts to.
 * Read from settings.payout_denomination (the same jsonb settings blob that
 * carries clock_state, clock_color and the satellite/pko config).
 * Anything <= 1, or non-numeric, means "no rounding".
 */
export function payoutDenomination(tournament) {
  const settings = (tournament && typeof tournament.settings === 'object' && tournament.settings) || {};
  const raw = settings.payout_denomination;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PAYOUT_DENOMINATION;
  const denom = Math.floor(Number(raw));
  if (!Number.isFinite(denom) || denom <= 1) return 1;
  return denom;
}

// Moved to src/lib/commander/payoutRounding.js (2026-12-07, B-26) so the TD
// Deal Calculator shows the exact amounts the cage will pay before Apply.
export { roundPayoutsToDenomination };

// ---------------------------------------------------------------------------
// Satellites
// ---------------------------------------------------------------------------

function tournamentType(tournament) {
  return String(tournament?.tournament_type || '').trim().toLowerCase();
}

function tournamentSettings(tournament) {
  return (tournament && typeof tournament.settings === 'object' && tournament.settings) || {};
}

/**
 * Satellite configuration, read from settings.satellite.
 *
 *   { seat_value: number, seats_awarded: number | null }
 *
 * seats_awarded null/absent means "as many seats as the pool funds".
 * A satellite with no seat_value is NOT configured yet and falls back to a
 * normal prize ladder, so the satellites already in production keep behaving
 * exactly as they do today.
 */
export function satelliteConfig(tournament) {
  const sat = tournamentSettings(tournament).satellite;
  if (!sat || typeof sat !== 'object') return { seat_value: 0, seats_awarded: null };
  const seatValue = Math.max(0, Math.round(Number(sat.seat_value) || 0));
  const rawSeats = sat.seats_awarded;
  const seatsAwarded = (rawSeats === undefined || rawSeats === null || rawSeats === '')
    ? null
    : Math.max(0, Math.floor(Number(rawSeats) || 0));
  return { seat_value: seatValue, seats_awarded: seatsAwarded };
}

/** True only when the tournament is a satellite AND a seat value is set. */
export function isSatelliteTournament(tournament) {
  return tournamentType(tournament) === 'satellite' && satelliteConfig(tournament).seat_value > 0;
}

/**
 * A satellite pays SEATS, not a prize ladder.
 *
 * The top N finishers each win an identical seat worth seatValue. Whatever is
 * left over after the seats goes to the next finisher as a cash bubble prize.
 * When the pool divides exactly there is no bubble row.
 *
 * @param {number} pool                the prize pool.
 * @param {number} seatValue           the value of one seat.
 * @param {number|null} seatsAwarded   fixed seat count, or null to derive
 *                                     floor(pool / seatValue).
 * @returns {Array<{position:number, amount:number, is_seat:boolean, is_bubble?:boolean}>}
 */
export function calculateSatellitePayouts(pool, seatValue, seatsAwarded) {
  const total = Math.max(0, Math.round(Number(pool) || 0));
  const seat = Math.max(0, Math.round(Number(seatValue) || 0));
  if (seat <= 0) return [];

  const requested = Number(seatsAwarded);
  const seats = (seatsAwarded !== null && seatsAwarded !== undefined && Number.isFinite(requested))
    ? Math.max(0, Math.floor(requested))
    : Math.floor(total / seat);

  const rows = [];
  for (let i = 0; i < seats; i++) {
    rows.push({ position: i + 1, amount: seat, is_seat: true });
  }

  // A guaranteed seat count can exceed what the pool funds (the room eats the
  // overlay), in which case there is nothing left for a bubble.
  const remainder = Math.max(0, total - (seats * seat));
  if (remainder > 0) {
    rows.push({ position: seats + 1, amount: remainder, is_seat: false, is_bubble: true });
  }

  // ...but the room should be TOLD it is eating one. With an explicit
  // seats_awarded the rows above are emitted at full seat value regardless of
  // the pool: 5 seats at $2,500 against a $10,000 pool schedules $12,500. The
  // remainder floors at 0 so nothing complains, `overlay` is computed only
  // against guaranteed_pool so it stays 0, and the TD is shown a seat schedule
  // the pool does not fund with no warning anywhere - until the reconciliation
  // raises PAYOUTS_EXCEED_PRIZE_POOL after the seats have been awarded.
  return rows;
}

// ---------------------------------------------------------------------------
// Bounty / PKO money split
// ---------------------------------------------------------------------------

/**
 * The slice of one buy-in that funds the bounty rather than the prize pool.
 *
 * House rule, identical to fn_tournament_entry_split on the online side
 * (World Hub migration 20260820y): the fee is charged ON TOP of the buy-in and
 * the bounty is carved OUT of it, so
 *
 *     charge = buyin + fee     prize = buyin - bounty     rake = fee
 *
 * Commander's prize-pool math was entries * buyin_amount with no deduction,
 * which double counted the bounty as prize money for every bounty event.
 *
 * Escape hatch: a room that genuinely advertises the bounty as an extra charge
 * on top ("$200 + $30 + $50 Bounty") sets settings.bounty.on_top = true, and
 * then nothing comes out of the pool.
 */
export function bountyPortionPerEntry(tournament) {
  const type = tournamentType(tournament);
  // The vault is funded out of the same buy-in. Including it on the ladder
  // as well would pay that money a second time through regular placements.
  if (type !== 'bounty' && type !== 'pko' && type !== 'mystery_bounty') return 0;

  const settings = tournamentSettings(tournament);
  if (settings.bounty && settings.bounty.on_top === true) return 0;

  const buyin = Math.max(0, Number(tournament?.buyin_amount) || 0);
  const configured = Math.max(0, Number(tournament?.bounty_amount) || 0);

  if (type === 'pko') {
    const explicit = Number(settings.pko?.starting_bounty);
    if (Number.isFinite(explicit) && explicit > 0) return Math.min(buyin, explicit);
    if (configured > 0) return Math.min(buyin, configured);
    // Unconfigured PKO: half the buy-in goes on heads, the classic split.
    return Math.floor(buyin / 2);
  }
  return Math.min(buyin, configured);
}

/**
 * The bounty a player starts a PKO with on their head. Identical to the buy-in
 * slice that funded it, so the bounty money in play is exactly
 * entries * starting bounty and a knockout neither creates nor destroys any.
 */
export function pkoStartingBounty(tournament) {
  if (tournamentType(tournament) !== 'pko') return 0;
  return bountyPortionPerEntry(tournament);
}

/**
 * PKO knockout split: half of the busted player's bounty is paid to the
 * eliminator in cash, half is added to the eliminator's own head.
 * Worked in cents so an odd amount conserves exactly (the odd cent rides on
 * the head, which is where it can still be won).
 */
export function pkoSplit(bountyValue) {
  const cents = Math.max(0, Math.round((Number(bountyValue) || 0) * 100));
  const cashCents = Math.floor(cents / 2);
  return { cash: cashCents / 100, to_head: (cents - cashCents) / 100 };
}

/**
 * What one knockout is worth in this tournament.
 *   standard bounty: the flat bounty_amount, all cash, nothing to the head.
 *   pko:             half the busted head in cash, half onto the eliminator.
 * Returns null when the tournament pays no bounties.
 */
export function bountyAwardFor(tournament, bustedBountyValue) {
  const type = tournamentType(tournament);
  // Only a confirmed chest pick determines the amount for this knockout.
  if (type === 'mystery_bounty') return null;
  if (type === 'pko') {
    const head = Math.max(0, Number(bustedBountyValue) || 0);
    if (head <= 0) return null;
    const split = pkoSplit(head);
    return { mode: 'pko', cash: split.cash, to_head: split.to_head, head_claimed: head };
  }
  const amount = Math.max(0, Number(tournament?.bounty_amount) || 0);
  if (amount <= 0) return null;
  return { mode: 'bounty', cash: amount, to_head: 0, head_claimed: amount };
}

/**
 * Money actually collected into the PRIZE pool.
 *
 * One definition, shared by payout.js, eliminate.js, clock.js, floor-view.js
 * and reports.js so every screen quotes the same number. The bounty slice of
 * each buy-in (and of each rebuy, which buys a fresh head) is removed: that is
 * bounty money, not prize money.
 *
 * @param {object} tournament
 * @param {{entries:number, rebuys:number, addons:number}} counts
 */
export function collectedPrizePool(tournament, counts) {
  const entries = Math.max(0, Number(counts?.entries) || 0);
  const rebuys = Math.max(0, Number(counts?.rebuys) || 0);
  const addons = Math.max(0, Number(counts?.addons) || 0);

  const buyin = Number(tournament?.buyin_amount) || 0;
  const rebuyAmount = Number(tournament?.rebuy_amount) || 0;
  const addonAmount = Number(tournament?.addon_amount) || 0;

  const bountyPortion = bountyPortionPerEntry(tournament);
  // A rebuy in a bounty event buys a new head too, so the same slice comes out
  // of it. Capped at the rebuy price so a cheap rebuy can never go negative.
  const rebuyBountyPortion = bountyPortion > 0 ? Math.min(bountyPortion, rebuyAmount) : 0;
  // Add-ons never carry a bounty.

  return (entries * Math.max(0, buyin - bountyPortion)) +
    (rebuys * Math.max(0, rebuyAmount - rebuyBountyPortion)) +
    (addons * addonAmount);
}

/** Total bounty money collected across the field. */
export function collectedBountyPool(tournament, counts) {
  const entries = Math.max(0, Number(counts?.entries) || 0);
  const rebuys = Math.max(0, Number(counts?.rebuys) || 0);
  const bountyPortion = bountyPortionPerEntry(tournament);
  if (bountyPortion <= 0) return 0;
  const rebuyAmount = Number(tournament?.rebuy_amount) || 0;
  return (entries * bountyPortion) + (rebuys * Math.min(bountyPortion, rebuyAmount));
}

// ---------------------------------------------------------------------------
// The one payout table
// ---------------------------------------------------------------------------

/**
 * Build the full payout table for a tournament.
 *
 * This is the single place the ladder, the satellite seat schedule and the
 * denomination rounding are applied. payout.js (TD screen), eliminate.js
 * (every bust) and clock.js (public live page) all call it, so the three can
 * never disagree about what a place pays.
 *
 * @param {object} tournament
 * @param {number} pool       effective prize pool.
 * @param {number} fieldSize  entries, used only when no structure is saved.
 * @returns {{
 *   rows: Array<{position:number, percentage:number, amount:number,
 *                is_seat?:boolean, is_bubble?:boolean}>,
 *   denomination:number, rounding_remainder:number,
 *   is_satellite:boolean, seat_value:number, seats_awarded:number
 * }}
 */
export function buildPayoutTable(tournament, pool, fieldSize) {
  const effectivePool = Math.max(0, Math.round(Number(pool) || 0));

  if (isSatelliteTournament(tournament)) {
    const cfg = satelliteConfig(tournament);
    const rows = calculateSatellitePayouts(effectivePool, cfg.seat_value, cfg.seats_awarded);
    const seatRows = rows.filter(r => r.is_seat);
    // With an explicit seats_awarded the seat rows are emitted at FULL seat
    // value regardless of what the pool holds: 5 seats at $2,500 against a
    // $10,000 pool schedules $12,500. Nothing complained about that - the
    // bubble remainder floors at 0, and `overlay` is measured against
    // guaranteed_pool so it stays 0 - so the TD was shown a seat schedule the
    // pool does not fund, and only found out when the reconciliation raised
    // PAYOUTS_EXCEED_PRIZE_POOL after the seats had been awarded.
    const scheduled = seatRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const seatShortfall = Math.max(0, Math.round((scheduled - effectivePool) * 100) / 100);
    return {
      rows: rows.map(r => ({ percentage: 0, ...r })),
      denomination: 1,
      rounding_remainder: 0,
      is_satellite: true,
      seat_value: cfg.seat_value,
      seats_awarded: seatRows.length,
      // > 0 means the room is funding the difference out of its own pocket.
      seat_shortfall: seatShortfall,
      seats_underfunded: seatShortfall > 0
    };
  }

  let slots = parsePayoutStructure(tournament?.payout_structure).map(normalizePayoutSlot);
  if (slots.length === 0) {
    slots = generatePayoutTable(fieldSize, tournament?.paying_places);
  }

  const allocated = allocateAmounts(slots, effectivePool);
  // Fixed-amount slots (no percentage) pass their own amount straight through.
  const base = slots.map((s, i) => (
    (!s.percentage && s.amount != null) ? Math.round(Number(s.amount) || 0) : allocated[i]
  ));

  const denom = payoutDenomination(tournament);
  const baseSum = base.reduce((s, a) => s + a, 0);
  // Rounding is only safe when the table already totals the pool. A structure
  // of fixed amounts that does not add up to the pool is left alone rather
  // than having the difference silently dumped on 1st place.
  const canRound = denom > 1 && base.length > 0 && baseSum === effectivePool;
  const result = canRound
    ? roundPayoutsToDenomination(base, effectivePool, denom)
    : { amounts: base, remainder: 0, denomination: 1 };

  return {
    rows: slots.map((s, i) => ({
      position: s.position || i + 1,
      percentage: s.percentage || 0,
      amount: result.amounts[i] ?? 0
    })),
    denomination: result.denomination,
    rounding_remainder: result.remainder,
    is_satellite: false,
    seat_value: 0,
    seats_awarded: 0
  };
}

async function handleGetPayouts(req, res, tournamentId, staff) {
  try {
    const { mode } = req.query;
    if (String(req.query?.express_queue || '') === '1' || mode === 'express_queue') {
      return handleExpressPayoutQueue(req, res, tournamentId, staff);
    }

    // Get tournament details
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;

    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Venue scope: a valid session for one room must never read another
    // room's entry list. See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;

    // Get all entries for prize pool calculation
    const { rows: entries } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('*, profiles(display_name, avatar_url)')
        .eq('tournament_id', tournamentId)
        .not('status', 'eq', 'cancelled'),
      { maxRows: 50000 }
    );

    const totalEntries = (entries || []).length;
    const totalRebuys = (entries || []).reduce((sum, e) => sum + (e.rebuy_count || 0), 0);
    const totalAddons = (entries || []).filter(e => e.addon_taken).length
    const buyinFee = tournament.buyin_fee || 0;
    // Collected pool uses the REAL per-item amounts (a null rebuy/addon price
    // collects nothing; it must not silently default to the buy-in), and takes
    // the bounty slice of each buy-in OUT of the prize money for bounty/PKO
    // events, where it used to be double counted as prize pool.
    const collectedPool = collectedPrizePool(tournament, {
      entries: totalEntries, rebuys: totalRebuys, addons: totalAddons
    });
    const bountyPool = collectedBountyPool(tournament, {
      entries: totalEntries, rebuys: totalRebuys
    });
    // Effective pool: actual_prizepool wins; otherwise max(collected, guaranteed).
    const prizePool = effectivePrizePool(tournament, collectedPool);
    const overlay = Math.max(0, (Number(tournament.guaranteed_pool) || 0) - collectedPool);
    const houseFees = totalEntries * buyinFee;

    const buildWave5GetContext = (payoutRows) => {
      const tSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
      const dealCfg = (tSettings.wave5_deal_config && typeof tSettings.wave5_deal_config === 'object') ? tSettings.wave5_deal_config : {};
      const activeForDeal = (entries || [])
        .filter((e) => !e.finish_position && !['cancelled', 'eliminated'].includes(e.status) && Number(e.current_chips) > 0)
        .sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0))
        .slice(0, 9);
      const remainingPayoutAmounts = (Array.isArray(payoutRows) ? payoutRows : [])
        .slice(0, activeForDeal.length)
        .map((r) => Number(r?.amount) || 0);
      const wave5DealComparison = buildFinalTableDealComparison({
        players: activeForDeal.map((e) => ({
          player_id: e.player_id || e.id,
          player_name: entryPlayerName(e),
          chips: Number(e.current_chips) || 0,
        })),
        remainingPayouts: remainingPayoutAmounts,
        leftToPlayPct: req.query?.left_to_play_pct !== undefined
          ? Number(req.query.left_to_play_pct)
          : Number(dealCfg.left_to_play_pct ?? 10),
        saverAmountEach: req.query?.saver_amount_each !== undefined
          ? Number(req.query.saver_amount_each)
          : Number(dealCfg.saver_amount_each ?? 0),
        saverCount: req.query?.saver_count !== undefined
          ? Number(req.query.saver_count)
          : Number(dealCfg.saver_count ?? 0),
      });
      const rawSwaps = Array.isArray(tSettings.wave5_action_swaps) ? tSettings.wave5_action_swaps : [];
      const actionSwaps = rawSwaps.map((rec) => ({
        entry_id: rec.entry_id || null,
        player_id: rec.player_id || null,
        player_name: rec.player_name || null,
        ...buildPreFinalTableActionSwaps(rec.swaps || [], Number(rec.total_payout_dollars) || 0),
      }));
      return { wave5DealComparison, actionSwaps };
    };

    // If calculate mode, compute auto payouts from payout_structure
    if (mode === 'calculate') {
      // Optional per-request denomination preview, so the TD screen can flip
      // between $1 / $5 / $25 / $100 and see the table without saving first.
      const previewDenom = req.query?.denomination;
      const tournamentForTable = (previewDenom === undefined || previewDenom === null || previewDenom === '')
        ? tournament
        : { ...tournament, settings: { ...(tournament.settings || {}), payout_denomination: previewDenom } };

      // Ladder, satellite seat schedule and denomination rounding all come out
      // of the one shared builder, so eliminate.js and the public live page
      // quote the same numbers as this screen.
      const table = buildPayoutTable(tournamentForTable, prizePool, totalEntries);
      const calculated = table.rows.map((slot, idx) => ({
        position: slot.position || idx + 1,
        percentage: slot.percentage || 0,
        amount: slot.amount,
        is_seat: slot.is_seat || false,
        is_bubble: slot.is_bubble || false,
        player_name: null,
        player_id: null,
        entry_id: null
      }));

      // If we have eliminated players with finish positions, match them
      const eliminated = (entries || [])
        .filter(e => e.finish_position)
        .sort((a, b) => a.finish_position - b.finish_position);

      calculated.forEach(slot => {
        const match = eliminated.find(e => e.finish_position === slot.position);
        if (match) {
          slot.player_name = entryPlayerName(match);
          slot.player_id = match.player_id;
          // 2026-07-25 audit fix: carry entry_id so bulk saves can target the entry row
          slot.entry_id = match.id;
        }
      });

      // 2026-07-25 audit fix: project still-active players (chip-count order) into
      // the unfilled top slots so deal/chop saves can identify their entries even
      // though they have no finish_position (and possibly no player_id).
      const activeEntries = (entries || [])
        .filter(e => !e.finish_position && !['cancelled', 'eliminated'].includes(e.status))
        .sort((a, b) => (b.current_chips || 0) - (a.current_chips || 0));
      let activeIdx = 0;
      calculated.forEach(slot => {
        if (!slot.entry_id && !slot.player_id && activeIdx < activeEntries.length) {
          const e = activeEntries[activeIdx++];
          slot.player_name = entryPlayerName(e);
          slot.player_id = e.player_id || null;
          slot.entry_id = e.id;
          slot.is_projected = true;
        }
      });

      const defaultBuyinCost = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);
      const entryById = new Map((entries || []).map((e) => [String(e.id), e]));
      calculated.forEach((slot) => {
        const matchedEntry = slot.entry_id ? entryById.get(String(slot.entry_id)) : null;
        const totalBuyin = matchedEntry ? entryBuyinCost(tournament, matchedEntry) : defaultBuyinCost;
        slot.w2g_required = (Number(slot.amount || 0) - totalBuyin) > 5000;
      });

      const { wave5DealComparison, actionSwaps } = buildWave5GetContext(table.rows);

      return res.status(200).json({
        success: true,
        data: {
          calculated_payouts: calculated,
          prize_pool: prizePool,
          collected_pool: collectedPool,
          overlay,
          house_fees: houseFees,
          total_entries: totalEntries,
          total_rebuys: totalRebuys,
          total_addons: totalAddons,
          final_payouts: tournament.final_payouts || null,
          guaranteed: tournament.guaranteed_pool || 0,
          is_overlay: overlay > 0,
          // Denomination rounding: what the table was rounded to, and how much
          // of the pool ended up on 1st place because of it.
          denomination: table.denomination,
          rounding_remainder: table.rounding_remainder,
          // Satellite: seats instead of a cash ladder.
          is_satellite: table.is_satellite,
          seat_value: table.seat_value,
          seats_awarded: table.seats_awarded,
          // > 0 means the seat schedule promises more than the pool holds and
          // the room is funding the difference. Silent until now.
          seat_shortfall: table.seat_shortfall || 0,
          seats_underfunded: !!table.seats_underfunded,
          // Bounty accounting. bounty_pool is money collected but deliberately
          // held OUT of the prize pool; the two together reconcile to the cash
          // the cage actually took.
          tournament_type: tournament.tournament_type || null,
          bounty_pool: bountyPool,
          bounty_per_entry: bountyPortionPerEntry(tournament),
          pko_starting_bounty: pkoStartingBounty(tournament),
          wave5_deal_comparison: wave5DealComparison,
          action_swaps: actionSwaps,
        }
      });
    }

    // Default: return saved payouts
    const { rows: rawPayouts } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('*, profiles(id, display_name, avatar_url)')
        .eq('tournament_id', tournamentId)
        .not('payout_amount', 'is', null),
      { maxRows: 50000 }
    );
    const payouts = sortRows(rawPayouts, [['finish_position', 'asc']]).map((p) => {
      const totalBuyin = entryBuyinCost(tournament, p);
      return {
        ...p,
        w2g_required: (Number(p.payout_amount || 0) - totalBuyin) > 5000,
      };
    });

    const defaultTable = buildPayoutTable(tournament, prizePool, totalEntries);
    const { wave5DealComparison, actionSwaps } = buildWave5GetContext(defaultTable.rows);

    return res.status(200).json({
      success: true,
      data: {
        payouts: payouts || [],
        prize_pool: prizePool,
        collected_pool: collectedPool,
        overlay,
        house_fees: houseFees,
        total_entries: totalEntries,
        final_payouts: tournament.final_payouts || null,
        guaranteed: tournament.guaranteed_pool || 0,
        tournament_type: tournament.tournament_type || null,
        denomination: payoutDenomination(tournament),
        bounty_pool: bountyPool,
        wave5_deal_comparison: wave5DealComparison,
        action_swaps: actionSwaps,
      }
    });
  } catch (error) {
    console.warn('Get payouts error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Payouts' } });
  }
}

/**
 * Resolve ONE entry row to write a payout against.
 *
 * A player_id is not unique within a tournament: register.js creates a second
 * entry row for a re-entry. Any UPDATE filtered on player_id alone can match
 * several rows, which PostgREST then refuses to return as a single object
 * (PGRST116). Where that error was thrown it became a 500; where it was
 * swallowed the row was skipped in silence - no payout, no W-2G, no points,
 * and an `updated` count that under-reported while the prize pool was still
 * computed from the full list.
 *
 * The entry that cashed is the surviving one - earlier bullets are already
 * 'eliminated' - so the newest non-cancelled entry is the answer. An explicit
 * entry_id from the caller always wins.
 *
 * @returns {Promise<string|null>} the entry id, or null when the player has none
 */
async function resolvePayoutEntryId(tournamentId, { entry_id, player_id }) {
  if (entry_id) return entry_id;
  if (!player_id) return null;
  const { data, error } = await getSupabase()
    .from('commander_tournament_entries')
    .select('id')
    .eq('tournament_id', tournamentId)
    .eq('player_id', player_id)
    .neq('status', 'cancelled')
    .order('registered_at', { ascending: false, nullsFirst: false })
    .limit(1);
  if (error) throw error;
  return (data || [])[0]?.id || null;
}

/**
 * RECORDED PAYOUTS CANNOT EXCEED THE PRIZE POOL (2026-12-10, lane CMD-C).
 *
 * POST and PUT wrote whatever amounts the request named, so a session allowed
 * to record payouts could record 50,000 against a 2,000 pool, and the pay
 * route then pays up to the recorded amount out of the drawer. Reconciliation
 * only reported it afterwards (PAYOUTS_EXCEED_PRIZE_POOL).
 *
 * The ceiling is the pool the tournament itself computes, taken at its most
 * generous so no rule the room already has is cut short:
 *   - the effective prize pool (a manager's Actual Prize Pool when set,
 *     otherwise the larger of what was collected and the guarantee: an
 *     overlay is the house's money and stays payable),
 *   - what was collected and the guarantee on their own (a partial save sets
 *     Actual Prize Pool to that partial sum, which must not lock out the rest),
 *   - the total of the tournament's own payout table (satellite seats the room
 *     has promised even when underfunded, and fixed-amount places).
 * A write that does not raise the recorded total is never refused, so a
 * correction downwards always goes through.
 */
const PAYOUT_POOL_COLUMNS = 'id, venue_id, buyin_amount, rebuy_amount, addon_amount, bounty_amount, tournament_type, settings, guaranteed_pool, actual_prizepool, payout_structure, paying_places';
const PAYOUT_CEILING_EPSILON = 0.01;

export function payoutCeilingFor(tournament, entries) {
  const live = (entries || []).filter(e => e && e.status !== 'cancelled');
  const counts = {
    entries: live.length,
    rebuys: live.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0),
    addons: live.filter(e => e.addon_taken).length
  };
  const collected = collectedPrizePool(tournament, counts);
  const pool = effectivePrizePool(tournament, collected);
  const table = buildPayoutTable(tournament, pool, counts.entries);
  const scheduled = (table.rows || []).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const ceiling = Math.max(
    Number(pool) || 0,
    Number(collected) || 0,
    Number(tournament?.guaranteed_pool) || 0,
    scheduled
  );
  return Math.round((ceiling + Number.EPSILON) * 100) / 100;
}

/**
 * RECORD PAYOUTS UNDER ONE LOCK (2026-12-10, lane CMD-RPC).
 *
 * The check above used to read the recorded total, compare it with the
 * ceiling and then write the rows in separate requests, so two saves for the
 * same tournament at the same moment both read the total before either wrote,
 * both passed, and together recorded more than the pool. Every payout write
 * now goes through public.fn_commander_record_tournament_payouts (Club Arena
 * migration 20261210071238): under a per-tournament lock it re-reads the
 * recorded total, refuses a rise above the ceiling, and writes all the rows or
 * none. The ceiling stays payoutCeilingFor, computed here from the tournament
 * and its entries: one prize-pool definition.
 *
 * `rows` are [{ entry_id, payout_amount, payout_position?, finish_position?,
 * status? }]. Returns { entries } (the written rows) or { refused: { status,
 * body } } with nothing written. A pool that cannot be read is a refusal
 * (503), never a pass. A database error throws.
 */
export async function recordPayoutsLocked(supabase, tournamentId, rows) {
  const [poolRes, entriesRes] = await Promise.all([
    supabase
      .from('commander_tournaments')
      .select(PAYOUT_POOL_COLUMNS)
      .eq('id', tournamentId)
      .maybeSingle(),
    readAllPages(
      () => supabase
        .from('commander_tournament_entries')
        .select('id, status, rebuy_count, addon_taken, payout_amount')
        .eq('tournament_id', tournamentId),
      { maxRows: 50000 }
    ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }))
  ]);
  if (poolRes.error || entriesRes.error || !poolRes.data) {
    console.error('[payout] prize pool check unavailable', {
      tournamentId,
      tournament: poolRes.error?.message || null,
      entries: entriesRes.error?.message || null
    });
    return { refused: { status: 503, body: {
      success: false,
      error: { code: 'PRIZE_POOL_CHECK_UNAVAILABLE', message: 'Could Not Read The Prize Pool, Try Again' }
    } } };
  }
  const ceiling = payoutCeilingFor(poolRes.data, entriesRes.data || []);

  const { data, error } = await supabase.rpc('fn_commander_record_tournament_payouts', {
    p_tournament_id: tournamentId,
    p_rows: rows,
    p_ceiling: ceiling
  });
  if (error) throw error;
  if (data && data.ok === true) return { entries: Array.isArray(data.entries) ? data.entries : [] };

  const reason = data && data.reason ? data.reason : 'no_answer';
  if (reason === 'payouts_exceed_prize_pool') {
    const recorded = Math.round(((Number(data.recorded_total) || 0) + Number.EPSILON) * 100) / 100;
    const limit = Number(data.ceiling ?? ceiling) || 0;
    return { refused: { status: 400, body: {
      success: false,
      error: {
        code: 'PAYOUTS_EXCEED_PRIZE_POOL',
        message: `Recorded Payouts Of ${recorded.toLocaleString()} Would Exceed The Prize Pool Of ${limit.toLocaleString()}. A Manager Can Raise The Prize Pool Or The Guarantee First.`,
        prize_pool: limit,
        recorded_total: recorded
      }
    } } };
  }
  if (reason === 'tournament_not_found') {
    return { refused: { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } } } };
  }
  if (reason === 'entry_not_in_tournament') {
    return { refused: { status: 404, body: { success: false, error: { code: 'ENTRY_NOT_FOUND', message: 'That Player Has No Entry In This Tournament' } } } };
  }
  if (reason === 'invalid_row' || reason === 'an_entry_is_named_twice' || reason === 'rows_required' || reason === 'too_many_rows') {
    return { refused: { status: 400, body: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Payout Rows Are Not Valid' } } } };
  }
  throw new Error(`fn_commander_record_tournament_payouts refused: ${reason}`);
}

/** recordPayoutsLocked, answering the request itself when it is refused. */
export async function recordPayoutsUnderLock(supabase, res, tournamentId, rows) {
  const out = await recordPayoutsLocked(supabase, tournamentId, rows);
  if (out.refused) {
    res.status(out.refused.status).json(out.refused.body);
    return { answered: true };
  }
  return out;
}

/** A position as the function takes it: a number, null, or invalid (undefined). */
function positionValue(v) {
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

async function handleCalculateDeal(req, res, tournamentId, staff) {
  try {
    const modeRaw = req.body?.mode ? String(req.body.mode).trim().toLowerCase() : 'icm';
    if (!['icm', 'chip_chop', 'even'].includes(modeRaw)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'mode Must Be One Of: icm, chip_chop, even' }
      });
    }
    const rawSavePct = req.body?.save_for_first_pct ?? req.body?.saveForFirstPct ?? 0;
    const saveForFirstPct = Number(rawSavePct);
    if (!Number.isFinite(saveForFirstPct) || saveForFirstPct < 0 || saveForFirstPct > 50) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'save_for_first_pct Must Be Between 0 And 50' }
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    let dealPlayers = Array.isArray(req.body?.players) && req.body.players.length > 0 ? req.body.players : null;
    let dealRemainingPayouts = Array.isArray(req.body?.remaining_payouts) && req.body.remaining_payouts.length > 0
      ? req.body.remaining_payouts
      : null;

    if (!dealPlayers || !dealRemainingPayouts) {
      const { rows: entries } = await readAllPages(
        () => getSupabase()
          .from('commander_tournament_entries')
          .select('*, profiles(display_name, avatar_url)')
          .eq('tournament_id', tournamentId)
          .neq('status', 'cancelled'),
        { maxRows: 50000 }
      );
      const allEntries = entries || [];
      const activeEntries = allEntries
        .filter((e) => !e.finish_position && !['cancelled', 'eliminated', 'alternate'].includes(e.status) && Number(e.current_chips) > 0)
        .sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0));

      if (!dealPlayers) {
        dealPlayers = activeEntries.map((e) => ({
          id: e.id,
          entry_id: e.id,
          name: entryPlayerName(e),
          chips: Number(e.current_chips) || 0,
        }));
      }

      if (!dealRemainingPayouts) {
        const counts = {
          entries: allEntries.filter((e) => e.status !== 'alternate').length,
          rebuys: allEntries.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0),
          addons: allEntries.filter((e) => e.addon_taken).length,
        };
        const collected = collectedPrizePool(tournament, counts);
        const pool = effectivePrizePool(tournament, collected);
        const table = buildPayoutTable(tournament, pool, counts.entries);
        const paidElimPositions = new Set(
          allEntries
            .filter((e) => e.status === 'eliminated' && Number(e.finish_position) > 0)
            .map((e) => Number(e.finish_position))
        );
        dealRemainingPayouts = (table.rows || [])
          .filter((r) => !paidElimPositions.has(Number(r.position)))
          .map((r) => Number(r.amount) || 0);
      }
    }

    const result = calculateIcmDeal(dealPlayers, dealRemainingPayouts, {
      mode: modeRaw,
      saveForFirstPct,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        w2g_threshold: 5000,
      }
    });
  } catch (error) {
    console.warn('Calculate deal error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Calculate Deal' } });
  }
}

async function handleApplyDeal(req, res, tournamentId, staff) {
  try {
    if (denyUnlessRole(res, staff, DEAL_APPROVER_ROLES, 'Approving A Tournament Deal')) return;

    const rawPlayers = req.body?.players;
    if (!Array.isArray(rawPlayers) || rawPlayers.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Deal Players Array Required' }
      });
    }

    const savedForFirst = Math.max(0, Math.round(Number(req.body?.saved_for_first ?? req.body?.savedForFirst ?? 0)));
    if (!Number.isFinite(savedForFirst) || savedForFirst < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'saved_for_first Must Be Zero Or Greater' }
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    const { rows: entries } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('id, status, rebuy_count, addon_taken, payout_amount')
        .eq('tournament_id', tournamentId)
        .neq('status', 'cancelled'),
      { maxRows: 50000 }
    );
    const allEntries = entries || [];
    const counts = {
      entries: allEntries.filter((e) => e.status !== 'alternate').length,
      rebuys: allEntries.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0),
      addons: allEntries.filter((e) => e.addon_taken).length,
    };
    const collected = collectedPrizePool(tournament, counts);
    const pool = effectivePrizePool(tournament, collected);
    const alreadyPaidOut = allEntries
      .filter((e) => e.status === 'eliminated' && Number(e.payout_amount) > 0)
      .reduce((s, e) => s + Math.round(Number(e.payout_amount) || 0), 0);

    let remainingPool = Math.max(0, Math.round(pool - alreadyPaidOut));
    if (remainingPool <= 0 && Array.isArray(req.body?.remaining_payouts) && req.body.remaining_payouts.length > 0) {
      remainingPool = Math.round(
        req.body.remaining_payouts.reduce((s, v) => s + Math.max(0, Number(typeof v === 'object' ? v.amount : v) || 0), 0)
      );
    }

    const normalizedPlayers = [];
    let playersSum = 0;
    for (let idx = 0; idx < rawPlayers.length; idx += 1) {
      const p = rawPlayers[idx];
      const amt = Math.round(Number(p?.dealAmount ?? p?.amount));
      if (!Number.isFinite(amt) || amt < 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Every Deal Player Must Have A Non-Negative Amount' }
        });
      }
      playersSum += amt;
      normalizedPlayers.push({
        id: p.id ?? p.entry_id ?? String(idx + 1),
        entry_id: p.entry_id ?? p.id ?? null,
        name: p.name || p.player_name || `Player ${idx + 1}`,
        chips: Math.max(0, Number(p.chips ?? p.current_chips ?? 0) || 0),
        amount: amt,
      });
    }

    const dealSum = playersSum + savedForFirst;
    if (remainingPool <= 0 || dealSum !== remainingPool) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'DEAL_SUM_MISMATCH',
          message: `Deal Total ($${dealSum.toLocaleString()}) Must Equal Remaining Prize Pool ($${remainingPool.toLocaleString()})`,
          deal_sum: dealSum,
          remaining_pool: remainingPool,
        }
      });
    }

    const mode = ['icm', 'chip_chop', 'even'].includes(String(req.body?.mode || '').toLowerCase())
      ? String(req.body.mode).toLowerCase()
      : 'icm';

    const approvedDeal = {
      approved_by: staff.display_name || staff.name || staff.id || 'Director',
      approved_by_id: staff.id || null,
      approved_at: new Date().toISOString(),
      mode,
      saved_for_first: savedForFirst,
      total_pool: remainingPool,
      players: normalizedPlayers,
    };

    const existingSettings = (tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings))
      ? tournament.settings
      : {};
    const { error: updErr } = await getSupabase()
      .from('commander_tournaments')
      .update({ settings: { ...existingSettings, approved_deal: approvedDeal } })
      .eq('id', tournamentId)
      .eq('venue_id', tournament.venue_id);

    if (updErr) throw updErr;

    return res.status(200).json({
      success: true,
      data: { approved_deal: approvedDeal }
    });
  } catch (error) {
    console.warn('Apply deal error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Apply Deal' } });
  }
}

async function handleSatellitePreview(req, res, tournamentId, staff) {
  try {
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    const { rows: entries } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, status, table_number, seat_number, current_chips, rebuy_count, addon_taken, metadata')
        .eq('tournament_id', tournamentId)
        .neq('status', 'cancelled'),
      { maxRows: 50000 }
    );

    const allEntries = entries || [];
    const counts = {
      entries: allEntries.filter((e) => e.status !== 'alternate').length,
      rebuys: allEntries.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0),
      addons: allEntries.filter((e) => e.addon_taken).length,
    };
    const collected = collectedPrizePool(tournament, counts);
    const computedPrizePool = effectivePrizePool(tournament, collected);
    const settings = tournamentSettings(tournament);

    const reqPrizePool = req.body?.prize_pool !== undefined && req.body?.prize_pool !== null && req.body?.prize_pool !== ''
      ? Number(req.body.prize_pool)
      : computedPrizePool;
    const targetSeatCost = Number(
      req.body?.target_seat_cost
      ?? req.body?.seat_value
      ?? settings.satellite?.seat_value
      ?? settings.target_seat_cost
      ?? settings.satellite_target_seat_cost
      ?? 0
    ) || 0;
    const milestoneChips = Number(
      req.body?.milestone_chips
      ?? settings.milestone_chip_target
      ?? settings.satellite?.milestone_chips
      ?? 0
    ) || 0;

    const activeChipsSum = allEntries
      .filter((e) => !['cancelled', 'eliminated', 'alternate'].includes(String(e.status || '').toLowerCase()))
      .reduce((sum, e) => sum + Math.max(0, Number(e.current_chips) || 0), 0);
    const totalChipsInPlay = activeChipsSum > 0
      ? activeChipsSum
      : Math.max(0, Number(tournament.total_chips_in_play) || 0);

    const satellite = calculateWave3SatellitePayouts({
      prizePool: Number.isFinite(reqPrizePool) ? reqPrizePool : computedPrizePool,
      targetSeatCost,
      milestoneChips,
      totalChipsInPlay,
    });
    const milestoneQualifiers = detectMilestoneQualifiers(allEntries, milestoneChips);

    return res.status(200).json({
      success: true,
      data: {
        satellite,
        milestone_qualifiers: milestoneQualifiers,
        prize_pool: Number.isFinite(reqPrizePool) ? reqPrizePool : computedPrizePool,
        total_chips_in_play: totalChipsInPlay,
      },
    });
  } catch (error) {
    console.warn('Satellite preview error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Preview Satellite Payouts' } });
  }
}

async function handleClaimMilestoneSeat(req, res, tournamentId, staff) {
  try {
    const entryId = req.body?.entry_id ? String(req.body.entry_id).trim() : '';
    if (!entryId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'entry_id Is Required To Claim A Milestone Seat' },
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    const { data: entry, error: entryErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('*')
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .maybeSingle();

    if (entryErr) throw entryErr;
    if (!entry) {
      return res.status(404).json({ success: false, error: { code: 'ENTRY_NOT_FOUND', message: 'Tournament Entry Not Found' } });
    }
    if (entry.status === 'eliminated' || entry.metadata?.milestone_claimed_at) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_CLAIMED', message: 'Milestone Seat Has Already Been Claimed For This Entry' },
      });
    }

    const settings = tournamentSettings(tournament);
    const targetEventId = req.body?.target_event_id
      || settings.target_event_id
      || settings.satellite?.target_event_id
      || null;
    let targetEventName = String(
      req.body?.target_event_name
      || settings.target_event_name
      || settings.satellite?.target_event_name
      || 'Target Event'
    ).trim();
    const seatValue = Math.max(
      0,
      Number(
        req.body?.seat_value
        ?? req.body?.target_seat_cost
        ?? settings.satellite?.seat_value
        ?? settings.target_seat_cost
        ?? 0
      ) || 0
    );

    let targetTournament = null;
    if (targetEventId && String(targetEventId) !== String(tournamentId)) {
      const { data: targetRow, error: targetLookupErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id, name, status, starting_chips')
        .eq('id', targetEventId)
        .maybeSingle();
      if (targetLookupErr) {
        console.warn('[payout] target event lookup warning:', targetLookupErr.message || targetLookupErr);
      } else if (targetRow && String(targetRow.venue_id) === String(tournament.venue_id)) {
        targetTournament = targetRow;
        if (!req.body?.target_event_name && targetRow.name) {
          targetEventName = targetRow.name;
        }
      }
    }

    const claimedAt = new Date().toISOString();
    const voucherCode = `SAT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const prevMeta = (entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata))
      ? entry.metadata
      : {};

    const { data: updatedEntry, error: updErr } = await getSupabase()
      .from('commander_tournament_entries')
      .update({
        status: 'eliminated',
        current_chips: 0,
        eliminated_at: claimedAt,
        table_number: null,
        seat_number: null,
        metadata: {
          ...prevMeta,
          chips_at_milestone_claim: Number(entry.current_chips) || 0,
          milestone_claimed_at: claimedAt,
          satellite_seat_awarded: true,
          target_event_name: targetEventName,
          target_event_id: targetTournament?.id || targetEventId || null,
          voucher_code: voucherCode,
          seat_value: seatValue,
          claimed_by: staff.id || null,
        },
      })
      .eq('id', entry.id)
      .eq('tournament_id', tournamentId)
      .select('*')
      .maybeSingle();

    if (updErr) throw updErr;
    // They leave the table with their seat won; its tablet shows the open chair.
    notifySeatTables({ venueId: tournament.venue_id, tournamentId, tables: [entry.table_number], reason: 'milestone_seat_claimed' });

    let autoRegistered = false;
    let targetEntryId = null;

    if (targetTournament && !['completed', 'cancelled'].includes(targetTournament.status)) {
      let existingQuery = getSupabase()
        .from('commander_tournament_entries')
        .select('id')
        .eq('tournament_id', targetTournament.id)
        .neq('status', 'cancelled')
        .limit(1);

      if (entry.player_id) {
        existingQuery = existingQuery.eq('player_id', entry.player_id);
      } else if (entry.player_name) {
        existingQuery = existingQuery.is('player_id', null).eq('player_name', entry.player_name);
      }

      const { data: existingInTarget, error: existErr } = await existingQuery;
      if (existErr) {
        console.warn('[payout] target event duplicate check warning:', existErr.message || existErr);
      } else if (!Array.isArray(existingInTarget) || existingInTarget.length === 0) {
        const { data: createdTargetEntry, error: regErr } = await getSupabase()
          .from('commander_tournament_entries')
          .insert({
            tournament_id: targetTournament.id,
            player_id: entry.player_id || null,
            player_name: entry.player_name || 'Player',
            ...(entry.player_phone ? { player_phone: entry.player_phone } : {}),
            registration_method: 'app',
            status: 'registered',
            current_chips: Math.max(0, Number(targetTournament.starting_chips) || 0),
            metadata: {
              source_satellite_id: tournamentId,
              source_entry_id: entry.id,
              voucher_code: voucherCode,
              satellite_seat_awarded: true,
              auto_registered_at: claimedAt,
              auto_registered_by: staff.id || null,
            },
          })
          .select('id')
          .maybeSingle();

        if (regErr) {
          console.warn('[payout] satellite auto-registration warning:', regErr.message || regErr);
        } else if (createdTargetEntry) {
          autoRegistered = true;
          targetEntryId = createdTargetEntry.id;
        }
      }
    }

    const voucher = {
      voucher_code: voucherCode,
      player_name: entry.player_name || 'Player',
      player_id: entry.player_id || null,
      target_event_id: targetTournament?.id || targetEventId || null,
      target_event_name: targetEventName,
      seat_value: seatValue,
      claimed_at: claimedAt,
      source_tournament_id: tournamentId,
      source_tournament_name: tournament.name || 'Satellite',
    };

    return res.status(200).json({
      success: true,
      data: {
        entry: updatedEntry || entry,
        auto_registered: autoRegistered,
        target_entry_id: targetEntryId,
        voucher,
      },
    });
  } catch (error) {
    console.warn('Claim milestone seat error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Claim Milestone Seat' } });
  }
}

function isExpressEntryPaid(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const st = String(entry.payout_status || '').toLowerCase();
  if (st === 'voided') return false;
  return st === 'paid' || Boolean(entry.paid_at) || Boolean(entry.paid_by) || Boolean(entry.metadata?.payout_paid);
}

async function handleTaxFormsPreview(req, res, tournamentId, staff) {
  try {
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    const entryId = req.body?.entry_id ? String(req.body.entry_id).trim() : '';
    let entry = null;
    if (entryId) {
      const { data: entryRow, error: entryErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, finish_position, payout_amount, total_invested, rebuy_count, addon_taken, metadata')
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle();
      if (entryErr) throw entryErr;
      if (!entryRow && req.body?.gross_payout === undefined) {
        return res.status(404).json({
          success: false,
          error: { code: 'ENTRY_NOT_FOUND', message: 'Tournament Entry Not Found' },
        });
      }
      entry = entryRow || null;
    }

    const defaultBuyin = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);
    const resolvedGross = req.body?.gross_payout !== undefined && req.body?.gross_payout !== null && req.body?.gross_payout !== ''
      ? Number(req.body.gross_payout)
      : (Number(entry?.payout_amount) || 0);
    const resolvedBuyin = req.body?.buyin_cost !== undefined && req.body?.buyin_cost !== null && req.body?.buyin_cost !== ''
      ? Number(req.body.buyin_cost)
      : (entry ? entryBuyinCost(tournament, entry) : defaultBuyin);

    const taxSummary = buildTaxComplianceFormsSummary({
      playerName: req.body?.player_name || entry?.player_name || 'Winner',
      tinProvided: req.body?.tin_provided !== undefined
        ? Boolean(req.body.tin_provided)
        : (entry?.metadata?.tin_provided !== false),
      isForeignPlayer: Boolean(
        req.body?.is_foreign_player ?? req.body?.is_foreign ?? entry?.metadata?.is_foreign_player
      ),
      foreignTreatyExempt: Boolean(
        req.body?.foreign_treaty_exempt ?? req.body?.treaty_exempt ?? entry?.metadata?.foreign_treaty_exempt
      ),
      grossPayout: Number.isFinite(resolvedGross) ? resolvedGross : 0,
      buyinCost: Number.isFinite(resolvedBuyin) ? resolvedBuyin : 0,
      splitRecipients: Array.isArray(req.body?.split_recipients) ? req.body.split_recipients : [],
    });

    let persisted = false;
    if (entry && req.body?.persist !== false) {
      const prevMeta = (entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata))
        ? entry.metadata
        : {};
      const { error: metaErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          metadata: {
            ...prevMeta,
            tax_forms_summary: taxSummary,
          },
        })
        .eq('id', entry.id)
        .eq('tournament_id', tournamentId);
      if (metaErr) {
        console.warn('[payout] tax_forms_summary metadata persist warning:', metaErr.message || metaErr);
      } else {
        persisted = true;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        entry_id: entry?.id || (entryId || null),
        persisted,
        tax_forms_summary: taxSummary,
      },
    });
  } catch (error) {
    console.warn('Tax forms preview error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Compute Tax Forms Summary' } });
  }
}

async function handleExpressPayoutQueue(req, res, tournamentId, staff) {
  try {
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament)) return;

    // Select ONLY real commander_tournament_entries columns (NEVER payout_paid!)
    const { rows: entries } = await readAllPages(
      () => getSupabase()
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, status, finish_position, payout_amount, payout_position, payout_status, paid_at, paid_by, total_invested, rebuy_count, addon_taken, eliminated_at, metadata, profiles(display_name, avatar_url)')
        .eq('tournament_id', tournamentId)
        .neq('status', 'cancelled'),
      { maxRows: 50000 }
    );

    const unpaidItm = (entries || [])
      .filter((e) => {
        if (!e) return false;
        const st = String(e.status || '').toLowerCase();
        const isElimOrPlaced = ['eliminated', 'cashed', 'winner'].includes(st) || Number(e.finish_position) > 0;
        return isElimOrPlaced && (Number(e.payout_amount) || 0) > 0 && !isExpressEntryPaid(e);
      })
      .sort((a, b) => (Number(a.finish_position) || 9999) - (Number(b.finish_position) || 9999))
      .map((e) => {
        const gross = Number(e.payout_amount) || 0;
        const buyinCost = entryBuyinCost(tournament, e);
        const netWinnings = Math.max(0, Math.round(((gross - buyinCost) + Number.EPSILON) * 100) / 100);
        const pName = entryPlayerName(e);
        const taxForms = e?.metadata?.tax_forms_summary || buildTaxComplianceFormsSummary({
          playerName: pName,
          tinProvided: e?.metadata?.tin_provided !== false,
          isForeignPlayer: Boolean(e?.metadata?.is_foreign_player),
          foreignTreatyExempt: Boolean(e?.metadata?.foreign_treaty_exempt),
          grossPayout: gross,
          buyinCost,
          splitRecipients: Array.isArray(e?.metadata?.tax_split_recipients) ? e.metadata.tax_split_recipients : [],
        });
        return {
          entry_id: e.id,
          player_id: e.player_id || null,
          player_name: pName,
          status: e.status,
          finish_position: Number(e.finish_position) || null,
          payout_amount: gross,
          buyin_cost: buyinCost,
          net_winnings: netWinnings,
          w2g_required: netWinnings > 5000,
          payout_paid: false,
          payout_status: e.payout_status || 'pending',
          eliminated_at: e.eliminated_at || null,
          tax_forms_summary: taxForms,
        };
      });

    const totalUnpaidAmount = Math.round(
      (unpaidItm.reduce((s, r) => s + r.payout_amount, 0) + Number.EPSILON) * 100
    ) / 100;

    return res.status(200).json({
      success: true,
      data: {
        express_payout_queue: unpaidItm,
        unpaid_count: unpaidItm.length,
        total_unpaid_amount: totalUnpaidAmount,
      },
    });
  } catch (error) {
    console.warn('Express payout queue error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Express Payout Queue' } });
  }
}

async function handleWave5ActionSwaps(req, res, tournamentId, staff) {
  try {
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, settings')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const swaps = Array.isArray(req.body?.swaps) ? req.body.swaps : [];
    const totalPayoutDollars = Number(req.body?.total_payout_dollars ?? req.body?.total_payout ?? req.body?.amount ?? 0) || 0;
    const evaluation = buildPreFinalTableActionSwaps(swaps, totalPayoutDollars);

    if (!evaluation.valid) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Swap Percentages Cannot Exceed 100%' },
        data: { action_swaps: evaluation },
      });
    }

    if (req.body?.persist !== false) {
      // A share belongs to one named player's winnings, so the entry is required
      // and the player is read from it, never from the caller.
      const entryId = String(req.body?.entry_id || '').trim();
      if (!entryId) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose The Player Whose Winnings Are Shared' } });
      }
      const { data: entry, error: entryErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, status')
        .eq('id', entryId)
        .eq('tournament_id', tournament.id)
        .maybeSingle();
      if (entryErr && entryErr.code !== '22P02') throw entryErr;
      if (!entry || entry.status === 'cancelled') {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'That Player Is Not In This Tournament' } });
      }
      const key = String(entry.id);
      const record = {
        key,
        entry_id: entry.id,
        player_id: entry.player_id || null,
        player_name: entry.player_name || null,
        swaps,
        total_payout_dollars: totalPayoutDollars,
        recorded_by: staff.id || null,
        recorded_at: new Date().toISOString(),
      };
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId: tournament.id,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          const existing = Array.isArray(fresh.wave5_action_swaps) ? fresh.wave5_action_swaps : [];
          const filtered = existing.filter((r) => String(r?.key || r?.entry_id || r?.player_id || '') !== key);
          return { wave5_action_swaps: [...filtered, record].slice(-200) };
        },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) throw patched.error;
    }

    return res.status(200).json({
      success: true,
      data: { action_swaps: evaluation },
    });
  } catch (error) {
    console.warn('Wave 5 action swaps error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Process Action Swaps' } });
  }
}

async function handleWave5DealComparison(req, res, tournamentId, staff) {
  try {
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, settings')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const leftToPlayPct = Number.isFinite(Number(req.body?.left_to_play_pct)) ? Number(req.body.left_to_play_pct) : 10;
    const saverAmountEach = Number.isFinite(Number(req.body?.saver_amount_each)) ? Number(req.body.saver_amount_each) : 0;
    const saverCount = Number.isFinite(Number(req.body?.saver_count)) ? Math.max(0, Math.round(Number(req.body.saver_count))) : 0;

    const comparison = buildFinalTableDealComparison({
      players: Array.isArray(req.body?.players) ? req.body.players : [],
      remainingPayouts: Array.isArray(req.body?.remaining_payouts) ? req.body.remaining_payouts : [],
      leftToPlayPct,
      saverAmountEach,
      saverCount,
    });

    const dealConfig = {
      left_to_play_pct: leftToPlayPct,
      saver_amount_each: saverAmountEach,
      saver_count: saverCount,
      updated_at: new Date().toISOString(),
      updated_by: staff?.id || null,
    };

    if (req.body?.persist !== false) {
      const patched = await applyTournamentSettingsPatch(getSupabase(), {
        tournamentId: tournament.id,
        venueId: tournament.venue_id,
        patch: { wave5_deal_config: dealConfig },
      });
      if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      if (patched.error) throw patched.error;
    }

    return res.status(200).json({
      success: true,
      data: {
        wave5_deal_comparison: comparison,
        wave5_deal_config: dealConfig,
      },
    });
  } catch (error) {
    console.warn('Wave 5 deal comparison error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Compute Deal Comparison' } });
  }
}

async function handleRecordSplitTenderPayout(req, res, tournamentId, staff) {
  try {
    const entryId = req.body?.entry_id ? String(req.body.entry_id).trim() : null;
    const playerId = req.body?.player_id ? String(req.body.player_id).trim() : null;
    if (!entryId && !playerId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'entry_id Or player_id Is Required' },
      });
    }
    const totalDue = Number(req.body?.total_due ?? req.body?.amount);
    if (!Number.isFinite(totalDue) || totalDue < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'A Valid Non-Negative total_due Is Required' },
      });
    }
    const rawTenders = Array.isArray(req.body?.tenders)
      ? req.body.tenders
      : (Array.isArray(req.body?.split_tenders) ? req.body.split_tenders : null);
    if (!rawTenders || rawTenders.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Tender Line Is Required' },
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, settings')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const settlement = reconcileSplitTenderSettlement({
      totalDue,
      tenders: rawTenders,
    });
    if (!settlement.balanced || settlement.shortfall > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'UNBALANCED_SPLIT_TENDER',
          message: 'Split Tender Payout Breakdown Must Equal total_due',
          settlement,
        },
      });
    }

    const key = entryId || playerId;
    const record = {
      key,
      entry_id: entryId,
      player_id: playerId,
      total_due: settlement.totalDue,
      total_tendered: settlement.totalTendered,
      tenders: settlement.tenders,
      by_type: settlement.byType,
      balanced: settlement.balanced,
      recorded_by: staff?.id || null,
      recorded_at: new Date().toISOString(),
    };

    const patched = await applyTournamentSettingsPatch(getSupabase(), {
      tournamentId: tournament.id,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave4_split_tender_payouts) ? fresh.wave4_split_tender_payouts : [];
        const filtered = prev.filter((r) => String(r?.key || r?.entry_id || r?.player_id || '') !== key);
        return { wave4_split_tender_payouts: [...filtered, record].slice(-200) };
      },
    });
    if (patched.notFound) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (patched.conflict) return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    if (patched.error) throw patched.error;

    return res.status(200).json({
      success: true,
      data: {
        split_tender_payout: record,
        split_tender_settlement: settlement,
      },
    });
  } catch (error) {
    console.warn('Record split tender payout error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Record Split Tender Payout' } });
  }
}

async function handlePayout(req, res, tournamentId, staff) {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim().toLowerCase() : '';
  if (action === 'calculate_deal') {
    return handleCalculateDeal(req, res, tournamentId, staff);
  }
  if (action === 'apply_deal') {
    return handleApplyDeal(req, res, tournamentId, staff);
  }
  if (action === 'satellite_preview') {
    return handleSatellitePreview(req, res, tournamentId, staff);
  }
  if (action === 'claim_milestone_seat') {
    return handleClaimMilestoneSeat(req, res, tournamentId, staff);
  }
  if (action === 'tax_forms_preview') {
    return handleTaxFormsPreview(req, res, tournamentId, staff);
  }
  if (action === 'express_payout_queue') {
    return handleExpressPayoutQueue(req, res, tournamentId, staff);
  }
  if (action === 'action_swaps') {
    return handleWave5ActionSwaps(req, res, tournamentId, staff);
  }
  if (action === 'deal_comparison') {
    return handleWave5DealComparison(req, res, tournamentId, staff);
  }
  if (action === 'record_split_tender_payout') {
    return handleRecordSplitTenderPayout(req, res, tournamentId, staff);
  }

  const { player_id, place } = req.body || {};
  const amount = Number(req.body?.amount);

  // amount may legitimately be 0 (e.g. a voided payout correction); only
  // reject missing/non-numeric/negative values.
  // A walk-in entry has no player account, so entry_id alone must identify it.
  if ((!player_id && !req.body?.entry_id) || !place || !Number.isFinite(amount) || amount < 0) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'player_id Or entry_id, place, And A Non-Negative amount Required' } });
  }

  let splitTenderSettlement = null;
  if (Array.isArray(req.body?.split_tenders) && req.body.split_tenders.length > 0) {
    splitTenderSettlement = reconcileSplitTenderSettlement({
      totalDue: amount,
      tenders: req.body.split_tenders,
    });
    if (!splitTenderSettlement.balanced || splitTenderSettlement.shortfall > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'UNBALANCED_SPLIT_TENDER',
          message: 'Split Tender Payout Breakdown Must Equal The Recorded Payout Amount',
          settlement: splitTenderSettlement,
        },
      });
    }
  }

  try {
    const { data: tournament, error: tournamentErr } = await getSupabase()
      .from('commander_tournaments')
      // scheduled_start/actual_start are needed so points only accrue to a
      // season whose window actually contains this event.
      // rebuy_amount/addon_amount/ended_at are needed by the W-2G assessment:
      // the wager it subtracts is the entry's total investment, which falls
      // back to deriving from these prices when total_invested is missing.
      .select('id, name, venue_id, buyin_amount, buyin_fee, rebuy_amount, addon_amount, ended_at, leaderboard_id, scheduled_start, actual_start')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tournamentErr) {
      console.error('[payout] Tournament lookup error:', tournamentErr.message || tournamentErr);
      return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
    }

    // A missing tournament used to fall straight through here: every field
    // below reads off `tournament?.` and the payout was written anyway,
    // against an event that does not exist.
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Venue scope: a valid session for one room must never write a payout
    // into another room's event. See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;

    // RESOLVE ONE ENTRY FIRST.
    //
    // This used to UPDATE ... .eq('player_id', player_id).maybeSingle().
    // register.js deliberately creates a SECOND entry row with the same
    // player_id for a re-entry, so that filter matches two rows, PostgREST
    // rejects the singular response with PGRST116, and `throw error` turned it
    // into a 500. The effect: a payout could not be recorded through this
    // route AT ALL for any player who fired more than one bullet - no W-2G
    // event, no leaderboard points, no payout.
    //
    // The entry that cashed is the one still standing: earlier bullets are
    // already 'eliminated'. Resolve it explicitly (newest non-cancelled), or
    // take an explicit entry_id from the caller, and update by primary key so
    // the statement can only ever touch one row.
    const targetEntryId = await resolvePayoutEntryId(tournamentId, {
      entry_id: req.body?.entry_id,
      player_id
    });

    if (!targetEntryId) {
      return res.status(404).json({
        success: false,
        error: { code: 'ENTRY_NOT_FOUND', message: 'That Player Has No Entry In This Tournament' }
      });
    }

    const placeNum = positionValue(place);
    if (placeNum === undefined || placeNum === null) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'player_id Or entry_id, place, And A Non-Negative amount Required' } });
    }
    // Check and write in one transaction under the tournament's payout lock.
    const recorded = await recordPayoutsUnderLock(getSupabase(), res, tournamentId, [{
      entry_id: String(targetEntryId),
      finish_position: placeNum,
      payout_amount: amount,
      payout_position: placeNum,
      // Only 1st place is the winner; every other paid finish is 'cashed'.
      status: placeNum === 1 ? 'winner' : 'cashed'
    }]);
    if (recorded.answered) return;
    const entry = recorded.entries[0] || null;
    const error = null;

    if (error) throw error;

    if (splitTenderSettlement && entry?.id) {
      const prevMeta = (entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata))
        ? entry.metadata
        : {};
      const { error: splitMetaErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          metadata: {
            ...prevMeta,
            split_tenders: splitTenderSettlement.tenders,
            split_tender_summary: splitTenderSettlement,
          },
        })
        .eq('id', entry.id)
        .eq('tournament_id', tournamentId);
      if (splitMetaErr) {
        console.warn('[payout] split_tenders metadata update warning:', splitMetaErr.message || splitMetaErr);
      } else {
        entry.metadata = {
          ...prevMeta,
          split_tenders: splitTenderSettlement.tenders,
          split_tender_summary: splitTenderSettlement,
        };
      }
    }

    // ── W-2G ──
    // 2026-08-20 fix. This used to fire on gross >= 5000 and record the flat
    // advertised buy-in as the wager, which was wrong twice over: a $5,000
    // min-cash in a $5,000 event nets nothing and is not reportable, and an
    // entry that rebought three times wagered far more than one buy-in.
    // recordTournamentTaxEvent assesses NET of that entry's own total
    // investment, fires only above $5,000 net, sets event_date (the tax
    // compliance list filters on it, so events written with a NULL date were
    // invisible), and refuses to file the same event twice.
    let taxResult = null;
    if (tournament && entry) {
      taxResult = await recordTournamentTaxEvent(getSupabase(), {
        tournament, tournamentId, entry, grossPayout: amount, playerId: player_id,
        venueId: tournament.venue_id
      });
    }

    // Auto-award leaderboard points for this finish
    if (tournament && entry) {
      await awardTournamentPoints(tournament, tournamentId, entry);
    }

    // Optional non-blocking Automated ITM Payout Cage-Window Slip Dispatch
    let payoutSlipsDispatched = 0;
    if (tournament && entry && amount > 0 && req.body?.send_slips !== false) {
      payoutSlipsDispatched = await dispatchPayoutSlips(getSupabase(), {
        tournament,
        tournamentId,
        entries: [entry]
      });
    }

    const singleCompliance = evaluateW2GTournamentPayout({
      grossPayout: amount,
      buyIn: entry?.total_invested ?? tournament?.buyin_amount ?? 0,
      playerName: entry?.player_name || 'Player',
      playerId: player_id,
      entryId: entry?.id || targetEntryId,
      position: place,
    });

    return res.status(200).json({
      success: true,
      data: {
        entry,
        payout_slips_dispatched: payoutSlipsDispatched,
        ...(splitTenderSettlement ? { split_tender_settlement: splitTenderSettlement } : {}),
        compliance_flags: singleCompliance.w2g_required ? [singleCompliance] : [],
        // Surfaced so the cage screen can stop the player at the window
        // instead of discovering the form after they have left.
        w2g: taxResult ? {
          required: taxResult.assessment.reportable,
          recorded: taxResult.recorded,
          gross_amount: taxResult.assessment.gross,
          buy_in: taxResult.assessment.buy_in,
          net_amount: taxResult.assessment.net,
          withholding_required: taxResult.assessment.withholding_required,
          withholding_amount: taxResult.assessment.withholding_amount,
          note: taxResult.assessment.note
        } : null
      }
    });
  } catch (error) {
    console.warn('Payout error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Record Payout' } });
  }
}

/**
 * Bulk final payouts - save all overridden amounts at once
 * Used for deal/chop scenarios at final table
 */
async function handleBulkPayouts(req, res, tournamentId, staff) {
  try {
    const { payouts } = req.body || {};
    // payouts = [{ entry_id?, player_id?, position, amount }, ...]
    //
    // 2026-08-20 fix: deal_only mode. Applying a chop to players who are still
    // seated/active used to stamp status winner/cashed plus a finish_position
    // on each of them. The stats trigger counts only seated/active, so a deal
    // instantly dropped players_remaining to zero and every display showed the
    // tournament as finished while the players were still playing it out.
    // With deal_only (the default for the Deal Calculator) the money is
    // recorded against the entries and in final_payouts, but status and
    // finish_position are left alone so play continues and eliminate.js
    // assigns the real finishing order. Send deal_only: false to force the
    // old finalize-now behavior (paying out a completed tournament).
    const dealOnly = req.body?.deal_only !== false;
    const explicitClear = req.body?.clear === true;

    if (!payouts || !Array.isArray(payouts)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Payouts Array Required' } });
    }

    // P0-18 guard: never wipe a previously saved deal (commander_tournaments.final_payouts)
    // when a client accidentally submits an empty array (e.g. after stripping is_projected rows
    // mid-tournament). Callers must pass explicit clear: true to reset saved payouts.
    if (payouts.length === 0 && !explicitClear) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EMPTY_PAYOUTS',
          message: 'At Least One Non-Projected Payout Is Required. Use Clear To Reset A Saved Deal.'
        }
      });
    }

    // Also block payloads consisting solely of projected preview slots so
    // they can never wipe an already-recorded deal.
    if (!explicitClear && payouts.length > 0 && payouts.every(p => p?.is_projected)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'PROJECTED_ONLY',
          message: 'Projected Finish Slots Cannot Be Saved. Record Actual Finishes Or Use The Deal Calculator.'
        }
      });
    }

    // Get tournament for leaderboard. settings carries the payout denomination
    // and tournament_type drives the satellite/bounty labelling.
    const { data: tournament, error: tournamentErr } = await getSupabase()
      .from('commander_tournaments')
      // scheduled_start/actual_start are needed so points only accrue to a
      // season whose window actually contains this event.
      // rebuy_amount/addon_amount/ended_at additionally feed the W-2G
      // assessment below (net of that entry's own total investment).
      .select('id, name, venue_id, buyin_amount, buyin_fee, rebuy_amount, addon_amount, bounty_amount, tournament_type, settings, ended_at, leaderboard_id, scheduled_start, actual_start')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tournamentErr) {
      console.error('[payout] Bulk payout tournament lookup error:', tournamentErr.message || tournamentErr);
      return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
    }

    // A missing tournament used to fall straight through here: every field
    // below reads off `tournament?.` and the payout was written anyway,
    // against an event that does not exist.
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Venue scope: a valid session for one room must never write a payout
    // into another room's event. See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;

    // ── Denomination rounding on the DEAL path ──
    // A chop struck at the table is paid out of the cage in real notes, so the
    // agreed numbers are rounded to the room's denomination with the remainder
    // going up to 1st place, exactly like the calculated ladder. The total is
    // the total the players agreed on, so nothing is created or lost.
    //
    // Deliberately NOT applied when deal_only is false. That call is the
    // finalize path: it records money that has in most cases already been
    // handed over, and re-rounding it would restate a busted player's cash
    // after they left the building. Send denomination: 1 to skip entirely.
    let roundingRemainder = 0;
    let appliedDenomination = 1;
    // Per-player differences the denomination rounding introduced. Empty when
    // nothing moved. Reported so a chop is never quietly restated.
    let roundingAdjustments = [];
    if (dealOnly && payouts.length > 0) {
      const requested = req.body?.denomination;
      const denomSource = (requested === undefined || requested === null || requested === '')
        ? tournament
        : { settings: { payout_denomination: requested } };
      const denom = payoutDenomination(denomSource);
      // Sorted by position so index 0 really is 1st place. The rows are the
      // same objects as in `payouts`, so writing p.amount here is what the
      // update loop below picks up.
      // Sorted by position so index 0 really is 1st place - that is the row
      // roundPayoutsToDenomination gives the remainder to. `Number(x) || 0`
      // maps a missing or zero position to 0, which sorts it AHEAD of 1st and
      // hands it the entire remainder as though it had won. Rows without a
      // real position now sort last instead.
      const posOf = (r) => {
        const n = Number(r?.position);
        return Number.isFinite(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER;
      };
      const ordered = [...payouts].sort((a, b) => posOf(a) - posOf(b));
      const total = ordered.reduce((s, p) => s + Math.round(Number(p.amount) || 0), 0);
      if (denom > 1 && total > 0) {
        const before = ordered.map(p => Math.round(Number(p.amount) || 0));
        const rounded = roundPayoutsToDenomination(ordered.map(p => p.amount), total, denom);
        ordered.forEach((p, i) => { p.amount = rounded.amounts[i]; });
        roundingRemainder = rounded.remainder;
        appliedDenomination = rounded.denomination;

        // A CHOP IS AN AGREEMENT BETWEEN PLAYERS, AND THIS CHANGES IT.
        //
        // The total is preserved - the header above is right about that - but
        // the SPLIT is not. A 3-way even chop of $10,000 comes off the Deal
        // Calculator as 3334/3333/3333 and leaves here as 3340/3330/3330: 1st
        // gains $6 and the other two lose $3 each, relative to the numbers
        // they shook hands on at the table. The response carried
        // rounding_remainder, but the screen only read `updated`, so nothing
        // ever said the numbers had moved.
        //
        // The rounding itself is kept - the cage pays in real notes and rooms
        // set a denomination on purpose - but it is no longer silent. Every
        // player whose amount changed is named, so the TD can tell the table
        // before anybody is paid.
        roundingAdjustments = ordered
          .map((p, i) => ({
            position: p.position ?? null,
            entry_id: p.entry_id || null,
            player_id: p.player_id || null,
            from: before[i],
            to: Math.round(Number(p.amount) || 0),
            delta: Math.round(Number(p.amount) || 0) - before[i]
          }))
          .filter(a => a.delta !== 0);
      }
    }

    // Resolve every row to its entry once, then record every row that has an
    // entry in ONE call: the prize pool check and the writes happen in one
    // transaction under the tournament's payout lock (recordPayoutsUnderLock),
    // so all of them land or none do.
    const resolvedEntryIds = new Map();
    const rowsByEntry = new Map();
    const preSkipped = new Map();
    for (const p of payouts) {
      if (!p || p.is_projected) continue;
      const rowId = await resolvePayoutEntryId(tournamentId, p);
      resolvedEntryIds.set(p, rowId);
      if (!rowId) continue;
      const amount = Number(p.amount);
      const position = p.position === undefined ? undefined : positionValue(p.position);
      if (!Number.isFinite(amount) || amount < 0 || (p.position !== undefined && position === undefined)) {
        preSkipped.set(p, 'Amount Or Position Is Not A Valid Number. Not Saved.');
        continue;
      }
      const statusPatch = Number(p.position) === 1
        ? { status: 'winner' }
        : (amount > 0 ? { status: 'cashed' } : {});
      const row = { entry_id: String(rowId), payout_amount: amount };
      if (p.position !== undefined) row.payout_position = position;
      if (!dealOnly) {
        if (p.position !== undefined) row.finish_position = position;
        Object.assign(row, statusPatch);
      }
      // The same entry named twice: the later row is the one saved, as the
      // row-by-row updates used to leave it.
      const earlier = rowsByEntry.get(String(rowId));
      if (earlier) preSkipped.set(earlier.p, 'Same Entry Named Again Below. The Later Row Was Saved.');
      rowsByEntry.set(String(rowId), { p, row });
    }
    const writtenById = new Map();
    if (rowsByEntry.size > 0) {
      const recorded = await recordPayoutsUnderLock(
        getSupabase(), res, tournamentId, [...rowsByEntry.values()].map(v => v.row)
      );
      if (recorded.answered) return;
      for (const e of recorded.entries) writtenById.set(String(e.id), e);
    }

    const results = [];
    // Rows this finalize could NOT write. Reported in the response instead of
    // vanishing, so the cage can see that N of M payouts did not land.
    const skipped = [];
    // W-2G assessments raised by this call, echoed back so the finalize screen
    // can name the players the cage must collect a TIN from.
    const w2gEvents = [];
    for (const p of payouts) {
      // 2026-07-25 audit fix: identify the entry by entry_id when provided
      // (chop entries for still-active players may lack player_id); fallback
      // to player_id, and skip rows with neither identifier.
      // In deal_only mode record the money without ending anyone's tournament.
      // 2026-08-20 fix: the finalize screen sends the WHOLE finishing order so
      // every finisher accrues season points, not just the money places. This
      // used to stamp 'cashed' on all of them, rewriting a min-cash-less bustout
      // from 'eliminated' to 'cashed' and telling the cage a player who won
      // nothing had been paid. Status is now only rewritten for a real result:
      // 1st place is the winner, any other finish is 'cashed' only when money
      // actually changed hands. Everyone else keeps the status they had.
      const paidAmount = Number(p.amount) || 0;

      // A PROJECTED slot is the calculator's GUESS at who will finish where,
      // matched to still-active players by current chip count (see
      // handleGetPayouts, `is_projected`). It is a preview, not a result.
      //
      // The TD screen dropped the flag when building this body, so pressing
      // Save at level 5 with 40 players left stamped payout_amount and
      // payout_position onto nine people who were still in their seats. pay.js
      // only refuses when payout_amount <= 0, so the cage window would then
      // hand them the money, and the reconciliation counted them as owed.
      //
      // A chop is different and still allowed: those rows are submitted
      // deliberately for named live players and never carry this flag.
      if (p.is_projected) {
        skipped.push({
          entry_id: p.entry_id || null,
          player_id: p.player_id || null,
          position: p.position ?? null,
          reason: 'Projected Finish, Not A Result. Not Saved.'
        });
        continue;
      }

      // Always update by primary key. Filtering on player_id matched BOTH
      // rows of a re-entry, and the `if (!error && entry)` below then dropped
      // the row without a word: the player was never paid, no points and no
      // W-2G were recorded, `updated` under-counted - and actual_prizepool was
      // still summed from the full payouts array, so the books disagreed with
      // what actually happened.
      const rowEntryId = resolvedEntryIds.get(p) || null;
      if (!rowEntryId) {
        skipped.push({
          entry_id: p.entry_id || null,
          player_id: p.player_id || null,
          position: p.position ?? null,
          reason: 'No Matching Entry In This Tournament'
        });
        continue;
      }

      if (preSkipped.has(p)) {
        skipped.push({
          entry_id: rowEntryId,
          player_id: p.player_id || null,
          position: p.position ?? null,
          reason: preSkipped.get(p)
        });
        continue;
      }

      // Written above, in the one locked call.
      const entry = writtenById.get(String(rowEntryId)) || null;
      const error = null;

      if (error || !entry) {
        // A failure here is REPORTED, never swallowed.
        skipped.push({
          entry_id: rowEntryId,
          player_id: p.player_id || null,
          position: p.position ?? null,
          reason: error?.message || 'Update Matched No Row'
        });
      }

      if (!error && entry) {
        results.push(entry);
        // Auto-award leaderboard points only when finishing order is final.
        // In deal_only mode finish_position is intentionally not set yet, so
        // awarding here would score everyone off a stale or missing position.
        if (tournament && !dealOnly) {
          await awardTournamentPoints(tournament, tournamentId, entry);

          // ── W-2G on the FINALIZE path ──
          // 2026-08-20: this path recorded no tax events at all. Finalize is
          // how nearly every event is paid out, so a room that never used the
          // single-payout POST route filed no W-2G for anybody. Deliberately
          // skipped in deal_only mode: a recorded chop is not yet a payout and
          // the finishing order is not final, so filing then would report a
          // figure that is still going to move.
          try {
            const taxResult = await recordTournamentTaxEvent(getSupabase(), {
              tournament,
              tournamentId,
              entry,
              grossPayout: paidAmount,
              playerId: entry.player_id || p.player_id || null,
              venueId: tournament.venue_id
            });
            if (taxResult?.assessment?.reportable) {
              w2gEvents.push({
                entry_id: entry.id,
                player_id: entry.player_id || null,
                player_name: entry.player_name || null,
                position: p.position,
                recorded: taxResult.recorded,
                reason: taxResult.reason,
                gross_amount: taxResult.assessment.gross,
                buy_in: taxResult.assessment.buy_in,
                net_amount: taxResult.assessment.net,
                withholding_required: taxResult.assessment.withholding_required,
                withholding_amount: taxResult.assessment.withholding_amount,
                note: taxResult.assessment.note
              });
            }
          } catch (taxErr) {
            // A tax-event failure must never roll back a recorded payout: the
            // money has already been agreed. It is logged and surfaced instead.
            console.warn('[payout] W-2G assessment failed:', taxErr?.message || taxErr);
          }
        }
      }
    }

    // Persist the total paid out as the actual prize pool, and the final
    // override table itself in final_payouts (real jsonb column; the GET
    // handler reads it back for the payouts screen).
    // ── Recording the pool ────────────────────────────────────────────────
    // NEVER on the deal path.
    //
    // A chop is struck between the players STILL IN, so `payouts` carries only
    // them - the Deal Calculator builds it from the remaining field. Writing
    // its sum into actual_prizepool therefore REPLACED the tournament's prize
    // pool with the chopped remainder. Concretely: a $50,000 pool where places
    // 4-9 have already been paid $20,000 and the last three chop $30,000 came
    // out as actual_prizepool = 30,000.
    //
    // That number is not cosmetic. effectivePrizePool() returns actual_prizepool
    // whenever it is > 0, so from that moment the payouts screen, the
    // reconciliation, the registration report, the clock and floor-view all
    // believed the pool was 30,000, buildPayoutTable recomputed the whole
    // ladder off it, and the reconciliation raised PAYOUTS_EXCEED_PRIZE_POOL
    // for the rest of the event.
    //
    // A chop redistributes money already collected; it does not change how
    // much was collected. So the pool is only recorded on a true finalize,
    // where `payouts` is the complete ladder. final_payouts is still stored on
    // the deal path - that IS the agreed schedule and the public page reads it.
    // Persist final_payouts only when rows actually landed OR an explicit clear
    // was requested. Never overwrite a recorded deal with an empty or all-skipped payload.
    const persistedPayouts = explicitClear
      ? []
      : payouts.filter(p => !p?.is_projected);
    const payoutsTotal = persistedPayouts.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    let poolErr = null;
    if (explicitClear || results.length > 0) {
      const poolPatch = (!dealOnly && payoutsTotal > 0)
        ? { actual_prizepool: payoutsTotal, final_payouts: persistedPayouts }
        : { final_payouts: persistedPayouts };

      // The result of this write used to be discarded entirely: a rejected
      // update left the entries paid and the tournament's pool stale, silently.
      const poolRes = await getSupabase()
        .from('commander_tournaments')
        .update(poolPatch)
        .eq('id', tournamentId);
      poolErr = poolRes?.error || null;

      if (poolErr) {
        console.error('[payout] failed to record final payouts', {
          tournamentId, dealOnly, code: poolErr.code, message: poolErr.message
        });
      }
    }

    // Optional non-blocking Automated ITM Payout Cage-Window Slip Dispatch (finalized payouts only)
    let payoutSlipsDispatched = 0;
    if (!dealOnly && !explicitClear && results.length > 0 && req.body?.send_slips !== false) {
      payoutSlipsDispatched = await dispatchPayoutSlips(getSupabase(), {
        tournament,
        tournamentId,
        entries: results
      });
    }

    // Non-blocking closed-loop social feed milestone publish on finalized payouts
    if (!dealOnly && !explicitClear && results.length > 0 && tournament?.venue_id) {
      try {
        const winner = results.find((r) => Number(r?.finish_position || r?.payout_position) === 1) || null;
        await publishVenueSocialEvent(getSupabase(), {
          venueId: tournament.venue_id,
          eventType: 'tournament_milestone',
          data: {
            tournament_id: tournamentId,
            tournament_name: tournament.name || 'Tournament',
            milestone: 'payouts_finalized',
            prize_pool: payoutsTotal || Number(tournament.actual_prizepool || 0),
            champion_name: winner?.player_name || null,
          },
        });
      } catch (spErr) {
        console.warn('[payout] social auto-post warning:', spErr?.message || spErr);
      }
    }

    // B-28 (2026-12-07): finalized payouts change earnings and places, so the
    // room's leagues are brought up to date (only once the event is completed;
    // idempotent, so a second save changes nothing).
    if (!dealOnly && !explicitClear && results.length > 0) {
      try {
        await applyTournamentToLeagues(getSupabase(), tournamentId);
      } catch (leagueErr) {
        console.error('[payout] league standings update failed', leagueErr?.message || leagueErr);
      }
    }

    const bulkCompliance = evaluateTournamentPayoutCompliance(
      results,
      Number(tournament?.buyin_amount) || 0
    );

    return res.status(200).json({
      success: true,
      data: {
        updated: results.length,
        // Rows that did not land. Previously these disappeared: `updated` just
        // came out lower than the list the cage submitted, with nothing saying
        // which players were missed.
        skipped,
        skipped_count: skipped.length,
        payouts: results,
        deal_only: dealOnly,
        denomination: appliedDenomination,
        rounding_remainder: roundingRemainder,
        rounding_adjustments: roundingAdjustments,
        w2g_events: w2gEvents,
        compliance_flags: bulkCompliance.flagged,
        payout_slips_dispatched: payoutSlipsDispatched,
        message: poolErr
          ? 'Payout Rows Saved, But Updating The Tournament Prize Pool Summary Failed.'
          : (skipped.length > 0
            ? `${results.length.toLocaleString()} Payout${results.length === 1 ? '' : 's'} Saved. ${skipped.length.toLocaleString()} Could Not Be Written.`
            : (explicitClear
              ? 'Saved Deal Cleared.'
              : (dealOnly
                ? 'Deal Recorded. Play Continues And Finishing Order Is Still Assigned On Elimination.'
                : 'Final Payouts Saved.'))),
        pool_recorded: !dealOnly && payoutsTotal > 0 && !poolErr
      }
    });
  } catch (error) {
    console.warn('Bulk payout error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Save Payouts' } });
  }
}

// Fallback finish-position -> points map used when the venue is running no
// season leaderboard at all. Points still accrue (leaderboard_id null) so a
// room that later creates a season can see who has been playing.
const DEFAULT_FINISH_POINTS = { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10 };

/**
 * The calendar date a tournament counts against for season windows: the
 * venue-local date of its start (2026-11-28; it was the UTC date, so a 7 PM
 * Central start on a season's last day scored into the next season).
 */
function tournamentDate(tournament, timeZone, rolloverHour = 0) {
  const raw = tournament?.actual_start || tournament?.scheduled_start;
  const d = raw ? new Date(raw) : new Date();
  if (Number.isNaN(d.getTime())) return businessDateKey(new Date(), timeZone, rolloverHour);
  return businessDateKey(d, timeZone, rolloverHour);
}

/**
 * Resolve which season leaderboard an event scores into.
 *
 * Order:
 *   1. tournament.leaderboard_id, when it still exists and belongs to the
 *      tournament's venue (a stale id from a cloned template must not silently
 *      score into another room's season).
 *   2. The venue's ACTIVE season whose window contains the event date. This is
 *      the fallback that makes points work without anyone having to attach a
 *      leaderboard to each tournament by hand.
 *   3. Nothing, in which case DEFAULT_FINISH_POINTS is used with a null
 *      leaderboard_id.
 */
async function resolveLeaderboard(tournament) {
  const columns = 'id, venue_id, point_for_entry, point_structure, season_start, season_end, is_active';

  if (tournament?.leaderboard_id) {
    const { data, error: lbByIdErr } = await getSupabase()
      .from('commander_tournament_leaderboards')
      .select(columns)
      .eq('id', tournament.leaderboard_id)
      .maybeSingle();
    if (lbByIdErr) {
      console.error('[payout] Leaderboard lookup by id error:', lbByIdErr.message || lbByIdErr);
    }
    if (data && (tournament.venue_id == null || Number(data.venue_id) === Number(tournament.venue_id))) {
      return data;
    }
  }

  if (tournament?.venue_id != null) {
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), tournament.venue_id);
    const onDate = tournamentDate(tournament, timeZone, rolloverHour);
    const { data, error: lbByVenueErr } = await getSupabase()
      .from('commander_tournament_leaderboards')
      .select(columns)
      .eq('venue_id', tournament.venue_id)
      .eq('is_active', true)
      .lte('season_start', onDate)
      .gte('season_end', onDate)
      .order('season_start', { ascending: false })
      .limit(1);
    if (lbByVenueErr) {
      console.error('[payout] Active leaderboard lookup error:', lbByVenueErr.message || lbByVenueErr);
    }
    if (Array.isArray(data) && data.length > 0) return data[0];
  }

  return null;
}

/**
 * Auto-award tournament leaderboard points when a player's finish is final.
 *
 * Rows are upserted into commander_tournament_points keyed on
 * tournament_id + player_id, or tournament_id + player_name for walk-ins with
 * no profile. Both keys are backed by partial unique indexes
 * (uq_ctp_tournament_player / uq_ctp_tournament_player_name).
 */
export async function awardTournamentPoints(tournament, tournamentId, entry) {
  try {
    if (!entry?.finish_position) return;
    // Nothing to key the row on.
    if (!entry.player_id && !entry.player_name) return;

    const lb = await resolveLeaderboard(tournament);
    const leaderboardId = lb?.id || null;
    const entryPts = lb ? (Number(lb.point_for_entry) || 0) : 0;
    const structure = Array.isArray(lb?.point_structure) ? lb.point_structure : [];

    const positionPts = leaderboardId
      ? (Number(structure.find(s => Number(s?.position) === Number(entry.finish_position))?.points) || 0)
      : (DEFAULT_FINISH_POINTS[entry.finish_position] || 0);

    if (entryPts === 0 && positionPts === 0) return;

    const row = {
      leaderboard_id: leaderboardId,
      points: positionPts,
      entry_points: entryPts,
      finish_position: entry.finish_position,
      rebuy_count: entry.rebuy_count || 0,
      addon_count: entry.addon_taken ? 1 : 0,
      updated_at: new Date().toISOString()
    };

    let existingQuery = getSupabase()
      .from('commander_tournament_points')
      .select('id')
      .eq('tournament_id', tournamentId);
    existingQuery = entry.player_id
      ? existingQuery.eq('player_id', entry.player_id)
      : existingQuery.is('player_id', null).eq('player_name', entry.player_name);
    const { data: existing, error: existingErr } = await existingQuery.maybeSingle();
    if (existingErr) {
      console.error('[payout] Existing tournament points lookup error:', existingErr.message || existingErr);
      return;
    }

    if (existing) {
      const { error } = await getSupabase()
        .from('commander_tournament_points')
        .update(row)
        .eq('id', existing.id);
      if (error) console.warn('Award points update failed:', error.message || error);
      return;
    }

    const { error } = await getSupabase()
      .from('commander_tournament_points')
      .insert({
        ...row,
        tournament_id: tournamentId,
        player_id: entry.player_id || null,
        player_name: entry.player_name || null
      });

    // The select-then-insert above is not atomic against
    // uq_ctp_tournament_player. Two concurrent finalizes both pass the read,
    // one inserts, and the loser used to be console.warn'd and dropped - the
    // player simply never scored. A 23505 here means the row this call was
    // trying to create ALREADY EXISTS, which is the outcome it wanted, so
    // retry as the update it should have been. Every other money route in this
    // file handles 23505 properly; this one did not.
    if (error && isUniqueViolation(error)) {
      let retryQuery = getSupabase()
        .from('commander_tournament_points')
        .update(row)
        .eq('tournament_id', tournamentId);
      retryQuery = entry.player_id
        ? retryQuery.eq('player_id', entry.player_id)
        : retryQuery.is('player_id', null).eq('player_name', entry.player_name);
      const { error: retryErr } = await retryQuery;
      if (retryErr) {
        console.error('[payout] points lost after a concurrent insert', {
          tournamentId, entryId: entry.id, code: retryErr.code, message: retryErr.message
        });
      }
      return;
    }

    if (error) {
      console.error('[payout] award points insert failed', {
        tournamentId, entryId: entry.id, code: error.code, message: error.message
      });
    }
  } catch (err) {
    console.warn('Award points error:', err);
  }
}
