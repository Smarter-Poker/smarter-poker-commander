/**
 * Season Console and League Builder display helpers (2026-12-13).
 *
 * Pure functions the leagues staff screens share, kept out of the React files
 * so each rule has one copy and a unit test (tests/unit/leaguesUiHardening.test.js).
 */
import { parseLeagueConfig, sanitizeScoringSystemInput } from './leagueConfig';
import { prizePlaceTitle } from './leaderboardPrizes';

/** Dollars: whole amounts with no decimals, anything with cents always shows two ($12.50, never $12.5). */
export function formatMoney(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  const whole = Number.isInteger(v);
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** 1st 2nd 3rd 4th ... 11th 12th 13th ... 21st 22nd 23rd ... 101st 111th. */
export function ordinal(n) {
  const num = Math.trunc(Number(n));
  if (!Number.isFinite(num) || num <= 0) return '';
  const rem100 = num % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${num}th`;
  const rem10 = num % 10;
  if (rem10 === 1) return `${num}st`;
  if (rem10 === 2) return `${num}nd`;
  if (rem10 === 3) return `${num}rd`;
  return `${num}th`;
}

/** Sum of a payout ladder's percentages, rounded to hundredths. */
export function payoutPctTotal(rows) {
  const total = (Array.isArray(rows) ? rows : []).reduce((s, r) => s + (Number(r?.pct) || 0), 0);
  return Math.round(total * 100) / 100;
}

/** The blocking error for a ladder that pays out more than the pool, or null. */
export function payoutLadderError(rows) {
  const total = payoutPctTotal(rows);
  if (total > 100) return `Payouts Total ${total}%. Lower Them To 100% Or Less To Save`;
  return null;
}

/** Keys that belong to the running season, written by the Season Console, never by the builder. */
export const SEASON_OWNED_KEYS = Object.freeze(['player_aliases', 'cancelled_weeks', 'moved_out', 'rules_locked']);

/**
 * What the builder should send for scoring_system on an edit.
 *
 * The server (pages/api/leagues/[id]/index.js) asks a manager PIN for a
 * rules-locked league whenever sanitize(stored) differs from
 * sanitize({ ...incoming, player_aliases, rules_locked } from stored). The
 * builder used to send scoring_system on EVERY save, built from the copy of
 * the league it opened with; after a console action changed a season-owned key
 * (a cancelled week, a moved player) a name-only edit compared unequal and
 * was refused, and would have reverted that key. Now season-owned keys come
 * from the stored league, `changed` uses the server's comparison, and an
 * unchanged formula is not sent at all.
 */
export function rulesEditPayload(storedScoring, formConfig) {
  const stored = parseLeagueConfig(storedScoring);
  const { is_legacy: _l, legacy_mode: _m, ...clean } = formConfig || {};
  const merged = { ...clean };
  for (const k of SEASON_OWNED_KEYS) merged[k] = stored[k];
  const incoming = sanitizeScoringSystemInput(merged);
  const changed = JSON.stringify(sanitizeScoringSystemInput(storedScoring)) !== JSON.stringify(incoming);
  return { changed, scoring_system: merged };
}

/** The Season Console's dues receipt as a cashier receipt (receiptTemplates.buildCashierReceiptHtml). */
export function duesReceiptPayload(receipt, venueName) {
  const r = receipt || {};
  const at = r.at ? new Date(r.at) : null;
  return {
    venueName: venueName || 'Club Commander',
    title: 'League Dues Receipt',
    subtitle: `${r.league || 'League'}${r.season ? ` (${r.season})` : ''}`,
    lines: [
      { label: 'Player', value: r.player_name || 'Player' },
      { label: 'Amount', value: `$${(Number(r.amount) || 0).toFixed(2)}` },
      { label: 'Paid By', value: String(r.payment_method || 'cash').toUpperCase() },
      { label: 'Cashier', value: r.staff || '' },
      { label: 'Date', value: at && !Number.isNaN(at.getTime()) ? at.toLocaleString() : '' },
      { label: 'Ref', value: String(r.transaction_id || '').slice(0, 8).toUpperCase() },
    ],
    total: `Paid $${(Number(r.amount) || 0).toFixed(2)}`,
    footer: ['Season League Dues', 'Smarter.Poker Club Commander'],
  };
}

/**
 * Championship Final picker: this room's upcoming events (scheduled or open
 * for registration) starting from earlier today, soonest first.
 * GET /api/commander/tournaments maps status=upcoming to both statuses and
 * treats a non-date from_date as an instant.
 */
export function championshipEventsUrl(venueId, now = new Date()) {
  const from = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
  return `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&status=upcoming&from_date=${encodeURIComponent(from)}&sort=asc&limit=200`;
}

/**
 * TV leaderboard money for one league, from its standings response: the
 * FUNDED pool (summary.prize_pool, what was actually collected) and the
 * server's payout ladder, falling back to the league's target only when the
 * response carries no summary. The TV used to show league.prize_pool, the
 * target, so a half-funded season advertised money it did not have.
 */
export function leagueTvFunding(data, league) {
  const summaryPool = data?.summary && data.summary.prize_pool !== undefined && data.summary.prize_pool !== null
    ? Number(data.summary.prize_pool)
    : NaN;
  const pool = Number.isFinite(summaryPool) ? summaryPool : (Number(league?.prize_pool) || 0);
  const ladder = Array.isArray(data?.payout_ladder) && data.payout_ladder.length > 0
    ? data.payout_ladder.map((r, i) => {
      const place = Number(r.place) || i + 1;
      return { place, label: prizePlaceTitle(place), amount: Number(r.amount) || 0, text: '' };
    })
    : null;
  return { pool: pool > 0 ? pool : null, ladder };
}

/** Per-league standings poll for the TV: sync=0 so a 30-second poll never re-scores the season. */
export function leagueTvStandingsUrl(leagueId, venueId) {
  return `/api/commander/leagues/${leagueId}/standings?venue_id=${venueId}&sync=0`;
}

const STATUS_LABELS = { active: 'Active', upcoming: 'Upcoming', completed: 'Completed' };

/** Leagues page empty-state line for a status filter, Title Case whatever the filter id. */
export function noLeaguesFoundText(filter) {
  const id = String(filter || '');
  const label = STATUS_LABELS[id] || id.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  return `No ${label} Leagues Found.`;
}
