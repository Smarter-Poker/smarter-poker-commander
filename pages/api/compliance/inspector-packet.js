// @ts-check
/**
 * Statutory Jurisdiction Zero-Rake & Charity Cap Inspector Compliance Packet API (#12)
 * GET /api/commander/compliance/inspector-packet?venue_id=...&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&format=json|csv
 *
 * Generates an HMAC-SHA256 signed District Attorney / City Inspector Statutory
 * Zero-Rake Compliance Packet proving 0% pot rake, 100% tournament prize-pool
 * pass-through, and separated membership / seat-rental ledger totals.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { buildStatutoryInspectorPacket } from '../../../src/lib/commander/jurisdictionCompliance';
import {
  decodeKeysetCursor,
  paginateWithKeysetCursor,
} from '../../../src/lib/commander/keysetCursorPagination';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/inspector-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function buildInspectorPacketCsv(packet) {
  const rows = [
    ['Section', 'Field', 'Value', 'Verification / Notes'],
    ['Header', 'Packet Title', packet.packet_title, packet.statutory_authority],
    ['Header', 'Verification Code', packet.verification_code, `HMAC-SHA256: ${packet.signature_hmac}`],
    ['Header', 'Generated At (UTC)', packet.generated_at, 'Immutable Server Timestamp'],
    ['Venue', 'Venue ID', packet.venue?.id ?? '', packet.venue?.name || ''],
    ['Venue', 'Jurisdiction', `${packet.venue?.city || ''} ${packet.venue?.state || 'TX'}`.trim(), ''],
    ['Venue', 'Texas Ch. 47 Compliance Lock', packet.venue?.texas_compliance_mode ? 'ACTIVE (LOCKED)' : 'INACTIVE', 'Zero Pot-Rake Hard Lock'],
    ['Venue', 'Charity Max Buy-In Cap ($)', packet.venue?.charity_max_buyin != null ? packet.venue.charity_max_buyin.toFixed(2) : 'Uncapped', ''],
    ['Period', 'Start Date', packet.period?.start_date || '', ''],
    ['Period', 'End Date', packet.period?.end_date || '', ''],
    ['Verdict', 'Overall Statutory Compliance', packet.compliance_verdict?.compliant ? 'COMPLIANT' : 'NON_COMPLIANT', ''],
    ['Verdict', 'Zero Pot Rake Verified (0%)', packet.compliance_verdict?.zero_pot_rake_verified ? 'YES (0.00%)' : 'NO', `Pot Rake Collected: $${Number(packet.compliance_verdict?.pot_rake_collected_usd || 0).toFixed(2)}`],
    ['Verdict', '100% Tournament Prize-Pool Pass-Through', packet.compliance_verdict?.hundred_percent_tournament_passthrough ? 'YES (100.00%)' : 'NO', 'Zero House Cut From Player Buy-In Pool'],
    ['Revenue Ledger', 'Membership Dues ($)', Number(packet.separated_revenue_ledger?.membership_dues_usd || 0).toFixed(2), 'Non-Wager Club Access Revenue'],
    ['Revenue Ledger', 'Seat-Rental / Time Billing ($)', Number(packet.separated_revenue_ledger?.seat_rental_time_usd || 0).toFixed(2), 'Non-Wager Time / Seat Fee Revenue'],
    ['Revenue Ledger', 'Separated Tournament Access Fees ($)', Number(packet.separated_revenue_ledger?.tournament_access_fees_usd || 0).toFixed(2), 'Administrative Entry Fee Separated From Prize Pool'],
    ['Revenue Ledger', 'Total Non-Wager House Revenue ($)', Number(packet.separated_revenue_ledger?.total_house_non_wager_revenue_usd || 0).toFixed(2), '100% Separated From Pot Wagers'],
    ['Chip Custody', 'Player Chip Buy-Ins Held ($)', Number(packet.separated_revenue_ledger?.player_chip_custody_buyins_usd || 0).toFixed(2), 'Custodial Player Bank'],
    ['Chip Custody', 'Player Chip Cash-Outs Paid ($)', Number(packet.separated_revenue_ledger?.player_chip_custody_cashouts_usd || 0).toFixed(2), 'Custodial Player Redemptions'],
  ];

  for (const ev of packet.tournament_prize_pool_passthrough?.events || []) {
    rows.push([
      'Tournament Audit',
      ev.name || ev.tournament_id,
      `$${(Number(ev.prize_pool_credited_cents || 0) / 100).toFixed(2)}`,
      `Entries: ${ev.entries} | Collected Pool: $${(Number(ev.prize_pool_collected_cents || 0) / 100).toFixed(2)} | Pass-Through: ${ev.hundred_percent_passthrough ? '100%' : 'PARTIAL'}`,
    ]);
  }

  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n')}`;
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Statutory Compliance Inspector Packet')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    if (!rawVenueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: rawVenueId }, 'Venue')) return;

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, rawVenueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    const startKey = req.query?.start_date ? String(req.query.start_date).trim() : (req.query?.date ? String(req.query.date).trim() : todayKey);
    const endKey = req.query?.end_date ? String(req.query.end_date).trim() : startKey;

    if (!isDateKey(startKey) || !isDateKey(endKey) || startKey > endKey) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Valid YYYY-MM-DD Start And End Dates Are Required' },
      });
    }

    const startRange = businessDayRange(startKey, timeZone, rolloverHour);
    const endRange = businessDayRange(endKey, timeZone, rolloverHour);
    if (!startRange || !endRange) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Could Not Resolve Business Date Window' },
      });
    }

    const rawCursor = req.query?.cursor !== undefined ? String(req.query.cursor).trim() : '';
    const decodedCursor = rawCursor ? decodeKeysetCursor(rawCursor) : null;
    if (rawCursor && !decodedCursor) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CURSOR', message: 'Invalid Keyset Pagination Cursor Token' },
      });
    }
    const pageLimit = req.query?.limit !== undefined
      ? Math.max(1, Math.min(500, Math.trunc(Number(req.query.limit) || 100)))
      : 100;

    let sqlFinancialRollup = null;
    if (typeof sb.rpc === 'function') {
      try {
        const { data: rpcData, error: rpcErr } = await sb.rpc(
          'commander_venue_financial_period_rollup',
          {
            p_venue_id: Number(rawVenueId),
            p_since: startRange.start,
            p_until: endRange.end,
          },
        );
        if (
          !rpcErr
          && rpcData
          && typeof rpcData === 'object'
          && typeof rpcData.net_cage_flow_cents === 'number'
        ) {
          sqlFinancialRollup = rpcData;
        }
      } catch {
        sqlFinancialRollup = null;
      }
    }

    const [venueRes, settingsRes, gameTypesPages, activeGamesPages, tournamentsPages, cashTxPages] = await Promise.all([
      sb.from('poker_venues').select('id, name, city, state').eq('id', rawVenueId).maybeSingle(),
      sb.from('commander_venue_settings').select('venue_id, texas_compliance_mode, charity_max_buyin').eq('venue_id', rawVenueId).maybeSingle(),
      readAllPages(() =>
        sb.from('commander_game_types').select('id, name, short_code, stakes, rake_type, rake_percent, rake_cap, time_rate, is_active').eq('venue_id', rawVenueId).eq('is_active', true)
      ),
      readAllPages(() =>
        sb.from('commander_games').select('id, game_type, stakes, status, settings').eq('venue_id', rawVenueId).in('status', ['waiting', 'running'])
      ),
      readAllPages(() =>
        sb.from('commander_tournaments').select('id, name, status, buyin_amount, buyin_fee, rebuy_amount, addon_amount, guaranteed_pool, actual_prizepool, current_entries, scheduled_start').eq('venue_id', rawVenueId).neq('status', 'cancelled').gte('scheduled_start', startRange.start).lt('scheduled_start', endRange.end)
      ),
      readAllPages(() =>
        sb.from('commander_cash_transactions').select('id, type, amount, payment_method, voided_at, notes, created_at').eq('venue_id', rawVenueId).gte('created_at', startRange.start).lt('created_at', endRange.end)
      ),
    ]);

    if (venueRes.error) throw venueRes.error;

    const tournaments = Array.isArray(tournamentsPages?.rows) ? tournamentsPages.rows : [];
    /** @type {Array<Record<string, any>>} */
    let tournamentEntries = [];
    if (tournaments.length > 0) {
      const tIds = tournaments.map((t) => t.id).filter(Boolean);
      for (let i = 0; i < tIds.length; i += 200) {
        const idChunk = tIds.slice(i, i + 200);
        const entriesPages = await readAllPages(() =>
          sb
            .from('commander_tournament_entries')
            .select('id, tournament_id, status, rebuy_count, rebuy_fees, addon_taken')
            .in('tournament_id', idChunk)
        ).catch(() => ({ rows: [], truncated: false, pages: 0 }));
        if (Array.isArray(entriesPages.rows)) {
          tournamentEntries.push(...entriesPages.rows);
        }
      }
    }

    const rawCashRows = Array.isArray(cashTxPages?.rows) ? cashTxPages.rows : [];
    /** @type {Record<string, any>} */
    const packet = buildStatutoryInspectorPacket({
      venue: venueRes.data || { id: rawVenueId, name: 'Club Commander Poker Room', state: 'TX' },
      settings: settingsRes.data || { venue_id: rawVenueId, texas_compliance_mode: false, charity_max_buyin: null },
      gameTypes: gameTypesPages?.rows || [],
      activeGames: activeGamesPages?.rows || [],
      tournaments,
      tournamentEntries,
      cashTransactions: rawCashRows,
      startDate: startKey,
      endDate: endKey,
    });

    const cashTransactionsPage = paginateWithKeysetCursor(/** @type {any} */ (rawCashRows), pageLimit, {
      cursor: decodedCursor,
    });

    packet.truncated = sqlFinancialRollup ? false : Boolean(cashTxPages?.truncated);
    packet.rollup_source = sqlFinancialRollup ? 'sql_rpc' : 'js_fallback';
    packet.sql_financial_rollup = sqlFinancialRollup
      ? {
          ...sqlFinancialRollup,
          truncated: false,
        }
      : null;
    packet.cash_transactions_page = cashTransactionsPage;

    const format = String(req.query?.format || 'json').trim().toLowerCase();
    if (format === 'csv') {
      const csv = buildInspectorPacketCsv(packet);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="statutory-inspector-packet-${rawVenueId}-${startKey}.csv"`,
      );
      return res.status(200).send(csv);
    }

    return res.status(200).json({
      success: true,
      data: packet,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[compliance/inspector-packet] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
