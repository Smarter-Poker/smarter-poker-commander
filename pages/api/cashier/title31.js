/**
 * Title 31 Cash Compliance Aggregation API
 * GET /api/commander/cashier/title31?venue_id=...&date=...
 *     &member_id=<uuid>             one member, rows tied to the member by id
 *     &include_name_matches=1       plus rows tied to NO member that carry the
 *                                   member record's own name (name_match, and
 *                                   combined = member + name_match). No name
 *                                   is needed in the address.
 *
 * Aggregates non-voided cash-in and cash-out totals per player for a venue
 * business day and flags FinCEN Title 31 thresholds, each side on its own
 * (31 CFR 1021.313: cash in and cash out are aggregated separately):
 *   - CTR: cash in or cash out of more than $10,000 (31 CFR 1021.311)
 *   - MTL: a side at or above $3,000
 *   - Watch: a side at or above $2,000
 * 2026-12-11: CTR was ">= $10,000" on in + out combined; corrected.
 * 2026-12-11 (r3 sweep): aggregated by complianceGuard.evaluateTitle31DailyCash,
 * the same function as GET /reports/title31 and the regulatory packet.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readSnapshotRows } from '../../../src/lib/commander/cageReport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeMemberId, memberTagOf } from '../../../src/lib/commander/cashMemberTag';

import { TITLE31_MTL_THRESHOLD, TITLE31_CTR_THRESHOLD, evaluateTitle31DailyCash } from '../../../src/lib/commander/complianceGuard';

const WATCH_THRESHOLD = 2000;
const MTL_THRESHOLD = TITLE31_MTL_THRESHOLD;
const CTR_THRESHOLD = TITLE31_CTR_THRESHOLD;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/title31');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

const MAX_PLAYER_NAME_LENGTH = 120;

/**
 * The ledger columns this check reads for a business day (exported 2026-12-22
 * for the nightly Title 31 comparison, cageReconciliationCheck.js, so both
 * read the same row shape).
 */
export const TITLE31_ROW_COLUMNS = 'id, session_id, player_name, type, amount, payment_method, notes, voided_at, created_at, prepaid_receipt_id, prepaid_void_receipt_id';

/**
 * Who a ledger row belongs to for ONE member's Title 31 total: the member when
 * the row is in that member's settlement history (`settledIds`), else the
 * member resolveLinkedMembers found (`linked`), else null. Pure. Exported
 * 2026-12-22 so the nightly comparison decides ownership with this exact rule.
 */
export function title31OwnerOf(memberId, settledIds, linked) {
  return (row) => (settledIds.has(row.id) ? memberId : linked.get(row.id) ?? null);
}

/** How many settlement receipts one member lookup reads. */
export const MEMBER_HISTORY_LIMIT = 500;

/** The receipt fields commander_member_cashier_history returns. */
export const MEMBER_HISTORY_COLUMNS = 'id, type, amount, notes, created_at, voided_at, payment_method';

// The member tag lives in ONE module (2026-12-18): cashMemberTag.js decides
// and places it for every writer. These names are re-exported so the readers
// and tests that import them from here keep working.
export { normalizeMemberId, memberTagFor, memberTagOf, MEMBER_TAG_PATTERN } from '../../../src/lib/commander/cashMemberTag';

/** A ledger name as it is compared: trimmed, single spaced, lower case. */
export function ledgerNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The names a member's unlinked ledger rows could carry (2026-12-17). The
 * member RECORD is the source: its own first and last name, read by id, so no
 * screen has to put a name in a request address. A `player_name` the caller
 * still sends is accepted as one more name (older clients), never instead of
 * the record's. Returns { names: [text as written], keys: Set(ledgerNameKey) }.
 */
export function memberNamesToMatch(memberRecord, suppliedName = '') {
  const names = [];
  const keys = new Set();
  const own = `${memberRecord?.first_name || ''} ${memberRecord?.last_name || ''}`.trim().replace(/\s+/g, ' ');
  for (const candidate of [own, typeof suppliedName === 'string' ? suppliedName.trim() : '']) {
    const key = ledgerNameKey(candidate);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    names.push(candidate);
  }
  return { names, keys };
}

/** A name as an exact, case-blind PostgREST ilike pattern (no wildcards of its own). */
export function exactNamePattern(name) {
  return String(name || '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * `player_name` beside include_name_matches=1 is optional since 2026-12-17.
 * Returns { ok, name }: ok is false only for a value that is not usable text.
 */
export function readOptionalPlayerName(value, maxLength = MAX_PLAYER_NAME_LENGTH) {
  if (value === undefined || value === null || value === '') return { ok: true, name: '' };
  if (typeof value !== 'string' || value.trim().length > maxLength) return { ok: false, name: '' };
  return { ok: true, name: value.trim() };
}

/** Marks a row that is tied to a member this lookup cannot name. */
export const LINKED_TO_ANOTHER_RECORD = 'linked';

/**
 * Who each ledger row belongs to BY ID (2026-12-17). A name is not an
 * identity: two members can share one. A row is tied to a member by its
 * [MEMBER:<id>] note tag or by the member on its table session. Membership and
 * prepaid card sales are always settled for one member, so one of those with
 * no readable tag is reported as LINKED_TO_ANOTHER_RECORD, never as unlinked.
 * Returns Map(row id -> member id | LINKED_TO_ANOTHER_RECORD | null).
 * Rows need: id, notes, session_id, type, prepaid_receipt_id, prepaid_void_receipt_id.
 */
export async function resolveLinkedMembers(supabase, venueId, rows) {
  const result = new Map();
  const bySession = new Map();
  for (const row of rows || []) {
    if (!row) continue;
    const tagged = memberTagOf(row.notes);
    if (tagged) {
      result.set(row.id, tagged);
    } else if (row.session_id) {
      if (!bySession.has(row.session_id)) bySession.set(row.session_id, []);
      bySession.get(row.session_id).push(row);
    } else if (row.type === 'membership' || row.prepaid_receipt_id || row.prepaid_void_receipt_id) {
      result.set(row.id, LINKED_TO_ANOTHER_RECORD);
    } else {
      result.set(row.id, null);
    }
  }
  const sessionIds = [...bySession.keys()];
  for (let start = 0; start < sessionIds.length; start += 100) {
    const chunk = sessionIds.slice(start, start + 100);
    const { data, error } = await supabase
      .from('commander_table_sessions')
      .select('id, member_id')
      .eq('venue_id', venueId)
      .in('id', chunk);
    if (error) throw error;
    const memberBySession = new Map((data || []).map((s) => [s.id, s.member_id ? String(s.member_id).toLowerCase() : null]));
    for (const sessionId of chunk) {
      const owner = memberBySession.has(sessionId) ? memberBySession.get(sessionId) : null;
      for (const row of bySession.get(sessionId)) result.set(row.id, owner);
    }
  }
  return result;
}

function cageRow(p, extra = {}) {
  return {
    player_key: p.player_key,
    player_id: null,
    player_name: p.player_name,
    cash_in: p.cash_in_usd,
    cash_out: p.cash_out_usd,
    total_cash: roundMoney(p.cash_in_usd + p.cash_out_usd),
    transaction_count: p.transaction_count,
    last_transaction_at: p.last_transaction_at,
    structuring_review: p.structuring_review,
    tier: cageTitle31Tier(p, p.cash_in_usd, p.cash_out_usd),
    ...extra,
  };
}

/** One person's Title 31 row from the rows given, or null when none count. */
export function aggregateAsOnePlayer(rows, memberId, playerName, matchedBy) {
  if (!rows.length) return null;
  const day = evaluateTitle31DailyCash(rows.map((row) => ({ ...row, player_id: memberId, player_name: playerName })));
  const p = day.players[0];
  return p ? cageRow(p, { player_id: memberId, matched_by: matchedBy }) : null;
}

/**
 * The cage's tier for one player's day: the shared Title 31 flags
 * (complianceGuard.classifyTitle31Flags) plus the cage-only Watch tier.
 */
export function cageTitle31Tier(flags, cashIn, cashOut) {
  if (flags.ctr) return 'ctr';
  if (flags.mtl) return 'mtl';
  if (roundMoney(cashIn) >= WATCH_THRESHOLD || roundMoney(cashOut) >= WATCH_THRESHOLD) return 'watch';
  return 'standard';
}

// Auth: STAFF - requires valid staff session (Owner JWT or PIN terminal)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Compliance Records')) return;

    const venue_id = req.query?.venue_id || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Title 31 Compliance')) return;

    // One member by id (2026-12-17). The cage used to download the room's
    // list and pick the selected player out of it by name.
    const memberRequested = req.query?.member_id !== undefined;
    const memberId = memberRequested ? normalizeMemberId(req.query.member_id) : null;
    if (memberRequested && !memberId) {
      return res.status(400).json({ success: false, error: 'Invalid Member ID' });
    }
    const includeNameMatches = memberRequested && req.query?.include_name_matches === '1';
    // The name comes from the member record (below). A `player_name` an older
    // client still sends is one more name to match, and is optional.
    const suppliedName = includeNameMatches ? readOptionalPlayerName(req.query?.player_name) : { ok: true, name: '' };
    if (!suppliedName.ok) {
      return res.status(400).json({ success: false, error: 'Invalid Player Name' });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
    const suppliedDate = req.query?.date;
    const rawDate = typeof suppliedDate === 'string' ? suppliedDate.trim() : '';
    let businessDate = null;
    if (suppliedDate === undefined || rawDate === 'today') businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    else if (isDateKey(rawDate)) businessDate = rawDate;
    else if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(rawDate) && isDateKey(rawDate.slice(0,10))) {
      businessDate = businessDateKey(new Date(rawDate), timeZone, rolloverHour);
    }

    if (!businessDate) {
      return res.status(400).json({ success: false, error: 'Invalid Business Date' });
    }

    const bounds = businessDayRange(businessDate, timeZone, rolloverHour);
    if (!bounds) {
      return res.status(400).json({ success: false, error: 'Invalid Business Date Range' });
    }

    const txRows = await readSnapshotRows(() => getSupabase()
      .from('commander_cash_transactions')
      .select(TITLE31_ROW_COLUMNS)
      .eq('venue_id', venue_id)
      .is('voided_at', null)
      .gte('created_at', bounds.start)
      .lt('created_at', bounds.end)
      .order('created_at', { ascending: false }));

    // One aggregation for every Title 31 screen (r3 sweep 2026-12-11): the
    // cage used its own copy, which disagreed with Close Day and Daily
    // Summary on what is cash out (it dropped 'payout') and never raised a
    // structuring review.
    const day = evaluateTitle31DailyCash(txRows);
    const players = day.players
      .map((p) => cageRow(p))
      .sort((a, b) => b.total_cash - a.total_cash);

    const ctr_count = players.filter((p) => p.tier === 'ctr').length;
    const mtl_count = players.filter((p) => p.tier === 'mtl').length;
    const watch_count = players.filter((p) => p.tier === 'watch').length;
    const structuring_count = day.structuring_alert_count;

    const base = {
      business_date: businessDate,
      timezone: timeZone,
      watch_threshold: WATCH_THRESHOLD,
      mtl_threshold: MTL_THRESHOLD,
      ctr_threshold: CTR_THRESHOLD,
      ctr_count,
      mtl_count,
      watch_count,
      structuring_count,
    };

    if (!memberRequested) {
      return res.status(200).json({ success: true, data: { ...base, players } });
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
    const memberName = `${memberRecord.first_name || ''} ${memberRecord.last_name || ''}`.trim() || 'Member';

    // Membership and prepaid card receipts are tied to the member through
    // private settlement links only this function reads. Newest first, so a
    // business day is covered unless one member has more than 500 receipts.
    const { data: linkedReceipts, error: linkedErr } = await getSupabase()
      .rpc('commander_member_cashier_history', { p_venue: venue_id, p_member: memberId, p_limit: MEMBER_HISTORY_LIMIT });
    if (linkedErr) throw linkedErr;
    const settledForMember = new Set((linkedReceipts || []).map((row) => row.id));
    const linked = await resolveLinkedMembers(getSupabase(), venue_id, txRows);
    const ownerOf = title31OwnerOf(memberId, settledForMember, linked);

    const memberRows = txRows.filter((row) => ownerOf(row) === memberId);
    const member = aggregateAsOnePlayer(memberRows, memberId, memberName, 'member');
    const data = { ...base, member_id: memberId, member, players: member ? [member] : [] };

    if (includeNameMatches) {
      // Opt in: same-name rows tied to NO member by id. They may be this
      // member's walk-up cash or a namesake's, so they are reported apart and
      // marked; rows tied to a different member are never included.
      // The names are the member record's own, so a compliance total can ask
      // for them without a name in the request, and never under-counts cash
      // that was written before the row carried a member link.
      const wanted = memberNamesToMatch(memberRecord, suppliedName.name);
      const nameRows = wanted.keys.size
        ? txRows.filter((row) => ownerOf(row) === null && wanted.keys.has(ledgerNameKey(row.player_name)))
        : [];
      data.name_match = aggregateAsOnePlayer(nameRows, null, wanted.names[0] || memberName, 'name');
      data.combined = aggregateAsOnePlayer([...memberRows, ...nameRows], memberId, memberName,
        nameRows.length ? 'member+name' : 'member');
    }

    return res.status(200).json({ success: true, data });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Title 31:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
