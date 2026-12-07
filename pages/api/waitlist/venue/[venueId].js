/**
 * Commander Venue Waitlist API - GET /api/commander/waitlist/venue/:venueId [Public]
 * Get all waitlists at a venue
 * Reference: API_REFERENCE.md - Waitlist section
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { estimateWaitMinutes, venueMinutesPerPosition } from '../../../../src/lib/commander/waitEstimate';

/** Stable, non-reversible list key for a waitlist entry. */
export function publicEntryKey(entryId) {
  return crypto.createHash('sha256').update(`waitlist-public:${entryId}`).digest('hex').slice(0, 16);
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Privacy-safe public alias - "First L." from a stored full name, else "Player".
// Never expose the raw player_name (last name) or player_id on the public list.
function publicAlias(name) {
  const n = (name || '').trim();
  if (!n) return 'Player';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0];
  const lastInitial = parts[parts.length - 1][0];
  return `${parts[0]} ${lastInitial.toUpperCase()}.`;
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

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

    const { venueId } = req.query;

    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' }
      });
    }

    try {
      // A hidden (unlisted) room has no public waiting list: internal test rooms
      // must never surface to players (2026-12-07 sweep).
      const { data: listedVenue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('id')
        .eq('id', venueId)
        .eq('is_active', true)
        .maybeSingle();
      if (venueErr) throw venueErr;
      if (!listedVenue) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Venue Not Found' } });
      }

      // ═══ Auto-cleanup: delete expired web entries (>1 hour, not checked in) ═══
      try {
        const expiryTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const { error: cleanupErr } = await getSupabase()
          .from('commander_waitlist')
          .delete()
          .eq('venue_id', venueId)
          .eq('signup_method', 'web')
          .eq('status', 'waiting')
          .is('checked_in_at', null)
          .lt('created_at', expiryTime);
        if (cleanupErr) console.warn('[App] Waitlist cleanup warning:', cleanupErr?.message || cleanupErr);
      } catch (cleanupErr) { console.warn('[App] Handled exception:', cleanupErr?.message || cleanupErr); }

      // Get all waiting entries at venue. Sanitized column list - no player_id
      // or player_phone. Ordered by created_at so positions are stable 1..N.
      const { data: entries, error } = await getSupabase()
        .from('commander_waitlist')
        .select('id, game_type, stakes, status, signup_method, call_count, created_at, player_name')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'called'])
        // Players see today's list only. 2026-12-07: a room's public list still
        // showed 19 names from February 28 because the day was never closed.
        .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
        .order('created_at', { ascending: true })
            .limit(200)

      if (error) {
        console.warn('Commander venue waitlist query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Waitlist' }
        });
      }

      // Group by normalized game type and stakes so "$1/$3" and "1/3" merge cleanly
      const waitlistMap = {};
      (entries || []).forEach(entry => {
        const key = `${String(entry.game_type || '').trim().toLowerCase()}|${normalizeStakes(entry.stakes)}`;
        if (!waitlistMap[key]) {
          waitlistMap[key] = {
            game_type: entry.game_type,
            stakes: entry.stakes,
            players: [],
            count: 0,
            estimated_wait: 0
          };
        }
        const group = waitlistMap[key];
        group.players.push({
          // Never the real entry id: /waitlist/[id]/self-action and /waitlist/checkin
          // act on whoever knows it, so a public feed must not hand it out.
          // A one-way key keeps list rendering stable.
          id: publicEntryKey(entry.id),
          position: group.players.length + 1,
          alias: publicAlias(entry.player_name),
          status: entry.status,
          signup_method: entry.signup_method,
          call_count: entry.call_count,
          created_at: entry.created_at
        });
        group.count++;
      });

      // Calculate estimated wait for each waitlist
      // Estimate from this room's own seating pace for each game (see
      // src/lib/commander/waitEstimate.js), not a fixed fifteen minutes.
      const waitlists = await Promise.all(Object.values(waitlistMap || {}).map(async (wl) => ({
        ...wl,
        estimated_wait: estimateWaitMinutes(
          wl.count,
          await venueMinutesPerPosition(getSupabase(), venueId, { gameType: wl.game_type })
        ),
      })));

      return res.status(200).json({
        success: true,
        data: { waitlists }
      });
    } catch (error) {
      console.warn('Commander venue waitlist API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
