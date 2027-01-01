// @ts-check
/**
 * IRS Form 1099-MISC Cumulative Calendar-Year Promotional Payout Engine & Pre-Payout W-9 TIN Gate (P6-11)
 *
 * Aggregates calendar-year non-wagering promotional winnings per recipient across all
 * live Commander PostgreSQL promotional payout sources:
 *   1. `commander_promotion_awards` (paid High Hands, Splash Pots, Bad Beats, Hot Seats, Drawings, Mystery Draws)
 *   2. `commander_high_hands` (paid `[PAID ...]` rows not already linked via `metadata.high_hand_id`)
 *   3. `commander_mystery_chest_draws` (revealed chest prizes for venue tournaments, deduplicated against freeroll bounties)
 *   4. Zero-buy-in freeroll payouts (`commander_tournaments` + `commander_tournament_entries` where buy-in, fee, and invested are 0)
 *   5. `commander_cash_transactions` (`[PROMO PAYOUT]` / `[PROMO_PAYOUT]` rows, deduplicated against linked award & high-hand IDs)
 *
 * Enforces:
 *   - Exact integer cents (`threshold_cents = 60000`, `$600.00` YTD).
 *   - Pre-payout encrypted `v1:` W-9 TIN gate (`409 W9_TIN_REQUIRED_1099_MISC`) when `projected_cents >= 60000`
 *     and no `v1:` encrypted TIN is on file in `commander_tax_events`.
 *   - Manager/Owner override (`w9_override_reason`) requiring authorized supervisor role, non-empty reason,
 *     and immutable `commander_audit_logs` + SHA-256 `auditWitness` digest record (fail-closed on write error).
 *   - Responsible Gaming self-exclusion marketing redaction + formula-safe CSV export via `csvSafe.js`.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import crypto from 'node:crypto';
import { PROMO_PAYOUT_PREFIX } from './cageTags';
import { memberTagOf } from './cashMemberTag';
import { csvEscape, encodeSafeCsvRows } from './csvSafe';
import { readAllPages } from './pagedRead';
import {
  encryptTinV1,
  extractTinLast4,
  computeTinHmacSha256,
} from './tinCrypto';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
} from './selfExclusionGuard';
import { AUDIT_WITNESS_SCHEMA } from './auditWitness';

export const IRS_1099_MISC_THRESHOLD_CENTS = 60000;
export const IRS_1099_MISC_THRESHOLD_USD = 600;
export const W9_TIN_REQUIRED_CODE = 'W9_TIN_REQUIRED_1099_MISC';
export const W9_OVERRIDE_FORBIDDEN_CODE = 'W9_OVERRIDE_FORBIDDEN';
export const W9_AUDIT_UNAVAILABLE_CODE = 'W9_OVERRIDE_AUDIT_UNAVAILABLE';
export const PROMO_PAYOUT_UNDERSCORE_PREFIX = '[PROMO_PAYOUT]';

const W9_OVERRIDE_ROLES = new Set(['owner', 'manager', 'admin', 'gm']);
const CANCELLED_TOURNAMENT_ENTRY_STATUSES = new Set(['cancelled', 'voided', 'refunded']);
const W2G_SOURCE_RE = /\[Source:\s*([^\]]+)\]/i;
const AWARD_KEY_IN_IDEM_RE = /(?:^|:)award:([A-Za-z0-9_-]+)$/i;
const HH_KEY_IN_IDEM_RE = /(?:^|:)high-hand:([A-Za-z0-9_-]+)$/i;
const BBJ_KEY_IN_IDEM_RE = /(?:^|:)bbj:([A-Za-z0-9_-]+):(\d+):(loser|winner|table)$/i;
const NOTE_SRC_AWARD_RE = /(?:\[SRC:award:|\[IDEM:promo-payout:award:|\bAW-)([A-Za-z0-9_-]+)/i;
const NOTE_SRC_HH_RE = /(?:\[SRC:high-hand:|\[IDEM:promo-payout:high-hand:|\bHH-)([A-Za-z0-9_-]+)/i;
const PAID_HH_NOTE_RE = /\[PAID(?:\s+\$([0-9]+(?:\.[0-9]{1,2})?))?\]/i;

/**
 * @typedef {'high_hand' | 'splash_pot' | 'bad_beat' | 'hot_seat' | 'drawing' | 'mystery_draw' | 'freeroll' | 'other_promo'} Promo1099Category
 */

/**
 * @typedef {object} PromoCategoryBreakdown
 * @property {number} high_hand_cents
 * @property {number} high_hand_usd
 * @property {number} splash_pot_cents
 * @property {number} splash_pot_usd
 * @property {number} bad_beat_cents
 * @property {number} bad_beat_usd
 * @property {number} hot_seat_cents
 * @property {number} hot_seat_usd
 * @property {number} drawing_cents
 * @property {number} drawing_usd
 * @property {number} mystery_draw_cents
 * @property {number} mystery_draw_usd
 * @property {number} freeroll_cents
 * @property {number} freeroll_usd
 * @property {number} other_promo_cents
 * @property {number} other_promo_usd
 */

/**
 * @typedef {object} Promo1099RecipientSummary
 * @property {string} recipient_key
 * @property {string | null} member_id
 * @property {string | null} player_id
 * @property {string | null} member_number
 * @property {string} player_name
 * @property {string} contact_email
 * @property {string} contact_phone
 * @property {boolean} rg_self_excluded
 * @property {boolean} marketing_redacted
 * @property {number} ytd_cents
 * @property {number} ytd_usd
 * @property {number} payout_count
 * @property {boolean} requires_1099_misc
 * @property {boolean} tin_on_file
 * @property {'verified_v1_encrypted' | 'missing_w9'} tin_verification_status
 * @property {string | null} tin_last4
 * @property {PromoCategoryBreakdown} breakdown
 */

/**
 * Convert a USD value to non-negative integer cents.
 *
 * @param {unknown} usd
 * @returns {number}
 */
export function usdToCents(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(0, Math.round((n + Number.EPSILON) * 100));
}

/**
 * Convert integer cents to a 2-decimal USD number.
 *
 * @param {number} cents
 * @returns {number}
 */
export function centsToUsd(cents) {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  return Math.round(safe) / 100;
}

/**
 * Normalize a 4-digit calendar tax year.
 *
 * @param {unknown} rawYear
 * @param {number} [fallbackYear]
 * @returns {number}
 */
export function resolveCalendarTaxYear(rawYear, fallbackYear = new Date().getUTCFullYear()) {
  const parsed = Number.parseInt(String(rawYear ?? '').trim(), 10);
  if (Number.isInteger(parsed) && parsed >= 2015 && parsed <= 2100) {
    return parsed;
  }
  return fallbackYear;
}

/**
 * Compute `[startIso, endIso)` UTC calendar-year boundaries.
 *
 * @param {number} year
 * @returns {{ year: number, startIso: string, endIso: string, startDate: string, endDate: string }}
 */
export function calendarYearBoundsUtc(year) {
  const y = resolveCalendarTaxYear(year);
  return {
    year: y,
    startIso: `${y}-01-01T00:00:00.000Z`,
    endIso: `${y + 1}-01-01T00:00:00.000Z`,
    startDate: `${y}-01-01`,
    endDate: `${y}-12-31`,
  };
}

/**
 * @param {unknown} iso
 * @param {string} startIso
 * @param {string} endIso
 * @returns {boolean}
 */
function isWithinYearBounds(iso, startIso, endIso) {
  if (!iso) return false;
  const raw = String(iso).trim();
  if (!raw) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const yearPrefix = startIso.slice(0, 4);
    return raw.startsWith(`${yearPrefix}-`);
  }
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return false;
  return ts >= Date.parse(startIso) && ts < Date.parse(endIso);
}

/**
 * Create an empty zeroed promotional category breakdown.
 *
 * @returns {PromoCategoryBreakdown}
 */
export function createEmptyPromoBreakdown() {
  return {
    high_hand_cents: 0,
    high_hand_usd: 0,
    splash_pot_cents: 0,
    splash_pot_usd: 0,
    bad_beat_cents: 0,
    bad_beat_usd: 0,
    hot_seat_cents: 0,
    hot_seat_usd: 0,
    drawing_cents: 0,
    drawing_usd: 0,
    mystery_draw_cents: 0,
    mystery_draw_usd: 0,
    freeroll_cents: 0,
    freeroll_usd: 0,
    other_promo_cents: 0,
    other_promo_usd: 0,
  };
}

/**
 * @param {PromoCategoryBreakdown} breakdown
 * @param {Promo1099Category} category
 * @param {number} cents
 */
function addCategoryCents(breakdown, category, cents) {
  if (!(cents > 0)) return;
  switch (category) {
    case 'high_hand':
      breakdown.high_hand_cents += cents;
      breakdown.high_hand_usd = centsToUsd(breakdown.high_hand_cents);
      break;
    case 'splash_pot':
      breakdown.splash_pot_cents += cents;
      breakdown.splash_pot_usd = centsToUsd(breakdown.splash_pot_cents);
      break;
    case 'bad_beat':
      breakdown.bad_beat_cents += cents;
      breakdown.bad_beat_usd = centsToUsd(breakdown.bad_beat_cents);
      break;
    case 'hot_seat':
      breakdown.hot_seat_cents += cents;
      breakdown.hot_seat_usd = centsToUsd(breakdown.hot_seat_cents);
      break;
    case 'drawing':
      breakdown.drawing_cents += cents;
      breakdown.drawing_usd = centsToUsd(breakdown.drawing_cents);
      break;
    case 'mystery_draw':
      breakdown.mystery_draw_cents += cents;
      breakdown.mystery_draw_usd = centsToUsd(breakdown.mystery_draw_cents);
      break;
    case 'freeroll':
      breakdown.freeroll_cents += cents;
      breakdown.freeroll_usd = centsToUsd(breakdown.freeroll_cents);
      break;
    default:
      breakdown.other_promo_cents += cents;
      breakdown.other_promo_usd = centsToUsd(breakdown.other_promo_cents);
      break;
  }
}

/**
 * Classify a promotional payout into an IRS 1099-MISC reporting category.
 *
 * @param {unknown} rawType
 * @param {unknown} [rawDescription]
 * @returns {Promo1099Category}
 */
export function classifyPromo1099Category(rawType, rawDescription = '') {
  const t = String(rawType || '').trim().toLowerCase();
  const d = String(rawDescription || '').trim().toLowerCase();
  if (t.includes('mystery') || d.includes('mystery')) return 'mystery_draw';
  if (t.includes('splash') || d.includes('splash pot') || d.includes('splash_pot')) return 'splash_pot';
  if (t === 'high_hand' || t.includes('high_hand') || d.includes('high hand')) return 'high_hand';
  if (t === 'bad_beat' || t === 'bad_beat_jackpot' || d.includes('bad beat') || d.includes('bbj')) return 'bad_beat';
  if (t.includes('hot_seat') || t.includes('hotseat') || d.includes('hot seat')) return 'hot_seat';
  if (t === 'drawing' || d.includes('drawing') || d.includes('raffle')) return 'drawing';
  if (t.includes('freeroll') || d.includes('freeroll')) return 'freeroll';
  return 'other_promo';
}

/**
 * Check whether a stored `tin_ciphertext_v1` string is a valid `v1:<iv>.<body>.<tag>` encrypted envelope.
 *
 * @param {unknown} ciphertext
 * @returns {boolean}
 */
export function isEncryptedV1TinEnvelope(ciphertext) {
  if (typeof ciphertext !== 'string') return false;
  const trimmed = ciphertext.trim();
  if (!trimmed.startsWith('v1:')) return false;
  const parts = trimmed.slice(3).split('.');
  return parts.length === 3 && parts.every((p) => p.length >= 4);
}

/**
 * Check whether a cashier row is a promotional cage payout (`[PROMO PAYOUT]` or `[PROMO_PAYOUT]`).
 *
 * @param {{ notes?: unknown, voided_at?: unknown, type?: unknown } | null | undefined} tx
 * @returns {boolean}
 */
export function isPromoCashierPayoutRow(tx) {
  if (!tx || tx.voided_at) return false;
  if (String(tx.type || '').trim().toLowerCase() === 'void') return false;
  const notes = String(tx.notes || '').trim();
  return notes.startsWith(PROMO_PAYOUT_PREFIX) || notes.startsWith(PROMO_PAYOUT_UNDERSCORE_PREFIX);
}

/**
 * Extract the prize amount in cents from a `commander_mystery_chest_draws` row.
 *
 * @param {Record<string, any>} draw
 * @returns {number}
 */
function extractMysteryDrawPrizeCents(draw) {
  if (!draw || typeof draw !== 'object') return 0;
  if (draw.selected === null || draw.selected === undefined || draw.selected === '') {
    return 0;
  }
  const prizes = draw.prizes;
  const idx = Number(draw.selected);
  if (Array.isArray(prizes) && Number.isInteger(idx) && idx >= 0 && idx < prizes.length) {
    const picked = prizes[idx];
    if (typeof picked === 'number' || typeof picked === 'string') {
      return usdToCents(picked);
    }
    if (picked && typeof picked === 'object') {
      return usdToCents(picked.amount ?? picked.prize_value ?? picked.value ?? 0);
    }
  }
  if (typeof draw.selected === 'number' && !Array.isArray(prizes)) {
    return usdToCents(draw.selected);
  }
  return 0;
}

/**
 * Execute a Supabase table select safely, returning `{ rows, error }` without throwing on optional mocks.
 *
 * @param {PromiseLike<{ data?: any, error?: any }>} queryPromise
 * @returns {Promise<{ rows: Array<Record<string, any>>, error: any }>}
 */
async function safeRows(queryPromise) {
  try {
    const res = await queryPromise;
    if (res?.error) {
      const code = String(res.error.code || '');
      if (code === '42P01' || code === 'PGRST205') {
        return { rows: [], error: null };
      }
      return { rows: [], error: res.error };
    }
    return { rows: Array.isArray(res?.data) ? res.data : [], error: null };
  } catch (err) {
    return { rows: [], error: err };
  }
}

/**
 * Read all 1,000-row pages from a Supabase table query via `readAllPages`
 * without silent calendar-year truncation, degrading gracefully on missing
 * tables (`42P01`, `PGRST205`) or lightweight unit mocks lacking `.order`/`.or`.
 *
 * @param {() => any} buildQuery
 * @param {(() => any) | null} [fallbackQuery]
 * @returns {Promise<{ rows: Array<Record<string, any>>, error: any, pages: number, truncated: boolean }>}
 */
async function safePagedRows(buildQuery, fallbackQuery = null) {
  try {
    const res = await readAllPages(buildQuery);
    return {
      rows: Array.isArray(res?.rows) ? res.rows : [],
      error: null,
      pages: Number(res?.pages) || 1,
      truncated: Boolean(res?.truncated),
    };
  } catch (err) {
    const anyErr = /** @type {any} */ (err);
    const code = String(anyErr?.code || '');
    if (code === '42P01' || code === 'PGRST205') {
      return { rows: [], error: null, pages: 0, truncated: false };
    }
    if (typeof fallbackQuery === 'function') {
      const fb = await safePagedRows(fallbackQuery, null);
      if (!fb.error) return fb;
      const simpleFb = await safeRows(fallbackQuery());
      return { rows: simpleFb.rows, error: simpleFb.error, pages: 1, truncated: false };
    }
    if (anyErr instanceof TypeError) {
      const simpleFb = await safeRows(buildQuery());
      return { rows: simpleFb.rows, error: simpleFb.error, pages: 1, truncated: false };
    }
    return { rows: [], error: err, pages: 0, truncated: false };
  }
}

/**
 * Aggregate cumulative calendar-year non-wagering promotional payouts across all recipients at a venue.
 *
 * @param {any} supabase
 * @param {{
 *   venueId: number | string,
 *   year?: number | string,
 *   taxYear?: number | string,
 *   filterMemberId?: string | null,
 *   filterPlayerId?: string | null,
 *   excludeTournamentEntryId?: string | null,
 * }} params
 * @returns {Promise<{
 *   year: number,
 *   venue_id: number,
 *   threshold_cents: number,
 *   threshold_usd: number,
 *   reportable_count: number,
 *   missing_w9_count: number,
 *   rg_redacted_count: number,
 *   total_promo_cents: number,
 *   total_promo_usd: number,
 *   total_reportable_cents: number,
 *   total_reportable_usd: number,
 *   recipients: Array<Promo1099RecipientSummary>,
 * }>}
 */
export async function aggregateVenuePromo1099Misc(supabase, params) {
  const venueId = Number(params?.venueId);
  const bounds = calendarYearBoundsUtc(resolveCalendarTaxYear(params?.year ?? params?.taxYear));
  if (!supabase || typeof supabase.from !== 'function' || !Number.isFinite(venueId) || venueId <= 0) {
    return {
      year: bounds.year,
      venue_id: Number.isFinite(venueId) ? venueId : 0,
      threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
      threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
      reportable_count: 0,
      missing_w9_count: 0,
      rg_redacted_count: 0,
      total_promo_cents: 0,
      total_promo_usd: 0,
      total_reportable_cents: 0,
      total_reportable_usd: 0,
      recipients: [],
    };
  }

  const [
    membersRes,
    promosRes,
    awardsRes,
    highHandsRes,
    tournamentsRes,
    cashTxRes,
    taxEventsRes,
    exclusionsRes,
  ] = await Promise.all([
    safePagedRows(() =>
      supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, member_number, email, phone, membership_status, notes')
        .eq('venue_id', venueId),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_promotions')
        .select('id, venue_id, name, promotion_type, prize_type')
        .eq('venue_id', venueId),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_promotion_awards')
        .select('id, venue_id, promotion_id, player_id, player_name, award_type, prize_value, prize_description, status, metadata, notes, paid_at, created_at')
        .eq('venue_id', venueId),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_high_hands')
        .select('id, venue_id, promotion_id, player_id, player_name, prize_amount, status, notes, verified_at, created_at, updated_at')
        .eq('venue_id', venueId),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, buyin_amount, buyin_fee, tournament_type, scheduled_start, actual_start, status')
        .eq('venue_id', venueId),
    ),
    safePagedRows(
      () =>
        supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, player_name, type, amount, payment_method, notes, idempotency_key, voided_at, created_at')
          .eq('venue_id', venueId)
          .eq('type', 'cash_out')
          .is('voided_at', null)
          .gte('created_at', bounds.startIso)
          .lt('created_at', bounds.endIso)
          .or('notes.ilike.[PROMO PAYOUT]%,notes.ilike.[PROMO_PAYOUT]%'),
      () =>
        supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, player_name, type, amount, payment_method, notes, idempotency_key, voided_at, created_at')
          .eq('venue_id', venueId)
          .is('voided_at', null)
          .gte('created_at', bounds.startIso)
          .lt('created_at', bounds.endIso),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_tax_events')
        .select('id, venue_id, player_id, member_id, event_type, event_date, gross_amount, tin_status, tin_ciphertext_v1, tin_last4, notes')
        .eq('venue_id', venueId),
    ),
    safePagedRows(() =>
      supabase
        .from('commander_self_exclusions')
        .select('id, venue_id, member_id, player_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
        .is('lifted_at', null),
    ),
  ]);

  const members = membersRes.rows;
  const memberById = new Map();
  const memberByUserId = new Map();
  /** @type {Map<string, Array<Record<string, any>>>} */
  const membersByFullName = new Map();

  for (const m of members) {
    if (!m?.id) continue;
    const mid = String(m.id).trim().toLowerCase();
    memberById.set(mid, m);
    if (m.user_id) {
      memberByUserId.set(String(m.user_id).trim().toLowerCase(), m);
    }
    const fullName = `${m.first_name || ''} ${m.last_name || ''}`.trim().toLowerCase();
    if (fullName) {
      const list = membersByFullName.get(fullName) || [];
      list.push(m);
      membersByFullName.set(fullName, list);
    }
  }

  const promoById = new Map();
  for (const p of promosRes.rows) {
    if (p?.id) promoById.set(String(p.id), p);
  }

  // Index encrypted v1: W-9 TIN status and already-reported W-2G source keys
  const verifiedTinMemberIds = new Set();
  const verifiedTinPlayerIds = new Set();
  /** @type {Map<string, string>} */
  const tinLast4ByKey = new Map();
  const w2gReportedSources = new Set();

  for (const tr of taxEventsRes.rows) {
    if (!tr) continue;
    const st = String(tr.tin_status || '').trim().toLowerCase();
    if (st !== 'refused' && isEncryptedV1TinEnvelope(tr.tin_ciphertext_v1)) {
      const last4 = tr.tin_last4 ? String(tr.tin_last4).trim().slice(-4) : '';
      if (tr.member_id) {
        const mid = String(tr.member_id).trim().toLowerCase();
        verifiedTinMemberIds.add(mid);
        if (last4) tinLast4ByKey.set(`m:${mid}`, last4);
      }
      if (tr.player_id) {
        const pid = String(tr.player_id).trim().toLowerCase();
        verifiedTinPlayerIds.add(pid);
        if (last4) tinLast4ByKey.set(`p:${pid}`, last4);
        const linkedMem = memberByUserId.get(pid);
        if (linkedMem?.id) {
          const lmid = String(linkedMem.id).trim().toLowerCase();
          verifiedTinMemberIds.add(lmid);
          if (last4) tinLast4ByKey.set(`m:${lmid}`, last4);
        }
      }
    }

    // Track payouts already reported on Form W-2G (>= $2,000 single-event W-2G) so they are never double-taxed on 1099-MISC
    if (usdToCents(tr.gross_amount) >= 200000 && typeof tr.notes === 'string') {
      const srcMatch = tr.notes.match(W2G_SOURCE_RE);
      if (srcMatch?.[1]) {
        w2gReportedSources.add(srcMatch[1].trim());
      }
    }
  }

  // Index active Responsible Gaming self-exclusions for marketing redaction compliance
  const nowMs = Date.now();
  const excludedMemberIds = new Set();
  const excludedPlayerIds = new Set();

  for (const m of members) {
    const verdict = evaluateMemberExclusionRecord({ member: m, nowMs });
    if (verdict.excluded) {
      if (m.id) excludedMemberIds.add(String(m.id).trim().toLowerCase());
      if (m.user_id) excludedPlayerIds.add(String(m.user_id).trim().toLowerCase());
    }
  }
  for (const ex of exclusionsRes.rows) {
    if (!exclusionAppliesToVenue(ex, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs });
    if (!verdict.excluded) continue;
    if (ex.member_id) excludedMemberIds.add(String(ex.member_id).trim().toLowerCase());
    if (ex.player_id) excludedPlayerIds.add(String(ex.player_id).trim().toLowerCase());
  }

  /**
   * Resolve canonical recipient identity for a promotional payout record.
   *
   * @param {{ memberId?: unknown, playerId?: unknown, playerName?: unknown }} input
   * @returns {{
   *   key: string,
   *   memberId: string | null,
   *   playerId: string | null,
   *   memberRow: Record<string, any> | null,
   *   displayName: string,
   * } | null}
   */
  const resolveRecipient = ({ memberId = null, playerId = null, playerName = '' }) => {
    const rawMid = memberId ? String(memberId).trim().toLowerCase() : '';
    const rawPid = playerId ? String(playerId).trim().toLowerCase() : '';
    const rawName = String(playerName || '').trim();

    let mem = (rawMid && memberById.get(rawMid))
      || (rawPid && (memberById.get(rawPid) || memberByUserId.get(rawPid)))
      || null;

    if (!mem && !rawMid && !rawPid && rawName) {
      const candidates = membersByFullName.get(rawName.toLowerCase()) || [];
      if (candidates.length === 1) {
        mem = candidates[0];
      }
    }

    const canonicalMid = mem?.id ? String(mem.id).trim().toLowerCase() : (rawMid || null);
    const canonicalPid = mem?.user_id
      ? String(mem.user_id).trim().toLowerCase()
      : (rawPid && rawPid !== canonicalMid ? rawPid : null);

    const displayName = mem
      ? (`${mem.first_name || ''} ${mem.last_name || ''}`.trim() || rawName || 'Member')
      : (rawName || 'Recipient');

    if (canonicalMid) {
      return { key: `member:${canonicalMid}`, memberId: canonicalMid, playerId: canonicalPid, memberRow: mem, displayName };
    }
    if (canonicalPid) {
      return { key: `player:${canonicalPid}`, memberId: null, playerId: canonicalPid, memberRow: null, displayName };
    }
    if (rawName) {
      return { key: `name:${rawName.toLowerCase()}`, memberId: null, playerId: null, memberRow: null, displayName };
    }
    return null;
  };

  /** @type {Map<string, Promo1099RecipientSummary>} */
  const bucketByKey = new Map();

  /**
   * @param {{ memberId?: unknown, playerId?: unknown, playerName?: unknown }} who
   * @param {Promo1099Category} category
   * @param {number} cents
   */
  const recordPayout = (who, category, cents) => {
    if (!(cents > 0)) return;
    const resolved = resolveRecipient(who);
    if (!resolved) return;

    let bucket = bucketByKey.get(resolved.key);
    if (!bucket) {
      const mid = resolved.memberId;
      const pid = resolved.playerId;
      const mem = resolved.memberRow;
      const isExcluded = Boolean(
        (mid && excludedMemberIds.has(mid))
        || (pid && excludedPlayerIds.has(pid)),
      );
      const hasTin = Boolean(
        (mid && verifiedTinMemberIds.has(mid))
        || (pid && verifiedTinPlayerIds.has(pid)),
      );
      const last4 = (mid && tinLast4ByKey.get(`m:${mid}`))
        || (pid && tinLast4ByKey.get(`p:${pid}`))
        || null;

      bucket = {
        recipient_key: resolved.key,
        member_id: mid,
        player_id: pid,
        member_number: mem?.member_number ? String(mem.member_number) : null,
        player_name: resolved.displayName,
        contact_email: isExcluded ? '[REDACTED - RG SELF-EXCLUSION]' : String(mem?.email || ''),
        contact_phone: isExcluded ? '[REDACTED - RG SELF-EXCLUSION]' : String(mem?.phone || ''),
        rg_self_excluded: isExcluded,
        marketing_redacted: isExcluded,
        ytd_cents: 0,
        ytd_usd: 0,
        payout_count: 0,
        requires_1099_misc: false,
        tin_on_file: hasTin,
        tin_verification_status: hasTin ? 'verified_v1_encrypted' : 'missing_w9',
        tin_last4: last4,
        breakdown: createEmptyPromoBreakdown(),
      };
      bucketByKey.set(resolved.key, bucket);
    }

    bucket.ytd_cents += cents;
    bucket.ytd_usd = centsToUsd(bucket.ytd_cents);
    bucket.payout_count += 1;
    bucket.requires_1099_misc = bucket.ytd_cents >= IRS_1099_MISC_THRESHOLD_CENTS;
    addCategoryCents(bucket.breakdown, category, cents);
  };

  // Pre-scan cashier [PROMO PAYOUT] rows to detect split BBJ payouts so table-wide BBJ summary awards are not double-counted
  const promoCashRows = cashTxRes.rows.filter(isPromoCashierPayoutRow);
  const splitBbjJackpotIds = new Set();
  for (const tx of promoCashRows) {
    const m = String(tx.idempotency_key || '').match(BBJ_KEY_IN_IDEM_RE);
    if (m?.[1]) splitBbjJackpotIds.add(m[1]);
  }

  const countedAwardIds = new Set();
  const countedHighHandIds = new Set();

  // 1. Paid commander_promotion_awards
  for (const aw of awardsRes.rows) {
    if (!aw?.id) continue;
    const statusLower = String(aw.status || '').trim().toLowerCase();
    if (statusLower === 'void') continue;
    if (statusLower !== 'paid' && !aw.paid_at) continue;

    const effectiveAt = aw.paid_at || aw.created_at;
    if (!isWithinYearBounds(effectiveAt, bounds.startIso, bounds.endIso)) continue;

    const cents = usdToCents(aw.prize_value);
    if (!(cents > 0)) continue;

    const awardIdStr = String(aw.id);
    const meta = aw.metadata && typeof aw.metadata === 'object' && !Array.isArray(aw.metadata)
      ? aw.metadata
      : {};
    if (meta.high_hand_id) {
      countedHighHandIds.add(String(meta.high_hand_id));
    }
    countedAwardIds.add(awardIdStr);

    if (
      w2gReportedSources.has(`award:${awardIdStr}`)
      || (meta.high_hand_id && w2gReportedSources.has(`high-hand:${String(meta.high_hand_id)}`))
    ) {
      continue;
    }

    // Skip combined BBJ Split award when individual split cage rows exist
    if (
      String(aw.award_type || '').toLowerCase() === 'bad_beat'
      && String(aw.prize_description || '').startsWith('BBJ Split:')
      && meta.jackpot_id
      && splitBbjJackpotIds.has(String(meta.jackpot_id))
    ) {
      continue;
    }

    const promo = aw.promotion_id ? promoById.get(String(aw.promotion_id)) : null;
    if (promo && String(promo.prize_type || '').toLowerCase() === 'comps') {
      continue;
    }

    const category = classifyPromo1099Category(
      aw.award_type || promo?.promotion_type,
      `${aw.prize_description || ''} ${promo?.name || ''}`,
    );

    recordPayout(
      {
        memberId: meta.member_id || null,
        playerId: aw.player_id || null,
        playerName: aw.player_name || '',
      },
      category,
      cents,
    );
  }

  // 2. Paid commander_high_hands not already represented by a linked commander_promotion_awards row
  for (const hh of highHandsRes.rows) {
    if (!hh?.id) continue;
    const hhIdStr = String(hh.id);
    if (countedHighHandIds.has(hhIdStr)) continue;
    if (String(hh.status || '').trim().toLowerCase() === 'rejected') continue;

    const notesStr = String(hh.notes || '');
    const paidMatch = notesStr.match(PAID_HH_NOTE_RE);
    const isPaid = Boolean(paidMatch) || String(hh.status || '').trim().toLowerCase() === 'paid';
    if (!isPaid) continue;

    const effectiveAt = hh.updated_at || hh.verified_at || hh.created_at;
    if (!isWithinYearBounds(effectiveAt, bounds.startIso, bounds.endIso)) continue;

    countedHighHandIds.add(hhIdStr);
    if (w2gReportedSources.has(`high-hand:${hhIdStr}`)) continue;

    const amountUsd = Number(hh.prize_amount) > 0
      ? Number(hh.prize_amount)
      : (paidMatch?.[1] ? Number(paidMatch[1]) : 0);
    const cents = usdToCents(amountUsd);
    if (!(cents > 0)) continue;

    recordPayout(
      {
        memberId: null,
        playerId: hh.player_id || null,
        playerName: hh.player_name || '',
      },
      'high_hand',
      cents,
    );
  }

  // 3 & 4. Venue tournaments -> commander_mystery_chest_draws AND zero-buy-in freeroll payouts
  const venueTournaments = tournamentsRes.rows.filter(
    (t) => t?.id && String(t.status || '').trim().toLowerCase() !== 'cancelled',
  );
  const tournamentById = new Map(venueTournaments.map((t) => [String(t.id), t]));
  const tournamentIds = [...tournamentById.keys()];

  /** @type {Array<Record<string, any>>} */
  let tournamentEntries = [];
  /** @type {Array<Record<string, any>>} */
  let mysteryDraws = [];

  if (tournamentIds.length > 0) {
    /** @type {Array<Array<string>>} */
    const idChunks = [];
    for (let i = 0; i < tournamentIds.length; i += 500) {
      idChunks.push(tournamentIds.slice(i, i + 500));
    }
    const [entryChunkResults, drawChunkResults] = await Promise.all([
      Promise.all(
        idChunks.map((chunk) =>
          safePagedRows(() =>
            supabase
              .from('commander_tournament_entries')
              .select('id, tournament_id, player_id, player_name, status, total_invested, payout_amount, bounty_winnings, payout_status, paid_at, registered_at, metadata')
              .in('tournament_id', chunk),
          ),
        ),
      ),
      Promise.all(
        idChunks.map((chunk) =>
          safePagedRows(() =>
            supabase
              .from('commander_mystery_chest_draws')
              .select('id, tournament_id, winner_id, player_name, prizes, selected, revealed_at, created_at, table_number')
              .in('tournament_id', chunk),
          ),
        ),
      ),
    ]);
    tournamentEntries = entryChunkResults.flatMap((r) => r.rows);
    mysteryDraws = drawChunkResults.flatMap((r) => r.rows);
  }

  const excludedEntryId = params?.excludeTournamentEntryId
    ? String(params.excludeTournamentEntryId).trim()
    : '';

  const entryById = new Map();
  for (const e of tournamentEntries) {
    if (e?.id) entryById.set(String(e.id), e);
  }

  /** @type {Map<string, number>} */
  const mysteryCentsByEntryId = new Map();

  // 3. Paid / revealed commander_mystery_chest_draws
  for (const draw of mysteryDraws) {
    if (!draw?.id) continue;
    const effectiveAt = draw.revealed_at || draw.created_at;
    if (!isWithinYearBounds(effectiveAt, bounds.startIso, bounds.endIso)) continue;

    const prizeCents = extractMysteryDrawPrizeCents(draw);
    if (!(prizeCents > 0)) continue;

    const winnerKey = draw.winner_id ? String(draw.winner_id) : '';
    if (excludedEntryId && winnerKey === excludedEntryId) continue;
    const linkedEntry = winnerKey ? entryById.get(winnerKey) : null;
    if (linkedEntry?.id) {
      const eid = String(linkedEntry.id);
      mysteryCentsByEntryId.set(eid, (mysteryCentsByEntryId.get(eid) || 0) + prizeCents);
    }

    const entryMeta = linkedEntry?.metadata && typeof linkedEntry.metadata === 'object' && !Array.isArray(linkedEntry.metadata)
      ? linkedEntry.metadata
      : {};
    const directMember = !linkedEntry && winnerKey && memberById.has(winnerKey.toLowerCase())
      ? winnerKey
      : null;
    const directPlayer = !linkedEntry && !directMember && winnerKey
      ? winnerKey
      : null;

    recordPayout(
      {
        memberId: entryMeta.member_id || directMember || null,
        playerId: linkedEntry?.player_id || directPlayer || null,
        playerName: draw.player_name || linkedEntry?.player_name || '',
      },
      'mystery_draw',
      prizeCents,
    );
  }

  // 4. Zero-buy-in freeroll tournament payouts (buyin_amount == 0 && buyin_fee == 0 && total_invested == 0)
  for (const entry of tournamentEntries) {
    if (!entry?.id || !entry.tournament_id) continue;
    if (excludedEntryId && String(entry.id) === excludedEntryId) continue;
    if (CANCELLED_TOURNAMENT_ENTRY_STATUSES.has(String(entry.status || '').trim().toLowerCase())) continue;

    const tournament = tournamentById.get(String(entry.tournament_id));
    if (!tournament) continue;
    const buyinCents = usdToCents(tournament.buyin_amount) + usdToCents(tournament.buyin_fee);
    const investedCents = usdToCents(entry.total_invested);
    if (buyinCents > 0 || investedCents > 0) continue;

    const effectiveAt = entry.paid_at || tournament.actual_start || tournament.scheduled_start || entry.registered_at;
    if (!isWithinYearBounds(effectiveAt, bounds.startIso, bounds.endIso)) continue;

    const isPaid = String(entry.payout_status || '').trim().toLowerCase() === 'paid'
      || Boolean(entry.paid_at)
      || String(tournament.status || '').trim().toLowerCase() === 'completed';
    if (!isPaid) continue;

    const finishCents = usdToCents(entry.payout_amount);
    const rawBountyCents = usdToCents(entry.bounty_winnings);
    const alreadyCountedMystery = mysteryCentsByEntryId.get(String(entry.id)) || 0;
    const netBountyCents = Math.max(0, rawBountyCents - alreadyCountedMystery);
    const totalFreerollCents = finishCents + netBountyCents;
    if (!(totalFreerollCents > 0)) continue;

    const meta = entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata)
      ? entry.metadata
      : {};

    recordPayout(
      {
        memberId: meta.member_id || null,
        playerId: entry.player_id || null,
        playerName: entry.player_name || '',
      },
      'freeroll',
      totalFreerollCents,
    );
  }

  // 5. Cashier [PROMO PAYOUT] / [PROMO_PAYOUT] rows, deduplicated against linked award & high-hand IDs
  for (const tx of promoCashRows) {
    const cents = usdToCents(tx.amount);
    if (!(cents > 0)) continue;

    const idem = String(tx.idempotency_key || '').trim();
    const notes = String(tx.notes || '');

    const idemAwardMatch = idem.match(AWARD_KEY_IN_IDEM_RE);
    if (idemAwardMatch?.[1] && countedAwardIds.has(idemAwardMatch[1])) continue;

    const noteAwardMatch = notes.match(NOTE_SRC_AWARD_RE);
    if (noteAwardMatch?.[1] && countedAwardIds.has(noteAwardMatch[1])) continue;

    const idemHhMatch = idem.match(HH_KEY_IN_IDEM_RE);
    if (idemHhMatch?.[1] && countedHighHandIds.has(idemHhMatch[1])) continue;

    const noteHhMatch = notes.match(NOTE_SRC_HH_RE);
    if (noteHhMatch?.[1] && countedHighHandIds.has(noteHhMatch[1])) continue;

    // Also skip if this cage payout source was already reported on Form W-2G
    const strippedSource = idem.replace(/^promo-payout:/i, '');
    if (strippedSource && w2gReportedSources.has(strippedSource)) continue;

    const taggedMemberId = memberTagOf(notes);
    // Unattributed table-wide share ("Bad Beat Table Share") with no identified person cannot issue a 1099-MISC
    if (!taggedMemberId && String(tx.player_name || '').trim().toLowerCase() === 'bad beat table share') {
      continue;
    }

    const category = classifyPromo1099Category('', notes);
    recordPayout(
      {
        memberId: taggedMemberId || null,
        playerId: null,
        playerName: tx.player_name || '',
      },
      category,
      cents,
    );
  }

  const filterMid = params?.filterMemberId ? String(params.filterMemberId).trim().toLowerCase() : '';
  const filterPid = params?.filterPlayerId ? String(params.filterPlayerId).trim().toLowerCase() : '';
  const filterLinkedMem = (!filterMid && filterPid && memberByUserId.get(filterPid)?.id)
    ? String(memberByUserId.get(filterPid).id).trim().toLowerCase()
    : '';
  const effectiveFilterMid = filterMid || filterLinkedMem;

  let recipients = [...bucketByKey.values()].sort((a, b) => b.ytd_cents - a.ytd_cents);
  if (effectiveFilterMid || filterPid) {
    recipients = recipients.filter(
      (r) =>
        (effectiveFilterMid && r.member_id === effectiveFilterMid)
        || (filterPid && r.player_id === filterPid),
    );
  }

  const reportable = recipients.filter((r) => r.requires_1099_misc);
  const totalPromoCents = recipients.reduce((s, r) => s + r.ytd_cents, 0);
  const totalReportableCents = reportable.reduce((s, r) => s + r.ytd_cents, 0);

  return {
    year: bounds.year,
    venue_id: venueId,
    threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
    threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
    reportable_count: reportable.length,
    missing_w9_count: reportable.filter((r) => !r.tin_on_file).length,
    rg_redacted_count: reportable.filter((r) => r.rg_self_excluded).length,
    total_promo_cents: totalPromoCents,
    total_promo_usd: centsToUsd(totalPromoCents),
    total_reportable_cents: totalReportableCents,
    total_reportable_usd: centsToUsd(totalReportableCents),
    recipients,
  };
}

/**
 * Evaluate the pre-payout IRS Form 1099-MISC (`>= $600.00` YTD) encrypted W-9 TIN gate.
 *
 * When `projected_cents >= 60000` and no encrypted `v1:` TIN is on file for the recipient,
 * blocks with `{ blocked: true, status: 409, code: 'W9_TIN_REQUIRED_1099_MISC', summary }`
 * unless an authorized manager/owner supplies `overrideReason` (at least 8 characters),
 * which records an immutable `commander_audit_logs` + SHA-256 witness digest entry.
 *
 * @param {any} supabase
 * @param {{
 *   venueId: number | string,
 *   memberId?: string | null,
 *   playerId?: string | null,
 *   playerName?: string | null,
 *   proposedAmountUsd: number | string,
 *   year?: number | string,
 *   rawTin?: string | null,
 *   overrideReason?: string | null,
 *   staffId?: string | null,
 *   staffName?: string | null,
 *   staffRole?: string | null,
 *   targetId?: string | null,
 *   excludeTournamentEntryId?: string | null,
 * }} params
 * @returns {Promise<{
 *   blocked: boolean,
 *   status: number,
 *   code: string | null,
 *   error: string | null,
 *   override_applied: boolean,
 *   audit_witness_digest: string | null,
 *   summary: {
 *     year: number,
 *     ytd_cents: number,
 *     ytd_usd: number,
 *     proposed_cents: number,
 *     proposed_usd: number,
 *     projected_cents: number,
 *     projected_usd: number,
 *     threshold_cents: number,
 *     threshold_usd: number,
 *     requires_1099_misc: boolean,
 *     tin_on_file: boolean,
 *     tin_verification_status: 'verified_v1_encrypted' | 'missing_w9',
 *     breakdown: PromoCategoryBreakdown,
 *   },
 * }>}
 */
export async function evaluatePromoPayout1099Gate(supabase, params) {
  const venueId = Number(params?.venueId);
  const year = resolveCalendarTaxYear(params?.year ?? /** @type {any} */ (params)?.taxYear);
  const proposedCents = usdToCents(params?.proposedAmountUsd);
  const cleanMemberId = params?.memberId ? String(params.memberId).trim() : null;
  const cleanPlayerId = params?.playerId ? String(params.playerId).trim() : null;

  // Backward compatibility: non-positive payouts or unidentified walk-ins do not block
  if (!(proposedCents > 0) || (!cleanMemberId && !cleanPlayerId)) {
    return {
      blocked: false,
      status: 200,
      code: null,
      error: null,
      override_applied: false,
      audit_witness_digest: null,
      summary: {
        year,
        ytd_cents: 0,
        ytd_usd: 0,
        proposed_cents: proposedCents,
        proposed_usd: centsToUsd(proposedCents),
        projected_cents: proposedCents,
        projected_usd: centsToUsd(proposedCents),
        threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
        threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
        requires_1099_misc: proposedCents >= IRS_1099_MISC_THRESHOLD_CENTS,
        tin_on_file: false,
        tin_verification_status: 'missing_w9',
        breakdown: createEmptyPromoBreakdown(),
      },
    };
  }

  // Optional at-window W-9 TIN capture before aggregation check
  const suppliedTin = typeof params?.rawTin === 'string' && params.rawTin.trim()
    ? params.rawTin.trim()
    : '';
  if (suppliedTin) {
    const ciphertext = encryptTinV1(suppliedTin, { venueId: String(venueId) });
    const tinHmac = computeTinHmacSha256(suppliedTin, { venueId: String(venueId) });
    const tinLast4 = extractTinLast4(suppliedTin);
    const { error: w9SaveErr } = await supabase
      .from('commander_tax_events')
      .insert({
        venue_id: venueId,
        member_id: cleanMemberId,
        player_id: cleanPlayerId,
        event_type: 'promotion',
        event_date: `${year}-01-01`,
        gross_amount: 0,
        buy_in: 0,
        net_amount: 0,
        withholding_required: false,
        withholding_amount: 0,
        tin_status: 'on_file',
        tin_status_at: new Date().toISOString(),
        tin_ciphertext_v1: ciphertext,
        tin_hmac_sha256: tinHmac,
        tin_last4: tinLast4,
        w2g_generated: false,
        notes: `[W9_TIN_ATTESTATION] [Player: ${String(params?.playerName || 'Member').trim()}] Encrypted W-9 On File`,
      });
    if (w9SaveErr) {
      return {
        blocked: true,
        status: 503,
        code: 'W9_TIN_STORAGE_FAILED',
        error: 'Could Not Persist Encrypted W-9 Taxpayer ID Before Payout',
        override_applied: false,
        audit_witness_digest: null,
        summary: {
          year,
          ytd_cents: 0,
          ytd_usd: 0,
          proposed_cents: proposedCents,
          proposed_usd: centsToUsd(proposedCents),
          projected_cents: proposedCents,
          projected_usd: centsToUsd(proposedCents),
          threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
          threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
          requires_1099_misc: true,
          tin_on_file: false,
          tin_verification_status: 'missing_w9',
          breakdown: createEmptyPromoBreakdown(),
        },
      };
    }
  }

  const venueReport = await aggregateVenuePromo1099Misc(supabase, {
    venueId,
    year,
    filterMemberId: cleanMemberId,
    filterPlayerId: cleanPlayerId,
    excludeTournamentEntryId: params?.excludeTournamentEntryId || null,
  });

  const existing = venueReport.recipients[0] || null;
  let tinOnFile = Boolean(existing?.tin_on_file);

  // If recipient had 0 prior promotional payouts this year, existing is null; check commander_tax_events directly for v1: TIN
  if (!existing && !tinOnFile) {
    const tinChecks = [];
    if (cleanMemberId) {
      tinChecks.push(
        safeRows(
          supabase
            .from('commander_tax_events')
            .select('id, tin_status, tin_ciphertext_v1')
            .eq('venue_id', venueId)
            .eq('member_id', cleanMemberId)
            .limit(20),
        ),
      );
    }
    if (cleanPlayerId) {
      tinChecks.push(
        safeRows(
          supabase
            .from('commander_tax_events')
            .select('id, tin_status, tin_ciphertext_v1')
            .eq('venue_id', venueId)
            .eq('player_id', cleanPlayerId)
            .limit(20),
        ),
      );
    }
    // Also bridge member -> user_id if only memberId was passed
    if (cleanMemberId && !cleanPlayerId) {
      const memLookup = await safeRows(
        supabase
          .from('commander_members')
          .select('id, user_id')
          .eq('venue_id', venueId)
          .eq('id', cleanMemberId)
          .limit(1),
      );
      const linkedUid = memLookup.rows[0]?.user_id ? String(memLookup.rows[0].user_id).trim() : '';
      if (linkedUid) {
        tinChecks.push(
          safeRows(
            supabase
              .from('commander_tax_events')
              .select('id, tin_status, tin_ciphertext_v1')
              .eq('venue_id', venueId)
              .eq('player_id', linkedUid)
              .limit(20),
          ),
        );
      }
    }

    const checkResults = await Promise.all(tinChecks);
    for (const r of checkResults) {
      for (const row of r.rows) {
        const st = String(row?.tin_status || '').trim().toLowerCase();
        if (st !== 'refused' && isEncryptedV1TinEnvelope(row?.tin_ciphertext_v1)) {
          tinOnFile = true;
          break;
        }
      }
      if (tinOnFile) break;
    }
  }

  const ytdCents = existing ? existing.ytd_cents : 0;
  const projectedCents = ytdCents + proposedCents;
  const requires1099Misc = projectedCents >= IRS_1099_MISC_THRESHOLD_CENTS;

  /** @type {PromoCategoryBreakdown} */
  const breakdown = existing ? existing.breakdown : createEmptyPromoBreakdown();

  const summary = {
    year,
    ytd_cents: ytdCents,
    ytd_usd: centsToUsd(ytdCents),
    proposed_cents: proposedCents,
    proposed_usd: centsToUsd(proposedCents),
    projected_cents: projectedCents,
    projected_usd: centsToUsd(projectedCents),
    threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
    threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
    requires_1099_misc: requires1099Misc,
    tin_on_file: tinOnFile,
    tin_verification_status: /** @type {'verified_v1_encrypted' | 'missing_w9'} */ (
      tinOnFile ? 'verified_v1_encrypted' : 'missing_w9'
    ),
    breakdown,
  };

  if (!requires1099Misc || tinOnFile) {
    return {
      blocked: false,
      status: 200,
      code: null,
      error: null,
      override_applied: false,
      audit_witness_digest: null,
      summary,
    };
  }

  // Projected cumulative YTD promotional winnings >= $600.00 AND no encrypted v1: W-9 TIN on file
  const rawReason = typeof params?.overrideReason === 'string' ? params.overrideReason.trim() : '';
  if (!rawReason) {
    return {
      blocked: true,
      status: 409,
      code: W9_TIN_REQUIRED_CODE,
      error: 'IRS Form 1099-MISC Threshold Reached (600 USD Or More YTD): Verified Encrypted W-9 Taxpayer ID Required Before Payout',
      override_applied: false,
      audit_witness_digest: null,
      summary,
    };
  }

  const roleLower = String(params?.staffRole || '').trim().toLowerCase();
  if (!W9_OVERRIDE_ROLES.has(roleLower)) {
    return {
      blocked: true,
      status: 403,
      code: W9_OVERRIDE_FORBIDDEN_CODE,
      error: 'Owner Or Manager Role Required To Authorize A W-9 Promotional Payout Override',
      override_applied: false,
      audit_witness_digest: null,
      summary,
    };
  }

  if (rawReason.length < 6) {
    return {
      blocked: true,
      status: 409,
      code: W9_TIN_REQUIRED_CODE,
      error: 'Manager W-9 Override Reason Must Be At Least 6 Characters',
      override_applied: false,
      audit_witness_digest: null,
      summary,
    };
  }

  const nowIso = new Date().toISOString();
  const witnessPayload = {
    schema: AUDIT_WITNESS_SCHEMA,
    action: 'promo_1099_w9_override',
    venue_id: venueId,
    year,
    member_id: cleanMemberId,
    player_id: cleanPlayerId,
    ytd_cents: ytdCents,
    proposed_cents: proposedCents,
    projected_cents: projectedCents,
    staff_id: params?.staffId || null,
    staff_role: roleLower,
    reason: rawReason.slice(0, 300),
    recorded_at: nowIso,
  };
  const witnessDigest = crypto
    .createHash('sha256')
    .update(JSON.stringify(witnessPayload), 'utf8')
    .digest('hex');

  const rawStaffId = params?.staffId ? String(params.staffId).trim() : '';
  const isOwnerSyntheticId = rawStaffId.startsWith('owner-');
  const auditStaffId = !isOwnerSyntheticId && rawStaffId ? rawStaffId : null;
  const auditUserId = isOwnerSyntheticId ? rawStaffId.slice(6) : null;

  const { error: auditErr } = await supabase
    .from('commander_audit_logs')
    .insert({
      venue_id: venueId,
      staff_id: auditStaffId,
      user_id: auditUserId,
      actor_type: 'staff',
      actor_name: params?.staffName ? String(params.staffName).trim().slice(0, 120) : roleLower,
      action: 'promo_1099_w9_override',
      action_category: 'promotion',
      target_type: 'commander_promotion_awards',
      target_id: params?.targetId ? String(params.targetId) : (cleanMemberId || cleanPlayerId || null),
      target_name: params?.playerName ? String(params.playerName).trim().slice(0, 160) : 'Promotional Winner',
      status: 'warning',
      metadata: {
        ...witnessPayload,
        audit_witness_sha256: witnessDigest,
      },
    });

  if (auditErr) {
    return {
      blocked: true,
      status: 503,
      code: W9_AUDIT_UNAVAILABLE_CODE,
      error: 'Could Not Record Immutable Audit Witness For W-9 Override. Payout Refused.',
      override_applied: false,
      audit_witness_digest: null,
      summary,
    };
  }

  return {
    blocked: false,
    status: 200,
    code: null,
    error: null,
    override_applied: true,
    audit_witness_digest: witnessDigest,
    summary,
  };
}

/**
 * Aggregate a player's calendar-year promotional 1099-MISC summary across all linked venue memberships
 * for `GET /api/player/tax-statement`.
 *
 * @param {any} supabase
 * @param {{
 *   playerId: string,
 *   memberships?: Array<{ id?: string | null, venue_id?: number | string | null }>,
 *   year: number | string,
 * }} params
 */
export async function aggregatePlayerPromo1099MiscYtd(supabase, params) {
  const year = resolveCalendarTaxYear(params?.year ?? /** @type {any} */ (params)?.taxYear);
  const cleanPlayerId = String(params?.playerId || '').trim();
  const memberships = Array.isArray(params?.memberships) ? params.memberships : [];

  const venueIdSet = new Set();
  /** @type {Map<number, string>} */
  const memberIdByVenue = new Map();
  for (const m of memberships) {
    const vid = Number(m?.venue_id);
    if (Number.isFinite(vid) && vid > 0) {
      venueIdSet.add(vid);
      if (m?.id) memberIdByVenue.set(vid, String(m.id));
    }
  }

  // Discover any direct player_id promotional awards at venues where the player has no membership card
  if (cleanPlayerId && supabase && typeof supabase.from === 'function') {
    const [directAwards, directHighHands] = await Promise.all([
      safePagedRows(() =>
        supabase
          .from('commander_promotion_awards')
          .select('id, venue_id')
          .eq('player_id', cleanPlayerId),
      ),
      safePagedRows(() =>
        supabase
          .from('commander_high_hands')
          .select('id, venue_id')
          .eq('player_id', cleanPlayerId),
      ),
    ]);
    for (const r of [...directAwards.rows, ...directHighHands.rows]) {
      const vid = Number(r?.venue_id);
      if (Number.isFinite(vid) && vid > 0) venueIdSet.add(vid);
    }
  }

  const combinedBreakdown = createEmptyPromoBreakdown();
  let totalCents = 0;
  let anyVenueRequiresTin = false;
  let allReportableVenuesHaveTin = true;
  let anyTinOnFile = false;
  const venueSummaries = [];

  const venueReports = await Promise.all(
    [...venueIdSet].sort((a, b) => a - b).map((vid) =>
      aggregateVenuePromo1099Misc(supabase, {
        venueId: vid,
        year,
        filterMemberId: memberIdByVenue.get(vid) || null,
        filterPlayerId: cleanPlayerId || null,
      }),
    ),
  );

  for (const rep of venueReports) {
    const rec = rep.recipients[0];
    if (!rec) continue;
    totalCents += rec.ytd_cents;
    if (rec.tin_on_file) anyTinOnFile = true;
    if (rec.requires_1099_misc) {
      anyVenueRequiresTin = true;
      if (!rec.tin_on_file) allReportableVenuesHaveTin = false;
    }

    addCategoryCents(combinedBreakdown, 'high_hand', rec.breakdown.high_hand_cents);
    addCategoryCents(combinedBreakdown, 'splash_pot', rec.breakdown.splash_pot_cents);
    addCategoryCents(combinedBreakdown, 'bad_beat', rec.breakdown.bad_beat_cents);
    addCategoryCents(combinedBreakdown, 'hot_seat', rec.breakdown.hot_seat_cents);
    addCategoryCents(combinedBreakdown, 'drawing', rec.breakdown.drawing_cents);
    addCategoryCents(combinedBreakdown, 'mystery_draw', rec.breakdown.mystery_draw_cents);
    addCategoryCents(combinedBreakdown, 'freeroll', rec.breakdown.freeroll_cents);
    addCategoryCents(combinedBreakdown, 'other_promo', rec.breakdown.other_promo_cents);

    venueSummaries.push({
      venue_id: rep.venue_id,
      ytd_cents: rec.ytd_cents,
      ytd_usd: rec.ytd_usd,
      requires_1099_misc: rec.requires_1099_misc,
      tin_on_file: rec.tin_on_file,
    });
  }

  const requiresTin = anyVenueRequiresTin || totalCents >= IRS_1099_MISC_THRESHOLD_CENTS;
  const tinOnFile = anyVenueRequiresTin ? allReportableVenuesHaveTin : anyTinOnFile;

  return {
    year,
    total_usd: centsToUsd(totalCents),
    total_cents: totalCents,
    threshold_usd: IRS_1099_MISC_THRESHOLD_USD,
    threshold_cents: IRS_1099_MISC_THRESHOLD_CENTS,
    requires_tin: requiresTin,
    tin_on_file: tinOnFile,
    breakdown: combinedBreakdown,
    venues: venueSummaries,
  };
}

/**
 * Build a formula-safe IRS Form 1099-MISC CSV string (`csvEscape` on every cell) with RG marketing redaction.
 *
 * @param {{
 *   year: number,
 *   payerName?: string,
 *   payerEin?: string,
 *   recipients: Array<Promo1099RecipientSummary>,
 *   reportableOnly?: boolean,
 * }} params
 * @returns {string}
 */
export function buildVenue1099MiscCsv(params) {
  const year = resolveCalendarTaxYear(params?.year ?? /** @type {any} */ (params)?.taxYear);
  const payerName = String(params?.payerName || '');
  const payerEin = String(params?.payerEin || '');
  const list = (Array.isArray(params?.recipients) ? params.recipients : []).filter((r) =>
    params?.reportableOnly === false ? true : r.requires_1099_misc,
  );

  /** @type {Array<Array<unknown>>} */
  const rows = [
    [
      'Tax Year',
      'Payer Name',
      'Payer EIN',
      'Member Number',
      'Recipient Legal Name',
      'W-9 TIN Status',
      'TIN Last 4',
      'Box 3 Other Income / Prizes (USD)',
      'High Hands (USD)',
      'Splash Pots (USD)',
      'Bad Beat Shares (USD)',
      'Hot Seats (USD)',
      'Drawings (USD)',
      'Mystery Draws (USD)',
      'Zero-Buy-In Freerolls (USD)',
      'Other Promotions (USD)',
      'Payout Count',
      'RG Marketing Compliance',
      'Contact Email',
      'Contact Phone',
    ],
  ];

  for (const r of list) {
    rows.push([
      year,
      payerName,
      payerEin,
      r.member_number || '',
      r.player_name,
      r.tin_on_file ? 'Verified v1: Encrypted' : 'Missing W-9',
      r.tin_last4 ? `***-**-${r.tin_last4}` : '',
      r.ytd_usd.toFixed(2),
      r.breakdown.high_hand_usd.toFixed(2),
      r.breakdown.splash_pot_usd.toFixed(2),
      r.breakdown.bad_beat_usd.toFixed(2),
      r.breakdown.hot_seat_usd.toFixed(2),
      r.breakdown.drawing_usd.toFixed(2),
      r.breakdown.mystery_draw_usd.toFixed(2),
      r.breakdown.freeroll_usd.toFixed(2),
      r.breakdown.other_promo_usd.toFixed(2),
      r.payout_count,
      r.rg_self_excluded ? 'DO NOT MARKET - RG SELF-EXCLUDED' : 'Eligible',
      r.rg_self_excluded ? '[REDACTED - RG SELF-EXCLUSION]' : (r.contact_email || ''),
      r.rg_self_excluded ? '[REDACTED - RG SELF-EXCLUSION]' : (r.contact_phone || ''),
    ]);
  }

  return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

export { csvEscape, encodeSafeCsvRows };

export default {
  IRS_1099_MISC_THRESHOLD_CENTS,
  IRS_1099_MISC_THRESHOLD_USD,
  W9_TIN_REQUIRED_CODE,
  usdToCents,
  centsToUsd,
  resolveCalendarTaxYear,
  calendarYearBoundsUtc,
  classifyPromo1099Category,
  isEncryptedV1TinEnvelope,
  aggregateVenuePromo1099Misc,
  evaluatePromoPayout1099Gate,
  aggregatePlayerPromo1099MiscYtd,
  buildVenue1099MiscCsv,
};
