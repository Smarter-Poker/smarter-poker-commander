import { useEffect, useState } from 'react';
import { currentClubOfflineActions, OFFLINE_QUEUE_EVENT } from '../../../lib/commander/offlineQueue';

function when(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'Time Unavailable' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function titleCase(text) {
  return String(text ?? '').replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export default function DeviceActions({ venueName }) {
  const [actions, setActions] = useState(null);
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const revision = ++generation;
      try {
        const result = await currentClubOfflineActions();
        if (revision === generation) setActions(Array.isArray(result) ? result : []);
      } catch {
        // Storage this browser will not open reads as "nothing queued here".
        if (revision === generation) setActions([]);
      }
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
  const pending = (actions || []).filter((row) => !row.resolvedAt).length;
  return (
    <section id="offline-actions" className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden" aria-labelledby="offline-actions-title">
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="offline-actions-title" className="font-semibold text-white">This Device’s Offline Actions</h2>
          <p className="text-xs text-[#BDD0E2]">Entries Made Here While Offline{venueName ? ` · ${venueName}` : ''}. They Send Themselves When The Connection Returns.</p>
        </div>
        {actions !== null && (
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${pending ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]' : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'}`}>
            {pending ? `${pending} Waiting To Send` : 'Nothing Waiting'}
          </span>
        )}
      </div>
      {actions === null ? (
        <p className="p-4 text-sm text-[#BDD0E2]">Loading Actions…</p>
      ) : actions.length ? (
        <ul className="divide-y divide-[#445E77]">
          {actions.map((row) => (
            <li key={row.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium text-white">{row.label || titleCase(row.category)}</span>
                <span className="block text-xs text-[#BDD0E2]">
                  Queued {when(row.queuedAt)}{row.resolvedAt ? ` · Resolved ${when(row.resolvedAt)}` : ''}
                </span>
                {row.reason && <span className="block text-xs text-[#BDD0E2]">{row.reason}</span>}
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold border bg-[#132A42] border-[#445E77] text-[#F2F7FF] shrink-0">{titleCase(row.outcome)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-4 text-sm text-[#BDD0E2]">No Pending Or Recent Actions For Your Session In This Club.</p>
      )}
    </section>
  );
}
