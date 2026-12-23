/**
 * Cash Game Transactions API
 * GET /api/commander/cashier?venue_id=X - List transactions (optional: table_number, session_id, type, date)
 * POST /api/commander/cashier - Record buy_in, cash_out, add_on, time_purchase, membership, chip_fill, table_credit, or void
 * PATCH /api/commander/cashier - Mark a transaction as voided (atomic double-void protection) or set_opening_bank
 */
import crypto from 'crypto';
import { createClient } from '../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { isCashTxPaymentMethod, normalizeCashTxPaymentMethod } from '../../src/lib/commander/paymentMethods';
import { logAction } from '../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { denyUnlessRole, CASHIER_ROLES, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { readSnapshotRows } from '../../src/lib/commander/cageReport';
import {
  readCashierStaffAttribution, readCashierTenderDetails, readCashierVoidReference, readPreviousCreditDealer,
} from '../../src/lib/commander/cashierReceiptDetails.server';
import { PROMO_PAYOUT_PREFIX } from '../../src/lib/commander/cageTags';
import { resolveMemberCashTag, placeMemberTag, stripMemberTags, noteRoomBesideTag, noteBody } from '../../src/lib/commander/cashMemberTag';
import { isDayClosedForWrites, refuseIfDayClosed, transactionDayIsClosed, CLOSED_DAY_VOID_MESSAGE } from '../../src/lib/commander/closedDayGuard';
import { DESK_CONFLICT_BODY, DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from '../../src/lib/commander/deskCustomizationWrite';
import { hasRecordedRoomOpening } from '../../src/lib/commander/roomOpening';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { normalizePromoCode } from '../../src/lib/commander/membershipLifecycle';
import { awardReferral } from '../../src/lib/commander/loyaltyAwards';
import { emitMemberEvent } from '../../src/lib/commander/memberEvents';
import {
  DEFAULT_DUAL_CUSTODY_THRESHOLD,
  refuseWithoutDualCustody as sharedRefuseWithoutDualCustody,
} from '../../src/lib/commander/dualCustody';
import {
  DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD,
  INFLOW_RG_TYPES,
  attachCompDeductedTag,
  buildDailySummary,
  creditMemberCompBalance,
  enforceCashierMemberInflowGuard,
  checkCashierMemberInflowEligibility,
  handleSplitTenderPost,
  notifyPrepaidActiveTables,
  refuseHighDollarCashOut,
  resolvePayoutDualCustodyThreshold,
  restoreCompOnCashierVoid,
  stripForgedCompTags,
  verifyAndDeductMemberCompBalance,
} from '../../src/lib/commander/cashier/cashierInflowGuards';
import {
  MEMBER_HISTORY_COLUMNS, memberTagFor, normalizeMemberId, resolveLinkedMembers,
  exactNamePattern, ledgerNameKey, memberNamesToMatch, readOptionalPlayerName,
} from './cashier/title31';
import { cageDownNote, readCageDownEntry, stripCageDownMarkers } from '../../src/lib/commander/cashier/cageDownSlip';
import { refuseCageDownWrite } from '../../src/lib/commander/cashier/cageDownGuards.server';
import {
  checkExpiredIdStop, recordExpiredIdOverride, withIdExpiredOverrideMarker, OVERRIDE_NOT_RECORDED, ID_EXPIRED_STOP_CODE,
} from '../../src/lib/commander/expiredIdStop';

const { guardStaff, guardCageSecondFactor } = commanderAuth;

export async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Idempotency (2026-12-09). Every cashier write carries a client key
// (X-Idempotency-Key header, or idempotency_key in the body). The key is
// stored room-scoped in commander_cash_transactions.idempotency_key, which has
// a partial unique index (20260728180053_commander_money_idempotency_keys), so
// the database itself refuses a second row for the same key: a double tap, a
// network retry or an offline-queue replay records one transaction. A repeat
// with the same key returns the original row; a key reused for a different
// transaction is refused.
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;

export function readCashierIdempotencyKey(req) {
  const raw = req?.headers?.['x-idempotency-key'] ?? req?.headers?.['idempotency-key'] ?? req?.body?.idempotency_key;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return IDEMPOTENCY_KEY_PATTERN.test(trimmed) ? trimmed : null;
}

export function storedCashierIdempotencyKey(venueId, clientKey) {
  return `cashier:${venueId}:${clientKey}`;
}

function isUniqueViolation(error) {
  return Boolean(error) && String(error.code) === '23505';
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VALID_TYPES = [
  'buy_in',
  'cash_out',
  'add_on',
  'time_purchase',
  'membership',
  'chip_fill',
  'table_credit',
  'void',
];

// Upper bound on a single cashier transaction (column is numeric(10,2)).
const MAX_TXN_AMOUNT = 1000000;
// Text a cashier types (CMD-H, 2026-12-10): stored on every ledger row and
// shown on the cage, ledger and day-close screens; bounded like the other
// cage routes.
export const MAX_PLAYER_NAME_LENGTH = 120;
export const MAX_NOTES_LENGTH = 500;

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Resolve semantic transaction type, supporting both native chip_fill / table_credit
 * rows and legacy CHECK-constraint fallback rows tagged with [CHIP FILL] / [TABLE CREDIT].
 */
export function classifyCashTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

function normalizeRow(tx) {
  const effectiveType = classifyCashTxType(tx);
  return {
    ...tx,
    type: effectiveType,
    effective_type: effectiveType,
  };
}

/**
 * The Cashier page's day summary from raw ledger rows, exactly as GET builds
 * it (normalizeRow, then buildDailySummary). The nightly cage reconciliation
 * (src/lib/commander/cageReconciliationCheck.js) uses it so the Cashier leg is
 * the screen's own number, not a copy of its arithmetic.
 */
export function summarizeCashierDay(rawTransactions) {
  return buildDailySummary((rawTransactions || []).map(normalizeRow));
}

export { DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD, resolvePayoutDualCustodyThreshold };

// Auth: STAFF - requires valid staff session (Owner JWT or PIN terminal)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      // Cage totals are not for dealer, brush or security sessions.
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Cashier Records')) return;
      return handleGet(req, res, staff);
    }
    if (req.method === 'POST') return handlePost(req, res, staff);
    if (req.method === 'PATCH') return handlePatch(req, res, staff);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, staff) {
  try {
    const { table_number, session_id, type, date, player_name, limit: rawLimit = '100' } = req.query || {};
    const venue_id = req.query?.venue_id || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Cashier Ledger')) return;

    // "Was it recorded?" (2026-12-18). A press whose answer was lost is asked
    // about by its own one-use key, so the cage gets a yes or a no.
    if (req.query?.attempt_key !== undefined) {
      const attemptKey = readCashierIdempotencyKey({ body: { idempotency_key: req.query.attempt_key } });
      if (!attemptKey) return res.status(400).json({ success: false, error: 'Invalid Attempt Key' });
      const storedKey = storedCashierIdempotencyKey(venue_id, attemptKey);
      let { data: row, error: attemptErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('id, type, amount, created_at, voided_at')
        .eq('venue_id', venue_id)
        .eq('idempotency_key', storedKey)
        .maybeSingle();
      if (attemptErr) throw attemptErr;
      if (!row) {
        const splitRes = await getSupabase()
          .from('commander_cash_transactions')
          .select('id, type, amount, created_at, voided_at')
          .eq('venue_id', venue_id)
          .eq('idempotency_key', `${storedKey}:split:0`)
          .maybeSingle();
        if (splitRes.error) throw splitRes.error;
        row = splitRes.data;
      }
      return res.status(200).json({ success: true, data: { recorded: Boolean(row), transaction: row || null } });
    }

    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 100, 1), 500);

    // Paging (2026-12-17): `offset` pages the ledger the way the tournament
    // floor view does. A caller that sends no offset gets the response it
    // always got.
    const pagingRequested = req.query?.offset !== undefined;
    let offset = 0;
    if (pagingRequested) {
      const rawOffset = req.query.offset;
      if (typeof rawOffset !== 'string' || !/^[0-9]{1,7}$/.test(rawOffset.trim())) {
        return res.status(400).json({ success: false, error: 'Invalid Offset' });
      }
      offset = parseInt(rawOffset.trim(), 10);
    }

    if (req.query.member_id !== undefined) {
      const memberId = normalizeMemberId(req.query.member_id);
      if (!memberId) {
        return res.status(400).json({ success: false, error: 'Invalid Member ID' });
      }
      // A name is not an identity (2026-12-17). Rows that only share the
      // member's name are returned when the caller asks for them, and every
      // row then says how it was matched so the screen can label it.
      const includeNameMatches = req.query.include_name_matches === '1';
      // The names come from the member RECORD, read by id, so the screen does
      // not put a name in the request address. A `player_name` an older client
      // still sends is one more name to match, and is optional.
      let wantedNames = { names: [], keys: new Set() };
      if (includeNameMatches) {
        const supplied = readOptionalPlayerName(player_name, MAX_PLAYER_NAME_LENGTH);
        if (!supplied.ok) {
          return res.status(400).json({ success: false, error: 'Invalid Player Name' });
        }
        const { data: memberRecord, error: memberErr } = await getSupabase()
          .from('commander_members')
          .select('id, venue_id, first_name, last_name')
          .eq('id', memberId)
          .maybeSingle();
        if (memberErr) throw memberErr;
        if (!memberRecord || String(memberRecord.venue_id) !== String(venue_id)) {
          return res.status(404).json({ success: false, error: 'Member Not Found For This Room' });
        }
        wantedNames = memberNamesToMatch(memberRecord, supplied.name);
      }
      const { data, error } = await getSupabase().rpc('commander_member_cashier_history', {
        p_venue: venue_id, p_member: memberId, p_limit: limit,
      });
      if (error) throw error;
      // Cage rows written with the member selected carry [MEMBER:<id>] in notes.
      const { data: tagged, error: taggedErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select(MEMBER_HISTORY_COLUMNS)
        .eq('venue_id', venue_id)
        .like('notes', `%${memberTagFor(memberId)}%`)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (taggedErr) throw taggedErr;
      const byId = new Map();
      for (const row of [...(data || []), ...(tagged || [])]) {
        if (row && !byId.has(row.id)) byId.set(row.id, row);
      }
      const newestFirst = (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))
        || String(a.id).localeCompare(String(b.id));
      const memberRows = [...byId.values()].sort(newestFirst);
      if (!includeNameMatches) {
        return res.status(200).json({ success: true, data: memberRows.slice(0, limit).map(normalizeRow) });
      }

      // One read per name (the record's own, plus an older client's if it
      // sent a different one). Case-blind; the exact comparison is repeated
      // here because PostgREST reads `*` in a pattern as a wildcard.
      const candidates = new Map();
      for (const name of wantedNames.names) {
        const { data: named, error: nameErr } = await getSupabase()
          .from('commander_cash_transactions')
          .select(`${MEMBER_HISTORY_COLUMNS}, player_name, session_id, prepaid_receipt_id, prepaid_void_receipt_id`)
          .eq('venue_id', venue_id)
          .ilike('player_name', exactNamePattern(name))
          .order('created_at', { ascending: false })
          .limit(limit);
        if (nameErr) throw nameErr;
        for (const row of named || []) {
          if (row && wantedNames.keys.has(ledgerNameKey(row.player_name)) && !candidates.has(row.id)) candidates.set(row.id, row);
        }
      }
      const unlinked = [...candidates.values()].filter((row) => !byId.has(row.id));
      // A row tied to any member by id is never offered as a name match: it is
      // either this member's (already above) or provably someone else's.
      const linked = await resolveLinkedMembers(getSupabase(), venue_id, unlinked);
      const nameRows = unlinked
        .filter((row) => linked.get(row.id) === null)
        .map(({ session_id: _s, prepaid_receipt_id: _p, prepaid_void_receipt_id: _v, ...row }) => row);
      const merged = [
        ...memberRows.map((row) => ({ ...normalizeRow(row), matched_by: 'member' })),
        ...nameRows.map((row) => ({ ...normalizeRow(row), matched_by: 'name' })),
      ].sort(newestFirst).slice(0, limit);
      return res.status(200).json({
        success: true,
        data: merged,
        member_matched_count: merged.filter((row) => row.matched_by === 'member').length,
        name_matched_count: merged.filter((row) => row.matched_by === 'name').length,
      });
    }

    let dayKey = null;
    let day = null;
    let todayKey = null;
    if (date !== undefined) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
      const dateValue = typeof date === 'string' ? date.trim() : '';
      if (dateValue === 'today') dayKey = todayKey;
      else if (isDateKey(dateValue)) dayKey = dateValue;
      else if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(dateValue) && isDateKey(dateValue.slice(0,10))) {
        dayKey = businessDateKey(new Date(dateValue), timeZone, rolloverHour);
      }
      day = dayKey ? businessDayRange(dayKey, timeZone, rolloverHour) : null;
      if (!day) return res.status(400).json({ success: false, error: 'Invalid Business Date' });
    }

    // Read every matching row for reconciliation before applying the display limit.
    const data = await readSnapshotRows(() => {
      let query = getSupabase()
        .from('commander_cash_transactions')
        .select('*')
        .eq('venue_id', venue_id)
        .order('created_at', { ascending: false });

      if (table_number) query = query.eq('table_number', parseInt(table_number, 10));
      if (session_id) query = query.eq('session_id', session_id);
      if (type && type !== 'chip_fill' && type !== 'table_credit' && type !== 'cash_out' && type !== 'add_on') {
        query = query.eq('type', type);
      }
      if (player_name) query = query.eq('player_name', player_name);
      if (day) query = query.gte('created_at', day.start).lt('created_at', day.end);
      return query;
    });

    let allTransactions = (data || []).map(normalizeRow);
    if (type) {
      allTransactions = allTransactions.filter(t => t.type === type);
    }

    const summary = buildDailySummary(allTransactions);
    // The shift report filters and exports the complete date window in the browser.
    const reportRead = req.query?.report === 'daily' && Boolean(day);
    let transactions = reportRead ? allTransactions : allTransactions.slice(offset, offset + limit);
    if (reportRead) {
      const tenderById = await readCashierTenderDetails(getSupabase(), venue_id, transactions);
      transactions = transactions.map((tx) => ({ ...tx, ...tenderById.get(tx.id) }));
    }

    // The opening bank recorded at Open Day for the day being reconciled, so the
    // drawer bar starts from it instead of $0 (QA 2026-12-07).
    let dayClosed = false;
    let roomOpen = null;
    if (dayKey) {
      const [settingsRes, closeRes] = await Promise.all([
        getSupabase()
          .from('commander_venue_settings')
          .select('desk_customization, room_open')
          .eq('venue_id', venue_id)
          .maybeSingle(),
        getSupabase()
          .from('commander_day_closes')
          .select('id')
          .eq('venue_id', venue_id)
          .eq('close_date', dayKey)
          .maybeSingle(),
      ]);
      if (settingsRes.error) console.warn('[cashier] opening bank lookup failed:', settingsRes.error.message || settingsRes.error);
      if (closeRes.error) console.warn('[cashier] day close lookup failed:', closeRes.error.message || closeRes.error);
      const settingsRow = settingsRes.error ? null : settingsRes.data;
      const closeRow = closeRes.error ? null : closeRes.data;
      const rec = settingsRow?.desk_customization?.tc_config?.last_open_day;
      const bank = rec && rec.business_date === dayKey ? Number(rec.opening_bank) : NaN;
      summary.opening_bank = Number.isFinite(bank) && bank >= 0 ? roundMoney(bank) : null;
      roomOpen = settingsRow?.room_open ?? null;
      dayClosed = (closeRes.error || settingsRes.error)
        ? false
        : isDayClosedForWrites({ closeRow, roomOpen });
    }
    // One meaning for expected_cash_drawer across Commander: the opening bank
    // plus the net flow (2026-12-17). It used to be the net flow alone here,
    // under the same name other summaries use for bank + flow, and the blind
    // count showed a variance equal to the bank. With no recorded bank the
    // bank counts as 0, as in buildCageZReport.
    summary.expected_cash_drawer = roundMoney((Number(summary.opening_bank) || 0) + summary.net_cash_flow);

    return res.status(200).json({
      success: true,
      data: transactions,
      total_count: allTransactions.length,
      business_date: dayKey,
      business_today: todayKey,
      day_closed: dayClosed,
      room_open: roomOpen,
      summary,
      ...(pagingRequested && !reportRead ? {
        page: {
          limit,
          offset,
          returned: transactions.length,
          total: allTransactions.length,
          has_more: offset + transactions.length < allTransactions.length,
          next_offset: offset + transactions.length < allTransactions.length ? offset + transactions.length : null,
        },
      } : {}),
    });
  } catch (err) {
    console.warn('Cashier GET error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

export async function handlePost(req, res, staff, operation) {
  try {
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (!(await guardCageSecondFactor(req, res, staff))) return undefined;
    const {
      venue_id: rawVenueId,
      session_id,
      player_name: rawPlayerName,
      table_number,
      seat_number,
      type,
      amount,
      chip_count,
      payment_method,
      notes: rawNotes,
    } = req.body || {};
    const suppliedMemberId = req.body?.member_id;

    const resolvedActor = await resolveVerifiedActor(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
    }
    const actorStaff = resolvedActor.staff;
    // Cage money is handled by cage roles. The session on the device may be
    // anyone's; the person who approved (PIN override) is who is checked.
    if (denyUnlessRole(res, actorStaff, CASHIER_ROLES, 'Cashier Transactions')) return;

    const venue_id = rawVenueId || staff.venue_id;
    const isTableChipOp = type === 'chip_fill' || type === 'table_credit';
    const parsedTableNumber = table_number !== undefined && table_number !== null && table_number !== ''
      ? parseInt(table_number, 10)
      : null;

    if (typeof rawPlayerName === 'string' && rawPlayerName.trim().length > MAX_PLAYER_NAME_LENGTH) {
      return res.status(400).json({ success: false, error: `Player Name Must Be ${MAX_PLAYER_NAME_LENGTH} Characters Or Fewer` });
    }
    if (typeof rawNotes === 'string' && rawNotes.trim().length > MAX_NOTES_LENGTH) {
      return res.status(400).json({ success: false, error: `Notes Must Be ${MAX_NOTES_LENGTH} Characters Or Fewer` });
    }
    const player_name = (typeof rawPlayerName === 'string' && rawPlayerName.trim())
      ? rawPlayerName.trim()
      : (isTableChipOp ? (parsedTableNumber ? `Table ${parsedTableNumber}` : 'Floor Cage') : '');

    if (!venue_id || !player_name || !type) {
      return res.status(400).json({ success: false, error: 'Venue ID, Player Name, And Type Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Cashier Transaction')) return;

    // Cage Down slip rows (2026-12-22): a manager enters paper rows written
    // while the cage was offline. Same write path; the slip decides the key,
    // the marker and the real time (src/lib/commander/cashier/cageDownSlip.js).
    const cageDown = operation === 'cage_down';
    let cageDownEntry = null;
    if (cageDown) {
      if (denyUnlessRole(res, actorStaff, MANAGER_ROLES, 'Cage Down Slip Entry')) return;
      cageDownEntry = readCageDownEntry(req.body);
      if (!cageDownEntry.ok) return res.status(400).json({ success: false, code: cageDownEntry.code, error: cageDownEntry.error });
      if (await refuseCageDownWrite(getSupabase(), res, { venueId: venue_id, occurredAt: cageDownEntry.occurredAt, actorStaff })) return;
    }

    const membershipSale = operation === 'membership';
    if (membershipSale !== (type === 'membership')) {
      return res.status(409).json({ success: false, error: 'Refresh The Cashier To Process A Membership Sale' });
    }

    // No cage writes into a business day that Close Day has filed (O-6).
    // The prepaid RPC checks the filed day after looking up a committed retry.
    if (!membershipSale && !req.body?.prepaid_card && !cageDown && await refuseIfDayClosed(getSupabase(), res, venue_id)) return;

    if (!VALID_TYPES.includes(type)) {
      return res.status(400).json({ success: false, error: 'Invalid Transaction Type' });
    }

    if (isTableChipOp && (!Number.isInteger(parsedTableNumber) || parsedTableNumber <= 0)) {
      return res.status(400).json({ success: false, error: 'Valid Table Number Required' });
    }

    const clientIdempotencyKey = cageDown ? cageDownEntry.clientKey : readCashierIdempotencyKey(req);
    if (!clientIdempotencyKey) {
      return res.status(400).json({
        success: false,
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        error: 'Idempotency Key Is Required',
      });
    }
    const idempotencyKey = storedCashierIdempotencyKey(venue_id, clientIdempotencyKey);

    // 2026-12-09: a session id is stored on the row and later totals are read
    // by it, so it must name a table session of this room. Unreadable is a
    // refusal, never a pass.
    let boundSessionId = null;
    if (session_id !== undefined && session_id !== null && session_id !== '') {
      if (typeof session_id !== 'string' || !UUID_PATTERN.test(session_id)) {
        return res.status(400).json({ success: false, code: 'INVALID_SESSION', error: 'Invalid Session ID' });
      }
      const { data: sessionRow, error: sessionErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('id, venue_id')
        .eq('id', session_id)
        .maybeSingle();
      if (sessionErr) {
        console.error('[cashier] session lookup error:', sessionErr.message || sessionErr);
        return res.status(503).json({ success: false, code: 'SESSION_CHECK_UNAVAILABLE', error: 'Could Not Verify The Session, Try Again' });
      }
      if (!sessionRow || sessionRow.venue_id === null || sessionRow.venue_id === undefined
        || String(sessionRow.venue_id) !== String(venue_id)) {
        return res.status(404).json({ success: false, code: 'SESSION_NOT_FOUND', error: 'Session Not Found For This Room' });
      }
      boundSessionId = sessionRow.id;
    }

    const amountProvided = amount !== undefined && amount !== null && amount !== '';
    const parsedAmount = amountProvided
      ? ((typeof amount === 'number' || typeof amount === 'string') ? Number(amount) : NaN)
      : 0;
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > MAX_TXN_AMOUNT) {
      return res.status(400).json({ success: false, error: 'Invalid Transaction Amount' });
    }
    if (['buy_in', 'cash_out', 'chip_fill', 'table_credit'].includes(type) && parsedAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Amount Must Be Greater Than Zero' });
    }

    if (isTableChipOp && await refuseWithoutDualCustody(res, {
      venueId: venue_id, amount: parsedAmount, actorStaff,
      what: type === 'chip_fill' ? 'A Chip Fill' : 'A Table Credit',
    })) return;

    if (type === 'cash_out' && await refuseHighDollarCashOut(getSupabase(), res, {
      venueId: venue_id, amount: parsedAmount, actorStaff,
    })) return;

    const defaultMethod = isTableChipOp ? 'chips' : 'cash';
    const normalizedMethod = normalizeCashTxPaymentMethod(payment_method, defaultMethod);

    // Only the slip path writes a [CAGE DOWN ...] marker.
    let notes = cageDown ? cageDownNote(cageDownEntry, stripForgedCompTags(rawNotes)) : stripCageDownMarkers(stripForgedCompTags(rawNotes));
    if (type === 'chip_fill') {
      const prefix = '[CHIP FILL]';
      if (!notes) notes = `${prefix} Table #${parsedTableNumber}`;
      else if (!notes.startsWith(prefix)) notes = `${prefix} Table #${parsedTableNumber} - ${notes}`;
    } else if (type === 'table_credit') {
      const prefix = '[TABLE CREDIT]';
      if (!notes) notes = `${prefix} Table #${parsedTableNumber}`;
      else if (!notes.startsWith(prefix)) notes = `${prefix} Table #${parsedTableNumber} - ${notes}`;
    }

    // 2026-12-17: the member the cashier selected is recorded on the row as
    // the ledger's existing [MEMBER:<id>] note tag (the tag membership and
    // prepaid sales already write and member merge already rewrites), so the
    // row is this member's by id and not by a shared name. Membership and
    // prepaid sales bind the member inside their own settlement functions.
    // 2026-12-18: the tag is decided by the database's one rule
    // (commander_member_cash_tag via cashMemberTag.js) and placed by the one
    // helper, like every other cage writer.
    let linkedMemberId = null;
    const memberLinkOffered = suppliedMemberId !== undefined && suppliedMemberId !== null && suppliedMemberId !== '';
    if (memberLinkOffered && !membershipSale && !req.body?.prepaid_card && !isTableChipOp) {
      linkedMemberId = normalizeMemberId(suppliedMemberId);
      if (!linkedMemberId) {
        return res.status(400).json({ success: false, code: 'INVALID_MEMBER', error: 'Invalid Member ID' });
      }
      let tag = '';
      try {
        tag = await resolveMemberCashTag(getSupabase(), venue_id, { memberId: linkedMemberId });
      } catch (memberErr) {
        console.error('[cashier] member lookup error:', memberErr?.message || memberErr);
        return res.status(503).json({ success: false, code: 'MEMBER_CHECK_UNAVAILABLE', error: 'Could Not Verify The Member, Try Again' });
      }
      if (!tag) {
        return res.status(404).json({ success: false, code: 'MEMBER_NOT_FOUND', error: 'Member Not Found For This Room' });
      }
      const room = noteRoomBesideTag(tag, MAX_NOTES_LENGTH);
      if (stripMemberTags(notes).length > room) {
        return res.status(400).json({
          success: false,
          error: `Notes Must Be ${room} Characters Or Fewer When A Member Is Selected`,
        });
      }
      notes = placeMemberTag(notes, tag);
    } else if (notes && !membershipSale && !req.body?.prepaid_card) {
      // The tag is an identity claim. Only the verified branch above writes it.
      notes = stripMemberTags(notes) || null;
    }

    const parsedSeatNumber = seat_number !== undefined && seat_number !== null && seat_number !== ''
      ? parseInt(seat_number, 10)
      : null;
    if (parsedSeatNumber !== null && Number.isInteger(parsedSeatNumber) && (parsedSeatNumber < 1 || parsedSeatNumber > 99)) {
      return res.status(400).json({ success: false, error: 'Invalid Seat Number' });
    }
    let parsedChipCount = parsedAmount;
    if (chip_count !== undefined && chip_count !== null && chip_count !== '') {
      const n = (typeof chip_count === 'number' || typeof chip_count === 'string') ? Number(chip_count) : NaN;
      if (!Number.isFinite(n) || n < 0 || n > MAX_TXN_AMOUNT) {
        return res.status(400).json({ success: false, error: 'Invalid Chip Count' });
      }
      parsedChipCount = n || parsedAmount;
    }

    const baseRow = {
      venue_id,
      session_id: boundSessionId,
      player_name,
      table_number: Number.isInteger(parsedTableNumber) ? parsedTableNumber : null,
      seat_number: Number.isInteger(parsedSeatNumber) ? parsedSeatNumber : null,
      type,
      amount: roundMoney(parsedAmount),
      chip_count: roundMoney(parsedChipCount),
      payment_method: normalizedMethod,
      processed_by: actorStaff.id,
      notes,
      idempotency_key: idempotencyKey,
      ...(cageDown ? { created_at: cageDownEntry.occurredAt } : {}),
    };

    // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before any write.
    const idStopMemberId = linkedMemberId
      || (membershipSale ? req.body?.member_id : null)
      || (req.body?.prepaid_card ? req.body.prepaid_card.member_id : null);
    const idStop = await checkExpiredIdStop(getSupabase(), {
      venueId: venue_id, memberId: idStopMemberId, type, notes: baseRow.notes, body: req.body, approvingStaff: actorStaff,
      recordedKey: idempotencyKey,
      paymentMethods: Array.isArray(req.body?.split_tender)
        ? req.body.split_tender.map((leg) => normalizeCashTxPaymentMethod(leg?.method)) : [normalizedMethod],
    });
    // A cage-down row records money that already changed hands, so an expired
    // ID cannot stop it (the window still does). It is written with its member
    // and flagged for review, like a responsible-gaming refusal below. Every
    // other refusal here (a check that cannot run, a bad override) still refuses.
    const cageDownIdFlag = cageDown && !idStop.ok && idStop.code === ID_EXPIRED_STOP_CODE ? ID_EXPIRED_STOP_CODE : null;
    if (!idStop.ok && !cageDownIdFlag) return res.status(idStop.status).json({ success: false, code: idStop.code, error: idStop.message });
    if (idStop.override) {
      if (!(await recordExpiredIdOverride(idStop.override, {
        venueId: venue_id, amount: baseRow.amount, type, operationKey: idempotencyKey, route: 'cashier', req,
      }))) {
        return res.status(OVERRIDE_NOT_RECORDED.status).json({ success: false, code: OVERRIDE_NOT_RECORDED.code, error: OVERRIDE_NOT_RECORDED.message });
      }
      baseRow.notes = withIdExpiredOverrideMarker(baseRow.notes, MAX_NOTES_LENGTH);
    }

    if (membershipSale) {
      const { member_id, plan_id, operation_id, promo_code, apply_credit } = req.body || {};
      const promoCode = normalizePromoCode(promo_code);
      if (session_id || !UUID_PATTERN.test(member_id) || !UUID_PATTERN.test(plan_id) ||
          !UUID_PATTERN.test(operation_id) || clientIdempotencyKey !== `membership_${operation_id}` ||
          !amountProvided || parsedAmount !== baseRow.amount || !isCashTxPaymentMethod(payment_method) ||
          promoCode === null || (apply_credit !== undefined && typeof apply_credit !== 'boolean')) {
        return res.status(400).json({ success: false, error: 'Invalid Membership Purchase' });
      }
      if (await enforceCashierMemberInflowGuard(getSupabase(), res, {
        venueId: venue_id, memberId: member_id, amount: baseRow.amount, excludeIdempotencyKeys: [idempotencyKey],
      })) return;
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      // Promo and unused-term credit are sent only when the desk used the quote,
      // so the older desk screen keeps its exact original call.
      const result = await getSupabase().rpc('commander_purchase_membership', {
        p_venue: venue_id, p_member: member_id, p_plan: plan_id, p_price: parsedAmount, p_method: normalizedMethod,
        p_actor: actorStaff.id, p_actor_name: actorStaff.display_name || 'Staff', p_operation: operation_id,
        p_day: businessDateKey(new Date(), timeZone, rolloverHour), p_timezone: timeZone,
        ...(promoCode ? { p_promo_code: promoCode } : {}),
        ...(apply_credit === true ? { p_apply_credit: true } : {}),
      });
      return respondMembership(req, res, result, actorStaff, 'cashier_membership');
    }

    const prepaidCard = req.body?.prepaid_card;
    if (prepaidCard) {
      const { member_id, minutes, operation_id } = prepaidCard;
      if (type !== 'time_purchase' || session_id || !UUID_PATTERN.test(member_id) ||
          !UUID_PATTERN.test(operation_id) || clientIdempotencyKey !== `prepaid_${operation_id}` ||
          !Number.isInteger(minutes) || minutes < 1 || minutes > 100000 || parsedAmount <= 0) {
        return res.status(400).json({ success: false, error: 'Invalid Prepaid Card Purchase' });
      }
      if (await enforceCashierMemberInflowGuard(getSupabase(), res, {
        venueId: venue_id, memberId: member_id, amount: baseRow.amount, excludeIdempotencyKeys: [idempotencyKey],
      })) return;
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(),venue_id);
      const result = await getSupabase().rpc('commander_purchase_card_time', {
        p_venue: venue_id, p_member: member_id, p_minutes: minutes, p_price: baseRow.amount, p_method: normalizedMethod,
        p_actor: actorStaff.id, p_actor_name: actorStaff.display_name || 'Staff', p_operation: operation_id,
        p_day: businessDateKey(new Date(), timeZone, rolloverHour),
      });
      return respondPrepaid(req,res,result,actorStaff,'cashier_time_purchase',member_id);
    }

    const computeSessionTotals = async () => {
      if (!boundSessionId) return null;
      const { data: txns, error: txnsErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('type, amount, voided_at, notes')
        .eq('session_id', boundSessionId)
        .eq('venue_id', venue_id);
      if (txnsErr) {
        console.error('[cashier] Session totals lookup error:', txnsErr.message || txnsErr);
        return null;
      }
      if (!txns) return null;
      const active = txns.map(normalizeRow).filter((t) => !t.voided_at && t.type !== 'void');
      const ins = roundMoney(
        active
          .filter((t) => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(t.type))
          .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0),
      );
      const outs = roundMoney(
        active
          .filter((t) => t.type === 'cash_out')
          .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0),
      );
      return { total_bought: ins, total_cashed: outs, net: roundMoney(outs - ins) };
    };

    if (req.body?.split_tender !== undefined && req.body?.split_tender !== null) {
      return await handleSplitTenderPost(getSupabase(), req, res, {
        rawSplitTender: req.body.split_tender,
        baseRow,
        parsedAmount,
        parsedChipCount,
        maxTxnAmount: MAX_TXN_AMOUNT,
        linkedMemberId,
        actorStaff,
        normalizeRow,
        computeSessionTotals,
      });
    }

    const isDirectCompBuyIn = (type === 'buy_in' || type === 'add_on') && normalizedMethod === 'comp';
    if (isDirectCompBuyIn || (INFLOW_RG_TYPES.has(type) && (linkedMemberId || req.body?.user_id))) {
      const { data: existingIdem, error: idemLookupErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('*')
        .eq('venue_id', venue_id)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (idemLookupErr) throw idemLookupErr;
      if (existingIdem && existingIdem.idempotency_key === idempotencyKey) {
        return replayIdempotentCashierWrite(res, {
          idempotencyKey, venue_id, type, amount: baseRow.amount, player_name, actorStaff,
          original: existingIdem, tableNumber: baseRow.table_number,
        });
      }
    }

    if (isDirectCompBuyIn && !linkedMemberId) {
      return res.status(400).json({
        success: false,
        code: 'COMP_REQUIRES_MEMBER',
        error: 'Select A Member Card Before Redeeming Comps',
      });
    }

    // A cage-down row records money that already changed hands while the
    // cage was offline. A responsible-gaming refusal cannot undo that, and
    // refusing it would push staff to enter it untagged (out of the member's
    // Title 31 total). So the row is written with its member and flagged for
    // review; a check that cannot run (5xx) still refuses, so it is retried.
    let cageDownRgFlag = null;
    if (INFLOW_RG_TYPES.has(type) && (linkedMemberId || req.body?.user_id)) {
      const rgParams = {
        venueId: venue_id,
        memberId: linkedMemberId,
        userId: req.body?.user_id,
        amount: baseRow.amount,
        excludeIdempotencyKeys: [idempotencyKey],
      };
      if (cageDown) {
        const verdict = await checkCashierMemberInflowEligibility(getSupabase(), rgParams);
        if (!verdict.ok && verdict.status >= 500) return res.status(verdict.status).json(verdict.body);
        if (!verdict.ok) cageDownRgFlag = verdict.body?.code || 'RG_REFUSED';
      } else if (await enforceCashierMemberInflowGuard(getSupabase(), res, rgParams)) return;
    }

    let compDeductedAmount = 0;
    if (isDirectCompBuyIn) {
      const compRes = await verifyAndDeductMemberCompBalance(getSupabase(), {
        venueId: venue_id,
        memberId: linkedMemberId,
        amount: baseRow.amount,
      });
      if (!compRes.ok) {
        return res.status(compRes.status).json(compRes.body);
      }
      compDeductedAmount = compRes.deductedAmount;
      baseRow.notes = attachCompDeductedTag(baseRow.notes, compDeductedAmount);
    }
    if (type === 'table_credit') {
      // A retry keeps the original dealer snapshot, even if another push has since occurred.
      const { data: original, error: lookupError } = await getSupabase().from('commander_cash_transactions')
        .select('*').eq('venue_id', venue_id).eq('idempotency_key', idempotencyKey).maybeSingle();
      if (lookupError) throw lookupError;
      if (original) {
        return replayIdempotentCashierWrite(res, {
          idempotencyKey, venue_id, type, amount: baseRow.amount, player_name, actorStaff, original,
          tableNumber: parsedTableNumber,
        });
      }
      const previousDealer = await readPreviousCreditDealer(getSupabase(), venue_id, parsedTableNumber);
      if (!previousDealer) {
        return res.status(409).json({
          success: false, code: 'PREVIOUS_DEALER_UNCONFIRMED',
          error: 'Record The Previous Dealer Rotation For This Table Before Posting A Table Credit',
        });
      }
      baseRow.receipt_previous_dealer = previousDealer;
    }

    let insertResult = await getSupabase()
      .from('commander_cash_transactions')
      .insert(baseRow)
      .select()
      .maybeSingle();

    // Compatibility with live DB CHECK constraint on commander_cash_transactions.type:
    // if chip_fill / table_credit violates CHECK (23514), persist under a constraint-safe
    // type with payment_method='chips' and the structured [CHIP FILL]/[TABLE CREDIT] prefix
    // so classifyCashTxType() and daily reconciliation classify it cleanly without failing.
    if (insertResult.error && String(insertResult.error.code) === '23514' && isTableChipOp) {
      const fallbackType = type === 'chip_fill' ? 'cash_out' : 'add_on';
      insertResult = await getSupabase()
        .from('commander_cash_transactions')
        .insert({
          ...baseRow,
          type: fallbackType,
          payment_method: 'chips',
        })
        .select()
        .maybeSingle();
    }

    if (insertResult.error || !insertResult.data) {
      if (compDeductedAmount > 0 && linkedMemberId) {
        await creditMemberCompBalance(getSupabase(), {
          venueId: venue_id,
          memberId: linkedMemberId,
          amount: compDeductedAmount,
        });
      }
      if (isUniqueViolation(insertResult.error)) {
        return replayIdempotentCashierWrite(res, {
          idempotencyKey,
          venue_id,
          type,
          amount: roundMoney(parsedAmount),
          player_name, actorStaff, tableNumber: baseRow.table_number,
        });
      }
      if (insertResult.error) throw insertResult.error;
      return res.status(500).json({ success: false, error: 'Failed To Record Transaction' });
    }

    const saved = normalizeRow(insertResult.data);

    // Audit log
    await logAction({ action: `cashier_${type}`, category: 'cashier' }, {
      venueId: venue_id,
      staffId: actorStaff.id,
      targetId: saved.id,
      targetType: 'commander_cash_transactions',
      targetName: player_name,
      metadata: {
        amount: roundMoney(parsedAmount),
        method: normalizedMethod,
        table_number: baseRow.table_number,
        ...(linkedMemberId ? { member_id: linkedMemberId } : {}),
        ...(cageDown ? { cage_down: { serial: cageDownEntry.serial, row: cageDownEntry.row, occurred_at: cageDownEntry.occurredAt, ...(cageDownRgFlag ? { rg_flag: cageDownRgFlag } : {}), ...(cageDownIdFlag ? { id_flag: cageDownIdFlag } : {}) } } : {}),
      },
      req,
    });

    const playerTotals = await computeSessionTotals();

    return res.status(201).json({
      success: true, data: { ...saved, ...await readCashierStaffAttribution(getSupabase(), saved, actorStaff) },
      player_totals: playerTotals,
      ...(cageDownRgFlag ? { rg_flag: cageDownRgFlag } : {}),
      ...(cageDownIdFlag ? { id_flag: cageDownIdFlag } : {}),
    });
  } catch (err) {
    console.warn('Cashier POST error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * A second write with a key the room already used. Same transaction: answer
 * with the original row (200, replayed) and write nothing. Different
 * transaction under the same key: refuse. The original cannot be read back:
 * refuse rather than pretend.
 */
async function replayIdempotentCashierWrite(res, {
  idempotencyKey, venue_id, type, amount, player_name, actorStaff, tableNumber, original: preloaded,
}) {
  const { data: original, error } = preloaded ? { data: preloaded } : await getSupabase()
    .from('commander_cash_transactions')
    .select('*')
    .eq('idempotency_key', idempotencyKey)
    .eq('venue_id', venue_id)
    .maybeSingle();
  if (error || !original) {
    if (error) console.error('[cashier] idempotent replay lookup error:', error.message || error);
    return res.status(409).json({
      success: false,
      code: 'IDEMPOTENCY_KEY_CONFLICT',
      error: 'This Transaction Was Already Submitted',
    });
  }
  const saved = normalizeRow(original);
  const sameTransaction = saved.type === type
    && roundMoney(original.amount) === amount
    && String(original.player_name || '') === String(player_name || '')
    && (type !== 'table_credit' || Number(original.table_number) === Number(tableNumber));
  if (!sameTransaction) {
    return res.status(409).json({
      success: false,
      code: 'IDEMPOTENCY_KEY_REUSED',
      error: 'Idempotency Key Was Already Used For A Different Transaction',
    });
  }
  return res.status(200).json({
    success: true, data: { ...saved, ...await readCashierStaffAttribution(getSupabase(), saved, actorStaff) },
    replayed: true, player_totals: null,
  });
}

// PATCH - Mark transaction as voided (atomic conditional update prevents double-void)
/**
 * 2026-12-10 route audit: dual custody was a rule of the cashier screen only.
 * The screen asks for a manager or owner PIN before a void, a chip fill or a
 * table credit above the room's Dual Custody Threshold (Settings; 500 when
 * unset), but this route never looked, so a cage session could send the same
 * request directly for any amount. The route now applies the room's own rule
 * to the person who approved (the PIN override when there is one).
 *
 * Returns true when it has answered (refused); false to carry on.
 */
// The rule itself moved to src/lib/commander/dualCustody.js (lane CMD-C) so the
// tournament routes apply the same one. This wrapper keeps the call sites here
// unchanged.
export { DEFAULT_DUAL_CUSTODY_THRESHOLD };
function refuseWithoutDualCustody(res, args) {
  return sharedRefuseWithoutDualCustody(getSupabase(), res, args);
}

async function respondPrepaid(req,res,{data,error},actor,action,fallbackMemberId = null) {
  if (error) {
    if (['22023','P0002','23505'].includes(error.code)) {
      return res.status(409).json({ success:false, error:error.code === '22023' ? error.message : 'Prepaid Card Operation Could Not Be Confirmed' });
    }
    console.error('[cashier] prepaid settlement failed',error.code);
    return res.status(500).json({ success:false,error:'Prepaid Card Operation Unconfirmed' });
  }
  const saved = normalizeRow(data.transaction);
  const prepaidMemberId = data.member_id || fallbackMemberId || null;
  if (!data.replayed) {
    await logAction({action,category:'cashier'},{
      venueId:saved.venue_id,staffId:actor.id,targetId:saved.id,targetType:'commander_cash_transactions',
      targetName:saved.player_name,metadata:{amount:saved.amount,method:saved.payment_method},req,
    });
    await notifyPrepaidActiveTables(getSupabase(), saved.venue_id, prepaidMemberId);
  }
  const receipt = { ...saved, ...await readCashierStaffAttribution(getSupabase(), saved, actor) };
  if (action === 'cashier_void') receipt.void_transaction_id = await readSettledVoidReference(saved);
  return res.status(action === 'cashier_time_purchase' && !data.replayed ? 201 : 200).json({
    success:true,data:receipt,prepaid_settled:true,prepaid_balance:data.balance,
    prepaid_member_id:prepaidMemberId,replayed:data.replayed,
  });
}

async function respondMembership(req, res, { data, error }, actor, action) {
  if (error) {
    if (error.code === '22023') {
      return res.status(409).json({ success: false, code: 'MEMBERSHIP_NOT_POSTED', error: error.message });
    }
    if (error.code === '23505') {
      return res.status(409).json({ success: false, error: 'Membership Receipt Key Conflict. Review The Original Receipt.' });
    }
    console.error('[cashier] membership settlement failed', error.code);
    return res.status(500).json({ success: false, error: 'Membership Transaction Unconfirmed. Retry The Same Request.' });
  }
  const saved = normalizeRow(data.transaction);
  if (action === 'cashier_membership' && data.member_id) await awardReferral(getSupabase(), saved.venue_id, data.member_id);
  if (action === 'cashier_membership' && data.member_id) await emitMembershipSaleEvent(saved, data);
  if (!data.replayed) await logAction({ action, category: 'cashier' }, {
    venueId: saved.venue_id, staffId: actor.id, targetId: saved.id, targetType: 'commander_cash_transactions',
    targetName: saved.player_name, metadata: { amount: saved.amount, method: saved.payment_method, memberId: data.member_id }, req,
  });
  const receipt = { ...saved, ...await readCashierStaffAttribution(getSupabase(), saved, actor) };
  if (action === 'cashier_void') receipt.void_transaction_id = await readSettledVoidReference(saved);
  return res.status(action === 'cashier_membership' && !data.replayed ? 201 : 200).json({
    success: true, data: receipt, membership_settled: true, membership_member_id: data.member_id,
    membership: data.membership, membership_plan_name: data.plan_name, membership_expires_at: data.expires_at,
    membership_upgrade_credit: data.upgrade_credit ?? 0, membership_promo_discount: data.promo_discount ?? 0,
    membership_sale_kind: data.sale_kind || null,
    replayed: data.replayed,
  });
}

// A renewal or a plan upgrade is announced on the member event stream
// (src/lib/commander/memberEvents.js). Best effort; the sale's transaction id
// is the dedupe key, so a replayed sale announces nothing twice.
async function emitMembershipSaleEvent(saved, data) {
  const type = data.sale_kind === 'renewal' ? 'membership.renewed' : data.sale_kind === 'upgrade' ? 'member.tier_upgraded' : null;
  if (!type || !saved?.id) return;
  await emitMemberEvent(getSupabase(), {
    venueId: saved.venue_id, type, memberId: data.member_id, subjectId: saved.id, dedupeKey: `${type}:${saved.id}`,
    payload: {
      source: 'plan', plan_name: data.plan_name || null, tier: data.membership?.membership_tier || null,
      amount: Number(saved.amount) || 0, expires_at: data.expires_at || null,
      upgrade_credit: Number(data.upgrade_credit) || 0, promo_discount: Number(data.promo_discount) || 0,
    },
  });
}

async function readSettledVoidReference(saved) {
  try {
    return await readCashierVoidReference(getSupabase(), saved);
  } catch (error) {
    console.warn('[cashier] settled void reference lookup failed:', error?.code || 'unknown');
    return null;
  }
}

export async function handlePatch(req, res, staff, operation) {
  try {
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (!(await guardCageSecondFactor(req, res, staff))) return undefined;
    if (!operation && req.body?.action === 'set_opening_bank') {
      const venue_id = req.body?.venue_id || staff.venue_id;
      if (!venue_id) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id }, 'Opening Bank')) return;

      const resolvedActor = await resolveVerifiedActor(req, staff);
      if (resolvedActor.error) {
        return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
      }
      const actorStaff = resolvedActor.staff;
      if (denyUnlessRole(res, actorStaff, MANAGER_ROLES, 'Opening Bank')) return;

      if (await refuseIfDayClosed(getSupabase(), res, venue_id)) return;

      const rawBank = req.body?.opening_bank;
      const validBankType = typeof rawBank === 'number' || (typeof rawBank === 'string' && rawBank.trim() !== '');
      const parsedBank = validBankType ? Number(rawBank) : NaN;
      if (!Number.isFinite(parsedBank) || parsedBank < 0 || parsedBank > 10000000) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_OPENING_BANK',
          error: 'Opening Bank Must Be Between $0 And $10,000,000',
        });
      }
      const nextBank = roundMoney(parsedBank);

      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      const now = new Date();
      const nowIso = now.toISOString();
      const todayKey = businessDateKey(now, timeZone, rolloverHour);
      if (req.body?.business_date !== undefined && req.body?.business_date !== null && req.body?.business_date !== ''
        && String(req.body.business_date).trim() !== todayKey) {
        return res.status(409).json({
          success: false,
          code: 'BUSINESS_DATE_CHANGED',
          error: 'Business Day Changed, Refresh Before Saving Opening Bank',
        });
      }

      const { data: settingsRow, error: settingsErr } = await getSupabase()
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venue_id)
        .maybeSingle();
      if (settingsErr) throw settingsErr;

      const rawExisting = settingsRow?.desk_customization?.tc_config?.last_open_day;
      const existingRec = rawExisting && typeof rawExisting === 'object' && !Array.isArray(rawExisting)
        ? rawExisting
        : null;
      const validExistingOpen = existingRec
        && hasRecordedRoomOpening(
          { desk_customization: { tc_config: { last_open_day: { ...existingRec, opening_bank: nextBank } } } },
          now.getTime(),
        );
      const nextRec = existingRec?.business_date === todayKey
        ? {
            ...existingRec,
            opened_at: validExistingOpen ? existingRec.opened_at : nowIso,
            opening_bank: nextBank,
            bank_updated_at: nowIso,
            bank_updated_by: actorStaff.id || null,
            bank_updated_by_name: actorStaff.display_name || 'Manager',
          }
        : {
            operation_id: crypto.randomUUID(),
            opened_at: nowIso,
            business_date: todayKey,
            opening_bank: nextBank,
            opened_by: actorStaff.id || null,
            opened_by_name: actorStaff.display_name || 'Manager',
          };

      const saved = await patchDeskKeyIfUnchanged(getSupabase(), {
        venueId: venue_id,
        readRow: settingsRow,
        path: ['tc_config', 'last_open_day'],
        value: nextRec,
        updatedBy: actorStaff.id || null,
      });
      if (saved.conflict) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (saved.error) throw saved.error;

      await logAction({ action: 'cashier_opening_bank_set', category: 'cashier' }, {
        venueId: venue_id,
        staffId: actorStaff.id,
        metadata: { business_date: todayKey, opening_bank: nextBank },
        req,
      });

      return res.status(200).json({
        success: true,
        data: { business_date: todayKey, opening_bank: nextBank },
      });
    }
    const { transaction_id, void_reason: rawVoidReason } = req.body || {};
    if (!transaction_id) {
      return res.status(400).json({ success: false, error: 'Transaction ID Required' });
    }
    if (rawVoidReason !== undefined && rawVoidReason !== null && typeof rawVoidReason !== 'string') {
      return res.status(400).json({ success: false, error: 'Void Reason Must Be Text' });
    }
    const void_reason = typeof rawVoidReason === 'string' ? rawVoidReason.trim() : '';
    if (void_reason.length > MAX_NOTES_LENGTH) {
      return res.status(400).json({ success: false, error: `Void Reason Must Be ${MAX_NOTES_LENGTH} Characters Or Fewer` });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_cash_transactions')
      .select('id, voided_at, venue_id, type, created_at, amount, session_id, notes, prepaid_receipt_id, prepaid_void_receipt_id')
      .eq('id', transaction_id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: 'Transaction Not Found' });
    }

    // Fail-closed venue scope check BEFORE revealing void status
    if (denyCrossVenue(res, staff, existing, 'Transaction')) return;

    const resolvedActor = await resolveVerifiedActor(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
    }
    const actorStaff = resolvedActor.staff;
    // Cage money is handled by cage roles. The session on the device may be
    // anyone's; the person who approved (PIN override) is who is checked.
    if (denyUnlessRole(res, actorStaff, CASHIER_ROLES, 'Cashier Transactions')) return;

    if (existing.type === 'void') {
      return res.status(400).json({ success: false, error: 'Cannot Void A Void Audit Record' });
    }

    if (!existing.voided_at && existing.created_at
      && await transactionDayIsClosed(getSupabase(), existing.venue_id, existing.created_at)) {
      return res.status(409).json({ success: false, code: 'DAY_CLOSED', error: CLOSED_DAY_VOID_MESSAGE });
    }

    const membershipSale = existing.type === 'membership';
    if (membershipSale !== (operation === 'membership')) {
      return res.status(409).json({ success: false, error: 'Refresh The Cashier To Process A Membership Refund' });
    }

    const cardSale = existing.type === 'time_purchase' && !existing.session_id &&
      (existing.prepaid_receipt_id || /^Time Purchase:/i.test(noteBody(existing.notes)));
    if (req.body.prepaid_void === true && !cardSale) {
      return res.status(409).json({ success:false,error:'This Transaction Is Not A Prepaid Card Purchase' });
    }
    if (cardSale && req.body.prepaid_void !== true) {
      return res.status(409).json({ success:false,error:'Refresh The Cashier Before Voiding A Prepaid Card Sale' });
    }
    if (existing.voided_at && !membershipSale && !(cardSale && existing.prepaid_void_receipt_id)) {
      return res.status(400).json({ success: false, error: 'Transaction Already Voided', data: existing });
    }

    if (await refuseWithoutDualCustody(res, {
      venueId: existing.venue_id, amount: existing.amount, actorStaff, what: 'A Void',
    })) return;

    if (!existing.voided_at && !void_reason) {
      return res.status(400).json({ success: false, code: 'VOID_REASON_REQUIRED', error: 'Enter A Reason For The Void Or Refund' });
    }

    if (membershipSale) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), existing.venue_id);
      const result = await getSupabase().rpc('commander_void_membership_purchase', {
        p_venue: existing.venue_id, p_sale: existing.id, p_actor: actorStaff.id,
        p_actor_name: actorStaff.display_name || 'Staff', p_reason: void_reason,
        p_today: businessDateKey(new Date(), timeZone, rolloverHour),
        p_original_day: businessDateKey(new Date(existing.created_at), timeZone, rolloverHour),
      });
      return respondMembership(req, res, result, actorStaff, 'cashier_void');
    }

    if (cardSale) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(),existing.venue_id);
      const result = await getSupabase().rpc('commander_void_card_time_purchase', {
        p_venue:existing.venue_id,p_sale:existing.id,p_actor:actorStaff.id,p_actor_name:actorStaff.display_name || 'Staff',
        p_reason:void_reason,p_today:businessDateKey(new Date(), timeZone, rolloverHour),
        p_original_day:businessDateKey(new Date(existing.created_at), timeZone, rolloverHour),
      });
      return respondPrepaid(req,res,result,actorStaff,'cashier_void');
    }

    // Conditional `.is('voided_at', null)` closes concurrent double-void races
    const { data, error } = await getSupabase()
      .from('commander_cash_transactions')
      .update({
        voided_at: new Date().toISOString(),
        voided_by: actorStaff.id,
        void_reason: void_reason,
      })
      .eq('id', transaction_id)
      .eq('venue_id', existing.venue_id)
      .is('voided_at', null)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      return res.status(409).json({ success: false, error: 'Transaction Already Voided' });
    }

    await restoreCompOnCashierVoid(getSupabase(), existing);

    await logAction({ action: 'cashier_void', category: 'cashier' }, {
      venueId: existing.venue_id,
      staffId: actorStaff.id,
      targetId: transaction_id,
      targetType: 'commander_cash_transactions',
      metadata: { reason: void_reason },
      req,
    });

    return res.status(200).json({
      success: true, data: { ...normalizeRow(data), ...await readCashierStaffAttribution(getSupabase(), data, actorStaff) },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Cashier PATCH error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
