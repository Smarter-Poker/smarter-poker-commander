/**
 * Home Game Reviews API
 * GET /api/commander/home-games/events/:id/reviews
 * POST /api/commander/home-games/events/:id/reviews
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardUser, getUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../../../src/lib/home-games/homeGamesDbError';

// The optional stars, as commander_home_game_reviews stores them (Club Arena
// 20261223000714) and as PlayerRating's REVIEW_CATEGORIES names them.
export const CATEGORY_COLUMNS = Object.freeze(['game_quality', 'host_rating', 'location_rating']);
const wholeStars = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;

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
    const SAFE_EVENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
    if (!id || typeof id !== 'string' || !SAFE_EVENT_ID_RE.test(id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_EVENT_ID', message: 'Valid Home Game Event ID Required' }
      });
    }

    if (req.method === 'GET') {
      return handleGet(req, res, id);
    } else if (req.method === 'POST') {
      return handleCreate(req, res, id, userObj);
    } else if (req.method === 'PUT' || req.method === 'PATCH') {
      return handleUpdate(req, res, id, userObj);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, id, userObj);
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
    const supabase = getSupabase();
    const { data: game, error: gameErr } = await supabase
      .from('commander_home_games')
      .select('id, group_id, host_id')
      .eq('id', eventId)
      .maybeSingle();

    if (gameErr) throw gameErr;
    if (!game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Home Game Not Found' }
      });
    }

    let groupObj = null;
    if (game.group_id) {
      const { data: grp, error: grpErr } = await supabase
        .from('commander_home_groups')
        .select('id, owner_id, is_private')
        .eq('id', game.group_id)
        .maybeSingle();
      if (grpErr) throw grpErr;
      groupObj = grp || null;
    }

    const isPrivateGroup = Boolean(
      game.group_id ? (groupObj ? groupObj.is_private !== false : true) : false
    );

    // M-24: Require verified group membership (or host/owner) before reading private home-game event reviews
    if (isPrivateGroup) {
      const viewer = await getUser(req, res);
      if (!viewer?.id) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Sign In To View Private Home Game Reviews' }
        });
      }
      const viewerId = String(viewer.id);
      const isHostOrOwner =
        String(game.host_id || '') === viewerId ||
        String(groupObj?.owner_id || '') === viewerId;
      if (!isHostOrOwner) {
        const { data: membership, error: memErr } = await supabase
          .from('commander_home_members')
          .select('id, status')
          .eq('group_id', game.group_id)
          .eq('user_id', viewerId)
          .eq('status', 'approved')
          .maybeSingle();
        if (memErr) throw memErr;
        if (!membership) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Group Membership Required To View Private Home Game Reviews' }
          });
        }
      }
    }

    const { data: reviews, error } = await supabase
      .from('commander_home_game_reviews')
      .select(`
        id, game_id, reviewer_id, rating, game_quality, host_rating, location_rating, review_text, is_edited, created_at, updated_at,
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

  // Left out or null means the player gave no stars there.
  const categories = {};
  for (const column of CATEGORY_COLUMNS) {
    const stars = req.body?.[column];
    if (stars === undefined || stars === null) continue;
    if (!wholeStars(stars)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_RATING', message: 'Category Ratings Must Be 1-5' }
      });
    }
    categories[column] = stars;
  }

  try {
    // Row security asks for a finished game that somebody else hosted. This
    // route writes with the service role, which skips it, so it asks here.
    const { data: game, error: gameErr } = await getSupabase()
      .from('commander_home_games')
      .select('id, host_id, status')
      .eq('id', eventId)
      .maybeSingle();
    if (gameErr) throw gameErr;
    if (!game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Home Game Not Found' }
      });
    }
    if (String(game.host_id) === String(player_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'HOST_CANNOT_REVIEW', message: 'You Hosted This Game, So You Cannot Review It' }
      });
    }
    if (game.status !== 'completed') {
      return res.status(409).json({
        success: false,
        error: { code: 'GAME_NOT_FINISHED', message: 'You Can Review This Game Once It Is Finished' }
      });
    }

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
      .select('response, checked_in_at')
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

    // A host who checks players in has said who came: a player who was not
    // checked in did not. A game with no check-ins at all goes by the replies.
    if (!rsvp.checked_in_at) {
      const { data: arrivals, error: arrivalsErr } = await getSupabase()
        .from('commander_home_rsvps')
        .select('id')
        .eq('game_id', eventId)
        .not('checked_in_at', 'is', null)
        .limit(1);
      if (arrivalsErr) throw arrivalsErr;
      if (arrivals?.length) {
        return res.status(403).json({
          success: false,
          error: { code: 'NOT_ATTENDED', message: 'Only Players Checked In At This Game Can Review It' }
        });
      }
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
        ...categories,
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

async function handleUpdate(req, res, eventId, _user) {
  const { rating } = req.body || {};
  const text = req.body?.review_text ?? req.body?.comment;
  const updates = { is_edited: true, updated_at: new Date().toISOString() };

  if (rating !== undefined) {
    if (!Number.isInteger(Number(rating)) || typeof rating === 'boolean' || rating < 1 || rating > 5) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_RATING', message: 'Rating Must Be 1-5' }
      });
    }
    updates.rating = Number(rating);
  }

  if (text !== undefined) {
    if (text !== null && (typeof text !== 'string' || text.length > 2000)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_COMMENT', message: 'Review Must Be Text Of At Most 2000 Characters' }
      });
    }
    updates.review_text = (text || '').trim() || null;
  }

  for (const column of CATEGORY_COLUMNS) {
    const stars = req.body?.[column];
    if (stars === undefined) continue;
    if (stars !== null && !wholeStars(stars)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_RATING', message: 'Category Ratings Must Be 1-5' }
      });
    }
    updates[column] = stars;
  }

  try {
    const { data: updated, error } = await getSupabase()
      .from('commander_home_game_reviews')
      .update(updates)
      .eq('game_id', eventId)
      .eq('reviewer_id', _user.id)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!updated) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Review Not Found For Your Account' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { review: { ...updated, comment: updated.review_text } }
    });
  } catch (error) {
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Review' }
    });
  }
}

async function handleDelete(req, res, eventId, _user) {
  const reviewId = req.body?.review_id || req.query?.review_id || null;
  try {
    let query = getSupabase()
      .from('commander_home_game_reviews')
      .delete()
      .eq('game_id', eventId)
      .eq('reviewer_id', _user.id);
    if (reviewId) {
      query = query.eq('id', reviewId);
    }
    const { data: removed, error } = await query.select('id');
    if (error) throw error;
    if (!Array.isArray(removed) || removed.length === 0) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Review Not Found For Your Account' }
      });
    }
    return res.status(200).json({ success: true, data: { deleted_id: removed[0].id } });
  } catch (error) {
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Delete Review' }
    });
  }
}
