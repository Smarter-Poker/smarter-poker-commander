/**
 * Player pictures for ranked boards (league standings, Player Of The Year,
 * hours played). A board row names its player by member_id, player_id or
 * player_key ("m:<member>" / "p:<profile>"); this resolves the picture the
 * rest of Club Commander shows for that player: the linked Smarter.Poker
 * profile photo first, then the club's own member photo.
 *
 * A picture is decoration: any read failure leaves the rows untouched, so a
 * photo outage can never take a standings board offline. A player with no
 * picture gets null and the screen draws its illustrated avatar.
 */
import { resolveEffectiveMemberPhoto, isDefaultHubAvatar } from './clubAccountLink';

const CHUNK = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keyPart(row, prefix) {
  const key = String(row?.player_key || '');
  return key.startsWith(prefix) ? key.slice(prefix.length) : null;
}

/** The member and profile ids one board row points at. Pure. */
export function playerPhotoIds(row) {
  const memberId = row?.member_id ?? keyPart(row, 'm:');
  const userId = row?.player_id ?? keyPart(row, 'p:');
  return {
    memberId: memberId !== null && memberId !== undefined && memberId !== '' ? String(memberId) : null,
    userId: userId && UUID_RE.test(String(userId)) ? String(userId) : null,
  };
}

/** The picture for one row from the loaded maps, or null. Pure. */
export function pickPlayerPhoto(row, { members = new Map(), avatars = new Map() } = {}) {
  const { memberId, userId } = playerPhotoIds(row);
  const member = memberId ? members.get(memberId) : null;
  const linkedUser = userId || (member?.user_id ? String(member.user_id) : null);
  const url = resolveEffectiveMemberPhoto(linkedUser ? avatars.get(linkedUser) || null : null, member?.photo_url || null);
  return url && !isDefaultHubAvatar(url) ? url : null;
}

async function readIn(db, table, columns, ids) {
  const rows = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db.from(table).select(columns).in('id', ids.slice(i, i + CHUNK));
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

/**
 * Returns the rows with `outKey` filled for the first `limit` of them (the
 * part a board shows). Rows past the limit and rows that already carry a
 * picture are returned as they came.
 */
export async function attachPlayerPhotos(db, rows, { limit = 15, outKey = 'avatar_url' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!db || list.length === 0) return list;
  const head = list.slice(0, Math.max(0, limit));
  try {
    const ids = head.map(playerPhotoIds);
    const memberIds = [...new Set(ids.map(i => i.memberId).filter(Boolean))];
    const members = new Map();
    if (memberIds.length > 0) {
      for (const m of await readIn(db, 'commander_members', 'id, user_id, photo_url', memberIds)) members.set(String(m.id), m);
    }
    const userIds = [...new Set([
      ...ids.map(i => i.userId).filter(Boolean),
      ...[...members.values()].map(m => (m.user_id ? String(m.user_id) : null)).filter(Boolean),
    ])];
    const avatars = new Map();
    if (userIds.length > 0) {
      for (const p of await readIn(db, 'profiles', 'id, avatar_url', userIds)) {
        if (p?.id && p?.avatar_url) avatars.set(String(p.id), p.avatar_url);
      }
    }
    return list.map((row, i) => {
      if (i >= head.length || row?.[outKey]) return row;
      return { ...row, [outKey]: pickPlayerPhoto(row, { members, avatars }) };
    });
  } catch (err) {
    console.warn('[player-photos] Boards keep their illustrated avatars', err?.code || err?.message || 'photo read failed');
    return list;
  }
}

const playerPhotos = { playerPhotoIds, pickPlayerPhoto, attachPlayerPhotos };
export default playerPhotos;
