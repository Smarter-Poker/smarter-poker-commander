/**
 * Cash Must-Move & Tournament Table Balance Advisor Drawer
 * Lazy-loaded inside /commander/floor via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Scale, ArrowRight, RefreshCw, CheckCircle2, X, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';

export default function TableBalanceAdvisorDrawer({ venueId, onClose } = {}) {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadPlan = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = venueId ? `?mode=cash&venue_id=${encodeURIComponent(venueId)}` : '?mode=cash';
      const res = await commanderFetch(`/api/commander/tables/balance-advisor${qs}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setPlan(apiData(json));
      } else {
        setError(json?.error?.message || 'Could Not Load Balance Recommendations');
      }
    } catch {
      setError('Connection Error Loading Balance Advisor');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadPlan();
  }, [loadPlan]);

  const recommendations = asArray(plan?.recommendations);
  const summaries = asArray(plan?.table_summaries);

  return (
    <section
      style={{
        background: '#0A1829',
        border: '1px solid #2A4560',
        borderRadius: 14,
        padding: 14,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Scale size={18} color="#86DAFF" />
          <div>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
              Table Balance &amp; Must-Move Advisor
            </h3>
            <p style={{ margin: 0, fontSize: 11, color: '#9FB3C8' }}>
              Live Cash Floor Seat Spread &amp; Feeder-To-Main Move Recommendations
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            onClick={loadPlan}
            disabled={loading}
            style={{
              background: '#132A42',
              border: '1px solid #2A4560',
              borderRadius: 8,
              color: '#86DAFF',
              padding: '6px 10px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            {loading ? <Loader2 size={13} /> : <RefreshCw size={13} />} Refresh
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Balance Advisor"
              style={{
                background: '#132A42',
                border: '1px solid #2A4560',
                borderRadius: 8,
                color: '#BDD0E2',
                padding: 6,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div style={{ padding: '8px 10px', borderRadius: 8, background: '#2A0A0A', color: '#EF4444', fontSize: 12, marginBottom: 10 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ fontSize: 12, color: '#9FB3C8', padding: '8px 0' }}>Evaluating Floor Table Balance...</div>
      ) : recommendations.length === 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, background: '#040D18', border: '1px solid #2A4560' }}>
          <CheckCircle2 size={16} color="#5AA9FF" />
          <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
            All Active Tables Are Balanced ({summaries.length} Running)
          </span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {recommendations.map((rec) => (
            <div
              key={`${rec.step}-${rec.from_table}-${rec.to_table}-${rec.to_seat}`}
              style={{
                background: '#040D18',
                border: '1px solid #1981EC',
                borderRadius: 10,
                padding: '10px 12px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>Table {rec.from_table}{rec.from_seat ? ` Seat ${rec.from_seat}` : ''}</span>
                  <ArrowRight size={14} color="#22D3EE" />
                  <span style={{ color: '#86DAFF' }}>Table {rec.to_table} Seat {rec.to_seat}</span>
                </div>
                <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                  {rec.player_name} · {rec.reason}
                </div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#22D3EE', background: '#132A42', padding: '4px 8px', borderRadius: 999 }}>
                {rec.type === 'cash_must_move' ? 'Must-Move' : 'Balance'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
