// Read by immutable ID so removing an earlier player between pages cannot skip the next one.
export async function activeDeskWaitlist(db, venueId) {
  const rows = [];
  let cursor;
  while (true) {
    let page = db.from('commander_waitlist').select('*').eq('venue_id', venueId)
      .in('status', ['waiting', 'called']).order('id').limit(200);
    if (cursor) page = page.gt('id', cursor);
    const { data, error } = await page;
    if (error) return { data: null, error };
    rows.push(...data);
    if (data.length < 200) break;
    cursor = data[data.length - 1].id;
  }
  rows.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity)
    || Date.parse(a.created_at) - Date.parse(b.created_at));
  return { data: rows, error: null };
}
