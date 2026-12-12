/**
 * Go-Live Readiness + Screens This Room Uses (System Info, managers).
 * Lazy-loaded. Reads /api/commander/readiness and /api/commander/usage.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, AlertTriangle, Circle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';

function screenLabel(path) {
  return String(path || '')
    .replace(/^\/commander\/?/, '')
    .replace(/\/\[(id|n)\]/g, '')
    .split('/')
    .filter(Boolean)
    .map((part) => part.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '))
    .join(' / ') || 'Home';
}

export function isReadinessReport(report) {
  return typeof report?.ready === 'boolean'
    && Array.isArray(report.blocking) && report.blocking.every(label => typeof label === 'string')
    && Array.isArray(report.items) && report.items.every(item => item
      && typeof item.key === 'string' && typeof item.label === 'string'
      && typeof item.detail === 'string' && (!item.href || typeof item.href === 'string'));
}

export default function GoLiveReadinessCard({ venueId }) {
  const [readiness, setReadiness] = useState(null);
  const [usage, setUsage] = useState(null);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    setReadiness(null);
    setUsage(null);
    setError('');
    setState('loading');
    (async () => {
      try {
        const [rRes, uRes] = await Promise.all([
          commanderFetch(`/api/commander/readiness?venue_id=${venueId}`),
          commanderFetch(`/api/commander/usage?venue_id=${venueId}&days=30`),
        ]);
        const rJson = await readJson(rRes);
        const uJson = await readJson(uRes);
        if (cancelled) return;
        if (rRes.status === 403) { setState('forbidden'); return; }
        if (apiFailed(rRes, rJson)) throw new Error(apiError(rRes, rJson, 'Readiness'));
        const report = apiData(rJson);
        if (!isReadinessReport(report)) throw new Error('Readiness Data Is Incomplete. Refresh To Try Again.');
        setReadiness(report);
        setUsage(apiFailed(uRes, uJson) ? null : apiData(uJson));
        setState('ready');
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could Not Load Readiness. Refresh To Try Again.');
          setState('error');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [venueId]);

  if (state === 'forbidden') return null;

  return (
    <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden" data-go-live-readiness="">
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">Go-Live Readiness</h2>
          <p className="text-xs text-[#9FB3C8]">Is This Room Set Up To Run A Real Night</p>
        </div>
        {readiness && (
          <span className={`px-3 py-1.5 rounded-full text-xs font-bold border ${readiness.ready ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]' : 'bg-[#1054AE]/10 border-[#1054AE]/50 text-[#F2F7FF]'}`}>
            {readiness.ready ? 'Ready To Go Live' : `${readiness.blocking.length} To Finish`}
          </span>
        )}
      </div>

      {state === 'loading' && <p className="p-4 text-sm text-[#9FB3C8]">Checking...</p>}
      {state === 'error' && <p role="alert" className="p-4 text-sm text-[#FCA5A5]">{error}</p>}

      {readiness && Array.isArray(readiness.items) && (
        <ul className="divide-y divide-[#445E77]/60">
          {readiness.items.map((item) => {
            const Icon = item.ok ? CheckCircle2 : item.required ? AlertTriangle : Circle;
            const tone = item.ok ? 'text-[#F2F7FF]' : item.required ? 'text-[#F2F7FF]' : 'text-[#7F97B0]';
            return (
              <li key={item.key} className="flex items-center gap-3 px-4 py-3">
                <Icon className={`w-5 h-5 shrink-0 ${tone}`} aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-white">
                    {item.label}
                    {!item.required && <span className="ml-2 text-[10px] font-bold uppercase tracking-wider text-[#7F97B0]">Optional</span>}
                  </p>
                  <p className="text-xs text-[#BDD0E2]">{item.detail}</p>
                </div>
                {!item.ok && item.href && (
                  <Link href={item.href} className="shrink-0 inline-flex items-center justify-center min-h-[44px] px-3 rounded-lg border border-[#445E77] text-xs font-bold text-white hover:bg-[#132A42]">
                    Set Up
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {usage && Array.isArray(usage.screens) && (
        <div className="p-4 border-t border-[#445E77]">
          <h3 className="text-sm font-bold text-white">Screens This Room Uses</h3>
          <p className="text-xs text-[#9FB3C8] mb-2">{`Last ${usage.days} Days, Counted Once Per Device Per Day`}</p>
          {usage.screens.length === 0 ? (
            <p className="text-xs text-[#BDD0E2]">No Activity Recorded Yet. Counting Started When This Card Was Added.</p>
          ) : (
            <ol className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
              {usage.screens.slice(0, 12).map((s) => (
                <li key={s.screen} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-white truncate">{screenLabel(s.screen)}</span>
                  <span className="text-[#9FB3C8] tabular-nums shrink-0">{s.opens}</span>
                </li>
              ))}
            </ol>
          )}
          {Array.isArray(usage.visits) && usage.visits.map((v) => (
            <p key={v.screen} className="mt-2 text-xs text-[#BDD0E2]" data-screen-visits={v.screen}>
              <span className="text-white">{screenLabel(v.screen)} Visits:</span>{' '}
              <span className="tabular-nums">{Number(v.visits) || 0}</span>
              {v.last_visit_at ? <span>{' · Last Visit '}{new Date(v.last_visit_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span> : null}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
