/**
 * Route audit 2026-12-10 (CMD-G). PATCH /api/admin/venues/[id]/settings stored
 * five fields exactly as sent: bulk_time_packages (the prepaid time price
 * list the kiosk sells from), club_logo_url, house_rules, hard_stop_time and
 * venue_type. PUT /api/settings checks and rebuilds the package list; this is
 * that rule, plus a type and length bound on the other four. The Admin screen
 * sends back the row it loaded, so a stored null stays a null. Pure.
 */

const fail = (error) => ({ error });

export function cleanBulkTimePackages(value) {
  if (value === null) return { value: null };
  if (!Array.isArray(value)) return fail('Bulk Time Packages Must Be A List');
  if (value.length > 50) return fail('Too Many Bulk Time Packages');
  const out = [];
  for (let idx = 0; idx < value.length; idx += 1) {
    const pkg = value[idx];
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return fail('Invalid Bulk Time Package Entry');
    const hours = Number(pkg.hours);
    const price = Number(pkg.price);
    if (!Number.isFinite(hours) || hours < 1 || hours > 500) return fail('Bulk Package Hours Must Be Between 1 And 500');
    if (!Number.isFinite(price) || price < 0 || price > 50000) return fail('Bulk Package Price Must Be Between 0 And 50000');
    out.push({
      id: typeof pkg.id === 'string' || typeof pkg.id === 'number' ? String(pkg.id).slice(0, 64) : `pkg-${idx + 1}`,
      name: String(pkg.name || `Package ${idx + 1}`).trim().slice(0, 80),
      hours: Math.round(hours),
      price,
      active: pkg.active !== false,
    });
  }
  return { value: out };
}

export function cleanClubLogoUrl(value) {
  if (value === null || value === '') return { value: null };
  if (typeof value !== 'string' || value.length > 600) return fail('Invalid Club Logo Address');
  // A path on this site ("/images/logo.png") is kept; "//host" is not a path.
  if (/^\/(?!\/)[^\s]*$/.test(value)) return { value };
  let parsed;
  try { parsed = new URL(value); } catch { return fail('Invalid Club Logo Address'); }
  if (parsed.protocol !== 'https:') return fail('Club Logo Address Must Start With https://');
  return { value };
}

export function cleanHouseRules(value) {
  if (value === null) return { value: null };
  if (typeof value !== 'string') return fail('House Rules Must Be Text');
  if (value.length > 5000) return fail('House Rules Must Be 5000 Characters Or Fewer');
  return { value };
}

export function cleanHardStopTime(value) {
  if (value === null || value === '') return { value: null };
  const m = typeof value === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/.exec(value.trim()) : null;
  if (!m) return fail('Hard Stop Time Must Be A Time Of Day');
  return { value: value.trim() };
}

export function cleanVenueType(value) {
  if (value === null) return { value: null };
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z _-]{1,31}$/.test(value)) return fail('Unknown Venue Type');
  return { value };
}

const CLEANERS = {
  bulk_time_packages: cleanBulkTimePackages,
  club_logo_url: cleanClubLogoUrl,
  house_rules: cleanHouseRules,
  hard_stop_time: cleanHardStopTime,
  venue_type: cleanVenueType,
};

/** Cleans the five fields in place on a copy. Returns { fields } or { error }. */
export function cleanAdminSettingsFields(fields) {
  const out = { ...fields };
  for (const [key, cleaner] of Object.entries(CLEANERS)) {
    if (out[key] === undefined) continue;
    const result = cleaner(out[key]);
    if (result.error) return { error: result.error };
    out[key] = result.value;
  }
  return { fields: out };
}

export default { cleanAdminSettingsFields };
