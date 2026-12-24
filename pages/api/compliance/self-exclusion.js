/**
 * Player Self-Exclusion & Responsible Gaming Compliance API
 * GET  /api/commander/compliance/self-exclusion - List active exclusions & cooling-off windows for venue
 * POST /api/commander/compliance/self-exclusion - Set or clear cooling-off / self-exclusion window + audit log
 *
 * Uses strictly REAL columns on `commander_self_exclusions`, `commander_members`, and `commander_audit_logs`.
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  buildSelfExclusionNoteTag,
  stripSelfExclusionNoteTag,
  parseSelfExclusionNoteTag,
  evaluateMemberExclusionRecord,
} from '../../../src/lib/commander/selfExclusionGuard';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_EXCLUSION_TYPES = new Set(['cooling_off', 'self_exclusion', 'permanent', 'temporary']);
// Same rule as responsible-gaming/exclusion.js (MIN_SELF_COOLING_DAYS).
const MIN_SELF_COOLING_DAYS = 7;
const PLAYER_REQUESTED_TYPES = new Set(['self', 'self_exclusion', 'cooling_off', 'permanent', 'temporary']);
const PLATFORM_SUPER_ADMIN_ROLES = ['super_admin', 'platform_admin'];

function isPlatformSuperAdmin(staff) {
  return Boolean(
    staff && typeof staff === 'object' && PLATFORM_SUPER_ADMIN_ROLES.includes(String(staff.role || '').toLowerCase())
  );
}

/** May this route lift this open exclusion row? */
export function exclusionMayBeClearedHere(row, nowMs = Date.now()) {
  if (!row) return false;
  const type = String(row.exclusion_type || '');
  if (type === 'venue_ban') return false;
  const expMs = row.expires_at ? new Date(row.expires_at).getTime() : NaN;
  if (Number.isFinite(expMs) && expMs <= nowMs) return true;
  if (!PLAYER_REQUESTED_TYPES.has(type)) return true;
  const createdMs = row.created_at ? new Date(row.created_at).getTime() : nowMs;
  const days = Math.floor((nowMs - createdMs) / (24 * 60 * 60 * 1000));
  return days >= MIN_SELF_COOLING_DAYS;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/self-exclusion');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): any staff session (dealer, brush,
    // security) could list the room's self-excluded players with reasons and
    // LIFT a self-exclusion. The Responsible Gaming page (owner, manager) is
    // where exclusions are read and lifted; PATCH /api/responsible-gaming/
    // exclusion already lifts for managers only.
    if (!isPlatformSuperAdmin(staff) && denyUnlessRole(res, staff, MANAGER_ROLES, 'Self-Exclusion Records')) return;

    const rawVenueId =
      req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const [exRes, memRes] = await Promise.all([
        supabase
          .from('commander_self_exclusions')
          .select('id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, duration_days, expires_at, lifted_at, created_at')
          .eq('venue_id', venueId)
          .is('lifted_at', null)
          .order('created_at', { ascending: false })
          .limit(100),
        supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, membership_status, membership_active, notes, updated_at')
          .eq('venue_id', venueId)
          .or('membership_status.in.(self_excluded,banned,suspended),notes.ilike.%[SELF_EXCLUSION:%')
          .limit(100),
      ]);

      if (exRes.error) {
        console.error('[compliance/self-exclusion] Exclusions lookup error:', exRes.error.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Self-Exclusion Records' },
        });
      }
      if (memRes.error) {
        console.warn('[compliance/self-exclusion] Members lookup warning:', memRes.error.message);
      }

      const nowMs = Date.now();
      const activeExclusions = (exRes.data || []).filter(
        (row) => evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded
      );
      const excludedMembers = (memRes.data || [])
        .map((m) => ({
          ...m,
          evaluation: evaluateMemberExclusionRecord({ member: m, nowMs }),
        }))
        .filter((m) => m.evaluation.excluded);

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          active_exclusions: activeExclusions,
          excluded_members: excludedMembers,
          total_active: activeExclusions.length + excludedMembers.length,
        },
      });
    }

    // POST — set or clear self-exclusion / cooling-off
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'set').trim().toLowerCase();
    if (action !== 'set' && action !== 'clear') {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Set Or Clear' },
      });
    }

    const playerId = body.player_id && UUID_RE.test(String(body.player_id).trim()) ? String(body.player_id).trim() : null;
    const memberId = body.member_id && UUID_RE.test(String(body.member_id).trim()) ? String(body.member_id).trim() : null;

    if (!playerId && !memberId) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Player ID Or Member ID Is Required' },
      });
    }

    const rawType = String(body.exclusion_type || 'cooling_off').trim().toLowerCase();
    const exclusionType = VALID_EXCLUSION_TYPES.has(rawType) ? rawType : 'cooling_off';
    const durationDays =
      body.duration_days != null && body.duration_days !== ''
        ? Math.max(1, Math.min(3650, Math.floor(Number(body.duration_days) || 1)))
        : exclusionType === 'permanent'
          ? null
          : 7;
    const reason = String(body.reason || '').trim().slice(0, 240);
    const rawScope = String(body.scope || 'venue').trim().toLowerCase();
    const scope = rawScope === 'network'
      ? 'network'
      : (rawScope === 'sister_clubs' || rawScope === 'venue_group' ? rawScope : 'venue');
    const isSuperAdmin = isPlatformSuperAdmin(staff);

    // 2026-12-12 (R6-2): port cross-tenant protection from responsible-gaming/exclusion.js.
    // Network-wide exclusions affect every poker room on the platform and require super-admin authority.
    if (action === 'set' && scope === 'network' && !isSuperAdmin) {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Network-Wide Exclusions Require Platform Super-Admin Authority' },
      });
    }

    const nowIso = new Date().toISOString();
    const expiresAt =
      action === 'set' && durationDays
        ? new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString()
        : null;

    let exclusionRecord = null;
    let memberRecord = null;
    let prefetchedMember = null;

    // Verify member/player belongs to this venue BEFORE mutating any table on `set`
    // (non-super-admins may never create exclusions targeting arbitrary foreign UUIDs).
    if (memberId) {
      const { data: member, error: mErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, notes, updated_at, created_at')
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (mErr) {
        console.error('[compliance/self-exclusion] Member fetch error:', mErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Member Record' },
        });
      }
      if (!member) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Member Not Found For This Venue' },
        });
      }
      prefetchedMember = member;
    }

    if (action === 'set' && playerId && !isSuperAdmin) {
      // Confirm playerId corresponds to a real member of THIS venue (by member id or linked user_id).
      const matchesPrefetched = prefetchedMember
        && (String(prefetchedMember.id) === playerId || (prefetchedMember.user_id && String(prefetchedMember.user_id) === playerId));
      if (!matchesPrefetched) {
        const { data: venueMembers, error: verifyErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, user_id')
          .eq('venue_id', venueId)
          .or(`id.eq.${playerId},user_id.eq.${playerId}`)
          .limit(1);
        if (verifyErr) {
          console.error('[compliance/self-exclusion] Venue membership verify error:', verifyErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Venue Member' },
          });
        }
        if (!Array.isArray(venueMembers) || venueMembers.length === 0) {
          timer.flush();
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
          });
        }
      }
    }

    if (playerId) {
      if (action === 'set') {
        const { data: inserted, error: insErr } = await supabase
          .from('commander_self_exclusions')
          .insert({
            venue_id: scope === 'network' ? null : venueId,
            player_id: playerId,
            exclusion_type: exclusionType,
            exclusion_status: 'active',
            scope,
            duration_days: durationDays,
            expires_at: expiresAt,
            reason: reason || 'Player Requested Responsible Gaming Cooling-Off',
            acknowledged: true,
          })
          .select('id, player_id, venue_id, exclusion_type, exclusion_status, scope, duration_days, expires_at, created_at')
          .maybeSingle();

        if (insErr) {
          console.error('[compliance/self-exclusion] Insert exclusion error:', insErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Record Self-Exclusion' },
          });
        }
        exclusionRecord = inserted;
      } else {
        // 2026-12-10 route audit (CMD-I): clearing lifted EVERY open row for
        // the player, including a self-exclusion still inside the seven-day
        // cooling-off the Responsible Gaming screen enforces, and a room's
        // venue ban. It now lifts only what the Responsible Gaming route
        // itself would lift: no venue bans here, and a player's own
        // exclusion only once its cooling-off has passed (or it expired).
        const { data: openRows, error: openErr } = await supabase
          .from('commander_self_exclusions')
          .select('id, exclusion_type, created_at, expires_at')
          .eq('player_id', playerId)
          .eq('venue_id', venueId)
          .is('lifted_at', null);
        if (openErr) {
          console.error('[compliance/self-exclusion] Open exclusion lookup error:', openErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Clear Self-Exclusion' },
          });
        }
        const nowMs = Date.now();
        const liftableIds = [];
        let coolingBlocked = false;
        for (const row of openRows || []) {
          if (!exclusionMayBeClearedHere(row, nowMs)) {
            if (String(row.exclusion_type) !== 'venue_ban') coolingBlocked = true;
            continue;
          }
          liftableIds.push(row.id);
        }
        if (coolingBlocked) {
          timer.flush();
          return res.status(400).json({
            success: false,
            error: { code: 'COOLING_PERIOD', message: 'Self-Exclusion Is Still In Its Cooling-Off Period' },
          });
        }
        const { data: lifted, error: liftErr } = liftableIds.length === 0
          ? { data: [], error: null }
          : await supabase
            .from('commander_self_exclusions')
            .update({
              lifted_at: nowIso,
              lifted_by: staff.user_id || null,
              exclusion_status: 'lifted',
            })
            .eq('player_id', playerId)
            .eq('venue_id', venueId)
            .in('id', liftableIds)
            .is('lifted_at', null)
            .select('id, player_id, exclusion_status, lifted_at');

        if (liftErr) {
          console.error('[compliance/self-exclusion] Lift exclusion error:', liftErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Clear Self-Exclusion' },
          });
        }
        exclusionRecord = lifted || [];
      }
    }

    if (memberId && prefetchedMember) {
      const member = prefetchedMember;
      const currentStatus = String(member.membership_status || '').toLowerCase();

      // 2026-12-12 (R6-2): `action: 'clear'` with only `member_id` MUST enforce
      // the same 7-day MIN_SELF_COOLING_DAYS cooling-off window (and check any
      // linked commander_self_exclusions rows) as the `player_id` path.
      if (action === 'clear') {
        const nowMs = Date.now();
        const linkedIds = [...new Set([member.id, member.user_id].filter(Boolean).map(String))];
        if (linkedIds.length > 0) {
          const { data: linkedRows, error: linkedErr } = await supabase
            .from('commander_self_exclusions')
            .select('id, player_id, exclusion_type, created_at, expires_at')
            .in('player_id', linkedIds)
            .eq('venue_id', venueId)
            .is('lifted_at', null);
          if (linkedErr) {
            console.error('[compliance/self-exclusion] Linked exclusion lookup error:', linkedErr.message);
            timer.flush();
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Clear Self-Exclusion' },
            });
          }
          const liftableLinkedIds = [];
          let linkedCoolingBlocked = false;
          for (const row of linkedRows || []) {
            if (!exclusionMayBeClearedHere(row, nowMs)) {
              if (String(row.exclusion_type) !== 'venue_ban') linkedCoolingBlocked = true;
              continue;
            }
            liftableLinkedIds.push(row.id);
          }
          if (linkedCoolingBlocked) {
            timer.flush();
            return res.status(400).json({
              success: false,
              error: { code: 'COOLING_PERIOD', message: 'Self-Exclusion Is Still In Its Cooling-Off Period' },
            });
          }
          if (liftableLinkedIds.length > 0) {
            const { data: liftedLinked, error: liftLinkedErr } = await supabase
              .from('commander_self_exclusions')
              .update({
                lifted_at: nowIso,
                lifted_by: staff.user_id || null,
                exclusion_status: 'lifted',
              })
              .eq('venue_id', venueId)
              .in('id', liftableLinkedIds)
              .is('lifted_at', null)
              .select('id, player_id, exclusion_status, lifted_at');
            if (liftLinkedErr) {
              console.error('[compliance/self-exclusion] Lift linked exclusion error:', liftLinkedErr.message);
              timer.flush();
              return res.status(500).json({
                success: false,
                error: { code: 'DATABASE_ERROR', message: 'Failed To Clear Self-Exclusion' },
              });
            }
            if (!exclusionRecord) exclusionRecord = liftedLinked || [];
          }
        }

        const parsedTag = parseSelfExclusionNoteTag(member.notes);
        if (currentStatus === 'self_excluded' || parsedTag) {
          const syntheticRow = {
            exclusion_type: parsedTag?.exclusion_type || 'self_exclusion',
            expires_at: parsedTag?.expires_at || null,
            created_at: member.updated_at || member.created_at || nowIso,
          };
          if (!exclusionMayBeClearedHere(syntheticRow, nowMs)) {
            timer.flush();
            return res.status(400).json({
              success: false,
              error: { code: 'COOLING_PERIOD', message: 'Self-Exclusion Is Still In Its Cooling-Off Period' },
            });
          }
        }
      }

      const cleanBaseNotes = stripSelfExclusionNoteTag(member.notes);
      const nextNotes =
        action === 'set'
          ? [cleanBaseNotes, buildSelfExclusionNoteTag({ exclusionType, expiresAt })].filter(Boolean).join(' ')
          : cleanBaseNotes;

      // 2026-12-10 route audit (CMD-I): set/clear moved the membership
      // status from whatever it was, so clearing a self-exclusion re-activated
      // a banned or suspended member, and setting one over a ban replaced
      // the ban. Only a member this route excluded goes back to active, and
      // a ban or suspension keeps its status (the exclusion tag is still
      // recorded in the notes).
      const holdsOtherRestriction = currentStatus === 'banned' || currentStatus === 'suspended';
      const nextStatus = action === 'set'
        ? (holdsOtherRestriction ? member.membership_status : 'self_excluded')
        : (currentStatus === 'self_excluded' ? 'active' : member.membership_status);
      const { data: updatedMember, error: updMemErr } = await supabase
        .from('commander_members')
        .update({
          membership_status: nextStatus,
          notes: nextNotes,
          updated_at: nowIso,
        })
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .select('id, venue_id, membership_status, notes, updated_at')
        .maybeSingle();

      if (updMemErr) {
        console.error('[compliance/self-exclusion] Member update error:', updMemErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Member Exclusion Status' },
        });
      }
      memberRecord = updatedMember;
    }

    // Resolve optional real staff_id for audit entry
    let resolvedStaffId = null;
    if (staff.id) {
      const { data: staffRow, error: sErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (sErr) console.warn('[compliance/self-exclusion] Staff lookup warning:', sErr.message);
      else if (staffRow?.id) resolvedStaffId = staffRow.id;
    }

    const { error: auditErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: venueId,
        action: action === 'set' ? 'self_exclusion_set' : 'self_exclusion_cleared',
        action_category: normalizeAuditCategory('compliance'),
        target_type: 'self_exclusion',
        target_id: playerId || memberId,
        target_name: exclusionType,
        actor_type: 'staff',
        actor_name: staff.display_name || staff.name || 'Floor Staff',
        staff_id: resolvedStaffId,
        status: 'success',
        metadata: {
          category_detail: 'compliance',
          action,
          player_id: playerId,
          member_id: memberId,
          exclusion_type: exclusionType,
          duration_days: durationDays,
          expires_at: expiresAt,
          scope,
          reason,
        },
      });
    if (auditErr) {
      console.warn('[compliance/self-exclusion] Audit insert warning:', auditErr.message);
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        action,
        exclusion: exclusionRecord,
        member: memberRecord,
        expires_at: expiresAt,
      },
      message:
        action === 'set'
          ? 'Player Self-Exclusion Window Activated'
          : 'Player Self-Exclusion Window Cleared',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[compliance/self-exclusion] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
