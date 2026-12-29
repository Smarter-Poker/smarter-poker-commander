// @ts-check
/**
 * Hendon Mob Tournament Export API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 6
 * GET /api/commander/exports/hendon-mob?tournament_id=xxx - Export tournament for Hendon Mob
 *
 * Hendon Mob format requirements:
 * - CSV or JSON with tournament details header and full finishing order
 * - Uses actual_prizepool (falling back to guaranteed_pool)
 * - Resolves walk-in player_name properly (never outputs 'Unknown' when player_name exists)
 * - No 100-entry truncation
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { withRateLimit } from '../../../src/lib/commander/rateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { csvSafeCell as escapeCSV } from '../../../src/lib/commander/csvSafe';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

/**
 * 2026-12-10 route audit (CMD-J): the download name carried the raw
 * `tournament_id` query value, so a crafted value (quotes, semicolons, line
 * breaks) wrote into the Content-Disposition header. The name is built from
 * the stored row's id, reduced to letters, digits, hyphens and underscores.
 */
export function hendonMobFileName(id, ext) {
  const safeId = String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'tournament';
  return `hendon_mob_${safeId}.${ext === 'json' ? 'json' : 'csv'}`;
}

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/hendon-mob');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Resolve First Name, Last Name, and Display Name for both registered app players
 * and walk-in / card-scanned entries (where `entry.profiles` is null).
 */
export function resolveHendonPlayerNames(entry) {
  const profile = entry?.profiles || null;
  const rawDisplay = (
    profile?.display_name ||
    (profile?.first_name ? [profile.first_name, profile.last_name].filter(Boolean).join(' ') : '') ||
    entry?.player_name ||
    ''
  ).trim();

  const nameParts = rawDisplay ? rawDisplay.split(/\s+/) : [];
  const firstName = (profile?.first_name || '').trim() || nameParts[0] || 'Guest';
  const lastName = (profile?.last_name || '').trim() || nameParts.slice(1).join(' ');
  const displayName = rawDisplay || [firstName, lastName].filter(Boolean).join(' ') || 'Guest';

  return { firstName, lastName, displayName };
}

/**
 * Resolve authoritative prize pool: actual_prizepool first, then sum of payouts, then guaranteed_pool.
 */
export function resolveHendonPrizePool(tournament, entries = []) {
  const actual = Number(tournament?.actual_prizepool) || 0;
  if (actual > 0) return actual;
  const sumPayouts = (entries || []).reduce((sum, e) => sum + (Number(e?.payout_amount) || 0), 0);
  if (sumPayouts > 0) return sumPayouts;
  return Number(tournament?.guaranteed_pool) || 0;
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'hendon_mob', 'Hendon Mob Export')) return;

    const { tournament_id, format = 'csv' } = req.query;
    if (!tournament_id) {
      return res.status(400).json({ success: false, error: 'Tournament ID Required' });
    }

    const sb = getSupabase();

    // Get tournament details
    const { data: tournament, error: tournamentError } = await sb
      .from('commander_tournaments')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state, country, timezone)
      `)
      .eq('id', tournament_id)
      .maybeSingle();

    if (tournamentError || !tournament) {
      return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    }

    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    // Fetch ALL tournament entries in pages (past PostgREST's 1,000-row cap)
    const { rows: allEntries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select(`
          *,
          profiles:player_id (id, display_name, first_name, last_name, city, state, country)
        `)
        .eq('tournament_id', tournament_id),
      { maxRows: 50000 }
    );

    await logExportAudit(sb, {
      venueId: tournament.venue_id,
      staff,
      exportType: 'hendon_mob',
      format: String(format).toLowerCase() === 'json' ? 'json' : 'csv',
      dateFrom: formatDate(tournament.scheduled_start || tournament.actual_start, venueTimeZone(tournament.poker_venues)) || null,
      dateTo: formatDate(tournament.scheduled_start || tournament.actual_start, venueTimeZone(tournament.poker_venues)) || null,
      rowCount: allEntries.length,
      action: 'export_hendon_mob',
      targetType: 'tournament',
      targetId: String(tournament.id || tournament_id),
      req,
    });

    if (String(format).toLowerCase() === 'json') {
      const jsonPayload = buildHendonMobJSON(tournament, allEntries);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${hendonMobFileName(tournament.id, 'json')}"`);
      return res.status(200).json(jsonPayload);
    }

    const csv = buildHendonMobCSV(tournament, allEntries);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${hendonMobFileName(tournament.id, 'csv')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(csv);
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Hendon Mob export error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Build Hendon Mob CSV format
 * Exported so /api/commander/tournaments/:id/export reuses the single source of truth.
 */
export function buildHendonMobCSV(tournament, entries = []) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const lines = [];
  const venue = tournament.poker_venues;
  const prizePool = resolveHendonPrizePool(tournament, safeEntries);

  lines.push('# HENDON MOB TOURNAMENT IMPORT FORMAT');
  lines.push(`# Generated: ${new Date().toISOString()}`);
  lines.push('');

  lines.push('[TOURNAMENT]');
  lines.push(`Name,${escapeCSV(tournament.name)}`);
  lines.push(`Date,${formatDate(tournament.scheduled_start || tournament.actual_start, venueTimeZone(tournament.poker_venues))}`);
  lines.push(`Venue,${escapeCSV(venue?.name || 'Venue')}`);
  lines.push(`City,${escapeCSV(venue?.city || '')}`);
  lines.push(`State,${escapeCSV(venue?.state || '')}`);
  lines.push(`Country,${escapeCSV(venue?.country || 'USA')}`);
  lines.push(`Buy-in,${tournament.buyin_amount || 0}`);
  lines.push(`Fee,${tournament.buyin_fee || 0}`);
  lines.push(`Total Buy-in,${(tournament.buyin_amount || 0) + (tournament.buyin_fee || 0)}`);
  const totalRebuys = safeEntries.reduce((sum, e) => sum + (e.rebuy_count || 0), 0);
  const totalAddons = safeEntries.filter(e => e.addon_taken).length;
  lines.push(`Entries,${tournament.current_entries || safeEntries.length}`);
  lines.push(`Rebuys,${totalRebuys}`);
  lines.push(`Add-ons,${totalAddons}`);
  lines.push(`Prize Pool,${prizePool}`);
  lines.push(`Game Type,${escapeCSV(String(tournament.tournament_type || 'freezeout').toUpperCase())}`);
  lines.push(`Tournament Type,${escapeCSV(tournament.tournament_type || 'freezeout')}`);
  lines.push(`Game Variant,${escapeCSV(String(tournament.settings?.game_variant || tournament.variant || 'nlh').toUpperCase())}`);
  lines.push(`Currency,${escapeCSV(String(tournament.settings?.currency || 'USD').toUpperCase())}`);
  if (tournament.flight_label) {
    lines.push(`Flight,${escapeCSV(tournament.flight_label)}`);
  }
  lines.push('');

  lines.push('[RESULTS]');
  lines.push('Position,First Name,Last Name,Display Name,Prize,Country,City,State,Player ID');

  const sortedEntries = [...safeEntries].sort((a, b) => {
    if (a.finish_position && b.finish_position) {
      return a.finish_position - b.finish_position;
    }
    if (a.finish_position) return -1;
    if (b.finish_position) return 1;
    return 0;
  });

  const resultsEntries = sortedEntries.filter(e => e.finish_position);

  for (const entry of resultsEntries) {
    const profile = entry.profiles;
    const { firstName, lastName, displayName } = resolveHendonPlayerNames(entry);
    const prize = entry.payout_amount || 0;
    const country = profile?.country || 'USA';
    const city = profile?.city || '';
    const state = profile?.state || '';
    const playerId = entry.player_id || '';

    lines.push([
      entry.finish_position,
      escapeCSV(firstName),
      escapeCSV(lastName),
      escapeCSV(displayName),
      prize,
      escapeCSV(country),
      escapeCSV(city),
      escapeCSV(state),
      escapeCSV(playerId),
    ].join(','));
  }

  lines.push('');
  lines.push(`# Total Paid: ${resultsEntries.filter(e => e.payout_amount > 0).length}`);
  lines.push(`# Total Prize Money: ${resultsEntries.reduce((sum, e) => sum + (e.payout_amount || 0), 0)}`);

  return lines.join('\n');
}

/**
 * Build Hendon Mob JSON format
 */
export function buildHendonMobJSON(tournament, entries = []) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const venue = tournament.poker_venues;
  const prizePool = resolveHendonPrizePool(tournament, safeEntries);

  const sortedEntries = [...safeEntries].sort((a, b) => {
    if (a.finish_position && b.finish_position) {
      return a.finish_position - b.finish_position;
    }
    if (a.finish_position) return -1;
    if (b.finish_position) return 1;
    return 0;
  });

  return {
    format: 'hendon_mob_v1',
    generated_at: new Date().toISOString(),
    tournament: {
      name: tournament.name,
      date: formatDate(tournament.scheduled_start || tournament.actual_start, venueTimeZone(tournament.poker_venues)),
      venue: {
        name: venue?.name || 'Venue',
        city: venue?.city || '',
        state: venue?.state || '',
        country: venue?.country || 'USA',
      },
      buy_in: tournament.buyin_amount || 0,
      fee: tournament.buyin_fee || 0,
      total_buy_in: (tournament.buyin_amount || 0) + (tournament.buyin_fee || 0),
      entries: tournament.current_entries || safeEntries.length,
      rebuys: safeEntries.reduce((sum, e) => sum + (e.rebuy_count || 0), 0),
      addons: safeEntries.filter(e => e.addon_taken).length,
      prize_pool: prizePool,
      game_type: (tournament.tournament_type || 'freezeout').toUpperCase(),
      tournament_type: tournament.tournament_type || 'freezeout',
      game_variant: String(tournament.settings?.game_variant || tournament.variant || 'nlh').toUpperCase(),
      currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
      flight_label: tournament.flight_label || null,
      table_max: tournament.settings?.table_max || 9,
    },
    results: sortedEntries
      .filter(e => e.finish_position)
      .map(entry => {
        const profile = entry.profiles;
        const { firstName, lastName, displayName } = resolveHendonPlayerNames(entry);
        return {
          position: entry.finish_position,
          first_name: firstName,
          last_name: lastName,
          display_name: displayName,
          prize: entry.payout_amount || 0,
          country: profile?.country || 'USA',
          city: profile?.city || '',
          state: profile?.state || '',
          player_id: entry.player_id || null,
          smarter_poker_id: entry.player_id || null,
        };
      }),
    summary: {
      total_paid: sortedEntries.filter(e => e.payout_amount > 0).length,
      total_prize_money: sortedEntries.reduce((sum, e) => sum + (e.payout_amount || 0), 0),
    },
  };
}

/** The event's date at the venue, YYYY-MM-DD (not UTC). */
function formatDate(dateStr, timeZone) {
  if (!dateStr) return '';
  return businessDateKey(new Date(dateStr), timeZone) || '';
}

export default withRateLimit(handler, 'export');
