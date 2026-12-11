import { useState } from 'react';

export default function DirectorSeatingRecovery({ snapshot, uncertain, refresh, acknowledge, offline }) {
  const [reviewed, setReviewed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  async function refreshSeating() {
    setRefreshing(true);
    try { setReviewed(Boolean(await refresh())); }
    finally { setRefreshing(false); }
  }
  return (
    <section className="mx-auto max-w-3xl space-y-4 p-4">
      <h1 className="text-xl font-bold">Seating Review</h1>
      <div role="status">
        {uncertain && <p>Change Unconfirmed · {uncertain.action}{uncertain.ticket && ` · Ticket ${uncertain.ticket}`} · {new Date(uncertain.at).toLocaleTimeString()}. Verify The Roster And Any Related Cage Or Print Record Before Submitting Again.</p>}
        {offline && <p>Connection Interrupted</p>}
        {snapshot && <p>{snapshot.name} · Last Confirmed {new Date(snapshot.at).toLocaleString()}</p>}
        {!snapshot && <p>No Confirmed Seating Available.</p>}
      </div>
      <button type="button" disabled={refreshing} onClick={refreshSeating} className="min-h-[44px] px-4">Refresh Seating</button>
      {reviewed && uncertain && !offline && <button type="button" className="min-h-[44px] px-4" onClick={acknowledge}>I Reviewed The Current Record</button>}
      {snapshot?.tables.map(table => <div key={table.number}>
        <h2 className="font-bold">Table {table.number}</h2>
        {table.seats.length ? <ul>{table.seats.map((player, i) => <li key={i}>Seat {player.seat} · {player.name}{player.chips != null && ` · ${Number(player.chips).toLocaleString()} Chips`}</li>)}</ul> : <p>No Seated Players</p>}
      </div>)}
    </section>
  );
}
