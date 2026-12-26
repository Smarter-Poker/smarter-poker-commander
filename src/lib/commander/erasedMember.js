/**
 * GDPR / CCPA Lawful Erasure Tombstone Detector
 *
 * Identifies `commander_members` records that have undergone irreversible privacy
 * erasure (`[GDPR_TOMBSTONE]` in `notes`, `membership_status === 'erased'`, or
 * canonical `'REDACTED'` + `'ERASED'` tombstone names).
 *
 * Lawfully erased tombstones MUST NEVER be unbanned, re-activated via mobile
 * checkout, targeted by churn win-back campaigns, awarded comps, or displayed on
 * public leaderboards.
 */
export function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  const notes = String(member.notes || '');
  if (notes.includes('[LAWFUL-ERASURE-TOMBSTONE:') || notes.includes('[GDPR_TOMBSTONE]')) {
    return true;
  }
  const status = String(member.membership_status || '').trim().toLowerCase();
  if (status === 'erased' || status === 'deleted' || status === 'gdpr_erased') return true;
  const first = String(member.first_name || '').trim().toUpperCase();
  const last = String(member.last_name || '').trim().toUpperCase();
  if (first === 'REDACTED' && (last === 'ERASURE' || last === 'ERASED' || last === 'DELETED' || last === 'MEMBER')) {
    return true;
  }
  return false;
}

export default { isLawfullyErasedMember };
