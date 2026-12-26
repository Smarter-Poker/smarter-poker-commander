/**
 * Squad Invite Link API
 * GET  /api/commander/squads/join/:code - Look up a squad by invite code
 * POST /api/commander/squads/join/:code - Join the squad as the verified user
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser, getUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('squads/join/[code]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const CLOSED_STATUSES = ['disbanded', 'closed'];
export const SQUAD_INVITE_CODE_RE = /^[A-Z0-9-]{4,16}$/;

export function normalizeSquadInviteCode(code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized || !SQUAD_INVITE_CODE_RE.test(normalized)) return null;
  return normalized;
}

async function checkSquadCodeGuessBudget(supabase, { identifier, identifierType }) {
  try {
    const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
      p_identifier: identifier,
      p_endpoint: 'squads/join-code:guess',
      p_max_requests: 20,
      p_window_minutes: 10,
      p_lockout_minutes: 15,
      p_identifier_type: identifierType,
    });
    if (error || !data || typeof data.allowed !== 'boolean') {
      return { unavailable: true };
    }
    if (data.allowed === false) {
      return { allowed: false, retryAfter: Math.max(1, Number(data.retry_after) || 900) };
    }
    return { allowed: true };
  } catch {
    return { unavailable: true };
  }
}

async function findSquadByCode(normalizedCode) {
  if (!normalizedCode) return null;

  const { data: squad, error } = await getSupabase()
    .from('commander_waitlist_groups')
    .select('id, name, game_type, stakes, venue_id, max_size, is_private, invite_code, group_status, leader_id')
    .eq('invite_code', normalizedCode)
    .maybeSingle();

  if (error) {
    console.warn('Squad invite lookup error:', error);
    throw error;
  }
  return squad || null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    // H-36: Validate strict alphanumeric+hyphen invite code format (rejects %, _, wildcards)
    const normalizedCode = normalizeSquadInviteCode(req.query?.code);
    if (!normalizedCode) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_INVITE_CODE', message: 'Invalid Squad Invite Code Format' }
      });
    }

    if (req.method === 'GET') {
      return handleLookup(req, res, normalizedCode);
    }
    return handleJoin(req, res, normalizedCode);

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleLookup(req, res, normalizedCode) {
  try {
    const supabase = getSupabase();
    const ip = String(trustedClientAddress(req) || 'unknown').trim().slice(0, 64);
    const budget = await checkSquadCodeGuessBudget(supabase, {
      identifier: `ip:${ip}`,
      identifierType: 'ip',
    });
    if (budget.unavailable) {
      return res.status(503).json({
        success: false,
        error: { code: 'LIMIT_CHECK_UNAVAILABLE', message: 'Invite Verification Temporarily Unavailable' }
      });
    }
    if (!budget.allowed) {
      res.setHeader('Retry-After', String(budget.retryAfter));
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too Many Invite Code Attempts. Try Again Later.' }
      });
    }

    const squad = await findSquadByCode(normalizedCode);

    if (!squad || CLOSED_STATUSES.includes(squad.group_status)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Invite Link Is Invalid Or Expired' }
      });
    }

    const { data: members, error: membersErr } = await supabase
      .from('commander_waitlist_group_members')
      .select('id, player_id, member_status')
      .eq('group_id', squad.id);
    if (membersErr) {
      console.error('[squads/join/[code]] member lookup error:', membersErr.message || membersErr);
      throw membersErr;
    }

    // H-36 / M-24: Private squads require verified creator or member auth on GET
    if (squad.is_private === true) {
      const viewer = await getUser(req, res);
      if (!viewer?.id) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Sign In To View This Private Squad' }
        });
      }
      const viewerId = String(viewer.id);
      const isCreatorOrMember =
        String(squad.leader_id) === viewerId ||
        (squad.created_by && String(squad.created_by) === viewerId) ||
        (members || []).some(
          (m) =>
            String(m.player_id) === viewerId &&
            !['removed', 'declined', 'left'].includes(String(m.member_status || '').toLowerCase())
        );
      if (!isCreatorOrMember) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Private Squad Membership Required' }
        });
      }
    }

    const memberCount = (members || []).filter(
      (m) => !['removed', 'declined', 'left'].includes(String(m.member_status || '').toLowerCase())
    ).length;

    return res.status(200).json({
      success: true,
      data: {
        squad: {
          id: squad.id,
          name: squad.name,
          game_type: squad.game_type,
          stakes: squad.stakes,
          venue_id: squad.venue_id,
          max_size: squad.max_size,
          member_count: memberCount,
          group_status: squad.group_status
        }
      }
    });
  } catch (error) {
    console.warn('Squad invite lookup error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Look Up Invite' }
    });
  }
}

async function handleJoin(req, res, normalizedCode) {
  // Identity comes from the verified session user, never the request body.
  const user = await guardUser(req, res);
  if (!user) return;

  try {
    const supabase = getSupabase();
    const budget = await checkSquadCodeGuessBudget(supabase, {
      identifier: `user:${String(user.id).toLowerCase()}`,
      identifierType: 'user',
    });
    if (budget.unavailable) {
      return res.status(503).json({
        success: false,
        error: { code: 'LIMIT_CHECK_UNAVAILABLE', message: 'Invite Verification Temporarily Unavailable' }
      });
    }
    if (!budget.allowed) {
      res.setHeader('Retry-After', String(budget.retryAfter));
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too Many Invite Code Attempts. Try Again Later.' }
      });
    }

    const squad = await findSquadByCode(normalizedCode);

    if (!squad || CLOSED_STATUSES.includes(squad.group_status)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Invite Link Is Invalid Or Expired' }
      });
    }

    const { data: members, error: membersError } = await getSupabase()
      .from('commander_waitlist_group_members')
      .select('id, player_id, member_status')
      .eq('group_id', squad.id);

    if (membersError) throw membersError;

    const existing = (members || []).find(m => String(m.player_id) === String(user.id));
    if (existing) {
      // An invited player following the link accepts the invitation.
      if (existing.member_status === 'invited') {
        const { error: acceptError } = await getSupabase()
          .from('commander_waitlist_group_members')
          .update({ member_status: 'active' })
          .eq('id', existing.id);
        if (acceptError) throw acceptError;
        const acceptedBody = { success: true, data: { squad_id: squad.id } };
        return res.status(200).json(acceptedBody);
      }
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_MEMBER', message: 'Already In This Squad' }
      });
    }

    // Capacity check vs max_size
    const activeCount = (members || []).filter(
      m => !['removed', 'declined', 'left'].includes(m.member_status)
    ).length;
    if (squad.max_size && activeCount >= squad.max_size) {
      return res.status(400).json({
        success: false,
        error: { code: 'SQUAD_FULL', message: 'Squad Is Full' }
      });
    }

    const { error: insertError } = await getSupabase()
      .from('commander_waitlist_group_members')
      .insert({
        group_id: squad.id,
        player_id: user.id,
        member_status: 'active'
      });

    if (insertError) throw insertError;

    return res.status(200).json({
      success: true,
      data: { squad_id: squad.id }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Squad invite join error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Join Squad' }
    });
  }
}
