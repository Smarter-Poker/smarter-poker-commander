/**
 * Table-Side QR Player Concierge Helpers
 *
 * Pure deterministic request definitions, validation, ETA estimation, and
 * priority queue ordering for table-side QR hospitality, chip-runner,
 * table-change, floor-assistance, and 15-minute away-lock requests.
 */

export const CONCIERGE_REQUEST_TYPES = Object.freeze(
  [
    {
      key: 'chip_runner',
      label: 'Chip Runner',
      category: 'cage',
      baseEtaMinutes: 4,
      priority: 1,
    },
    {
      key: 'floor_ruling',
      label: 'Floor Assistance',
      category: 'floor',
      baseEtaMinutes: 2,
      priority: 1,
    },
    {
      key: 'drink_food',
      label: 'Drink And Food Service',
      category: 'hospitality',
      baseEtaMinutes: 7,
      priority: 3,
    },
    {
      key: 'table_change',
      label: 'Table Change Request',
      category: 'floor',
      baseEtaMinutes: 5,
      priority: 2,
    },
    {
      key: 'seat_lock_15m',
      label: '15 Min Away Lock',
      category: 'dealer',
      baseEtaMinutes: 1,
      priority: 2,
    },
  ].map((entry) => Object.freeze(entry))
);

const REQUEST_TYPE_MAP = Object.freeze(
  CONCIERGE_REQUEST_TYPES.reduce((acc, entry) => {
    acc[entry.key] = entry;
    return acc;
  }, {})
);

const ACTIVE_QUEUE_STATUSES = new Set(['pending', 'acknowledged']);
const MAX_NOTE_LENGTH = 140;
const MAX_QUEUE_BACKLOG_MINUTES = 15;

export function getConciergeRequestType(requestType) {
  if (!requestType) return null;
  if (typeof requestType === 'object' && typeof requestType.key === 'string') {
    return REQUEST_TYPE_MAP[requestType.key.trim().toLowerCase()] || null;
  }
  const key = String(requestType).trim().toLowerCase();
  return REQUEST_TYPE_MAP[key] || null;
}

function sanitizeNote(rawNote) {
  if (rawNote === null || rawNote === undefined) return '';
  return String(rawNote)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NOTE_LENGTH);
}

/**
 * Validate and normalize an incoming player table-side QR concierge request.
 *
 * @param {object} payload
 * @returns {{ valid: boolean, error?: string, normalized?: object }}
 */
export function validateConciergeRequest({
  venue_id,
  table_number,
  seat_number,
  request_type,
  note = '',
  amount_usd = 0,
} = {}) {
  const venueNum = Number(venue_id);
  if (
    venue_id === null ||
    venue_id === undefined ||
    String(venue_id).trim() === '' ||
    !Number.isInteger(venueNum) ||
    venueNum <= 0
  ) {
    return { valid: false, error: 'Valid Venue ID Is Required' };
  }

  const tableNum = Number(table_number);
  if (
    table_number === null ||
    table_number === undefined ||
    String(table_number).trim() === '' ||
    !Number.isInteger(tableNum) ||
    tableNum <= 0 ||
    tableNum > 500
  ) {
    return { valid: false, error: 'Valid Table Number Is Required' };
  }

  const typeMeta = getConciergeRequestType(request_type);
  if (!typeMeta) {
    return { valid: false, error: 'Invalid Concierge Request Type' };
  }

  let seatNum = null;
  if (
    seat_number !== null &&
    seat_number !== undefined &&
    String(seat_number).trim() !== ''
  ) {
    const parsedSeat = Number(seat_number);
    if (!Number.isInteger(parsedSeat) || parsedSeat < 1 || parsedSeat > 10) {
      return { valid: false, error: 'Seat Number Must Be Between 1 And 10' };
    }
    seatNum = parsedSeat;
  }

  let normalizedAmount = 0;
  if (
    amount_usd !== null &&
    amount_usd !== undefined &&
    String(amount_usd).trim() !== ''
  ) {
    const parsedAmount = Number(amount_usd);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      return { valid: false, error: 'Amount Must Be Zero Or Positive' };
    }
    normalizedAmount = Math.round(parsedAmount * 100) / 100;
  }

  const cleanNote = sanitizeNote(note);

  return {
    valid: true,
    normalized: {
      venue_id: venueNum,
      table_number: tableNum,
      seat_number: seatNum,
      request_type: typeMeta.key,
      label: typeMeta.label,
      category: typeMeta.category,
      priority: typeMeta.priority,
      note: cleanNote,
      amount_usd: normalizedAmount,
    },
  };
}

/**
 * Estimate service arrival time in minutes based on request type and active backlog.
 * Formula: baseEtaMinutes + Math.min(15, Math.max(0, pendingCount) * 2)
 */
export function estimateConciergeEtaMinutes(requestType, pendingCount = 0) {
  const typeMeta = getConciergeRequestType(requestType);
  const baseEta = typeMeta
    ? typeMeta.baseEtaMinutes
    : (requestType && typeof requestType === 'object' && Number.isFinite(Number(requestType.baseEtaMinutes))
        ? Number(requestType.baseEtaMinutes)
        : 4);

  const numericPending = Number(pendingCount);
  const safePending = Number.isFinite(numericPending) ? Math.max(0, numericPending) : 0;
  const backlogMinutes = Math.min(MAX_QUEUE_BACKLOG_MINUTES, safePending * 2);

  return Math.round(baseEta + backlogMinutes);
}

function createdAtTimestamp(item) {
  if (!item || !item.created_at) return 0;
  const parsed = Date.parse(String(item.created_at));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Filter active concierge requests ('pending' or 'acknowledged') and order by
 * priority ASC, then created_at ASC (FIFO within each priority band).
 */
export function prioritizeConciergeQueue(requests = []) {
  if (!Array.isArray(requests) || requests.length === 0) return [];

  return requests
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => {
      if (!item || typeof item !== 'object') return false;
      const status = String(item.status || '').trim().toLowerCase();
      return ACTIVE_QUEUE_STATUSES.has(status);
    })
    .sort((a, b) => {
      const typeA = getConciergeRequestType(a.item.request_type);
      const typeB = getConciergeRequestType(b.item.request_type);
      const prioA = Number.isFinite(Number(a.item.priority))
        ? Number(a.item.priority)
        : (typeA ? typeA.priority : 99);
      const prioB = Number.isFinite(Number(b.item.priority))
        ? Number(b.item.priority)
        : (typeB ? typeB.priority : 99);
      if (prioA !== prioB) return prioA - prioB;

      const tsA = createdAtTimestamp(a.item);
      const tsB = createdAtTimestamp(b.item);
      if (tsA !== tsB) return tsA - tsB;

      return a.idx - b.idx;
    })
    .map(({ item }) => item);
}
