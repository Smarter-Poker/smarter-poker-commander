import { useEffect, useState } from 'react';

export const CLUB_CHANGED = 'Your Active Club Or Staff Account Changed. Reload Before Confirming.';

export function readConfirmationClub() {
  if (typeof window !== 'undefined' && window.__cashierPractice) return { key: 'practice', name: 'Practice Room' };
  try {
    const staff = JSON.parse(localStorage.getItem('commander_staff'));
    if (!staff?.venue_id || !(staff.id || staff.user_id)) return null;
    const venue = JSON.parse(localStorage.getItem('commander_venue'));
    return {
      key: JSON.stringify([String(staff.venue_id), staff.user_id || '', staff.id || '', staff.role]),
      name: (String(venue?.id) === String(staff.venue_id) && venue?.name) || staff.venue_name || String(staff.venue_id),
    };
  } catch { return null; }
}

// Capture the identity that supplied the form data, including the staff member on a PIN terminal.
// Renewal can replace the signature or timestamp without changing the operator.
export function useConfirmationClub() {
  const [club, setClub] = useState(null);
  useEffect(() => { setClub(readConfirmationClub()); }, []);
  return {
    name: club?.name || '',
    current: () => Boolean(club && club.key === readConfirmationClub()?.key),
  };
}
