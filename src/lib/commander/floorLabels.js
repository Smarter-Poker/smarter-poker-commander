/**
 * Floor labels shared by the Floor Map, Table Assignments and Open Game.
 *
 * One mapping per concept so every page shows the same Title Case words for
 * the same machine value, and an unknown value still reads as a label
 * ("out_of_service" -> "Out Of Service") instead of raw lowercase.
 */

/** Turn a machine value such as "out_of_service" into "Out Of Service". */
export function humanizeLabel(value, fallback = '') {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  return text.toLowerCase().replace(/(^|\s)(\S)/g, (_, space, ch) => space + ch.toUpperCase());
}

/*
 * Floor Map seat states. Every state has its own shape AND a one-letter mark,
 * so Held and Break (which share a colour) are told apart without colour and
 * without a hover tooltip, which touch screens never show.
 */
export const SEAT_STATES = {
  Seated: { label: 'Seated', mark: 'S', shape: 'circle', color: '#2D53D3' },
  Open: { label: 'Open', mark: 'O', shape: 'ring', color: '#2D53D3' },
  Unconfirmed: { label: 'Unconfirmed', mark: '?', shape: 'dashed', color: '#9FB3C8' },
  Held: { label: 'Held', mark: 'H', shape: 'square', color: '#2D53D3' },
  Break: { label: 'Break', mark: 'B', shape: 'diamond', color: '#2D53D3' },
  Alert: { label: 'Expired Or Alert', mark: '!', shape: 'triangle', color: '#EF4444' },
};

export const SEAT_STATE_ORDER = ['Seated', 'Open', 'Held', 'Break', 'Alert', 'Unconfirmed'];

export function seatStateInfo(state) {
  return SEAT_STATES[state] || SEAT_STATES.Open;
}

export function seatAriaLabel(seat, state) {
  return `Seat ${seat}: ${seatStateInfo(state).label}`;
}

/* Table Assignments modes. A table without a mode is treated as Inactive. */
export const TABLE_MODE_LABELS = {
  inactive: 'Inactive',
  cash: 'Cash Game',
  tournament: 'Tournament',
};

export function tableModeLabel(mode) {
  const key = mode || 'inactive';
  return TABLE_MODE_LABELS[key] || humanizeLabel(key, 'Inactive');
}

/**
 * Split a bulk selection into tables that would change and tables that would
 * not, with Title Case "from" and "to" labels for the preview.
 */
export function planBulkAssignment(selected, mode, tournament = null, tournaments = []) {
  const nameOf = id => tournaments.find(t => t.id === id)?.name;
  const target = mode === 'tournament' ? (tournament?.name || TABLE_MODE_LABELS.tournament) : tableModeLabel(mode);
  const changes = [];
  const unchanged = [];
  for (const table of selected || []) {
    const current = table.mode || 'inactive';
    const same = current === mode && (mode !== 'tournament' || table.tournament_id === tournament?.id);
    const from = current === 'tournament' ? (nameOf(table.tournament_id) || TABLE_MODE_LABELS.tournament) : tableModeLabel(current);
    (same ? unchanged : changes).push({ table, from, to: target });
  }
  return { changes, unchanged, target };
}

export function describeBulkPlan({ changes, unchanged, target }) {
  const parts = [];
  if (changes.length) {
    parts.push(`Apply ${changes.length} Change${changes.length === 1 ? '' : 's'}: `
      + changes.map(c => `Table ${c.table.table_number} From ${c.from} To ${c.to}`).join(', ') + '.');
  }
  if (unchanged.length) {
    parts.push(`No Change, Already ${target}: ` + unchanged.map(c => `Table ${c.table.table_number}`).join(', ') + '.');
  }
  return parts.join(' ');
}

/**
 * The floor allocation transaction rejects a bulk request with
 * "Table <n> changed. Review the assignment again." (HTTP 409) when a table
 * no longer matches the snapshot the preview was built from. Return the table
 * numbers named, from the error and from any per-table conflicts.
 */
export function parseChangedTables(json) {
  const messages = [];
  const collect = err => {
    if (!err) return;
    if (typeof err === 'string') messages.push(err);
    else if (typeof err.message === 'string') messages.push(err.message);
  };
  collect(json?.error);
  const conflicts = json?.data?.conflicts;
  if (Array.isArray(conflicts)) conflicts.forEach(c => collect(c?.error));
  const found = [];
  for (const message of messages) {
    for (const match of message.matchAll(/\bTable\s+([A-Za-z0-9-]+)\s+changed\b/gi)) {
      if (!found.includes(match[1])) found.push(match[1]);
    }
  }
  return found;
}

export function changedTablesNotice(numbers) {
  if (!numbers.length) return '';
  const list = numbers.map(n => `Table ${n}`).join(', ');
  return `${list} Changed Since This Preview. Nothing Was Applied. Review The Updated Preview.`;
}

/* Open Game: why a table cannot take a new cash game. */
export const TABLE_STATUS_REASONS = {
  maintenance: 'Under Maintenance',
  reserved: 'Reserved',
  in_use: 'Already In Use',
  occupied: 'Already In Use',
  closed: 'Closed',
  inactive: 'Inactive',
  out_of_service: 'Out Of Service',
  cleaning: 'Being Cleaned',
  offline: 'Offline',
};

export function tableUnavailableReason(table, gameTableIds = new Set()) {
  if (!table) return null;
  if (table.mode === 'tournament' || table.table_purpose === 'tournament' || table.tournament_id) return 'Assigned To A Tournament';
  if (table.status === 'maintenance') return TABLE_STATUS_REASONS.maintenance;
  if (table.status === 'reserved') return TABLE_STATUS_REASONS.reserved;
  if (table.current_game_id || gameTableIds.has(table.id) || table.status === 'in_use') return TABLE_STATUS_REASONS.in_use;
  if (table.status && table.status !== 'available') {
    return TABLE_STATUS_REASONS[table.status] || humanizeLabel(table.status, 'Unavailable');
  }
  return null;
}
