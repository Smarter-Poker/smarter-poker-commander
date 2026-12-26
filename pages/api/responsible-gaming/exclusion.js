/**
 * Responsible Gaming Exclusions Registry & Management API
 * GET    /api/commander/responsible-gaming/exclusion - Staff venue exclusion registry + KPI counts
 * POST   /api/commander/responsible-gaming/exclusion - Player self-exclusion OR staff-assisted exclusion/venue ban
 * PATCH  /api/commander/responsible-gaming/exclusion - Manager lift or extend exclusion
 * DELETE /api/commander/responsible-gaming/exclusion - Player self-lift (after cooling-off) OR manager lift
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager, requireAuth } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { exclusionAppliesToVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('responsible-gaming/exclusion');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_EXCLUSION_TYPES = ['self', 'cooling_off', 'venue_ban'];
const VALID_SCOPES = ['venue', 'network'];
const MIN_SELF_COOLING_DAYS = 7;
const PLATFORM_SUPER_ADMIN_ROLES = ['super_admin', 'platform_admin'];
const MANAGER_OR_ADMIN_ROLES = ['owner', 'manager', 'super_admin', 'platform_admin'];

function isPlatformSuperAdmin(staff) {
  return Boolean(
    staff && typeof staff === 'object' && PLATFORM_SUPER_ADMIN_ROLES.includes(String(staff.role || '').toLowerCase())
  );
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

/**
 * GET: Staff-authenticated venue exclusions registry + real member/exclusion KPIs,
 * OR authenticated player self-read (returns ONLY the caller's own exclusions).
 */
async function handleList(req, res) {
  const isPlayerSelfQuery =
    !req.headers['x-staff-session'] &&
    (req.query?.self === '1' || (!req.query?.venue_id && Boolean(req.headers?.authorization)));
  if (isPlayerSelfQuery) {
    const user = await requireAuth(req, res);
    if (!user) return;
    const supabase = getSupabase();
    const { data: linkedMembers, error: linkedErr } = await supabase
      .from('commander_members')
      .select('id, venue_id')
      .eq('user_id', user.id)
      .limit(50);
    if (linkedErr) {
      console.warn('[responsible-gaming/exclusion] linked members lookup warning:', linkedErr.message || linkedErr);
    }
    const candidateIds = Array.from(
      new Set([String(user.id), ...(linkedMembers || []).map((m) => String(m.id))].filter(Boolean))
    );
    const [byPlayerRes, byMemberRes] = await Promise.all([
      supabase
        .from('commander_self_exclusions')
        .select('*')
        .in('player_id', candidateIds)
        .order('created_at', { ascending: false })
        .limit(100),
      linkedMembers?.length
        ? supabase
            .from('commander_self_exclusions')
            .select('*')
            .in('member_id', linkedMembers.map((m) => m.id))
            .order('created_at', { ascending: false })
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (byPlayerRes.error) throw byPlayerRes.error;
    const seen = new Set();
    const nowMs = Date.now();
    const merged = [...(byPlayerRes.data || []), ...(byMemberRes.data || [])]
      .filter((row) => {
        if (!row?.id || seen.has(String(row.id))) return false;
        seen.add(String(row.id));
        return true;
      })
      .map((ex) => ({
        ...ex,
        computed_status: classifyExclusion(ex, nowMs),
        is_permanent: !ex.expires_at,
      }));
    const active = merged.filter((r) => r.computed_status === 'active');
    return res.status(200).json({
      success: true,
      data: {
        exclusions: merged,
        active_exclusion: active[0] || null,
        is_excluded: active.length > 0,
      },
    });
  }

  const staff = await guardStaff(req, res);
  if (!staff) return;
  // Route audit 2026-12-10 (CMD-G): the registry (names, reasons, expiry) is
  // the Responsible Gaming page, owner and manager. Any staff session read it.
  // The floor still sees who is excluded through member search and check-in.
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
  const supabase = getSupabase();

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
    const isPermanent = rawDuration === null || rawDuration === undefined || rawDuration === '' || rawDuration === 'permanent' || Number(rawDuration) <= 0;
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

      // Sync venue_ban onto commander_members when a venue member record exists
      if (exclusionType === 'venue_ban' && memberRecord?.id) {
        const { error: banErr } = await supabase
          .from('commander_members')
          .update({ membership_status: 'banned' })
          .eq('id', memberRecord.id)
          .eq('venue_id', venueId);
        if (banErr) {
          console.warn('Sync venue_ban to commander_members warning:', banErr);
        }
      }

      await logAudit({
        venue_id: venueId,
        staff_id: staff.id || null,
        user_id: staff.user_id || staff.linked_user_id || null,
        action: 'responsible_gaming_exclusion_created',
        category: 'compliance',
        target_type: 'self_exclusion',
        target_id: exclusion?.id || canonicalPlayerId,
        details: {
          exclusion_type: exclusionType,
          scope,
          duration_days: days,
          is_permanent: isPermanent,
          member_id: memberRecord?.id || null,
        },
      }).catch(() => {});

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

  // Player self-service path (supports permanent duration_days: null | 'permanent' | 0)
  const user = await requireAuth(req, res);
  if (!user) return;

  const body = req.body || {};
  const { venue_id, duration_days, reason, permanent } = body;
  const hasDurationKey = Object.prototype.hasOwnProperty.call(body, 'duration_days') || permanent === true;
  if (!hasDurationKey) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Duration Days Or Permanent Flag Required' }
    });
  }

  try {
    const requestedPermanent =
      permanent === true ||
      duration_days === null ||
      duration_days === 'permanent' ||
      duration_days === 0 ||
      duration_days === '0';
    const days = requestedPermanent ? null : parseInt(duration_days, 10);
    if (!requestedPermanent && (!Number.isFinite(days) || days < 1 || days > 36500)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DURATION', message: 'Duration Must Be Between 1 And 36500 Days Or Permanent' }
      });
    }
    const isPermanent = requestedPermanent;
    let expires_at = null;
    if (!isPermanent) {
      const expiry = new Date();
      expiry.setDate(expiry.getDate() + days);
      expires_at = expiry.toISOString();
    }

    const { data: exclusion, error } = await supabase
      .from('commander_self_exclusions')
      .insert({
        player_id: user.id,
        exclusion_type: 'self',
        scope: venue_id ? 'venue' : 'network',
        venue_id: venue_id || null,
        duration_days: isPermanent ? null : days,
        expires_at,
        reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : null,
        exclusion_status: 'active'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    await logAudit({
      venue_id: venue_id || null,
      user_id: user.id,
      action: 'player_self_exclusion_enrolled',
      category: 'compliance',
      target_type: 'self_exclusion',
      target_id: exclusion?.id || user.id,
      details: {
        scope: venue_id ? 'venue' : 'network',
        duration_days: isPermanent ? null : days,
        is_permanent: isPermanent,
      },
    }).catch(() => {});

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
  const manager = await guardManager(req, res);
  if (!manager) return;

  const { exclusion_id, action, extend_days, member_id } = req.body || {};
  if (!exclusion_id || !['lift', 'extend'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_REQUEST', message: 'Exclusion ID And Valid Action Required' }
    });
  }

  const supabase = getSupabase();

  try {
    // Handle synthetic venue bans that exist only on commander_members
    if (String(exclusion_id).startsWith('venue-ban-')) {
      const targetMemberId = sanitizeId(member_id || String(exclusion_id).replace(/^venue-ban-/, ''));
      if (action !== 'lift') {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_ACTION', message: 'Venue Member Ban Is Already Permanent' }
        });
      }
      const { data: targetMemberRow, error: targetFetchErr } = await supabase
        .from('commander_members')
        .select('id, first_name, last_name, membership_status, notes')
        .eq('id', targetMemberId)
        .eq('venue_id', manager.venue_id)
        .maybeSingle();
      if (targetFetchErr) throw targetFetchErr;
      if (isLawfullyErasedMember(targetMemberRow)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'MEMBER_ERASED',
            message: 'Lawfully Erased Privacy Tombstone Cannot Be Re-Activated',
          },
        });
      }
      const { error: unbanErr } = await supabase
        .from('commander_members')
        .update({ membership_status: 'active' })
        .eq('id', targetMemberId)
        .eq('venue_id', manager.venue_id);
      if (unbanErr) throw unbanErr;

      await logAudit({
        venue_id: manager.venue_id,
        staff_id: manager.id || null,
        user_id: manager.user_id || manager.linked_user_id || null,
        action: 'venue_ban_lifted',
        category: 'compliance',
        target_type: 'member',
        target_id: targetMemberId,
      }).catch(() => {});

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
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only Platform Super-Admin Can Modify Network-Wide Exclusions'
          }
        });
      }
    } else if (denyCrossVenue(res, manager, exclusion, 'Exclusion')) {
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
      const isAlreadyExpired = exclusion.expires_at && new Date(exclusion.expires_at).getTime() <= nowMs;

      if (exclusion.exclusion_type === 'self' && !isAlreadyExpired) {
        const createdMs = exclusion.created_at ? new Date(exclusion.created_at).getTime() : nowMs;
        const daysSinceStart = Math.floor((nowMs - createdMs) / (1000 * 60 * 60 * 24));
        if (daysSinceStart < MIN_SELF_COOLING_DAYS) {
          const remaining = MIN_SELF_COOLING_DAYS - daysSinceStart;
          return res.status(400).json({
            success: false,
            error: {
              code: 'COOLING_PERIOD',
              message: `Cooling-Off Period Active (${remaining} Days Remaining)`
            }
          });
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

      // If lifting a venue ban, reinstate member status at this venue (unless lawfully erased)
      if (exclusion.exclusion_type === 'venue_ban') {
        const targetId = sanitizeId(member_id || exclusion.member_id || exclusion.player_id);
        if (targetId && manager.venue_id !== null && manager.venue_id !== undefined) {
          const { data: checkMem, error: checkMemErr } = await supabase
            .from('commander_members')
            .select('id, first_name, last_name, membership_status, notes')
            .eq('venue_id', manager.venue_id)
            .eq('id', targetId)
            .maybeSingle();
          if (checkMemErr) {
            console.warn('[responsible-gaming/exclusion] reinstate check lookup warning:', checkMemErr.message || checkMemErr);
          }
          if (checkMem && !isLawfullyErasedMember(checkMem)) {
            const { error: reinstateErr } = await supabase
              .from('commander_members')
              .update({ membership_status: 'active' })
              .eq('venue_id', manager.venue_id)
              .eq('id', targetId);
            if (reinstateErr) throw reinstateErr;
          }
        }
      }

      await logAudit({
        venue_id: manager.venue_id || exclusion.venue_id || null,
        staff_id: manager.id || null,
        user_id: manager.user_id || manager.linked_user_id || null,
        action: 'responsible_gaming_exclusion_lifted',
        category: 'compliance',
        target_type: 'self_exclusion',
        target_id: exclusion_id,
      }).catch(() => {});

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
        exclusion_status: 'active'
      })
      .eq('id', exclusion_id)
      .select()
      .maybeSingle();

    if (extErr) throw extErr;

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

  const user = await requireAuth(req, res);
  if (!user) return;

  const { exclusion_id } = req.body || {};
  if (!exclusion_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Exclusion ID Required' }
    });
  }

  try {
    const supabase = getSupabase();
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

    if (exclusion.lifted_at) {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_LIFTED', message: 'Exclusion Already Lifted' }
      });
    }

    // 2026-12-10 route audit: this path only asked whose account the row was
    // on, so a player the room had banned (venue_ban) or put on a staff
    // cooling-off could lift it themselves once the row was a week old. A
    // player lifts only what they placed on themselves; anything the room
    // placed is lifted by the room (PATCH, manager session).
    if (exclusion.exclusion_type !== 'self') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'ROOM_PLACED_EXCLUSION',
          message: 'This Restriction Was Placed By The Room And Can Only Be Lifted By The Room'
        }
      });
    }

    const daysSinceStart = Math.floor(
      (Date.now() - new Date(exclusion.created_at).getTime()) / (1000 * 60 * 60 * 24)
    );

    if (daysSinceStart < MIN_SELF_COOLING_DAYS) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'COOLING_PERIOD',
          message: `Cannot Remove Exclusion For ${MIN_SELF_COOLING_DAYS - daysSinceStart} More Days`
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
