// Only request profile images for the roster the caller is already authorized
// to see. Never forward the profile ID, member record or enrollment photo.
import { normalizeHubAvatarUrl } from './clubAccountLink';

export async function tableProfileAvatars(db, ids) {
  const requested = new Set(ids.filter(Boolean).map(String));
  const result = new Map();
  if (!requested.size) return result;
  try {
    const { data, error } = await db.from('profiles').select('id, avatar_url').in('id', [...requested]);
    if (error) throw error;
    for (const profile of data || []) {
      if (!requested.has(String(profile.id))) continue;
      const url = normalizeHubAvatarUrl(profile.avatar_url);
      if (url) result.set(String(profile.id), url);
    }
  } catch (err) {
    // A portrait outage must not take a seat, timer, or verification offline.
    console.warn('[table-profiles] Using local avatars', err?.code || 'profile read failed');
  }
  return result;
}
