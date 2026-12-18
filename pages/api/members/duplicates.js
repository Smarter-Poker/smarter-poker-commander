/**
 * Likely Duplicate Members (read only)
 * GET /api/commander/members/duplicates?venue_id=&limit=&offset=
 *
 * Managers only (owner, manager, admin), this venue only. Lists groups of
 * member records that are probably one person: the same ID number (and
 * state), or the same date of birth with a similar name. The grouping rules
 * live in src/lib/commander/memberDuplicates.js. Nothing is written.
 *
 * Response data:
 *   groups[]: { key, reasons[], reason_labels[], members[] }
 *     members[]: { id, first_name, last_name, member_number, created_at,
 *                  date_of_birth, id_state, id_number_masked, linked,
 *                  membership_status }  (filtered through memberRowFor, raw
 *                  ID numbers never leave this route)
 *   total, limit, offset, truncated (more groups after this page),
 *   scanned (records compared), scan_truncated (the venue has more records
 *   than one scan reads; the oldest MAX_SCAN were compared).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DUPLICATE_REASONS, duplicateMemberView, findDuplicateGroups, pageGroups } from '../../../src/lib/commander/memberDuplicates';

export const SCAN_PAGE = 1000;
export const MAX_SCAN = 20000;
const SCAN_COLUMNS = 'id, venue_id, first_name, last_name, date_of_birth, id_number, id_state, member_number, created_at, user_id, membership_status';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/duplicates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Read every member of the venue, oldest first, up to MAX_SCAN. Lawfully erased records are left out. */
export async function scanVenueMembers(client, venueId) {
  const rows = [];
  for (let offset = 0; offset < MAX_SCAN; offset += SCAN_PAGE) {
    const { data, error } = await client
      .from('commander_members')
      .select(SCAN_COLUMNS)
      .eq('venue_id', venueId)
      .or('notes.is.null,notes.not.ilike.%[LAWFUL-ERASURE-TOMBSTONE:%')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + SCAN_PAGE - 1);
    if (error) return { rows, error };
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    if (page.length < SCAN_PAGE) return { rows, error: null, truncated: false };
  }
  return { rows, error: null, truncated: true };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Duplicate Member Review')) return;

    const venueId = req.query.venue_id ?? staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const scan = await scanVenueMembers(getSupabase(), venueId);
    if (scan.error) {
      console.warn('[members/duplicates] member scan failed:', scan.error.message || scan.error);
      return res.status(503).json({
        success: false,
        code: 'DUPLICATE_SCAN_UNAVAILABLE',
        error: 'Could Not Read Members To Compare. Please Try Again.',
      });
    }

    const { groups } = findDuplicateGroups(scan.rows);
    const page = pageGroups(groups, { limit: req.query.limit, offset: req.query.offset });
    const byId = new Map(scan.rows.map((m) => [String(m.id), m]));

    return res.status(200).json({
      success: true,
      data: {
        groups: page.groups.map((g) => ({
          key: g.key,
          reasons: g.reasons,
          reason_labels: g.reasons.map((r) => DUPLICATE_REASONS[r]),
          members: g.member_ids.map((id) => duplicateMemberView(staff, byId.get(id))),
        })),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        truncated: page.truncated,
        scanned: scan.rows.length,
        scan_truncated: Boolean(scan.truncated),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[members/duplicates] error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
