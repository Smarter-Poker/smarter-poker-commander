/**
 * Sponsor & Venue Ad Slide Impression Counter API
 * POST /api/commander/displays/impressions
 *
 * Records lightweight debounced slide impressions from paired Wall TVs (via
 * floor device credential or signed staff session) into the venue's
 * `desk_customization.display_slides` entry with strict venue scoping and
 * rate limiting.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { isSameVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
  setDeskKey,
} from '../../../src/lib/commander/deskCustomizationWrite';
import {
  mergeDailySlideImpressions,
  mergeZoneSlideImpressions,
  localDateKey,
} from '../../../src/lib/commander/tvSlides';
import { normalizeTvZone } from '../../../src/lib/commander/tvZones';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/impressions');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: Paired floor TV (x-device-credential via resolveFloorCaller) OR verified staff session (guardStaff)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    let venueId = null;
    let updatedBy = null;

    if (!req.headers['x-staff-session'] && req.headers[DEVICE_CREDENTIAL_HEADER]) {
      const caller = await resolveFloorCaller(req, getSupabase);
      if (caller.kind === 'error') {
        return res.status(caller.error.status).json({ success: false, error: caller.error });
      }
      if (caller.kind !== 'device') {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'A Staff Session Or A Paired Device Is Required' },
        });
      }
      venueId = caller.venue_id;
    } else {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      venueId = staff.venue_id;
      updatedBy = staff.id || null;
    }

    const supabase = getSupabase();

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (
      body.venue_id !== undefined
      && body.venue_id !== null
      && body.venue_id !== ''
      && !isSameVenue({ venue_id: venueId }, { venue_id: body.venue_id })
    ) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Slide Belongs To A Different Venue' },
      });
    }

    const slideId = typeof body.slide_id === 'string' ? body.slide_id.trim().slice(0, 64) : '';
    if (!slideId) {
      return res.status(400).json({ success: false, error: 'Slide ID Is Required' });
    }
    const rawDelta = body.count === undefined ? 1 : Number(body.count);
    const delta = Number.isInteger(rawDelta) && rawDelta >= 1 && rawDelta <= 20 ? rawDelta : 1;

    // Optimistic read-modify-write against updated_at with 1 bounded retry so
    // concurrent TVs or staff slide edits never silently clobber each other.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { data: settingsRow, error: fetchErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (fetchErr) {
        console.warn('[displays/impressions] load settings error:', fetchErr.message || fetchErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Venue Slides' });
      }

      const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
      const useDisplaySlides = Array.isArray(desk.display_slides);
      const slides = useDisplaySlides
        ? desk.display_slides
        : (Array.isArray(desk.tc_config?.sponsor_slides) ? desk.tc_config.sponsor_slides : []);
      const patchPath = useDisplaySlides ? ['display_slides'] : ['tc_config', 'sponsor_slides'];

      const idx = slides.findIndex((s) => s && String(s.id || '') === slideId);
      if (idx < 0) {
        return res.status(404).json({ success: false, error: 'Slide Not Found' });
      }

      const prevCount = Math.max(0, Math.floor(Number(slides[idx].impressions) || 0));
      const nextCount = Math.min(100_000_000, prevCount + delta);
      const nowIso = new Date().toISOString();
      const nextSlides = slides.map((s, i) => (
        i === idx
          ? { ...s, impressions: nextCount, last_impression_at: nowIso }
          : s
      ));

      const result = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: settingsRow,
        path: patchPath,
        value: nextSlides,
        updatedBy,
      });

      if (result.conflict) {
        if (attempt === 0) continue;
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (result.error) {
        console.warn('[displays/impressions] save error:', result.error.message || result.error);
        return res.status(500).json({ success: false, error: 'Failed To Record Slide Impression' });
      }

      // Phase F: merge rolling 60-day daily & zone proof-of-play buckets (non-fatal)
      try {
        const prevAnalytics = desk.tc_config?.slide_analytics && typeof desk.tc_config.slide_analytics === 'object'
          ? desk.tc_config.slide_analytics
          : {};
        const cleanZone = normalizeTvZone(body.zone) || 'unassigned';
        const deltaMap = { [slideId]: delta };
        const nextAnalytics = {
          daily: mergeDailySlideImpressions(prevAnalytics.daily, deltaMap, localDateKey(nowIso), 60),
          by_zone: mergeZoneSlideImpressions(prevAnalytics.by_zone, deltaMap, cleanZone),
          updated_at: nowIso,
        };
        const { error: anaErr } = await setDeskKey(supabase, {
          venueId,
          path: ['tc_config', 'slide_analytics'],
          value: nextAnalytics,
          updatedBy,
        });
        if (anaErr) {
          console.warn('[displays/impressions] analytics merge warning:', anaErr.message || anaErr);
        }
      } catch { /* non-fatal */ }

      return res.status(200).json({
        success: true,
        data: {
          slide_id: slideId,
          impressions: nextCount,
        },
      });
    }

    return res.status(409).json(DESK_CONFLICT_BODY);
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/impressions]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
