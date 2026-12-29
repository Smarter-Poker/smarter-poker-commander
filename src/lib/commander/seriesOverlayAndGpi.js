/**
 * Tournament Series Overlay Risk Simulator & Global Poker Index (GPI) / CardPlayer POY Export (Phase 3 - Item #27)
 *
 * Implements:
 *   1. `simulateSeriesOverlayRisk({ events, historicalTurnoutByBuyinTier, reentryRate })`:
 *      - Per-event breakeven entries `ceil(guaranteeCents / netPoolPerEntryCents)`
 *      - Expected total entries from historical buy-in tier turnout + re-entry rate
 *      - P10 / P50 / P90 overlay exposure in cents (`p10_overlay_cents <= p50_overlay_cents <= p90_overlay_cents`)
 *      - Series-wide expected fee revenue, overlay exposure, and net fee margin
 *   2. `buildGpiAndCardPlayerExport({ tournament, venue, finishedEntries, format })`:
 *      - Produces formula-safe (`escapeCsvCell`) Global Poker Index (GPI) CSV,
 *        CardPlayer POY CSV, and structured JSON result exports
 *      - Strictly redacts self-excluded and lawfully erased tombstoned entrants
 *        (`Anonymous Entrant`, zero PII leaked) while preserving exact finishing
 *        positions and prize pool accounting.
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import { csvSafeCell as escapeCsvCell } from './csvSafe';
import { businessDateKey, venueTimeZone } from './businessDate';

const TOMBSTONE_OR_EXCLUSION_RE = /\[LAWFUL-ERASURE-TOMBSTONE:|\[SELF_EXCLUSION:/i;

function toNonNegInt(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function classifyBuyinTier(buyinCents) {
  if (buyinCents < 20000) return 'low';      // <$200
  if (buyinCents < 60000) return 'mid';      // $200-$599
  if (buyinCents < 150000) return 'high';    // $600-$1,499
  return 'main';                             // $1,500+
}

function resolveHistoricalUniqueTurnout(event, buyinCents, historicalTurnoutByBuyinTier = {}) {
  const explicit = Number(event?.expected_unique_entries ?? event?.historical_unique_entries);
  if (Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const map = historicalTurnoutByBuyinTier && typeof historicalTurnoutByBuyinTier === 'object'
    ? historicalTurnoutByBuyinTier
    : {};

  const dollarKey = String(Math.round(buyinCents / 100));
  if (Number.isFinite(Number(map[dollarKey])) && Number(map[dollarKey]) > 0) {
    return Number(map[dollarKey]);
  }
  if (Number.isFinite(Number(map[String(buyinCents)])) && Number(map[String(buyinCents)]) > 0) {
    return Number(map[String(buyinCents)]);
  }
  const tier = event?.tier || classifyBuyinTier(buyinCents);
  if (Number.isFinite(Number(map[tier])) && Number(map[tier]) > 0) {
    return Number(map[tier]);
  }

  // Conservative equilibrium defaults by buy-in tier
  const defaults = { low: 110, mid: 85, high: 65, main: 140 };
  return defaults[tier] || 80;
}

/**
 * Simulate per-event and series-wide guarantee overlay risk across P10 / P50 / P90 scenarios.
 */
export function simulateSeriesOverlayRisk({
  events = [],
  historicalTurnoutByBuyinTier = {},
  reentryRate = 0.22,
} = {}) {
  const safeEvents = Array.isArray(events) ? events : [];
  const defaultReentry = Math.max(0, Math.min(3.0, Number(reentryRate) || 0));

  const eventReports = [];
  let totalGuaranteeCents = 0;
  let totalExpectedFeeCents = 0;
  let totalP10OverlayCents = 0;
  let totalP50OverlayCents = 0;
  let totalP90OverlayCents = 0;

  for (let i = 0; i < safeEvents.length; i += 1) {
    const ev = safeEvents[i] || {};
    const guaranteeCents = toNonNegInt(
      ev.guarantee_cents ?? (ev.guaranteed_pool != null ? Number(ev.guaranteed_pool) * 100 : 0),
    );
    const netPoolPerEntryCents = toNonNegInt(
      ev.net_pool_per_entry_cents ?? ev.buyin_pool_cents ?? (ev.buyin_amount != null ? Number(ev.buyin_amount) * 100 : 0),
    );
    const feePerEntryCents = toNonNegInt(
      ev.fee_per_entry_cents ?? ev.fee_cents ?? (ev.buyin_fee != null ? Number(ev.buyin_fee) * 100 : 0),
    );

    const eventReentryRate = ev.reentry_rate != null
      ? Math.max(0, Math.min(3.0, Number(ev.reentry_rate) || 0))
      : defaultReentry;

    const breakevenEntries = netPoolPerEntryCents > 0 && guaranteeCents > 0
      ? Math.ceil(guaranteeCents / netPoolPerEntryCents)
      : 0;

    const uniqueTurnout = resolveHistoricalUniqueTurnout(ev, netPoolPerEntryCents, historicalTurnoutByBuyinTier);
    const expectedEntries = Math.max(0, Math.round(uniqueTurnout * (1 + eventReentryRate)));

    // Turnout dispersion: downside P10 turnout = 72% of expected, median P50 = 100%, upside P90 = 128%
    const spreadFactor = Math.max(0.10, Math.min(0.60, Number(ev.turnout_volatility ?? 0.28)));
    const downsideEntries = Math.max(0, Math.floor(expectedEntries * (1 - spreadFactor)));
    const medianEntries = expectedEntries;
    const upsideEntries = Math.max(medianEntries, Math.ceil(expectedEntries * (1 + spreadFactor)));

    // Overlay exposure percentiles (risk convention: P10 best-case/upside turnout <= P50 median <= P90 stress-case/downside turnout)
    const p10OverlayCents = Math.max(0, guaranteeCents - upsideEntries * netPoolPerEntryCents);
    const p50OverlayCents = Math.max(0, guaranteeCents - medianEntries * netPoolPerEntryCents);
    const p90OverlayCents = Math.max(0, guaranteeCents - downsideEntries * netPoolPerEntryCents);

    const expectedFeeRevenueCents = medianEntries * feePerEntryCents;
    const netFeeMarginCents = expectedFeeRevenueCents - p50OverlayCents;
    const stressNetFeeMarginCents = downsideEntries * feePerEntryCents - p90OverlayCents;

    const riskLevel = p50OverlayCents > 0
      ? (netFeeMarginCents < 0 ? 'critical' : 'elevated')
      : (p90OverlayCents > expectedFeeRevenueCents ? 'moderate' : 'low');

    totalGuaranteeCents += guaranteeCents;
    totalExpectedFeeCents += expectedFeeRevenueCents;
    totalP10OverlayCents += p10OverlayCents;
    totalP50OverlayCents += p50OverlayCents;
    totalP90OverlayCents += p90OverlayCents;

    eventReports.push({
      event_index: i + 1,
      event_id: ev.id || `event_${i + 1}`,
      name: String(ev.name || `Event #${i + 1}`).replace(/\u2014/g, '-'),
      guarantee_cents: guaranteeCents,
      net_pool_per_entry_cents: netPoolPerEntryCents,
      fee_per_entry_cents: feePerEntryCents,
      reentry_rate: eventReentryRate,
      breakeven_entries: breakevenEntries,
      expected_entries: expectedEntries,
      turnout_quantiles: {
        downside_p10_entries: downsideEntries,
        median_p50_entries: medianEntries,
        upside_p90_entries: upsideEntries,
      },
      p10_overlay_cents: p10OverlayCents,
      p50_overlay_cents: p50OverlayCents,
      p90_overlay_cents: p90OverlayCents,
      expected_fee_revenue_cents: expectedFeeRevenueCents,
      net_fee_margin_cents: netFeeMarginCents,
      stress_net_fee_margin_cents: stressNetFeeMarginCents,
      risk_level: riskLevel,
    });
  }

  return {
    event_count: eventReports.length,
    reentry_rate_default: defaultReentry,
    events: eventReports,
    series_totals: {
      total_guarantee_cents: totalGuaranteeCents,
      expected_fee_revenue_cents: totalExpectedFeeCents,
      p10_overlay_cents: totalP10OverlayCents,
      p50_overlay_cents: totalP50OverlayCents,
      p90_overlay_cents: totalP90OverlayCents,
      net_fee_margin_cents: totalExpectedFeeCents - totalP50OverlayCents,
      stress_net_fee_margin_cents: eventReports.reduce((s, e) => s + e.stress_net_fee_margin_cents, 0),
    },
  };
}

function shouldRedactFinishedEntrant(entry, excludedPlayerIds, excludedMemberIds) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.is_self_excluded === true || entry.is_tombstoned === true) return true;
  if (entry.opt_out_public_results === true || entry.metadata?.gpi_opt_out === true) return true;

  const pid = entry.player_id ? String(entry.player_id) : '';
  const mid = (entry.member_id || entry.metadata?.member_id)
    ? String(entry.member_id || entry.metadata?.member_id)
    : '';
  if (pid && excludedPlayerIds.has(pid)) return true;
  if (mid && excludedMemberIds.has(mid)) return true;

  const notes = `${entry.notes || ''} ${entry.member_notes || ''} ${entry.profiles?.notes || ''}`;
  if (TOMBSTONE_OR_EXCLUSION_RE.test(notes)) return true;

  const memStatus = String(entry.membership_status || '').toLowerCase();
  if (memStatus === 'self_excluded') return true;

  const display = String(entry?.profiles?.display_name || entry?.player_name || '').trim();
  if (/^deleted\s+member/i.test(display) || /^erased\s+patron/i.test(display)) return true;

  return false;
}

function resolveEntrantNames(entry) {
  const profile = entry?.profiles || null;
  const rawDisplay = String(
    profile?.display_name
    || (profile?.first_name ? [profile.first_name, profile.last_name].filter(Boolean).join(' ') : '')
    || entry?.player_name
    || 'Guest',
  )
    .replace(/\u2014/g, '-')
    .trim();

  const parts = rawDisplay ? rawDisplay.split(/\s+/) : [];
  const firstName = String(profile?.first_name || parts[0] || 'Guest').replace(/\u2014/g, '-').trim();
  const lastName = String(profile?.last_name || parts.slice(1).join(' ') || '').replace(/\u2014/g, '-').trim();
  const displayName = rawDisplay || [firstName, lastName].filter(Boolean).join(' ') || 'Guest';

  return { firstName, lastName, displayName };
}

export function gpiExportFileName(tournamentId, format = 'gpi_csv') {
  const safeId = String(tournamentId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'tournament';
  const norm = String(format || 'gpi_csv').toLowerCase();
  if (norm === 'json') return `gpi_cardplayer_${safeId}.json`;
  if (norm === 'cardplayer_csv') return `cardplayer_poy_${safeId}.csv`;
  return `gpi_results_${safeId}.csv`;
}

/**
 * Build formula-safe Global Poker Index (GPI) & CardPlayer POY CSV/JSON export
 * with mandatory Responsible Gaming self-exclusion & GDPR tombstone redaction.
 */
export function buildGpiAndCardPlayerExport({
  tournament = {},
  venue = null,
  finishedEntries = [],
  excludedPlayerIds = new Set(),
  excludedMemberIds = new Set(),
  format = 'gpi_csv',
} = {}) {
  const resolvedVenue = venue || tournament?.poker_venues || {};
  const tz = venueTimeZone(resolvedVenue);
  const rawDate = tournament?.scheduled_start || tournament?.actual_start || null;
  const eventDate = rawDate ? (businessDateKey(new Date(rawDate), tz) || '') : '';
  const eventName = String(tournament?.name || 'Tournament').replace(/\u2014/g, '-').trim();
  const venueName = String(resolvedVenue?.name || 'Club Commander').replace(/\u2014/g, '-').trim();
  const venueCity = String(resolvedVenue?.city || '').replace(/\u2014/g, '-').trim();
  const venueState = String(resolvedVenue?.state || '').replace(/\u2014/g, '-').trim();
  const venueCountry = String(resolvedVenue?.country || 'USA').replace(/\u2014/g, '-').trim();

  const playerSet = excludedPlayerIds instanceof Set
    ? excludedPlayerIds
    : new Set(Array.isArray(excludedPlayerIds) ? excludedPlayerIds.map(String) : []);
  const memberSet = excludedMemberIds instanceof Set
    ? excludedMemberIds
    : new Set(Array.isArray(excludedMemberIds) ? excludedMemberIds.map(String) : []);

  const safeEntries = (Array.isArray(finishedEntries) ? finishedEntries : [])
    .filter((e) => e && Number(e.finish_position) > 0 && String(e.status || '').toLowerCase() !== 'cancelled')
    .sort((a, b) => Number(a.finish_position) - Number(b.finish_position));

  const buyinUsd = Number(tournament?.buyin_amount) || 0;
  const feeUsd = Number(tournament?.buyin_fee) || 0;
  const totalEntries = Number(tournament?.current_entries) || safeEntries.length;
  const sumPayouts = safeEntries.reduce((s, e) => s + (Number(e.payout_amount) || 0), 0);
  const prizePoolUsd = Number(tournament?.actual_prizepool) > 0
    ? Number(tournament.actual_prizepool)
    : Math.max(sumPayouts, Number(tournament?.guaranteed_pool) || 0);

  let redactedCount = 0;
  const results = safeEntries.map((entry) => {
    const redacted = shouldRedactFinishedEntrant(entry, playerSet, memberSet);
    if (redacted) redactedCount += 1;

    const names = redacted
      ? { firstName: 'Anonymous', lastName: 'Entrant', displayName: 'Anonymous Entrant' }
      : resolveEntrantNames(entry);

    const profile = entry?.profiles || {};
    const payoutUsd = Math.round(((Number(entry.payout_amount) || 0) + Number.EPSILON) * 100) / 100;

    return {
      finish_position: Math.trunc(Number(entry.finish_position)),
      first_name: names.firstName,
      last_name: names.lastName,
      display_name: names.displayName,
      payout_usd: payoutUsd,
      city: redacted ? '' : String(profile.city || '').replace(/\u2014/g, '-'),
      state: redacted ? '' : String(profile.state || '').replace(/\u2014/g, '-'),
      country: redacted ? '' : String(profile.country || 'USA').replace(/\u2014/g, '-'),
      player_ref: redacted ? '' : String(entry.player_id || ''),
      poy_eligible: !redacted && totalEntries >= 20 && buyinUsd >= 100,
      redacted,
    };
  });

  const normalizedFormat = String(format || 'gpi_csv').trim().toLowerCase();

  if (normalizedFormat === 'json') {
    return {
      format: 'gpi_cardplayer_v1',
      content_type: 'application/json; charset=utf-8',
      filename: gpiExportFileName(tournament?.id, 'json'),
      redacted_count: redactedCount,
      payload: {
        schema: 'commander.gpi_cardplayer_export.v1',
        generated_at: new Date().toISOString(),
        redacted_count: redactedCount,
        tournament: {
          id: tournament?.id || null,
          name: eventName,
          event_date: eventDate,
          buyin_usd: buyinUsd,
          fee_usd: feeUsd,
          total_entries: totalEntries,
          prize_pool_usd: prizePoolUsd,
          game_variant: String(tournament?.settings?.game_variant || tournament?.variant || 'NLH').toUpperCase(),
          venue: {
            name: venueName,
            city: venueCity,
            state: venueState,
            country: venueCountry,
          },
        },
        results,
      },
    };
  }

  if (normalizedFormat === 'cardplayer_csv') {
    const header = [
      'Tournament_Name',
      'Venue',
      'Location',
      'Event_Date',
      'Buy_In_USD',
      'Entries',
      'Prize_Pool_USD',
      'Place',
      'Player_Name',
      'Winnings_USD',
      'POY_Eligible',
    ];
    const location = [venueCity, venueState, venueCountry].filter(Boolean).join(', ');
    const lines = [header.join(',')];
    for (const r of results) {
      lines.push([
        escapeCsvCell(eventName),
        escapeCsvCell(venueName),
        escapeCsvCell(location),
        escapeCsvCell(eventDate),
        escapeCsvCell(buyinUsd.toFixed(2)),
        escapeCsvCell(totalEntries),
        escapeCsvCell(prizePoolUsd.toFixed(2)),
        escapeCsvCell(r.finish_position),
        escapeCsvCell(r.display_name),
        escapeCsvCell(r.payout_usd.toFixed(2)),
        escapeCsvCell(r.poy_eligible ? 'YES' : 'NO'),
      ].join(','));
    }
    return {
      format: 'cardplayer_csv',
      content_type: 'text/csv; charset=utf-8',
      filename: gpiExportFileName(tournament?.id, 'cardplayer_csv'),
      redacted_count: redactedCount,
      csv: `${lines.join('\n')}\n`,
    };
  }

  // Default: Global Poker Index (GPI) CSV
  const header = [
    'Event_ID',
    'Event_Name',
    'Venue_Name',
    'City',
    'State',
    'Country',
    'Start_Date',
    'Buy_In_USD',
    'Fee_USD',
    'Total_Entries',
    'Prize_Pool_USD',
    'Finish_Position',
    'Player_First_Name',
    'Player_Last_Name',
    'Player_Display_Name',
    'Player_Country',
    'Payout_USD',
    'GPI_Player_Ref',
  ];
  const lines = [header.join(',')];
  for (const r of results) {
    lines.push([
      escapeCsvCell(tournament?.id || ''),
      escapeCsvCell(eventName),
      escapeCsvCell(venueName),
      escapeCsvCell(venueCity),
      escapeCsvCell(venueState),
      escapeCsvCell(venueCountry),
      escapeCsvCell(eventDate),
      escapeCsvCell(buyinUsd.toFixed(2)),
      escapeCsvCell(feeUsd.toFixed(2)),
      escapeCsvCell(totalEntries),
      escapeCsvCell(prizePoolUsd.toFixed(2)),
      escapeCsvCell(r.finish_position),
      escapeCsvCell(r.first_name),
      escapeCsvCell(r.last_name),
      escapeCsvCell(r.display_name),
      escapeCsvCell(r.country),
      escapeCsvCell(r.payout_usd.toFixed(2)),
      escapeCsvCell(r.player_ref),
    ].join(','));
  }

  return {
    format: 'gpi_csv',
    content_type: 'text/csv; charset=utf-8',
    filename: gpiExportFileName(tournament?.id, 'gpi_csv'),
    redacted_count: redactedCount,
    csv: `${lines.join('\n')}\n`,
  };
}

export default {
  simulateSeriesOverlayRisk,
  gpiExportFileName,
  buildGpiAndCardPlayerExport,
};
