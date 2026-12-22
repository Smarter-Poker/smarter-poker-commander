/**
 * The picture a table tablet shows for the dealer who is signed in.
 *
 * One owner (2026-12-22). Before this, `dealer/scan-in` only read
 * `commander_staff.photo_url` / `commander_members.photo_url` (empty for most
 * staff), `tables/dealer-scan` returned no picture, and `dealer/tablet-data`
 * returned the dealer with no picture at all, so every refresh put the
 * placeholder portrait back even when a scan had found one.
 *
 * Order: the staff record's own photo, then the Smarter.Poker profile picture
 * of the account the staff record (or the dealer roster row) belongs to, then
 * the club member photo. Only a URL leaves this module: never a profile id.
 * A picture outage never blocks a scan or a tablet read; it answers null.
 */
import { normalizeHubAvatarUrl } from './clubAccountLink';

const STAFF_PORTRAIT_SELECT = 'id, user_id, linked_user_id, display_name, photo_url';
const RASTER_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i;

function cleanName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function ownPhoto(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  if (RASTER_DATA_URL_RE.test(raw)) return raw;
  return normalizeHubAvatarUrl(raw);
}

/** Pure: which staff row a dealer roster row belongs to. */
export function matchStaffForDealerRow(dealerRow, staffRows = []) {
  const list = Array.isArray(staffRows) ? staffRows : [];
  if (!dealerRow || list.length === 0) return null;
  const emp = dealerRow.employee_id ? String(dealerRow.employee_id) : '';
  if (emp) {
    const byId = list.find((s) => String(s.id) === emp);
    if (byId) return byId;
  }
  const uid = dealerRow.user_id ? String(dealerRow.user_id) : '';
  if (uid) {
    const byUser = list.find(
      (s) => (s.user_id && String(s.user_id) === uid) || (s.linked_user_id && String(s.linked_user_id) === uid)
    );
    if (byUser) return byUser;
  }
  const name = cleanName(dealerRow.name);
  if (name) {
    const byName = list.filter((s) => cleanName(s.display_name) === name);
    if (byName.length === 1) return byName[0];
  }
  return null;
}

export async function dealerPortraitUrl(db, { venueId, dealerId = null, staff = null, member = null } = {}) {
  if (!db || venueId === null || venueId === undefined || venueId === '') return null;
  try {
    let staffRow = staff && staff.id ? staff : null;
    let dealerRow = null;

    if (!staffRow && dealerId) {
      const { data: dRow, error: dErr } = await db
        .from('commander_dealers')
        .select('id, employee_id, user_id, name')
        .eq('id', dealerId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (dErr) throw dErr;
      dealerRow = dRow || null;
      if (dealerRow) {
        const { data: staffRows, error: sErr } = await db
          .from('commander_staff')
          .select(STAFF_PORTRAIT_SELECT)
          .eq('venue_id', venueId)
          .eq('is_active', true)
          .limit(500);
        if (sErr) throw sErr;
        staffRow = matchStaffForDealerRow(dealerRow, staffRows || []);
      }
    }

    const staffPhoto = ownPhoto(staffRow?.photo_url);
    if (staffPhoto) return staffPhoto;

    const profileIds = [staffRow?.user_id, staffRow?.linked_user_id, dealerRow?.user_id, member?.user_id]
      .filter(Boolean)
      .map(String);
    if (profileIds.length > 0) {
      const unique = [...new Set(profileIds)];
      const { data: profiles, error: pErr } = await db
        .from('profiles')
        .select('id, avatar_url')
        .in('id', unique);
      if (pErr) throw pErr;
      const byId = new Map((profiles || []).map((p) => [String(p.id), normalizeHubAvatarUrl(p.avatar_url)]));
      for (const id of unique) {
        const url = byId.get(id);
        if (url) return url;
      }
    }

    return ownPhoto(member?.photo_url);
  } catch (err) {
    console.warn('[dealer-portrait] picture lookup failed:', err?.code || err?.message || 'read failed');
    return null;
  }
}
