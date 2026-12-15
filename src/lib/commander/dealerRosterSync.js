/**
 * Dealer Roster Synchronization Helper
 *
 * Keeps `commander_dealers` in sync with `commander_staff` rows whose role is
 * `dealer` or `dualrate`, so newly hired or promoted dealers can scan in on
 * table tablets immediately without hitting 422 DEALER_RECORD_NOT_FOUND, while
 * keeping tablet scan endpoints strictly fail-closed.
 */

import { isDealerEligibleRole } from './staffQrResolver';

export const DEALER_ROSTER_ROLES = new Set(['dealer', 'dualrate']);

export function isDealerRosterRole(role) {
  return DEALER_ROSTER_ROLES.has(String(role || '').trim().toLowerCase());
}

/**
 * Unified Staff -> commander_dealers lifecycle sync (create, rename, rehire,
 * role promotion, role demotion, and deactivation). Used by staff/index.js,
 * staff/[id].js, and dealers/sync-from-staff.js so all paths share one source of truth.
 */
export async function syncStaffDealerLifecycle(supabase, staffRow, { allowAllDealerEligible = true } = {}) {
  if (!supabase || !staffRow || !staffRow.venue_id) {
    return { synced: false, action: 'skipped' };
  }
  const venueId = staffRow.venue_id;
  const staffId = staffRow.id ? String(staffRow.id) : null;
  const resolvedUserId = staffRow.user_id || staffRow.linked_user_id || null;
  const displayName = String(staffRow.display_name || staffRow.name || '').trim();
  const eligible = allowAllDealerEligible
    ? isDealerEligibleRole(staffRow.role)
    : isDealerRosterRole(staffRow.role);
  const shouldBeActive = staffRow.is_active !== false && eligible;

  try {
    const { data: existingRows, error: listErr } = await supabase
      .from('commander_dealers')
      .select('id, employee_id, user_id, name, is_active')
      .eq('venue_id', venueId)
      .limit(500);
    if (listErr) {
      console.warn('[dealerRosterSync] lifecycle lookup warning:', listErr.message || listErr);
      return { synced: false, action: 'error', error: listErr.message || String(listErr) };
    }

    const matched = matchStaffToDealerRow(staffRow, existingRows || []);
    if (!shouldBeActive) {
      if (!matched || matched.is_active === false) {
        return { synced: true, action: 'inactive_unchanged', dealer_id: matched?.id || null };
      }
      const { error: deactErr } = await supabase
        .from('commander_dealers')
        .update({ is_active: false })
        .eq('id', matched.id)
        .eq('venue_id', venueId);
      if (deactErr) {
        console.warn('[dealerRosterSync] lifecycle deactivate warning:', deactErr.message || deactErr);
        return { synced: false, action: 'error', error: deactErr.message || String(deactErr) };
      }
      return { synced: true, action: 'deactivated', dealer_id: matched.id };
    }

    if (!displayName) {
      return { synced: false, action: 'missing_name' };
    }

    if (matched) {
      const needsUpdate =
        matched.is_active === false ||
        (staffId && !matched.employee_id) ||
        (resolvedUserId && !matched.user_id) ||
        (displayName && String(matched.name || '').trim() !== displayName);
      if (!needsUpdate) {
        return { synced: true, action: 'unchanged', dealer_id: matched.id };
      }
      const patch = {
        is_active: true,
        name: displayName,
        ...(staffId && !matched.employee_id ? { employee_id: staffId } : {}),
        ...(resolvedUserId && !matched.user_id ? { user_id: resolvedUserId } : {}),
      };
      const { error: updErr } = await supabase
        .from('commander_dealers')
        .update(patch)
        .eq('id', matched.id)
        .eq('venue_id', venueId);
      if (updErr) {
        console.warn('[dealerRosterSync] lifecycle update warning:', updErr.message || updErr);
        return { synced: false, action: 'error', error: updErr.message || String(updErr) };
      }
      return { synced: true, action: 'updated', dealer_id: matched.id };
    }

    const insertPayload = {
      venue_id: venueId,
      name: displayName,
      is_active: true,
      current_status: 'available',
      skill_level: 3,
      certified_games: ['nlh'],
      ...(staffId ? { employee_id: staffId } : {}),
      ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
    };
    const { data: inserted, error: insErr } = await supabase
      .from('commander_dealers')
      .insert(insertPayload)
      .select('id')
      .maybeSingle();
    if (insErr) {
      console.warn('[dealerRosterSync] lifecycle insert warning:', insErr.message || insErr);
      return { synced: false, action: 'error', error: insErr.message || String(insErr) };
    }
    return { synced: true, action: 'created', dealer_id: inserted?.id || null };
  } catch (err) {
    console.warn('[dealerRosterSync] lifecycle exception:', err?.message || err);
    return { synced: false, action: 'error', error: err?.message || 'Unknown Error' };
  }
}

/**
 * Pure matching check: returns the matching dealer row for a staff row if one exists.
 * Matches by employee_id, dealer id, user_id / linked_user_id, or normalized exact name.
 */
export function matchStaffToDealerRow(staffRow, dealerRows = []) {
  if (!staffRow || !Array.isArray(dealerRows) || dealerRows.length === 0) return null;
  const staffId = staffRow.id ? String(staffRow.id) : null;
  const userIds = new Set(
    [staffRow.user_id, staffRow.linked_user_id]
      .filter(Boolean)
      .map((v) => String(v))
  );
  const displayName = String(staffRow.display_name || staffRow.name || '').trim().toLowerCase();

  return (
    (staffId ? dealerRows.find((d) => d.employee_id && String(d.employee_id) === staffId) : null) ||
    (staffId ? dealerRows.find((d) => String(d.id) === staffId) : null) ||
    (userIds.size > 0 ? dealerRows.find((d) => d.user_id && userIds.has(String(d.user_id))) : null) ||
    (displayName
      ? dealerRows.find((d) => String(d.name || '').trim().toLowerCase() === displayName)
      : null) ||
    null
  );
}

/**
 * Pure audit helper: returns active dealer/dualrate staff rows that have no
 * matching active row in `commander_dealers`.
 */
export function findUnsyncedDealerStaff(staffRows = [], dealerRows = []) {
  const activeDealers = (Array.isArray(dealerRows) ? dealerRows : []).filter((d) => d?.is_active !== false);
  const missing = [];
  for (const s of Array.isArray(staffRows) ? staffRows : []) {
    if (!s || s.is_active === false) continue;
    if (!isDealerRosterRole(s.role)) continue;
    if (!matchStaffToDealerRow(s, activeDealers)) {
      missing.push({
        id: s.id,
        display_name: s.display_name || s.name || 'Dealer',
        role: s.role,
        qr_code: s.qr_code || null,
        user_id: s.user_id || s.linked_user_id || null,
      });
    }
  }
  return missing;
}

/**
 * Idempotently synchronize one `commander_staff` row into `commander_dealers`.
 * Non-fatal: returns `{ synced, action, dealer_id, error }` and never throws.
 */
export async function ensureStaffDealerRosterEntry(supabase, staffRow) {
  if (!supabase || !staffRow || !staffRow.venue_id) {
    return { synced: false, action: 'skipped' };
  }
  if (!isDealerRosterRole(staffRow.role)) {
    return { synced: false, action: 'non_dealer_role' };
  }

  const venueId = staffRow.venue_id;
  const displayName = String(staffRow.display_name || staffRow.name || '').trim();
  if (!displayName) {
    return { synced: false, action: 'missing_name' };
  }

  const resolvedUserId = staffRow.user_id || staffRow.linked_user_id || null;

  try {
    const { data: existingRows, error: listErr } = await supabase
      .from('commander_dealers')
      .select('id, employee_id, user_id, name, is_active')
      .eq('venue_id', venueId)
      .limit(500);
    if (listErr) {
      console.warn('[dealerRosterSync] lookup warning:', listErr.message || listErr);
      return { synced: false, action: 'error', error: listErr.message || String(listErr) };
    }

    const matched = matchStaffToDealerRow(staffRow, existingRows || []);
    const desiredActive = staffRow.is_active !== false;

    if (matched) {
      const needsUpdate =
        Boolean(matched.is_active !== false) !== desiredActive ||
        (staffRow.id && !matched.employee_id) ||
        (resolvedUserId && !matched.user_id) ||
        (displayName && String(matched.name || '').trim() !== displayName);
      if (!needsUpdate) {
        return { synced: true, action: 'unchanged', dealer_id: matched.id };
      }
      const patch = {
        is_active: desiredActive,
        name: displayName,
        ...(staffRow.id && !matched.employee_id ? { employee_id: staffRow.id } : {}),
        ...(resolvedUserId && !matched.user_id ? { user_id: resolvedUserId } : {}),
      };
      const { error: updErr } = await supabase
        .from('commander_dealers')
        .update(patch)
        .eq('id', matched.id)
        .eq('venue_id', venueId);
      if (updErr) {
        console.warn('[dealerRosterSync] update warning:', updErr.message || updErr);
        return { synced: false, action: 'error', error: updErr.message || String(updErr) };
      }
      return { synced: true, action: 'updated', dealer_id: matched.id };
    }

    if (!desiredActive) {
      return { synced: false, action: 'inactive_skip' };
    }

    // Only insert real commander_dealers schema columns (no phone/email — PGRST204)
    const insertPayload = {
      venue_id: venueId,
      name: displayName,
      is_active: true,
      current_status: 'available',
      skill_level: 3,
      certified_games: ['nlh'],
      ...(staffRow.id ? { employee_id: staffRow.id } : {}),
      ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
    };
    const { data: inserted, error: insErr } = await supabase
      .from('commander_dealers')
      .insert(insertPayload)
      .select('id')
      .maybeSingle();
    if (insErr) {
      console.warn('[dealerRosterSync] insert warning:', insErr.message || insErr);
      return { synced: false, action: 'error', error: insErr.message || String(insErr) };
    }
    return { synced: true, action: 'created', dealer_id: inserted?.id || null };
  } catch (err) {
    console.warn('[dealerRosterSync] exception:', err?.message || err);
    return { synced: false, action: 'error', error: err?.message || 'Unknown Error' };
  }
}
