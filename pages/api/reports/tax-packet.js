// @ts-check
/**
 * IRS W-2G & Annual Win/Loss Tax Packet API
 * GET /api/commander/reports/tax-packet?year=YYYY&tournamentId=...&memberId=...&format=json|csv
 *
 * Aggregates IRS Form W-2G reportable wins (IRC Section 3402(q), net win >= $5,000)
 * and Annual Win/Loss Statement totals across commander_tax_events and
 * commander_tournament_entries. Exports structured JSON or formula-safe CSV.
 *
 * 2026-12-11 (r3 sweep): every source is read 1,000 rows a page until done
 * (pagedRead), and tournament and player ids go to `.in()` 100 at a time.
 * Tournaments, tax events and entries were single requests with
 * .limit(2000/5000), which PostgREST cuts to 1,000 rows without saying: a room
 * with more than 1,000 entries in a year got Win/Loss statements and W-2G
 * rows built from part of the year.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, DEFAULT_TIME_ZONE, isDateKey, yearOfKey, zonedDayStart } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';

const ID_CHUNK = 100;
function chunks(list) {
  const out = [];
  for (let i = 0; i < list.length; i += ID_CHUNK) out.push(list.slice(i, i + ID_CHUNK));
  return out;
}

import { POKER_TOURNAMENT_NET_THRESHOLD, isReportable, minimumReportingAmount } from '../../../src/lib/commander/w2gRules';

export const W2G_NET_WIN_THRESHOLD = POKER_TOURNAMENT_NET_THRESHOLD;
export const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/tax-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function firstQueryParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
}

function formatVenueAddress(venue) {
  if (!venue) return '';
  const parts = [
    venue.address,
    venue.city,
    [venue.state, venue.zip].filter(Boolean).join(' '),
  ].filter(Boolean);
  return parts.join(', ').trim();
}

function extractNotePlayerName(notes) {
  if (!notes) return '';
  const m = String(notes).match(/\[Player:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

function resolveEntryBuyIn(entry) {
  const stored = Number(entry?.total_invested);
  if (Number.isFinite(stored) && stored > 0) return roundMoney(stored);
  const direct = Number(entry?.buy_in ?? entry?.buyin_amount);
  if (Number.isFinite(direct) && direct > 0) return roundMoney(direct);

  const t = entry?.tournament || {};
  const buyin = Math.max(0, Number(t.buyin_amount) || 0);
  const fee = Math.max(0, Number(t.buyin_fee) || 0);
  const rebuyAmt = Math.max(0, Number(t.rebuy_amount) || 0);
  const addonAmt = Math.max(0, Number(t.addon_amount) || 0);
  const rebuys = Math.max(0, Number(entry?.rebuy_count) || 0);
  const addons = entry?.addon_taken ? 1 : 0;
  return roundMoney(buyin + fee + (Number(entry?.rebuy_fees) || 0) + (rebuys * rebuyAmt) + (addons * addonAmt));
}

function playerBucketKey(playerId, playerName) {
  if (playerId) return `id:${String(playerId).trim()}`;
  return `name:${String(playerName || 'Unknown Player').trim().toLowerCase()}`;
}

/**
 * Formula-safe CSV cell escaping (RFC 4180 + spreadsheet injection guard).
 * Prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` with a single quote while preserving numeric cells.
 *
 * @param {unknown} val
 * @returns {string}
 */
export function escapeCsvCell(val) {
  return csvSafeCell(val);
}

function resolveEventDateKey(raw, timeZone = DEFAULT_TIME_ZONE, rolloverHour = 0) {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (isDateKey(str)) return str;
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return str.slice(0, 10);
  return businessDateKey(parsed, timeZone, rolloverHour);
}

/**
 * Pure aggregation helper for IRS W-2G reportable wins and Annual Win/Loss statements.
 * Flags poker tournament wins where net_win (payout minus buy-in) >= $5,000 per IRC 3402(q).
 *
 * @param {{
 *   taxEvents?: Array<Record<string, any>>,
 *   entries?: Array<Record<string, any>>,
 *   year?: number | string | null,
 *   timeZone?: string,
 *   rolloverHour?: number,
 * }} [params]
 */
export function buildTaxPacketSummary({
  taxEvents = [],
  entries = [],
  year = null,
  timeZone = DEFAULT_TIME_ZONE,
  rolloverHour = 0,
} = {}) {
  const safeTaxEvents = Array.isArray(taxEvents) ? taxEvents : [];
  const safeEntries = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && String(e.status || '').toLowerCase() !== 'cancelled'
  );

  const normalizedTaxEvents = safeTaxEvents.map((evt) => {
    const gross = roundMoney(Math.max(0, Number(evt.gross_amount) || 0));
    const buyIn = roundMoney(Math.max(0, Number(evt.buy_in) || 0));
    const computedNet = evt.net_amount !== null && evt.net_amount !== undefined
      ? roundMoney(Number(evt.net_amount) || 0)
      : roundMoney(gross - buyIn);
    const withholding = evt.withholding_required || Number(evt.withholding_amount) > 0
      ? roundMoney(Math.max(0, Number(evt.withholding_amount) || 0))
      : 0;
    // Tournaments at the $5,000 net threshold; room promotions at the general
    // minimum for the year paid ($2,000 for 2026). src/lib/commander/w2gRules.js
    const isW2g = isReportable(evt.event_type || 'tournament_win', computedNet, evt.event_date || evt.created_at)
      || Boolean(evt.w2g_generated);

    return {
      id: evt.id || null,
      source: 'tax_event',
      entry_id: evt.entry_id || null,
      tournament_id: evt.tournament_id || null,
      tournament_name: evt.tournament_name || '',
      player_id: evt.player_id || null,
      player_name: evt.player_name || extractNotePlayerName(evt.notes) || 'Unknown Player',
      event_type: evt.event_type || 'tournament_win',
      event_date: evt.event_date || resolveEventDateKey(evt.created_at, timeZone, rolloverHour),
      gross_amount: gross,
      buy_in: buyIn,
      net_win: computedNet,
      w2g_reportable: isW2g,
      w2g_generated: Boolean(evt.w2g_generated),
      withholding_required: Boolean(evt.withholding_required),
      withholding_amount: withholding,
      player_acknowledged: Boolean(evt.player_acknowledged),
      notes: evt.notes || '',
    };
  });

  // Track which tournament entries already have a recorded commander_tax_events row
  const linkedEntryIds = new Set(
    normalizedTaxEvents.map((e) => (e.entry_id ? String(e.entry_id) : '')).filter(Boolean)
  );
  const linkedFallbackKeys = new Set(
    normalizedTaxEvents
      .filter((e) => e.tournament_id && e.gross_amount > 0)
      .map((e) => `${e.tournament_id}|${e.player_id || String(e.player_name).toLowerCase()}|${e.gross_amount.toFixed(2)}`)
  );

  let totalBuyins = 0;
  let totalPayouts = 0;
  const playerMap = new Map();

  function ensurePlayerRow(playerId, playerName) {
    const key = playerBucketKey(playerId, playerName);
    if (!playerMap.has(key)) {
      playerMap.set(key, {
        player_id: playerId || null,
        player_name: playerName || 'Unknown Player',
        entries_count: 0,
        total_buyins: 0,
        total_payouts: 0,
        net_win_loss: 0,
        w2g_count: 0,
        w2g_total_amount: 0,
        withholding_total: 0,
      });
    }
    return playerMap.get(key);
  }

  const entryIdsSeen = new Set();
  const entryDerivedW2g = [];

  for (const entry of safeEntries) {
    if (entry.id) entryIdsSeen.add(String(entry.id));
    const buyIn = resolveEntryBuyIn(entry);
    const payout = roundMoney(Math.max(0, Number(entry.payout_amount ?? entry.gross_amount) || 0));
    const netWin = roundMoney(payout - buyIn);
    const playerName = entry.player_name || 'Unknown Player';
    const playerId = entry.player_id || null;

    totalBuyins = roundMoney(totalBuyins + buyIn);
    totalPayouts = roundMoney(totalPayouts + payout);

    const pRow = ensurePlayerRow(playerId, playerName);
    pRow.entries_count += 1;
    pRow.total_buyins = roundMoney(pRow.total_buyins + buyIn);
    pRow.total_payouts = roundMoney(pRow.total_payouts + payout);
    pRow.net_win_loss = roundMoney(pRow.total_payouts - pRow.total_buyins);

    if (netWin >= W2G_NET_WIN_THRESHOLD) {
      const entryIdKey = entry.id ? String(entry.id) : '';
      const fallbackKey = entry.tournament_id
        ? `${entry.tournament_id}|${playerId || String(playerName).toLowerCase()}|${payout.toFixed(2)}`
        : '';
      const alreadyLinked = (entryIdKey && linkedEntryIds.has(entryIdKey))
        || (fallbackKey && linkedFallbackKeys.has(fallbackKey));

      if (!alreadyLinked) {
        const rawDate = entry.paid_at || entry.registered_at || entry.created_at || '';
        entryDerivedW2g.push({
          id: null,
          source: 'tournament_entry',
          entry_id: entry.id || null,
          tournament_id: entry.tournament_id || null,
          tournament_name: entry.tournament_name || entry.tournament?.name || '',
          player_id: playerId,
          player_name: playerName,
          event_type: 'tournament_win',
          event_date: resolveEventDateKey(rawDate, timeZone, rolloverHour),
          gross_amount: payout,
          buy_in: buyIn,
          net_win: netWin,
          w2g_reportable: true,
          w2g_generated: false,
          withholding_required: false,
          withholding_amount: 0,
          player_acknowledged: false,
          notes: 'Flagged By Commander (Net Win At Least $5,000)',
        });
      }
    }
  }

  // Include standalone tax events (e.g. high hand, bad beat jackpot, or when entries list is empty)
  // in Annual Win/Loss totals without double-counting already-counted tournament entries.
  for (const evt of normalizedTaxEvents) {
    const representedByEntry = Boolean(
      (evt.entry_id && entryIdsSeen.has(String(evt.entry_id)))
      || (safeEntries.length > 0 && evt.event_type === 'tournament_win' && evt.tournament_id
        && safeEntries.some((en) =>
          String(en.tournament_id || '') === String(evt.tournament_id)
          && roundMoney(Number(en.payout_amount ?? en.gross_amount) || 0) === evt.gross_amount
          && (
            (evt.player_id && en.player_id && String(en.player_id) === String(evt.player_id))
            || (!evt.player_id && String(en.player_name || '').toLowerCase() === String(evt.player_name || '').toLowerCase())
          )
        ))
    );

    if (!representedByEntry) {
      totalBuyins = roundMoney(totalBuyins + evt.buy_in);
      totalPayouts = roundMoney(totalPayouts + evt.gross_amount);
      const pRow = ensurePlayerRow(evt.player_id, evt.player_name);
      pRow.entries_count += 1;
      pRow.total_buyins = roundMoney(pRow.total_buyins + evt.buy_in);
      pRow.total_payouts = roundMoney(pRow.total_payouts + evt.gross_amount);
      pRow.net_win_loss = roundMoney(pRow.total_payouts - pRow.total_buyins);
    }
  }

  const w2gEvents = [
    ...normalizedTaxEvents.filter((e) => e.w2g_reportable),
    ...entryDerivedW2g,
  ].sort((a, b) => b.net_win - a.net_win || String(b.event_date).localeCompare(String(a.event_date)));

  for (const w of w2gEvents) {
    const pRow = ensurePlayerRow(w.player_id, w.player_name);
    pRow.w2g_count += 1;
    pRow.w2g_total_amount = roundMoney(pRow.w2g_total_amount + w.net_win);
    pRow.withholding_total = roundMoney(pRow.withholding_total + w.withholding_amount);
  }

  const w2gCount = w2gEvents.length;
  const w2gTotalAmount = roundMoney(w2gEvents.reduce((sum, w) => sum + w.net_win, 0));
  const withholdingTotal = roundMoney(w2gEvents.reduce((sum, w) => sum + w.withholding_amount, 0));
  const netWinLoss = roundMoney(totalPayouts - totalBuyins);
  const w2gFiledCount = w2gEvents.filter((w) => w.w2g_generated).length;
  const w2gPendingCount = w2gCount - w2gFiledCount;

  const playerStatements = [...playerMap.values()].sort(
    (a, b) => b.net_win_loss - a.net_win_loss || b.total_payouts - a.total_payouts
  );

  return {
    year: year ? Number(year) : null,
    w2g_threshold: W2G_NET_WIN_THRESHOLD,
    promotion_threshold: minimumReportingAmount(year ? Number(year) : undefined),
    total_buyins: totalBuyins,
    total_payouts: totalPayouts,
    net_win_loss: netWinLoss,
    w2g_count: w2gCount,
    w2g_filed_count: w2gFiledCount,
    w2g_pending_count: w2gPendingCount,
    w2g_total_amount: w2gTotalAmount,
    withholding_total: withholdingTotal,
    total_entries_evaluated: safeEntries.length,
    w2g_events: w2gEvents,
    player_statements: playerStatements,
  };
}

/**
 * @param {{ venue: Record<string, any>, year: number | string | null, tournamentName?: string, summary: Record<string, any> }} params
 */
export function buildTaxPacketCsv({ venue, year, tournamentName, summary }) {
  const rows = [
    ['IRS Form W-2G & Annual Win/Loss Tax Packet'],
    ['Venue Name', venue.name || ''],
    ['Payer EIN', venue.payer_ein || 'Not Configured'],
    ['Payer Address', venue.address || ''],
    ['Tax Year', year || 'All'],
    ...(tournamentName ? [['Tournament Scope', tournamentName]] : []),
    ['W-2G Threshold, Poker Tournaments', `$${W2G_NET_WIN_THRESHOLD.toFixed(2)} Net Win Or More`],
    ['W-2G Threshold, Room Promotions', `$${summary.promotion_threshold.amount.toFixed(2)}${summary.promotion_threshold.confirmed ? '' : ' (Confirm The Inflation-Adjusted Figure)'}`],
    [],
    ['Annual Win/Loss Statement Summary'],
    ['Metric', 'Amount'],
    ['Total Buy-Ins', `$${summary.total_buyins.toFixed(2)}`],
    ['Total Payouts', `$${summary.total_payouts.toFixed(2)}`],
    ['Net Win / Loss', `$${summary.net_win_loss.toFixed(2)}`],
    ['IRS W-2G Reportable Wins Count', summary.w2g_count],
    ['IRS W-2G Generated Count', summary.w2g_filed_count],
    ['IRS W-2G Pending Count', summary.w2g_pending_count],
    ['IRS W-2G Total Reportable Net Winnings', `$${summary.w2g_total_amount.toFixed(2)}`],
    ['Total Federal Backup Withholding', `$${summary.withholding_total.toFixed(2)}`],
    [],
    ['W-2G Review Worksheet (Automatic Flag At $5,000 Net)'],
    [
      'Event Date',
      'Winner Name',
      'Event Type',
      'Tournament',
      'Gross Proceeds',
      'Buy-In / Wager',
      'Box 1 Net Reportable',
      'Box 4 Federal Withheld',
      'W-2G Filing Status',
      'Player Acknowledged',
      'Source',
      'Notes',
    ],
  ];

  for (const evt of summary.w2g_events) {
    rows.push([
      evt.event_date || '',
      evt.player_name || 'Unknown Player',
      evt.event_type || 'tournament_win',
      evt.tournament_name || '',
      `$${evt.gross_amount.toFixed(2)}`,
      `$${evt.buy_in.toFixed(2)}`,
      `$${evt.net_win.toFixed(2)}`,
      `$${evt.withholding_amount.toFixed(2)}`,
      evt.w2g_generated ? 'Generated' : 'Pending',
      evt.player_acknowledged ? 'Yes' : 'No',
      evt.source === 'tournament_entry' ? 'Tournament Payout' : 'Tax Event Ledger',
      evt.notes || '',
    ]);
  }

  rows.push([]);
  rows.push(['Annual Win/Loss Statement By Player']);
  rows.push([
    'Player Name',
    'Entries / Events',
    'Total Buy-Ins',
    'Total Payouts',
    'Net Win / Loss',
    'W-2G Count',
    'W-2G Reportable Total',
    'Federal Withheld',
  ]);

  for (const p of summary.player_statements) {
    rows.push([
      p.player_name || 'Unknown Player',
      p.entries_count,
      `$${p.total_buyins.toFixed(2)}`,
      `$${p.total_payouts.toFixed(2)}`,
      `$${p.net_win_loss.toFixed(2)}`,
      p.w2g_count,
      `$${p.w2g_total_amount.toFixed(2)}`,
      `$${p.withholding_total.toFixed(2)}`,
    ]);
  }

  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Unified export RBAC (exportPermissions.js single source of truth):
    // tax_packet contains full reportable winner PII, gross/net winnings, and
    // withholding totals, so it is restricted to compliance roles (manager/gm/owner/admin).
    if (denyExportPermission(res, staff, 'tax_packet', 'IRS W-2G Tax Packet Export')) return;

    const rawYear = firstQueryParam(req.query.year);
    const tournamentId = firstQueryParam(req.query.tournamentId || req.query.tournament_id);
    const memberId = firstQueryParam(req.query.memberId || req.query.member_id);
    const format = firstQueryParam(req.query.format).toLowerCase() === 'csv' ? 'csv' : 'json';
    const venueId = firstQueryParam(req.query.venue_id || req.query.venueId) || staff.venue_id;

    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Tax Packet Report')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const defaultYear = yearOfKey(businessDateKey(new Date(), timeZone, rolloverHour)) || new Date().getFullYear();
    const parsedYear = rawYear ? parseInt(rawYear, 10) : defaultYear;

    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_YEAR', message: 'Year Must Be A Valid Four-Digit Year' },
      });
    }

    // 1. Load venue info & saved payer details
    const [venueRes, settingsRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip, timezone')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (venueRes.error) {
      console.error('[reports/tax-packet] venue query error:', venueRes.error);
      throw venueRes.error;
    }
    if (settingsRes.error) {
      console.error('[reports/tax-packet] settings query error:', settingsRes.error);
      throw settingsRes.error;
    }
    if (!venueRes.data) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
      });
    }

    const venueRow = venueRes.data;
    const savedTaxConfig = settingsRes.data?.desk_customization?.tax_payer || {};
    const venueInfo = {
      id: venueRow.id,
      name: savedTaxConfig.payer_name || venueRow.name || '',
      address: savedTaxConfig.payer_address || formatVenueAddress(venueRow),
      payer_ein: savedTaxConfig.payer_ein || '',
    };

    // 2. Resolve optional member filter (supports profile UUID or commander_members ID)
    let resolvedMemberName = '';
    if (memberId) {
      const { data: memberRow, error: memberErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, first_name, last_name')
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (memberErr) {
        console.error('[reports/tax-packet] member lookup error:', memberErr);
      } else if (memberRow) {
        resolvedMemberName = [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim();
      }
    }

    // 3. Load scoped tournaments using venue-timezone year boundaries
    const yearStartDate = zonedDayStart(`${parsedYear}-01-01`, timeZone);
    const nextYearStartDate = zonedDayStart(`${parsedYear + 1}-01-01`, timeZone);
    const yearStartIso = yearStartDate.toISOString();
    const nextYearStartIso = nextYearStartDate.toISOString();

    const tourneyRead = readAllPages(() => {
      let q = supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start, actual_start, ended_at, status')
        .eq('venue_id', venueId);
      if (tournamentId) return q.eq('id', tournamentId);
      return q.gte('scheduled_start', yearStartIso).lt('scheduled_start', nextYearStartIso);
    });

    // 4. Load recorded commander_tax_events
    const taxEventsRead = readAllPages(() => {
      let q = supabase
        .from('commander_tax_events')
        .select(`
          id, venue_id, player_id, tournament_id, entry_id, event_type, event_date,
          gross_amount, buy_in, net_amount,
          withholding_required, withholding_amount, withholding_rate,
          w2g_generated, player_acknowledged, acknowledged_at, notes, created_at
        `)
        .eq('venue_id', venueId);
      if (tournamentId) q = q.eq('tournament_id', tournamentId);
      else q = q.gte('event_date', `${parsedYear}-01-01`).lte('event_date', `${parsedYear}-12-31`);
      if (memberId && !resolvedMemberName) q = q.eq('player_id', memberId);
      return q;
    });

    const [tournamentsRes, taxEventsRes] = await Promise.all([
      tourneyRead.then((r) => ({ data: sortRows(r.rows, [['scheduled_start', 'asc'], ['id', 'asc']]), error: null }), (error) => ({ data: null, error })),
      taxEventsRead.then((r) => ({ data: sortRows(r.rows, [['event_date', 'desc'], ['created_at', 'desc']]), error: null }), (error) => ({ data: null, error })),
    ]);

    if (tournamentsRes.error) {
      console.error('[reports/tax-packet] tournaments query error:', tournamentsRes.error);
      throw tournamentsRes.error;
    }
    if (taxEventsRes.error) {
      console.error('[reports/tax-packet] tax events query error:', taxEventsRes.error);
      throw taxEventsRes.error;
    }

    const tournaments = Array.isArray(tournamentsRes.data) ? tournamentsRes.data : [];
    if (tournamentId && tournaments.length === 0) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (tournamentId && tournaments[0] && denyCrossVenue(res, staff, tournaments[0], 'Tournament')) {
      return;
    }

    const tournamentById = new Map(tournaments.map((t) => [String(t.id), t]));
    const tournamentIds = tournaments.map((t) => t.id);

    // 5. Load commander_tournament_entries for scoped tournaments
    /** @type {Array<Record<string, any>>} */
    let entries = [];
    for (const chunk of chunks(tournamentIds)) {
      try {
        const { rows } = await readAllPages(() => {
          let q = supabase
            .from('commander_tournament_entries')
            .select(`
              id, tournament_id, player_id, player_name, status,
              total_invested, rebuy_count, rebuy_fees, addon_taken,
              payout_amount, payout_position, finish_position,
              paid_at, registered_at, created_at
            `)
            .in('tournament_id', chunk)
            .neq('status', 'cancelled');
          if (memberId && !resolvedMemberName) q = q.eq('player_id', memberId);
          return q;
        });
        entries.push(...rows);
      } catch (entriesErr) {
        console.error('[reports/tax-packet] tournament entries query error:', entriesErr);
        throw entriesErr;
      }
    }

    // 6. Enrich player names for tax events from profiles
    const rawTaxEvents = Array.isArray(taxEventsRes.data) ? taxEventsRes.data : [];
    const profileIds = [
      ...new Set(
        [
          ...rawTaxEvents.map((e) => e.player_id),
          ...entries.map((e) => e.player_id),
        ].filter(Boolean)
      ),
    ];
    /** @type {Record<string, string>} */
    const profileMap = {};
    for (const chunk of chunks(profileIds)) {
      // A name lookup that fails fails the packet: a W-2G worksheet with
      // "Unknown Player" where a winner's name belongs is not a packet.
      const { data: profiles, error: profilesErr } = await supabase
        .from('profiles')
        .select('id, display_name, full_name')
        .in('id', chunk);
      if (profilesErr) {
        console.error('[reports/tax-packet] profiles lookup error:', profilesErr);
        throw profilesErr;
      }
      (profiles || []).forEach((p) => {
        profileMap[p.id] = p.full_name || p.display_name || 'Unknown Player';
      });
    }

    let enrichedTaxEvents = rawTaxEvents.map((evt) => ({
      ...evt,
      player_name: profileMap[evt.player_id] || extractNotePlayerName(evt.notes) || 'Unknown Player',
      tournament_name: evt.tournament_id ? (tournamentById.get(String(evt.tournament_id))?.name || '') : '',
    }));

    /** @type {Array<Record<string, any>>} */
    let enrichedEntries = entries.map((en) => {
      const tourney = tournamentById.get(String(en.tournament_id)) || null;
      return {
        ...en,
        player_name: en.player_name || profileMap[en.player_id] || 'Unknown Player',
        tournament_name: tourney?.name || '',
        tournament: tourney,
      };
    });

    // If memberId resolved to a commander_members row name, filter both lists to that member
    if (memberId && resolvedMemberName) {
      const needle = resolvedMemberName.toLowerCase();
      enrichedTaxEvents = enrichedTaxEvents.filter(
        (e) => String(e.player_id || '') === memberId || String(e.player_name || '').toLowerCase() === needle
      );
      enrichedEntries = enrichedEntries.filter(
        (e) => String(e.player_id || '') === memberId || String(e.player_name || '').toLowerCase() === needle
      );
    }

    const summary = buildTaxPacketSummary({
      taxEvents: enrichedTaxEvents,
      entries: enrichedEntries,
      year: parsedYear,
      timeZone,
      rolloverHour,
    });

    const scopedTournamentName = tournamentId ? (tournaments[0]?.name || '') : '';
    const safeSlug = tournamentId
      ? `tournament-${String(tournamentId).replace(/[^a-zA-Z0-9_-]/g, '')}`
      : memberId
        ? `${parsedYear}-member-${String(memberId).replace(/[^a-zA-Z0-9_-]/g, '')}`
        : `${parsedYear}`;

    await logExportAudit(supabase, {
      venueId,
      staff,
      exportType: 'tax_packet',
      format,
      dateFrom: `${parsedYear}-01-01`,
      dateTo: `${parsedYear}-12-31`,
      rowCount: summary.w2g_events.length + summary.player_statements.length,
      action: format === 'csv' ? 'export_tax_packet_csv' : 'export_tax_packet_json',
      targetType: 'tax_packet',
      targetId: safeSlug,
      metadata: {
        year: parsedYear,
        tournament_id: tournamentId || null,
        member_id: memberId || null,
        w2g_count: summary.w2g_count,
      },
      req,
    });

    if (format === 'csv') {
      const csvContent = buildTaxPacketCsv({
        venue: venueInfo,
        year: parsedYear,
        tournamentName: scopedTournamentName,
        summary,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="irs-w2g-tax-packet-${safeSlug}.csv"`);
      return res.status(200).send(csvContent);
    }

    return res.status(200).json({
      success: true,
      data: {
        year: parsedYear,
        venue: venueInfo,
        filters: {
          year: parsedYear,
          tournament_id: tournamentId || null,
          tournament_name: scopedTournamentName || null,
          member_id: memberId || null,
        },
        summary: {
          total_buyins: summary.total_buyins,
          total_payouts: summary.total_payouts,
          net_win_loss: summary.net_win_loss,
          w2g_count: summary.w2g_count,
          w2g_filed_count: summary.w2g_filed_count,
          w2g_pending_count: summary.w2g_pending_count,
          w2g_total_amount: summary.w2g_total_amount,
          withholding_total: summary.withholding_total,
          w2g_threshold: summary.w2g_threshold,
          total_entries_evaluated: summary.total_entries_evaluated,
        },
        w2g_events: summary.w2g_events,
        player_statements: summary.player_statements,
      },
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (/** @type {any} */ _loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] reports/tax-packet:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate Tax Packet' },
      });
    }
  }
}
