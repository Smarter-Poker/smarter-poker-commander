/**
 * Single Home Game Group API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * GET /api/commander/home-games/groups/[id] - Get group details
 * PUT /api/commander/home-games/groups/[id] - Update group
 * DELETE /api/commander/home-games/groups/[id] - Delete group
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { getUser, guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDateKey, venueTimeZone } from '../../../../src/lib/commander/businessDate';
import { homeGroupUpdateError } from '../../../../src/lib/commander/homeGameInput';
import {
  determineGroupAccess,
  MEMBER_SELECT,
  PUBLIC_GAME_SELECT,
  PUBLIC_GROUP_SELECT,
  STAFF_GROUP_SELECT,
  normalizeGroupUpdates,
  toMemberDto,
  toPublicGroup,
  toStaffGroup,
} from '../../../../src/lib/home-games/publicGroupBoundary';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { respondToTrustDbError } from '../../../../src/lib/home-games/trustDbError';
import { respondToHomeGamesDbError } from '../../../../src/lib/home-games/homeGamesDbError';
import { trustedClientAddress } from '../../../../src/lib/trustedClientAddress';

async function enforceGroupInviteCodeBudget(req, res, supabase, userId = null) {
  const identifier = userId
    ? `user:${String(userId).trim().toLowerCase()}`
    : `ip:${String(trustedClientAddress(req) || 'unknown').trim().slice(0, 64)}`;
  const identifierType = userId ? 'user' : 'ip';
  try {
    const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
      p_identifier: identifier,
      p_endpoint: 'home-games/groups:invite-code',
      p_max_requests: 20,
      p_window_minutes: 10,
      p_lockout_minutes: 15,
      p_identifier_type: identifierType,
    });
    if (error || !data || typeof data.allowed !== 'boolean') {
      res.status(503).json({ success: false, error: 'Invite Code Verification Temporarily Unavailable' });
      return false;
    }
    if (data.allowed === false) {
      const retry = Math.max(1, Number(data.retry_after) || 900);
      res.setHeader('Retry-After', String(retry));
      res.status(429).json({ success: false, error: 'Too Many Invite Code Lookups. Try Again Later.' });
      return false;
    }
    return true;
  } catch {
    res.status(503).json({ success: false, error: 'Invite Code Verification Temporarily Unavailable' });
    return false;
  }
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/groups/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  // One URL can change from public to private or return the owner's settings.
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    let authedUser = null;
    if (req.method !== 'GET') {
      authedUser = await guardUser(req, res);
      if (!authedUser) return;
    }

    let { id } = req.query;

    if (!id || typeof id !== 'string') {
      return res.status(400).json({ success: false, error: 'Group ID Required' });
    }

    // Resolve slug → UUID via social_pages (if not already a UUID or invite code)
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const isInviteCode = !isUUID && id.length === 8 && /^[A-Z0-9]+$/i.test(id);
    if (!isUUID && !isInviteCode) {
      const { data: sp, error: socialPageError } = await getSupabase()
        .from('social_pages')
        .select('linked_entity_id')
        .eq('linked_entity_type', 'home_group')
        .eq('slug', id)
        .maybeSingle();
      if (socialPageError) throw socialPageError;
      if (!sp) return res.status(404).json({ success: false, error: 'Group Not Found' });
      id = sp.linked_entity_id;
    } else if (isInviteCode && req.method !== 'GET') {
      if (!(await enforceGroupInviteCodeBudget(req, res, getSupabase(), authedUser?.id || null))) return;
      const { data: inviteGroup, error: inviteGroupError } = await getSupabase()
        .from('commander_home_groups')
        .select('id')
        .eq('invite_code', id.toUpperCase())
        .maybeSingle();
      if (inviteGroupError) throw inviteGroupError;
      if (!inviteGroup) return res.status(404).json({ success: false, error: 'Group Not Found' });
      id = inviteGroup.id;
    }

    if (req.method === 'GET') {
      return getGroup(req, res, id);
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      return updateGroup(req, res, id);
    }

    if (req.method === 'DELETE') {
      return deleteGroup(req, res, id);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// Never return the raw audit payload, actor id, or free-form text. This
// allow-list also applies to older records written before this endpoint.
const HISTORY_FIELDS = new Set([
  'is_private', 'requires_approval', 'max_players', 'auto_generate_games',
  'timezone', 'default_game_type', 'default_stakes', 'typical_buyin_min',
  'typical_buyin_max', 'name', 'description', 'contact_phone', 'website_url', 'city', 'state',
  'typical_day', 'typical_time', 'frequency', 'auto_generate_weeks_ahead', 'tagline', 'tags',
  'settings', 'is_21_plus', 'is_charity', 'smoking_policy', 'charity_beneficiary',
  'cover_photo_url', 'profile_photo_url',
]);

function safeHistoryValues(values, fields) {
  const safe = {};
  for (const key of fields) {
    const value = values?.[key];
    if (key === 'max_players' && Number.isInteger(value) && value >= 2 && value <= 100) safe[key] = value;
    if (['is_private', 'requires_approval', 'auto_generate_games'].includes(key) && typeof value === 'boolean') safe[key] = value;
  }
  return safe;
}

async function recentSettingsHistory(group) {
  try {
    const { data, error } = await getSupabase()
      .from('commander_home_audit_log')
      .select('created_at, actor_id, metadata')
      .eq('group_id', group.id)
      .eq('target_type', 'group')
      .eq('target_id', group.id)
      .eq('action', 'group.settings_changed')
      .order('created_at', { ascending: false })
      .limit(10);
    if (error || !Array.isArray(data)) return null;
    const coHostIds = new Set();
    try {
      const { data: adminRows, error: adminRowsErr } = await getSupabase()
        .from('commander_home_members')
        .select('user_id')
        .eq('group_id', group.id)
        .eq('status', 'approved')
        .eq('role', 'admin')
        .limit(100);
      if (adminRowsErr) {
        console.error('[home-games/groups/[id]] co-host history lookup error:', adminRowsErr.message || adminRowsErr);
      } else if (Array.isArray(adminRows)) {
        for (const row of adminRows) {
          if (row?.user_id) coHostIds.add(String(row.user_id));
        }
      }
    } catch { /* Non-fatal fallback to Owner / Unknown */ }
    const ownerKey = group.owner_id ? String(group.owner_id) : '';
    return data.map(({ created_at, actor_id, metadata }) => {
      const keys = Array.isArray(metadata?.fields) ? metadata.fields : [];
      const fields = [...new Set(keys.filter(key => HISTORY_FIELDS.has(key)))];
      const actorKey = actor_id ? String(actor_id) : '';
      const actor = actorKey && actorKey === ownerKey
        ? 'Owner'
        : (actorKey && coHostIds.has(actorKey) ? 'Co-Host' : 'Unknown');
      return {
        created_at,
        actor,
        fields,
        before: safeHistoryValues(metadata?.before, fields),
        after: safeHistoryValues(metadata?.after, fields),
      };
    });
  } catch {
    return null;
  }
}

async function getGroup(req, res, id) {
  try {
    const userId = (await getUser(req, res))?.id || null;

    // Check if request is via invite code (M-24: durable Postgres fn_rate_limit_hit guess budget)
    const isInviteCode = id.length === 8 && /^[A-Z0-9]+$/.test(id.toUpperCase());
    if (isInviteCode) {
      if (!(await enforceGroupInviteCodeBudget(req, res, getSupabase(), userId))) return;
    }

    // First read only the safe boundary projection. Memberships, invite
    // credentials, exact location and settings are not read until the caller
    // has been authorized for this specific group.
    let query = getSupabase()
      .from('commander_home_groups')
      .select(PUBLIC_GROUP_SELECT);

    if (isInviteCode) {
      query = query.eq('invite_code', id.toUpperCase());
    } else {
      query = query.eq('id', id);
    }

    const { data: group, error } = await query.maybeSingle();

    if (error) throw error;
    const includeArchived = Array.isArray(req.query?.include_archived)
      ? req.query.include_archived[0]
      : req.query?.include_archived;
    const ownerArchivedRead = Boolean(
      group &&
      group.is_active === false &&
      !isInviteCode &&
      userId &&
      String(group.owner_id) === String(userId) &&
      String(includeArchived || '') === '1'
    );
    if (!group || (group.is_active !== true && !ownerArchivedRead)) {
      return res.status(404).json({ success: false, error: 'Group Not Found' });
    }

    let userMembership = null;
    if (userId) {
      const { data: membership, error: membershipError } = await getSupabase()
        .from('commander_home_members')
        .select('id, user_id, role, status')
        .eq('group_id', group.id)
        .eq('user_id', userId)
        .maybeSingle();
      if (membershipError) throw membershipError;
      userMembership = membership;
    }

    const access = determineGroupAccess({
      group,
      userId,
      membership: userMembership,
      viaInviteCode: isInviteCode,
      allowArchivedOwner: ownerArchivedRead,
    });
    if (!access.allowed) {
      return res.status(403).json({ success: false, error: 'This Is A Private Group' });
    }

    if (access.isPreview) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(200).json({
        group: toPublicGroup(group),
        is_preview: true,
      });
    }

    let responseGroup = toPublicGroup(group);
    if (access.mayReadPrivilegedGroup) {
      const { data: staffGroup, error: staffGroupError } = await getSupabase()
        .from('commander_home_groups')
        .select(STAFF_GROUP_SELECT)
        .eq('id', group.id)
        .maybeSingle();
      if (staffGroupError) throw staffGroupError;
      if (!staffGroup) {
        return res.status(404).json({ success: false, error: 'Group Not Found' });
      }
      responseGroup = toStaffGroup(staffGroup, userId);
    }

    const { data: gameRows, error: gamesError } = await getSupabase()
      .from('commander_home_games')
      .select(PUBLIC_GAME_SELECT)
      .eq('group_id', group.id)
      .in('status', ['scheduled', 'confirmed'])
      .gte('scheduled_date', businessDateKey(new Date(), venueTimeZone(group)))
      .order('scheduled_date', { ascending: true })
      .order('start_time', { ascending: true })
      .limit(5);
    if (gamesError) throw gamesError;

    const upcomingGames = gameRows || [];

    let members = [];
    if (access.mayReadMembers) {
      let memberQuery = getSupabase()
        .from('commander_home_members')
        .select(MEMBER_SELECT).neq('commander_unlisted', true)
        .eq('group_id', group.id)
        .limit(100);
      if (!access.isAdmin) memberQuery = memberQuery.eq('status', 'approved');
      const { data: memberRows, error: membersError } = await memberQuery;
      if (membersError) throw membersError;
      members = (memberRows || []).map(toMemberDto).filter(Boolean);
    }

    return res.status(200).json({
      group: {
        ...responseGroup,
        ...(access.mayReadMembers ? { commander_home_members: members } : {}),
        commander_home_games: upcomingGames,
      },
      ...(access.isOwner ? { settings_history: await recentSettingsHistory(group) } : {}),
      my_membership: userMembership || null,
      is_admin: access.isAdmin,
    });
  } catch (error) {
    console.warn('Get group error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateGroup(req, res, id) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    // Check if user is owner or admin
    const { data: group, error: groupError } = await getSupabase()
      .from('commander_home_groups')
      .select('owner_id, cover_photo_url, updated_at, typical_buyin_min, typical_buyin_max, auto_generate_games, frequency, typical_day, typical_time')
      .eq('id', id)
      .maybeSingle();
    if (groupError) throw groupError;

    if (!group) {
      return res.status(404).json({ success: false, error: 'Group Not Found' });
    }

    const { data: membership, error: membershipError } = await getSupabase()
      .from('commander_home_members')
      .select('role')
      .eq('group_id', id)
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle();
    if (membershipError) throw membershipError;

    const canEdit = group.owner_id === user.id ||
      membership?.role === 'owner' ||
      membership?.role === 'admin';

    if (!canEdit) {
      return res.status(403).json({ success: false, error: 'Only Owners And Admins Can Update The Group' });
    }

    // Explicit ALLOW-LIST instead of the prior strip-list. Prior code took the
    // full req.body, stripped a handful of fields, and wrote the rest. Any
    // admin could smuggle privileged columns in the body:
    //   • is_active                 - disable the group for everyone
    //   • last_activity_at          - bypass the 45-day inactivity auto-hide
    //   • visibility_override_until - grant self infinite discover visibility
    //   • quality_score / vitality_score - manipulate discovery ranking
    //   • promoted_to_club_id, promotion_{requested,approved}_at - fake promo
    //   • view_count, share_click_count, member_count - counter tampering
    //   • location_geog / search_vector - PostGIS / tsvector injection
    //   • promoted_to_club_id        - self-link to any arbitrary club
    //
    // Only expose the fields that hosts/admins are supposed to be able to
    // edit from the Commander group-settings UI. Unknown keys are silently
    // dropped (not rejected) so clients with cached extra fields don't fail.
    const stale = () => res.status(409).json({
      success: false, code: 'STALE_GROUP', error: 'Group Settings Changed. Reload Before Saving.',
    });
    const expected = req.body?.expected_updated_at;
    if (expected !== undefined && expected !== (group.updated_at ?? null)) return stale();

    const { updates, error: updateValidationError } = normalizeGroupUpdates(req.body);
    if (updateValidationError) {
      return res.status(400).json({ success: false, error: updateValidationError });
    }
    // Create bounded these fields and checked the cover; an edit did neither
    // until 2026-12-17, so any address or any size could be stored afterwards.
    const updateInputError = homeGroupUpdateError(updates, group, [user.id, group.owner_id],
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co');
    if (updateInputError) {
      return res.status(400).json({ success: false, error: updateInputError, code: 'VALIDATION_ERROR' });
    }
    if (group.owner_id !== user.id && updates.is_private !== undefined) {
      return res.status(403).json({
        success: false,
        error: 'Only The Owner Can Change Group Visibility',
      });
    }

    // Match the precise stored token, including PostgreSQL's microseconds.
    // Advance even for two saves in the same millisecond or a skewed clock.
    if (group.updated_at && Date.parse(updates.updated_at) <= Date.parse(group.updated_at)) {
      updates.updated_at = new Date(Date.parse(group.updated_at) + 1).toISOString();
    }
    let updated = null;
    let error = null;
    if (group.owner_id !== user.id) {
      const rpcRes = await getSupabase().rpc('hg_apply_group_patch', {
        p_group: id,
        p_owner: group.owner_id,
        p_expected_updated_at: group.updated_at ?? null,
        p_actor: user.id,
        p_updates: updates,
      });
      updated = rpcRes.data;
      error = rpcRes.error;
    } else {
      let write = getSupabase()
        .from('commander_home_groups')
        .update(updates)
        .eq('id', id)
        .eq('owner_id', group.owner_id);
      write = group.updated_at == null ? write.is('updated_at', null) : write.eq('updated_at', group.updated_at);
      const writeRes = await write.select(STAFF_GROUP_SELECT).maybeSingle();
      updated = writeRes.data;
      error = writeRes.error;
    }

    if (error) {
      if (respondToTrustDbError(res, error)) return;
      throw error;
    }
    if (!updated) return stale();

    // trg_sync_home_group_to_social_page runs in this transaction. A second
    // request to social_pages after commit could undo a newer privacy change
    // or incorrectly publish a suspended group. A trigger failure rolls back.
    return res.status(200).json({
      success: true,
      group: toStaffGroup(updated, user.id),
      ...(updates.is_private !== undefined ? { social_page_synced: true } : {}),
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[home-games/groups/[id]] Update group error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function deleteGroup(req, res, id) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    // Only owner can delete
    const { data: group, error: groupError } = await getSupabase()
      .from('commander_home_groups')
      .select('owner_id')
      .eq('id', id)
      .maybeSingle();
    if (groupError) throw groupError;

    if (!group) {
      return res.status(404).json({ success: false, error: 'Group Not Found' });
    }

    if (group.owner_id !== user.id) {
      return res.status(403).json({ success: false, error: 'Only The Owner Can Delete This Group' });
    }

    const { data: deleted, error } = await getSupabase()
      .from('commander_home_groups')
      .delete()
      .eq('id', id)
      .eq('owner_id', user.id)
      .select('id')
      .maybeSingle();

    if (error) throw error;
    if (!deleted) return res.status(409).json({ success: false, error: 'Group Ownership Changed' });

    return res.status(200).json({ success: true, message: 'Group Deleted' });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete group error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
