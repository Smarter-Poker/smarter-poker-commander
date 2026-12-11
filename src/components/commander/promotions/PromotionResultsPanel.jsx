/**
 * Promotion Results on the Analytics tab (2026-12-11, lane 3): hours played
 * and the average waitlist during each time-windowed promotion against the
 * same weekday and hours without it (GET /api/commander/promotions/results).
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { resultSentence } from '../../../lib/commander/promotionResults';

const BASELINE_LABEL = {
  same_weekday: 'Compared With The Same Weekday And Hours Without It',
  other_days: 'Compared With The Same Hours On Days It Does Not Run',
};

export default function PromotionResultsPanel({ venueId, canRead = true }) {
  const [weeks, setWeeks] = useState(4);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!venueId || !canRead) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/promotions/results?venue_id=${encodeURIComponent(venueId)}&weeks=${weeks}`);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const e = json?.error;
        setError(typeof e === 'string' ? e : e?.message || `Could Not Load Promotion Results (${res.status})`);
        return;
      }
      setData(json.data);
      setError(null);
    } catch (err) {
      setError(err?.message || 'Could Not Load Promotion Results');
    } finally {
      setLoading(false);
    }
  }, [venueId, weeks, canRead]);

  useEffect(() => { load(); }, [load]);

  const sources = data?.sources || {};
  const missing = [
    sources.seat_sessions?.missing && 'Seat Sessions',
    sources.waitlist_history?.missing && 'Waitlist History',
  ].filter(Boolean);

  return (
    <section
      aria-label="Promotion Results"
      data-testid="promotion-results"
      style={{ background: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', border: '1px solid var(--sd-line)', borderRadius: 12, padding: 14, marginBottom: 18, color: 'var(--sd-text)' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Promotion Results</h2>
        <label style={{ fontSize: 12, color: 'var(--sd-silver)', display: 'flex', alignItems: 'center', gap: 6 }}>
          Last
          <select aria-label="Weeks" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} disabled={!canRead} style={{ minHeight: 44, padding: '4px 8px', borderRadius: 8, background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77' }}>
            {[2, 4, 6, 8].map((w) => <option key={w} value={w}>{`${w} Weeks`}</option>)}
          </select>
        </label>
      </div>
      {!canRead && <p style={{ margin: 0, fontSize: 13, color: 'var(--sd-silver)' }}>An Owner Or Manager Reads Promotion Results</p>}
      {loading && !data && <p style={{ margin: 0, fontSize: 13, color: 'var(--sd-silver)', display: 'flex', gap: 6, alignItems: 'center' }}><Loader2 size={14} className="animate-spin" aria-hidden="true" /> Loading</p>}
      {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: '#FCA5A5', display: 'flex', gap: 6, alignItems: 'center' }}><AlertCircle size={14} aria-hidden="true" /> {error}</p>}
      {data && (data.results || []).length === 0 && (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--sd-silver)' }}>No Promotion Has Hours Or Weekdays To Compare</p>
      )}
      {data && (data.results || []).length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {data.results.map((r) => (
            <li key={r.id} style={{ boxShadow: 'var(--sd-row-depth)', background: '#0A182999', borderRadius: 10, padding: '10px 12px' }}>
              <div style={{ fontWeight: 700 }}>{r.name}</div>
              {!r.baseline ? (
                <div style={{ fontSize: 13, color: 'var(--sd-silver)' }}>No Comparable Hours Without It In The Last {data.weeks} Weeks</div>
              ) : (
                <>
                  <div style={{ fontSize: 15, marginTop: 4 }} data-testid="result-hours">{resultSentence('Hours Played', r.hours_change_pct, r.name)}</div>
                  <div style={{ fontSize: 15 }} data-testid="result-waitlist">{resultSentence('Average Waitlist', r.waitlist_change_pct, r.name)}</div>
                  <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--sd-silver)', marginTop: 4 }}>
                    {`With: ${r.with?.hours_played ?? 0} Hours, ${r.with?.avg_waitlist ?? 0} Waiting (${r.with?.windows ?? 0} Windows). Without: ${r.without?.hours_played ?? 0} Hours, ${r.without?.avg_waitlist ?? 0} Waiting (${r.without?.windows ?? 0} Windows).`}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>{BASELINE_LABEL[r.baseline]}</div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && (
        <p style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--sd-silver)' }}>
          {`Hours Played Comes From Seat Time (${sources.seat_sessions?.rows ?? 0} Sessions). The Waitlist Comes From Waitlist History And The Live List. Past On And Off Changes Are Not Recorded, So A Window Counts As Running Whenever The Promotion Was Set To Run.`}
          {missing.length > 0 ? ` Not Available Here: ${missing.join(', ')}.` : ''}
          {sources.seat_sessions?.capped || sources.waitlist_history?.capped ? ' Only The First 20,000 Rows Were Read.' : ''}
        </p>
      )}
    </section>
  );
}
