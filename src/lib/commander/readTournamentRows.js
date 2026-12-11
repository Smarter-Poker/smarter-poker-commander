// A report cannot infer completeness from a short page: the database API can
// impose its own row limit. The first-page count avoids a second fetch for a
// small result. Larger reads drain by immutable ID until the server confirms
// the end. Any failed page invalidates the entire result.
export async function readTournamentRows(createQuery) {
  const rows = [];
  let cursor;
  let expectedCount;
  while (true) {
    const first = cursor === undefined;
    let query = createQuery(first ? { count: 'exact' } : {}).order('id').limit(1000);
    if (!first) query = query.gt('id', cursor);
    const { data, count, error } = await query;
    if (error) return { data: null, error };
    if (first && Number.isSafeInteger(count) && count >= 0) expectedCount = count;
    let previousId = cursor;
    if (!Array.isArray(data) || data.some(row => {
      const id = row?.id;
      if ((typeof id !== 'string' || !id) && !Number.isSafeInteger(id)) return true;
      if (previousId !== undefined && (typeof id !== typeof previousId || id <= previousId)) return true;
      previousId = id;
      return false;
    })) {
      return { data: null, error: { code: 'INCOMPLETE_READ', message: 'Tournament Row Cursor Did Not Advance' } };
    }
    rows.push(...data);
    if (rows.length > expectedCount || (!data.length && expectedCount !== undefined && rows.length !== expectedCount)) {
      return { data: null, error: { code: 'INCOMPLETE_READ', message: 'Tournament Row Count Changed During The Read' } };
    }
    if (!data.length || rows.length === expectedCount) return { data: rows, error: null };
    cursor = previousId;
  }
}
