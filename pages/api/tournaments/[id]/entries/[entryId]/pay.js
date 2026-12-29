// @ts-check
/**
 * Mark A Tournament Payout Paid (And Void A Mis-Click)
 * POST /api/commander/tournaments/[id]/entries/[entryId]/pay
 *
 * WHY THIS EXISTS
 * ---------------
 * Recording a payout and PAYING a payout were the same thing in this system,
 * which meant neither happened properly. payout.js writes payout_amount onto
 * the entry; nothing anywhere wrote payout_status, paid_at or paid_by (verified
 * against production 2026-08-20: 337 entry rows, every one of them NULL on all
 * three), and nothing ever wrote a cash_out row to
 * commander_cash_transactions. So the reconciliation report's ACTUAL OUT was
 * structurally zero, CASH_OUT_VARIANCE was always the full prize pool, and the
 * drawer could never balance no matter how carefully the cage worked.
 *
 * This route is the money-leaves-the-drawer event. It does three things in one
 * call, and it is the ONLY place any of them should happen:
 *
 *   1. Stamps the entry paid    payout_status / paid_at / paid_by
 *   2. Writes the ledger row    commander_cash_transactions type 'cash_out',
 *                               linked to the tournament by tournament_id AND
 *                               carrying the entry id in the notes
 *   3. Refuses to do it twice   idempotency_key derived from the entry
 *
 * PAYOUT_STATUS VOCABULARY (binding)
 * ----------------------------------
 * commander_tournament_entries.payout_status is free text with NO check
 * constraint, and production holds only NULL today (337/337). Rather than leave
 * it open, this route standardises the vocabulary on exactly three values and
 * every reader should assume no others exist:
 *
 *   'paid'    money has physically left the drawer. paid_at + paid_by are set
 *             and a live (non-voided) cash_out row exists for the entry.
 *   'unpaid'  the entry is owed money that has not been handed over. NULL means
 *             the same thing (every legacy row), so treat NULL as 'unpaid'.
 *   'voided'  a payment was made and then reversed. paid_at / paid_by are
 *             cleared and the ledger row carries voided_at. The entry is owed
 *             the money again and will reappear in UNPAID_ITM_FINISHERS.
 *
 * reconciliation.js already accepts 'paid' (PAID_STATUSES) and treats anything
 * else without a paid_at as unpaid, so 'unpaid' and 'voided' need no change
 * there.
 *
 * ENTRY.PAYMENT_METHOD IS DELIBERATELY NOT OVERWRITTEN
 * ----------------------------------------------------
 * commander_tournament_entries.payment_method is the BUY-IN method, written by
 * register.js and read by reports.js to break collected money down by method
 * per cashier. Stamping the payout method onto it would silently destroy the
 * buy-in record for every paid finisher. The payout method is authoritative on
 * the cash_out ledger row (which is what the reconciliation report groups by)
 * and is mirrored into entry metadata.payout_payment_method for display.
 *
 * IDEMPOTENCY
 * -----------
 * Same mechanism the rebuy/add-on RPCs use: a unique partial index on
 * commander_cash_transactions.idempotency_key. The key is derived from the
 * entry so a double-tapped Pay button cannot pay twice even if both requests
 * land in the same millisecond. Re-pay after a void gets attempt :2, :3 ... so
 * the history of a corrected payment is preserved rather than overwritten.
 *
 * Body:
 *   { amount?, payment_method?, notes?, force?: boolean }        pay
 *   { action: 'void', reason? }                                  reverse
 *
 * Auth: STAFF, venue-scoped.
 */
import { getTournamentInvestment } from '../../../../../../src/lib/commander/tournamentInvestment.server';
import { readLiveTournamentPayouts } from '../../../../../../src/lib/commander/tournamentPayoutReceipt.server';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../../../src/lib/commander/audit';
import { isUniqueViolation } from '../../../../../../src/lib/commander/dbErrors';
import { entryBountyWinnings } from '../../../../../../src/lib/commander/tournamentBounty';
import {
  CASH_TX_PAYMENT_METHODS,
  DEFAULT_PAYMENT_METHOD
} from '../../../../../../src/lib/commander/paymentMethods';
import { isSameVenue } from '../../../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../../../src/lib/commander/roleGuard';
import { readCashierStaffAttribution } from '../../../../../../src/lib/commander/cashierReceiptDetails.server';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../../../../src/lib/commander/dualCustody';
import { resolveMemberCashTag, placeMemberTag, stripMemberTags, memberTagOf } from '../../../../../../src/lib/commander/cashMemberTag';
import {
  checkExpiredIdStop, readIdExpiredOverrideReason, recordExpiredIdOverride, withIdExpiredOverrideMarker, OVERRIDE_NOT_RECORDED,
} from '../../../../../../src/lib/commander/expiredIdStop';
import { entryPlayerName } from '../../../../../../src/lib/commander/tournamentTicket';
import { evaluatePromoPayout1099Gate } from '../../../../../../src/lib/commander/promo1099MiscAggregator';
import { verifyPromoStaffPin } from '../../../../../../src/lib/commander/promotionCompliance';
import { verifyPin } from '../../../../../../src/lib/commander/auth';

let _supabase = null;
/**
 * The payout row's note. `memberTag` is the tag the database confirmed for
 * this venue (resolveMemberCashTag in cashMemberTag.js, 2026-12-18), never a
 * request field: the ledger's own [MEMBER:<id>] tag, the one the cashier POST
 * and the buy-in row write, so the payout is in the member's by-id Title 31
 * total and history (2026-12-17; it used to carry a name only). The tag leads
 * the note, as on the buy-in row; the one reader of this note
 * (reconciliation.js ENTRY_ID_IN_NOTES) matches "(ID: <entry>)" anywhere. A
 * tag typed into the staff note is removed: the tag is an identity claim and
 * only the database's answer may make it.
 */
export function payoutNotes({ entry, tournament, playerName, place = null, staffNote = '', memberTag = '' }) {
  const typedNote = stripMemberTags(staffNote);
  const text = [
    `Tournament Payout: ${playerName} (ID: ${entry.id})`,
    place ? `Place ${place}` : null,
    tournament?.name ? `Event: ${tournament.name}` : null,
    typedNote || null
  ].filter(Boolean).join(' | ');
  return placeMemberTag(text, memberTag);
}

/**
 * The tag for the member this entry was registered to (metadata.member_id,
 * stamped by the register route), else the single member of this venue on
 * the entry's player account, decided by the database's one rule
 * (commander_member_cash_tag). An id that is not a member of THIS venue tags
 * nothing. A failed read is reported, not guessed: the caller stops before
 * any write.
 */
async function entryMemberTag(entry, tournament) {
  try {
    const memberTag = await resolveMemberCashTag(getSupabase(), tournament.venue_id, {
      memberId: entry?.metadata?.member_id ?? null,
      playerId: entry?.player_id ?? null,
    });
    return { memberTag, error: null };
  } catch (error) {
    return { memberTag: '', error };
  }
}

function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/pay');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// The three values payout_status may hold. See the header block.
export const PAYOUT_STATUS_PAID = 'paid';
export const PAYOUT_STATUS_UNPAID = 'unpaid';
export const PAYOUT_STATUS_VOIDED = 'voided';

const PENDING_CHEST = {
  code: 'MYSTERY_DRAW_PENDING',
  message: 'Choose All Pending Mystery Bounty Chests For This Player Before Paying.'
};

// commander_cash_transactions.payment_method CHECK. This list used to live
// here; it now comes from the shared vocabulary so it cannot drift from the
// copies register.js and payoutPayments.js carried (both of which had).
// See src/lib/commander/paymentMethods.js for the constraint it mirrors.

/** Rounded to cents, matching numeric(12,2) on both money columns. */
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * The idempotency key prefix for one entry's payouts.
 *
 * Every payment attempt for the entry shares this prefix, so the whole history
 * (including voided attempts) can be read back with a single prefix query and
 * the next attempt number derived from it.
 */
function payKeyPrefix(entryId) {
  return `tournament-payout:${entryId}`;
}

/** The name the cage knows this player by, and the ledger stores. */
function entryName(entry) {
  return entryPlayerName(entry, undefined, 'Unknown Player');
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    // 2026-12-10 route audit (CMD-B). Paying a prize writes a cash_out row to
    // the drawer and voiding one reopens the debt; both answered any staff
    // session (dealer, brush, security). The pay sheet lives on the TD Payouts
    // and Results pages: owner, manager, dual rate, floor, and the cashier on
    // Results. The route now answers those roles only.
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Paying Tournament Prizes')) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const { id: tournamentId, entryId } = req.query;
    if (!tournamentId || !entryId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament Id And Entry Id Are Both Required' }
      });
    }

    const action = String(req.body?.action || 'pay').toLowerCase();
    const ticket = action === 'ticket_pay';
    const loaded = await loadContext(tournamentId, entryId, staff, ticket ? 'pay' : action);
    if (loaded.error || !loaded.tournament || !loaded.entry) {
      return res.status(loaded.status || 404).json({ success: false, error: loaded.error });
    }
    const ctx = { tournament: loaded.tournament, entry: loaded.entry };

    if (action === 'ticket_status') {
      const { rows, error } = await loadPayRows(ctx.tournament.id, ctx.entry.id);
      if (error) return res.status(503).json({ success: false, error: { code: 'LEDGER_UNAVAILABLE' } });
      return res.status(200).json({ success: true, data: { spent: ticketSpent(ctx.entry, rows) } });
    }
    if (action === 'receipt') return readPaidReceipt(res, ctx);
    if (action === 'void') {
      return voidPayment(req, res, ctx, staff);
    }
    if (!ticket && action !== 'pay') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: "action Must Be 'pay', 'void', Or 'receipt'" }
      });
    }
    return payEntry(req, res, ctx, staff, ticket);

  } catch (err) {
    try { reportApiError(err, req); } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    console.warn('[tournament pay] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

/**
 * Load the tournament and the entry, venue-scoped.
 * Returns { tournament, entry } or { status, error }.
 */
async function loadContext(tournamentId, entryId, staff, action) {
  const { data: tournament, error: tErr } = await getSupabase()
    .from('commander_tournaments')
    .select('id, venue_id, name, status, tournament_type, buyin_amount, buyin_fee, parent_tournament_id, settings')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tErr) {
    console.warn('[tournament pay] tournament read failed:', tErr.message || tErr);
    return { status: 500, error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament' } };
  }
  if (!tournament) {
    return { status: 404, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } };
  }
  // One shared check. This spelling fell OPEN on a null venue_id.
  // 2026-09-03: this helper has no `res` in scope - the old
  // `denyCrossVenue(res, ...)` line threw ReferenceError on EVERY request that
  // reached it (i.e. every request for a tournament that exists), which the
  // handler's catch turned into a 500. Return the refusal as data instead; the
  // handler already knows how to send { status, error }.
  if (!isSameVenue(staff, tournament)) {
    return { status: 403, error: { code: 'WRONG_VENUE', message: 'Tournament Belongs To A Different Venue' } };
  }

  // Check before reading the prize and bounty balances. A pick commits its
  // credit with its selection, so the following entry read sees that credit.
  // Checking only the final paid flag is too late: force can already have
  // voided the previous payment and the cash row is inserted before the flag.
  if (action === 'pay' && tournament.tournament_type === 'mystery_bounty') {
    const { data: pending, error: drawError } = await getSupabase()
      .from('commander_mystery_chest_draws')
      .select('id')
      .eq('tournament_id', tournamentId)
      .eq('winner_id', entryId)
      .is('selected', null)
      .limit(1);
    if (drawError || !Array.isArray(pending)) {
      return { status: 503, error: { code: 'MYSTERY_DRAW_UNAVAILABLE', message: 'Could Not Verify Mystery Bounties. Check The Draw And Try Again.' } };
    }
    if (pending.length) return { status: 409, error: PENDING_CHEST };
  }

  // bounty_winnings arrived in a later migration; fall back so a deploy that
  // lands before it still pays people.
  const columns = `id, tournament_id, player_id, player_name, status, finish_position,
    payout_amount, payout_position, payout_status, paid_at, paid_by, total_invested, metadata,
    profiles (id, display_name)`;

  let { data: entry, error: eErr } = await getSupabase()
    .from('commander_tournament_entries')
    .select(`${columns}, bounty_winnings`)
    .eq('id', entryId)
    .eq('tournament_id', tournamentId)
    .maybeSingle();

  if (eErr && (eErr.code === '42703' || eErr.code === 'PGRST204' ||
    /column .* does not exist/i.test(String(eErr.message || '')))) {
    ({ data: entry, error: eErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select(columns)
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .maybeSingle());
  }

  if (eErr) {
    console.warn('[tournament pay] entry read failed:', eErr.message || eErr);
    return { status: 500, error: { code: 'DB_ERROR', message: 'Failed To Read The Entry' } };
  }
  if (!entry) {
    return { status: 404, error: { code: 'NOT_FOUND', message: 'Entry Not Found In This Tournament' } };
  }

  return { tournament, entry };
}

/**
 * Every payout ledger row ever written for this entry, newest last.
 * Voided rows are included on purpose: they are what the next attempt number is
 * counted from, and they are the audit trail of a corrected payment.
 */
async function loadPayRows(tournamentId, entryId) {
  const { data, error } = await getSupabase()
    .from('commander_cash_transactions')
    .select('id, type, amount, payment_method, player_name, notes, idempotency_key, created_at, voided_at, void_reason')
    // tournament_id first: it is indexed, and every row this route writes
    // carries it. Without it the LIKE below is a sequential scan of the whole
    // venue ledger on every single payment.
    .eq('tournament_id', tournamentId)
    .like('idempotency_key', `${payKeyPrefix(entryId)}%`)
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) {
    console.warn('[tournament pay] payout ledger read failed:', error.message || error);
    return { rows: null, error };
  }
  return { rows: data || [], error: null };
}

/**
 * 2026-12-10 (lane CMD-C). Voiding a prize payment is voiding cage money, and
 * the cage route asks for a manager above the room's Dual Custody Threshold.
 * These routes did not: a floor or cashier session could void a paid prize of
 * any size (a void here, or a forced re-pay, which voids the earlier row).
 * Same rule, same function. The person judged is the PIN override when the
 * pay sheet sends one, otherwise the session on the device.
 *
 * Returns { actor } to carry on, or null when it has answered.
 */
async function approveCashRowVoid(req, res, staff, tournament, row, what) {
  const approving = await resolveApprovingStaff(req, staff);
  if (approving.error) {
    res.status(approving.error.status).json({
      success: false,
      error: { code: 'INVALID_OVERRIDE', message: approving.error.message }
    });
    return null;
  }
  const refusal = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  if (row && await refuseWithoutDualCustody(getSupabase(), refusal, {
    venueId: tournament.venue_id, amount: row.amount, actorStaff: approving.staff, what
  })) {
    // Same codes as the cage route, in this route's error shape.
    res.status(refusal.statusCode).json({
      success: false,
      error: {
        code: refusal.body?.code || 'MANAGER_APPROVAL_REQUIRED',
        message: refusal.body?.error || 'Manager Approval Required'
      }
    });
    return null;
  }
  return { actor: approving.staff };
}

/** The one live (non-voided) payout row, if there is one. */
function liveRow(rows) {
  return (rows || []).find(r => !r.voided_at && r.type === 'cash_out') || null;
}

async function readPaidReceipt(res, { tournament, entry }) {
  const { data: payments, error } = await readLiveTournamentPayouts(getSupabase(), {
    venue_id: tournament.venue_id, tournament_id: tournament.id,
  }, entry.id);
  if (error) throw error;
  if (payments.length !== 1 || !(money(payments[0].amount) > 0)) {
    return res.status(409).json({
      success: false,
      error: { code: 'PAID_RECEIPT_UNAVAILABLE', message: 'No Verified Current Payment Receipt Was Found.' },
    });
  }
  const payment = payments[0];
  const hasSnapshot = entry.metadata?.payout_transaction_id === payment.id &&
    Object.hasOwn(entry.metadata, 'payout_total_invested');
  const totalInvested = hasSnapshot
    ? entry.metadata.payout_total_invested
    : await getTournamentInvestment(getSupabase(), tournament, entry);
  const { staff_name: paidBy } = await readCashierStaffAttribution(getSupabase(), { ...payment, venue_id: tournament.venue_id });
  return res.status(200).json({
    success: true,
    data: {
      tournament_name: tournament.name || 'Tournament',
      player_name: payment.player_name || entryName(entry),
      position: entry.payout_position || entry.finish_position || null,
      amount: money(payment.amount),
      payment_method: payment.payment_method || null,
      transaction_id: payment.id,
      staff_name: paidBy,
      total_invested: totalInvested,
      paid_at: payment.created_at,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// PAY
// ─────────────────────────────────────────────────────────────────────────────

// All copies identify the same original prize. A manager's later reversal
// can reopen the manual correction flow but never revives paper at the cage.
function ticketSpent(entry, rows) {
  return Boolean(rows?.length || entry.paid_at || entry.metadata?.payout_voided_at ||
    ['paid', 'voided'].includes(String(entry.payout_status || '').toLowerCase()));
}

function refuseSpentTicket(res) {
  return res.status(409).json({ success: false,
    error: { code: 'ALREADY_PAID', message: 'This Ticket Was Already Cashed Out' } });
}

async function payEntry(req, res, { tournament, entry }, staff, ticket) {
  const owed = money(entry.payout_amount);

  // A payout that was never recorded is not a payout. The TD records the money
  // on the payouts screen first; the cage then hands it over here. Paying an
  // unrecorded amount would put cash in the ledger that reconciles against
  // nothing at all.
  if (!(owed > 0)) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'NO_PAYOUT_AMOUNT',
        message: `${entryName(entry)} Has No Payout Amount Recorded. Record The Payout On The Payouts Screen First, Then Pay.`
      }
    });
  }

  // amount is optional and defaults to what is owed. When it IS sent it must be
  // a real positive number, and it may never exceed what this entry could
  // legitimately be owed (the recorded payout plus any bounty winnings that are
  // being handed over at the same window). A fat-fingered extra zero is a cash
  // discrepancy nobody finds until the drawer is counted.
  const bounty = money(entryBountyWinnings(entry));
  const ceiling = money(owed + bounty);
  let amount = owed;
  if (req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== '') {
    const requested = money(req.body.amount);
    if (!(requested > 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'amount Must Be A Positive Number' }
      });
    }
    if (requested > ceiling) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'AMOUNT_EXCEEDS_OWED',
          message: `${amount.toLocaleString()} Is Recorded For ${entryName(entry)} But ${requested.toLocaleString()} Was Entered. The Most This Entry Can Be Paid Is ${ceiling.toLocaleString()}.`
        }
      });
    }
    amount = requested;
  }

  const rawMethod = req.body?.payment_method;
  let paymentMethod = DEFAULT_PAYMENT_METHOD;
  if (rawMethod !== undefined && rawMethod !== null && rawMethod !== '') {
    if (!CASH_TX_PAYMENT_METHODS.includes(rawMethod)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_PAYMENT_METHOD',
          message: `payment_method Must Be One Of: ${CASH_TX_PAYMENT_METHODS.join(', ')}`
        }
      });
    }
    paymentMethod = rawMethod;
  }

  const staffNote = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 300) : '';
  const force = !ticket && req.body?.force === true;

  const { rows, error: rowsErr } = await loadPayRows(tournament.id, entry.id);
  if (rowsErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Read The Payout Ledger For This Entry' }
    });
  }

  const existing = liveRow(rows);
  const flaggedPaid = String(entry.payout_status || '').toLowerCase() === PAYOUT_STATUS_PAID || !!entry.paid_at;

  if (ticket && ticketSpent(entry, rows)) return refuseSpentTicket(res);

  // Resolved BEFORE any write (the void of a prior row included), so a failed
  // member read leaves the ledger exactly as it was and the retry is clean.
  const payoutMember = await entryMemberTag(entry, tournament);
  if (payoutMember.error) {
    console.warn('[tournament pay] member link read failed:', payoutMember.error.message || payoutMember.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Confirm The Member On This Entry. Nothing Was Paid.' }
    });
  }

  if ((existing || flaggedPaid) && !force) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'ALREADY_PAID',
        message: existing
          ? `${entryName(entry)} Was Already Paid ${money(existing.amount).toLocaleString()}. Void That Payment First, Or Send force To Re-Pay.`
          : `${entryName(entry)} Is Already Marked Paid. Send force To Re-Pay.`
      },
      data: existing ? {
        transaction_id: existing.id,
        amount: money(existing.amount),
        paid_at: entry.paid_at || existing.created_at
      } : undefined
    });
  }

  // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before
  // any write (the void of a prior row included).
  let idExpiredOverride = null;
  {
    const overrideReason = readIdExpiredOverrideReason(req.body);
    const approving = overrideReason.supplied ? await resolveApprovingStaff(req, staff) : { staff };
    if (approving.error) {
      return res.status(approving.error.status).json({ success: false, error: { code: 'MANAGER_APPROVAL_REQUIRED', message: approving.error.message } });
    }
    const idStop = await checkExpiredIdStop(getSupabase(), {
      venueId: tournament.venue_id, memberId: memberTagOf(payoutMember.memberTag), type: 'cash_out',
      paymentMethods: [paymentMethod], body: req.body, approvingStaff: approving.staff,
      // A recorded payout was already answered (ALREADY_PAID, loadPayRows) above.
      recordedKey: null,
    });
    if (!idStop.ok) return res.status(idStop.status).json({ success: false, error: { code: idStop.code, message: idStop.message } });
    if (idStop.override) {
      if (!(await recordExpiredIdOverride(idStop.override, {
        venueId: tournament.venue_id, amount, type: 'cash_out', operationKey: payKeyPrefix(entry.id), route: 'tournament_payout', req,
      }))) {
        return res.status(OVERRIDE_NOT_RECORDED.status).json({ success: false, error: { code: OVERRIDE_NOT_RECORDED.code, message: OVERRIDE_NOT_RECORDED.message } });
      }
      idExpiredOverride = idStop.override;
    }
  }

  // IRS Form 1099-MISC pre-payout W-9 TIN gate for zero-buy-in freerolls and promotional mystery chest/bounty payouts below W-2G net $5,000
  let w9OverrideAuditDigest = null;
  {
    const preInvested = await getTournamentInvestment(getSupabase(), tournament, entry);
    const effectiveInvested = preInvested !== null && preInvested !== undefined
      ? Number(preInvested)
      : Number(entry?.total_invested || 0);
    const isZeroBuyinFreeroll =
      Number(tournament?.buyin_amount || 0) === 0
      && Number(tournament?.buyin_fee || 0) === 0
      && effectiveInvested === 0;
    const isPromoMysteryOrBounty =
      bounty > 0
      && (
        String(tournament?.tournament_type || '').toLowerCase() === 'mystery_bounty'
        || Boolean(entry?.metadata?.promo_bounty)
      );
    const netTournamentWinnings = money(amount - effectiveInvested);
    if ((isZeroBuyinFreeroll || isPromoMysteryOrBounty) && (netTournamentWinnings <= 5000 || req.body?.enforce_1099_misc_gate === true)) {
      const proposedPromoUsd = isZeroBuyinFreeroll ? amount : Math.min(amount, bounty);
      let w9ApprovingStaff = staff;
      if (req.body?.w9_override_reason) {
        if (req.body?.w9_override_pin) {
          const pinRes = await verifyPromoStaffPin(getSupabase(), res, {
            pin: String(req.body.w9_override_pin).trim(),
            venueId: tournament.venue_id,
            actorStaff: staff,
            verifyPinFn: verifyPin,
            tag: 'tournament-w9-override',
            who: 'Manager',
            codes: { invalid: 'INVALID_OVERRIDE_PIN', wrongVenue: 'OVERRIDE_WRONG_VENUE' },
          });
          if (!pinRes) return;
          w9ApprovingStaff = pinRes.staff;
        } else {
          const resolvedW9Actor = await resolveApprovingStaff(req, staff);
          if (resolvedW9Actor.error) {
            return res.status(resolvedW9Actor.error.status).json({
              success: false,
              error: { code: 'MANAGER_APPROVAL_REQUIRED', message: resolvedW9Actor.error.message },
            });
          }
          w9ApprovingStaff = resolvedW9Actor.staff;
        }
      }
      const w9Gate = await evaluatePromoPayout1099Gate(getSupabase(), {
        venueId: tournament.venue_id,
        memberId: memberTagOf(payoutMember.memberTag) || entry?.metadata?.member_id || null,
        playerId: entry?.player_id || null,
        playerName: entryName(entry),
        proposedAmountUsd: proposedPromoUsd,
        rawTin: req.body?.w9_tin || req.body?.tin || null,
        overrideReason: req.body?.w9_override_reason || null,
        staffId: w9ApprovingStaff?.id || null,
        staffName: w9ApprovingStaff?.display_name || w9ApprovingStaff?.name || null,
        staffRole: w9ApprovingStaff?.role || null,
        targetId: entry.id,
        excludeTournamentEntryId: entry.id,
      });
      if (w9Gate.blocked) {
        return res.status(w9Gate.status).json({
          success: false,
          code: w9Gate.code,
          summary: w9Gate.summary,
          error: {
            code: w9Gate.code,
            message: w9Gate.error,
          },
          data: {
            summary: w9Gate.summary,
          },
        });
      }
      if (w9Gate.override_applied && w9Gate.audit_witness_digest) {
        w9OverrideAuditDigest = w9Gate.audit_witness_digest;
      }
    }
  }

  // Re-pay: the prior row is voided FIRST so the drawer never shows two live
  // payouts for one place, not even for the moment between the two writes.
  let voidedPrior = null;
  if (existing && force) {
    const approved = await approveCashRowVoid(req, res, staff, tournament, existing, 'Re-Paying A Prize');
    if (!approved) return;
    const voidActor = approved.actor;
    const { data: voided, error: voidErr } = await getSupabase()
      .from('commander_cash_transactions')
      .update({
        voided_at: new Date().toISOString(),
        voided_by: (voidActor && voidActor.id) || staff.id || null,
        void_reason: `Superseded By A Corrected Payout${staffNote ? `: ${staffNote}` : ''}`
      })
      .eq('id', existing.id)
      .is('voided_at', null)
      .select('id, amount')
      .maybeSingle();

    if (voidErr) {
      console.warn('[tournament pay] failed to void the prior payout row:', voidErr.message || voidErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'The Previous Payment Could Not Be Voided, So Nothing Was Re-Paid.' }
      });
    }
    // Lost the race to another void. The re-pay is still correct: there is now
    // no live row, so fall through and write the new one.
    voidedPrior = voided ? { id: voided.id, amount: money(voided.amount) } : null;
  }

  // Attempt number counts EVERY prior row, live or voided, so a corrected
  // payment never collides with the key of the payment it replaces.
  const attempt = (rows || []).length + 1;
  const idempotencyKey = attempt === 1
    ? payKeyPrefix(entry.id)
    : `${payKeyPrefix(entry.id)}:${attempt}`;

  const playerName = entryName(entry);
  const place = Number(entry.payout_position) || Number(entry.finish_position) || null;
  // The entry id in the notes is what reconciliation.js parses (ENTRY_ID_IN_NOTES)
  // to link a ledger row back to an entry. The format is load-bearing.
  // The confirmed member tag is placed on the row inside payoutNotes.
  let notes = payoutNotes({ entry, tournament, playerName, place, staffNote, memberTag: payoutMember.memberTag });
  if (idExpiredOverride) notes = withIdExpiredOverrideMarker(notes);

  const { data: inserted, error: insertErr } = await getSupabase()
    .from('commander_cash_transactions')
    .insert({
      venue_id: tournament.venue_id,
      tournament_id: tournament.id,
      player_name: playerName,
      type: 'cash_out',
      amount,
      payment_method: paymentMethod,
      processed_by: staff.id || null,
      notes,
      idempotency_key: idempotencyKey
    })
    .select('id, amount, payment_method, created_at')
    .maybeSingle();

  let transaction = inserted || null;
  let replayed = false;

  if (insertErr) {
    if (insertErr.message === 'MYSTERY_DRAW_PENDING') {
      return res.status(409).json({ success: false, error: PENDING_CHEST });
    }
    // Two devices tapped Pay at the same instant. The unique index on
    // idempotency_key means exactly one insert wins; the loser reports the
    // WINNER's row and success, because the money moved exactly once, which is
    // the whole point of the key.
    if (isUniqueViolation(insertErr)) {
      // Never acknowledge another cashier's winning insert as permission to hand out cash.
      if (ticket) return refuseSpentTicket(res);
      const { data: winner, error: winnerErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('id, amount, payment_method, created_at')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (winnerErr) {
        console.error('[tournament pay] Idempotency winner lookup error:', winnerErr.message || winnerErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Database Error' }
        });
      }
      if (winner) {
        transaction = winner;
        replayed = true;
      } else {
        return res.status(409).json({
          success: false,
          error: { code: 'ALREADY_PAID', message: 'That Payment Was Already Recorded By Another Device.' }
        });
      }
    } else {
      console.error('[tournament pay] cash_out insert failed', {
        tournament_id: tournament.id, entry_id: entry.id, amount,
        code: insertErr.code, message: insertErr.message, details: insertErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'The Cash Drawer Row Could Not Be Written, So The Entry Was Not Marked Paid.' }
      });
    }
  }

  // Entry flags LAST. If this fails the money row still exists, which is the
  // safe direction: reconciliation reports an unexplained cash_out (loud) rather
  // than a paid entry with no money leaving the drawer (silent).
  const paidAt = transaction?.created_at || new Date().toISOString();
  const hasSnapshot = transaction?.id && entry.metadata?.payout_transaction_id === transaction.id &&
    Object.hasOwn(entry.metadata, 'payout_total_invested');
  const totalInvested = hasSnapshot
    ? entry.metadata.payout_total_invested
    : await getTournamentInvestment(getSupabase(), tournament, entry);
  const metadata = {
    ...(entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}),
    // Deliberately NOT written to entry.payment_method, which holds the BUY-IN
    // method. See the header block.
    payout_payment_method: paymentMethod,
    payout_transaction_id: transaction?.id || null,
    payout_paid_amount: amount,
    payout_attempt: attempt,
    payout_total_invested: totalInvested,
    ...(staffNote ? { payout_note: staffNote } : {}),
    ...(w9OverrideAuditDigest ? { w9_override_audit_sha256: w9OverrideAuditDigest } : {}),
  };

  const { data: updatedEntry, error: entryErr } = await getSupabase()
    .from('commander_tournament_entries')
    .update({
      payout_status: PAYOUT_STATUS_PAID,
      paid_at: paidAt,
      paid_by: staff.id || null,
      metadata
    })
    .eq('id', entry.id)
    .eq('tournament_id', tournament.id)
    .select('id, player_name, payout_amount, payout_status, paid_at, paid_by, finish_position, payout_position')
    .maybeSingle();

  if (entryErr) {
    console.error('[tournament pay] entry paid flags write failed', {
      entry_id: entry.id, transaction_id: transaction?.id,
      code: entryErr.code, message: entryErr.message
    });
    return res.status(500).json({
      success: false,
      error: {
        code: 'PARTIAL_WRITE',
        message: 'The Cash Row Was Recorded But The Entry Could Not Be Marked Paid. Reconcile This Entry Before Closing The Drawer.'
      },
      data: { transaction_id: transaction?.id || null, amount }
    });
  }

  await logAction({ action: 'pay_tournament_payout', category: 'tournament' }, {
    venueId: tournament.venue_id,
    staffId: staff.id,
    targetId: entry.id,
    targetType: 'commander_tournament_entries',
    targetName: playerName,
    metadata: {
      tournament_id: tournament.id,
      entry_id: entry.id,
      player_name: playerName,
      amount,
      payout_amount: owed,
      payment_method: paymentMethod,
      finish_position: place,
      transaction_id: transaction?.id || null,
      attempt,
      replayed,
      forced: force,
      voided_prior_transaction_id: voidedPrior?.id || null
    },
    req
  }).catch(err => console.warn('[tournament pay] audit log failed:', err?.message || err));

  return res.status(200).json({
    success: true,
    data: {
      entry: updatedEntry,
      entry_id: entry.id,
      player_name: playerName,
      amount,
      payout_amount: owed,
      // Non-zero when the cage handed over more or less than the recorded
      // payout. Surfaced so the screen can say so rather than leaving it for
      // the reconciliation report to discover at 3am.
      variance: money(amount - owed),
      payment_method: paymentMethod,
      payout_status: PAYOUT_STATUS_PAID,
      paid_at: paidAt,
      transaction_id: transaction?.id || null,
      total_invested: totalInvested,
      staff_name: staff.display_name || (staff.id ? `Staff ID ${staff.id}` : ''),
      attempt,
      replayed,
      voided_prior: voidedPrior,
      message: replayed
        ? `${playerName} Was Already Paid ${amount.toLocaleString()}. Nothing Moved Twice.`
        : `${playerName} Paid ${amount.toLocaleString()}.`
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// VOID
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reverse a payment, both sides.
 *
 * The ledger row is marked voided rather than deleted (reconciliation.js
 * excludes `voided_at IS NOT NULL` from both the linked read and the drawer
 * sweep, so voided money correctly stops counting while the row survives for
 * audit), and the entry drops back to 'voided' with paid_at / paid_by cleared,
 * which puts it back on the UNPAID_ITM_FINISHERS list.
 */
async function voidPayment(req, res, { tournament, entry }, staff) {
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
    ? req.body.reason.trim().slice(0, 300)
    : 'Voided By Staff';

  const { rows, error: rowsErr } = await loadPayRows(tournament.id, entry.id);
  if (rowsErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Read The Payout Ledger For This Entry' }
    });
  }

  const existing = liveRow(rows);
  const flaggedPaid = String(entry.payout_status || '').toLowerCase() === PAYOUT_STATUS_PAID || !!entry.paid_at;

  if (!existing && !flaggedPaid) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'NOT_PAID',
        message: `${entryName(entry)} Has No Payment To Void.`
      }
    });
  }

  const approved = await approveCashRowVoid(req, res, staff, tournament, existing, 'Voiding A Prize Payment');
  if (!approved) return;
  const voidActor = approved.actor;

  let voidedTransaction = null;
  if (existing) {
    const { data: voided, error: voidErr } = await getSupabase()
      .from('commander_cash_transactions')
      .update({
        voided_at: new Date().toISOString(),
        voided_by: (voidActor && voidActor.id) || staff.id || null,
        void_reason: reason
      })
      .eq('id', existing.id)
      .is('voided_at', null)
      .select('id, amount, created_at')
      .maybeSingle();

    if (voidErr) {
      console.warn('[tournament pay] void failed:', voidErr.message || voidErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'The Cash Row Could Not Be Voided. The Entry Is Still Marked Paid.' }
      });
    }
    voidedTransaction = voided ? { id: voided.id, amount: money(voided.amount) } : null;
  }

  const metadata = {
    ...(entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}),
    payout_voided_at: new Date().toISOString(),
    payout_void_reason: reason,
    payout_voided_transaction_id: voidedTransaction?.id || existing?.id || null
  };
  delete metadata.payout_transaction_id;
  delete metadata.payout_total_invested;
  delete metadata.payout_paid_amount;
  delete metadata.payout_payment_method;

  const { data: updatedEntry, error: entryErr } = await getSupabase()
    .from('commander_tournament_entries')
    .update({
      payout_status: PAYOUT_STATUS_VOIDED,
      paid_at: null,
      paid_by: null,
      metadata
    })
    .eq('id', entry.id)
    .eq('tournament_id', tournament.id)
    .select('id, player_name, payout_amount, payout_status, paid_at, paid_by, finish_position, payout_position')
    .maybeSingle();

  if (entryErr) {
    console.error('[tournament pay] entry void flags write failed', {
      entry_id: entry.id, code: entryErr.code, message: entryErr.message
    });
    return res.status(500).json({
      success: false,
      error: {
        code: 'PARTIAL_WRITE',
        message: 'The Cash Row Was Voided But The Entry Is Still Marked Paid. Reconcile This Entry Before Closing The Drawer.'
      }
    });
  }

  await logAction({ action: 'void_tournament_payout', category: 'tournament' }, {
    venueId: tournament.venue_id,
    staffId: staff.id,
    targetId: entry.id,
    targetType: 'commander_tournament_entries',
    targetName: entryName(entry),
    metadata: {
      tournament_id: tournament.id,
      entry_id: entry.id,
      player_name: entryName(entry),
      amount: voidedTransaction?.amount ?? null,
      reason,
      transaction_id: voidedTransaction?.id || null
    },
    req
  }).catch(err => console.warn('[tournament pay] audit log failed:', err?.message || err));

  return res.status(200).json({
    success: true,
    data: {
      entry: updatedEntry,
      entry_id: entry.id,
      player_name: entryName(entry),
      payout_status: PAYOUT_STATUS_VOIDED,
      voided_transaction: voidedTransaction,
      tournament_name: tournament.name || 'Tournament',
      voided_by_name: voidActor?.display_name || (voidActor?.id ? `Staff ID ${voidActor.id}` : ''),
      staff_name: staff.display_name || (staff.id ? `Staff ID ${staff.id}` : ''),
      voided_at: metadata.payout_voided_at,
      reason,
      message: voidedTransaction
        ? `Payment Of ${voidedTransaction.amount.toLocaleString()} To ${entryName(entry)} Voided. The Entry Is Owed That Money Again.`
        : `${entryName(entry)} Is No Longer Marked Paid. There Was No Cash Row To Void.`
    }
  });
}
