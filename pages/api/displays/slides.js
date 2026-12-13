/**
 * Venue TV Ad & Flyer Slides API
 * GET /api/commander/displays/slides?venue_id=... - List venue display slides
 * PUT /api/commander/displays/slides - Save venue display slides into desk_customization.display_slides
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveTvOrStaffRead } from '../../../src/lib/commander/deviceCredential';
import { broadcastTvSignalServer } from '../../../src/lib/commander/tvRealtimeServer';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { sanitizeDisplaySlides, filterActiveSlides } from '../../../src/lib/commander/tvSlides';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/slides');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: GET -> guardStaff, PUT -> guardStaff + DISPLAY_ROLES
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'PUT') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await resolveTvOrStaffRead(req, res, getSupabase())
      : await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = rawVenueId || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display Slides')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { data: settingsRow, error: fetchErr } = await supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle();

      if (fetchErr) {
        console.warn('[displays/slides] GET error:', fetchErr.message || fetchErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Display Slides' });
      }

      const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
      const rawSlides = Array.isArray(desk.display_slides)
        ? desk.display_slides
        : (Array.isArray(desk.tc_config?.sponsor_slides) ? desk.tc_config.sponsor_slides : []);

      return res.status(200).json({
        success: true,
        data: {
          slides: rawSlides,
          active_slides: filterActiveSlides(rawSlides),
        },
      });
    }

    // PUT
    if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Managing TV Ad Slides')) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleaned = sanitizeDisplaySlides(body.slides);
    if (!cleaned.ok) {
      return res.status(400).json({ success: false, error: cleaned.error });
    }

    const { error: saveErr } = await setDeskKey(supabase, {
      venueId,
      path: ['display_slides'],
      value: cleaned.slides,
      updatedBy: staff.id || null,
    });
    if (saveErr) {
      console.warn('[displays/slides] PUT error:', saveErr.message || saveErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Display Slides' });
    }

    broadcastTvSignalServer({ venueId, event: 'config', payload: { slides_updated: true } });
    return res.status(200).json({
      success: true,
      data: {
        slides: cleaned.slides,
        active_slides: filterActiveSlides(cleaned.slides),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/slides]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
