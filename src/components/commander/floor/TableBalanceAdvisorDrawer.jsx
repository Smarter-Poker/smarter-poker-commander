/**
 * Cash Must-Move & Tournament Table Balance Advisor Drawer
 * Lazy-loaded inside /commander/floor, /commander/must-move, and /commander/td/[tournamentId]/tables via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Scale, ArrowRight, RefreshCw, CheckCircle2, X, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

export default function TableBalanceAdvisorDrawer({
  venueId,
  mode = 'cash',
  tournamentId = null,
  onClose,
} = {}) {
  const normalizedMode = String(mode || 'cash').trim().toLowerCase() === 'tournament' ? 'tournament' : 'cash';
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadPlan = useCallback(async (signal) => {
    if (normalizedMode === 'tournament' && !tournamentId) {
      setPlan(null);
      setError('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const qs = normalizedMode === 'tournament'
        ? `?mode=tournament&tournament_id=${encodeURIComponent(String(tournamentId))}${venueId ? `&venue_id=${encodeURIComponent(String(venueId))}` : ''}`
        : (venueId ? `?mode=cash&venue_id=${encodeURIComponent(String(venueId))}` : '?mode=cash');
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/tables/balance-advisor${qs}`, fetchOpts);
      const json = await res.json().catch(() => ({}));
      if (signal?.aborted) return;
      if (res.ok && json?.success) {
        setPlan(apiData(json));
      } else {
        setError(json?.error?.message || 'Could Not Load Balance Recommendations');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Connection Error Loading Balance Advisor');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [normalizedMode, tournamentId, venueId]);

  useEffect(() => {
    const controller = new AbortController();
    loadPlan(controller.signal);
    return () => controller.abort();
  }, [loadPlan]);

  const recommendations = asArray(plan?.recommendations);
  const summaries = asArray(plan?.table_summaries);
  const headingText = normalizedMode === 'tournament'
    ? 'Tournament Table Balance & Break Advisor'
    : 'Table Balance & Must-Move Advisor';
  const subtitleText = normalizedMode === 'tournament'
    ? 'TDA Seat-Spread & Table-Break Move Recommendations'
    : 'Live Cash Floor Seat Spread & Feeder-To-Main Move Recommendations';

  return (
    <section
      data-testid="table-balance-advisor-drawer"
      data-mode={normalizedMode}
      style={{
        background: '#0A1829',
        border: '1px solid #2A4560',
        borderRadius: 14,
        padding: 14,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Scale size={18} color="#F2F7FF" />
          <div>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
              {headingText}
            </h3>
            <p style={{ margin: 0, fontSize: 11, color: '#9FB3C8' }}>
              {subtitleText}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            data-testid="table-balance-advisor-refresh"
            onClick={() => loadPlan()}
            disabled={loading || (normalizedMode === 'tournament' && !tournamentId)}
            style={{
              minHeight: 44,
              padding: '0 12px',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Refresh
          </SatinButton>
          {onClose && (
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={onClose}
              aria-label="Close Balance Advisor"
              style={{
                minHeight: 44,
                minWidth: 44,
                padding: '0 12px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={14} />
            </SatinButton>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: '#2A0A0A', color: '#EF4444', fontSize: 12, marginBottom: 10 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ fontSize: 12, color: '#9FB3C8', padding: '8px 0' }}>Evaluating Floor Table Balance...</div>
      ) : recommendations.length === 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, background: '#040D18', border: '1px solid #2A4560' }}>
          <CheckCircle2 size={16} color="#F2F7FF" />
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
                border: '1px solid #1054AE',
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
                  <ArrowRight size={14} color="#F2F7FF" />
                  <span style={{ color: '#F2F7FF' }}>Table {rec.to_table} Seat {rec.to_seat}</span>
                </div>
                <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                  {rec.player_name} · {rec.reason}
                </div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#F2F7FF', background: '#132A42', padding: '4px 8px', borderRadius: 999 }}>
                {rec.type === 'cash_must_move' ? 'Must-Move' : rec.type === 'tournament_balance' ? 'TDA Balance' : 'Balance'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
