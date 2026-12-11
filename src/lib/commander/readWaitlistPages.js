// Read by immutable ID so removing an earlier entry between pages cannot skip the next one.
export async function readWaitlistPages(createQuery, pageSize = 200) {
  const rows = [];
  let cursor;
  while (true) {
    let page = createQuery().order('id').limit(pageSize);
    if (cursor !== undefined) page = page.gt('id', cursor);
    const { data, error } = await page;
    if (error) return { data: null, error };
    rows.push(...data);
    if (data.length < pageSize) return { data: rows, error: null };
    cursor = data[data.length - 1].id;
  }
}
