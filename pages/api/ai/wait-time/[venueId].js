/**
 * AI Wait Time Prediction API
 * GET /api/commander/ai/wait-time/[venueId]
 * Returns predicted wait times for games at venue
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDateKey, dayOfWeekOfKey, zonedParts } from '../../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { loadMergedNames, mergedNameResolver } from '../../../../src/lib/commander/waitlistMergedNames';

const POSITIVE_VENUE_ID_RE = /^[1-9]\d{0,9}$/;
const WAIT_TIME_HISTORY_LIMIT = 500;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('ai/wait-time/[venueId]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: PUBLIC - read-only predicted cash-game wait times for a venue (zero PII)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const rawVenueId = Array.isArray(req.query?.venueId) ? req.query.venueId[0] : req.query?.venueId;
    const venueIdStr = rawVenueId !== undefined && rawVenueId !== null ? String(rawVenueId).trim() : '';

    if (!venueIdStr || !POSITIVE_VENUE_ID_RE.test(venueIdStr)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Positive Integer Venue ID Required' }
      });
    }
    const venueId = Number(venueIdStr);

    try {
      // Resolve venue-local hour and day-of-week (never server UTC)
      const now = new Date();
      const timeZone = await fetchVenueTimeZone(getSupabase(), venueId);
      const localParts = zonedParts(now, timeZone);
      const hourOfDay = localParts ? localParts.hour : 12;
      const todayKey = businessDateKey(now, timeZone);
      const dayOfWeek = todayKey ? dayOfWeekOfKey(todayKey) : 0;

      // Get current waitlist counts, active games, and bounded recent 30d history sample in parallel
      const historySinceIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const [waitlistRes, gamesRes, historyRes] = await Promise.all([
        getSupabase()
          .from('commander_waitlist')
          .select('game_type, stakes, created_at')
          .eq('venue_id', venueId)
          .eq('status', 'waiting')
          .limit(500),
        getSupabase()
          .from('commander_games')
          .select('id, game_type, stakes, current_players, max_players, started_at')
          .eq('venue_id', venueId)
          .eq('status', 'running')
          .limit(200),
        getSupabase()
          .from('commander_waitlist_history')
          .select('id, game_type, stakes, wait_time_minutes, was_seated, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', historySinceIso)
          .order('created_at', { ascending: false })
          .limit(WAIT_TIME_HISTORY_LIMIT),
      ]);

      if (waitlistRes.error) throw waitlistRes.error;
      if (gamesRes.error) throw gamesRes.error;
      if (historyRes.error) throw historyRes.error;

      const waitlists = waitlistRes.data || [];
      const games = gamesRes.data || [];
      // History filed under a name that has since been merged into another list
      // belongs to the list it was merged into.
      const listedAs = mergedNameResolver(await loadMergedNames(getSupabase(), venueId, historySinceIso));
      const history = (historyRes.data || []).map((entry) => ({ ...entry, ...listedAs(entry.game_type, entry.stakes) }));

      // Use collision-safe composite key 'game_type|||stakes' so game types with underscores (e.g. big_o) never split wrong
      const KEY_SEP = '|||';
      const gameTypePairs = new Map();
      const registerPair = (gt, st) => {
        const gameType = gt || 'nlhe';
        const stakes = st || '1/3';
        const key = `${gameType}${KEY_SEP}${stakes}`;
        if (!gameTypePairs.has(key)) {
          gameTypePairs.set(key, { game_type: gameType, stakes });
        }
        return key;
      };

      const waitlistByGame = {};
      waitlists.forEach(entry => {
        const key = registerPair(entry.game_type, entry.stakes);
        if (!waitlistByGame[key]) {
          waitlistByGame[key] = { count: 0, game_type: entry.game_type || 'nlhe', stakes: entry.stakes || '1/3' };
        }
        waitlistByGame[key].count++;
      });

      // Calculate historical averages
      const historicalAverages = {};
      history.forEach(entry => {
        if (entry.was_seated && entry.wait_time_minutes) {
          const key = registerPair(entry.game_type, entry.stakes);
          if (!historicalAverages[key]) {
            historicalAverages[key] = { total: 0, count: 0 };
          }
          historicalAverages[key].total += entry.wait_time_minutes;
          historicalAverages[key].count++;
        }
      });

      // Also add common game types for this venue
      const commonGames = [
        { game_type: 'nlhe', stakes: '1/3' },
        { game_type: 'nlhe', stakes: '2/5' },
        { game_type: 'plo', stakes: '1/2' }
      ];
      commonGames.forEach(g => registerPair(g.game_type, g.stakes));

      // Generate predictions for each game type/stakes combination
      const predictions = [];

      gameTypePairs.forEach(({ game_type: gameType, stakes }, key) => {
        const waitlistData = waitlistByGame[key] || { count: 0 };
        const histData = historicalAverages[key];

        // Base prediction algorithm
        let baseMinutes = 15; // Default 15 minutes per position
        let confidence = 0.5;

        if (histData && histData.count > 5) {
          // Use historical average if we have enough data
          baseMinutes = histData.total / histData.count;
          confidence = Math.min(0.9, 0.5 + (histData.count / 100));
        }

        // Adjust for current conditions
        const currentCount = waitlistData.count;
        let estimatedMinutes = Math.round(currentCount * baseMinutes);

        // Time-of-day adjustments
        const factors = {
          historicalAverage: histData ? Math.round(histData.total / histData.count) : 15,
          currentTurnover: 0,
          timeOfDay: 0,
          dayOfWeek: 0,
          specialEvents: 0
        };

        // Peak hours (6pm-10pm) tend to have longer waits
        if (hourOfDay >= 18 && hourOfDay <= 22) {
          factors.timeOfDay = 1.2;
          estimatedMinutes = Math.round(estimatedMinutes * 1.2);
        } else if (hourOfDay >= 10 && hourOfDay < 18) {
          factors.timeOfDay = 0.9;
          estimatedMinutes = Math.round(estimatedMinutes * 0.9);
        }

        // Weekend adjustments (Fri-Sat)
        if (dayOfWeek === 5 || dayOfWeek === 6) {
          factors.dayOfWeek = 1.15;
          estimatedMinutes = Math.round(estimatedMinutes * 1.15);
        }

        // Calculate turnover from running games
        const runningGames = (games || []).filter(
          g => g.game_type === gameType && g.stakes === stakes
        );
        if (runningGames.length > 0) {
          factors.currentTurnover = runningGames.length;
          // More tables = faster seating
          estimatedMinutes = Math.round(estimatedMinutes / Math.max(1, runningGames.length * 0.7));
        }

        // Generate recommendation if applicable
        let recommendation = null;
        if (currentCount > 5 && gameType === 'nlhe' && stakes === '1/3') {
          recommendation = 'Consider 2/5 NLH - typically shorter wait';
        }

        predictions.push({
          game_type: gameType,
          stakes: stakes,
          estimated_minutes: Math.max(0, estimatedMinutes),
          confidence: Math.round(confidence * 100) / 100,
          factors,
          recommendation,
          current_waitlist: currentCount,
          tables_running: runningGames.length
        });
      });

      // Sort by waitlist size
      predictions.sort((a, b) => b.current_waitlist - a.current_waitlist);

      res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
      return res.status(200).json({
        success: true,
        data: {
          predictions,
          generated_at: new Date().toISOString(),
          venue_id: venueId
        }
      });

    } catch (error) {
      console.warn('AI wait time error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate Predictions' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
