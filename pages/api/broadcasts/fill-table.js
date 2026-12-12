/**
 * Fill-This-Table Live Broadcast API
 * POST /api/commander/broadcasts/fill-table
 *
 * Publishes an instant "Need X Players To Start <stakes> <game>!" card to the
 * club's linked social feed (`social_page_posts`) and dispatches WebPush alerts
 * to subscribed venue/waitlist endpoints.
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { sendWebPushToVenue } from '../../../src/lib/commander/webPushSender';
import {
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import {
  createServerTimer,
  validateRequestBody,
} from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('broadcasts/fill-table');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const FILL_TABLE_SCHEMA = {
  game_type: { type: 'string', required: true, minLength: 2, maxLength: 32 },
  stakes: { type: 'string', required: true, minLength: 1, maxLength: 32 },
  players_needed: { type: 'integer', required: true, min: 1, max: 9 },
  table_number: { type: 'integer', min: 1, max: 500 },
  note: { type: 'string', maxLength: 180 },
};

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): this posts to the room's public social
    // page and pushes to every subscribed player. Any staff session (dealer,
    // cashier, security) could post, with its own text. It needs Send
    // Notifications, as the Notifications page does.
    if (denyUnlessPermission(res, staff, 'send_notifications', 'Fill This Table Broadcasts')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const targetVenueId = body.venue_id ?? staff.venue_id;
    const venueId = Number(targetVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const parsed = validateRequestBody(body, FILL_TABLE_SCHEMA);
    if (!parsed.ok) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Game Type, Stakes, And Players Needed Are Required' },
      });
    }

    const { game_type, stakes, players_needed, table_number, note } = parsed.value;
    const supabase = getSupabase();

    const { data: venue, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, slug')
      .eq('id', venueId)
      .maybeSingle();

    if (venueErr) {
      console.warn('[broadcasts/fill-table] Venue lookup warning:', venueErr.message || venueErr);
    }

    const venueName = venue?.name || 'Poker Room';
    const gameLabel = `${stakes} ${game_type.toUpperCase()}`.trim();
    const playerWord = players_needed === 1 ? 'Player' : 'Players';
    const headline = `Need ${players_needed} ${playerWord} To Start ${gameLabel}!`;

    let excludedPlayerIds;
    try {
      excludedPlayerIds = await getExcludedPlayerIdsForVenue(supabase, venueId);
    } catch (exErr) {
      console.error('[broadcasts/fill-table] Self-exclusion lookup failed:', exErr?.message || exErr);
      return res.status(503).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
      });
    }

    const [socialResult, pushResult] = await Promise.all([
      publishVenueSocialEvent(supabase, {
        venueId,
        eventType: 'fill_table_blast',
        data: {
          venue_id: venueId,
          venue_name: venueName,
          game_type,
          stakes,
          players_needed,
          table_number: table_number || null,
          note: note || '',
        },
      }),
      sendWebPushToVenue(supabase, {
        venueId,
        excludePlayerIds: excludedPlayerIds,
        payload: {
          title: `${venueName} - Fill This Table`,
          body: note ? `${headline} ${note}` : headline,
          tag: `fill-table-${venueId}-${stakes}-${game_type}`,
          data: {
            url: venue?.slug ? `/hub/social-pages/${venue.slug}` : `/hub/venues/${venueId}`,
            type: 'fill_table_blast',
            venue_id: venueId,
            game_type,
            stakes,
            players_needed,
          },
        },
      }),
    ]);

    try {
      await logAction({ action: 'fill_table_broadcast', category: 'broadcast' }, {
        venueId,
        staffId: staff.id,
        targetType: 'poker_venues',
        targetId: String(venueId),
        targetName: gameLabel,
        metadata: {
          game_type,
          stakes,
          players_needed,
          table_number: table_number || null,
          social_published: Boolean(socialResult?.published),
          push_sent: pushResult?.sent || 0,
        },
        req,
      });
    } catch { /* audit non-blocking */ }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        headline,
        venue_id: venueId,
        game_type,
        stakes,
        players_needed,
        table_number: table_number || null,
        social: socialResult,
        web_push: pushResult,
      },
      message: 'Fill-This-Table Broadcast Sent',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[fill-table] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
