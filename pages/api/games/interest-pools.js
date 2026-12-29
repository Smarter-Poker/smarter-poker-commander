/**
 * Smart "Game-Starter" Player Interest Pools API (#26)
 *
 * GET  /api/commander/games/interest-pools?venue_id=<id>
 *      Returns active `'gathering'` and `'launching'` `commander_game_interest_pools`
 *      for `venue_id` with commitment counts, masked participant aliases (or full
 *      details for verified same-venue staff), and `my_commitment` when a Bearer
 *      player token is present.
 *
 * POST /api/commander/games/interest-pools
 *   - `action: 'create_pool'`: Staff (`WAITLIST_ROLES`) or authenticated player
 *     (rate-limited, RG self-exclusion & `payment_hold` checked) creates a pool
 *     (`game_type`, `stakes`, `target_players` default 8, `hold_window_minutes` default 15).
 *   - `action: 'commit'` / `'withdraw'` / `'lock_seat'`: Player Bearer action;
 *     enforces RG self-exclusion (`checkPlayerSelfExclusion`) and `payment_hold`.
 *     When active commitments reach `target_players` on a `'gathering'` pool,
 *     atomically transitions the pool to `'launching'`, stamps
 *     `launch_blast_sent_at = now()` & `lock_expires_at = now() + hold_window_minutes`,
 *     and queues `commander_notifications` (`notification_type: 'called_for_seat'`)
 *     to all committed players!
 *   - `action: 'launch_table'`: Staff (`WAITLIST_ROLES`) opens a real
 *     `commander_games` row (`status: 'waiting'`) and seeds `commander_waitlist`
 *     rows in commitment timestamp order for locked/interested players, marking
 *     the pool `'launched'` (`launched_game_id`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { shortDisplayName } from '../../../src/lib/commander/deviceCredential';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const DEFAULT_TARGET_PLAYERS = 8;
export const DEFAULT_HOLD_WINDOW_MINUTES = 15;
export const MAX_OPEN_POOLS_PER_PLAYER = 2;

const ACTIVE_COMMITMENT_STATUSES = ['interested', 'seat_locked'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/interest-pools');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parsePositiveInt(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const str = String(val).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

async function resolvePlayerIdentityAndRg(supabase, venueId, user, fallbackBody = {}) {
  const [{ data: member, error: memberErr }, { data: profile, error: profileErr }] = await Promise.all([
    supabase
      .from('commander_members')
      .select('id, user_id, venue_id, first_name, last_name, phone, email, membership_status, payment_hold, payment_hold_reason, notes')
      .eq('venue_id', venueId)
      .eq('user_id', user.id)
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('id, display_name, full_name')
      .eq('id', user.id)
      .maybeSingle(),
  ]);
  if (memberErr) console.warn('[games/interest-pools] member lookup warning:', memberErr.message);
  if (profileErr) console.warn('[games/interest-pools] profile lookup warning:', profileErr.message);

  if (member?.payment_hold === true) {
    return {
      error: {
        status: 403,
        code: 'PAYMENT_HOLD',
        message: member.payment_hold_reason || 'Account Has An Active Payment Hold - Please Visit The Cage',
      },
    };
  }

  const excl = await checkPlayerSelfExclusion(supabase, {
    venueId,
    playerId: user.id,
    memberId: member?.id || null,
    playerPhone: member?.phone || fallbackBody.player_phone || null,
    playerEmail: member?.email || user.email || null,
  });

  if (!excl || excl.unavailable) {
    return {
      error: {
        status: 503,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      },
    };
  }
  if (excl.excluded) {
    return {
      error: {
        status: 403,
        code: 'SELF_EXCLUDED',
        message: excl.reason || 'Player Is Currently Self-Excluded',
      },
    };
  }

  const memberName = member
    ? [member.first_name, member.last_name].filter(Boolean).join(' ').trim()
    : '';
  const profileName = String(profile?.full_name || profile?.display_name || '').trim();
  const bodyName = typeof fallbackBody.player_name === 'string' ? fallbackBody.player_name.trim().slice(0, 80) : '';
  const playerName = memberName || profileName || bodyName || 'Player';
  const playerPhone = member?.phone
    || (typeof fallbackBody.player_phone === 'string' && fallbackBody.player_phone.trim()
        ? fallbackBody.player_phone.trim().slice(0, 24)
        : null);

  return {
    member: member || null,
    playerName,
    playerPhone,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return await handleGet(req, res);
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      return await handlePost(req, res);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[games/interest-pools] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res) {
  let staff = null;
  let user = null;

  if (req.headers?.['x-staff-session']) {
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* optional */ }
  }

  if (req.headers?.authorization) {
    try {
      user = await getUser(req, res);
    } catch {
      user = null;
    }
  }

  const rawVenue = req.query?.venue_id ?? staff?.venue_id;
  const venueId = parsePositiveInt(rawVenue);
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
    });
  }

  if (staff && denyCrossVenue(res, staff, { venue_id: venueId }, 'Game Interest Pools')) return;

  const supabase = getSupabase();
  const { data: pools, error: poolsErr } = await supabase
    .from('commander_game_interest_pools')
    .select('*')
    .eq('venue_id', venueId)
    .in('status', ['gathering', 'launching'])
    .order('created_at', { ascending: false })
    .limit(50);

  if (poolsErr) {
    console.warn('[games/interest-pools] GET pools error:', poolsErr.message || poolsErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Interest Pools' },
    });
  }

  const poolList = Array.isArray(pools) ? pools : [];
  if (poolList.length === 0) {
    return res.status(200).json({
      success: true,
      data: { pools: [] },
    });
  }

  const poolIds = poolList.map((p) => p.id);
  const { data: commitments, error: commErr } = await supabase
    .from('commander_game_interest_commitments')
    .select('id, pool_id, venue_id, player_id, member_id, player_name, player_phone, status, locked_at, created_at')
    .eq('venue_id', venueId)
    .in('pool_id', poolIds)
    .order('created_at', { ascending: true })
    .limit(1000);

  if (commErr) {
    console.warn('[games/interest-pools] GET commitments error:', commErr.message || commErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Pool Commitments' },
    });
  }

  const isSameVenueStaff = Boolean(staff && String(staff.venue_id) === String(venueId));
  const commitsByPool = new Map();
  for (const c of Array.isArray(commitments) ? commitments : []) {
    const key = String(c.pool_id);
    if (!commitsByPool.has(key)) commitsByPool.set(key, []);
    commitsByPool.get(key).push(c);
  }

  const shapedPools = poolList.map((pool) => {
    const allForPool = commitsByPool.get(String(pool.id)) || [];
    const active = allForPool.filter((c) => ACTIVE_COMMITMENT_STATUSES.includes(c.status));
    const lockedCount = active.filter((c) => c.status === 'seat_locked').length;

    const myCommitmentRow = user?.id
      ? allForPool.find((c) => c.player_id && String(c.player_id) === String(user.id)) || null
      : null;

    const participants = active.map((c) => (
      isSameVenueStaff
        ? {
            id: c.id,
            player_id: c.player_id || null,
            member_id: c.member_id || null,
            player_name: c.player_name,
            player_phone: c.player_phone || null,
            status: c.status,
            locked_at: c.locked_at || null,
            created_at: c.created_at,
          }
        : {
            alias: shortDisplayName(c.player_name, 'Player'),
            status: c.status,
            locked_at: c.locked_at || null,
            created_at: c.created_at,
          }
    ));

    return {
      ...pool,
      committed_count: active.length,
      locked_count: lockedCount,
      spots_remaining: Math.max(0, (Number(pool.target_players) || DEFAULT_TARGET_PLAYERS) - active.length),
      participants,
      ...(user?.id ? {
        my_commitment: myCommitmentRow
          ? {
              id: myCommitmentRow.id,
              status: myCommitmentRow.status,
              locked_at: myCommitmentRow.locked_at || null,
              created_at: myCommitmentRow.created_at,
            }
          : null,
      } : {}),
    };
  });

  return res.status(200).json({
    success: true,
    data: { pools: shapedPools },
  });
}

async function handlePost(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawAction = String(body.action || '').trim().toLowerCase();
  const action = rawAction === 'propose'
    ? 'create_pool'
    : rawAction === 'join'
      ? 'commit'
      : rawAction;

  let staff = null;
  let user = null;

  if (req.headers?.['x-staff-session']) {
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* check player bearer */ }
  }

  if (req.headers?.authorization) {
    try {
      user = await getUser(req, res);
    } catch {
      user = null;
    }
  }

  if (!staff && !user?.id) {
    return res.status(401).json({
      success: false,
      error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' },
    });
  }

  const supabase = getSupabase();

  if (action === 'create_pool') {
    const rawVenue = body.venue_id ?? staff?.venue_id;
    const venueId = parsePositiveInt(rawVenue);
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
      });
    }

    if (staff) {
      if (denyUnlessRole(res, staff, WAITLIST_ROLES, 'Creating Game Interest Pools')) return;
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Game Interest Pool')) return;
    } else {
      const rgCheck = await resolvePlayerIdentityAndRg(supabase, venueId, user, body);
      if (rgCheck.error) {
        return res.status(rgCheck.error.status).json({
          success: false,
          error: { code: rgCheck.error.code, message: rgCheck.error.message },
        });
      }

      // Per-player rate limit & open-pool cap to prevent spam
      const { data: openPlayerPools, error: openPoolsErr } = await supabase
        .from('commander_game_interest_pools')
        .select('id')
        .eq('venue_id', venueId)
        .eq('created_by', user.id)
        .in('status', ['gathering', 'launching'])
        .limit(MAX_OPEN_POOLS_PER_PLAYER + 1);
      if (openPoolsErr) console.warn('[games/interest-pools] open pool cap check warning:', openPoolsErr.message);
      if (Array.isArray(openPlayerPools) && openPlayerPools.length >= MAX_OPEN_POOLS_PER_PLAYER) {
        return res.status(429).json({
          success: false,
          error: {
            code: 'POOL_LIMIT_REACHED',
            message: `You Can Only Create Up To ${MAX_OPEN_POOLS_PER_PLAYER} Open Interest Pools At One Venue`,
          },
        });
      }
    }

    const gameType = typeof body.game_type === 'string' ? body.game_type.trim().slice(0, 32) : '';
    const stakes = typeof body.stakes === 'string' ? body.stakes.trim().slice(0, 32) : '';
    if (gameType.length < 2 || stakes.length < 1) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'game_type And stakes Are Required' },
      });
    }

    const targetPlayers = body.target_players === undefined
      ? DEFAULT_TARGET_PLAYERS
      : Number(body.target_players);
    if (!Number.isInteger(targetPlayers) || targetPlayers < 2 || targetPlayers > 30) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TARGET_PLAYERS', message: 'target_players Must Be An Integer Between 2 And 30' },
      });
    }

    const holdWindowMinutes = body.hold_window_minutes === undefined
      ? DEFAULT_HOLD_WINDOW_MINUTES
      : Number(body.hold_window_minutes);
    if (!Number.isInteger(holdWindowMinutes) || holdWindowMinutes < 5 || holdWindowMinutes > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_HOLD_WINDOW', message: 'hold_window_minutes Must Be An Integer Between 5 And 120' },
      });
    }

    const title = typeof body.title === 'string' && body.title.trim()
      ? body.title.trim().slice(0, 120)
      : `${stakes} ${gameType.toUpperCase()}`;
    const notes = typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim().slice(0, 400)
      : null;
    const scheduledFor = body.scheduled_for && !Number.isNaN(Date.parse(String(body.scheduled_for)))
      ? new Date(String(body.scheduled_for)).toISOString()
      : null;

    const nowIso = new Date().toISOString();
    const creatorUuid = user?.id || staff?.user_id || staff?.linked_user_id || null;

    const { data: createdPool, error: createErr } = await supabase
      .from('commander_game_interest_pools')
      .insert({
        venue_id: venueId,
        game_type: gameType,
        stakes,
        title,
        target_players: targetPlayers,
        scheduled_for: scheduledFor,
        hold_window_minutes: holdWindowMinutes,
        status: 'gathering',
        notes,
        created_by: creatorUuid,
        updated_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (createErr || !createdPool) {
      console.warn('[games/interest-pools] create_pool failed:', createErr?.message || createErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Interest Pool' },
      });
    }

    return res.status(201).json({
      success: true,
      data: {
        pool: {
          ...createdPool,
          committed_count: 0,
          locked_count: 0,
          spots_remaining: targetPlayers,
        },
      },
    });
  }

  if (action === 'commit' || action === 'withdraw' || action === 'lock_seat') {
    if (!user?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'PLAYER_AUTH_REQUIRED', message: 'Player Sign-In Required To Manage Seat Commitment' },
      });
    }

    const poolId = String(body.pool_id || '').trim();
    if (!poolId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'pool_id Is Required' },
      });
    }

    const { data: pool, error: poolErr } = await supabase
      .from('commander_game_interest_pools')
      .select('*')
      .eq('id', poolId)
      .maybeSingle();

    if (poolErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Interest Pool' },
      });
    }
    if (!pool) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Interest Pool Not Found' },
      });
    }

    if (action === 'withdraw') {
      const { data: existingCommit, error: existWithdrawErr } = await supabase
        .from('commander_game_interest_commitments')
        .select('*')
        .eq('pool_id', pool.id)
        .eq('player_id', user.id)
        .maybeSingle();
      if (existWithdrawErr) console.warn('[games/interest-pools] withdraw lookup warning:', existWithdrawErr.message);

      if (!existingCommit) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'No Active Commitment Found For This Pool' },
        });
      }

      const { data: withdrawn, error: wErr } = await supabase
        .from('commander_game_interest_commitments')
        .update({ status: 'withdrawn', locked_at: null })
        .eq('id', existingCommit.id)
        .eq('pool_id', pool.id)
        .select()
        .maybeSingle();

      if (wErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Withdraw Commitment' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { commitment: withdrawn, pool_id: pool.id },
      });
    }

    // RG self-exclusion & payment_hold enforcement for 'commit' and 'lock_seat'
    const identity = await resolvePlayerIdentityAndRg(supabase, pool.venue_id, user, body);
    if (identity.error) {
      return res.status(identity.error.status).json({
        success: false,
        error: { code: identity.error.code, message: identity.error.message },
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (action === 'lock_seat') {
      if (pool.status !== 'launching') {
        return res.status(409).json({
          success: false,
          error: { code: 'POOL_NOT_LAUNCHING', message: 'Seats Can Only Be Locked Once The Pool Enters Launching State' },
        });
      }
      if (pool.lock_expires_at && Date.parse(String(pool.lock_expires_at)) <= nowMs) {
        return res.status(409).json({
          success: false,
          error: { code: 'LOCK_WINDOW_EXPIRED', message: 'Seat-Lock Hold Window Has Expired' },
        });
      }
    } else if (!['gathering', 'launching'].includes(pool.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'POOL_CLOSED', message: 'This Interest Pool Is No Longer Gathering Players' },
      });
    }

    const { data: existingCommit, error: existCommitErr } = await supabase
      .from('commander_game_interest_commitments')
      .select('*')
      .eq('pool_id', pool.id)
      .eq('player_id', user.id)
      .maybeSingle();
    if (existCommitErr) console.warn('[games/interest-pools] existing commit lookup warning:', existCommitErr.message);

    const nextCommitStatus = action === 'lock_seat'
      ? 'seat_locked'
      : (existingCommit?.status === 'seat_locked' ? 'seat_locked' : 'interested');

    let savedCommitment = null;
    if (existingCommit) {
      const { data: updRow, error: updErr } = await supabase
        .from('commander_game_interest_commitments')
        .update({
          status: nextCommitStatus,
          member_id: identity.member?.id || existingCommit.member_id || null,
          player_name: identity.playerName,
          player_phone: identity.playerPhone,
          ...(nextCommitStatus === 'seat_locked' ? { locked_at: existingCommit.locked_at || nowIso } : {}),
        })
        .eq('id', existingCommit.id)
        .eq('pool_id', pool.id)
        .select()
        .maybeSingle();
      if (updErr || !updRow) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Commitment' },
        });
      }
      savedCommitment = updRow;
    } else {
      const { data: insRow, error: insErr } = await supabase
        .from('commander_game_interest_commitments')
        .insert({
          pool_id: pool.id,
          venue_id: pool.venue_id,
          player_id: user.id,
          member_id: identity.member?.id || null,
          player_name: identity.playerName,
          player_phone: identity.playerPhone,
          status: nextCommitStatus,
          locked_at: nextCommitStatus === 'seat_locked' ? nowIso : null,
        })
        .select()
        .maybeSingle();
      if (insErr || !insRow) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Record Commitment' },
        });
      }
      savedCommitment = insRow;
    }

    // Check threshold for atomic 'gathering' -> 'launching' transition + blast notifications
    const { data: activeRows, error: activeRowsErr } = await supabase
      .from('commander_game_interest_commitments')
      .select('id, player_id, player_name, status, created_at')
      .eq('pool_id', pool.id)
      .in('status', ACTIVE_COMMITMENT_STATUSES)
      .order('created_at', { ascending: true });
    if (activeRowsErr) console.warn('[games/interest-pools] active rows lookup warning:', activeRowsErr.message);

    const activeList = Array.isArray(activeRows) ? activeRows : [];
    const targetCount = Number(pool.target_players) || DEFAULT_TARGET_PLAYERS;
    let currentPool = pool;
    let autoTransitioned = false;
    let notificationsQueued = 0;

    if (pool.status === 'gathering' && activeList.length >= targetCount) {
      const holdMin = Number(pool.hold_window_minutes) || DEFAULT_HOLD_WINDOW_MINUTES;
      const lockExpiresAt = new Date(nowMs + holdMin * 60_000).toISOString();

      const { data: transitionedPool, error: transErr } = await supabase
        .from('commander_game_interest_pools')
        .update({
          status: 'launching',
          launch_blast_sent_at: nowIso,
          lock_expires_at: lockExpiresAt,
          updated_at: nowIso,
        })
        .eq('id', pool.id)
        .eq('venue_id', pool.venue_id)
        .eq('status', 'gathering')
        .select()
        .maybeSingle();

      if (!transErr && transitionedPool) {
        currentPool = transitionedPool;
        autoTransitioned = true;

        const notifyPayloads = activeList
          .filter((c) => Boolean(c.player_id))
          .map((c) => ({
            venue_id: pool.venue_id,
            player_id: c.player_id,
            notification_type: 'called_for_seat',
            channel: 'in_app',
            status: 'pending',
            title: `${pool.stakes} ${pool.game_type.toUpperCase()} Ready To Launch!`,
            message: `${activeList.length}/${targetCount} Players Committed For ${pool.stakes} ${pool.game_type.toUpperCase()}. Lock Your Seat Within ${holdMin} Minutes!`,
            metadata: {
              pool_id: pool.id,
              game_type: pool.game_type,
              stakes: pool.stakes,
              lock_expires_at: lockExpiresAt,
            },
          }));

        if (notifyPayloads.length > 0) {
          const { data: insertedNotices, error: notifyErr } = await supabase
            .from('commander_notifications')
            .insert(notifyPayloads)
            .select('id');
          if (!notifyErr) {
            notificationsQueued = Array.isArray(insertedNotices) ? insertedNotices.length : notifyPayloads.length;
          }
        }
      } else {
        const { data: rereadPool, error: rereadErr } = await supabase
          .from('commander_game_interest_pools')
          .select('*')
          .eq('id', pool.id)
          .maybeSingle();
        if (rereadErr) console.warn('[games/interest-pools] reread pool warning:', rereadErr.message);
        if (rereadPool) currentPool = rereadPool;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        commitment: savedCommitment,
        pool: {
          ...currentPool,
          committed_count: activeList.length,
          spots_remaining: Math.max(0, targetCount - activeList.length),
        },
        threshold_reached: activeList.length >= targetCount,
        auto_transitioned_to_launching: autoTransitioned,
        notifications_queued: notificationsQueued,
      },
    });
  }

  if (action === 'launch_table') {
    if (!staff) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Staff Session Required To Launch Table From Interest Pool' },
      });
    }
    if (denyUnlessRole(res, staff, WAITLIST_ROLES, 'Launching Interest Pool Table')) return;

    const poolId = String(body.pool_id || '').trim();
    if (!poolId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'pool_id Is Required' },
      });
    }

    const { data: pool, error: poolErr } = await supabase
      .from('commander_game_interest_pools')
      .select('*')
      .eq('id', poolId)
      .maybeSingle();

    if (poolErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Interest Pool' },
      });
    }
    if (!pool) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Interest Pool Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, pool, 'Game Interest Pool')) return;

    if (pool.status === 'launched') {
      return res.status(409).json({
        success: false,
        error: { code: 'POOL_ALREADY_LAUNCHED', message: 'This Interest Pool Has Already Launched A Table' },
      });
    }
    if (!['gathering', 'launching'].includes(pool.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_POOL_STATE', message: `Cannot Launch Table From ${pool.status} Pool` },
      });
    }

    let resolvedTableId = typeof body.table_id === 'string' && body.table_id.trim()
      ? body.table_id.trim()
      : null;
    if (!resolvedTableId && body.table_number != null) {
      const { data: tblRow, error: tblErr } = await supabase
        .from('commander_tables')
        .select('id, venue_id')
        .eq('venue_id', pool.venue_id)
        .eq('table_number', Number(body.table_number))
        .maybeSingle();
      if (tblErr) console.warn('[games/interest-pools] table lookup warning:', tblErr.message);
      if (tblRow?.id) resolvedTableId = tblRow.id;
    }

    const normalizedGameType = String(pool.game_type || 'nlh').trim().toLowerCase().replace(/\s+/g, '_');
    const maxPlayers = Number.isInteger(Number(body.max_players))
      ? Math.min(10, Math.max(2, Number(body.max_players)))
      : 9;
    const minBuyin = Number.isFinite(Number(body.min_buyin)) && Number(body.min_buyin) >= 0
      ? Number(body.min_buyin)
      : 100;
    const maxBuyin = Number.isFinite(Number(body.max_buyin)) && Number(body.max_buyin) >= minBuyin
      ? Number(body.max_buyin)
      : Math.max(minBuyin, 1000);
    const nowIso = new Date().toISOString();

    // 1. Open real commander_games row (status: 'waiting')
    const { data: createdGame, error: gameErr } = await supabase
      .from('commander_games')
      .insert({
        venue_id: pool.venue_id,
        table_id: resolvedTableId,
        game_type: normalizedGameType,
        stakes: pool.stakes,
        status: 'waiting',
        current_players: 0,
        max_players: maxPlayers,
        min_buyin: minBuyin,
        max_buyin: maxBuyin,
      })
      .select()
      .maybeSingle();

    if (gameErr || !createdGame) {
      console.warn('[games/interest-pools] launch_table game insert failed:', gameErr?.message || gameErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Open Game For Interest Pool' },
      });
    }

    // 2. Load locked & interested commitments in strict commitment timestamp order (created_at ASC)
    const { data: commitRows, error: commitRowsErr } = await supabase
      .from('commander_game_interest_commitments')
      .select('*')
      .eq('pool_id', pool.id)
      .in('status', ACTIVE_COMMITMENT_STATUSES)
      .order('created_at', { ascending: true });
    if (commitRowsErr) console.warn('[games/interest-pools] launch commit lookup warning:', commitRowsErr.message);

    const orderedCommitments = (Array.isArray(commitRows) ? commitRows : []).sort((a, b) => {
      const tA = Date.parse(String(a?.created_at || '')) || 0;
      const tB = Date.parse(String(b?.created_at || '')) || 0;
      return tA - tB;
    });

    // Find current max waiting position in the target game queue
    const { data: existingWaitlist, error: waitLookupErr } = await supabase
      .from('commander_waitlist')
      .select('id, player_id, position, game_type, stakes')
      .eq('venue_id', pool.venue_id)
      .in('status', ['waiting', 'called'])
      .limit(500);
    if (waitLookupErr) console.warn('[games/interest-pools] waitlist lookup warning:', waitLookupErr.message);

    const targetStakesKey = normalizeStakesKey(pool.stakes);
    const sameGameExisting = (Array.isArray(existingWaitlist) ? existingWaitlist : []).filter(
      (w) =>
        String(w.game_type || '').trim().toLowerCase() === normalizedGameType
        && normalizeStakesKey(w.stakes) === targetStakesKey
    );

    const alreadyQueuedPlayers = new Set(
      sameGameExisting.map((w) => (w.player_id ? String(w.player_id) : '')).filter(Boolean)
    );
    let nextPosition = sameGameExisting.reduce(
      (mx, w) => Math.max(mx, Number(w.position) || 0),
      0
    ) + 1;

    const waitlistInserts = [];
    const seededCommitIds = [];
    for (const c of orderedCommitments) {
      if (c.player_id && alreadyQueuedPlayers.has(String(c.player_id))) continue;
      if (c.player_id) alreadyQueuedPlayers.add(String(c.player_id));
      seededCommitIds.push(c.id);
      waitlistInserts.push({
        venue_id: pool.venue_id,
        game_id: createdGame.id,
        game_type: normalizedGameType,
        stakes: pool.stakes,
        player_id: c.player_id || null,
        player_name: c.player_name || 'Player',
        player_phone: c.player_phone || null,
        position: nextPosition,
        status: 'waiting',
        signup_method: 'app',
        notes: `[Interest Pool: ${pool.id}]${c.status === 'seat_locked' ? ' [Seat Locked]' : ''}`,
      });
      nextPosition += 1;
    }

    let seededWaitlist = [];
    if (waitlistInserts.length > 0) {
      const { data: insertedWl, error: wlErr } = await supabase
        .from('commander_waitlist')
        .insert(waitlistInserts)
        .select();
      if (wlErr) {
        console.warn('[games/interest-pools] waitlist seed failed:', wlErr.message || wlErr);
      } else if (Array.isArray(insertedWl)) {
        seededWaitlist = insertedWl;
      }
    }

    if (seededCommitIds.length > 0) {
      const { error: commitUpdErr } = await supabase
        .from('commander_game_interest_commitments')
        .update({ status: 'seated' })
        .in('id', seededCommitIds)
        .eq('pool_id', pool.id);
      if (commitUpdErr) console.warn('[games/interest-pools] seated commit update warning:', commitUpdErr.message);
    }

    const { data: updatedPool, error: poolUpdErr } = await supabase
      .from('commander_game_interest_pools')
      .update({
        status: 'launched',
        launched_game_id: createdGame.id,
        updated_at: nowIso,
      })
      .eq('id', pool.id)
      .eq('venue_id', pool.venue_id)
      .select()
      .maybeSingle();

    if (poolUpdErr) {
      console.warn('[games/interest-pools] pool status update warning:', poolUpdErr.message || poolUpdErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        pool: updatedPool || { ...pool, status: 'launched', launched_game_id: createdGame.id },
        game: createdGame,
        seeded_waitlist: seededWaitlist,
        seeded_count: seededWaitlist.length,
      },
    });
  }

  return res.status(400).json({
    success: false,
    error: {
      code: 'INVALID_ACTION',
      message: 'Action Must Be One Of: Create Pool, Commit, Withdraw, Lock Seat, Or Launch Table',
    },
  });
}
