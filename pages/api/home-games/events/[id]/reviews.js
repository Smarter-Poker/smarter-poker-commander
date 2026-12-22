/**
 * Home Game Reviews API
 * GET /api/commander/home-games/events/:id/reviews
 * POST /api/commander/home-games/events/:id/reviews
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../../../src/lib/home-games/homeGamesDbError';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/events/[id]/reviews');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }


    let userObj = null;
    if (req.method !== "GET") { 
      userObj = await guardUser(req, res); 
      if (!userObj) return; 
    }
    const { id } = req.query;

    if (req.method === 'GET') {
      return handleGet(req, res, id);
    } else if (req.method === 'POST') {
      return handleCreate(req, res, id, userObj);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, eventId) {
  try {
    const { data: reviews, error } = await getSupabase()
      .from('commander_home_game_reviews')
      .select(`
        id, game_id, reviewer_id, rating, review_text, is_edited, created_at, updated_at,
        profiles:reviewer_id (id, display_name, avatar_url)
      `)
      .eq('game_id', eventId)
      // A review staff hid is not shown, and never says who hid it or why.
      .or('is_hidden.is.null,is_hidden.eq.false')
      .order('created_at', { ascending: false })
          .limit(100);

    if (error) throw error;

    // Calculate average rating
    const avgRating = reviews?.length
      ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
      : 0;

    return res.status(200).json({
      success: true,
      data: {
        // `comment` is the field's old name, kept for readers still on it.
        reviews: (reviews || []).map(review => ({ ...review, comment: review.review_text })),
        average_rating: Math.round(avgRating * 10) / 10,
        total_reviews: reviews?.length || 0
      }
    });
  } catch (error) {
    console.warn('Get reviews error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Reviews' }
    });
  }
}

async function handleCreate(req, res, eventId, _user) {
  // The form sends `review_text`, the column's name. This route read only
  // `comment`, so every written review was answered 201 and its text dropped.
  // The table stores a rating and a text, nothing else.
  const { rating } = req.body || {};
  const text = req.body?.review_text ?? req.body?.comment;
  const player_id = _user.id;

  if (!rating) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'rating required' }
    });
  }

  // 2026-12-10 (CMD-J): a fractional or non-number rating and an unbounded
  // comment were stored as sent.
  if (text !== undefined && text !== null && (typeof text !== 'string' || text.length > 2000)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_COMMENT', message: 'Review Must Be Text Of At Most 2000 Characters' }
    });
  }
  if (!Number.isInteger(Number(rating)) || typeof rating === 'boolean' || rating < 1 || rating > 5) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_RATING', message: 'Rating Must Be 1-5' }
    });
  }

  try {
    // Check if already reviewed
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_home_game_reviews')
      .select('id')
      .eq('game_id', eventId)
      .eq('reviewer_id', player_id)
      .maybeSingle();

    if (existingErr) {
      console.error('[home-games/events/reviews] existing review check error:', existingErr.message || existingErr);
      if (respondToHomeGamesDbError(res, existingErr)) return;
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Verify Existing Review' }
      });
    }

    if (existing) {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_REVIEWED', message: 'Already Reviewed This Game' }
      });
    }

    // Check if player attended. NOTE: commander_home_rsvps has a `user_id`
    // column, not `player_id`. Prior code used `.eq('player_id', ...)`, which
    // PostgREST rejected with 42703 undefined_column. The destructured
    // `error` was silently ignored and `rsvp` was always null, so EVERY
    // review submission short-circuited to 403 NOT_ATTENDED. This is why
    // nobody has been able to leave a home-game review in production.
    const { data: rsvp, error: rsvpErr } = await getSupabase()
      .from('commander_home_rsvps')
      .select('response, is_confirmed')
      .eq('game_id', eventId)
      .eq('user_id', player_id)
      .maybeSingle();

    if (rsvpErr) {
      console.warn('Reviews: RSVP attendance check failed:', rsvpErr);
      if (respondToHomeGamesDbError(res, rsvpErr)) return;
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Attendance Check Failed' }
      });
    }

    if (!rsvp || rsvp.response !== 'yes') {
      return res.status(403).json({
        success: false,
        error: { code: 'NOT_ATTENDED', message: 'Must Attend Game To Review' }
      });
    }

    // Live schema (information_schema verified): the column is review_text;
    // there is no `comment` or `is_anonymous` column on
    // commander_home_game_reviews.
    const { data: review, error } = await getSupabase()
      .from('commander_home_game_reviews')
      .insert({
        game_id: eventId,
        reviewer_id: player_id,
        rating: Number(rating),
        review_text: (text || '').trim() || null
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    // Award XP for leaving a review (10 XP)
    // XP system removed

    return res.status(201).json({
      success: true,
      // Keep the historical API response shape: clients read `comment`.
      data: { review: review ? { ...review, comment: review.review_text } : review }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create review error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Review' }
    });
  }
}
