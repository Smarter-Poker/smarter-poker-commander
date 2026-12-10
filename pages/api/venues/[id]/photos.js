/**
 * Venue Photos API
 * GET  /api/commander/venues/[id]/photos - Publicly list venue photos
 * POST /api/commander/venues/[id]/photos - Manager/Owner add a venue photo
 *
 * Security Hardening (Round 2A):
 *  - GET is genuinely public (no longer blocked by guardManager)
 *  - POST enforces guardManager + fail-closed denyCrossVenue (no raw JSON.parse
 *    of x-staff-session and no strict string/number !== mismatch)
 *  - Validates photo URL scheme (http/https only) and checks all DB errors
 *  - Sets Cache-Control: private, no-store on authenticated writes
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venues/[id]/photos');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  try {
    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      try {
        const { category } = req.query;
        const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
        const offsetNum = Math.max(parseInt(req.query.offset, 10) || 0, 0);

        let query = getSupabase()
          .from('commander_venue_photos')
          .select('*', { count: 'exact' })
          .eq('venue_id', id)
          .order('is_featured', { ascending: false })
          .order('display_order', { ascending: true })
          .order('created_at', { ascending: false })
          .range(offsetNum, offsetNum + limitNum - 1);

        if (category && typeof category === 'string') {
          query = query.eq('category', category);
        }

        const { data, error, count } = await query;
        if (error) throw error;

        return res.status(200).json({
          success: true,
          data: {
            photos: data || [],
            total: count || 0,
            limit: limitNum,
            offset: offsetNum,
          },
        });
      } catch (error) {
        console.warn('Venue photos GET error:', error?.message || error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Venue Photos' },
        });
      }
    }

    if (req.method === 'POST') {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const staff = await guardManager(req, res);
      if (!staff) return;

      if (denyCrossVenue(res, staff, { venue_id: id }, 'Venue')) return;

      try {
        const { url, thumbnail_url, caption, category = 'general', is_cover_photo, is_featured } = req.body || {};

        if (!url || !isSafeHttpUrl(url)) {
          return res.status(400).json({
            success: false,
            error: { code: 'INVALID_URL', message: 'Valid Photo URL Required' },
          });
        }
        if (thumbnail_url && !isSafeHttpUrl(thumbnail_url)) {
          return res.status(400).json({
            success: false,
            error: { code: 'INVALID_URL', message: 'Valid Thumbnail URL Required' },
          });
        }

        // 2026-12-10 (security leftovers): caption had no bound.
        if (caption !== undefined && caption !== null && (typeof caption !== 'string' || caption.trim().length > 500)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Caption Must Be At Most 500 Characters' },
          });
        }
        if (typeof category !== 'string' || category.length > 40) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Photo Category' },
          });
        }

        if (is_cover_photo) {
          const { error: unsetErr } = await getSupabase()
            .from('commander_venue_photos')
            .update({ is_cover_photo: false })
            .eq('venue_id', id)
            .eq('is_cover_photo', true);

          if (unsetErr) throw unsetErr;

          const { error: venueErr } = await getSupabase()
            .from('poker_venues')
            .update({ cover_photo_url: url.trim() })
            .eq('id', id);

          if (venueErr) throw venueErr;
        }

        const { data, error } = await getSupabase()
          .from('commander_venue_photos')
          .insert({
            venue_id: id,
            uploaded_by: staff.user_id || staff.linked_user_id || null,
            url: url.trim(),
            thumbnail_url: thumbnail_url ? thumbnail_url.trim() : null,
            caption: caption ? caption.trim() : null,
            category,
            is_cover_photo: Boolean(is_cover_photo),
            is_featured: Boolean(is_featured),
          })
          .select()
          .maybeSingle();

        if (error) throw error;

        return res.status(201).json({
          success: true,
          data: { photo: data },
        });
      } catch (error) {
        console.warn('Venue photos POST error:', error?.message || error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Save Venue Photo' },
        });
      }
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET And POST Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
