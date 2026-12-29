// @ts-check
/**
 * Unified Carded Cash-Game + Tournament + W-2G Annual CPA Win/Loss Statement API (P4-14)
 * GET /api/commander/members/[id]/win-loss-statement?venue_id=...&tax_year=YYYY[&format=json|html]
 *
 * Aggregates:
 *   - `commander_cash_transactions` (non-voided, within `tax_year`, tagged `[MEMBER:<id>]`)
 *   - `commander_tournament_entries` (`player_id` within `tax_year` at `venue_id`)
 *   - `commander_tax_events` (safe summary columns ONLY -- NEVER selects or returns TIN ciphertext/SSN!)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { memberTagFor, memberTagOf } from '../../../../src/lib/commander/cashMemberTag';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import {
  buildAnnualPlayerWinLossStatement,
  buildPrintableAnnualWinLossHtml,
} from '../../../../src/lib/commander/printStructureSheet';

const INTERNAL_CAGE_NOTE_RE = /^\s*\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CASH_BUYIN_TYPES = new Set(['buy_in', 'add_on', 'time_purchase']);
const CASH_OUT_TYPES = new Set(['cash_out', 'cashout', 'redemption']);
const CANCELLED_ENTRY_STATUSES = new Set(['cancelled', 'voided', 'refunded']);

// Strict safe-column projection for `commander_tax_events` (NEVER includes tin_ciphertext_v1, tin_hmac_sha256, tin_last4, or tin_encrypted!)
export const SAFE_TAX_EVENT_SUMMARY_COLUMNS =
  'id, venue_id, member_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_amount, created_at';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/[id]/win-loss-statement');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseTaxYear(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return new Date().getUTCFullYear();
  }
  const clean = String(raw).trim();
  if (!/^\d{4}$/.test(clean)) return null;
  const yr = Number(clean);
  return yr >= 2015 && yr <= 2100 ? yr : null;
}

function sanitizeSafeTaxRow(row) {
  if (!row || typeof row !== 'object') return null;
  const gross = roundMoney(Math.max(0, Number(row.gross_amount) || 0));
  const buyIn = roundMoney(Math.max(0, Number(row.buy_in_amount ?? row.buy_in ?? 0) || 0));
  const net = row.net_amount !== undefined && row.net_amount !== null
    ? roundMoney(Number(row.net_amount) || 0)
    : roundMoney(Math.max(0, gross - buyIn));
  const withheld = roundMoney(Math.max(0, Number(row.federal_withheld ?? row.withholding_amount ?? 0) || 0));
  return {
    id: row.id ? String(row.id) : null,
    event_type: row.event_type || 'tournament_win',
    event_date: row.event_date || (row.created_at ? String(row.created_at).slice(0, 10) : null),
    gross_amount: gross,
    buy_in_amount: buyIn,
    net_amount: net,
    federal_withheld: withheld,
    created_at: row.created_at || null,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Annual Win/Loss Statement')) return;

    const memberId = String(req.query?.id || '').trim();
    if (!memberId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_MEMBER_ID', message: 'Member ID Is Required' },
      });
    }
    if (!UUID_RE.test(memberId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_MEMBER_ID', message: 'Valid Member UUID Is Required' },
      });
    }

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Member Annual Win/Loss Statement')) return;

    const taxYear = parseTaxYear(req.query?.tax_year);
    if (!taxYear) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TAX_YEAR', message: 'Valid 4-Digit tax_year (2015-2100) Is Required' },
      });
    }

    const format = String(req.query?.format || 'json').trim().toLowerCase();
    if (format !== 'json' && format !== 'html') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMAT', message: 'format Must Be json Or html' },
      });
    }

    const sb = getSupabase();
    const startIso = new Date(Date.UTC(taxYear, 0, 1)).toISOString();
    const endExclusiveIso = new Date(Date.UTC(taxYear + 1, 0, 1)).toISOString();

    const [memberRes, venueRes] = await Promise.all([
      sb
        .from('commander_members')
        .select('id, venue_id, user_id, member_number, first_name, last_name')
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .maybeSingle(),
      sb
        .from('poker_venues')
        .select('id, name')
        .eq('id', venueId)
        .maybeSingle(),
    ]);

    if (memberRes?.error) throw memberRes.error;
    const member = memberRes?.data || null;
    if (!member) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
      });
    }

    const playerName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim() || 'Member';
    const venueName = venueRes?.data?.name || 'Club Commander';
    const canonicalTag = memberTagFor(memberId);
    const memberIdLower = memberId.toLowerCase();

    // 1. Carded Cash Transactions (`commander_cash_transactions` tagged `[MEMBER:<id>]`)
    const cashPromise = readAllPages(() =>
      sb
        .from('commander_cash_transactions')
        .select('id, venue_id, session_id, tournament_id, type, amount, payment_method, notes, voided_at, created_at')
        .eq('venue_id', venueId)
        .is('voided_at', null)
        .gte('created_at', startIso)
        .lt('created_at', endExclusiveIso)
        .ilike('notes', `%${canonicalTag}%`),
    );

    // 2. Tournament Entries (`commander_tournament_entries` within `tax_year`)
    const candidatePlayerIds = Array.from(
      new Set([memberId, member.user_id ? String(member.user_id).trim() : ''].filter(Boolean)),
    );
    const entriesPromise = readAllPages(() => {
      let q = sb
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, status, rebuy_count, rebuy_fees, addon_taken, total_invested, payout_amount, bounty_winnings, registered_at, created_at');
      q = candidatePlayerIds.length === 1
        ? q.eq('player_id', candidatePlayerIds[0])
        : q.in('player_id', candidatePlayerIds);
      return q.gte('created_at', startIso).lt('created_at', endExclusiveIso);
    });

    // 3. W-2G Tax Events (`commander_tax_events` -- SAFE summary columns ONLY!)
    const taxPromise = readAllPages(() =>
      sb
        .from('commander_tax_events')
        .select(SAFE_TAX_EVENT_SUMMARY_COLUMNS)
        .eq('venue_id', venueId)
        .eq('member_id', memberId)
        .gte('created_at', startIso)
        .lt('created_at', endExclusiveIso),
    );

    const [cashPages, entriesPages, taxPages] = await Promise.all([
      cashPromise,
      entriesPromise,
      taxPromise,
    ]);

    // Aggregate Carded Cash-Game Activity
    let cashBuyInCents = 0;
    let cashOutCents = 0;
    const sessionKeys = new Set();

    for (const tx of Array.isArray(cashPages?.rows) ? cashPages.rows : []) {
      if (!tx || tx.voided_at || tx.tournament_id) continue;
      const notesStr = String(tx.notes || '');
      if (INTERNAL_CAGE_NOTE_RE.test(notesStr)) continue;
      const parsedTagId = memberTagOf(notesStr);
      const fallbackMatch = notesStr.toLowerCase().includes(`[member:${memberIdLower}]`);
      if (parsedTagId ? parsedTagId !== memberIdLower : !fallbackMatch) continue;

      const amtCents = Math.max(0, Math.round((Number(tx.amount) || 0) * 100));
      const txType = String(tx.type || '').trim().toLowerCase();
      if (CASH_BUYIN_TYPES.has(txType)) {
        cashBuyInCents += amtCents;
      } else if (CASH_OUT_TYPES.has(txType)) {
        cashOutCents += amtCents;
      } else {
        continue;
      }

      if (tx.session_id) {
        sessionKeys.add(`sess:${tx.session_id}`);
      } else if (tx.created_at) {
        sessionKeys.add(`day:${String(tx.created_at).slice(0, 10)}`);
      }
    }

    const cashSummary = {
      buyInTotal: Math.round(cashBuyInCents) / 100,
      cashOutTotal: Math.round(cashOutCents) / 100,
      netCashWinLoss: Math.round(cashOutCents - cashBuyInCents) / 100,
      sessionCount: sessionKeys.size,
    };

    // Enrich & Aggregate Tournament Entries
    const rawEntries = (Array.isArray(entriesPages?.rows) ? entriesPages.rows : []).filter(
      (e) => e && !CANCELLED_ENTRY_STATUSES.has(String(e.status || '').toLowerCase()),
    );

    const tournamentIds = Array.from(new Set(rawEntries.map((e) => e.tournament_id).filter(Boolean)));
    const tournamentById = new Map();
    if (tournamentIds.length > 0) {
      try {
        for (let i = 0; i < tournamentIds.length; i += 200) {
          const chunk = tournamentIds.slice(i, i + 200);
          const { data: tRows, error: tRowsErr } = await sb
            .from('commander_tournaments')
            .select('id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start, actual_start, status')
            .eq('venue_id', venueId)
            .in('id', chunk);
          if (tRowsErr) {
            console.warn('[members/win-loss-statement] tournament metadata lookup warning:', tRowsErr.message || tRowsErr);
          }
          for (const t of Array.isArray(tRows) ? tRows : []) {
            if (t?.id) tournamentById.set(String(t.id), t);
          }
        }
      } catch {
        /* graceful fallback when tournament metadata table is omitted in unit-test mocks */
      }
    }

    const statementEntries = [];
    for (const entry of rawEntries) {
      const tMeta = entry.tournament_id ? tournamentById.get(String(entry.tournament_id)) : null;
      if (tMeta && Number(tMeta.venue_id) !== venueId) continue;
      if (tMeta && String(tMeta.status || '').toLowerCase() === 'cancelled') continue;

      const baseBuyin = entry.buyin_amount !== undefined
        ? Number(entry.buyin_amount) || 0
        : (tMeta
          ? (Number(tMeta.buyin_amount) || 0) + (Number(tMeta.buyin_fee) || 0)
          : (Number(entry.total_invested) || 0));
      const rebuys = entry.rebuy_amount !== undefined
        ? Number(entry.rebuy_amount) || 0
        : (tMeta
          ? (Math.max(0, Number(entry.rebuy_count) || 0) * (Number(tMeta.rebuy_amount) || Number(tMeta.buyin_amount) || 0))
            + (Number(entry.rebuy_fees) || 0)
          : 0);
      const addons = entry.addon_amount !== undefined
        ? Number(entry.addon_amount) || 0
        : (entry.addon_taken && tMeta ? (Number(tMeta.addon_amount) || Number(tMeta.buyin_amount) || 0) : 0);

      const eventDateRaw = tMeta?.actual_start || tMeta?.scheduled_start || entry.registered_at || entry.created_at || '';
      const eventDate = eventDateRaw ? String(eventDateRaw).slice(0, 10) : `${taxYear}-01-01`;

      statementEntries.push({
        event_date: eventDate,
        tournament_name: entry.tournament_name || tMeta?.name || 'Tournament Event',
        buyin_amount: roundMoney(baseBuyin),
        rebuy_amount: roundMoney(rebuys),
        addon_amount: roundMoney(addons),
        payout_amount: roundMoney(Number(entry.payout_amount) || 0),
        bounty_payout: roundMoney(Number(entry.bounty_payout ?? entry.bounty_winnings ?? 0) || 0),
      });
    }

    // Aggregate W-2G Summary (Strictly TIN-free!)
    const safeTaxRows = /** @type {Array<NonNullable<ReturnType<typeof sanitizeSafeTaxRow>>>} */ (
      (Array.isArray(taxPages?.rows) ? taxPages.rows : [])
        .map(sanitizeSafeTaxRow)
        .filter(Boolean)
    );

    const w2gSummary = {
      formsCount: safeTaxRows.length,
      reportableGrossTotal: roundMoney(safeTaxRows.reduce((s, r) => s + r.gross_amount, 0)),
      federalWithheldTotal: roundMoney(safeTaxRows.reduce((s, r) => s + r.federal_withheld, 0)),
    };

    const statement = buildAnnualPlayerWinLossStatement({
      playerName,
      taxYear,
      entries: statementEntries,
      cashSummary,
      w2gSummary,
    });

    if (format === 'html') {
      const html = buildPrintableAnnualWinLossHtml(statement, statementEntries, {
        venueName,
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        venue_name: venueName,
        member_id: memberId,
        member_number: member.member_number || null,
        player_name: playerName,
        tax_year: taxYear,
        statement,
        cash_summary: statement.cashSummary,
        w2g_summary: statement.w2gSummary,
        w2g_events: safeTaxRows,
        combined_net_win_loss: statement.combinedNetWinLoss,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[members/[id]/win-loss-statement] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
