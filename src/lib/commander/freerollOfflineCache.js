/**
 * Offline / Wi-Fi Outage Podium Roster Cache & Idempotent Check-In Queue
 *
 * Allows floor staff to keep checking players in and verifying starting chip stacks
 * during brief Wi-Fi dropouts right before a freeroll starts, then replay queued
 * check-ins idempotently once connectivity returns.
 */

const ROSTER_CACHE_PREFIX = 'commander_freeroll_offline_roster_v1:';
const QUEUE_STORAGE_KEY = 'commander_freeroll_offline_checkin_queue_v1';
const MAX_QUEUE_ITEMS = 250;

function getStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function saveOfflineFreerollRoster(freerollId, freeroll, rows = []) {
  const storage = getStorage();
  if (!storage || !freerollId) return false;
  try {
    const payload = {
      savedAt: new Date().toISOString(),
      freerollId: String(freerollId),
      name: freeroll?.name || 'Free Roll',
      frozenAt: freeroll?.frozen_at || null,
      rows: (Array.isArray(rows) ? rows : []).map((r) => ({
        id: r.id,
        player_id: r.player_id || null,
        player_name: r.player_name || 'Player',
        tier_label: r.tier_label || null,
        starting_chips: Number(r.starting_chips) || 0,
        bonus_chips: Number(r.bonus_chips) || 0,
        is_qualified: Boolean(r.is_qualified),
        is_alternate: Boolean(r.is_alternate),
        rsvp_status: r.rsvp_status || 'pending',
        seat_draw_table: r.seat_draw_table || null,
        seat_draw_seat: r.seat_draw_seat || null,
        dealer_addon_paid: Boolean(r.dealer_addon_paid),
        early_bird_awarded: Boolean(r.early_bird_awarded),
        attendance: r.attendance || null,
      })),
    };
    storage.setItem(`${ROSTER_CACHE_PREFIX}${freerollId}`, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadOfflineFreerollRoster(freerollId) {
  const storage = getStorage();
  if (!storage || !freerollId) return null;
  try {
    const raw = storage.getItem(`${ROSTER_CACHE_PREFIX}${freerollId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && Array.isArray(parsed.rows) ? parsed : null;
  } catch {
    return null;
  }
}

export function getOfflineCheckInQueue(freerollId = null) {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(QUEUE_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    if (!freerollId) return list;
    return list.filter((item) => String(item.freeroll_id) === String(freerollId));
  } catch {
    return [];
  }
}

export function enqueueOfflineCheckIn({
  freerollId,
  qualificationId,
  playerName = '',
  includeDealerAddon = false,
  includeEarlyBird = false,
}) {
  const storage = getStorage();
  if (!storage || !freerollId || !qualificationId) return [];
  const current = getOfflineCheckInQueue();
  const exists = current.some(
    (item) =>
      String(item.freeroll_id) === String(freerollId) &&
      String(item.qualification_id) === String(qualificationId)
  );
  if (exists) return current;

  const next = [
    ...current,
    {
      freeroll_id: String(freerollId),
      qualification_id: String(qualificationId),
      player_name: String(playerName || 'Player'),
      include_dealer_addon: Boolean(includeDealerAddon),
      include_early_bird: Boolean(includeEarlyBird),
      queued_at: new Date().toISOString(),
    },
  ].slice(-MAX_QUEUE_ITEMS);

  try {
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota errors */
  }
  return next;
}

export function removeQueuedCheckIn(freerollId, qualificationId) {
  const storage = getStorage();
  if (!storage) return [];
  const current = getOfflineCheckInQueue();
  const remaining = current.filter(
    (item) =>
      !(
        String(item.freeroll_id) === String(freerollId) &&
        String(item.qualification_id) === String(qualificationId)
      )
  );
  try {
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(remaining));
  } catch {
    /* ignore */
  }
  return remaining;
}

export async function replayOfflineCheckInQueue(freerollId, fetchFn) {
  const queued = getOfflineCheckInQueue(freerollId);
  if (queued.length === 0) return { replayed: 0, failed: 0 };

  let replayed = 0;
  let failed = 0;

  for (const item of queued) {
    try {
      const res = await fetchFn(`/api/commander/freerolls/${encodeURIComponent(item.freeroll_id)}/qualifications`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'kiosk_check_in',
          qualification_id: item.qualification_id,
        }),
      });
      if (!res?.ok) {
        failed += 1;
        continue;
      }
      if (item.include_early_bird) {
        await fetchFn(`/api/commander/freerolls/${encodeURIComponent(item.freeroll_id)}/qualifications`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'award_early_bird', qualification_id: item.qualification_id }),
        }).catch(() => null);
      }
      if (item.include_dealer_addon) {
        await fetchFn(`/api/commander/freerolls/${encodeURIComponent(item.freeroll_id)}/qualifications`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'record_dealer_addon', qualification_id: item.qualification_id }),
        }).catch(() => null);
      }
      removeQueuedCheckIn(item.freeroll_id, item.qualification_id);
      replayed += 1;
    } catch {
      failed += 1;
    }
  }

  return { replayed, failed };
}
