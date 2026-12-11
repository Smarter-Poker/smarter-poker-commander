/**
 * Close Day: one checklist of everything still open (2026-12-11).
 *
 * Reads GET /api/commander/floor/closeout-checklist. Blocking items are the
 * ones the close-day route refuses (open tables, running time sessions, the
 * waitlist); the rest are shown with the action that clears them and never
 * stop the close. Every item and entry links to the page that clears it.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, XCircle, Info, Loader2, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

export default function CloseoutChecklist({ venueId, refreshKey = 0, onBlockingChange }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/floor/closeout-checklist?venue_id=${encodeURIComponent(venueId)}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'The Close Day Checklist'));
        if (onBlockingChange) onBlockingChange(null);
        return;
      }
      const data = apiData(json);
      setItems(asArray(data.items));
      setError('');
      if (onBlockingChange) onBlockingChange(asNumber(data.blocking_count, 0));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load The Close Day Checklist');
      if (onBlockingChange) onBlockingChange(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, onBlockingChange]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  const open = items.filter((i) => i.open);
  const blocking = open.filter((i) => i.blocking);

  return (
    <section className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3" aria-labelledby="closeout-checklist-title" data-closeout-checklist>
      <div className="flex items-center justify-between gap-3">
        <h2 id="closeout-checklist-title" className="text-base font-bold text-white">Still Open Before Close</h2>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          className="min-h-11 px-3 rounded-lg border border-[#445E77] text-[#86DAFF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
          Recheck
        </button>
      </div>

      {error && (
        <p role="alert" className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-semibold">
          {error}. The Close Is Still Checked When You Confirm.
        </p>
      )}

      {!error && !loading && (
        <p className={`text-sm font-semibold ${blocking.length > 0 ? 'text-[#EF4444]' : 'text-[#5AA9FF]'}`} role="status">
          {blocking.length > 0
            ? `${blocking.length} Required ${blocking.length === 1 ? 'Item Stops' : 'Items Stop'} The Close`
            : open.length > 0 ? 'Nothing Stops The Close. Review The Open Items Below.' : 'Everything Is Clear'}
        </p>
      )}

      <ul className="space-y-2">
        {items.map((item) => {
          const tone = !item.open ? 'ok' : item.blocking ? 'block' : 'info';
          const Icon = tone === 'ok' ? CheckCircle2 : tone === 'block' ? XCircle : Info;
          const box = tone === 'ok'
            ? 'bg-[#0A1829] border-[#445E77]'
            : tone === 'block' ? 'bg-[#EF4444]/10 border-[#EF4444]/35' : 'bg-[#22D3EE]/10 border-[#22D3EE]/35';
          const color = tone === 'ok' ? 'text-[#5AA9FF]' : tone === 'block' ? 'text-[#EF4444]' : 'text-[#22D3EE]';
          return (
            <li key={item.key} className={`px-4 py-3 rounded-xl border ${box}`} data-checklist-item={item.key} data-blocking={item.blocking ? 'true' : 'false'}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Icon className={`w-5 h-5 flex-shrink-0 ${color}`} aria-hidden="true" />
                  <div className="min-w-0">
                    <p className={`text-sm font-semibold ${tone === 'ok' ? 'text-white' : color}`}>
                      {item.label}{item.open && !item.unavailable ? ` (${item.count})` : ''}
                      <span className="ml-2 text-[11px] font-semibold text-[#9FB3C8]">{item.blocking ? 'Required' : 'For Review'}</span>
                    </p>
                    <p className="text-xs text-[#BDD0E2]">{item.unavailable ? 'Could Not Check This Item. Open It To Review.' : item.detail}</p>
                  </div>
                </div>
                {item.open && item.action?.href && (
                  <Link href={item.action.href} className="min-h-11 inline-flex items-center px-3 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold flex-shrink-0 hover:bg-[#0A4AA8]">
                    {item.action.label}
                  </Link>
                )}
              </div>
              {item.open && asArray(item.entries).length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 pl-8">
                  {asArray(item.entries).map((entry, i) => (
                    <Link key={`${item.key}-${i}`} href={entry.href} className="min-h-11 inline-flex items-center px-3 rounded-lg border border-[#445E77] text-[#86DAFF] text-xs font-semibold">
                      {entry.label}
                    </Link>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
