/**
 * Empirical Waitlist Seat-Turnover & Confidence-Interval ETA API (Phase 3 - Item #6)
 * GET /api/commander/waitlist/eta?venue_id=...&game_type=...&stakes=...&position=...
 *
 * Public / player-readable endpoint returning per-game empirical seat-turnover
 * ETA confidence intervals (with Bayesian shrinkage toward equilibrium baseline
 * priors when empirical sample < 8 completed sessions).
 */
// Auth: PUBLIC - read-only empirical waitlist seat-turnover ETA confidence intervals
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  computeWaitlistEta,
  normalizeEtaGameType,
  normalizeEtaStakes,
} from '../../../src/lib/commander/waitlistEtaEngine';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/eta');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const venueId = Number(req.query?.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: 'Valid Positive Integer venue_id Is Required',
      });
    }

    const requestedGameType = req.query?.game_type ? String(req.query.game_type).trim() : '';
    const requestedStakes = req.query?.stakes ? String(req.query.stakes).trim() : '';
    const requestedPosition = req.query?.position !== undefined && req.query?.position !== ''
      ? Math.max(1, Math.trunc(Number(req.query.position) || 1))
      : null;

    const sb = getSupabase();
    const sinceIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

    const [
      { data: gamesData, error: gamesErr },
      { data: waitlistData, error: waitlistErr },
      { data: sessionsData, error: sessionsErr },
    ] = await Promise.all([
      sb
        .from('commander_games')
        .select('id, venue_id, table_id, game_type, stakes, status, current_players, max_players')
        .eq('venue_id', venueId)
        .in('status', ['running', 'waiting'])
        .limit(500),
      sb
        .from('commander_waitlist')
        .select('id, venue_id, game_type, stakes, status, position')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'called'])
        .limit(500),
      sb
        .from('commander_table_sessions')
        .select('id, venue_id, table_number, started_at, ended_at, duration_minutes, status')
        .eq('venue_id', venueId)
        .gte('started_at', sinceIso)
        .limit(500),
    ]);

    if (gamesErr) throw gamesErr;
    if (waitlistErr) throw waitlistErr;
    if (sessionsErr) {
      console.warn('[api/waitlist/eta] sessions query warning:', sessionsErr.message || sessionsErr);
    }

    const activeGames = Array.isArray(gamesData) ? gamesData : [];
    const activeWaitlist = Array.isArray(waitlistData) ? waitlistData : [];
    const completedSessions = (Array.isArray(sessionsData) ? sessionsData : []).filter(
      (s) => s && (Boolean(s.ended_at) || String(s.status || '').toLowerCase() === 'completed'),
    );

    const bucketMap = new Map();
    const ensureGameBucket = (rawGt, rawSt) => {
      const gt = String(rawGt || 'NLH').trim().toUpperCase();
      const st = String(rawSt || '').trim();
      const key = `${normalizeEtaGameType(gt)}::${normalizeEtaStakes(st)}`;
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          game_type: gt,
          stakes: st,
          active_table_count: 0,
          open_seats_now: 0,
          waiting_count: 0,
        });
      }
      return bucketMap.get(key);
    };

    for (const g of activeGames) {
      const b = ensureGameBucket(g.game_type, g.stakes);
      if (String(g.status || '').toLowerCase() === 'running') {
        b.active_table_count += 1;
        const maxPlayers = Number(g.max_players) || 9;
        const curPlayers = Number(g.current_players) || 0;
        b.open_seats_now += Math.max(0, maxPlayers - curPlayers);
      }
    }

    for (const w of activeWaitlist) {
      const b = ensureGameBucket(w.game_type, w.stakes);
      b.waiting_count += 1;
    }

    const games = Array.from(bucketMap.values()).map((b) => {
      const nextJoinPosition = b.waiting_count + 1;
      const eta = computeWaitlistEta({
        queuePosition: nextJoinPosition,
        activeTableCount: b.active_table_count,
        completedSessions,
        gameType: b.game_type,
        stakes: b.stakes,
        openSeatsNow: b.open_seats_now,
      });
      return {
        game_type: b.game_type,
        stakes: b.stakes,
        active_table_count: b.active_table_count,
        open_seats_now: b.open_seats_now,
        waiting_count: b.waiting_count,
        next_position: nextJoinPosition,
        eta,
      };
    });

    let requestedEta = null;
    if (requestedGameType || requestedPosition !== null) {
      const gt = requestedGameType || 'NLH';
      const st = requestedStakes || '';
      const matchedKey = `${normalizeEtaGameType(gt)}::${normalizeEtaStakes(st)}`;
      const matchedBucket = bucketMap.get(matchedKey) || null;
      const queuePos = requestedPosition ?? ((matchedBucket?.waiting_count || 0) + 1);
      requestedEta = computeWaitlistEta({
        queuePosition: queuePos,
        activeTableCount: matchedBucket?.active_table_count || 0,
        completedSessions,
        gameType: gt,
        stakes: st,
        openSeatsNow: matchedBucket?.open_seats_now || 0,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        generated_at: new Date().toISOString(),
        requested_eta: requestedEta,
        games,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/waitlist/eta] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
