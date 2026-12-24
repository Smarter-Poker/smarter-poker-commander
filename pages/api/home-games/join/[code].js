/**
 * Join Club by Code API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * GET /api/commander/home-games/join/[code] - Get club info by code
 * POST /api/commander/home-games/join/[code] - Join club by code
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { getUser, guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { getUserScopedClient } from '../../../../src/lib/home-games/rpcBridge';
import { respondToMembershipRpcError } from '../../../../src/lib/home-games/membershipRpcError';
import {
  allowsDeclinedReRequest,
  normalizeJoinResult,
  toPublicGroup,
} from '../../../../src/lib/home-games/publicGroupBoundary';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../../src/lib/home-games/homeGamesDbError';
import { joinCodeAccountCaller, joinCodeAddressCaller, joinCodeLookupAllowed } from '../../../../src/lib/home-games/joinCodeGuessBudget';
import { requestAsRelayedClient } from '../../../../src/lib/home-games/relayClientAddress';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/join/[code]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'GET') {
      // A lookup relayed by smarter.poker is counted on the caller's address
      // the relay vouches for, never on smarter.poker's own.
      if (!applyRateLimit(requestAsRelayedClient(req), res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'GET') { const _u = await guardUser(req, res); if (!_u) return; }

    const { code } = req.query;

    if (!code) {
      return res.status(400).json({ error: 'Club Code Required' });
    }

    if (req.method === 'GET') {
      return getClubByCode(req, res, code);
    }

    if (req.method === 'POST') {
      return joinClubByCode(req, res, code);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getClubByCode(req, res, code) {
  try {
    const upperCode = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!upperCode || upperCode.length > 64) {
      return res.status(400).json({ error: 'Invalid Club Code Format' });
    }

    // Try club_code first (6 chars), then invite_code (8 chars)
    let { data: group, error } = await getSupabase()
      .from('commander_home_groups')
      .select(`
        id,
        name,
        description,
        tagline,
        owner_id,
        club_code,
        is_private,
        requires_approval,
        city,
        state,
        default_game_type,
        default_stakes,
        member_count,
        frequency,
        cover_photo_url,
        profile_photo_url,
        created_at,
        settings,
        profiles:owner_id (id, display_name, avatar_url)
      `)
      .or(`club_code.eq.${upperCode},invite_code.eq.${upperCode}`)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      return res.status(404).json({ error: 'Club Not Found. Check The Code And Try Again.' });
    }
    // Wrong codes are counted in Postgres, and a locked caller is refused
    // before it learns whether this code exists
    // (src/lib/home-games/joinCodeGuessBudget.js). A signed-in person is
    // counted by account, so people sharing one address (a card room,
    // smarter.poker's relay) never share an allowance; a signed-out one by
    // their address, which smarter.poker vouches for when it relays.
    const user = await getUser(req, res);
    const caller = (user && joinCodeAccountCaller(user.id)) || joinCodeAddressCaller(req);
    if (!(await joinCodeLookupAllowed(getSupabase(), res, { caller, found: Boolean(group) }))) return;
    if (!group) {
      return res.status(404).json({ error: 'Club Not Found. Check The Code And Try Again.' });
    }

    // Check if user is already a member (if logged in)
    let myMembership = null;

    if (user) {
      const { data: membership, error: membershipError } = await getSupabase()
        .from('commander_home_members')
        .select('status, role')
        .eq('group_id', group.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (membershipError) throw membershipError;

      myMembership = membership;
    }

    const allowDeclined = allowsDeclinedReRequest(group.settings);
    return res.status(200).json({
      group: toPublicGroup(group),
      my_membership: myMembership,
      can_join: !myMembership || (
        myMembership.status === 'declined' && allowDeclined
      ),
    });
  } catch (error) {
    console.warn('Get club by code error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}

async function joinClubByCode(req, res, code) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: 'Please Log In To Join A Club' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ error: 'Invalid Token' });
    }

    const upperCode = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!upperCode || upperCode.length > 64) {
      return res.status(400).json({ error: 'Invalid Club Code Format' });
    }

    // Find group
    const { data: group, error: groupError } = await getSupabase()
      .from('commander_home_groups')
      .select('id, name')
      .or(`club_code.eq.${upperCode},invite_code.eq.${upperCode}`)
      .eq('is_active', true)
      .maybeSingle();

    if (groupError) {
      return res.status(404).json({ error: 'Club Not Found. Check The Code And Try Again.' });
    }
    // The same wrong-code budget as the lookup above, counted on the verified
    // account: signing in is not a way around it.
    if (!(await joinCodeLookupAllowed(getSupabase(), res, { caller: joinCodeAccountCaller(user.id), found: Boolean(group) }))) return;
    if (!group) {
      return res.status(404).json({ error: 'Club Not Found. Check The Code And Try Again.' });
    }

    // Use the RPC for Phase 40. CRITICAL: join_home_group internally does
    //   IF auth.uid() IS NULL OR (auth.uid() <> p_caller_user_id) THEN RAISE UNAUTHORIZED
    // so we MUST invoke it via a user-JWT-scoped client (anon key + caller's
    // Bearer token) rather than the service-role client - otherwise auth.uid()
    // is NULL and the RPC rejects every join. The parameter name is also
    // `p_caller_user_id`, not `p_user_id` (earlier code passed the wrong name
    // and PostgREST returned "function does not exist" 42883).
    const userClient = getUserScopedClient(token);
    const { data: result, error: rpcError } = await userClient.rpc('join_home_group', {
      p_group_id: group.id,
      p_caller_user_id: user.id,
      p_invite_code: upperCode,
    });

    if (rpcError) {
      if (respondToMembershipRpcError(res, rpcError, { includeSuccess: false })) return;
      throw rpcError;
    }

    if (!result?.success) {
      // Soft failures mapped to friendly messages
      switch (result?.error) {
        case 'INVALID_INVITE_CODE':
          return res.status(403).json({ error: 'Invite Code Is Incorrect' });
        case 'RATE_LIMITED':
          return res.status(429).json({ error: 'Too Many Attempts. Try Again In A Few Minutes.' });
        case 'BANNED':
          return res.status(403).json({ error: "You're Banned From This Group" });
        case 'DECLINED':
          return res.status(403).json({ error: 'The Host Has Declined This Membership Request' });
        case 'ALREADY_MEMBER':
          return res.status(400).json({ error: 'You Are Already A Member Of This Club' });
        case 'PENDING_APPROVAL':
          return res.status(400).json({ error: 'Your Membership Request Is Pending Approval' });
        default:
          return res.status(400).json({ error: result?.error || 'Failed To Join Group' });
      }
    }

    // join_home_group returns status/member_id at the top level. The old
    // adapter looked only for result.membership.status and defaulted any
    // unfamiliar success payload to approved, so a pending private request
    // was displayed as immediate membership.
    const normalized = normalizeJoinResult(result);
    if (!normalized) {
      return res.status(502).json({ error: 'Join Service Returned An Invalid Membership State' });
    }

    const { status, membership } = normalized;
    return res.status(200).json({
      status,
      membership,
      group: { id: group.id, name: group.name },
      message: status === 'approved'
        ? `Welcome To ${group.name}!`
        : `Your Request To Join ${group.name} Is Pending Approval`
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Join club by code error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
