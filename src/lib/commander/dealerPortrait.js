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

/**
 * Accounts to take a profile picture from, best first. `linked_user_id` is the
 * Smarter.Poker account the employee really signs in with; `user_id` can be the
 * stand-in account made with the staff record, whose picture is a stock one.
 */
function pictureAccounts(staffRow, dealerRow, member) {
  return [staffRow?.linked_user_id, staffRow?.user_id, dealerRow?.user_id, member?.user_id]
    .filter(Boolean)
    .map(String);
}

async function readProfilePictures(db, ids) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const { data, error } = await db.from('profiles').select('id, avatar_url').in('id', unique);
  if (error) throw error;
  return new Map((data || []).map((p) => [String(p.id), normalizeHubAvatarUrl(p.avatar_url)]));
}

function firstPicture(staffRow, accounts, pictures, member = null) {
  return ownPhoto(staffRow?.photo_url)
    || accounts.map((id) => pictures.get(id)).find(Boolean)
    || ownPhoto(member?.photo_url);
}

/**
 * Pictures for several dealer roster rows of one room, as a Map of dealer id
 * to URL. Three reads however many dealers there are. Never throws.
 */
export async function dealerPortraits(db, { venueId, dealerIds = [] } = {}) {
  const out = new Map();
  const ids = [...new Set((dealerIds || []).filter(Boolean).map(String))];
  if (!db || venueId === null || venueId === undefined || venueId === '' || ids.length === 0) return out;
  try {
    const [dealersRes, staffRes] = await Promise.all([
      db.from('commander_dealers').select('id, employee_id, user_id, name').eq('venue_id', venueId).in('id', ids),
      db.from('commander_staff').select(STAFF_PORTRAIT_SELECT).eq('venue_id', venueId).eq('is_active', true).limit(500),
    ]);
    if (dealersRes.error) throw dealersRes.error;
    if (staffRes.error) throw staffRes.error;
    const people = (dealersRes.data || []).map((dealerRow) => {
      const staffRow = matchStaffForDealerRow(dealerRow, staffRes.data || []);
      return { id: String(dealerRow.id), staffRow, accounts: pictureAccounts(staffRow, dealerRow, null) };
    });
    const pictures = await readProfilePictures(db, people.flatMap((p) => p.accounts));
    for (const person of people) {
      const url = firstPicture(person.staffRow, person.accounts, pictures);
      if (url) out.set(person.id, url);
    }
  } catch (err) {
    console.warn('[dealer-portrait] picture lookup failed:', err?.code || err?.message || 'read failed');
  }
  return out;
}

export async function dealerPortraitUrl(db, { venueId, dealerId = null, staff = null, member = null } = {}) {
  if (!db || venueId === null || venueId === undefined || venueId === '') return null;
  if (!staff?.id && dealerId) {
    const url = (await dealerPortraits(db, { venueId, dealerIds: [dealerId] })).get(String(dealerId));
    if (url || !member) return url || null;
  }
  try {
    const accounts = pictureAccounts(staff, null, member);
    const pictures = ownPhoto(staff?.photo_url) ? new Map() : await readProfilePictures(db, accounts);
    return firstPicture(staff, accounts, pictures, member) || null;
  } catch (err) {
    console.warn('[dealer-portrait] picture lookup failed:', err?.code || err?.message || 'read failed');
    return null;
  }
}
