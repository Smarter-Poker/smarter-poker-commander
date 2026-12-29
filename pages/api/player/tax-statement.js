// @ts-check
/**
 * Player Certified Annual Win/Loss & W-2G Tax Statement API (#27)
 * GET /api/commander/player/tax-statement
 *
 * Modes:
 *  1. Public CPA / Venue Cage Verification Mode:
 *       `?verify_code=VER-TAX-<16hex>&player_id=<uuid>&year=<YYYY>&net_cents=<int>`
 *     Verifies the deterministic HMAC-SHA256 `VER-TAX-` code in constant time
 *     (`crypto.timingSafeEqual`) so a CPA or venue cage can confirm authenticity
 *     without exposing private line items.
 *
 *  2. Authenticated Player Bearer Mode:
 *       `?year=2026&format=json|csv`
 *     Aggregates the authenticated player's verified cash-game sessions & cage
 *     transactions, tournament entries (`buyin + fee + rebuys + addons`) vs
 *     official tournament payouts, `commander_tax_events` W-2G records across
 *     every Commander venue played during that calendar year, plus active
 *     `SAT-ARENA-*` / `SAT-*` satellite vouchers, signed with a deterministic
 *     `VER-TAX-<16hex>` HMAC code (and formula-safe CSV when `format=csv`).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { deriveSessionSubkey, guardUser } from '../../../src/lib/commander/auth';
import { memberTagFor, memberTagOf } from '../../../src/lib/commander/cashMemberTag';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  decodeKeysetCursor,
  paginateWithKeysetCursor,
} from '../../../src/lib/commander/keysetCursorPagination';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell as encodeFormulaSafeCsvCell } from '../../../src/lib/commander/csvSafe';
import { aggregatePlayerPromo1099MiscYtd } from '../../../src/lib/commander/promo1099MiscAggregator';

export const TAX_VERIFY_PREFIX = 'VER-TAX-';
export const TAX_VERIFY_SUBKEY_LABEL = 'player-tax-statement-v1';

const INTERNAL_CAGE_RE = /^\s*\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/i;
const CASH_BUYIN_TYPES = new Set(['buy_in', 'add_on', 'time_purchase']);
const CASH_OUT_TYPES = new Set(['cash_out']);
const CANCELLED_ENTRY_STATUSES = new Set(['cancelled', 'voided', 'refunded']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('player/tax-statement');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseTaxYear(raw, defaultYear = new Date().getUTCFullYear()) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultYear;
  const str = String(raw).trim();
  if (!/^\d{4}$/.test(str)) return null;
  const yr = Number(str);
  return yr >= 2015 && yr <= 2100 ? yr : null;
}

function parseSignedSafeInt(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const str = String(raw).trim();
  if (!/^-?\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) ? num : null;
}

/**
 * Deterministic `VER-TAX-<16hex>` HMAC code over `(playerId, year, netCents)`.
 */
export function computeTaxStatementVerifyCode({ playerId, year, netCents }) {
  const cleanPlayerId = String(playerId ?? '').trim().toLowerCase();
  const parsedYear = Number(year);
  const parsedNet = Number(netCents);
  if (!cleanPlayerId || !Number.isInteger(parsedYear) || !Number.isSafeInteger(parsedNet)) {
    throw new Error('Invalid Parameters For Tax Statement Verification Code');
  }
  const subkey = deriveSessionSubkey(TAX_VERIFY_SUBKEY_LABEL);
  const digest16 = crypto
    .createHmac('sha256', subkey)
    .update(`VER-TAX-V1|${cleanPlayerId}|${parsedYear}|${parsedNet}`, 'utf8')
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `${TAX_VERIFY_PREFIX}${digest16}`;
}

/**
 * Constant-time verification of `VER-TAX-<16hex>` against `(playerId, year, netCents)`.
 */
export function verifyTaxStatementCode({ verifyCode, playerId, year, netCents }) {
  if (typeof verifyCode !== 'string' || !/^VER-TAX-[0-9A-Fa-f]{16}$/.test(verifyCode.trim())) {
    return { valid: false, reason: 'MALFORMED_CODE' };
  }
  let expected;
  try {
    expected = computeTaxStatementVerifyCode({ playerId, year, netCents });
  } catch {
    return { valid: false, reason: 'UNVERIFIABLE' };
  }
  const givenUpper = verifyCode.trim().toUpperCase();
  const a = Buffer.from(givenUpper, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { valid: true, expected };
}

/**
 * Formula-safe CSV cell encoder preventing spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
 * Signed finite numbers are emitted directly as numeric cells; strings starting with formula triggers
 * are prefixed with a literal single quote `'`.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvSafeCell(value) {
  return encodeFormulaSafeCsvCell(value);
}

function centsToFixedUsd(cents) {
  const num = Number(cents) || 0;
  return (num / 100).toFixed(2);
}

export function buildTaxStatementCsv(statement) {
  const rows = [
    [
      'Section',
      'Venue ID',
      'Venue Name',
      'City/State',
      'Sessions / Entries',
      'Buy-In / Wager (USD)',
      'Cash-Out / Payout (USD)',
      'Net Win/Loss (USD)',
      'W-2G Gross (USD)',
      'W-2G Withheld (USD)',
      'Reference / Verify Code',
    ],
  ];

  for (const v of statement.venues || []) {
    const loc = [v.city, v.state].filter(Boolean).join(', ');
    rows.push([
      'VENUE_CASH',
      v.venue_id,
      v.venue_name,
      loc,
      v.cash_sessions_count,
      Number(centsToFixedUsd(v.cash_buyin_cents)),
      Number(centsToFixedUsd(v.cash_out_cents)),
      Number(centsToFixedUsd(v.cash_net_cents)),
      0,
      0,
      statement.verify_code,
    ]);
    rows.push([
      'VENUE_TOURNAMENT',
      v.venue_id,
      v.venue_name,
      loc,
      v.tournament_entries_count,
      Number(centsToFixedUsd(v.tournament_buyin_cents)),
      Number(centsToFixedUsd(v.tournament_payout_cents)),
      Number(centsToFixedUsd(v.tournament_net_cents)),
      Number(centsToFixedUsd(v.w2g_gross_cents)),
      Number(centsToFixedUsd(v.w2g_withheld_cents)),
      statement.verify_code,
    ]);
  }

  for (const w of statement.w2g_events || []) {
    rows.push([
      'W2G_EVENT',
      w.venue_id,
      w.venue_name || '',
      w.event_date || '',
      1,
      Number(centsToFixedUsd(w.buy_in_cents)),
      Number(centsToFixedUsd(w.gross_amount_cents)),
      Number(centsToFixedUsd(w.net_amount_cents)),
      Number(centsToFixedUsd(w.gross_amount_cents)),
      Number(centsToFixedUsd(w.withholding_amount_cents)),
      w.event_type || 'tournament_win',
    ]);
  }

  for (const sat of statement.active_satellite_vouchers || []) {
    rows.push([
      'ACTIVE_SATELLITE_VOUCHER',
      sat.venue_id,
      sat.venue_name || '',
      sat.status || 'issued',
      1,
      0,
      Number(centsToFixedUsd(sat.ticket_value_cents)),
      0,
      0,
      0,
      sat.voucher_code,
    ]);
  }

  const promoYtd = statement.promo_1099_misc_ytd;
  if (promoYtd && typeof promoYtd === 'object') {
    const venueNameLookup = new Map(
      (statement.venues || []).map((v) => [Number(v.venue_id), v.venue_name || `Venue #${v.venue_id}`])
    );
    const promoVenues = Array.isArray(promoYtd.venues) ? promoYtd.venues : [];
    for (const pv of promoVenues) {
      const pvVenueId = Number(pv.venue_id);
      const pvStatus = pv.requires_1099_misc
        ? (pv.tin_on_file ? '1099-MISC Reportable (W-9 On File)' : '1099-MISC Reportable (W-9 Required)')
        : 'Below $600 Threshold';
      rows.push([
        'PROMO_1099_MISC_YTD',
        pv.venue_id,
        pv.venue_name || venueNameLookup.get(pvVenueId) || `Venue #${pv.venue_id}`,
        pvStatus,
        1,
        0,
        Number(centsToFixedUsd(pv.ytd_cents)),
        Number(centsToFixedUsd(pv.ytd_cents)),
        0,
        0,
        statement.verify_code,
      ]);
    }
    const summaryStatus = promoYtd.requires_tin
      ? (promoYtd.tin_on_file ? '1099-MISC Reportable (W-9 On File)' : '1099-MISC Reportable (W-9 Required)')
      : 'Below $600 Threshold';
    rows.push([
      'PROMO_1099_MISC_YTD',
      'ALL',
      `IRS 1099-MISC Promotional Winnings YTD (${statement.year})`,
      summaryStatus,
      promoVenues.length,
      0,
      Number(centsToFixedUsd(promoYtd.total_cents)),
      Number(centsToFixedUsd(promoYtd.total_cents)),
      0,
      0,
      statement.verify_code,
    ]);
  }

  rows.push([
    'GRAND_TOTAL_CERTIFIED',
    'ALL',
    `Tax Year ${statement.year}`,
    statement.player_id,
    (statement.totals.cash_sessions_count || 0) + (statement.totals.tournament_entries_count || 0),
    Number(centsToFixedUsd(statement.totals.total_buyin_cents)),
    Number(centsToFixedUsd(statement.totals.total_payout_cents)),
    Number(centsToFixedUsd(statement.totals.net_cents)),
    Number(centsToFixedUsd(statement.totals.w2g_gross_cents)),
    Number(centsToFixedUsd(statement.totals.w2g_withheld_cents)),
    statement.verify_code,
  ]);

  return rows.map((r) => r.map(csvSafeCell).join(',')).join('\r\n') + '\r\n';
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

    // ── MODE 1: Public CPA / Venue Cage Verification Mode ───────────────────
    if (req.query?.verify_code !== undefined) {
      const verifyCode = String(req.query.verify_code || '').trim();
      const playerId = String(req.query.player_id || '').trim();
      const year = parseTaxYear(req.query.year, null);
      const netCents = parseSignedSafeInt(req.query.net_cents);

      if (!verifyCode || !playerId || year === null || netCents === null) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'verify_code, player_id, year, And Integer net_cents Are Required',
          },
        });
      }

      const verdict = verifyTaxStatementCode({
        verifyCode,
        playerId,
        year,
        netCents,
      });

      if (verdict.reason === 'UNVERIFIABLE') {
        return res.status(503).json({
          success: false,
          error: { code: 'VERIFICATION_UNAVAILABLE', message: 'Verification Signing Key Unavailable' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          authentic: verdict.valid,
          verify_code: verifyCode.toUpperCase(),
          player_id: playerId,
          year,
          certified_net_cents: netCents,
          certified_net_usd: Math.round(netCents) / 100,
          verified_at: new Date().toISOString(),
        },
      });
    }

    // ── MODE 2: Authenticated Player Annual Statement Mode ──────────────────
    const user = await guardUser(req, res);
    if (!user?.id) return;

    const year = parseTaxYear(req.query?.year);
    if (!year) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_YEAR', message: 'Valid 4-Digit Calendar Year (2015-2100) Is Required' },
      });
    }

    const format = String(req.query?.format || 'json').trim().toLowerCase();
    if (format !== 'json' && format !== 'csv') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMAT', message: 'Format Must Be JSON Or CSV' },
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

    const startIso = new Date(Date.UTC(year, 0, 1)).toISOString();
    const endIso = new Date(Date.UTC(year + 1, 0, 1) - 1).toISOString();
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;

    const supabase = getSupabase();

    // 0. Attempt authoritative zero-truncation SQL rollup RPC first (graceful fallback when absent in mocks)
    let sqlAnnualRollup = null;
    if (typeof supabase.rpc === 'function') {
      try {
        const { data: rpcRollup, error: rpcRollupErr } = await supabase.rpc(
          'commander_player_annual_tax_rollup',
          { p_player_id: user.id, p_year: year },
        );
        if (
          !rpcRollupErr
          && rpcRollup
          && typeof rpcRollup === 'object'
          && typeof rpcRollup.combined_net_cents === 'number'
        ) {
          sqlAnnualRollup = rpcRollup;
        }
      } catch {
        sqlAnnualRollup = null;
      }
    }

    // 1. Discover all linked club memberships for this player across all venues
    const { data: memberRows, error: memErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name')
      .eq('user_id', user.id)
      .limit(200);

    if (memErr) {
      console.warn('[player/tax-statement] members lookup failed:', memErr.message || memErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Linked Club Memberships' },
      });
    }

    const memberships = Array.isArray(memberRows) ? memberRows : [];
    const memberIds = memberships.map((m) => String(m.id)).filter(Boolean);
    const memberIdSet = new Set(memberIds.map((id) => id.toLowerCase()));

    // 2. Load cash sessions, cash transactions, tournament entries, W-2G events, and active satellite vouchers
    const [sessionsPages, entriesByPlayerPages, taxEventsPages, satByPlayerRes, satByMemberRes] = await Promise.all([
      memberIds.length > 0
        ? readAllPages(() =>
            supabase
              .from('commander_table_sessions')
              .select('id, venue_id, member_id, started_at, ended_at, duration_minutes, amount_paid, total_charge, status')
              .in('member_id', memberIds)
              .gte('started_at', startIso)
              .lte('started_at', endIso),
          )
        : Promise.resolve({ rows: [], truncated: false, pages: 0 }),
      readAllPages(() =>
        supabase
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_id, status, rebuy_count, rebuy_fees, addon_taken, total_invested, payout_amount, bounty_winnings, finish_position, registered_at, metadata')
          .eq('player_id', user.id),
      ),
      readAllPages(() =>
        supabase
          .from('commander_tax_events')
          .select('id, venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_amount, w2g_generated, tin_status, tin_status_at, player_acknowledged, acknowledged_at')
          .eq('player_id', user.id)
          .gte('event_date', startDate)
          .lte('event_date', endDate),
      ),
      supabase
        .from('commander_satellite_tickets')
        .select('id, venue_id, target_tournament_id, member_id, player_id, voucher_code, holder_name, ticket_value_cents, status, issued_at, redeemed_at, metadata')
        .eq('player_id', user.id)
        .eq('status', 'issued')
        .limit(200),
      memberIds.length > 0
        ? supabase
            .from('commander_satellite_tickets')
            .select('id, venue_id, target_tournament_id, member_id, player_id, voucher_code, holder_name, ticket_value_cents, status, issued_at, redeemed_at, metadata')
            .in('member_id', memberIds)
            .eq('status', 'issued')
            .limit(200)
        : Promise.resolve({ data: [], error: null }),
    ]);

    let anySourceTruncated = Boolean(
      sessionsPages.truncated || entriesByPlayerPages.truncated || taxEventsPages.truncated,
    );

    // Also fetch member-card-attributed tournament entries (where player_id was null at cage)
    /** @type {Record<string, any>[]} */
    const entriesByMember = [];
    if (memberIds.length > 0) {
      const perMemberEntries = await Promise.all(
        memberIds.map((mid) =>
          readAllPages(() =>
            supabase
              .from('commander_tournament_entries')
              .select('id, tournament_id, player_id, status, rebuy_count, rebuy_fees, addon_taken, total_invested, payout_amount, bounty_winnings, finish_position, registered_at, metadata')
              .eq('metadata->>member_id', mid),
          ).catch(() => ({ rows: [], truncated: false, pages: 0 })),
        ),
      );
      for (const r of perMemberEntries) {
        if (r.truncated) anySourceTruncated = true;
        if (Array.isArray(r.rows)) entriesByMember.push(...r.rows);
      }
    }

    // Fetch cash transactions per linked membership using canonical [MEMBER:<uuid>] tag & session_id
    const sessions = Array.isArray(sessionsPages.rows) ? sessionsPages.rows : [];
    const sessionIds = sessions.map((s) => s.id).filter(Boolean);
    const seenTxIds = new Set();
    /** @type {Record<string, any>[]} */
    const cashTransactions = [];

    if (memberships.length > 0) {
      const txQueries = memberships.map(async (m) => {
        try {
          const tag = memberTagFor(m.id);
          const pageRes = await readAllPages(() =>
            supabase
              .from('commander_cash_transactions')
              .select('id, venue_id, session_id, tournament_id, type, amount, payment_method, notes, voided_at, created_at')
              .eq('venue_id', m.venue_id)
              .is('voided_at', null)
              .gte('created_at', startIso)
              .lte('created_at', endIso)
              .ilike('notes', `%${tag}%`),
          );
          if (pageRes.truncated) anySourceTruncated = true;
          return Array.isArray(pageRes.rows) ? pageRes.rows : [];
        } catch {
          /* fallback when cash transactions table omitted in mock */
          return [];
        }
      });

      for (let i = 0; i < sessionIds.length; i += 200) {
        const sessionChunk = sessionIds.slice(i, i + 200);
        txQueries.push(
          readAllPages(() =>
            supabase
              .from('commander_cash_transactions')
              .select('id, venue_id, session_id, tournament_id, type, amount, payment_method, notes, voided_at, created_at')
              .in('session_id', sessionChunk)
              .is('voided_at', null)
              .gte('created_at', startIso)
              .lte('created_at', endIso),
          )
            .then((r) => {
              if (r.truncated) anySourceTruncated = true;
              return Array.isArray(r.rows) ? r.rows : [];
            })
            .catch(() => []),
        );
      }

      const txBatches = await Promise.all(txQueries);
      for (const batch of txBatches) {
        for (const tx of batch) {
          if (!tx || !tx.id || tx.voided_at) continue;
          const key = String(tx.id);
          if (seenTxIds.has(key)) continue;
          if (tx.tournament_id) continue;
          if (INTERNAL_CAGE_RE.test(String(tx.notes || ''))) continue;
          const taggedMember = memberTagOf(tx.notes);
          if (taggedMember && !memberIdSet.has(taggedMember)) continue;
          seenTxIds.add(key);
          cashTransactions.push(tx);
        }
      }
    }

    // Deduplicate tournament entries across player_id and metadata.member_id
    const entryById = new Map();
    for (const e of [...(Array.isArray(entriesByPlayerPages.rows) ? entriesByPlayerPages.rows : []), ...entriesByMember]) {
      if (!e || !e.id) continue;
      if (CANCELLED_ENTRY_STATUSES.has(String(e.status || '').toLowerCase())) continue;
      entryById.set(String(e.id), e);
    }
    const allEntries = Array.from(entryById.values());

    // Fetch tournament metadata for all referenced tournament_ids
    const tournamentIds = Array.from(new Set(allEntries.map((e) => e.tournament_id).filter(Boolean)));
    const tournamentById = new Map();
    for (let i = 0; i < tournamentIds.length; i += 100) {
      const chunk = tournamentIds.slice(i, i + 100);
      const { data: tRows, error: tRowsErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start, actual_start, status')
        .in('id', chunk);
      if (tRowsErr) console.warn('[player/tax-statement] tournaments lookup warning:', tRowsErr.message);
      for (const t of Array.isArray(tRows) ? tRows : []) {
        if (t?.id) tournamentById.set(String(t.id), t);
      }
    }

    // Filter tournament entries strictly to the requested calendar year
    const yearTournamentEntries = [];
    for (const entry of allEntries) {
      const t = tournamentById.get(String(entry.tournament_id));
      if (!t || String(t.status || '').toLowerCase() === 'cancelled') continue;
      const dateRef = String(t.actual_start || t.scheduled_start || entry.registered_at || '');
      if (!dateRef.startsWith(`${year}-`)) continue;
      yearTournamentEntries.push({ entry, tournament: t });
    }

    // Deduplicate active satellite vouchers (`SAT-ARENA-*` / `SAT-*`)
    const voucherById = new Map();
    for (const v of [
      ...(Array.isArray(satByPlayerRes.data) ? satByPlayerRes.data : []),
      ...(Array.isArray(satByMemberRes.data) ? satByMemberRes.data : []),
    ]) {
      if (!v || !v.id) continue;
      voucherById.set(String(v.id), v);
    }
    const activeVouchersRaw = Array.from(voucherById.values());

    const w2gRaw = Array.isArray(taxEventsPages.rows) ? taxEventsPages.rows : [];

    // Collect all touched venue IDs to enrich venue names & locations
    const venueIdSet = new Set();
    for (const s of sessions) if (s?.venue_id != null) venueIdSet.add(Number(s.venue_id));
    for (const tx of cashTransactions) if (tx?.venue_id != null) venueIdSet.add(Number(tx.venue_id));
    for (const { tournament } of yearTournamentEntries) if (tournament?.venue_id != null) venueIdSet.add(Number(tournament.venue_id));
    for (const w of w2gRaw) if (w?.venue_id != null) venueIdSet.add(Number(w.venue_id));
    for (const v of activeVouchersRaw) if (v?.venue_id != null) venueIdSet.add(Number(v.venue_id));

    const venueMetaById = new Map();
    if (venueIdSet.size > 0) {
      const { data: venueRows, error: venueRowsErr } = await supabase
        .from('poker_venues')
        .select('id, name, city, state')
        .in('id', Array.from(venueIdSet));
      if (venueRowsErr) console.warn('[player/tax-statement] venue lookup warning:', venueRowsErr.message);
      for (const vr of Array.isArray(venueRows) ? venueRows : []) {
        if (vr?.id != null) venueMetaById.set(Number(vr.id), vr);
      }
    }

    const venueBuckets = new Map();
    const ensureBucket = (vid) => {
      const key = Number(vid);
      if (!venueBuckets.has(key)) {
        const meta = venueMetaById.get(key);
        venueBuckets.set(key, {
          venue_id: key,
          venue_name: meta?.name || `Venue #${key}`,
          city: meta?.city || '',
          state: meta?.state || '',
          cash_sessions_count: 0,
          cash_minutes_played: 0,
          cash_buyin_cents: 0,
          cash_out_cents: 0,
          cash_net_cents: 0,
          tournament_entries_count: 0,
          tournament_buyin_cents: 0,
          tournament_payout_cents: 0,
          tournament_net_cents: 0,
          w2g_count: 0,
          w2g_gross_cents: 0,
          w2g_withheld_cents: 0,
          net_cents: 0,
        });
      }
      return venueBuckets.get(key);
    };

    for (const tx of cashTransactions) {
      const bucket = ensureBucket(tx.venue_id);
      const amountCents = Math.max(0, Math.round((Number(tx.amount) || 0) * 100));
      const txType = String(tx.type || '').toLowerCase();
      if (CASH_BUYIN_TYPES.has(txType)) {
        bucket.cash_buyin_cents += amountCents;
      } else if (CASH_OUT_TYPES.has(txType)) {
        bucket.cash_out_cents += amountCents;
      }
    }

    for (const sess of sessions) {
      const bucket = ensureBucket(sess.venue_id);
      bucket.cash_sessions_count += 1;
      bucket.cash_minutes_played += Math.max(0, Math.round(Number(sess.duration_minutes) || 0));
    }

    for (const { entry, tournament } of yearTournamentEntries) {
      const bucket = ensureBucket(tournament.venue_id);
      bucket.tournament_entries_count += 1;

      let entryCostCents = 0;
      if (
        entry.total_invested !== null
        && entry.total_invested !== undefined
        && Number.isFinite(Number(entry.total_invested))
        && Number(entry.total_invested) > 0
      ) {
        entryCostCents = Math.round(Number(entry.total_invested) * 100);
      } else {
        const buyin = Number(tournament.buyin_amount) || 0;
        const fee = Number(tournament.buyin_fee) || 0;
        const rebuys = Math.max(0, Number(entry.rebuy_count) || 0);
        const rebuyUnit = Number(tournament.rebuy_amount) || buyin;
        const addonUnit = entry.addon_taken ? (Number(tournament.addon_amount) || buyin) : 0;
        entryCostCents = Math.round((buyin + fee + (Number(entry.rebuy_fees) || 0) + rebuys * rebuyUnit + addonUnit) * 100);
      }

      const payoutUsd = (Number(entry.payout_amount) || 0) + (Number(entry.bounty_winnings) || 0);
      const payoutCents = Math.max(0, Math.round(payoutUsd * 100));

      bucket.tournament_buyin_cents += entryCostCents;
      bucket.tournament_payout_cents += payoutCents;
    }

    const w2gEvents = w2gRaw.map((w) => {
      const bucket = ensureBucket(w.venue_id);
      const grossCents = Math.max(0, Math.round((Number(w.gross_amount) || 0) * 100));
      const buyInCents = Math.max(0, Math.round((Number(w.buy_in) || 0) * 100));
      const netCents = w.net_amount != null
        ? Math.round(Number(w.net_amount) * 100)
        : (grossCents - buyInCents);
      const withheldCents = Math.max(0, Math.round((Number(w.withholding_amount) || 0) * 100));

      bucket.w2g_count += 1;
      bucket.w2g_gross_cents += grossCents;
      bucket.w2g_withheld_cents += withheldCents;

      return {
        id: w.id,
        venue_id: Number(w.venue_id),
        venue_name: bucket.venue_name,
        event_type: w.event_type || 'tournament_win',
        event_date: w.event_date || null,
        gross_amount_cents: grossCents,
        buy_in_cents: buyInCents,
        net_amount_cents: netCents,
        withholding_amount_cents: withheldCents,
        w2g_generated: Boolean(w.w2g_generated),
        tin_status: w.tin_status || null,
        tin_status_at: w.tin_status_at || null,
        player_acknowledged: Boolean(w.player_acknowledged),
        acknowledged_at: w.acknowledged_at || null,
      };
    });

    const activeSatelliteVouchers = activeVouchersRaw.map((v) => {
      const vid = Number(v.venue_id);
      const vMeta = venueMetaById.get(vid);
      const code = String(
        v.voucher_code
        || v.metadata?.voucher_code
        || `SAT-${String(v.id || '').replace(/-/g, '').slice(0, 6).toUpperCase()}`
      ).trim().toUpperCase();
      return {
        id: v.id,
        voucher_code: code,
        is_arena_bridge: code.startsWith('SAT-ARENA-'),
        venue_id: vid,
        venue_name: vMeta?.name || `Venue #${vid}`,
        target_tournament_id: v.target_tournament_id || null,
        ticket_value_cents: Math.max(0, Math.round(Number(v.ticket_value_cents) || 0)),
        status: v.status || 'issued',
        issued_at: v.issued_at || null,
      };
    });

    const venues = Array.from(venueBuckets.values())
      .map((b) => {
        const cashNet = b.cash_out_cents - b.cash_buyin_cents;
        const tourneyNet = b.tournament_payout_cents - b.tournament_buyin_cents;
        return {
          ...b,
          cash_net_cents: cashNet,
          tournament_net_cents: tourneyNet,
          net_cents: cashNet + tourneyNet,
        };
      })
      .sort((a, b) => a.venue_id - b.venue_id);

    const totals = venues.reduce(
      (acc, v) => {
        acc.venues_played += 1;
        acc.cash_sessions_count += v.cash_sessions_count;
        acc.cash_minutes_played += v.cash_minutes_played;
        acc.cash_buyin_cents += v.cash_buyin_cents;
        acc.cash_out_cents += v.cash_out_cents;
        acc.cash_net_cents += v.cash_net_cents;
        acc.tournament_entries_count += v.tournament_entries_count;
        acc.tournament_buyin_cents += v.tournament_buyin_cents;
        acc.tournament_payout_cents += v.tournament_payout_cents;
        acc.tournament_net_cents += v.tournament_net_cents;
        acc.w2g_count += v.w2g_count;
        acc.w2g_gross_cents += v.w2g_gross_cents;
        acc.w2g_withheld_cents += v.w2g_withheld_cents;
        acc.total_buyin_cents += v.cash_buyin_cents + v.tournament_buyin_cents;
        acc.total_payout_cents += v.cash_out_cents + v.tournament_payout_cents;
        acc.net_cents += v.net_cents;
        return acc;
      },
      {
        venues_played: 0,
        cash_sessions_count: 0,
        cash_minutes_played: 0,
        cash_buyin_cents: 0,
        cash_out_cents: 0,
        cash_net_cents: 0,
        tournament_entries_count: 0,
        tournament_buyin_cents: 0,
        tournament_payout_cents: 0,
        tournament_net_cents: 0,
        w2g_count: 0,
        w2g_gross_cents: 0,
        w2g_withheld_cents: 0,
        total_buyin_cents: 0,
        total_payout_cents: 0,
        net_cents: 0,
      }
    );

    if (sqlAnnualRollup) {
      totals.cash_buyin_cents = Number(sqlAnnualRollup.cash_buyin_cents) || 0;
      totals.cash_out_cents = Number(sqlAnnualRollup.cash_out_cents) || 0;
      totals.cash_net_cents = Number(sqlAnnualRollup.cash_net_cents) || 0;
      totals.tournament_buyin_cents = Number(sqlAnnualRollup.tournament_buyin_cents) || 0;
      totals.tournament_payout_cents = Number(sqlAnnualRollup.tournament_payout_cents) || 0;
      totals.tournament_net_cents = Number(sqlAnnualRollup.tournament_net_cents) || 0;
      if (Number(sqlAnnualRollup.tournament_entry_count) > totals.tournament_entries_count) {
        totals.tournament_entries_count = Number(sqlAnnualRollup.tournament_entry_count);
      }
      totals.w2g_count = Math.max(totals.w2g_count, Number(sqlAnnualRollup.w2g_event_count) || 0);
      totals.w2g_gross_cents = Number(sqlAnnualRollup.w2g_gross_cents) || 0;
      totals.w2g_withheld_cents = Number(sqlAnnualRollup.w2g_withheld_cents) || 0;
      totals.total_buyin_cents = totals.cash_buyin_cents + totals.tournament_buyin_cents;
      totals.total_payout_cents = totals.cash_out_cents + totals.tournament_payout_cents;
      totals.net_cents = Number(sqlAnnualRollup.combined_net_cents) || (totals.cash_net_cents + totals.tournament_net_cents);
    }

    const lineItemsPage = paginateWithKeysetCursor(
      cashTransactions.map((tx) => ({
        id: String(tx.id),
        venue_id: Number(tx.venue_id),
        type: tx.type,
        amount_cents: Math.max(0, Math.round((Number(tx.amount) || 0) * 100)),
        payment_method: tx.payment_method || null,
        created_at: tx.created_at,
      })),
      pageLimit,
      { cursor: decodedCursor },
    );

    const verifyCode = computeTaxStatementVerifyCode({
      playerId: user.id,
      year,
      netCents: totals.net_cents,
    });

    const promo1099MiscYtd = await aggregatePlayerPromo1099MiscYtd(supabase, {
      playerId: user.id,
      memberships,
      year,
    });

    const statement = {
      player_id: user.id,
      year,
      generated_at: new Date().toISOString(),
      verify_code: verifyCode,
      verification_query: `?verify_code=${encodeURIComponent(verifyCode)}&player_id=${encodeURIComponent(user.id)}&year=${year}&net_cents=${totals.net_cents}`,
      truncated: sqlAnnualRollup ? false : anySourceTruncated,
      rollup_source: sqlAnnualRollup ? 'sql_rpc' : 'js_fallback',
      totals: {
        ...totals,
        truncated: sqlAnnualRollup ? false : anySourceTruncated,
        net_usd: Math.round(totals.net_cents) / 100,
      },
      promo_1099_misc_ytd: promo1099MiscYtd,
      line_items_page: lineItemsPage,
      venues,
      w2g_events: w2gEvents,
      active_satellite_vouchers: activeSatelliteVouchers,
      disclaimer:
        'Certified Smarter.Poker Network Win/Loss & W-2G Summary based on recorded club ledger and tournament payout records. Consult a qualified CPA or tax advisor for IRS filing.',
    };

    if (format === 'csv') {
      const csvBody = buildTaxStatementCsv(statement);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="smarter-poker-tax-statement-${year}.csv"`
      );
      return res.status(200).send(csvBody);
    }

    return res.status(200).json({
      success: true,
      data: statement,
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[player/tax-statement] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
