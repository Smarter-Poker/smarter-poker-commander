/**
 * Paged reads (2026-12-11).
 *
 * PostgREST hands back at most 1,000 rows a request, and the export and audit
 * pack routes used to ask for one request of 10,000 or 5,000 rows and stop.
 * readAllPages reads a query 1,000 rows at a time until the source is done or
 * a ceiling is reached, and says which.
 *
 * Pages are cut by keyset on a unique column (`id` by default): each page
 * asks for rows after the last key seen, so a row written while the read is
 * running cannot shift a page boundary and appear twice, as it could with
 * offsets. The caller sorts the result into the order it presents.
 */

export const READ_PAGE_SIZE = 1000;
export const EXPORT_ROW_LIMIT = 250000;

/**
 * @param {() => any} buildQuery returns a FRESH filtered query each call
 *   (a Supabase builder runs once); no order or limit on it.
 * @param {{ keyColumn?: string, pageSize?: number, maxRows?: number }} [opts]
 * @returns {Promise<{ rows: Record<string, any>[], truncated: boolean, pages: number }>}
 *   `truncated` is true only when at least one more row exists past maxRows.
 */
export async function readAllPages(buildQuery, { keyColumn = 'id', pageSize = READ_PAGE_SIZE, maxRows = EXPORT_ROW_LIMIT } = {}) {
  if (typeof buildQuery !== 'function') throw new Error('readAllPages: buildQuery must be a function');
  const size = Math.max(1, Math.floor(Number(pageSize) || READ_PAGE_SIZE));
  const ceiling = Number.isFinite(Number(maxRows)) && Number(maxRows) > 0 ? Math.floor(Number(maxRows)) : Infinity;
  const rows = [];
  let lastKey = null;
  let pages = 0;
  for (;;) {
    let query = buildQuery();
    if (lastKey !== null) query = query.gt(keyColumn, lastKey);
    const { data, error } = await query.order(keyColumn, { ascending: true }).limit(size);
    if (error) throw error;
    pages += 1;
    const page = Array.isArray(data) ? data : [];
    for (const row of page) {
      if (rows.length >= ceiling) return { rows, truncated: true, pages };
      rows.push(row);
    }
    if (page.length < size) return { rows, truncated: false, pages };
    const key = page[page.length - 1]?.[keyColumn];
    if (key === null || key === undefined) throw new Error(`readAllPages: a row has no ${keyColumn}`);
    if (lastKey !== null && String(key) === String(lastKey)) throw new Error('readAllPages: the page did not advance');
    lastKey = key;
  }
}

/**
 * Offset-based paged read for tables that use a composite primary key and have
 * no single `id` column (for example `commander_table_seats`, keyed on
 * `(venue_id, table_number, seat_number)`).
 *
 * @param {() => any} buildQuery returns a FRESH filtered query each call;
 *   no order, range or limit on it.
 * @param {{ orderColumns?: Array<[string, boolean?]>, pageSize?: number, maxRows?: number }} [opts]
 * @returns {Promise<{ rows: Record<string, any>[], truncated: boolean, pages: number }>}
 */
export async function readAllOffsetPages(buildQuery, { orderColumns = [], pageSize = READ_PAGE_SIZE, maxRows = EXPORT_ROW_LIMIT } = {}) {
  if (typeof buildQuery !== 'function') throw new Error('readAllOffsetPages: buildQuery must be a function');
  const size = Math.max(1, Math.floor(Number(pageSize) || READ_PAGE_SIZE));
  const ceiling = Number.isFinite(Number(maxRows)) && Number(maxRows) > 0 ? Math.floor(Number(maxRows)) : Infinity;
  const rows = [];
  let offset = 0;
  let pages = 0;
  for (;;) {
    let query = buildQuery();
    for (const [col, ascending = true] of orderColumns) {
      query = query.order(col, { ascending });
    }
    const { data, error } = await query.range(offset, offset + size - 1);
    if (error) throw error;
    pages += 1;
    const page = Array.isArray(data) ? data : [];
    for (const row of page) {
      if (rows.length >= ceiling) return { rows, truncated: true, pages };
      rows.push(row);
    }
    if (page.length < size) return { rows, truncated: false, pages };
    offset += size;
  }
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function compareValues(a, b) {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : (aNull ? -1 : 1);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * Sort rows by a list of [column, 'asc'|'desc'] keys. Nulls sort first in
 * ascending order and last in descending order (PostgreSQL's defaults are
 * nulls last ascending; callers here want undated rows grouped apart, and the
 * audit pack wants pre-chain rows, whose chain_seq is null, first).
 * @param {Array<Record<string, any>> | null | undefined} rows
 * @param {Array<[string, 'asc' | 'desc']>} keys
 */
export function sortRows(rows, keys) {
  const list = Array.isArray(rows) ? rows : [];
  return list.sort((x, y) => {
    for (const [col, dir] of keys) {
      const c = compareValues(x?.[col], y?.[col]);
      if (c !== 0) return dir === 'desc' ? -c : c;
    }
    return 0;
  });
}
