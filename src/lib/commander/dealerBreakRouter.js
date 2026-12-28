/**
 * Dealer Break-Relief Auto-Router & Silent 3-Minute Pre-Push Pacing (Phase 5 - P5-13)
 *
 * Pure deterministic logic for:
 *  1. Recalculating break-relief / dead-spread rotation strings when a table opens
 *     or breaks mid-down so no dealer is stranded past 30 minutes.
 *  2. Computing silent 3-minute pre-push pacing state for dealer tablets and
 *     floor rotation screens without disrupting the table with chimes.
 */

export const DEFAULT_DOWN_DURATION_MIN = 30;
export const DEFAULT_WARN_LEAD_MIN = 3;
export const MAX_DEALER_STRANDED_MIN = 30;

function parseTimestampMs(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (raw instanceof Date) return raw.getTime();
  return Date.parse(String(raw));
}

function formatMinutesSeconds(totalSec, prefix = '') {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${prefix}${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Compute silent pre-push pacing state for a dealer's current down.
 *
 * @param {string | number | Date | null | undefined} downStartedAt
 * @param {number} [downDurationMin=30]
 * @param {number} [warnLeadMin=3]
 * @param {number} [nowMs=Date.now()]
 */
export function computePrePushPacingState(
  downStartedAt,
  downDurationMin = DEFAULT_DOWN_DURATION_MIN,
  warnLeadMin = DEFAULT_WARN_LEAD_MIN,
  nowMs = Date.now(),
) {
  const safeDurationMin = Math.max(5, Math.min(120, Number(downDurationMin) || DEFAULT_DOWN_DURATION_MIN));
  const safeWarnLeadMin = Math.max(1, Math.min(safeDurationMin - 1, Number(warnLeadMin) || DEFAULT_WARN_LEAD_MIN));
  const durationSec = Math.round(safeDurationMin * 60);
  const warnLeadSec = Math.round(safeWarnLeadMin * 60);
  const startedMs = parseTimestampMs(downStartedAt);
  const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  if (!Number.isFinite(startedMs)) {
    return {
      valid: false,
      status: 'idle',
      elapsedSec: 0,
      remainingSec: durationSec,
      overdueSec: 0,
      shouldWarn: false,
      isOverdue: false,
      silent: true,
      progressPct: 0,
      downDurationMin: safeDurationMin,
      warnLeadMin: safeWarnLeadMin,
      formattedRemaining: formatMinutesSeconds(durationSec),
    };
  }

  const elapsedSec = Math.max(0, Math.floor((currentMs - startedMs) / 1000));
  const remainingSec = Math.max(0, durationSec - elapsedSec);
  const overdueSec = Math.max(0, elapsedSec - durationSec);
  const isOverdue = elapsedSec >= durationSec;
  const isPrePushWarning = !isOverdue && remainingSec <= warnLeadSec;
  const status = isOverdue ? 'overdue' : (isPrePushWarning ? 'pre_push_warning' : 'active');
  const progressPct = Math.min(100, Math.max(0, Math.round((elapsedSec / durationSec) * 100)));

  return {
    valid: true,
    status,
    elapsedSec,
    remainingSec,
    overdueSec,
    shouldWarn: isPrePushWarning || isOverdue,
    isOverdue,
    silent: true,
    progressPct,
    downDurationMin: safeDurationMin,
    warnLeadMin: safeWarnLeadMin,
    formattedRemaining: isOverdue
      ? formatMinutesSeconds(overdueSec, '+')
      : formatMinutesSeconds(remainingSec),
  };
}

function slotElapsedMinutes(slot, nowMs) {
  const startedMs = parseTimestampMs(slot?.started_at);
  if (!Number.isFinite(startedMs)) return 0;
  return Math.max(0, (nowMs - startedMs) / 60000);
}

function normalizeSlot(slot) {
  return {
    table_id: slot?.table_id != null ? String(slot.table_id) : null,
    table_number: slot?.table_number != null ? Number(slot.table_number) : null,
    dealer_id: slot?.dealer_id != null ? String(slot.dealer_id) : null,
    dealer_name: slot?.dealer_name ? String(slot.dealer_name) : null,
    started_at: slot?.started_at || null,
    rotation_id: slot?.rotation_id != null ? String(slot.rotation_id) : null,
    game_label: slot?.game_label ? String(slot.game_label) : 'Cash Game',
  };
}

function normalizeDealer(d) {
  return {
    id: d?.id != null ? String(d.id) : null,
    name: d?.name ? String(d.name) : 'Dealer',
    current_status: d?.current_status ? String(d.current_status) : 'available',
    break_started_at: d?.break_started_at || null,
    break_ends_at: d?.break_ends_at || null,
  };
}

/**
 * Recalculates break-relief / dead-spread string when a table opens or breaks
 * mid-down so no dealer is stranded past `downDurationMin` (default 30 min).
 *
 * @param {object} params
 * @param {Array<object>} [params.activeSlots]
 * @param {Array<object>} [params.onDeckDealers]
 * @param {Array<object>} [params.onBreakDealers]
 * @param {'table_break' | 'table_open'} [params.eventType='table_break']
 * @param {string | number | null} [params.changedTableId=null]
 * @param {number | null} [params.changedTableNumber=null]
 * @param {string} [params.changedGameLabel='Cash Game']
 * @param {number} [params.downDurationMin=30]
 * @param {number} [params.nowMs=Date.now()]
 */
export function recalculateBreakReliefString({
  activeSlots = [],
  onDeckDealers = [],
  onBreakDealers = [],
  eventType = 'table_break',
  changedTableId = null,
  changedTableNumber = null,
  changedGameLabel = 'Cash Game',
  downDurationMin = DEFAULT_DOWN_DURATION_MIN,
  nowMs = Date.now(),
} = {}) {
  const safeDownMin = Math.max(10, Math.min(120, Number(downDurationMin) || DEFAULT_DOWN_DURATION_MIN));
  const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const normalizedEvent = eventType === 'table_open' ? 'table_open' : 'table_break';
  const changedKey = changedTableId != null ? String(changedTableId) : null;

  const slots = (Array.isArray(activeSlots) ? activeSlots : []).map(normalizeSlot);
  const deckQueue = (Array.isArray(onDeckDealers) ? onDeckDealers : []).map(normalizeDealer).filter((d) => d.id);
  const breakQueue = (Array.isArray(onBreakDealers) ? onBreakDealers : []).map(normalizeDealer).filter((d) => d.id);

  const strandedBefore = slots
    .filter((s) => s.dealer_id && slotElapsedMinutes(s, currentMs) >= safeDownMin)
    .map((s) => ({
      table_id: s.table_id,
      table_number: s.table_number,
      dealer_id: s.dealer_id,
      dealer_name: s.dealer_name,
      elapsed_minutes: Math.round(slotElapsedMinutes(s, currentMs)),
    }));

  const reliefMoves = [];
  let freedDealer = null;
  let workingSlots = slots.map((s) => ({ ...s }));
  const availableReliefPool = [...deckQueue];

  if (normalizedEvent === 'table_break') {
    const idx = workingSlots.findIndex(
      (s) => (changedKey && s.table_id === changedKey)
        || (changedTableNumber != null && s.table_number === Number(changedTableNumber)),
    );
    if (idx !== -1) {
      const [broken] = workingSlots.splice(idx, 1);
      if (broken?.dealer_id) {
        const dealtMin = slotElapsedMinutes(broken, currentMs);
        freedDealer = {
          id: broken.dealer_id,
          name: broken.dealer_name || 'Dealer',
          from_table_id: broken.table_id,
          from_table_number: broken.table_number,
          dealt_minutes: Math.round(dealtMin),
          routed_to_break: dealtMin >= safeDownMin,
        };
        if (dealtMin < safeDownMin) {
          // Freed dealer dealt a partial down; insert at front of relief pool for dead-spread relief
          availableReliefPool.unshift({
            id: broken.dealer_id,
            name: broken.dealer_name || 'Dealer',
            current_status: 'relief_from_break',
            from_table_id: broken.table_id,
            from_table_number: broken.table_number,
          });
        } else {
          reliefMoves.push({
            move_type: 'send_to_break',
            from_table_id: broken.table_id,
            to_table_id: null,
            dealer_id: broken.dealer_id,
            dealer_name: broken.dealer_name || 'Dealer',
            reason: 'broken_table_full_down_completed',
          });
        }
      }
    }
  } else if (normalizedEvent === 'table_open') {
    const alreadyExists = workingSlots.some(
      (s) => (changedKey && s.table_id === changedKey)
        || (changedTableNumber != null && s.table_number === Number(changedTableNumber)),
    );
    if (!alreadyExists && (changedKey || changedTableNumber != null)) {
      const opener = availableReliefPool.shift() || breakQueue.shift() || null;
      const newSlot = {
        table_id: changedKey || `table-${changedTableNumber}`,
        table_number: changedTableNumber != null ? Number(changedTableNumber) : null,
        dealer_id: opener ? opener.id : null,
        dealer_name: opener ? opener.name : null,
        started_at: opener ? new Date(currentMs).toISOString() : null,
        rotation_id: null,
        game_label: changedGameLabel || 'Cash Game',
      };
      workingSlots.push(newSlot);
      if (opener) {
        reliefMoves.push({
          move_type: 'open_table_assignment',
          from_table_id: null,
          to_table_id: newSlot.table_id,
          to_table_number: newSlot.table_number,
          dealer_id: opener.id,
          dealer_name: opener.name,
          reason: 'new_table_opened_mid_down',
        });
      }
    }
  }

  // Relieve any dealer stranded >= downDurationMin (or projected > 30m) in longest-dealing order
  const urgentSlots = workingSlots
    .filter((s) => s.dealer_id && slotElapsedMinutes(s, currentMs) >= safeDownMin)
    .sort((a, b) => slotElapsedMinutes(b, currentMs) - slotElapsedMinutes(a, currentMs));

  for (const urgent of urgentSlots) {
    const reliever = availableReliefPool.shift() || breakQueue.shift() || null;
    if (!reliever) break;
    const prevDealerId = urgent.dealer_id;
    const prevDealerName = urgent.dealer_name;
    const prevElapsed = Math.round(slotElapsedMinutes(urgent, currentMs));

    urgent.dealer_id = reliever.id;
    urgent.dealer_name = reliever.name;
    urgent.started_at = new Date(currentMs).toISOString();

    reliefMoves.push({
      move_type: 'break_relief_swap',
      from_table_id: reliever.from_table_id || null,
      to_table_id: urgent.table_id,
      to_table_number: urgent.table_number,
      dealer_id: reliever.id,
      dealer_name: reliever.name,
      relieved_dealer_id: prevDealerId,
      relieved_dealer_name: prevDealerName,
      relieved_elapsed_minutes: prevElapsed,
      reason: 'prevent_dealer_stranded_over_30m',
    });
  }

  // Sort recalculated string by table_number ascending
  workingSlots.sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0));

  const strandedAfter = workingSlots
    .filter((s) => s.dealer_id && slotElapsedMinutes(s, currentMs) >= safeDownMin)
    .map((s) => ({
      table_id: s.table_id,
      table_number: s.table_number,
      dealer_id: s.dealer_id,
      dealer_name: s.dealer_name,
      elapsed_minutes: Math.round(slotElapsedMinutes(s, currentMs)),
    }));

  const openUnstaffedSlots = workingSlots.filter((s) => !s.dealer_id).length;
  const maxProjectedMinutes = workingSlots.reduce((max, s) => {
    if (!s.dealer_id) return max;
    return Math.max(max, Math.round(slotElapsedMinutes(s, currentMs)));
  }, 0);

  return {
    event_type: normalizedEvent,
    changed_table_id: changedKey,
    down_duration_min: safeDownMin,
    freed_dealer: freedDealer,
    relief_moves: reliefMoves,
    recalculated_string: workingSlots.map((s) => ({
      ...s,
      pacing: computePrePushPacingState(s.started_at, safeDownMin, DEFAULT_WARN_LEAD_MIN, currentMs),
    })),
    stranded_dealers_before: strandedBefore,
    stranded_dealers_after: strandedAfter,
    max_projected_minutes: maxProjectedMinutes,
    needs_relief_dealer: strandedAfter.length > 0 || openUnstaffedSlots > 0,
  };
}
