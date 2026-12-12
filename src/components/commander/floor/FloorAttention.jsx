import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiFailed, readJson } from '../../../lib/commander/apiShape';
import { createFloorRefresh } from '../../../lib/commander/floorRefresh';
import { allowedFloorFeeds, createEntityThrottle, floorAttentionItems } from '../../../lib/commander/floorAttention';

// One combined read per refresh. The device registry can announce several
// changes at once, so those refetch at most once per 15 seconds. The fallback
// poll stays at one minute even while live events arrive: tablet heartbeats
// are never announced, and a tablet is flagged after five quiet minutes.
const DISPLAYS_THROTTLE_MS = 15000;
const POLL = { fastMs: 30000, slowMs: 60000 };

export default function FloorAttention({ staff, tier, handoff = false }) {
  const venue = staff?.venue_id;
  const role = staff?.role;
  const allowed = useMemo(() => allowedFloorFeeds(role, tier), [role, tier]);
  const enabled = Boolean(venue && role && allowed.length);
  const scope = JSON.stringify([venue, staff?.id, role, tier, handoff]);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  const read = useCallback(async (signal) => {
    const params = new URLSearchParams({ venue_id: venue });
    if (handoff) params.set('handoff', '1');
    let json = null;
    try {
      const response = await commanderFetch('/api/commander/floor/attention?' + params, { signal });
      json = await readJson(response);
      if (apiFailed(response, json)) json = null;
    } catch {
      json = null;
    }
    // An unreachable endpoint reports every feed this screen shows as unavailable.
    const items = floorAttentionItems(allowed, json?.feeds);
    const extraItems = [];
    if (json?.anomaly_alerts) {
      extraItems.push(
        !json.anomaly_alerts.unavailable && Array.isArray(json.anomaly_alerts.rows)
          ? { rows: json.anomaly_alerts.rows }
          : { unavailable: 'Anomaly Alerts' }
      );
    }
    if (json?.system_alerts) {
      extraItems.push(
        !json.system_alerts.unavailable && Array.isArray(json.system_alerts.rows)
          ? { rows: json.system_alerts.rows }
          : { unavailable: 'System Heartbeats' }
      );
    }
    if (!signal.aborted) setResult({ scope, items: [...items, ...extraItems] });
  }, [scope, allowed, venue, handoff]);
  const refresh = useCallback(() => request.current?.refresh(), []);
  const throttle = useRef(null);
  useEffect(() => {
    const entity = createEntityThrottle(refresh, 'displays', DISPLAYS_THROTTLE_MS);
    throttle.current = entity;
    return () => {
      throttle.current = null;
      entity.stop();
    };
  }, [refresh]);
  const onChange = useCallback(changed => throttle.current ? throttle.current.onChange(changed) : refresh(), [refresh]);
  useEffect(() => {
    if (!enabled) return;
    const reader = createFloorRefresh(read);
    request.current = reader;
    reader.refresh();
    return () => {
      request.current = null;
      reader.stop();
    };
  }, [enabled, read]);
  useCommanderSync(enabled ? venue : null, onChange, { entities: ['floor_calls', 'dealers', 'games', 'tables', 'displays', 'settings'], poll: POLL });
  if (!enabled) return null;
  const current = result?.scope === scope && result.items;
  const rows = current ? current.flatMap(item => item.rows || []).sort((a, b) => a.rank - b.rank || (a.since || 0) - (b.since || 0)) : [];
  const missing = current ? current.flatMap(item => item.unavailable || []) : [];
  const renderRow = row => (
    <li key={row.id || row.href}>
      <Link className="cmd-attention-row flex flex-wrap items-center justify-between gap-2 py-3 text-sm" href={row.href}>
        <span className="flex items-center gap-2 min-w-0">
          {row.severity === 'critical' && (
            <span className="px-2 py-0.5 rounded-full text-xs font-bold uppercase bg-[#2A0A0A] border border-[#EF4444]/60 text-[#FCA5A5] shrink-0">
              Critical
            </span>
          )}
          {row.severity === 'high' && (
            <span className="px-2 py-0.5 rounded-full text-xs font-bold uppercase bg-[#22D3EE]/15 border border-[#22D3EE]/50 text-[#67E8F9] shrink-0">
              High
            </span>
          )}
          <strong>{row.label}</strong>
        </span>
        <span>{row.detail}</span>
      </Link>
    </li>
  );
  return <section className="sd-panel mb-4 p-4" aria-label={handoff ? 'Open Floor Work' : 'Needs Attention'}>
    <h3 className="font-bold">{handoff ? 'Open Floor Work' : 'Needs Attention'}</h3>
    {!current && <p role="status">Checking The Floor…</p>}
    {missing.length > 0 && <p role="status">{missing.join(', ')} Unavailable. <button type="button" className="inline-flex min-h-[44px] items-center underline px-3" onClick={refresh}>Retry</button></p>}
    {current && !missing.length && !rows.length && <p className="text-sm">No Outstanding {handoff ? 'Floor Work' : 'Alerts'}.</p>}
    {rows.length > 0 && <ul>{rows.slice(0, 3).map(renderRow)}</ul>}
    {rows.length > 3 && <details><summary className="cursor-pointer py-3">Show {rows.length - 3} More</summary><ul>{rows.slice(3).map(renderRow)}</ul></details>}
  </section>;
}
