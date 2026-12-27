/**
 * Streaming Index API
 * GET /api/commander/streaming - List streams for a venue
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { deriveStreamOverlayKey } from '../../../src/lib/commander/streamOverlayEmbargo';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to the caller's venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    // 2026-12-10 route audit: the Streaming screen is open to owner, manager,
    // dual rate and floor only; the route answered any staff session.
    if (denyUnlessRole(res, _staff, SUPERVISOR_ROLES, 'Streaming')) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const requestedVenueId = req.query?.venue_id ?? _staff.venue_id;

    if (requestedVenueId === undefined || requestedVenueId === null || requestedVenueId === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' }
      });
    }

    // Fail-closed cross-venue tenant isolation (ST-P0-1)
    if (denyCrossVenue(res, _staff, { venue_id: requestedVenueId }, 'Venue Streams')) return;
    const venueId = _staff.venue_id;

    try {
      // Get all tables and RFID overlay key seed for the verified staff venue
      const [
        { data: tables, error: tablesError },
        { data: venueSettingsRow, error: venueSettingsErr },
      ] = await Promise.all([
        getSupabase()
          .from('commander_tables')
          .select('id, table_number, status, max_seats')
          .eq('venue_id', venueId)
          .order('table_number')
          .limit(100),
        getSupabase()
          .from('commander_venue_settings')
          .select('venue_id, rfid_ingest_key_hash')
          .eq('venue_id', venueId)
          .maybeSingle(),
      ]);

      if (tablesError) throw tablesError;
      if (venueSettingsErr) {
        console.warn('[streaming/index] venue settings RFID key warning:', venueSettingsErr.message || venueSettingsErr);
      }

      const obsOverlayKey = venueSettingsRow?.rfid_ingest_key_hash
        ? deriveStreamOverlayKey(venueSettingsRow.rfid_ingest_key_hash, venueId)
        : null;

      const safeTables = Array.isArray(tables) ? tables : [];
      const tableIds = safeTables.map(t => t.id);

      let streams = [];
      let games = [];
      let seatsByGame = {};
      let tableSeatsByNumber = {};

      // Guard .in() queries when tableIds is empty (ST-P0-5)
      if (tableIds.length > 0) {
        const [streamRes, gamesRes, tableSeatsRes] = await Promise.all([
          getSupabase()
            .from('commander_streams')
            .select('*')
            .eq('venue_id', venueId)
            .in('table_id', tableIds),
          getSupabase()
            .from('commander_games')
            .select('id, table_id, game_type, stakes, current_players')
            .in('table_id', tableIds)
            .in('status', ['waiting', 'running'])
            .limit(100),
          getSupabase()
            .from('commander_table_seats')
            .select('table_number, seat_number, player_name, status')
            .eq('venue_id', venueId)
            .eq('status', 'occupied')
            .limit(300)
        ]);

        if (streamRes.error) throw streamRes.error;
        if (gamesRes.error) throw gamesRes.error;
        if (tableSeatsRes.error) throw tableSeatsRes.error;

        if (Array.isArray(streamRes.data)) {
          streams = streamRes.data;
        }
        if (Array.isArray(gamesRes.data)) {
          games = gamesRes.data;
        }
        if (Array.isArray(tableSeatsRes.data)) {
          for (const seat of tableSeatsRes.data) {
            const key = String(seat.table_number);
            if (!tableSeatsByNumber[key]) tableSeatsByNumber[key] = [];
            tableSeatsByNumber[key].push({
              seat_number: seat.seat_number,
              player_name: seat.player_name || `Seat ${seat.seat_number}`,
              status: seat.status || 'occupied'
            });
          }
        }

        const gameIds = games.map(g => g.id).filter(Boolean);
        if (gameIds.length > 0) {
          const { data: seatRows, error: seatErr } = await getSupabase()
            .from('commander_seats')
            .select('game_id, seat_number, player_name, status')
            .in('game_id', gameIds)
            .eq('status', 'occupied')
            .order('seat_number', { ascending: true })
            .limit(300);

          if (seatErr) throw seatErr;
          if (Array.isArray(seatRows)) {
            for (const seat of seatRows) {
              if (!seatsByGame[seat.game_id]) seatsByGame[seat.game_id] = [];
              seatsByGame[seat.game_id].push({
                seat_number: seat.seat_number,
                player_name: seat.player_name || `Seat ${seat.seat_number}`,
                status: seat.status || 'occupied'
              });
            }
          }
        }
      }

      const gamesByTable = {};
      games.forEach(g => {
        gamesByTable[g.table_id] = g;
      });

      const streamsByTable = {};
      streams.forEach(s => {
        streamsByTable[s.table_id] = s;
      });

      // Build response with all tables and their stream status + seated roster preview
      const result = safeTables.map(table => {
        const stream = streamsByTable[table.id];
        const game = gamesByTable[table.id];
        const rawRoster = (game && seatsByGame[game.id]?.length > 0)
          ? seatsByGame[game.id]
          : (tableSeatsByNumber[String(table.table_number)] || []);
        const seated_players = [...rawRoster].sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));

        return {
          table_id: table.id,
          table_number: table.table_number,
          max_seats: table.max_seats || 9,
          status: stream?.status || 'offline',
          platforms: Array.isArray(stream?.platforms) ? stream.platforms : [],
          delay_minutes: stream?.delay_minutes ?? 15,
          overlay_config: stream?.overlay_config && typeof stream.overlay_config === 'object' ? stream.overlay_config : {},
          started_at: stream?.started_at || null,
          ended_at: stream?.ended_at || null,
          viewer_count: Number(stream?.viewer_count) || 0,
          game_info: game ? `${game.stakes} ${game.game_type?.toUpperCase() || 'NLH'}` : null,
          current_players: game?.current_players ?? seated_players.length,
          obs_overlay_key: obsOverlayKey,
          seated_players
        };
      });

      const recent_broadcasts = result
        .filter(s => s.ended_at && s.started_at)
        .sort((a, b) => new Date(b.ended_at).getTime() - new Date(a.ended_at).getTime())
        .slice(0, 10)
        .map(s => ({
          table_id: s.table_id,
          table_number: s.table_number,
          platforms: s.platforms,
          started_at: s.started_at,
          ended_at: s.ended_at,
          delay_minutes: s.delay_minutes,
          stream_title: s.overlay_config?.streamTitle || null
        }));

      const liveStreams = result.filter(s => s.status === 'live');
      const totalViewers = liveStreams.reduce((sum, s) => sum + (Number(s.viewer_count) || 0), 0);
      const configuredCount = result.filter(s => (s.platforms?.length || 0) > 0 || Boolean(s.overlay_config?.streamTitle)).length;

      return res.status(200).json({
        success: true,
        data: {
          obs_overlay_key: obsOverlayKey,
          streams: result,
          recent_broadcasts,
          summary: {
            total_tables: result.length,
            live_count: liveStreams.length,
            total_viewers: totalViewers,
            configured_count: configuredCount
          }
        }
      });
    } catch (error) {
      console.warn('List streams error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Streams' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
