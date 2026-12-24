/**
 * The one way Commander writes commander_venue_settings.desk_customization
 * (2026-12-10, lanes CMD-C and CMD-RPC).
 *
 * Chip fill tickets, the vault, player markers, drop reconciliations, the
 * jackpot pool ledger, display takeovers, push subscriptions, the device
 * credential version and more all live inside ONE jsonb value. Each route used
 * to read the whole value, change its own part and write the whole value back.
 * Two saves at the same moment both started from the same copy, so the second
 * write silently erased the first: a marker that was issued, a fill that was
 * signed or a credential version that was raised could vanish with no error.
 *
 * Every write now goes through public.fn_commander_desk_patch (Club Arena
 * migration 20261210071232): under the room row's lock it sets, or for a null
 * value removes, ONE top-level or second-level key and stamps a new
 * updated_at, in one transaction. Every other key is whatever was committed
 * last, so two routes that change different keys can no longer erase each
 * other.
 *
 *  - setDeskKey: the route sets a key outright (a config it was sent, a flag).
 *    No version is compared.
 *  - patchDeskKeyIfUnchanged: the route computed the new value from the old one
 *    (appended to a list, added to a balance, advanced a ticket). The patch is
 *    applied only to the version that was read (updated_at); otherwise nothing
 *    is written and the caller answers 409 with DESK_CONFLICT_BODY.
 *
 * Both answer { ok: true, updated_at } | { conflict: true } | { error }.
 * The function is executable by the service role only; routes call it after
 * their own staff and venue checks.
 */

import { invalidateDeviceRevocationCache } from './deviceRevocationCache';
import { clearVenueSettingsCache } from './venueSettingsCache';
import { clearVenueRolloverCache } from './venueTimeZone';

export const DESK_VERSION_COLUMNS = 'desk_customization, updated_at';

export const DESK_CONFLICT_BODY = {
  success: false,
  code: 'DESK_CHANGED',
  error: 'Another Change Was Saved At The Same Time. Nothing Was Recorded, Please Try Again',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalisePath(path) {
  const list = Array.isArray(path) ? path : [path];
  if (list.length < 1 || list.length > 2) throw new Error('deskCustomizationWrite: a path names one or two keys');
  for (const k of list) {
    if (typeof k !== 'string' || !k) throw new Error('deskCustomizationWrite: every path key is a non-empty string');
  }
  return list;
}

function venueIdOf(venueId) {
  const n = Number(venueId);
  return Number.isSafeInteger(n) ? n : venueId;
}

async function callPatch(supabase, { venueId, path, value, expectedUpdatedAt, updatedBy }) {
  const { data, error } = await supabase.rpc('fn_commander_desk_patch', {
    p_venue_id: venueIdOf(venueId),
    p_path: normalisePath(path),
    // undefined is "remove the key" to the function as well (SQL NULL).
    p_value: value === undefined ? null : value,
    p_expected_updated_at: expectedUpdatedAt || null,
    p_updated_by: typeof updatedBy === 'string' && UUID_RE.test(updatedBy) ? updatedBy : null,
  });
  if (error) return { error };
  if (data && data.ok === true) {
    invalidateDeviceRevocationCache(venueId);
    try {
      clearVenueRolloverCache(venueId);
    } catch {
      // Tolerates partial vi.mock('./venueTimeZone') in unit tests that omit clearVenueRolloverCache.
    }
    try {
      clearVenueSettingsCache(venueId);
    } catch {
      // Tolerates partial vi.mock('./venueSettingsCache') in unit tests.
    }
    return { ok: true, updated_at: data.updated_at || null };
  }
  if (data && data.reason === 'desk_changed') return { conflict: true };
  return { error: { message: `fn_commander_desk_patch refused: ${data && data.reason ? data.reason : 'no answer'}` } };
}

/** Set (null or undefined: remove) one key outright. */
export async function setDeskKey(supabase, { venueId, path, value, updatedBy = null }) {
  return callPatch(supabase, { venueId, path, value, expectedUpdatedAt: null, updatedBy });
}

function valueAt(desk, path) {
  let cur = desk;
  for (const k of path) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}

/**
 * Patch one key only onto the version that was read.
 *
 * @param readRow the row as read with DESK_VERSION_COLUMNS, or null when the
 *                room had no settings row. With no row there is no version to
 *                compare, so the row is created empty first and the patch is
 *                made against that row's version, provided the key the caller
 *                computed from is still absent in it.
 */
export async function patchDeskKeyIfUnchanged(supabase, { venueId, readRow, path, value, updatedBy = null }) {
  const keys = normalisePath(path);
  let expected = readRow ? readRow.updated_at || null : null;

  if (!readRow) {
    const { error: insErr } = await supabase
      .from('commander_venue_settings')
      .insert({ venue_id: venueIdOf(venueId), desk_customization: {}, updated_at: new Date().toISOString() });
    if (insErr && String(insErr.code) !== '23505') return { error: insErr };
    const { data: fresh, error: readErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) return { error: readErr };
    if (!fresh) return { conflict: true };
    const there = valueAt(fresh.desk_customization, keys);
    if (there !== undefined && there !== null) return { conflict: true };
    expected = fresh.updated_at || null;
  }

  return callPatch(supabase, { venueId, path: keys, value, expectedUpdatedAt: expected, updatedBy });
}
