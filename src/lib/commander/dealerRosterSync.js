/**
 * Dealer Roster Synchronization Helper
 *
 * Keeps `commander_dealers` in sync with `commander_staff` rows whose role is
 * `dealer` or `dualrate`, so newly hired or promoted dealers can scan in on
 * table tablets immediately without hitting 422 DEALER_RECORD_NOT_FOUND, while
 * keeping tablet scan endpoints strictly fail-closed.
 */

import { isDealerEligibleRole, matchActiveDealerRow } from './staffQrResolver';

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

/** The roster row this employee's badge lands on, matched exactly as a scan does. */
export function matchRosterRowForStaff(staffRow, dealerRows = []) {
  return (
    strongMatchDealerRow(dealerRows, { staff: staffRow, member: null, dealerName: '' }) ||
    matchActiveDealerRow(dealerRows, { staff: staffRow })
  );
}

/**
 * dealer id -> the staff account whose badge lands on that row. A roster row
 * with no entry has no staff account, so no badge can scan it in.
 */
export function staffByRosterRow(staffRows = [], dealerRows = []) {
  const out = new Map();
  for (const s of Array.isArray(staffRows) ? staffRows : []) {
    if (!s || s.is_active === false) continue;
    const row = matchRosterRowForStaff(s, dealerRows);
    if (row && !out.has(String(row.id))) out.set(String(row.id), s);
  }
  return out;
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
    // The same match a scan uses, so nobody is reported missing (and then added
    // a second time) when their badge already finds a roster row.
    if (!matchRosterRowForStaff(s, activeDealers)) {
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

const SCAN_DEALER_SELECT = 'id, user_id, name, employee_id, is_active, certified_games';

function strongMatchDealerRow(rows, { staff, member, dealerName }) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return null;
  const staffId = staff?.id ? String(staff.id) : null;
  if (staffId) {
    const byEmp = list.find((d) => d.employee_id && String(d.employee_id) === staffId);
    if (byEmp) return byEmp;
  }
  const userIds = [staff?.user_id, staff?.linked_user_id, member?.user_id].filter(Boolean).map(String);
  if (userIds.length > 0) {
    const byUser = list.find((d) => d.user_id && userIds.includes(String(d.user_id)));
    if (byUser) return byUser;
  }
  const names = [
    staff?.display_name,
    member ? `${member.first_name || ''} ${member.last_name || ''}` : '',
    dealerName,
  ]
    .map((n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean);
  for (const target of names) {
    const exact = list.find(
      (d) => String(d.name || '').trim().toLowerCase().replace(/\s+/g, ' ') === target
    );
    if (exact) return exact;
  }
  return null;
}

/**
 * Scan-time dealer roster resolution, shared by `dealer/scan-in` and
 * `tables/dealer-scan` (2026-12-22).
 *
 * The staff list is the authority on who may deal: both callers reach this
 * only after `resolveStaffByQrScan` verified an active employee at the venue
 * and the role check passed (or a signed guest dealer pass verified). The
 * `commander_dealers` row is a derived record, so a verified employee who is
 * missing from it is enrolled here instead of being refused with 422
 * DEALER_RECORD_NOT_FOUND. Staff rows that predate the staff API lifecycle
 * sync (seeded rooms, promoted floor staff, owners) never had a dealer row,
 * which is how every such scan failed until this helper.
 *
 * - Matches active rows first (employee_id, id, user ids, names), then
 *   inactive rows by employee_id, user id or exact name only, and reactivates.
 * - Links `employee_id` (and `user_id`) on a row that matched by name only
 *   and has none, so the next scan matches by id instead of by name.
 * - `dryRun` never writes.
 *
 * Returns `{ ok: true, dealerId, dealer, action }` or
 * `{ ok: false, reason, error }` when the roster could not be read or written.
 */
export async function ensureDealerRosterEntryForScan(
  supabase,
  { venueId, staff = null, member = null, dealerName = '', dryRun = false } = {}
) {
  if (!supabase || venueId === null || venueId === undefined || venueId === '') {
    return { ok: false, reason: 'invalid_input', error: 'Venue Is Required' };
  }
  const displayName = String(
    dealerName ||
      staff?.display_name ||
      `${member?.first_name || ''} ${member?.last_name || ''}`
  ).trim();

  const { data: rows, error: listErr } = await supabase
    .from('commander_dealers')
    .select(SCAN_DEALER_SELECT)
    .eq('venue_id', venueId)
    .limit(1000);
  if (listErr) {
    console.warn('[dealerRosterSync] scan roster read error:', listErr.message || listErr);
    return { ok: false, reason: 'read_failed', error: listErr.message || String(listErr) };
  }

  const all = Array.isArray(rows) ? rows : [];
  const active = all.filter((d) => d && d.is_active !== false);
  const inactive = all.filter((d) => d && d.is_active === false);
  const identity = { staff, member, dealerName: displayName };
  const realStaffId = staff?.id ? String(staff.id) : null;
  const resolvedUserId = staff?.user_id || staff?.linked_user_id || member?.user_id || null;

  let matched =
    strongMatchDealerRow(active, identity) ||
    matchActiveDealerRow(active, { staff, member });
  let wasInactive = false;
  if (!matched) {
    matched = strongMatchDealerRow(inactive, identity);
    wasInactive = Boolean(matched);
  }

  if (matched) {
    // A row matched only by name gets the staff id written onto it, so the
    // next scan matches by id. A row already tied by id is left alone.
    const userIdSet = [staff?.user_id, staff?.linked_user_id, member?.user_id].filter(Boolean).map(String);
    const tiedById =
      (realStaffId && (String(matched.employee_id || '') === realStaffId || String(matched.id) === realStaffId)) ||
      (matched.user_id && userIdSet.includes(String(matched.user_id)));
    const patch = {
      ...(wasInactive ? { is_active: true } : {}),
      ...(!tiedById && realStaffId && !matched.employee_id ? { employee_id: realStaffId } : {}),
      ...(!tiedById && resolvedUserId && !matched.user_id ? { user_id: resolvedUserId } : {}),
    };
    if (Object.keys(patch).length === 0 || dryRun) {
      return {
        ok: true,
        dealerId: matched.id,
        dealer: matched,
        action: wasInactive ? 'will_reactivate' : 'matched',
      };
    }
    const { error: updErr } = await supabase
      .from('commander_dealers')
      .update(patch)
      .eq('id', matched.id)
      .eq('venue_id', venueId);
    if (updErr) {
      console.warn('[dealerRosterSync] scan roster update error:', updErr.message || updErr);
      // A link-only patch that fails must not block a dealer who is already active.
      if (wasInactive) {
        return { ok: false, reason: 'write_failed', error: updErr.message || String(updErr) };
      }
      return { ok: true, dealerId: matched.id, dealer: matched, action: 'matched' };
    }
    return {
      ok: true,
      dealerId: matched.id,
      dealer: { ...matched, ...patch },
      action: wasInactive ? 'reactivated' : 'linked',
    };
  }

  if (!displayName) {
    return { ok: false, reason: 'missing_name', error: 'Dealer Name Is Required' };
  }
  if (dryRun) {
    return { ok: true, dealerId: null, dealer: null, action: 'will_enroll', willEnroll: true };
  }

  const insertPayload = {
    venue_id: venueId,
    name: displayName,
    is_active: true,
    current_status: 'available',
    skill_level: 3,
    certified_games: ['nlh'],
    ...(realStaffId ? { employee_id: realStaffId } : {}),
    ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
  };
  const { data: inserted, error: insErr } = await supabase
    .from('commander_dealers')
    .insert(insertPayload)
    .select('id')
    .maybeSingle();
  if (insErr || !inserted?.id) {
    console.warn('[dealerRosterSync] scan roster insert error:', insErr?.message || insErr || 'no row returned');
    return { ok: false, reason: 'write_failed', error: insErr?.message || 'Dealer Row Was Not Created' };
  }
  return {
    ok: true,
    dealerId: inserted.id,
    dealer: { ...insertPayload, id: inserted.id },
    action: 'enrolled',
  };
}
