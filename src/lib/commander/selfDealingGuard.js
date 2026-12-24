/**
 * Staff Self-Dealing Guard (Phase 6 Anti-Fraud)
 *
 * Prevents a staff member or manager from awarding manual bonus points,
 * status-match floors, or bulk bonus points to their own member card.
 * Matches on:
 *   1. Direct `staff.member_id === member.id`
 *   2. Shared `user_id` (`staff.user_id === member.user_id`)
 *   3. Normalized email match (`staff.email === member.email`)
 *   4. Normalized 10-digit US/E.164 phone match (`staff.phone === member.phone`)
 */

function normEmail(v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

function normPhoneDigits(v) {
  if (typeof v !== 'string') return '';
  const digits = v.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 7 ? digits : '';
}

export function isStaffSelfDealing(staff, member) {
  if (!staff || !member) return false;
  if (staff.member_id && member.id && String(staff.member_id) === String(member.id)) {
    return true;
  }
  if (staff.user_id && member.user_id && String(staff.user_id) === String(member.user_id)) {
    return true;
  }
  const sEmail = normEmail(staff.email);
  const mEmail = normEmail(member.email);
  if (sEmail && mEmail && sEmail === mEmail) {
    return true;
  }
  const sPhone = normPhoneDigits(staff.phone);
  const mPhone = normPhoneDigits(member.phone);
  if (sPhone && mPhone && sPhone === mPhone) {
    return true;
  }
  return false;
}
