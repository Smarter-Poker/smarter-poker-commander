import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import { canAccessRoute } from '../../../lib/commander/tierConfig';
import { apiFailed, readJson } from '../../../lib/commander/apiShape';
import { createFloorRefresh } from '../../../lib/commander/floorRefresh';
import { floorAttentionRows, floorFeeds } from '../../../lib/commander/floorAttention';

export default function FloorAttention({ staff, tier, handoff = false }) {
  const venue = staff?.venue_id;
  const role = staff?.role;
  const allowed = useMemo(() => floorFeeds.filter(feed => canRoleAccessRoute(role, feed.route) && canAccessRoute(tier, feed.route)), [role, tier]);
  const enabled = Boolean(venue && role && allowed.length);
  const scope = JSON.stringify([venue, staff?.id, role, tier, handoff]);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  const read = useCallback(async (signal) => {
    const items = await Promise.all(allowed.map(async feed => {
      try {
        const params = new URLSearchParams({ venue_id: venue });
        if (feed.key === 'moves') params.set('view', 'attention');
        if (feed.key === 'calls') {
          params.set('status', handoff ? 'pending,acknowledged,en_route' : 'pending');
          if (!handoff) params.set('priority', 'urgent');
          params.set('limit', '500');
        }
        const response = await commanderFetch('/api/commander/' + feed.endpoint + '?' + params, { signal });
        const json = await readJson(response);
        if (apiFailed(response, json)) throw new Error('Feed Unavailable');
        return { rows: floorAttentionRows(feed, json.data, handoff, Date.now()) };
      } catch { return { unavailable: feed.label }; }
    }));
    if (!signal.aborted) setResult({ scope, items });
  }, [scope, allowed, venue, handoff]);
  const refresh = useCallback(() => request.current?.refresh(), []);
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
  useCommanderSync(enabled ? venue : null, refresh, { entities: ['floor_calls', 'dealers', 'games', 'tables'], poll: true });
  if (!enabled) return null;
  const current = result?.scope === scope && result.items;
  const rows = current ? current.flatMap(item => item.rows || []).sort((a, b) => a.rank - b.rank || (a.since || 0) - (b.since || 0)) : [];
  const missing = current ? current.flatMap(item => item.unavailable || []) : [];
  const renderRow = row => <li key={row.href}><Link className="cmd-attention-row flex flex-wrap justify-between gap-2 py-3 text-sm" href={row.href}><strong>{row.label}</strong><span>{row.detail}</span></Link></li>;
  return <section className="sd-panel mb-4 p-4" aria-label={handoff ? 'Open Floor Work' : 'Needs Attention'}>
    <h3 className="font-bold">{handoff ? 'Open Floor Work' : 'Needs Attention'}</h3>
    {!current && <p role="status">Checking The Floor…</p>}
    {missing.length > 0 && <p role="status">{missing.join(', ')} Unavailable. <button type="button" className="underline p-2" onClick={refresh}>Retry</button></p>}
    {current && !missing.length && !rows.length && <p className="text-sm">No Outstanding {handoff ? 'floor work' : 'alerts'}.</p>}
    {rows.length > 0 && <ul>{rows.slice(0, 3).map(renderRow)}</ul>}
    {rows.length > 3 && <details><summary className="cursor-pointer py-3">Show {rows.length - 3} More</summary><ul>{rows.slice(3).map(renderRow)}</ul></details>}
  </section>;
}
