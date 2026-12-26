/**
 * Responsible Gaming Exclusions Registry & Management API
 * GET    /api/commander/responsible-gaming/exclusion - Staff venue exclusion registry + KPI counts
 * POST   /api/commander/responsible-gaming/exclusion - Player self-exclusion OR staff-assisted exclusion/venue ban
 * PATCH  /api/commander/responsible-gaming/exclusion - Manager lift or extend exclusion
 * DELETE /api/commander/responsible-gaming/exclusion - Player self-lift (after cooling-off) OR manager lift
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { denyUnlessRole, hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { exclusionAppliesToVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

const { guardStaff, guardManager, requireAuth } = commanderAuth;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('responsible-gaming/exclusion');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_EXCLUSION_TYPES = ['self', 'cooling_off', 'venue_ban', 'permanent'];
const VALID_PLAYER_EXCLUSION_TYPES = ['self', 'cooling_off', 'permanent'];
const VALID_SCOPES = ['venue', 'network'];
const MIN_SELF_COOLING_DAYS = 7;
const MIN_PERMANENT_LIFT_DAYS = 30;
const MIN_PERMANENT_LIFT_REASON_LEN = 10;
const PLATFORM_SUPER_ADMIN_ROLES = ['super_admin', 'platform_admin'];
const MANAGER_OR_ADMIN_ROLES = ['owner', 'manager', 'super_admin', 'platform_admin'];

function isPlatformSuperAdmin(staff) {
  return Boolean(
    staff && typeof staff === 'object' && PLATFORM_SUPER_ADMIN_ROLES.includes(String(staff.role || '').toLowerCase())
  );
}

function isPermanentSelfExclusionRecord(ex) {
  if (!ex || typeof ex !== 'object') return false;
  const type = String(ex.exclusion_type || '').trim().toLowerCase();
  if (type === 'venue_ban') return false;
  return type === 'permanent' || ex.expires_at === null || ex.expires_at === undefined || ex.expires_at === '';
}

async function writeExclusionAuditLog(supabase, {
  venueId = null,
  staff = null,
  user = null,
  action,
  targetId = null,
  targetName = null,
  status = 'success',
  metadata = {},
  req = null,
}) {
  if (!supabase || typeof supabase.from !== 'function') return;
  try {
    const staffId = staff && staff !== true && staff.id ? String(staff.id) : null;
    const userId = (staff && staff !== true ? (staff.user_id || staff.linked_user_id || null) : null)
      || (user?.id ? String(user.id) : null);
    const actorType = staff ? 'staff' : 'user';
    const actorName = (staff && staff !== true ? (staff.display_name || staff.name || staff.role) : null)
      || user?.email
      || (staff ? 'Manager' : 'Player');
    const resolvedAddress = req ? trustedClientAddress(req) : null;
    const ip = resolvedAddress && resolvedAddress !== 'unknown' ? resolvedAddress : null;
    const { error } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId !== undefined ? venueId : null,
      staff_id: staffId,
      user_id: userId,
      actor_type: actorType,
      actor_name: actorName,
      action,
      action_category: normalizeAuditCategory('compliance'),
      target_type: 'self_exclusion',
      target_id: targetId ? String(targetId).slice(0, 120) : null,
      target_name: targetName ? String(targetName).slice(0, 120) : null,
      status,
      ip_address: ip,
      user_agent: req?.headers?.['user-agent'] || null,
      metadata: {
        category_detail: 'responsible_gaming',
        ...metadata,
      },
    });
    if (error) {
      console.warn('[responsible-gaming/exclusion] audit log insert warning:', error.message || error);
    }
  } catch (err) {
    console.warn('[responsible-gaming/exclusion] audit log exception:', err?.message || err);
  }
}

async function authenticatePlayerBearer(req, res, supabase) {
  if (typeof commanderAuth.guardUser === 'function') {
    return await commanderAuth.guardUser(req, res);
  }
  const authHeader = req.headers?.authorization || '';
  const token = String(authHeader).replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
    return null;
  }
  if (supabase?.auth && typeof supabase.auth.getUser === 'function') {
    const { data, error } = await supabase.auth.getUser(token);
    if (!error && data?.user) return data.user;
  }
  if (typeof requireAuth === 'function') {
    return await requireAuth(req, res);
  }
  res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Invalid Token' } });
  return null;
}

/**
 * Safely sync linked `commander_members` status on exclusion lift WITHOUT ever
 * trusting caller-supplied `req.body.member_id`. Only sets `membership_status = 'active'`
 * if ZERO other active exclusions remain for that member/player at the venue.
 */
async function syncLinkedMembersAfterLift(supabase, exclusion) {
  if (!exclusion) return;
  const venueId = exclusion.venue_id;
  const candidateMemberRows = [];
  const seenMemberIds = new Set();

  const addRows = (rows) => {
    for (const r of rows || []) {
      if (!r?.id || seenMemberIds.has(String(r.id))) continue;
      seenMemberIds.add(String(r.id));
      candidateMemberRows.push(r);
    }
  };

  const directIds = Array.from(new Set([exclusion.member_id, exclusion.player_id].filter(Boolean).map(String)));
  if (directIds.length > 0) {
    let q = supabase
      .from('commander_members')
      .select('id, user_id, venue_id, first_name, last_name, membership_status, notes')
      .in('id', directIds)
      .limit(25);
    if (venueId !== null && venueId !== undefined) q = q.eq('venue_id', venueId);
    const { data: byIdRows, error: byIdErr } = await q;
    if (byIdErr && String(byIdErr.code || '') !== '42703') throw byIdErr;
    addRows(byIdRows);
  }

  if (exclusion.player_id) {
    let uq = supabase
      .from('commander_members')
      .select('id, user_id, venue_id, first_name, last_name, membership_status, notes')
      .eq('user_id', String(exclusion.player_id))
      .limit(25);
    if (venueId !== null && venueId !== undefined) uq = uq.eq('venue_id', venueId);
    const { data: byUserRows, error: byUserErr } = await uq;
    if (byUserErr && String(byUserErr.code || '') !== '42703') throw byUserErr;
    addRows(byUserRows);
  }

  const nowMs = Date.now();
  for (const member of candidateMemberRows) {
    if (isLawfullyErasedMember(member)) continue;
    const currentStatus = String(member.membership_status || '').toLowerCase();
    // Do not clear a venue ban when lifting a non-ban row, and do not clear self_excluded when lifting a ban if another exclusion exists
    if (currentStatus === 'banned' && exclusion.exclusion_type !== 'venue_ban') continue;
    if (currentStatus !== 'banned' && currentStatus !== 'self_excluded' && currentStatus !== 'excluded') continue;

    const lookupIds = Array.from(new Set([member.id, member.user_id, exclusion.player_id].filter(Boolean).map(String)));
    const [remByPlayer, remByMember] = await Promise.all([
      supabase
        .from('commander_self_exclusions')
        .select('id, venue_id, scope, exclusion_type, exclusion_status, expires_at, lifted_at')
        .in('player_id', lookupIds)
        .is('lifted_at', null)
        .limit(50),
      supabase
        .from('commander_self_exclusions')
        .select('id, venue_id, scope, exclusion_type, exclusion_status, expires_at, lifted_at')
        .in('member_id', [String(member.id)])
        .is('lifted_at', null)
        .limit(50),
    ]);
    if (remByPlayer.error) throw remByPlayer.error;
    if (remByMember.error && String(remByMember.error.code || '') !== '42703') throw remByMember.error;

    const remainingActiveRows = [...(remByPlayer.data || []), ...(remByMember.data || [])].filter((row) => {
      if (!row || String(row.id) === String(exclusion.id)) return false;
      if (classifyExclusion(row, nowMs) !== 'active') return false;
      return exclusionAppliesToVenue(row, member.venue_id);
    });

    const blockingStatusRestore = currentStatus === 'banned'
      ? remainingActiveRows.some((row) => String(row.exclusion_type || '').toLowerCase() === 'venue_ban')
      : remainingActiveRows.length > 0;

    if (!blockingStatusRestore) {
      let upd = supabase
        .from('commander_members')
        .update({ membership_status: 'active' })
        .eq('id', member.id);
      if (member.venue_id !== null && member.venue_id !== undefined) {
        upd = upd.eq('venue_id', member.venue_id);
      }
      const { error: updErr } = await upd;
      if (updErr) throw updErr;
    }
  }
}

function sanitizeId(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function classifyExclusion(ex, nowMs) {
  if (ex.lifted_at || ex.exclusion_status === 'lifted') return 'lifted';
  if (ex.exclusion_status === 'expired') return 'expired';
  if (ex.expires_at) {
    const expMs = new Date(ex.expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return 'expired';
  }
  return 'active';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return handleList(req, res);
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'POST') return handleCreate(req, res);
    if (req.method === 'PATCH') return handlePatch(req, res);
    if (req.method === 'DELETE') return handleRemove(req, res);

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

async function handlePlayerSelfList(req, res, supabase, user) {
  try {
    const { data: memberRows, error: memErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, membership_status, notes')
      .eq('user_id', user.id)
      .limit(100);
    if (memErr && String(memErr.code || '') !== '42703') throw memErr;

    const linkedMemberIds = Array.from(
      new Set((memberRows || []).map((m) => (m?.id ? String(m.id) : '')).filter(Boolean))
    );
    const candidatePlayerIds = Array.from(new Set([String(user.id), ...linkedMemberIds]));

    const [byPlayerRes, byMemberRes] = await Promise.all([
      supabase
        .from('commander_self_exclusions')
        .select('*')
        .in('player_id', candidatePlayerIds)
        .order('created_at', { ascending: false })
        .limit(200),
      linkedMemberIds.length > 0
        ? supabase
            .from('commander_self_exclusions')
            .select('*')
            .in('member_id', linkedMemberIds)
            .order('created_at', { ascending: false })
            .limit(200)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (byPlayerRes.error) throw byPlayerRes.error;
    if (byMemberRes.error && String(byMemberRes.error.code || '') !== '42703') throw byMemberRes.error;

    const seen = new Set();
    const nowMs = Date.now();
    const statusFilter = String(req.query?.status || 'active').toLowerCase();
    const requestedVenueId = req.query?.venue_id ?? null;

    const ownExclusions = [];
    for (const row of [...(byPlayerRes.data || []), ...(byMemberRes.data || [])]) {
      if (!row) continue;
      const key = row.id ? String(row.id) : JSON.stringify(row);
      if (seen.has(key)) continue;
      seen.add(key);
      if (requestedVenueId !== null && requestedVenueId !== undefined && requestedVenueId !== '') {
        if (!exclusionAppliesToVenue(row, requestedVenueId)) continue;
      }
      const computedStatus = classifyExclusion(row, nowMs);
      if (statusFilter !== 'all' && computedStatus !== statusFilter) continue;
      ownExclusions.push({
        ...row,
        computed_status: computedStatus,
        is_permanent: !row.expires_at,
      });
    }

    const activeRows = ownExclusions.filter((r) => r.computed_status === 'active');
    return res.status(200).json({
      success: true,
      data: {
        exclusions: ownExclusions,
        active_exclusion: activeRows[0] || null,
        is_excluded: activeRows.length > 0,
      },
    });
  } catch (error) {
    console.warn('Player list own exclusions error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Self-Exclusions' },
    });
  }
}

/**
 * GET: Staff-authenticated venue exclusions registry + real member/exclusion KPIs,
 * OR authenticated player Bearer JWT returning that player's own active exclusions (C-12).
 */
async function handleList(req, res) {
  const supabase = getSupabase();

  if (!req.headers['x-staff-session'] && req.headers.authorization) {
    const user = await authenticatePlayerBearer(req, res, supabase);
    if (!user) return;

    let isVenueManager = false;
    if (req.query?.venue_id && req.query?.mine !== '1' && req.query?.self !== '1') {
      const vid = sanitizeId(req.query.venue_id);
      if (vid) {
        const [staffCheck, venueCheck, subCheck] = await Promise.all([
          supabase
            .from('commander_staff')
            .select('id, role, is_active')
            .eq('venue_id', vid)
            .eq('user_id', user.id)
            .eq('is_active', true)
            .limit(5),
          supabase.from('poker_venues').select('id, claimed_by').eq('id', vid).maybeSingle(),
          supabase
            .from('commander_subscriptions')
            .select('id, status')
            .eq('venue_id', vid)
            .eq('owner_id', user.id)
            .in('status', ['active', 'trialing'])
            .limit(1),
        ]);
        if (
          (Array.isArray(staffCheck?.data) && staffCheck.data.some((s) => hasRole(s, MANAGER_ROLES)))
          || (venueCheck?.data?.claimed_by && String(venueCheck.data.claimed_by) === String(user.id))
          || (Array.isArray(subCheck?.data) && subCheck.data.length > 0)
        ) {
          isVenueManager = true;
        }
      }
    }

    if (!isVenueManager) {
      return await handlePlayerSelfList(req, res, supabase, user);
    }
  }

  const staff = await guardStaff(req, res);
  if (!staff) return;
  if (denyUnlessRole(res, staff, MANAGER_ROLES, 'The Self-Exclusion Registry')) return;

  const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
    ? staff.venue_id
    : null;

  if (req.query.venue_id && denyCrossVenue(res, staff, { venue_id: req.query.venue_id }, 'Venue')) {
    return;
  }

  const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
  if (venueId === null || venueId === undefined || venueId === '') {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE_ID', message: 'Venue ID Required' }
    });
  }

  const safeVenueId = sanitizeId(venueId);
  const statusFilter = String(req.query.status || 'all').toLowerCase();

  try {
    // 1. Fetch exclusions scoped to this venue OR network/global/all exclusions.
    const [exclusionsRes, membersCountRes, bannedMembersRes] = await Promise.all([
      supabase
        .from('commander_self_exclusions')
        .select('*')
        .or(`venue_id.eq.${safeVenueId},scope.eq.network,scope.eq.global,scope.eq.all`)
        .order('created_at', { ascending: false })
        .limit(500),
      supabase
        .from('commander_members')
        .select('id', { count: 'exact', head: true })
        .eq('venue_id', venueId),
      supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, member_number, phone, membership_status, updated_at, created_at')
        .eq('venue_id', venueId)
        .eq('membership_status', 'banned')
        .limit(200)
    ]);

    if (exclusionsRes.error) throw exclusionsRes.error;
    if (membersCountRes.error) throw membersCountRes.error;
    if (bannedMembersRes.error) throw bannedMembersRes.error;

    // A row applies here when it is network-wide or names this room. A
    // venue-scoped row with no room (seed rows from January) belongs to no
    // room; it used to be shown and enforced in every room (QA 2026-12-07).
    const rawExclusions = (exclusionsRes.data || []).filter((ex) => exclusionAppliesToVenue(ex, venueId));

    // 2. Resolve player names across commander_members (by member_id, id, and user_id) and profiles.
    const playerIds = Array.from(new Set(rawExclusions.map((e) => e.player_id).filter(Boolean).map(String)));
    const memberLookupIds = Array.from(
      new Set(rawExclusions.flatMap((e) => [e.member_id, e.player_id]).filter(Boolean).map(String))
    );
    const memberByAnyId = {};
    const profileNameById = {};

    if (memberLookupIds.length > 0 || playerIds.length > 0) {
      const [venueMembersById, profilesRes] = await Promise.all([
        memberLookupIds.length > 0
          ? supabase
            .from('commander_members')
            .select('id, user_id, first_name, last_name, member_number, phone, membership_status')
            .eq('venue_id', venueId)
            .in('id', memberLookupIds)
            .limit(500)
          : Promise.resolve({ data: [], error: null }),
        playerIds.length > 0
          ? supabase
            .from('profiles')
            .select('id, display_name, full_name')
            .in('id', playerIds)
            .limit(500)
          : Promise.resolve({ data: [], error: null })
      ]);

      if (venueMembersById.error) {
        console.warn('[responsible-gaming/exclusion] member id enrichment warning:', venueMembersById.error.message || venueMembersById.error);
      }
      if (profilesRes.error) {
        console.warn('[responsible-gaming/exclusion] profile name enrichment warning:', profilesRes.error.message || profilesRes.error);
      }

      for (const m of venueMembersById.data || []) {
        if (m.id) memberByAnyId[String(m.id)] = m;
        if (m.user_id) memberByAnyId[String(m.user_id)] = m;
      }

      const unmatchedPlayerIds = playerIds.filter((pid) => !memberByAnyId[pid]);
      if (unmatchedPlayerIds.length > 0) {
        const { data: venueMembersByUser, error: byUserErr } = await supabase
          .from('commander_members')
          .select('id, user_id, first_name, last_name, member_number, phone, membership_status')
          .eq('venue_id', venueId)
          .in('user_id', unmatchedPlayerIds)
          .limit(500);
        if (byUserErr && String(byUserErr.code || '') !== '42703') {
          console.warn('[responsible-gaming/exclusion] member user_id enrichment warning:', byUserErr.message || byUserErr);
        }
        for (const m of venueMembersByUser || []) {
          if (m.id && !memberByAnyId[String(m.id)]) memberByAnyId[String(m.id)] = m;
          if (m.user_id && !memberByAnyId[String(m.user_id)]) memberByAnyId[String(m.user_id)] = m;
        }
      }

      for (const p of profilesRes.data || []) {
        profileNameById[String(p.id)] = p.display_name || p.full_name || null;
      }
    }

    const nowMs = Date.now();
    const enrichedExclusions = rawExclusions.map((ex) => {
      const member = (ex.member_id && memberByAnyId[String(ex.member_id)])
        || (ex.player_id && memberByAnyId[String(ex.player_id)])
        || null;
      const memberFullName = member
        ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
        : '';
      const playerName = memberFullName || profileNameById[String(ex.player_id)] || 'Registered Player';
      const computedStatus = classifyExclusion(ex, nowMs);

      return {
        ...ex,
        member_id: ex.member_id || member?.id || null,
        member_number: member?.member_number || null,
        player_name: playerName,
        computed_status: computedStatus,
        is_permanent: !ex.expires_at,
        source: 'exclusion_table'
      };
    });

    // Include venue-banned members who don't already have an active exclusion row
    const activeExclusionIds = new Set(
      enrichedExclusions
        .filter((e) => e.computed_status === 'active')
        .flatMap((e) => [e.player_id, e.member_id].filter(Boolean).map(String))
    );

    const syntheticBans = (bannedMembersRes.data || [])
      .filter((m) => !activeExclusionIds.has(String(m.id)) && (!m.user_id || !activeExclusionIds.has(String(m.user_id))))
      .map((m) => ({
        id: `venue-ban-${m.id}`,
        player_id: m.user_id || m.id,
        member_id: m.id,
        member_number: m.member_number || null,
        player_name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Club Member',
        exclusion_type: 'venue_ban',
        scope: 'venue',
        venue_id: venueId,
        duration_days: null,
        expires_at: null,
        reason: 'Venue Membership Banned',
        exclusion_status: 'active',
        computed_status: 'active',
        is_permanent: true,
        created_at: m.updated_at || m.created_at,
        lifted_at: null,
        source: 'member_ban'
      }));

    const allRecords = [...enrichedExclusions, ...syntheticBans];

    const activeRecords = allRecords.filter((r) => r.computed_status === 'active');
    const expiredRecords = allRecords.filter((r) => r.computed_status === 'expired');
    const liftedRecords = allRecords.filter((r) => r.computed_status === 'lifted');
    const activeVenueBans = activeRecords.filter((r) => r.exclusion_type === 'venue_ban');

    const filteredRecords = statusFilter === 'all'
      ? allRecords
      : allRecords.filter((r) => r.computed_status === statusFilter);

    return res.status(200).json({
      success: true,
      data: {
        exclusions: filteredRecords,
        summary: {
          total_members: membersCountRes.count ?? 0,
          active_exclusions: activeRecords.length,
          active_self_exclusions: activeRecords.filter((r) => r.exclusion_type !== 'venue_ban').length,
          active_venue_bans: activeVenueBans.length,
          expired_count: expiredRecords.length,
          lifted_count: liftedRecords.length,
          total_records: allRecords.length
        }
      }
    });
  } catch (error) {
    console.warn('List exclusions error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Load Exclusions Registry' }
    });
  }
}

/**
 * POST: Create exclusion (staff-assisted enrollment OR player self-service).
 */
async function handleCreate(req, res) {
  const isStaffRequest = Boolean(req.headers['x-staff-session']) || Boolean(req.body?.staff_assisted);
  const supabase = getSupabase();

  if (isStaffRequest) {
    const staff = await guardStaff(req, res);
    if (!staff) return;

    // 2026-12-10 route audit (CMD-I): a staff-assisted exclusion answered
    // any staff session, so a dealer or cashier could bar any member of the
    // room from play. The Responsible Gaming page (its only sender) is an
    // owner and manager page, as are the registry and lift actions here.
    if (!isPlatformSuperAdmin(staff) && denyUnlessRole(res, staff, MANAGER_ROLES, 'Recording An Exclusion')) return;

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.body?.venue_id && denyCrossVenue(res, staff, { venue_id: req.body.venue_id }, 'Exclusion')) {
      return;
    }

    const venueId = staffVenueId !== null ? staffVenueId : null;
    if (venueId === null && !isPlatformSuperAdmin(staff)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Valid Venue Session Required' }
      });
    }

    const rawTargetId = sanitizeId(req.body?.member_id || req.body?.player_id);
    if (!rawTargetId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Player Or Member Selection Required' }
      });
    }

    const exclusionType = VALID_EXCLUSION_TYPES.includes(req.body?.exclusion_type)
      ? req.body.exclusion_type
      : 'self';
    const scope = VALID_SCOPES.includes(req.body?.scope) ? req.body.scope : 'venue';

    if (scope === 'network' && !isPlatformSuperAdmin(staff)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Network-Wide Exclusions Require Platform Super-Admin Authority'
        }
      });
    }

    if (exclusionType === 'venue_ban' && !MANAGER_OR_ADMIN_ROLES.includes(String(staff.role || '').toLowerCase())) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Manager Role Required To Issue Venue Ban'
        }
      });
    }
    const rawDuration = req.body?.duration_days;
    const isPermanent =
      exclusionType === 'permanent'
      || rawDuration === null
      || rawDuration === undefined
      || rawDuration === ''
      || rawDuration === 'permanent'
      || Number(rawDuration) <= 0;
    const days = isPermanent ? null : parseInt(rawDuration, 10);

    if (!isPermanent && (!Number.isFinite(days) || days < 1 || days > 36500)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DURATION', message: 'Duration Must Be Between 1 And 36500 Days Or Permanent' }
      });
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 500)
      : null;

    try {
      // Resolve member record at this venue by commander_members.id (or linked user_id)
      let memberRecord = null;
      let memberQuery = supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, venue_id, membership_status')
        .eq('id', rawTargetId)
        .limit(5);

      if (venueId !== null && venueId !== undefined) {
        memberQuery = memberQuery.eq('venue_id', venueId);
      }

      let { data: matchedMembers, error: memberErr } = await memberQuery;
      if (memberErr && String(memberErr.code || '') === '42703') {
        let legacyQuery = supabase
          .from('commander_members')
          .select('id, first_name, last_name, venue_id, membership_status')
          .eq('id', rawTargetId)
          .limit(5);
        if (venueId !== null && venueId !== undefined) {
          legacyQuery = legacyQuery.eq('venue_id', venueId);
        }
        const legacyRes = await legacyQuery;
        matchedMembers = legacyRes.data;
        memberErr = legacyRes.error;
      }
      if (memberErr) throw memberErr;

      if (Array.isArray(matchedMembers) && matchedMembers.length > 0) {
        memberRecord = matchedMembers.find((m) => String(m.id) === rawTargetId) || matchedMembers[0];
      }

      if (!memberRecord) {
        let userIdQuery = supabase
          .from('commander_members')
          .select('id, user_id, first_name, last_name, venue_id, membership_status')
          .eq('user_id', rawTargetId)
          .limit(5);
        if (venueId !== null && venueId !== undefined) {
          userIdQuery = userIdQuery.eq('venue_id', venueId);
        }
        const { data: byUserMembers, error: byUserErr } = await userIdQuery;
        if (byUserErr && String(byUserErr.code || '') !== '42703') throw byUserErr;
        if (Array.isArray(byUserMembers) && byUserMembers.length > 0) {
          memberRecord = byUserMembers.find((m) => String(m.user_id) === rawTargetId) || byUserMembers[0];
        }
      }

      if (!memberRecord && !isPlatformSuperAdmin(staff)) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' }
        });
      }

      // Key linked members by their canonical platform user_id so every player-side
      // surface (public waitlist, squads, kiosk, cross-venue network checks) matches
      // immediately; fall back to member.id for unlinked room-only members, and always
      // link member_id to the commander_members row.
      const canonicalPlayerId = memberRecord?.user_id || memberRecord?.id || rawTargetId;

      let expires_at = null;
      if (!isPermanent) {
        const expiry = new Date();
        expiry.setDate(expiry.getDate() + days);
        expires_at = expiry.toISOString();
      }

      const { data: exclusion, error } = await supabase
        .from('commander_self_exclusions')
        .insert({
          player_id: canonicalPlayerId,
          member_id: memberRecord?.id || null,
          exclusion_type: exclusionType,
          scope,
          venue_id: scope === 'network' ? null : venueId,
          duration_days: days,
          expires_at,
          reason,
          exclusion_status: 'active'
        })
        .select()
        .maybeSingle();

      if (error) throw error;

      // Sync venue_ban / self_excluded onto commander_members when a venue member record exists
      if (memberRecord?.id) {
        const nextMemberStatus = exclusionType === 'venue_ban' ? 'banned' : 'self_excluded';
        const { error: syncErr } = await supabase
          .from('commander_members')
          .update({ membership_status: nextMemberStatus })
          .eq('id', memberRecord.id)
          .eq('venue_id', venueId);
        if (syncErr) {
          console.warn('Sync exclusion status to commander_members warning:', syncErr);
        }
      }

      await writeExclusionAuditLog(supabase, {
        venueId: scope === 'network' ? null : venueId,
        staff,
        action: exclusionType === 'venue_ban' ? 'venue_ban_created' : 'self_exclusion_created',
        targetId: exclusion?.id || memberRecord?.id || canonicalPlayerId,
        targetName: memberRecord
          ? `${memberRecord.first_name || ''} ${memberRecord.last_name || ''}`.trim() || null
          : null,
        metadata: {
          exclusion_id: exclusion?.id || null,
          player_id: canonicalPlayerId,
          member_id: memberRecord?.id || null,
          exclusion_type: exclusionType,
          scope,
          duration_days: days,
          expires_at,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: {
          exclusion,
          member_id: memberRecord?.id || null
        }
      });
    } catch (error) {
      console.warn('Staff create exclusion error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Create Exclusion' }
      });
    }
  }

  // Player self-service path (C-12: permanent exclusions accept duration_days: null | 'permanent' | 0, permanent: true, or exclusion_type: 'permanent')
  const user = await authenticatePlayerBearer(req, res, supabase);
  if (!user) return;

  const body = req.body || {};
  const { venue_id, duration_days, reason, permanent, exclusion_type: rawPlayerExType } = body;
  const requestedType = VALID_PLAYER_EXCLUSION_TYPES.includes(String(rawPlayerExType || '').toLowerCase())
    ? String(rawPlayerExType).toLowerCase()
    : 'self';
  const explicitPermanent =
    permanent === true
    || requestedType === 'permanent'
    || duration_days === 'permanent'
    || duration_days === 0
    || duration_days === '0'
    || (duration_days === null && (rawPlayerExType !== undefined || Object.prototype.hasOwnProperty.call(body, 'duration_days')));

  if (!explicitPermanent && (duration_days === undefined || duration_days === null || duration_days === '')) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Duration Days Or Permanent Flag Required' }
    });
  }

  try {
    const parsedDays = explicitPermanent ? null : parseInt(duration_days, 10);
    if (!explicitPermanent && (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 36500)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DURATION', message: 'Duration Must Be Between 1 And 36500 Days Or Permanent' }
      });
    }
    const isPermanent = explicitPermanent;
    const days = isPermanent ? null : parsedDays;
    let expires_at = null;
    if (!isPermanent) {
      const expiry = new Date();
      expiry.setDate(expiry.getDate() + days);
      expires_at = expiry.toISOString();
    }

    const storedType = requestedType === 'permanent' ? 'permanent' : requestedType;

    // Resolve linked member row(s) so member_id and membership_status stay synchronized
    let linkedMemberId = null;
    let memberLookup = supabase.from('commander_members').select('id, venue_id').eq('user_id', user.id).limit(25);
    if (venue_id) memberLookup = memberLookup.eq('venue_id', venue_id);
    const { data: linkedMembers, error: linkedErr } = await memberLookup;
    if (linkedErr && String(linkedErr.code || '') !== '42703') throw linkedErr;
    if (venue_id && Array.isArray(linkedMembers) && linkedMembers[0]?.id) {
      linkedMemberId = linkedMembers[0].id;
    }

    const { data: exclusion, error } = await supabase
      .from('commander_self_exclusions')
      .insert({
        player_id: user.id,
        ...(linkedMemberId ? { member_id: linkedMemberId } : {}),
        exclusion_type: storedType,
        scope: venue_id ? 'venue' : 'network',
        venue_id: venue_id || null,
        duration_days: days,
        expires_at,
        reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : null,
        exclusion_status: 'active'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    if (Array.isArray(linkedMembers) && linkedMembers.length > 0) {
      const idsToFlag = linkedMembers.map((m) => m?.id).filter(Boolean);
      if (idsToFlag.length > 0) {
        const { error: flagErr } = await supabase
          .from('commander_members')
          .update({ membership_status: 'self_excluded' })
          .in('id', idsToFlag)
          .neq('membership_status', 'banned');
        if (flagErr) {
          console.warn('Player self-exclusion member sync warning:', flagErr.message || flagErr);
        }
      }
    }

    await writeExclusionAuditLog(supabase, {
      venueId: venue_id || null,
      user,
      action: 'self_exclusion_created',
      targetId: exclusion?.id || user.id,
      metadata: {
        exclusion_id: exclusion?.id || null,
        player_id: user.id,
        member_id: linkedMemberId,
        exclusion_type: storedType,
        scope: venue_id ? 'venue' : 'network',
        duration_days: days,
        expires_at,
      },
      req,
    });

    return res.status(201).json({
      success: true,
      data: { exclusion }
    });
  } catch (error) {
    console.warn('Create exclusion error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Exclusion' }
    });
  }
}

/**
 * PATCH: Manager-only Lift or Extend exclusion.
 */
async function handlePatch(req, res) {
  const terminalManager = await guardManager(req, res);
  if (!terminalManager) return;

  const resolved = await resolveApprovingStaff(req, terminalManager);
  if (resolved.error) {
    return res.status(resolved.error.status).json({
      success: false,
      error: { code: 'FORBIDDEN', message: resolved.error.message },
    });
  }
  const manager = resolved.staff;

  const { exclusion_id, action, extend_days, reason: liftReasonRaw } = req.body || {};
  if (!exclusion_id || !['lift', 'extend'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_REQUEST', message: 'Exclusion ID And Valid Action Required' }
    });
  }

  const supabase = getSupabase();

  try {
    // Handle synthetic venue bans that exist only on commander_members — NEVER trust req.body.member_id!
    if (String(exclusion_id).startsWith('venue-ban-')) {
      const targetMemberId = sanitizeId(String(exclusion_id).replace(/^venue-ban-/, ''));
      if (!targetMemberId) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_REQUEST', message: 'Valid Venue Ban Target Required' },
        });
      }
      if (action !== 'lift') {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_ACTION', message: 'Venue Member Ban Is Already Permanent' }
        });
      }
      const { data: bannedMember, error: bmErr } = await supabase
        .from('commander_members')
        .select('id, user_id, venue_id, first_name, last_name, membership_status, notes')
        .eq('id', targetMemberId)
        .eq('venue_id', manager.venue_id)
        .maybeSingle();
      if (bmErr) throw bmErr;
      if (!bannedMember) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Banned Member Not Found At This Venue' },
        });
      }
      if (isLawfullyErasedMember(bannedMember)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'MEMBER_ERASED',
            message: 'Lawfully Erased Privacy Tombstone Cannot Be Re-Activated',
          },
        });
      }

      await syncLinkedMembersAfterLift(supabase, {
        id: exclusion_id,
        venue_id: manager.venue_id,
        member_id: bannedMember.id,
        player_id: bannedMember.user_id || bannedMember.id,
        exclusion_type: 'venue_ban',
      });

      await writeExclusionAuditLog(supabase, {
        venueId: manager.venue_id,
        staff: manager,
        action: 'venue_ban_lifted',
        targetId: bannedMember.id,
        targetName: `${bannedMember.first_name || ''} ${bannedMember.last_name || ''}`.trim() || null,
        metadata: { exclusion_id, member_id: bannedMember.id },
        req,
      });

      return res.status(200).json({
        success: true,
        data: { message: 'Venue Ban Lifted' }
      });
    }

    const { data: exclusion, error: fetchErr } = await supabase
      .from('commander_self_exclusions')
      .select('*')
      .eq('id', exclusion_id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!exclusion) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Exclusion Not Found' }
      });
    }

    // Global / network exclusions (venue_id === null or scope in network/global/all) can ONLY
    // be lifted or modified by a platform super-admin — never a single-venue manager.
    const normalizedScope = String(exclusion.scope || '').trim().toLowerCase();
    if (
      normalizedScope === 'network' ||
      normalizedScope === 'global' ||
      normalizedScope === 'all' ||
      exclusion.venue_id === null ||
      exclusion.venue_id === undefined
    ) {
      if (!isPlatformSuperAdmin(manager)) {
        await writeExclusionAuditLog(supabase, {
          venueId: manager.venue_id ?? null,
          staff: manager,
          action: 'exclusion_modify_refused',
          targetId: exclusion.id,
          status: 'denied',
          metadata: { reason: 'network_exclusion_requires_super_admin', action },
          req,
        });
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only Platform Super-Admin Can Modify Network-Wide Exclusions'
          }
        });
      }
    } else if (denyCrossVenue(res, terminalManager, exclusion, 'Exclusion')) {
      return;
    }

    if (exclusion.lifted_at || exclusion.exclusion_status === 'lifted') {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_LIFTED', message: 'Exclusion Already Lifted' }
      });
    }

    if (action === 'lift') {
      const nowMs = Date.now();
      const exType = String(exclusion.exclusion_type || '').trim().toLowerCase();
      const isPermanentSelf = isPermanentSelfExclusionRecord(exclusion);
      const expMs = exclusion.expires_at ? new Date(exclusion.expires_at).getTime() : NaN;
      const hasUnexpiredTerm = Number.isFinite(expMs) && expMs > nowMs;

      // C-12: Patron self-exclusions and cooling-off periods are irrevocable until expires_at!
      if ((exType === 'self' || exType === 'cooling_off') && hasUnexpiredTerm) {
        const createdMs = exclusion.created_at ? new Date(exclusion.created_at).getTime() : nowMs;
        const daysElapsed = Math.floor((nowMs - createdMs) / (1000 * 60 * 60 * 24));
        const refusalCode = daysElapsed < MIN_SELF_COOLING_DAYS ? 'COOLING_PERIOD' : 'EXCLUSION_NOT_EXPIRED';
        await writeExclusionAuditLog(supabase, {
          venueId: exclusion.venue_id ?? manager.venue_id ?? null,
          staff: manager,
          action: 'exclusion_lift_refused',
          targetId: exclusion.id,
          status: 'denied',
          metadata: {
            reason: 'unexpired_patron_exclusion_irrevocable',
            exclusion_type: exclusion.exclusion_type,
            expires_at: exclusion.expires_at,
          },
          req,
        });
        return res.status(400).json({
          success: false,
          error: {
            code: refusalCode,
            message: 'Patron Self-Exclusions And Cooling-Off Periods Are Irrevocable Until Expiration'
          }
        });
      }

      // C-12: Permanent self-exclusions require owner + compliance reason + 30-day minimum + dual custody
      const liftApprovalMeta = {};
      if (isPermanentSelf) {
        const managerRole = String(manager?.role || '').trim().toLowerCase();
        if (managerRole !== 'owner' && !isPlatformSuperAdmin(manager)) {
          await writeExclusionAuditLog(supabase, {
            venueId: exclusion.venue_id ?? manager.venue_id ?? null,
            staff: manager,
            action: 'exclusion_lift_refused',
            targetId: exclusion.id,
            status: 'denied',
            metadata: { reason: 'permanent_lift_requires_owner', actor_role: managerRole },
            req,
          });
          return res.status(403).json({
            success: false,
            error: {
              code: 'OWNER_REQUIRED',
              message: 'Lifting A Permanent Self-Exclusion Requires Venue Owner Authority'
            }
          });
        }

        const cleanComplianceReason = typeof liftReasonRaw === 'string' ? liftReasonRaw.trim() : '';
        if (cleanComplianceReason.length < MIN_PERMANENT_LIFT_REASON_LEN) {
          await writeExclusionAuditLog(supabase, {
            venueId: exclusion.venue_id ?? manager.venue_id ?? null,
            staff: manager,
            action: 'exclusion_lift_refused',
            targetId: exclusion.id,
            status: 'denied',
            metadata: { reason: 'missing_compliance_reason' },
            req,
          });
          return res.status(400).json({
            success: false,
            error: {
              code: 'COMPLIANCE_REASON_REQUIRED',
              message: 'A Documented Compliance Reason (At Least 10 Characters) Is Required To Lift A Permanent Self-Exclusion'
            }
          });
        }

        const createdMs = exclusion.created_at ? new Date(exclusion.created_at).getTime() : nowMs;
        const daysSinceStart = Math.floor((nowMs - createdMs) / (1000 * 60 * 60 * 24));
        if (daysSinceStart < MIN_PERMANENT_LIFT_DAYS) {
          await writeExclusionAuditLog(supabase, {
            venueId: exclusion.venue_id ?? manager.venue_id ?? null,
            staff: manager,
            action: 'exclusion_lift_refused',
            targetId: exclusion.id,
            status: 'denied',
            metadata: { reason: 'permanent_30_day_minimum_not_met', days_elapsed: daysSinceStart },
            req,
          });
          return res.status(403).json({
            success: false,
            error: {
              code: 'COOLING_PERIOD',
              message: `Permanent Self-Exclusions Require A Minimum ${MIN_PERMANENT_LIFT_DAYS}-Day Waiting Period (${MIN_PERMANENT_LIFT_DAYS - daysSinceStart} Days Remaining)`
            }
          });
        }

        if (!isPlatformSuperAdmin(manager) && exclusion.venue_id !== null && exclusion.venue_id !== undefined) {
          if (await refuseWithoutDualCustody(supabase, res, {
            venueId: exclusion.venue_id,
            amount: 0,
            actorStaff: manager,
            terminalStaff: terminalManager,
            req,
            what: 'Lifting A Permanent Self-Exclusion',
            forceDualCustody: true,
            approvalOut: liftApprovalMeta,
          })) {
            await writeExclusionAuditLog(supabase, {
              venueId: exclusion.venue_id,
              staff: manager,
              action: 'exclusion_lift_refused',
              targetId: exclusion.id,
              status: 'denied',
              metadata: { reason: 'dual_custody_required' },
              req,
            });
            return;
          }
        }
      }

      const { data: updated, error: liftErr } = await supabase
        .from('commander_self_exclusions')
        .update({
          exclusion_status: 'lifted',
          lifted_at: new Date().toISOString(),
          lifted_by: manager.id || manager.user_id || null
        })
        .eq('id', exclusion_id)
        .select()
        .maybeSingle();

      if (liftErr) throw liftErr;

      // Sync linked member status ONLY using exclusion.member_id / exclusion.player_id (never req.body.member_id!)
      // and ONLY when zero other active exclusions remain (skipping lawfully erased tombstones)!
      await syncLinkedMembersAfterLift(supabase, exclusion);

      await writeExclusionAuditLog(supabase, {
        venueId: exclusion.venue_id ?? manager.venue_id ?? null,
        staff: manager,
        action: exclusion.exclusion_type === 'venue_ban' ? 'venue_ban_lifted' : 'self_exclusion_lifted',
        targetId: exclusion.id,
        metadata: {
          exclusion_id: exclusion.id,
          player_id: exclusion.player_id || null,
          member_id: exclusion.member_id || null,
          exclusion_type: exclusion.exclusion_type,
          reason: typeof liftReasonRaw === 'string' ? liftReasonRaw.trim().slice(0, 500) : null,
          ...(liftApprovalMeta.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
          ...(liftApprovalMeta.approver_id ? { dual_custody_approver_id: liftApprovalMeta.approver_id } : {}),
        },
        req,
      });

      return res.status(200).json({
        success: true,
        data: { exclusion: updated, message: 'Exclusion Lifted' }
      });
    }

    // action === 'extend'
    const makePermanent = extend_days === null || extend_days === 'permanent' || Number(extend_days) <= 0;
    const addDays = makePermanent ? null : parseInt(extend_days, 10);

    if (!makePermanent && (!Number.isFinite(addDays) || addDays < 1 || addDays > 36500)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DURATION', message: 'Extension Days Must Be Positive Or Permanent' }
      });
    }

    let nextExpiresAt = null;
    let nextDurationDays = null;

    if (!makePermanent) {
      const baseMs = exclusion.expires_at
        ? Math.max(Date.now(), new Date(exclusion.expires_at).getTime())
        : Date.now();
      nextExpiresAt = new Date(baseMs + addDays * 24 * 60 * 60 * 1000).toISOString();
      nextDurationDays = (Number(exclusion.duration_days) || 0) + addDays;
    }

    const { data: extended, error: extErr } = await supabase
      .from('commander_self_exclusions')
      .update({
        expires_at: nextExpiresAt,
        duration_days: nextDurationDays,
        ...(makePermanent && exclusion.exclusion_type !== 'venue_ban' ? { exclusion_type: 'permanent' } : {}),
        exclusion_status: 'active'
      })
      .eq('id', exclusion_id)
      .select()
      .maybeSingle();

    if (extErr) throw extErr;

    await writeExclusionAuditLog(supabase, {
      venueId: exclusion.venue_id ?? manager.venue_id ?? null,
      staff: manager,
      action: 'self_exclusion_extended',
      targetId: exclusion.id,
      metadata: {
        exclusion_id: exclusion.id,
        make_permanent: makePermanent,
        added_days: addDays,
        expires_at: nextExpiresAt,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        exclusion: extended,
        message: makePermanent ? 'Exclusion Extended Permanently' : `Exclusion Extended By ${addDays} Days`
      }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Patch exclusion error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Exclusion' }
    });
  }
}

/**
 * DELETE: Player self-lift (after 7-day cooling-off) OR manager lift via x-staff-session.
 */
async function handleRemove(req, res) {
  if (req.headers['x-staff-session']) {
    req.body = { ...(req.body || {}), action: 'lift' };
    return handlePatch(req, res);
  }

  const supabase = getSupabase();
  const user = await authenticatePlayerBearer(req, res, supabase);
  if (!user) return;

  const { exclusion_id } = req.body || {};
  if (!exclusion_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Exclusion ID Required' }
    });
  }

  try {
    const { data: exclusion, error: fetchErr } = await supabase
      .from('commander_self_exclusions')
      .select('*')
      .eq('id', exclusion_id)
      .eq('player_id', user.id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;

    if (!exclusion) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Exclusion Not Found' }
      });
    }

    if (exclusion.lifted_at || exclusion.exclusion_status === 'lifted') {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_LIFTED', message: 'Exclusion Already Lifted' }
      });
    }

    const exType = String(exclusion.exclusion_type || '').trim().toLowerCase();

    // Room-placed restrictions (venue_ban / cooling_off) cannot be lifted by the player
    if (exType !== 'self' && exType !== 'permanent') {
      await writeExclusionAuditLog(supabase, {
        venueId: exclusion.venue_id ?? null,
        user,
        action: 'player_exclusion_lift_refused',
        targetId: exclusion.id,
        status: 'denied',
        metadata: { reason: 'room_placed_restriction', exclusion_type: exclusion.exclusion_type },
        req,
      });
      return res.status(403).json({
        success: false,
        error: {
          code: 'ROOM_PLACED_EXCLUSION',
          message: 'This Restriction Was Placed By The Room And Can Only Be Lifted By The Room'
        }
      });
    }

    const nowMs = Date.now();
    const daysSinceStart = Math.floor(
      (nowMs - new Date(exclusion.created_at).getTime()) / (1000 * 60 * 60 * 24)
    );

    if (exType === 'self' && daysSinceStart < MIN_SELF_COOLING_DAYS) {
      await writeExclusionAuditLog(supabase, {
        venueId: exclusion.venue_id ?? null,
        user,
        action: 'player_exclusion_lift_refused',
        targetId: exclusion.id,
        status: 'denied',
        metadata: { reason: 'seven_day_minimum_cooling', days_elapsed: daysSinceStart },
        req,
      });
      return res.status(400).json({
        success: false,
        error: {
          code: 'COOLING_PERIOD',
          message: `Cannot Remove Exclusion For ${MIN_SELF_COOLING_DAYS - daysSinceStart} More Days`
        }
      });
    }

    // C-12: NEVER allow a player to lift a permanent exclusion (exclusion_type === 'permanent' OR expires_at === null)
    if (isPermanentSelfExclusionRecord(exclusion)) {
      await writeExclusionAuditLog(supabase, {
        venueId: exclusion.venue_id ?? null,
        user,
        action: 'player_exclusion_lift_refused',
        targetId: exclusion.id,
        status: 'denied',
        metadata: { reason: 'permanent_self_exclusion_irrevocable', exclusion_type: exclusion.exclusion_type },
        req,
      });
      return res.status(403).json({
        success: false,
        error: {
          code: 'PERMANENT_EXCLUSION',
          message: 'Permanent Self-Exclusions Cannot Be Lifted By The Player'
        }
      });
    }

    // C-12: NEVER allow lifting an unexpired self / cooling_off exclusion before expires_at
    const expMs = exclusion.expires_at ? new Date(exclusion.expires_at).getTime() : NaN;
    if (!Number.isFinite(expMs) || expMs > nowMs) {
      await writeExclusionAuditLog(supabase, {
        venueId: exclusion.venue_id ?? null,
        user,
        action: 'player_exclusion_lift_refused',
        targetId: exclusion.id,
        status: 'denied',
        metadata: { reason: 'unexpired_self_exclusion', expires_at: exclusion.expires_at },
        req,
      });
      return res.status(403).json({
        success: false,
        error: {
          code: 'EXCLUSION_NOT_EXPIRED',
          message: 'Self-Exclusion Cannot Be Lifted Before Its Expiration Date'
        }
      });
    }

    const { error } = await supabase
      .from('commander_self_exclusions')
      .update({
        exclusion_status: 'lifted',
        lifted_at: new Date().toISOString(),
        lifted_by: user.id
      })
      .eq('id', exclusion_id);

    if (error) throw error;

    await syncLinkedMembersAfterLift(supabase, exclusion);

    await writeExclusionAuditLog(supabase, {
      venueId: exclusion.venue_id ?? null,
      user,
      action: 'self_exclusion_lifted',
      targetId: exclusion.id,
      metadata: { exclusion_id: exclusion.id, lifted_by_player: true },
      req,
    });

    return res.status(200).json({
      success: true,
      data: { message: 'Exclusion Lifted' }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Remove exclusion error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Remove Exclusion' }
    });
  }
}
