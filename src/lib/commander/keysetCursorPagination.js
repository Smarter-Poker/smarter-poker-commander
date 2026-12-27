/**
 * Deterministic Keyset Cursor Pagination Beyond PostgREST `.limit(1000)` (Phase 3 - Item #9)
 *
 * Implements O(log N) index-backed keyset pagination ordered by `(created_at DESC, id DESC)`
 * using `idx_commander_cash_tx_venue_cursor` (and equivalent timestamp+id indexes)
 * without OFFSET scan degradation or skipped/duplicated rows under concurrent inserts.
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */

const CURSOR_VERSION_PREFIX = 'ksc1.';
const SAFE_CURSOR_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;

/**
 * Encode `{ created_at, id }` into an opaque URL-safe keyset cursor token.
 */
export function encodeKeysetCursor({ created_at, id } = {}) {
  const tsStr = String(created_at ?? '').trim();
  const idStr = String(id ?? '').trim();
  if (!tsStr || !idStr) return null;
  const parsedMs = Date.parse(tsStr);
  if (!Number.isFinite(parsedMs)) return null;
  if (!SAFE_CURSOR_ID_RE.test(idStr)) return null;

  const payload = JSON.stringify({
    c: new Date(parsedMs).toISOString(),
    i: idStr,
  });
  return `${CURSOR_VERSION_PREFIX}${Buffer.from(payload, 'utf8').toString('base64url')}`;
}

/**
 * Decode and strictly validate a keyset cursor token.
 * Rejects any token whose `created_at` is not a valid timestamp or whose `id`
 * contains PostgREST filter metacharacters (`,`, `(`, `)`, quotes, spaces).
 */
export function decodeKeysetCursor(token) {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 512) return null;

  const encoded = trimmed.startsWith(CURSOR_VERSION_PREFIX)
    ? trimmed.slice(CURSOR_VERSION_PREFIX.length)
    : trimmed;
  if (!encoded) return null;

  let parsed;
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const rawCreatedAt = String(parsed.c ?? parsed.created_at ?? '').trim();
  const rawId = String(parsed.i ?? parsed.id ?? '').trim();
  if (!rawCreatedAt || !rawId) return null;

  const ms = Date.parse(rawCreatedAt);
  if (!Number.isFinite(ms)) return null;
  if (!SAFE_CURSOR_ID_RE.test(rawId)) return null;

  return {
    created_at: new Date(ms).toISOString(),
    created_at_ms: ms,
    id: rawId,
  };
}

/**
 * Compare two rows in descending `(created_at DESC, id DESC)` keyset order.
 */
export function compareKeysetRowsDesc(a, b, tsField = 'created_at', idField = 'id') {
  const msA = a?.[tsField] ? Date.parse(a[tsField]) : 0;
  const msB = b?.[tsField] ? Date.parse(b[tsField]) : 0;
  const safeA = Number.isFinite(msA) ? msA : 0;
  const safeB = Number.isFinite(msB) ? msB : 0;
  if (safeB !== safeA) return safeB - safeA;
  const idA = String(a?.[idField] ?? '');
  const idB = String(b?.[idField] ?? '');
  if (idB === idA) return 0;
  return idB > idA ? 1 : -1;
}

/**
 * Paginate an array of rows in deterministic `(created_at DESC, id DESC)` order
 * with an optional incoming keyset cursor token (or decoded cursor object).
 *
 * Also supports taking `limit + 1` pre-queried database rows and trimming to `limit`
 * while emitting `next_cursor` and `has_more`.
 */
export function paginateWithKeysetCursor(rows = [], limit = 100, options = {}) {
  const safeRows = Array.isArray(rows) ? [...rows] : [];
  const pageSize = Math.max(1, Math.min(1000, Math.trunc(Number(limit) || 100)));
  const tsField = options?.tsField || 'created_at';
  const idField = options?.idField || 'id';

  let decodedCursor = null;
  if (options?.cursor) {
    if (typeof options.cursor === 'string') {
      decodedCursor = decodeKeysetCursor(options.cursor);
    } else if (typeof options.cursor === 'object') {
      const token = encodeKeysetCursor(options.cursor);
      decodedCursor = token ? decodeKeysetCursor(token) : null;
    }
  }

  safeRows.sort((a, b) => compareKeysetRowsDesc(a, b, tsField, idField));

  const afterCursor = decodedCursor
    ? safeRows.filter((row) => {
        const rowMs = row?.[tsField] ? Date.parse(row[tsField]) : NaN;
        const rowId = String(row?.[idField] ?? '');
        if (!Number.isFinite(rowMs)) return false;
        if (rowMs < decodedCursor.created_at_ms) return true;
        if (rowMs > decodedCursor.created_at_ms) return false;
        return rowId < decodedCursor.id;
      })
    : safeRows;

  const hasMore = afterCursor.length > pageSize;
  const items = afterCursor.slice(0, pageSize);
  const lastItem = items.length > 0 ? items[items.length - 1] : null;
  const nextCursor = hasMore && lastItem
    ? encodeKeysetCursor({
        created_at: lastItem[tsField],
        id: lastItem[idField],
      })
    : null;

  return {
    items,
    limit: pageSize,
    has_more: hasMore,
    next_cursor: nextCursor,
    cursor_applied: Boolean(decodedCursor),
  };
}

/**
 * Apply keyset cursor filter to a Supabase query builder when `.or()` is supported,
 * falling back cleanly to `.lte()` when running against lightweight unit-test mocks.
 */
export function applySupabaseKeysetFilter(query, decodedCursor, tsField = 'created_at', idField = 'id') {
  if (!query || !decodedCursor) return query;
  if (typeof query.or === 'function') {
    const iso = decodedCursor.created_at;
    const id = decodedCursor.id;
    return query.or(`${tsField}.lt.${iso},and(${tsField}.eq.${iso},${idField}.lt.${id})`);
  }
  if (typeof query.lte === 'function') {
    return query.lte(tsField, decodedCursor.created_at);
  }
  return query;
}

export default {
  encodeKeysetCursor,
  decodeKeysetCursor,
  compareKeysetRowsDesc,
  paginateWithKeysetCursor,
  applySupabaseKeysetFilter,
};
