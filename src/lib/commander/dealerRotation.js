/**
 * Dealer 30-Minute Push Schedule Generator, String Rotation Calculator & Shift Down-Log Summary
 *
 * Pure deterministic scheduling engine — zero I/O, zero Node built-ins.
 */

export const DEFAULT_PUSH_INTERVAL_MINUTES = 30;

function normalizeDealer(d, idx) {
  return {
    id: d?.id || `dealer-${idx + 1}`,
    name: String(d?.name || d?.dealer_name || `Dealer ${idx + 1}`).trim(),
    certified_games: Array.isArray(d?.certified_games) ? d.certified_games : ['nlh'],
    current_status: String(d?.current_status || 'active').toLowerCase(),
  };
}

function normalizeTable(t, idx) {
  return {
    table_number: Number(t?.table_number ?? t) || idx + 1,
    game_type: String(t?.game_type || 'nlh').toLowerCase(),
    stakes: String(t?.stakes || '').trim(),
  };
}

/**
 * Calculates a circular string rotation:
 * Given N active tables and M available dealers:
 *  - Each string has `activeTables.length` table slots + `max(0, M - N)` break slots.
 *  - Every push advances each dealer by +1 slot in the ring so everyone gets fair breaks.
 */
export function calculateStringRotation({
  dealers = [],
  tables = [],
  stepOffset = 0,
} = {}) {
  const activeDealers = (Array.isArray(dealers) ? dealers : [])
    .map(normalizeDealer)
    .filter((d) => !['clocked_out', 'off', 'inactive'].includes(d.current_status));
  const activeTables = (Array.isArray(tables) ? tables : [])
    .map(normalizeTable)
    .sort((a, b) => a.table_number - b.table_number);

  const dealerCount = activeDealers.length;
  const tableCount = activeTables.length;

  if (dealerCount === 0) {
    return {
      string_length: tableCount,
      break_slots: 0,
      short_staffed_tables: tableCount,
      slots: activeTables.map((t) => ({
        slot_type: 'table',
        table_number: t.table_number,
        game_type: t.game_type,
        dealer_id: null,
        dealer_name: 'Unassigned',
      })),
    };
  }

  const breakSlots = Math.max(0, dealerCount - tableCount);
  const shortStaffedTables = Math.max(0, tableCount - dealerCount);
  const ringSlots = [
    ...activeTables.map((t) => ({ slot_type: 'table', table_number: t.table_number, game_type: t.game_type })),
    ...Array.from({ length: breakSlots }, (_, i) => ({
      slot_type: 'break',
      break_index: i + 1,
      table_number: null,
      game_type: null,
    })),
  ];

  const ringLen = ringSlots.length;
  const offset = ((Number(stepOffset) || 0) % ringLen + ringLen) % ringLen;

  const assignments = ringSlots.map((slot, idx) => {
    const dealerIdx = (idx - offset + ringLen) % ringLen;
    const dealer = dealerIdx < dealerCount ? activeDealers[dealerIdx] : null;
    return {
      ...slot,
      dealer_id: dealer ? dealer.id : null,
      dealer_name: dealer ? dealer.name : 'Unassigned',
    };
  });

  return {
    string_length: ringLen,
    break_slots: breakSlots,
    short_staffed_tables: shortStaffedTables,
    slots: assignments,
  };
}

/**
 * Generates a 30-minute push schedule across the shift window.
 */
export function generatePushSchedule({
  dealers = [],
  tables = [],
  startIso = null,
  shiftMinutes = 240,
  pushIntervalMinutes = DEFAULT_PUSH_INTERVAL_MINUTES,
} = {}) {
  const interval = Math.max(15, Math.min(60, Number(pushIntervalMinutes) || DEFAULT_PUSH_INTERVAL_MINUTES));
  const totalMins = Math.max(interval, Math.min(720, Number(shiftMinutes) || 240));
  const pushCount = Math.floor(totalMins / interval);
  const baseMs = startIso && Number.isFinite(Date.parse(startIso))
    ? Date.parse(startIso)
    : Date.UTC(2026, 0, 1, 18, 0, 0);

  const pushes = [];
  for (let i = 0; i < pushCount; i += 1) {
    const pushStartMs = baseMs + i * interval * 60 * 1000;
    const pushEndMs = pushStartMs + interval * 60 * 1000;
    const rotation = calculateStringRotation({ dealers, tables, stepOffset: i });
    pushes.push({
      push_index: i + 1,
      start_at: new Date(pushStartMs).toISOString(),
      end_at: new Date(pushEndMs).toISOString(),
      duration_minutes: interval,
      assignments: rotation.slots,
    });
  }

  return {
    push_interval_minutes: interval,
    shift_minutes: totalMins,
    push_count: pushes.length,
    dealer_count: (Array.isArray(dealers) ? dealers : []).length,
    table_count: (Array.isArray(tables) ? tables : []).length,
    pushes,
  };
}

/**
 * Aggregates `commander_dealer_rotations` rows into a per-dealer shift down-log summary.
 */
export function summarizeShiftDowns(rotations = []) {
  const rows = Array.isArray(rotations) ? rotations : [];
  const byDealer = new Map();

  for (const r of rows) {
    const key = String(r?.dealer_id || r?.dealer_name || 'unknown');
    if (!byDealer.has(key)) {
      byDealer.set(key, {
        dealer_id: r?.dealer_id || null,
        dealer_name: r?.dealer_name || 'Dealer',
        total_downs: 0,
        active_downs: 0,
        total_minutes: 0,
        total_hands: 0,
        total_tips_usd: 0,
        breaks_taken: 0,
        tables_dealt: new Set(),
      });
    }
    const agg = byDealer.get(key);
    agg.total_downs += 1;
    if (!r?.ended_at) agg.active_downs += 1;
    if (r?.break_after) agg.breaks_taken += 1;

    let dur = Number(r?.duration_minutes) || 0;
    if (dur <= 0 && r?.started_at && r?.ended_at) {
      const diff = Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 60000);
      if (Number.isFinite(diff) && diff > 0) dur = diff;
    }
    agg.total_minutes += dur;
    agg.total_hands += Number(r?.hands_dealt) || 0;
    agg.total_tips_usd += Number(r?.tips_reported) || 0;
    if (r?.table_number != null) agg.tables_dealt.add(Number(r.table_number));
  }

  const dealers = [...byDealer.values()]
    .map((d) => ({
      dealer_id: d.dealer_id,
      dealer_name: d.dealer_name,
      total_downs: d.total_downs,
      active_downs: d.active_downs,
      total_minutes: d.total_minutes,
      avg_down_minutes: d.total_downs > 0 ? Math.round((d.total_minutes / d.total_downs) * 10) / 10 : 0,
      total_hands: d.total_hands,
      total_tips_usd: Math.round(d.total_tips_usd * 100) / 100,
      breaks_taken: d.breaks_taken,
      tables_dealt: [...d.tables_dealt].sort((a, b) => a - b),
    }))
    .sort((a, b) => b.total_downs - a.total_downs || a.dealer_name.localeCompare(b.dealer_name));

  return {
    total_rotations: rows.length,
    dealer_count: dealers.length,
    total_minutes: dealers.reduce((s, d) => s + d.total_minutes, 0),
    total_tips_usd: Math.round(dealers.reduce((s, d) => s + d.total_tips_usd, 0) * 100) / 100,
    dealers,
  };
}

export default {
  DEFAULT_PUSH_INTERVAL_MINUTES,
  calculateStringRotation,
  generatePushSchedule,
  summarizeShiftDowns,
};
