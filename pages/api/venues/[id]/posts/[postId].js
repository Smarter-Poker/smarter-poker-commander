/**
 * Venue Post Management API
 * GET /api/commander/venues/[id]/posts/[postId] - Get a post
 * PUT /api/commander/venues/[id]/posts/[postId] - Update a post
 * DELETE /api/commander/venues/[id]/posts/[postId] - Delete a post
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { venuePostInputError } from '../../../../../src/lib/commander/venuePostInput';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('venues/[id]/posts/[postId]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require manager auth
    const _staff = await guardManager(req, res);
    if (!_staff) return;

    try {
      const { id, postId } = req.query;
      // 2026-12-10 (security leftovers): the room was compared against a
      // second, unverified JSON.parse of the x-staff-session header (law 3.6:
      // one auth authority). The verified session from guardManager decides.
      if (denyCrossVenue(res, _staff, { venue_id: id }, 'Venue')) return;

      // Verify post exists and belongs to venue
      const { data: post, error: fetchError } = await getSupabase()
        .from('commander_venue_posts')
        .select('*')
        .eq('id', postId)
        .eq('venue_id', id)
        .maybeSingle();

      if (fetchError || !post) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Post Not Found' }
        });
      }

      if (req.method === 'GET') {
        return res.status(200).json({
          success: true,
          data: { post }
        });
      }

      if (req.method === 'PUT') {
        const { content, post_type, image_urls, video_url, is_pinned, is_published } = req.body || {};
        const inputError = venuePostInputError(req.body, { partial: true });
        if (inputError) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: inputError } });
        }

        const updates = {};
        if (content !== undefined) updates.content = content;
        if (post_type !== undefined) updates.post_type = post_type;
        if (image_urls !== undefined) updates.image_urls = image_urls;
        if (video_url !== undefined) updates.video_url = video_url;
        if (is_pinned !== undefined) updates.is_pinned = Boolean(is_pinned);
        if (is_published !== undefined) updates.is_published = Boolean(is_published);
        updates.updated_at = new Date().toISOString();

        const { data, error } = await getSupabase()
          .from('commander_venue_posts')
          .update(updates)
          .eq('id', postId)
          .eq('venue_id', post.venue_id)
          .select()
          .maybeSingle();

        if (error) throw error;

        return res.status(200).json({
          success: true,
          data: { post: data }
        });
      }

      if (req.method === 'DELETE') {
        const { error } = await getSupabase()
          .from('commander_venue_posts')
          .delete()
          .eq('id', postId)
          .eq('venue_id', post.venue_id);

        if (error) throw error;

        const responseBody = {
          success: true,
          data: { deleted: true }
        };
        return res.status(200).json(responseBody);
      }

      res.setHeader('Allow', ['GET', 'PUT', 'DELETE']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    } catch (error) {
      console.warn('Venue post API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Request' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
