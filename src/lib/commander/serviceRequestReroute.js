/**
 * Open Food / Drink / Table Service Request Rerouting On Seat Moves & Table Breaks (Phase 6 P6-01)
 *
 * Ensures open `commander_service_requests` tickets (pending, acknowledged,
 * in_progress, preparing, ready - excluding terminal completed, delivered,
 * cancelled) automatically follow seated players across cash and tournament
 * seat moves, must-move transfers, and table breaks.
 *
 * Schema contract (`scripts/ci/commander-schema-manifest.json` -> `commander_service_requests`):
 *   - Uses ONLY real manifest columns:
 *     `id`, `venue_id`, `player_id`, `game_id`, `seat_id`, `request_type`,
 *     `status`, `kds_status`, `details`, `notes`, `created_at`
 *   - Stores `table_number`, `seat_number`, `rerouted`, `reroute_label`, and
 *     `reroute_history` inside `details` (Json) and stamps provenance into
 *     `notes` (string) so zero DDL migration is required and no integer column
 *     can ever be corrupted on an unseated break.
 */

export const OPEN_SERVICE_REQUEST_STATUSES = Object.freeze([
  'pending',
  'acknowledged',
  'in_progress',
  'preparing',
  'ready',
]);

export const TERMINAL_SERVICE_REQUEST_STATUSES = Object.freeze(
  new Set(['completed', 'delivered', 'cancelled', 'canceled'])
);

export const TERMINAL_KDS_STATUSES = Object.freeze(
  new Set(['delivered', 'cancelled', 'canceled'])
);

const SERVICE_REQUEST_SELECT_COLUMNS =
  'id, venue_id, player_id, game_id, seat_id, request_type, status, kds_status, details, notes, table_number, seat_number, rerouted_from_table, rerouted_at, created_at';

function parsePositiveInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function normalizeId(value) {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

/**
 * Formats a human-readable provenance label for a rerouted service request.
 * Uses plain ASCII and House Title Case (zero en/em dashes).
 */
export function formatServiceRerouteLabel({
  fromTableNumber,
  fromSeatNumber,
  toTableNumber,
  toSeatNumber,
} = {}) {
  const fromTable = parsePositiveInt(fromTableNumber);
  const fromSeat = parsePositiveInt(fromSeatNumber);
  const toTable = parsePositiveInt(toTableNumber);
  const toSeat = parsePositiveInt(toSeatNumber);

  const fromLabel = fromTable
    ? `T${fromTable}${fromSeat ? ` S${fromSeat}` : ''}`
    : 'Unseated';

  if (toTable !== null) {
    return `Moved ${fromLabel} To T${toTable}${toSeat ? ` S${toSeat}` : ''}`;
  }
  return `Table Broke From ${fromLabel} (Unseated)`;
}

/**
 * Extracts the visible reroute badge label from a `commander_service_requests` row,
 * or returns null when the ticket has not been rerouted.
 */
export function extractServiceRequestRerouteBadge(requestRow) {
  if (!requestRow || typeof requestRow !== 'object') return null;
  const details =
    requestRow.details && typeof requestRow.details === 'object'
      ? requestRow.details
      : null;

  if (details && typeof details.reroute_label === 'string' && details.reroute_label.trim()) {
    return details.reroute_label.trim();
  }

  if (details && details.rerouted === true) {
    return formatServiceRerouteLabel({
      fromTableNumber:
        details.previous_table_number
        ?? details.last_table_number
        ?? requestRow.rerouted_from_table,
      fromSeatNumber: details.previous_seat_number ?? details.last_seat_number,
      toTableNumber: details.unseated ? null : (details.table_number ?? requestRow.table_number),
      toSeatNumber: details.unseated ? null : (details.seat_number ?? requestRow.seat_number),
    });
  }

  if (
    requestRow.rerouted_from_table != null
    && requestRow.table_number != null
    && Number(requestRow.rerouted_from_table) !== Number(requestRow.table_number)
  ) {
    return formatServiceRerouteLabel({
      fromTableNumber: requestRow.rerouted_from_table,
      fromSeatNumber: null,
      toTableNumber: requestRow.table_number,
      toSeatNumber: requestRow.seat_number,
    });
  }

  const notes = typeof requestRow.notes === 'string' ? requestRow.notes : '';
  const match = notes.match(/\b(Moved (?:T\d+(?: S\d+)?|Unseated) To T\d+(?: S\d+)?|Table Broke From (?:T\d+(?: S\d+)?|Unseated) \(Unseated\))/);
  return match ? match[1] : null;
}

function appendProvenanceNote(existingNotes, label) {
  const cleanLabel = String(label || '').trim();
  if (!cleanLabel) return existingNotes ?? null;
  const base = typeof existingNotes === 'string' ? existingNotes.trim() : '';
  if (!base) return cleanLabel;
  const stripped = base
    .replace(/\s*\|\s*(?:Moved (?:T\d+(?: S\d+)?|Unseated) To T\d+(?: S\d+)?|Table Broke From (?:T\d+(?: S\d+)?|Unseated) \(Unseated\))$/g, '')
    .replace(/^(?:Moved (?:T\d+(?: S\d+)?|Unseated) To T\d+(?: S\d+)?|Table Broke From (?:T\d+(?: S\d+)?|Unseated) \(Unseated\))$/g, '')
    .trim();
  const next = stripped ? `${stripped} | ${cleanLabel}` : cleanLabel;
  return next.slice(0, 500);
}

function normalizeMoveSpec(rawMove) {
  if (!rawMove || typeof rawMove !== 'object') return null;

  const rawFromTable =
    rawMove.fromTableNumber !== undefined
      ? rawMove.fromTableNumber
      : rawMove.from_table_number !== undefined
        ? rawMove.from_table_number
        : rawMove.from_table;

  const isFromTableNullish = rawFromTable === null || rawFromTable === undefined || rawFromTable === '';
  const fromTable = isFromTableNullish ? null : parsePositiveInt(rawFromTable);
  if (!isFromTableNullish && fromTable === null) return null;

  const fromSeat = fromTable === null
    ? null
    : parsePositiveInt(
        rawMove.fromSeatNumber ?? rawMove.from_seat_number ?? rawMove.from_seat
      );

  const rawToTable =
    rawMove.toTableNumber !== undefined
      ? rawMove.toTableNumber
      : rawMove.to_table_number !== undefined
        ? rawMove.to_table_number
        : rawMove.to_table;

  let toTable = null;
  if (rawToTable !== null && rawToTable !== undefined && rawToTable !== '') {
    toTable = parsePositiveInt(rawToTable);
    if (toTable === null) return null;
  }

  const rawToSeat =
    rawMove.toSeatNumber !== undefined
      ? rawMove.toSeatNumber
      : rawMove.to_seat_number !== undefined
        ? rawMove.to_seat_number
        : rawMove.to_seat;

  let toSeat = null;
  if (toTable !== null && rawToSeat !== null && rawToSeat !== undefined && rawToSeat !== '') {
    toSeat = parsePositiveInt(rawToSeat);
    if (toSeat === null) return null;
  }

  const playerId = normalizeId(rawMove.playerId ?? rawMove.player_id);
  const memberId = normalizeId(rawMove.memberId ?? rawMove.member_id);
  const playerName = normalizeId(rawMove.playerName ?? rawMove.player_name);

  // Re-attaching an unseated/pre-ordered ticket (`fromTable === null`) requires
  // a positive destination table AND an explicit player/member identity.
  if (fromTable === null && (toTable === null || (!playerId && !memberId))) {
    return null;
  }

  // Skip no-op moves where table and seat did not change
  if (fromTable === toTable && (fromSeat ?? null) === (toSeat ?? null)) {
    return null;
  }

  return {
    fromTable,
    fromSeat,
    toTable,
    toSeat,
    playerId,
    memberId,
    playerName,
  };
}

function isRequestOpen(row) {
  if (!row || typeof row !== 'object') return false;
  const status = String(row.status || 'pending').trim().toLowerCase();
  if (TERMINAL_SERVICE_REQUEST_STATUSES.has(status)) return false;
  if (!OPEN_SERVICE_REQUEST_STATUSES.includes(status)) return false;
  if (row.kds_status) {
    const kds = String(row.kds_status).trim().toLowerCase();
    if (TERMINAL_KDS_STATUSES.has(kds)) return false;
  }
  return true;
}

function matchesMove(row, move) {
  const details = row?.details && typeof row.details === 'object' ? row.details : {};
  const isUnseated = details.unseated === true;
  const rowTable = isUnseated
    ? null
    : (parsePositiveInt(details.table_number) ?? parsePositiveInt(row?.table_number));
  const rowSeat = isUnseated
    ? null
    : (parsePositiveInt(details.seat_number) ?? parsePositiveInt(row?.seat_number));
  const rowPlayerId = normalizeId(row.player_id ?? details.player_id);
  const rowMemberId = normalizeId(row.member_id ?? details.member_id);

  // 1. Exact source (table_number, seat_number) match
  if (move.fromTable !== null && rowTable === move.fromTable) {
    if (move.fromSeat !== null && rowSeat === move.fromSeat) {
      return true;
    }
    // Table-wide break move without a seat filter
    if (move.fromSeat === null) {
      return true;
    }
    // Request on the source table had no seat_number recorded, matched by player/member identity
    if (
      rowSeat === null &&
      ((move.playerId && rowPlayerId === move.playerId) ||
        (move.memberId && rowMemberId === move.memberId))
    ) {
      return true;
    }
  }

  // 2. Identity match when request had no table_number recorded yet or was previously unseated
  if (
    rowTable === null &&
    ((move.playerId && rowPlayerId === move.playerId) ||
      (move.memberId && rowMemberId === move.memberId))
  ) {
    return true;
  }

  return false;
}

/**
 * Reroutes open `commander_service_requests` tickets for a batch of cash or
 * tournament seat moves / table breaks.
 *
 * Never throws: logs database errors cleanly and returns `{ ok: false, rerouted: 0 }`
 * so a transient service-queue failure can never roll back or crash a committed
 * seat move or table break.
 *
 * @param {object} supabase - Server Supabase client
 * @param {object} params
 * @param {number|string} params.venueId
 * @param {Array<object>} params.moves
 * @param {string} [params.reason]
 * @returns {Promise<{ ok: boolean, rerouted: number, updatedIds?: string[], error?: string }>}
 */
export async function rerouteOpenServiceRequestsOnSeatMove(
  supabase,
  { venueId, moves = [], reason = 'seat_move' } = {}
) {
  try {
    const normalizedVenueId = parsePositiveInt(venueId);
    if (!supabase || typeof supabase.from !== 'function' || normalizedVenueId === null) {
      return { ok: true, rerouted: 0, updatedIds: [] };
    }

    const validMoves = (Array.isArray(moves) ? moves : [])
      .map(normalizeMoveSpec)
      .filter(Boolean);

    if (validMoves.length === 0) {
      return { ok: true, rerouted: 0, updatedIds: [] };
    }

    const baseQuery = supabase.from('commander_service_requests');
    if (!baseQuery || typeof baseQuery.select !== 'function') {
      return { ok: true, rerouted: 0, updatedIds: [] };
    }

    const { data: openRows, error: selectErr } = await baseQuery
      .select(SERVICE_REQUEST_SELECT_COLUMNS)
      .eq('venue_id', normalizedVenueId)
      .in('status', [...OPEN_SERVICE_REQUEST_STATUSES])
      .order('created_at', { ascending: false })
      .limit(200);

    if (selectErr) {
      console.warn(
        '[serviceRequestReroute] open requests query error:',
        selectErr.message || selectErr
      );
      return {
        ok: false,
        rerouted: 0,
        updatedIds: [],
        error: selectErr.message || 'OPEN_REQUESTS_QUERY_FAILED',
      };
    }

    const candidates = (Array.isArray(openRows) ? openRows : []).filter(isRequestOpen);
    if (candidates.length === 0) {
      return { ok: true, rerouted: 0, updatedIds: [] };
    }

    const nowIso = new Date().toISOString();
    const cleanReason = String(reason || 'seat_move').trim().slice(0, 80) || 'seat_move';
    const claimedRequestIds = new Set();
    const plannedUpdates = [];

    // Match against the pre-move snapshot so two-player swaps (A -> B, B -> A)
    // reroute each ticket exactly once without colliding.
    for (const move of validMoves) {
      for (const row of candidates) {
        if (!row?.id || claimedRequestIds.has(String(row.id))) continue;
        if (!matchesMove(row, move)) continue;

        claimedRequestIds.add(String(row.id));
        const existingDetails =
          row.details && typeof row.details === 'object' && !Array.isArray(row.details)
            ? { ...row.details }
            : {};

        const effectiveFromTable =
          move.fromTable
          ?? parsePositiveInt(
            existingDetails.last_table_number
            ?? existingDetails.previous_table_number
            ?? existingDetails.table_number
            ?? row.table_number
            ?? row.rerouted_from_table
          );
        const effectiveFromSeat =
          move.fromSeat
          ?? parsePositiveInt(
            existingDetails.seat_number
            ?? row.seat_number
            ?? existingDetails.last_seat_number
            ?? existingDetails.previous_seat_number
          );

        const label = formatServiceRerouteLabel({
          fromTableNumber: effectiveFromTable,
          fromSeatNumber: effectiveFromSeat,
          toTableNumber: move.toTable,
          toSeatNumber: move.toSeat,
        });

        const history = Array.isArray(existingDetails.reroute_history)
          ? existingDetails.reroute_history.slice(-9)
          : [];

        const nextNotes = appendProvenanceNote(row.notes, label);
        const isUnseated = move.toTable === null;
        const tableChanged = move.toTable !== effectiveFromTable;
        const nextTable = isUnseated ? null : move.toTable;
        const nextSeat = isUnseated ? null : move.toSeat;
        const existingReroutedFrom = parsePositiveInt(row.rerouted_from_table);
        const nextReroutedFromTable = tableChanged && effectiveFromTable !== null
          ? effectiveFromTable
          : (existingReroutedFrom ?? effectiveFromTable);

        const nextDetails = {
          ...existingDetails,
          table_number: nextTable,
          seat_number: nextSeat,
          ...(tableChanged ? { table_id: null } : {}),
          ...(isUnseated
            ? {
                unseated: true,
                last_table_number: effectiveFromTable,
                last_seat_number: effectiveFromSeat,
              }
            : { unseated: false }),
          rerouted: true,
          reroute_label: label,
          reroute_reason: cleanReason,
          rerouted_at: nowIso,
          previous_table_number: effectiveFromTable,
          previous_seat_number: effectiveFromSeat,
          ...(existingDetails.notes ? { notes: appendProvenanceNote(existingDetails.notes, label) } : {}),
          reroute_history: [
            ...history,
            {
              from_table: effectiveFromTable,
              from_seat: effectiveFromSeat,
              to_table: move.toTable,
              to_seat: move.toSeat,
              reason: cleanReason,
              label,
              at: nowIso,
            },
          ],
        };

        const patch = {
          details: nextDetails,
          notes: nextNotes,
          table_number: nextTable,
          seat_number: nextSeat,
          rerouted_from_table: nextReroutedFromTable,
          rerouted_at: nowIso,
          // Clear stale cash seat/game foreign-key pointers when chair changes so
          // joined commander_games / commander_seats never point at the old chair.
          ...(row.seat_id ? { seat_id: null } : {}),
          ...(tableChanged && row.game_id ? { game_id: null } : {}),
        };

        plannedUpdates.push({ id: row.id, patch });
      }
    }

    if (plannedUpdates.length === 0) {
      return { ok: true, rerouted: 0, updatedIds: [] };
    }

    let reroutedCount = 0;
    const updatedIds = [];
    let firstError = null;

    for (const item of plannedUpdates) {
      const { error: updateErr } = await supabase
        .from('commander_service_requests')
        .update(item.patch)
        .eq('id', item.id)
        .eq('venue_id', normalizedVenueId)
        .in('status', [...OPEN_SERVICE_REQUEST_STATUSES]);

      if (updateErr) {
        if (!firstError) firstError = updateErr.message || 'UPDATE_FAILED';
        console.warn(
          '[serviceRequestReroute] request update error:',
          updateErr.message || updateErr
        );
      } else {
        reroutedCount += 1;
        updatedIds.push(String(item.id));
      }
    }

    if (firstError && reroutedCount === 0) {
      return { ok: false, rerouted: 0, updatedIds: [], error: firstError };
    }

    return { ok: true, rerouted: reroutedCount, updatedIds };
  } catch (err) {
    console.warn('[serviceRequestReroute] unexpected exception:', err?.message || err);
    return {
      ok: false,
      rerouted: 0,
      updatedIds: [],
      error: err?.message || 'UNEXPECTED_REROUTE_ERROR',
    };
  }
}
