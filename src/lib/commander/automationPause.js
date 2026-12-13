/**
 * Room-Level Automation Kill Switch ("Pause Auto-Comps & Promo Automation").
 *
 * Persists `{ paused, paused_at, paused_by, paused_by_id, reason }` inside
 * `commander_venue_settings.desk_customization.automation_pause` via atomic
 * `setDeskKey` (`fn_commander_desk_patch`).
 *
 * When paused:
 *  - Auto-comp earning in `compRateEarning.js` (hourly/session seat-time comps
 *    and tournament entry auto-comps) skips earning with
 *    `skipped_reason: 'automation_paused'`.
 *  - Automated big-win TV takeovers in `bigWinTakeover.js` skip broadcast with
 *    `skipped_reason: 'automation_paused'`.
 * Manual staff actions (manual comp issue/redeem/void, manual TV takeovers)
 * remain fully operational.
 */
import { setDeskKey } from './deskCustomizationWrite';

export const AUTOMATION_PAUSE_PATH = Object.freeze(['automation_pause']);

export const DEFAULT_AUTOMATION_PAUSE = Object.freeze({
  paused: false,
  paused_at: null,
  paused_by: null,
  paused_by_id: null,
  reason: null,
});

/** Pure reader for `desk_customization.automation_pause`. Default unpaused. */
export function readAutomationPauseIn(desk) {
  const raw =
    desk && typeof desk === 'object' && desk.automation_pause && typeof desk.automation_pause === 'object'
      ? desk.automation_pause
      : null;
  if (!raw) return { ...DEFAULT_AUTOMATION_PAUSE };
  return {
    paused: raw.paused === true,
    paused_at: typeof raw.paused_at === 'string' && raw.paused_at ? raw.paused_at : null,
    paused_by: typeof raw.paused_by === 'string' && raw.paused_by ? raw.paused_by : null,
    paused_by_id: typeof raw.paused_by_id === 'string' && raw.paused_by_id ? raw.paused_by_id : null,
    reason: typeof raw.reason === 'string' && raw.reason ? raw.reason : null,
    ...(typeof raw.resumed_at === 'string' && raw.resumed_at ? { resumed_at: raw.resumed_at } : {}),
  };
}

/** Read current room automation pause state from `commander_venue_settings`. */
export async function readAutomationPause(supabase, venueId) {
  if (!supabase || venueId === null || venueId === undefined || venueId === '') {
    return { ...DEFAULT_AUTOMATION_PAUSE, updated_at: null, error: null };
  }
  try {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) {
      console.warn('[automationPause] read warning:', error.message || error);
      return { ...DEFAULT_AUTOMATION_PAUSE, updated_at: null, error };
    }
    return {
      ...readAutomationPauseIn(data?.desk_customization),
      updated_at: data?.updated_at || null,
      error: null,
    };
  } catch (err) {
    console.warn('[automationPause] read warning:', err?.message || err);
    return { ...DEFAULT_AUTOMATION_PAUSE, updated_at: null, error: err };
  }
}

/**
 * Returns true when room auto-comps and promo automation are paused, OR when
 * the settings lookup errors (fail-safe: pauses automated earning/takeovers
 * without throwing or blocking manual staff actions).
 */
export async function isAutomationPaused(supabase, venueId) {
  const state = await readAutomationPause(supabase, venueId);
  if (state.error) return true;
  return state.paused === true;
}

/**
 * Atomically toggle room automation pause state via `setDeskKey`.
 * Returns `{ ok: true, state, updated_at }` or `{ ok: false, error }`.
 */
export async function setAutomationPause(supabase, {
  venueId,
  paused,
  staff = null,
  reason = null,
} = {}) {
  const nowIso = new Date().toISOString();
  const isPaused = Boolean(paused);
  const actorName =
    staff && typeof staff === 'object'
      ? (staff.display_name || staff.name || staff.email || 'Manager')
      : 'Manager';
  const actorId = staff && typeof staff === 'object' ? (staff.id || null) : null;
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 240) : '';

  const nextValue = {
    paused: isPaused,
    paused_at: isPaused ? nowIso : null,
    paused_by: actorName,
    paused_by_id: actorId,
    reason: cleanReason || null,
    ...(isPaused ? {} : { resumed_at: nowIso }),
  };

  const saved = await setDeskKey(supabase, {
    venueId,
    path: AUTOMATION_PAUSE_PATH,
    value: nextValue,
    updatedBy: actorId,
  });

  if (saved.error) {
    return { ok: false, error: saved.error };
  }

  return {
    ok: true,
    state: nextValue,
    updated_at: saved.updated_at || nowIso,
  };
}

const automationPause = {
  AUTOMATION_PAUSE_PATH,
  DEFAULT_AUTOMATION_PAUSE,
  readAutomationPauseIn,
  readAutomationPause,
  isAutomationPaused,
  setAutomationPause,
};
export default automationPause;
