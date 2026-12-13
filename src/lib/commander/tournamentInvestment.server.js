import { readAllPages } from './pagedRead';

const ENTRY_COLUMNS = 'id,tournament_id,player_id,status,total_invested,metadata';

function isAdvance(entry) {
  const meta = entry.metadata || {};
  return meta.combined_into_day2 === true ||
    (Array.isArray(meta.merged_from_flights) && meta.merged_from_flights.length > 0);
}

function sumRecorded(rows) {
  let cents = 0;
  let count = 0;
  for (const row of rows) {
    if (isAdvance(row) || ['cancelled', 'refunded', 'voided'].includes(row.status)) continue;
    const value = row.total_invested;
    if (value == null || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) return null;
    cents += Math.round(Number(value) * 100);
    count += 1;
  }
  return count && Number.isSafeInteger(cents) ? cents / 100 : null;
}

function sourceFlights(tournament, entry) {
  const settings = tournament.settings || {};
  return [
    ...(Array.isArray(settings.combined_flights) ? settings.combined_flights.map((flight) => flight?.id) : []),
    ...(Array.isArray(settings.merged_flight_ids) ? settings.merged_flight_ids : []),
    ...(Array.isArray(entry.metadata?.merged_from_flights) ? entry.metadata.merged_from_flights : []),
    entry.metadata?.source_flight_id,
  ].filter(Boolean);
}

/** Recorded operational spend for one verified player and exact same-venue event family. */
export async function getTournamentInvestment(supabase, tournament, entry) {
  try {
    if (!entry?.id || !tournament?.id || !tournament.venue_id) return null;
    const familyRoot = tournament.parent_tournament_id || tournament.id;
    const explicitIds = [...new Set([familyRoot, tournament.id, ...sourceFlights(tournament, entry)])];
    if (explicitIds.length > 100) return null;
    const [explicit, children] = await Promise.all([
      supabase.from('commander_tournaments').select('id').eq('venue_id', tournament.venue_id).in('id', explicitIds),
      readAllPages(() => supabase.from('commander_tournaments').select('id')
        .eq('venue_id', tournament.venue_id).eq('parent_tournament_id', familyRoot), { maxRows: 100 }),
    ]);
    if (explicit.error || children.truncated) return null;
    const family = [...new Set([tournament.id, ...(explicit.data || []).map(row => row.id), ...children.rows.map(row => row.id)])];
    const collected = new Map([[entry.id, entry]]);
    const queries = [];
    const entries = () => supabase.from('commander_tournament_entries')
      .select(ENTRY_COLUMNS).in('tournament_id', family);
    if (entry.player_id) queries.push(readAllPages(() => entries().eq('player_id', entry.player_id), { maxRows: 1000 }));
    if (entry.metadata?.member_id) {
      queries.push(readAllPages(() => entries().eq('metadata->>member_id', entry.metadata.member_id), { maxRows: 1000 }));
    }
    for (const result of await Promise.all(queries)) {
      if (result.truncated) return null;
      for (const row of result.rows) {
        // A contradictory verified account link indicates inconsistent identity.
        if (entry.player_id && row.player_id && row.player_id !== entry.player_id) return null;
        collected.set(row.id, row);
      }
    }

    // For walk-ins use the actual re-entry links, never a name match.
    let previousIds = [...new Set([...collected.values()].map(row => row.metadata?.reentry_of).filter(Boolean))];
    for (let depth = 0; previousIds.length > 0; depth += 1) {
      if (depth >= 25 || previousIds.length > 100) return null;
      const unseen = previousIds.filter(id => !collected.has(id));
      if (!unseen.length) break;
      const { data, error } = await entries().in('id', unseen);
      if (error || (data || []).length !== unseen.length) return null;
      for (const row of data) {
        if (entry.player_id && row.player_id && entry.player_id !== row.player_id) return null;
        if (entry.metadata?.member_id && row.metadata?.member_id && entry.metadata.member_id !== row.metadata.member_id) return null;
        collected.set(row.id, row);
      }
      previousIds = [...new Set(data.map(row => row.metadata?.reentry_of).filter(Boolean))];
    }

    if (!entry.player_id && !entry.metadata?.member_id &&
        (isAdvance(entry) || family.length > 1 || !entry.metadata?.reentry_of)) return null;
    return sumRecorded([...collected.values()]);
  } catch {
    return null;
  }
}
