/**
 * Dealer down rules: one place for the room's down length, the late-push
 * point and the double-down point. Dealer Rotation, Needs Attention, the wall
 * TVs and the table tablets all read these, so every screen calls the same
 * dealer late at the same minute. Pure, no imports.
 *
 *   down length   the room's own setting (20, 30 or 40 minutes; 30 if unset)
 *   push due      the dealer has dealt one full down
 *   late push     the push is LATE_PUSH_GRACE_MINUTES or more overdue
 *   double down   the dealer has dealt two or more full downs without a push
 */

export const DEALER_DOWN_OPTIONS = Object.freeze([20, 30, 40]);
export const DEFAULT_DEALER_DOWN_MINUTES = 30;
export const LATE_PUSH_GRACE_MINUTES = 10;
export const PUSH_SOON_MINUTES = 5;

/** The room's down length, or the default when the saved value is not an option. */
export function normalizeDownMinutes(raw) {
  const n = Number(raw);
  return DEALER_DOWN_OPTIONS.includes(n) ? n : DEFAULT_DEALER_DOWN_MINUTES;
}

/** Down length saved for a room in desk_customization.dealer_rotation. */
export function downMinutesFromDesk(desk) {
  const saved = desk && typeof desk === 'object' && desk.dealer_rotation && typeof desk.dealer_rotation === 'object'
    ? desk.dealer_rotation.down_minutes
    : null;
  return normalizeDownMinutes(saved);
}

export function minutesOnTable(startedAt, nowMs) {
  if (!startedAt || !nowMs) return null;
  const started = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt);
  if (!Number.isFinite(started)) return null;
  const diff = Math.floor((Number(nowMs) - started) / 60000);
  return diff > 0 ? diff : 0;
}

/**
 * Where one dealer stands in the down.
 * state: 'ok' | 'soon' | 'due' | 'late' | 'double'
 */
export function classifyDown(minutes, downMinutes = DEFAULT_DEALER_DOWN_MINUTES) {
  const down = normalizeDownMinutes(downMinutes);
  const mins = Number(minutes);
  if (!Number.isFinite(mins) || mins < 0) {
    return { state: 'ok', minutes: 0, over: 0, downs: 0, left: down, progress: 0 };
  }
  const over = Math.max(0, mins - down);
  const downs = Math.floor(mins / down);
  let state = 'ok';
  if (downs >= 2) state = 'double';
  else if (over >= LATE_PUSH_GRACE_MINUTES) state = 'late';
  else if (mins >= down) state = 'due';
  else if (down - mins <= PUSH_SOON_MINUTES) state = 'soon';
  return {
    state,
    minutes: mins,
    over,
    downs,
    left: Math.max(0, down - mins),
    progress: Math.min(1, mins / down),
  };
}

/** 42 -> "42m", 649 -> "10h 49m", 22276 -> "15d 11h". */
export function formatDownClock(minutes) {
  const mins = Math.max(0, Math.floor(Number(minutes) || 0));
  if (mins < 60) return `${mins}m`;
  if (mins >= 1440) {
    const d = Math.floor(mins / 1440);
    const hrs = Math.floor((mins % 1440) / 60);
    return hrs ? `${d}d ${hrs}h` : `${d}d`;
  }
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

const DOWN_COUNT_WORDS = ['', '', 'Double', 'Triple'];

/** "Double Down", "Triple Down", then "4 Downs In A Row". */
export function downCountLabel(downs) {
  const n = Math.floor(Number(downs) || 0);
  if (n < 2) return '';
  if (n > 9) return '10+ Downs In A Row';
  return DOWN_COUNT_WORDS[n] ? `${DOWN_COUNT_WORDS[n]} Down` : `${n} Downs In A Row`;
}

/**
 * Floor alerts for the dealers on the string: double downs first, then late
 * pushes, longest first. A dealer only due (under the grace) is not an alert.
 * slots: [{ table_id, table_number, dealer_id, dealer_name, started_at }]
 */
export function dealerDownAlerts(slots, nowMs, downMinutes = DEFAULT_DEALER_DOWN_MINUTES) {
  const down = normalizeDownMinutes(downMinutes);
  const out = [];
  for (const slot of Array.isArray(slots) ? slots : []) {
    if (!slot || !slot.dealer_id || !slot.started_at) continue;
    const mins = minutesOnTable(slot.started_at, nowMs);
    if (mins === null) continue;
    const c = classifyDown(mins, down);
    if (c.state !== 'late' && c.state !== 'double') continue;
    const name = String(slot.dealer_name || 'Dealer').trim() || 'Dealer';
    out.push({
      kind: c.state === 'double' ? 'double_down' : 'late_push',
      table_id: slot.table_id ?? null,
      table_number: slot.table_number ?? null,
      dealer_id: slot.dealer_id,
      dealer_name: name,
      minutes: mins,
      over: c.over,
      downs: c.downs,
      title: c.state === 'double'
        ? `${downCountLabel(c.downs)} - Table ${slot.table_number}`
        : `Late Push - Table ${slot.table_number}`,
      detail: c.state === 'double'
        ? `${name} · ${formatDownClock(mins)} On Table, No Push`
        : `${name} · ${c.over} Min Late`,
    });
  }
  return out.sort((a, b) => (
    (a.kind === 'double_down' ? 0 : 1) - (b.kind === 'double_down' ? 0 : 1) || b.minutes - a.minutes
  ));
}

/**
 * Fill plan: the open tables in string order, each given the next rested
 * dealer in line who is certified for its game. A table nobody in line can
 * deal is left open and reported, never filled with an uncertified dealer.
 * isCertified(dealer, gameType) -> boolean
 */
export function planFillOpenTables(openTables, lineup, isCertified = () => true) {
  const free = (Array.isArray(lineup) ? lineup : []).filter(Boolean);
  const assignments = [];
  const unfilled = [];
  for (const table of Array.isArray(openTables) ? openTables : []) {
    if (!table) continue;
    const idx = free.findIndex((dealer) => isCertified(dealer, table.game_type || table.gameType || ''));
    if (idx === -1) {
      unfilled.push(table);
      continue;
    }
    const [dealer] = free.splice(idx, 1);
    assignments.push({ table, dealer });
  }
  return { assignments, unfilled };
}
