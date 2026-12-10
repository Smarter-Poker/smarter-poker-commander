import { useEffect, useState } from 'react';
import { currentClubOfflineActions, OFFLINE_QUEUE_EVENT } from '../../../lib/commander/offlineQueue';

export default function DeviceActions({ venueName }) {
  const [actions, setActions] = useState(null);
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const revision = ++generation;
      const result = await currentClubOfflineActions();
      if (revision === generation) setActions(result);
    }
    refresh();
    window.addEventListener(OFFLINE_QUEUE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      generation++;
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return (
    <section id="offline-actions" className="space-y-2 rounded-xl border border-[#445E77] p-4">
      <h2>This Device’s Offline Actions · {venueName}</h2>
      {actions === null ? <p>Loading Actions…</p> : actions.length ? (
        <ul>{actions.map(row => (
          <li key={row.id}>{row.category} · {row.outcome} · Queued {new Date(row.queuedAt).toLocaleString()}
            {row.resolvedAt ? ' · Resolved ' + new Date(row.resolvedAt).toLocaleString() : ''}
          </li>
        ))}</ul>
      ) : <p>No Pending Or Recent Actions For Your Session In This Club.</p>}
    </section>
  );
}
