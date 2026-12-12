/**
 * Dedicated SQL Ledger Dual-Write Adapter (Wave J2)
 *
 * Parameterized read/write helpers for the 4 Wave I indexed SQL ledger tables:
 *   - player_boxes      -> public.commander_player_boxes
 *   - jackpot_ledger    -> public.commander_jackpot_ledger
 *   - satellite_tickets -> public.commander_satellite_tickets
 *   - display_takeovers -> public.commander_display_takeovers
 *
 * Behavior:
 *   - When the dedicated SQL table is installed, reads and writes the indexed
 *     table directly while callers keep the JSONB mirror consistent.
 *   - When the migration has not yet been applied in an environment (Postgres
 *     42P01 undefined_table or PostgREST PGRST205 schema cache miss), returns
 *     `{ available: false, fallback: true }` cleanly with zero thrown errors
 *     and zero swallowed errors.
 */

export const DEDICATED_LEDGER_TABLES = Object.freeze({
  player_boxes: 'commander_player_boxes',
  jackpot_ledger: 'commander_jackpot_ledger',
  satellite_tickets: 'commander_satellite_tickets',
  display_takeovers: 'commander_display_takeovers',
});

export const DEDICATED_TABLE_CONFIG = Object.freeze({
  player_boxes: Object.freeze({
    table: DEDICATED_LEDGER_TABLES.player_boxes,
    columns: Object.freeze([
      'id',
      'venue_id',
      'member_id',
      'box_number',
      'holder_name',
      'deposit_balance_cents',
      'status',
      'opened_at',
      'updated_at',
    ]),
    defaultOrder: Object.freeze({ column: 'updated_at', ascending: false }),
  }),
  jackpot_ledger: Object.freeze({
    table: DEDICATED_LEDGER_TABLES.jackpot_ledger,
    columns: Object.freeze([
      'id',
      'venue_id',
      'pool_key',
      'entry_type',
      'amount_cents',
      'balance_after_cents',
      'notes',
      'created_by',
      'created_at',
    ]),
    defaultOrder: Object.freeze({ column: 'created_at', ascending: false }),
  }),
  satellite_tickets: Object.freeze({
    table: DEDICATED_LEDGER_TABLES.satellite_tickets,
    columns: Object.freeze([
      'id',
      'venue_id',
      'source_tournament_id',
      'target_tournament_id',
      'member_id',
      'holder_name',
      'ticket_value_cents',
      'status',
      'issued_at',
      'redeemed_at',
    ]),
    defaultOrder: Object.freeze({ column: 'issued_at', ascending: false }),
  }),
  display_takeovers: Object.freeze({
    table: DEDICATED_LEDGER_TABLES.display_takeovers,
    columns: Object.freeze([
      'id',
      'venue_id',
      'title',
      'message',
      'priority',
      'expires_at',
      'created_by',
      'created_at',
    ]),
    defaultOrder: Object.freeze({ column: 'created_at', ascending: false }),
  }),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2000;

export function toUuidOrNull(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

export function toVenueIdInt(venueId) {
  const n = Number(venueId);
  if (!Number.isInteger(n) || n <= 0) return venueId;
  return n;
}

export function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

export function fromCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

/**
 * Returns true when a Supabase/PostgREST error indicates the dedicated SQL
 * table has not yet been applied in this Postgres instance (42P01 / PGRST205).
 */
export function isMissingTableError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (code === '42P01' || code === 'PGRST205') return true;
  const msg = String(error.message || error.details || error.hint || '');
  return (
    /relation\s+["']?[^"']+["']?\s+does not exist/i.test(msg) ||
    /could not find the table/i.test(msg) ||
    /undefined_table/i.test(msg)
  );
}

function resolveTableConfig(tableKey) {
  if (typeof tableKey !== 'string') return null;
  return DEDICATED_TABLE_CONFIG[tableKey] || null;
}

function pickAllowedColumns(input, allowedColumns, excluded = new Set()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const allowedSet = new Set(allowedColumns);
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (!allowedSet.has(key) || excluded.has(key)) continue;
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Read rows from one of the 4 dedicated SQL ledger tables scoped to `venueId`.
 *
 * @param {object} supabase - Supabase client instance
 * @param {'player_boxes'|'jackpot_ledger'|'satellite_tickets'|'display_takeovers'} tableKey
 * @param {number|string} venueId
 * @param {object} [opts]
 * @param {string} [opts.select] - Explicit column allowlist (defaults to table columns)
 * @param {Record<string, unknown>} [opts.filters] - Additional equality filters
 * @param {Record<string, unknown[]>} [opts.in] - Additional membership filters
 * @param {Record<string, unknown>} [opts.gte] - Additional >= filters
 * @param {{ column: string, ascending?: boolean } | string} [opts.orderBy]
 * @param {number} [opts.limit]
 * @returns {Promise<{ available: boolean, fallback: boolean, rows: Array<object>, error: object | null }>}
 */
export async function readDedicatedRows(supabase, tableKey, venueId, opts = {}) {
  const cfg = resolveTableConfig(tableKey);
  if (!cfg || !supabase || typeof supabase.from !== 'function') {
    return { available: false, fallback: true, rows: [], error: null };
  }

  const selectCols =
    typeof opts.select === 'string' && opts.select.trim()
      ? opts.select.trim()
      : cfg.columns.join(', ');

  try {
    let query = supabase.from(cfg.table).select(selectCols);

    if (venueId !== undefined && venueId !== null && venueId !== '') {
      query = query.eq('venue_id', toVenueIdInt(venueId));
    }

    const allowedSet = new Set(cfg.columns);
    if (opts.filters && typeof opts.filters === 'object') {
      for (const [col, val] of Object.entries(opts.filters)) {
        if (!allowedSet.has(col) || val === undefined) continue;
        if (val === null && typeof query.is === 'function') {
          query = query.is(col, null);
        } else if (val !== null && typeof query.eq === 'function') {
          query = query.eq(col, val);
        }
      }
    }

    // Membership filters, e.g. { pool_key: ['primary_bbj', ...] }: the reserve
    // pool readers keep progressive jackpot rows (progressive:<id>) out of
    // their row limit (2026-12-11).
    if (opts.in && typeof opts.in === 'object' && typeof query.in === 'function') {
      for (const [col, vals] of Object.entries(opts.in)) {
        if (!allowedSet.has(col) || !Array.isArray(vals)) continue;
        query = query.in(col, vals);
      }
    }

    if (opts.gte && typeof opts.gte === 'object' && typeof query.gte === 'function') {
      for (const [col, val] of Object.entries(opts.gte)) {
        if (!allowedSet.has(col) || val === undefined || val === null) continue;
        query = query.gte(col, val);
      }
    }

    const orderSpec =
      typeof opts.orderBy === 'string'
        ? { column: opts.orderBy, ascending: false }
        : opts.orderBy && typeof opts.orderBy === 'object'
          ? opts.orderBy
          : cfg.defaultOrder;

    if (orderSpec?.column && allowedSet.has(orderSpec.column) && typeof query.order === 'function') {
      query = query.order(orderSpec.column, { ascending: Boolean(orderSpec.ascending) });
    }

    const requestedLimit = Number(opts.limit);
    const safeLimit =
      Number.isInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, MAX_LIMIT)
        : DEFAULT_LIMIT;
    if (typeof query.limit === 'function') {
      query = query.limit(safeLimit);
    }

    const { data, error } = await query;

    if (error) {
      if (isMissingTableError(error)) {
        return { available: false, fallback: true, rows: [], error: null };
      }
      console.warn(
        `[dedicatedLedgerAdapter] read failed (${cfg.table}):`,
        error.code || '',
        error.message || error
      );
      return { available: false, fallback: true, rows: [], error };
    }

    if (!Array.isArray(data)) {
      return { available: false, fallback: true, rows: [], error: null };
    }

    return { available: true, fallback: false, rows: data, error: null };
  } catch (err) {
    if (isMissingTableError(err)) {
      return { available: false, fallback: true, rows: [], error: null };
    }
    console.warn(`[dedicatedLedgerAdapter] read exception (${cfg.table}):`, err?.message || err);
    return { available: false, fallback: true, rows: [], error: err };
  }
}

/**
 * Insert (or upsert when `opts.onConflict` is set) a row into a dedicated SQL ledger table.
 *
 * @param {object} supabase - Supabase client instance
 * @param {'player_boxes'|'jackpot_ledger'|'satellite_tickets'|'display_takeovers'} tableKey
 * @param {object} row
 * @param {object} [opts]
 * @param {string} [opts.onConflict]
 * @returns {Promise<{ available: boolean, fallback: boolean, row: object | null, error: object | null }>}
 */
export async function insertDedicatedRow(supabase, tableKey, row, opts = {}) {
  const cfg = resolveTableConfig(tableKey);
  if (!cfg || !supabase || typeof supabase.from !== 'function') {
    return { available: false, fallback: true, row: null, error: null };
  }

  const cleanRow = pickAllowedColumns(row, cfg.columns);
  if (cleanRow.venue_id !== undefined) {
    cleanRow.venue_id = toVenueIdInt(cleanRow.venue_id);
  }
  if (Object.keys(cleanRow).length === 0) {
    return { available: false, fallback: true, row: null, error: null };
  }

  const selectCols = cfg.columns.join(', ');

  try {
    const tableRef = supabase.from(cfg.table);
    let query =
      typeof opts.onConflict === 'string' && opts.onConflict && typeof tableRef.upsert === 'function'
        ? tableRef.upsert(cleanRow, { onConflict: opts.onConflict })
        : tableRef.insert(cleanRow);

    if (typeof query.select === 'function') {
      query = query.select(selectCols);
    }
    if (typeof query.maybeSingle === 'function') {
      query = query.maybeSingle();
    }

    const { data, error } = await query;

    if (error) {
      if (isMissingTableError(error)) {
        return { available: false, fallback: true, row: null, error: null };
      }
      console.warn(
        `[dedicatedLedgerAdapter] insert failed (${cfg.table}):`,
        error.code || '',
        error.message || error
      );
      return { available: false, fallback: true, row: null, error };
    }

    if (!data || typeof data !== 'object') {
      return { available: false, fallback: true, row: null, error: null };
    }

    return { available: true, fallback: false, row: data, error: null };
  } catch (err) {
    if (isMissingTableError(err)) {
      return { available: false, fallback: true, row: null, error: null };
    }
    console.warn(`[dedicatedLedgerAdapter] insert exception (${cfg.table}):`, err?.message || err);
    return { available: false, fallback: true, row: null, error: err };
  }
}

/**
 * Update an existing row by `(id, venue_id)` in a dedicated SQL ledger table.
 *
 * @param {object} supabase - Supabase client instance
 * @param {'player_boxes'|'jackpot_ledger'|'satellite_tickets'|'display_takeovers'} tableKey
 * @param {string} id - UUID primary key
 * @param {number|string} venueId
 * @param {object} patch
 * @returns {Promise<{ available: boolean, fallback: boolean, matched: boolean, row: object | null, error: object | null }>}
 */
export async function updateDedicatedRow(supabase, tableKey, id, venueId, patch) {
  const cfg = resolveTableConfig(tableKey);
  const cleanId = toUuidOrNull(id);
  if (!cfg || !cleanId || !supabase || typeof supabase.from !== 'function') {
    return { available: false, fallback: true, matched: false, row: null, error: null };
  }

  const cleanPatch = pickAllowedColumns(patch, cfg.columns, new Set(['id', 'venue_id']));
  if (Object.keys(cleanPatch).length === 0) {
    return { available: false, fallback: true, matched: false, row: null, error: null };
  }

  const selectCols = cfg.columns.join(', ');

  try {
    let query = supabase
      .from(cfg.table)
      .update(cleanPatch)
      .eq('id', cleanId);

    if (venueId !== undefined && venueId !== null && venueId !== '') {
      query = query.eq('venue_id', toVenueIdInt(venueId));
    }
    if (typeof query.select === 'function') {
      query = query.select(selectCols);
    }
    if (typeof query.maybeSingle === 'function') {
      query = query.maybeSingle();
    }

    const { data, error } = await query;

    if (error) {
      if (isMissingTableError(error)) {
        return { available: false, fallback: true, matched: false, row: null, error: null };
      }
      console.warn(
        `[dedicatedLedgerAdapter] update failed (${cfg.table}):`,
        error.code || '',
        error.message || error
      );
      return { available: false, fallback: true, matched: false, row: null, error };
    }

    if (!data || typeof data !== 'object') {
      return { available: true, fallback: false, matched: false, row: null, error: null };
    }

    return { available: true, fallback: false, matched: true, row: data, error: null };
  } catch (err) {
    if (isMissingTableError(err)) {
      return { available: false, fallback: true, matched: false, row: null, error: null };
    }
    console.warn(`[dedicatedLedgerAdapter] update exception (${cfg.table}):`, err?.message || err);
    return { available: false, fallback: true, matched: false, row: null, error: err };
  }
}

export async function upsertDedicatedRow(supabase, tableKey, row, onConflict) {
  return insertDedicatedRow(supabase, tableKey, row, { onConflict });
}
