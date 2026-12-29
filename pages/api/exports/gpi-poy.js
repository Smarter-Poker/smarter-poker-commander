// @ts-check
/**
 * Global Poker Index (GPI) & CardPlayer POY Official Tournament Results Export API (Phase 3 - Item #27)
 * GET /api/commander/exports/gpi-poy?tournament_id=...&format=gpi_csv|cardplayer_csv|json
 *
 * Staff-guarded, venue-scoped, hash-chain audit-logged export producing formula-safe
 * GPI and CardPlayer POY files while automatically redacting Responsible Gaming
 * self-excluded and lawfully erased tombstoned entrants.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { buildGpiAndCardPlayerExport } from '../../../src/lib/commander/seriesOverlayAndGpi';

export { csvSafeCell };

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/gpi-poy');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ALLOWED_FORMATS = new Set(['gpi_csv', 'cardplayer_csv', 'json']);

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
    if (denyExportPermission(res, staff, 'gpi_poy', 'GPI & CardPlayer POY Export')) return;

    const tournamentId = String(req.query?.tournament_id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: 'tournament_id Query Parameter Is Required' });
    }

    const format = String(req.query?.format || 'gpi_csv').trim().toLowerCase();
    if (!ALLOWED_FORMATS.has(format)) {
      return res.status(400).json({
        success: false,
        error: 'format Must Be One Of: gpi_csv, cardplayer_csv, json',
      });
    }

    const sb = getSupabase();
    const { data: tournament, error: tourneyErr } = await sb
      .from('commander_tournaments')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state, country, timezone)
      `)
      .eq('id', tournamentId)
      .maybeSingle();

    if (tourneyErr || !tournament) {
      return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const [
      entriesResult,
      { data: exclusionRows, error: exclErr },
      { data: tombstoneMembers, error: memErr },
    ] = await Promise.all([
      readAllPages(
        () => sb
          .from('commander_tournament_entries')
          .select(`
            *,
            profiles:player_id (id, display_name, first_name, last_name, city, state, country)
          `)
          .eq('tournament_id', tournamentId),
        { maxRows: 50000 },
      ),
      sb
        .from('commander_self_exclusions')
        .select('id, player_id, member_id, expires_at, lifted_at')
        .eq('venue_id', tournament.venue_id)
        .is('lifted_at', null)
        .limit(1000),
      sb
        .from('commander_members')
        .select('id, user_id, membership_status, notes')
        .eq('venue_id', tournament.venue_id)
        .limit(1000),
    ]);

    if (exclErr) console.warn('[exports/gpi-poy] exclusions lookup warning:', exclErr.message || exclErr);
    if (memErr) console.warn('[exports/gpi-poy] members lookup warning:', memErr.message || memErr);

    const nowMs = Date.now();
    const excludedPlayerIds = new Set();
    const excludedMemberIds = new Set();

    for (const ex of Array.isArray(exclusionRows) ? exclusionRows : []) {
      const expMs = ex?.expires_at ? Date.parse(ex.expires_at) : null;
      if (expMs !== null && Number.isFinite(expMs) && expMs <= nowMs) continue;
      if (ex?.player_id) excludedPlayerIds.add(String(ex.player_id));
      if (ex?.member_id) excludedMemberIds.add(String(ex.member_id));
    }

    for (const m of Array.isArray(tombstoneMembers) ? tombstoneMembers : []) {
      const notes = String(m?.notes || '');
      const st = String(m?.membership_status || '').toLowerCase();
      if (
        st === 'self_excluded'
        || notes.includes('[LAWFUL-ERASURE-TOMBSTONE:')
        || notes.includes('[SELF_EXCLUSION:')
      ) {
        if (m?.id) excludedMemberIds.add(String(m.id));
        if (m?.user_id) excludedPlayerIds.add(String(m.user_id));
      }
    }

    const allEntries = Array.isArray(entriesResult?.rows) ? entriesResult.rows : [];
    const built = buildGpiAndCardPlayerExport({
      tournament,
      venue: tournament.poker_venues || null,
      finishedEntries: allEntries,
      excludedPlayerIds,
      excludedMemberIds,
      format,
    });

    const eventDate = tournament.scheduled_start || tournament.actual_start
      ? (businessDateKey(new Date(tournament.scheduled_start || tournament.actual_start), venueTimeZone(tournament.poker_venues)) || null)
      : null;

    await logExportAudit(sb, {
      venueId: tournament.venue_id,
      staff,
      exportType: 'gpi_poy',
      format,
      dateFrom: eventDate,
      dateTo: eventDate,
      rowCount: allEntries.length,
      action: 'export_gpi_poy',
      targetType: 'tournament',
      targetId: String(tournament.id),
      metadata: { redacted_count: built.redacted_count },
      req,
    });

    res.setHeader('Content-Type', built.content_type);
    res.setHeader('Content-Disposition', `attachment; filename="${built.filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (format === 'json') {
      return res.status(200).json(built.payload);
    }
    return res.status(200).send(built.csv);
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/exports/gpi-poy] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
