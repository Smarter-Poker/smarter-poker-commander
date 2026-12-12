/**
 * Bounded concurrent batch executor for DB writes and multi-row operations.
 * Replaces sequential N+1 `for (...) { await supabase... }` loops while capping
 * simultaneous in-flight PostgREST/Postgres connections, preserving exact input
 * ordering, and propagating rejections cleanly without swallowing errors.
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} batchSize
 * @param {(item: T, index: number) => Promise<R> | R} fn
 * @returns {Promise<R[]>}
 */
export async function runInBatches(items, batchSize, fn) {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (typeof fn !== 'function') {
    throw new TypeError('runInBatches requires a callback function');
  }
  const parsedSize = Number(batchSize);
  const size = Number.isFinite(parsedSize) && parsedSize >= 1 ? Math.floor(parsedSize) : 10;

  const results = new Array(items.length);
  for (let offset = 0; offset < items.length; offset += size) {
    const slice = items.slice(offset, offset + size);
    const batchResults = await Promise.all(
      slice.map((item, j) => Promise.resolve().then(() => fn(item, offset + j)))
    );
    for (let j = 0; j < batchResults.length; j += 1) {
      results[offset + j] = batchResults[j];
    }
  }
  return results;
}
