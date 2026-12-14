/**
 * Server helpers shared by the league season-operation routes (2026-12-13):
 * venue scope, role checks, the audit trail and the rules lock.
 */
import { LEAGUE_BOARD_SELECT } from './leagueBoard';
import { verifyPin } from './auth';

/** Same rule as pages/api/leagues/index.js: home venue or listed venue. */
export function leagueBelongsToVenue(league, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return false;
  if (!league || typeof league !== 'object') return false;
  const want = String(venueId);
  if (league.venue_id !== undefined && league.venue_id !== null && String(league.venue_id) === want) return true;
  return Array.isArray(league.venues) && league.venues.some(v => String(v) === want);
}

/**
 * The room a league row is filed under. A league is stamped with venue_id OR
 * carries only its venues list (most existing leagues), so a write must never
 * use venue_id alone: that produced venue 0 rows for list-only leagues. The
 * acting staff member's room wins when that room is one of the league's.
 */
export function leagueHomeVenue(league, staff = null) {
  const own = staff && staff.venue_id !== undefined && staff.venue_id !== null && leagueBelongsToVenue(league, staff.venue_id) ? Number(staff.venue_id) : null;
  if (Number.isFinite(own) && own > 0) return own;
  for (const v of [league?.venue_id, ...(Array.isArray(league?.venues) ? league.venues : [])]) {
    const n = Number(v);
    if (v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Every status a league may hold. */
export const VALID_LEAGUE_STATUSES = Object.freeze(['upcoming', 'active', 'completed', 'closed', 'cancelled']);

export const LEAGUE_MANAGER_ROLES = ['owner', 'manager', 'admin'];
export const LEAGUE_SUPERVISOR_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'td'];

export function staffRole(staff) {
  return String(staff?.role || '').toLowerCase();
}

export function staffName(staff) {
  return staff?.display_name || staff?.name || staff?.profiles?.display_name || 'Staff';
}

export function staffUuid(staff) {
  const id = staff?.id ? String(staff.id) : '';
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

export function sendError(res, status, code, message, extra = {}) {
  return res.status(status).json({ success: false, error: { code, message, ...extra } });
}

/** Load a league and check the caller's venue may act on it. Sends the error itself. */
export async function loadLeagueForStaff(supabase, res, id, staff) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(String(id))) {
    sendError(res, 400, 'VALIDATION_ERROR', 'League ID Required');
    return null;
  }
  const { data: league, error } = await supabase
    .from('commander_leagues')
    .select(LEAGUE_BOARD_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!league) {
    sendError(res, 404, 'NOT_FOUND', 'League Not Found');
    return null;
  }
  const venueId = staff && staff.venue_id !== undefined && staff.venue_id !== null ? staff.venue_id : null;
  if (!leagueBelongsToVenue(league, venueId)) {
    sendError(res, 403, 'FORBIDDEN', 'You Are Not Staff At This Venue');
    return null;
  }
  return league;
}

export function requireRole(res, staff, roles, what) {
  if (roles.includes(staffRole(staff))) return true;
  sendError(res, 403, 'FORBIDDEN', `${what} Requires A ${roles.includes('floor') ? 'Supervisor' : 'Manager'} Login`);
  return false;
}

/**
 * Append one row to the league audit trail. The trail is the dispute record,
 * so a failed write fails the request that caused it.
 */
export async function writeLeagueAudit(supabase, league, staff, action, summary, payload = {}) {
  const { error } = await supabase.from('commander_league_audit_log').insert({
    league_id: league.id,
    venue_id: leagueHomeVenue(league, staff),
    action: String(action).slice(0, 60),
    actor_id: staffUuid(staff),
    actor_name: `${staffName(staff)}${staffRole(staff) ? ` (${staffRole(staff)})` : ''}`.slice(0, 120),
    summary: String(summary).slice(0, 500),
    payload: payload && typeof payload === 'object' ? payload : {},
  });
  if (error) throw error;
}

/**
 * Rules lock: once locked, changing scoring needs a manager PIN (verified at
 * this venue) or a manager login. Returns the approving staff, or null after
 * sending the refusal.
 */
export async function approveLockedChange(res, league, staff, managerPin) {
  if (LEAGUE_MANAGER_ROLES.includes(staffRole(staff))) return staff;
  const venueId = staff?.venue_id ?? league.venue_id;
  if (managerPin) {
    const approver = await verifyPin(venueId, String(managerPin));
    if (approver && LEAGUE_MANAGER_ROLES.includes(staffRole(approver))) return approver;
    sendError(res, 403, 'MANAGER_PIN_INVALID', 'Manager PIN Not Recognized');
    return null;
  }
  sendError(res, 423, 'RULES_LOCKED', 'Scoring Rules Are Locked. A Manager PIN Is Required To Change Them');
  return null;
}

export function cleanText(v, max = 200) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
