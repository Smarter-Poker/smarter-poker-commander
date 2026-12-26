/**
 * Player Reputation API
 * GET  /api/commander/reputation?player_id=X - Get venue-scoped player reputation score & reviews
 * GET  /api/commander/reputation?venue_id=X  - Get all reviewed player scores for venue (resolves members + profiles)
 * POST /api/commander/reputation             - Submit a staff reputation review for any club member
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reputation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_CONTEXTS = new Set(['cash_game', 'tournament', 'home_game', 'general']);
// PostgREST returns at most 1000 rows per request on this project.
const VENUE_REVIEW_WINDOW = 1000;

function sanitizeId(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function computeAggregateFromReviews(playerId, reviews) {
  const list = Array.isArray(reviews) ? reviews : [];
  const count = list.length;
  const avg = (field) => {
    const vals = list
      .map((r) => Number(r[field]))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
    return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const relAvg = avg('reliability');
  const sptAvg = avg('sportsmanship');
  const etqAvg = avg('etiquette');
  const comAvg = avg('communication');
  const allAvgs = [relAvg, sptAvg, etqAvg, comAvg].filter((v) => v > 0);
  const overall = allAvgs.length > 0 ? allAvgs.reduce((a, b) => a + b, 0) / allAvgs.length : 0;

  return {
    player_id: playerId,
    overall_score: Math.round(overall * 100) / 100,
    reliability_avg: Math.round(relAvg * 100) / 100,
    sportsmanship_avg: Math.round(sptAvg * 100) / 100,
    etiquette_avg: Math.round(etqAvg * 100) / 100,
    communication_avg: Math.round(comAvg * 100) / 100,
    total_reviews: count
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (security leftovers): any staff role (dealer, cashier,
    // security) read and wrote player reputation. Player Reputation is a
    // manager page (roleAccess.js lists it for no other role; a lower role
    // reaches it with a manager PIN, whose override session carries the
    // manager's role).
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Player Reputation')) return;

    if (req.method === 'GET') return getReputation(req, res, staff);
    if (req.method === 'POST') return submitReview(req, res, staff);

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

async function resolvePlayerNames(supabase, venueId, playerIds) {
  const nameMap = {};
  const memberMetaMap = {};
  if (!playerIds || playerIds.length === 0) return { nameMap, memberMetaMap };

  const uniqueIds = Array.from(new Set(playerIds.filter(Boolean).map(String)));
  if (uniqueIds.length === 0) return { nameMap, memberMetaMap };

  // Query commander_members (by id at this venue) AND profiles so
  // club-only members never appear as "Unknown" (RP-P0-4).
  const [membersByIdRes, profilesRes] = await Promise.all([
    venueId !== null && venueId !== undefined
      ? supabase
          .from('commander_members')
          .select('id, first_name, last_name, member_number, phone')
          .eq('venue_id', venueId)
          .in('id', uniqueIds)
          .limit(500)
      : Promise.resolve({ data: [] }),
    supabase
      .from('profiles')
      .select('id, display_name, full_name')
      .in('id', uniqueIds)
      .limit(500)
  ]);

  for (const p of profilesRes?.data || []) {
    const label = p.display_name || p.full_name || null;
    if (label) nameMap[String(p.id)] = label;
  }

  for (const m of membersByIdRes?.data || []) {
    const full = `${m.first_name || ''} ${m.last_name || ''}`.trim();
    const meta = {
      member_id: m.id,
      member_number: m.member_number || null,
      phone_verified: Boolean(m.phone)
    };
    if (m.id) {
      if (full) nameMap[String(m.id)] = full;
      memberMetaMap[String(m.id)] = meta;
    }
  }

  return { nameMap, memberMetaMap };
}

async function getReputation(req, res, staff) {
  const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
    ? staff.venue_id
    : null;

  if (req.query.venue_id && denyCrossVenue(res, staff, { venue_id: req.query.venue_id }, 'Player Reputation')) {
    return;
  }

  const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
  const rawPlayerId = sanitizeId(req.query.player_id);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 500);
  const supabase = getSupabase();

  try {
    if (!rawPlayerId && (venueId === null || venueId === undefined)) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Player ID Or Venue ID Required' }
      });
    }

    if (rawPlayerId) {
      if (venueId === null || venueId === undefined) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_VENUE_ID', message: 'Venue ID Required' }
        });
      }

      // S2-P1-15 & M-05: Require target player to be a member, session, waitlist, or reviewed patron at caller's venue BEFORE querying global profiles
      const [memberByIdRes, memberByUserRes] = await Promise.all([
        supabase
          .from('commander_members')
          .select('id, user_id, first_name, last_name, member_number, phone')
          .eq('venue_id', venueId)
          .eq('id', rawPlayerId)
          .limit(5),
        supabase
          .from('commander_members')
          .select('id, user_id, first_name, last_name, member_number, phone')
          .eq('venue_id', venueId)
          .in('user_id', [rawPlayerId])
          .limit(5),
      ]);

      if (memberByIdRes.error) throw memberByIdRes.error;
      if (memberByUserRes.error && String(memberByUserRes.error.code || '') !== '42703') {
        throw memberByUserRes.error;
      }

      const memberMatches = [
        ...(Array.isArray(memberByIdRes.data) ? memberByIdRes.data : []),
        ...(Array.isArray(memberByUserRes.data) ? memberByUserRes.data : []),
      ];

      const candidateSet = new Set([rawPlayerId]);
      for (const m of memberMatches) {
        if (m.id) candidateSet.add(String(m.id));
        if (m.user_id) candidateSet.add(String(m.user_id));
      }
      const candidateIds = Array.from(candidateSet);

      // RP-P0-4 & S2-P1-15: Always scope player reviews AND aggregate score strictly to this venue
      let reviewQuery = supabase
        .from('commander_player_reputation')
        .select('id, player_id, venue_id, reliability, sportsmanship, etiquette, communication, comment, context, reviewer_type, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(500);

      if (candidateIds.length === 1) {
        reviewQuery = reviewQuery.eq('player_id', candidateIds[0]);
      } else {
        reviewQuery = reviewQuery.in('player_id', candidateIds);
      }

      const reviewsRes = await reviewQuery;
      if (reviewsRes.error) throw reviewsRes.error;
      const allVenueReviews = reviewsRes.data || [];

      let hasVenueRelationship = memberMatches.length > 0 || allVenueReviews.length > 0;
      if (!hasVenueRelationship) {
        const [tableSessRes, waitlistRes] = await Promise.all([
          supabase
            .from('commander_table_sessions')
            .select('id')
            .eq('venue_id', venueId)
            .in('member_id', candidateIds)
            .limit(1),
          supabase
            .from('commander_waitlist')
            .select('id')
            .eq('venue_id', venueId)
            .in('player_id', candidateIds)
            .limit(1),
        ]);
        if (tableSessRes.error && String(tableSessRes.error.code || '') !== '42703') {
          throw tableSessRes.error;
        }
        if (waitlistRes.error && String(waitlistRes.error.code || '') !== '42703') {
          throw waitlistRes.error;
        }
        let playerSessHit = false;
        if (!(tableSessRes.data?.length > 0) && !(waitlistRes.data?.length > 0)) {
          const pSessRes = await supabase
            .from('commander_player_sessions')
            .select('id')
            .eq('venue_id', venueId)
            .in('player_id', candidateIds)
            .limit(1);
          if (!pSessRes.error && Array.isArray(pSessRes.data) && pSessRes.data.length > 0) {
            playerSessHit = true;
          }
        }
        hasVenueRelationship = Boolean(
          tableSessRes.data?.length > 0
          || waitlistRes.data?.length > 0
          || playerSessHit
        );
      }

      if (!hasVenueRelationship) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'PLAYER_NOT_IN_VENUE',
            message: 'Player Not Found In This Venue',
          },
        });
      }

      const resolvedNames = await resolvePlayerNames(supabase, venueId, candidateIds);
      const venueScore = computeAggregateFromReviews(rawPlayerId, allVenueReviews);
      const resolvedName = candidateIds
        .map((id) => resolvedNames.nameMap[id])
        .find(Boolean) || 'Club Member';

      return res.status(200).json({
        success: true,
        data: {
          score: venueScore,
          player_name: resolvedName,
          recent_reviews: allVenueReviews.slice(0, 25)
        }
      });
    }

    if (venueId !== null && venueId !== undefined) {
      // Get venue reviews so scores, contexts, and counts are strictly scoped to this venue
      const { data: venueReviews, error: reviewsErr } = await supabase
        .from('commander_player_reputation')
        .select('player_id, reliability, sportsmanship, etiquette, communication, context, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(VENUE_REVIEW_WINDOW);

      if (reviewsErr) throw reviewsErr;

      const rows = venueReviews || [];
      if (rows.length === 0) {
        return res.status(200).json({ success: true, data: { scores: [], review_window: VENUE_REVIEW_WINDOW, truncated: false } });
      }

      const reviewsByPlayer = {};
      for (const r of rows) {
        const pid = String(r.player_id);
        if (!reviewsByPlayer[pid]) reviewsByPlayer[pid] = [];
        reviewsByPlayer[pid].push(r);
      }

      const playerIds = Object.keys(reviewsByPlayer).slice(0, limit);
      const resolvedNames = await resolvePlayerNames(supabase, venueId, playerIds);

      // Strictly venue-scoped scores computed from this venue's reviews (no global score leakage)
      const enriched = playerIds.map((pid) => {
        const playerReviews = reviewsByPlayer[pid] || [];
        const computed = computeAggregateFromReviews(pid, playerReviews);
        const contexts = Array.from(new Set(playerReviews.map((r) => r.context || 'general')));
        const latestReviewAt = playerReviews[0]?.created_at || null;
        const meta = resolvedNames.memberMetaMap[pid] || {};

        return {
          ...computed,
          player_id: pid,
          venue_review_count: playerReviews.length,
          contexts,
          latest_review_at: latestReviewAt,
          member_id: meta.member_id || null,
          member_number: meta.member_number || null,
          phone_verified: Boolean(meta.phone_verified),
          player_name: resolvedNames.nameMap[pid] || 'Club Member'
        };
      });

      enriched.sort((a, b) => (Number(b.overall_score) || 0) - (Number(a.overall_score) || 0));

      return res.status(200).json({
        success: true,
        data: {
          scores: enriched,
          review_window: VENUE_REVIEW_WINDOW,
          // Scores are computed from the newest reviews only once a room has
          // logged more than the window; the page says so instead of implying
          // the full history.
          truncated: rows.length >= VENUE_REVIEW_WINDOW || Object.keys(reviewsByPlayer).length > playerIds.length
        }
      });
    }
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[reputation] Get reputation error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Reputation Data' }
    });
  }
}

async function submitReview(req, res, staff) {
  const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
    ? staff.venue_id
    : null;

  if (req.body?.venue_id && denyCrossVenue(res, staff, { venue_id: req.body.venue_id }, 'Player Reputation')) {
    return;
  }

  if (staffVenueId === null) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Venue Context Required To Submit Review' }
    });
  }

  // The roster member chosen in the dialog is the target (commander_members has
  // no platform user column, so a profile id can never match the roster).
  // player_id is still read for a repeat review of an already-listed player.
  const rawTarget = sanitizeId(req.body?.member_id || req.body?.player_id);
  if (!rawTarget) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Player Selection Required' }
    });
  }

  const ratingFields = [
    ['reliability', 'Reliability'],
    ['sportsmanship', 'Sportsmanship'],
    ['etiquette', 'Etiquette'],
    ['communication', 'Communication']
  ];

  const parsedRatings = {};
  let hasAtLeastOneRating = false;
  for (const [field, label] of ratingFields) {
    const val = req.body?.[field];
    if (val === undefined || val === null || val === '') {
      parsedRatings[field] = null;
      continue;
    }
    const num = Number(val);
    if (!Number.isFinite(num) || num < 1 || num > 5) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_RANGE', message: `${label} Must Be Between 1 And 5` }
      });
    }
    parsedRatings[field] = Math.round(num);
    hasAtLeastOneRating = true;
  }

  if (!hasAtLeastOneRating) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_RATINGS', message: 'At Least One Rating Category Required' }
    });
  }

  const rawContext = String(req.body?.context || 'cash_game').toLowerCase();
  const safeContext = VALID_CONTEXTS.has(rawContext) ? rawContext : 'cash_game';
  const safeComment = typeof req.body?.comment === 'string' && req.body.comment.trim()
    ? req.body.comment.trim().slice(0, 1000)
    : null;

  const supabase = getSupabase();

  try {
    // S2-P1-15: Require the target player to belong to this venue's member roster (no arbitrary non-member UUIDs)
    const { data: members, error: memberLookupErr } = await supabase
      .from('commander_members')
      .select('id')
      .eq('venue_id', staffVenueId)
      .eq('id', rawTarget)
      .limit(5);

    if (memberLookupErr) throw memberLookupErr;

    const matched = (members || []).find((m) => String(m.id) === rawTarget) || (members || [])[0];
    if (!matched) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEMBER_NOT_FOUND', message: 'Player Not Found In This Venue' }
      });
    }

    const canonicalPlayerId = matched.id;

    const { data: review, error: reviewErr } = await supabase
      .from('commander_player_reputation')
      .insert({
        player_id: canonicalPlayerId,
        // Room members have no platform profile (migration
        // 20261207210500_commander_reputation_rows_for_room_members.sql).
        member_id: matched.id,
        reviewer_id: staff.id || staff.user_id || null,
        reviewer_type: 'staff',
        venue_id: staffVenueId,
        reliability: parsedRatings.reliability,
        sportsmanship: parsedRatings.sportsmanship,
        etiquette: parsedRatings.etiquette,
        communication: parsedRatings.communication,
        comment: safeComment,
        context: safeContext
      })
      .select()
      .maybeSingle();

    if (reviewErr) throw reviewErr;

    // Recalculate venue-scoped aggregate score for response + global score table
    const [venueReviewsRes, allReviewsRes] = await Promise.all([
      supabase
        .from('commander_player_reputation')
        .select('reliability, sportsmanship, etiquette, communication')
        .eq('venue_id', staffVenueId)
        .eq('player_id', canonicalPlayerId)
        .limit(500),
      supabase
        .from('commander_player_reputation')
        .select('reliability, sportsmanship, etiquette, communication')
        .eq('player_id', canonicalPlayerId)
        .limit(500)
    ]);

    // The review row is already written. Answering 500 from here made staff
    // press Submit again and log the same review twice, so a failed refresh of
    // the derived score is logged and the saved review is still reported.
    if (venueReviewsRes.error) console.warn('[reputation] venue score refresh failed:', venueReviewsRes.error.message || venueReviewsRes.error);
    const venueAggregate = computeAggregateFromReviews(
      canonicalPlayerId,
      venueReviewsRes.error ? [review].filter(Boolean) : venueReviewsRes.data || []
    );

    if (allReviewsRes.error) {
      console.warn('[reputation] score cache refresh skipped:', allReviewsRes.error.message || allReviewsRes.error);
    } else {
      const globalAggregate = computeAggregateFromReviews(canonicalPlayerId, allReviewsRes.data || []);
      const { error: upsertErr } = await supabase
        .from('commander_player_reputation_scores')
        .upsert({
          ...globalAggregate,
          updated_at: new Date().toISOString()
        }, { onConflict: 'player_id' });
      if (upsertErr) console.warn('[reputation] score cache refresh failed:', upsertErr.message || upsertErr);
    }

    return res.status(201).json({
      success: true,
      data: { review, score: venueAggregate }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Submit review error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Submit Review' }
    });
  }
}
