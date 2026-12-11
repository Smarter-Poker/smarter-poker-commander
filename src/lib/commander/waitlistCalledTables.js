// The table is optional on a seat call. Match the audit event to the exact
// active call so a recall without a table never points at a previous table.
export async function withCalledTables(db, venueId, entries) {
  const called = entries.filter(entry => entry.status === 'called' && Number.isFinite(Date.parse(entry.last_called_at)));
  if (!called.length) return entries;

  const times = [...new Set(called.map(entry => new Date(entry.last_called_at).toISOString()))];
  // Keep the PostgREST URL bounded when the display reads the full board.
  const batchSize = 100;
  const batches = [];
  for (let offset = 0; offset < times.length; offset += batchSize) {
    batches.push(times.slice(offset, offset + batchSize));
  }
  const results = await Promise.all(batches.map(batch => db.from('commander_audit_logs')
    .select('target_id, metadata')
    .eq('venue_id', venueId)
    .eq('action_category', 'waitlist')
    .eq('action', 'call')
    .eq('target_type', 'commander_waitlist')
    .in('metadata->>called_at', batch)));
  const data = results.flatMap(result => {
    if (result.error) console.warn('Waitlist call table lookup failed:', result.error.code);
    return result.error ? [] : result.data || [];
  });

  const byId = new Map(called.map(entry => [String(entry.id), entry]));
  const tables = new Map();
  for (const { target_id, metadata } of data || []) {
    const entry = byId.get(target_id);
    if (entry && Date.parse(metadata?.called_at) === Date.parse(entry.last_called_at)
      && metadata.call_count === entry.call_count
      && ((typeof metadata.table_number === 'string' && metadata.table_number.trim())
        || (Number.isSafeInteger(metadata.table_number) && metadata.table_number > 0))) {
      tables.set(target_id, metadata.table_number);
    }
  }
  return entries.map(entry => tables.has(String(entry.id))
    ? { ...entry, called_table_number: tables.get(String(entry.id)) }
    : entry);
}
