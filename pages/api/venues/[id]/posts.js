/**
 * Venue Posts Staff API
 * GET  /api/commander/venues/[id]/posts - List posts for a venue
 * POST /api/commander/venues/[id]/posts - Create a new post
 *
 * Security Hardening (Round 2A):
 *  - Uses verified `staff` from `guardManager` + `denyCrossVenue` (eliminates
 *    raw JSON.parse of x-staff-session and strict string/number !== mismatch)
 *  - Parses `include_unpublished === 'true'` strictly so `?include_unpublished=false`
 *    never leaks unpublished drafts
 *  - Uses `staff.display_name` (not nonexistent `staff.name`)
 *  - Sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../src/lib/commander/auth';
import { venuePostInputError } from '../../../../src/lib/commander/venuePostInput';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venues/[id]/posts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET And POST Allowed' },
      });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: id }, 'Venue')) return;

    try {
      if (req.method === 'GET') {
        const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
        const offsetNum = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        const includeUnpublished = String(req.query.include_unpublished || '').toLowerCase() === 'true';

        let query = getSupabase()
          .from('commander_venue_posts')
          .select(
            `
            *,
            author:author_id (id, display_name, avatar_url)
          `,
            { count: 'exact' }
          )
          .eq('venue_id', id)
          .order('is_pinned', { ascending: false })
          .order('created_at', { ascending: false })
          .range(offsetNum, offsetNum + limitNum - 1);

        if (!includeUnpublished) {
          query = query.eq('is_published', true);
        }

        const { data, error, count } = await query;
        if (error) throw error;

        return res.status(200).json({
          success: true,
          data: {
            posts: data || [],
            total: count || 0,
            limit: limitNum,
            offset: offsetNum,
          },
        });
      }

      if (req.method === 'POST') {
        const { content, post_type = 'announcement', image_urls, video_url, is_pinned = false } = req.body || {};

        if (!content || typeof content !== 'string' || !content.trim()) {
          return res.status(400).json({
            success: false,
            error: { code: 'MISSING_CONTENT', message: 'Post Content Required' },
          });
        }

        const inputError = venuePostInputError(req.body);
        if (inputError) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: inputError } });
        }

        const { data, error } = await getSupabase()
          .from('commander_venue_posts')
          .insert({
            venue_id: id,
            author_id: staff.user_id || staff.linked_user_id || null,
            author_name: staff.display_name || 'Staff',
            content: content.trim(),
            post_type,
            image_urls: Array.isArray(image_urls) ? image_urls.map((u) => u.trim()) : [],
            video_url: video_url ? video_url.trim() : null,
            is_pinned: Boolean(is_pinned),
            is_published: true,
          })
          .select()
          .maybeSingle();

        if (error) throw error;

        return res.status(201).json({
          success: true,
          data: { post: data },
        });
      }
    } catch (error) {
      console.warn('Venue posts API error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Request' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
