const preferenceKey = userId => 'commander_device_club:' + userId;

export function readDeviceClubPreference(userId) {
  try { return userId && localStorage.getItem(preferenceKey(userId)); }
  catch { return null; }
}

export function saveDeviceClubPreference(userId, preference) {
  if (!userId) throw new Error('Please Sign In To Set A Default Club.');
  if (preference) localStorage.setItem(preferenceKey(userId), preference);
  else localStorage.removeItem(preferenceKey(userId));
}

export async function loginWithDeviceClub(user, complete, remember = true) {
  const preferred = readDeviceClubPreference(user.id);
  if (!preferred) return complete();
  if (preferred !== 'ask') {
    const result = await complete({ preferredVenueId: preferred, requirePreferredVenue: true });
    if (![403, 404].includes(result?.status)) return result;
  }
  window.location.replace(remember ? '/commander/choose-club' : '/commander/choose-club?remember=0');
  return true;
}
