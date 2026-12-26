/**
 * Venue Reviews API
 * GET /api/commander/venues/[id]/reviews - List reviews
 * POST /api/commander/venues/[id]/reviews - Submit a review
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('venues/[id]/reviews');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

async function hasVerifiedVenueHistory(supabase, venueId, userId) {
  const uid = String(userId);
  const [sessRes, memRes, wlRes, tournRes] = await Promise.all([
    supabase
      .from('commander_player_sessions')
      .select('id')
      .eq('venue_id', venueId)
      .eq('player_id', uid)
      .limit(1),
    supabase
      .from('commander_members')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', uid)
      .limit(1),
    supabase
      .from('commander_waitlist')
      .select('id, status, checked_in_at')
      .eq('venue_id', venueId)
      .eq('player_id', uid)
      .limit(20),
    supabase
      .from('commander_tournaments')
      .select('id')
      .eq('venue_id', venueId)
      .limit(100),
  ]);

  if (sessRes.error || memRes.error || wlRes.error || tournRes.error) {
    throw sessRes.error || memRes.error || wlRes.error || tournRes.error;
  }

  if ((sessRes.data || []).length > 0 || (memRes.data || []).length > 0) {
    return true;
  }
  if ((wlRes.data || []).some((w) => w?.status === 'seated' || Boolean(w?.checked_in_at))) {
    return true;
  }
  const tournIds = (tournRes.data || []).map((t) => t.id).filter(Boolean);
  if (tournIds.length > 0) {
    const { data: entries, error: entErr } = await supabase
      .from('commander_tournament_entries')
      .select('id')
      .in('tournament_id', tournIds)
      .eq('player_id', uid)
      .limit(1);
    if (entErr) throw entErr;
    if ((entries || []).length > 0) return true;
  }
  return false;
}

async function recalculateVenueTrustScore(supabase, venueId) {
  const { data: allReviews, error: allReviewsErr } = await supabase
    .from('commander_venue_reviews')
    .select('overall_rating')
    .eq('venue_id', venueId)
    .eq('is_published', true);

  if (allReviewsErr) {
    console.error('[venues/reviews] rating recalculation lookup error:', allReviewsErr.message || allReviewsErr);
    return;
  }
  if (allReviews && allReviews.length > 0) {
    const avgRating = allReviews.reduce((sum, r) => sum + Number(r.overall_rating || 0), 0) / allReviews.length;
    const trustRes = await supabase
      .from('poker_venues')
      .update({ trust_score: parseFloat(avgRating.toFixed(1)) })
      .eq('id', venueId);
    if (trustRes?.error) {
      console.error('[venues/reviews] trust_score update error:', trustRes.error.message || trustRes.error);
    }
    noteWrite(trustRes, 'venues/[id]/reviews:poker_venues.update');
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    if (req.method !== 'GET') { const _u = await guardUser(req, res); if (!_u) return; }

    try {
      const { id } = req.query;

      if (req.method === 'GET') {
        // Public access - no auth required
        const { sort = 'recent' } = req.query;
        // Bounded page (CMD-H, 2026-12-10): `limit` went straight into range().
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
        const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 10000);

        // NOTE: commander_venue_reviews.reviewer_id has no FK to profiles, so a
        // PostgREST embed (`reviewer:reviewer_id (...)`) errors and 500s. Select
        // the review rows directly and join reviewer profiles in a second query.
        let query = getSupabase()
          .from('commander_venue_reviews')
          .select('*', { count: 'exact' })
          .eq('venue_id', id)
          .eq('is_published', true)
              .limit(100);

        if (sort === 'helpful') {
          query = query.order('helpful_count', { ascending: false })
              .limit(100);
        } else if (sort === 'rating_high') {
          query = query.order('overall_rating', { ascending: false })
              .limit(100);
        } else if (sort === 'rating_low') {
          query = query.order('overall_rating', { ascending: true });
        } else {
          query = query.order('created_at', { ascending: false });
        }

        const { data, error, count } = await query
          .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

        if (error) throw error;

        // Batch-load reviewer display info (public: display_name + avatar only).
        const reviewerIds = [...new Set((data || []).map(r => r.reviewer_id).filter(Boolean))];
        const reviewerMap = {};
        if (reviewerIds.length > 0) {
          const { data: reviewers, error: reviewersErr } = await getSupabase()
            .from('profiles')
            .select('id, display_name, avatar_url')
            .in('id', reviewerIds);
          if (reviewersErr) {
            console.error('[venues/reviews] reviewers lookup error:', reviewersErr.message || reviewersErr);
          }
          (reviewers || []).forEach(p => { reviewerMap[p.id] = p; });
        }

        const reviews = (data || []).map(r => ({
          ...r,
          reviewer: reviewerMap[r.reviewer_id] || null
        }));

        return res.status(200).json({
          success: true,
          data: {
            reviews,
            total: count,
            limit: parseInt(limit),
            offset: parseInt(offset)
          }
        });
      }

      if (req.method === 'POST') {
        const authHeader = req.headers.authorization;
        if (!authHeader) {
          return res.status(401).json({
            success: false,
            error: { code: 'AUTH_REQUIRED', message: 'Login Required To Submit Review' }
          });
        }

        const token = authHeader.replace('Bearer ', '');
        const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
        const user = authData?.user;

        if (authError || !user) {
          return res.status(401).json({
            success: false,
            error: { code: 'INVALID_TOKEN', message: 'Invalid Token' }
          });
        }

        const {
          overall_rating,
          game_selection_rating,
          staff_rating,
          atmosphere_rating,
          food_rating,
          title,
          content,
          visit_date,
          games_played
        } = req.body || {};

        const reviewError = venueReviewFieldError(req.body || {});
        if (reviewError) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: reviewError } });
        }
        if (!overall_rating || overall_rating < 1 || overall_rating > 5) {
          return res.status(400).json({
            success: false,
            error: { code: 'INVALID_RATING', message: 'Overall Rating (1-5) Required' }
          });
        }

        // M-26: Require verified venue check-in / session / member history before allowing
        // a review to be published or mutate poker_venues.trust_score.
        const verifiedVisit = await hasVerifiedVenueHistory(getSupabase(), id, user.id);
        if (!verifiedVisit) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'VERIFIED_VISIT_REQUIRED',
              message: 'Verified Check-In, Session, Or Club Membership At This Venue Is Required To Submit A Review'
            }
          });
        }

        // Check if user already reviewed this venue
        const { data: existing, error: existingErr } = await getSupabase()
          .from('commander_venue_reviews')
          .select('id')
          .eq('venue_id', id)
          .eq('reviewer_id', user.id)
          .maybeSingle();

        if (existingErr) {
          console.error('[venues/reviews] existing review check error:', existingErr.message || existingErr);
          throw existingErr;
        }

        if (existing) {
          // Update existing review
          const { data, error } = await getSupabase()
            .from('commander_venue_reviews')
            .update({
              overall_rating,
              game_selection_rating,
              staff_rating,
              atmosphere_rating,
              food_rating,
              title,
              content,
              visit_date,
              games_played,
              updated_at: new Date().toISOString()
            })
            .eq('id', existing.id)
            .select()
            .maybeSingle();

          if (error) throw error;

          await recalculateVenueTrustScore(getSupabase(), id);

          return res.status(200).json({
            success: true,
            data: { review: data, updated: true }
          });
        }

        // Create new review
        const { data, error } = await getSupabase()
          .from('commander_venue_reviews')
          .insert({
            venue_id: id,
            reviewer_id: user.id,
            overall_rating,
            game_selection_rating,
            staff_rating,
            atmosphere_rating,
            food_rating,
            title,
            content,
            visit_date,
            games_played,
            is_published: true
          })
          .select()
          .maybeSingle();

        if (error) throw error;

        await recalculateVenueTrustScore(getSupabase(), id);

        return res.status(201).json({
          success: true,
          data: { review: data }
        });
      }

      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET And POST Allowed' }
      });
    } catch (error) {
      console.warn('Venue reviews API error:', error);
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

// Bounds on a public room review (CMD-H, 2026-12-10): any signed-in player can
// write one and it moves the room's public trust score. Sub-ratings, text and
// the games list were stored as sent. Pure.
export function venueReviewFieldError(b) {
  const rating = (v, required) => {
    if (v === undefined || v === null || v === '') return !required;
    const n = Number(v);
    return (typeof v === 'number' || typeof v === 'string') && Number.isInteger(n) && n >= 1 && n <= 5;
  };
  if (!rating(b.overall_rating, true)) return 'Overall Rating (1-5) Required';
  for (const key of ['game_selection_rating', 'staff_rating', 'atmosphere_rating', 'food_rating']) {
    if (!rating(b[key], false)) return 'Ratings Must Be Whole Numbers From 1 To 5';
  }
  if (b.title !== undefined && b.title !== null && (typeof b.title !== 'string' || b.title.length > 120)) return 'Title Is Too Long';
  if (b.content !== undefined && b.content !== null && (typeof b.content !== 'string' || b.content.length > 5000)) return 'Review Is Too Long';
  if (b.visit_date !== undefined && b.visit_date !== null && b.visit_date !== ''
      && (typeof b.visit_date !== 'string' || b.visit_date.length > 40 || Number.isNaN(Date.parse(b.visit_date)))) return 'Invalid Visit Date';
  if (b.games_played !== undefined && b.games_played !== null) {
    const g = b.games_played;
    const okList = Array.isArray(g) && g.length <= 20 && g.every((x) => typeof x === 'string' && x.length <= 40);
    const okText = typeof g === 'string' && g.length <= 200;
    if (!okList && !okText) return 'Games Played Must Be A Short List';
  }
  return null;
}
