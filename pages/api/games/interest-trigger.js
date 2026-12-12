/**
 * Player-Driven Interest Lists ("Request a Game" Crowd-Trigger) API
 * GET  /api/commander/games/interest-trigger  - Evaluates waiting/interest lists & ready-to-launch flags
 * POST /api/commander/games/interest-trigger  - Launches requested game + notifies players via WebPush & Social
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { sendWebPushToVenue } from '../../../src/lib/commander/webPushSender';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  DEFAULT_INTEREST_THRESHOLD,
  evaluateInterestTriggers,
  normalizeGameType,
  normalizeStakes,
} from '../../../src/lib/commander/interestTrigger';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/interest-trigger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const threshold = Math.max(
        2,
        Math.min(10, Number(req.query?.threshold) || DEFAULT_INTEREST_THRESHOLD)
      );

      const [waitlistRes, gamesRes, tablesRes] = await Promise.all([
        supabase
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, signup_method, checked_in_at, created_at')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called'])
          .limit(300),
        supabase
          .from('commander_games')
          .select('id, game_type, stakes, status')
          .eq('venue_id', venueId)
          .in('status', ['running', 'waiting'])
          .limit(100),
        supabase
          .from('commander_tables')
          .select('id, table_number, table_name, status, table_purpose, max_seats')
          .eq('venue_id', venueId)
          .eq('status', 'available')
          .order('table_number', { ascending: true })
          .limit(50),
      ]);

      if (waitlistRes.error) {
        console.error('[games/interest-trigger] Waitlist query error:', waitlistRes.error.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Interest Lists' },
        });
      }
      if (gamesRes.error) console.warn('[games/interest-trigger] Active games warning:', gamesRes.error.message);
      if (tablesRes.error) console.warn('[games/interest-trigger] Idle tables warning:', tablesRes.error.message);

      const groups = evaluateInterestTriggers(waitlistRes.data || [], {
        activeGames: gamesRes.data || [],
        threshold,
      });

      const idleTables = (tablesRes.data || []).filter(
        (t) => String(t.table_purpose || 'cash').toLowerCase() !== 'tournament'
      );

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          threshold,
          ready_count: groups.filter((g) => g.ready_to_launch).length,
          groups,
          idle_tables: idleTables,
        },
      });
    }

    // POST — launch the requested interest-list game and notify players
    // 2026-12-10 route audit (CMD-F): this stopped at a staff session, while
    // opening, changing and closing a game need a supervisor role
    // (POST /api/games, PATCH and DELETE /api/games/[id]). Launching
    // from the interest list opens a game, calls the list and pushes to
    // players; its one sender is Open Game.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Launching A Game')) { timer.flush(); return; }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const gameType = normalizeGameType(body.game_type);
    const stakes = normalizeStakes(body.stakes);
    const maxPlayers = Math.max(2, Math.min(10, Number(body.max_players) || 9));
    const minBuyin = Math.max(0, Number(body.min_buyin) || 100);
    const maxBuyin = Math.max(minBuyin, Number(body.max_buyin) || 1000);

    // Resolve target table (explicit table_id or first available cash table)
    let tableRow = null;
    if (body.table_id) {
      const { data: explicitTable, error: tErr } = await supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, status')
        .eq('id', body.table_id)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (tErr) {
        console.error('[games/interest-trigger] Explicit table lookup error:', tErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Target Table' },
        });
      }
      tableRow = explicitTable;
    } else {
      const { data: availTables, error: availErr } = await supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, status, table_purpose')
        .eq('venue_id', venueId)
        .eq('status', 'available')
        .order('table_number', { ascending: true })
        .limit(20);
      if (availErr) {
        console.error('[games/interest-trigger] Available table lookup error:', availErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Find Available Table' },
        });
      }
      tableRow = (availTables || []).find(
        (t) => String(t.table_purpose || 'cash').toLowerCase() !== 'tournament'
      );
    }

    if (!tableRow) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'NO_AVAILABLE_TABLE', message: 'No Available Cash Table To Launch Game' },
      });
    }
    if (tableRow.status === 'in_use') {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'TABLE_BUSY', message: `Table ${tableRow.table_number} Is Already In Use` },
      });
    }

    const nowIso = new Date().toISOString();
    const { data: createdGame, error: gameErr } = await supabase
      .from('commander_games')
      .insert({
        venue_id: venueId,
        table_id: tableRow.id,
        game_type: gameType.toLowerCase(),
        stakes,
        max_players: maxPlayers,
        min_buyin: minBuyin,
        max_buyin: maxBuyin,
        current_players: 0,
        status: 'running',
        started_at: nowIso,
      })
      .select('id, venue_id, table_id, game_type, stakes, max_players, status')
      .maybeSingle();

    if (gameErr || !createdGame) {
      console.error('[games/interest-trigger] Create game error:', gameErr?.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Running Game' },
      });
    }

    const { error: tblUpdErr } = await supabase
      .from('commander_tables')
      .update({
        status: 'in_use',
        game_type: gameType.toLowerCase(),
        stakes,
      })
      .eq('id', tableRow.id)
      .eq('venue_id', venueId);

    if (tblUpdErr) {
      console.error('[games/interest-trigger] Table update error (rolling back):', tblUpdErr.message);
      const { error: rbErr } = await supabase
        .from('commander_games')
        .delete()
        .eq('id', createdGame.id)
        .eq('venue_id', venueId);
      if (rbErr) console.error('[games/interest-trigger] Rollback error:', rbErr.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Reserve Table For Launched Game' },
      });
    }

    // Call up to maxPlayers matching interest-list entries
    const { data: waitingRows, error: waitErr } = await supabase
      .from('commander_waitlist')
      .select('id, player_id, player_name, game_type, stakes, call_count')
      .eq('venue_id', venueId)
      .eq('status', 'waiting')
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(100);

    if (waitErr) {
      console.warn('[games/interest-trigger] Waiting players lookup warning:', waitErr.message);
    }

    const stakesKey = stakes.replace(/\$/g, '').toLowerCase();
    const matched = (waitingRows || [])
      .filter(
        (w) =>
          normalizeGameType(w.game_type) === gameType &&
          String(w.stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase() === stakesKey
      )
      .slice(0, maxPlayers);

    const calledIds = matched.map((w) => w.id);
    if (calledIds.length > 0) {
      const { error: callUpdErr } = await supabase
        .from('commander_waitlist')
        .update({
          status: 'called',
          last_called_at: nowIso,
          game_id: createdGame.id,
        })
        .in('id', calledIds)
        .eq('venue_id', venueId);
      if (callUpdErr) {
        console.warn('[games/interest-trigger] Bulk call update warning:', callUpdErr.message);
      }
    }

    const { data: venue, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, slug')
      .eq('id', venueId)
      .maybeSingle();
    if (venueErr) console.warn('[games/interest-trigger] Venue lookup warning:', venueErr.message);

    let excludedIds = null;
    try {
      excludedIds = await getExcludedPlayerIdsForVenue(supabase, venueId);
    } catch (exErr) {
      console.error('[games/interest-trigger] Self-exclusion lookup failed; suppressing promotional push:', exErr?.message || exErr);
    }
    const interestedPlayerIds = matched.map((w) => w.player_id).filter(Boolean);

    const [socialResult, pushResult] = await Promise.all([
      publishVenueSocialEvent(supabase, {
        venueId,
        eventType: 'interest_launched',
        data: {
          venue_id: venueId,
          venue_name: venue?.name || 'Poker Room',
          game_id: createdGame.id,
          game_type: gameType,
          stakes,
          table_number: tableRow.table_number,
          called_count: calledIds.length,
        },
      }),
      excludedIds === null
        ? Promise.resolve({ sent: 0, skipped: 'exclusion_check_unavailable' })
        : sendWebPushToVenue(supabase, {
            venueId,
            playerIds: interestedPlayerIds.length > 0 ? interestedPlayerIds : null,
            excludePlayerIds: excludedIds,
            payload: {
              title: `New Game Running: ${stakes} ${gameType}`,
              body: `Table ${tableRow.table_number} Is Now Open At ${venue?.name || 'The Poker Room'}!`,
              tag: `interest-launch-${createdGame.id}`,
              data: {
                type: 'interest_launched',
                venue_id: venueId,
                game_id: createdGame.id,
                table_number: tableRow.table_number,
              },
            },
          }),
    ]);

    try {
      await logAction({ action: 'interest_game_launched', category: 'game' }, {
        venueId,
        staffId: staff.id,
        targetType: 'commander_games',
        targetId: String(createdGame.id),
        targetName: `${stakes} ${gameType} (Table ${tableRow.table_number})`,
        metadata: {
          table_number: tableRow.table_number,
          called_count: calledIds.length,
          social_published: Boolean(socialResult?.published),
          push_sent: pushResult?.sent || 0,
        },
        req,
      });
    } catch {
      // audit non-blocking
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        game: createdGame,
        table_number: tableRow.table_number,
        called_count: calledIds.length,
        social: socialResult,
        web_push: pushResult,
      },
      message: `Launched ${stakes} ${gameType} On Table ${tableRow.table_number}`,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[games/interest-trigger] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
