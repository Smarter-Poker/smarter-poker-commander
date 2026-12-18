/**
 * Whether the member's ID has expired (2026-12-18). The server answers
 * `id_expired` by the venue's calendar day; when it is present it decides.
 * Only a payload without it falls back to comparing `id_expiry` with this
 * device's date (a tablet in another time zone or with a wrong clock could
 * disagree with the room).
 */
export function isMemberIdExpired(member, now = new Date()) {
  if (!member) return false;
  if (typeof member.id_expired === 'boolean') return member.id_expired;
  if (!member.id_expiry) return false;
  const expStr = String(member.id_expiry).slice(0, 10);
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(expStr) && expStr < todayStr;
}
