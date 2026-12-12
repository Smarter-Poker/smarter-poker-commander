/**
 * Smart Table-Starter Demand Advisor & Wait-Time Forecaster Panel
 *
 * #SMARTERDESIGN interactive panel lazily loaded on Floor Map, Tables, and
 * Waitlist Desk views. Displays live Room Demand Summary pills, prioritized
 * table-starter recommendation cards with 1-tap links, and a Per-Game
 * Wait-Time Forecast table.
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Clock,
  Layers,
  Loader2,
  PlusCircle,
  RefreshCw,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { legibleText } from '../../../lib/commander/sdBlue';

const RECOMMENDATION_TITLES = {
  launch_new_table: 'Launch New Table',
  open_must_move_feeder: 'Open Must-Move Feeder',
  consolidate_short_handed: 'Consolidate Short-Handed',
  call_waitlist_burst: 'Call Waitlist Burst',
};

function resolvePriorityStyle(priority) {
  switch (priority) {
    case 'high':
      return {
        label: 'High Priority',
        border: '#2D53D3',
        badgeBg: '#0D192E',
        badgeBorder: '#2D53D3',
        badgeText: '#F2F7FF',
      };
    case 'medium':
      return {
        label: 'Medium Priority',
        border: '#2D53D3',
        badgeBg: '#0D192E',
        badgeBorder: '#2D53D3',
        badgeText: '#F2F7FF',
      };
    default:
      return {
        label: 'Low Priority',
        border: '#445E77',
        badgeBg: '#132A42',
        badgeBorder: '#445E77',
        badgeText: '#BDD0E2',
      };
  }
}

function buildOpenGameHref(rec) {
  const params = new URLSearchParams();
  if (rec?.game_type) params.set('game_type', String(rec.game_type));
  if (rec?.stakes) params.set('stakes', String(rec.stakes));
  if (rec?.recommended_table_number != null) {
    params.set('table', String(rec.recommended_table_number));
  }
  if (rec?.type === 'open_must_move_feeder') {
    params.set('must_move', '1');
  }
  const qs = params.toString();
  return qs ? `/commander/open-game?${qs}` : '/commander/open-game';
}

export default function TableDemandAdvisorPanel({
  venueId = null,
  compact = false,
  title = 'Smart Table-Starter & Wait-Time Advisor',
  onClose = null,
}) {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [advisor, setAdvisor] = useState(null);

  const fetchAdvisor = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({ venue_id: String(venueId) });
      const res = await commanderFetch(
        `/api/commander/tables/demand-advisor?${params.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Demand Advisor'));
        setAdvisor(null);
        return;
      }
      setAdvisor(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Unable To Load Demand Advisor');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchAdvisor(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchAdvisor]);

  useCommanderSync(
    venueId || null,
    () => fetchAdvisor(),
    { entities: ['tables', 'games', 'waitlist'] }
  );

  const summary = asObject(advisor?.summary);
  const recommendations = asArray(advisor?.recommendations);
  const demandByGame = asArray(advisor?.demand_by_game);

  const occupancyPct = asNumber(summary.overall_occupancy_pct, 0);
  const totalWaiting = asNumber(summary.total_waiting, 0);
  const idleTables = asNumber(summary.idle_tables, 0);
  const highPriorityCount = asNumber(summary.high_priority_count, 0);

  return (
    <section
      aria-label={title}
      style={{
        background: '#0A1829',
        border: '1px solid #445E77',
        borderRadius: 12,
        overflow: 'hidden',
        color: '#F2F7FF',
      }}
    >
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: compact ? '10px 14px' : '14px 16px',
          background: '#0D192E',
          borderBottom: '1px solid #445E77',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span
            style={{
              width: 34,
              height: 34,
              borderRadius: 8,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: '#132A42',
              border: '1px solid #2D53D3',
              color: '#F2F7FF',
              flexShrink: 0,
            }}
          >
            <TrendingUp size={16} aria-hidden="true" />
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#FFFFFF' }}>
                {title}
              </h3>
              {!loading && !errorMsg && highPriorityCount > 0 && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: '#132A42',
                    border: '1px solid #2D53D3',
                    color: '#F2F7FF',
                  }}
                >
                  {highPriorityCount} High-Priority Action{highPriorityCount === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
              {loading
                ? 'Analyzing Live Cash Tables And Waitlist Velocity...'
                : errorMsg
                  ? errorMsg
                  : `${recommendations.length} Recommended Floor Action${recommendations.length === 1 ? '' : 's'} Across ${demandByGame.length} Active Game${demandByGame.length === 1 ? '' : 's'}`}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => fetchAdvisor()}
            disabled={loading}
            aria-label="Refresh Demand Advisor"
            style={{
              minHeight: 36,
              padding: '6px 12px',
              borderRadius: 8,
              background: '#132A42',
              border: '1px solid #5A7590',
              color: '#F2F7FF',
              fontSize: 12,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: loading ? 'not-allowed' : 'pointer',
              opacity: loading ? 0.65 : 1,
            }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} color="#F2F7FF" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {typeof onClose === 'function' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Demand Advisor"
              style={{
                width: 36,
                height: 36,
                borderRadius: 8,
                background: '#132A42',
                border: '1px solid #445E77',
                color: '#BDD0E2',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div style={{ padding: compact ? 14 : 16, display: 'grid', gap: 14 }}>
        {loading ? (
          <div style={{ padding: '24px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: '#BDD0E2' }}>
            <Loader2 size={22} className="animate-spin" color="#F2F7FF" aria-hidden="true" />
            <span style={{ fontSize: 12, fontWeight: 600 }}>Forecasting Wait Times And Table Demand...</span>
          </div>
        ) : errorMsg ? (
          <div
            role="alert"
            style={{
              padding: 12,
              borderRadius: 8,
              background: '#2A0A0A',
              border: '1px solid #DC2626',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 600, color: '#FCA5A5' }}>
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => fetchAdvisor()}
              style={{
                minHeight: 34,
                padding: '0 12px',
                borderRadius: 8,
                background: '#132A42',
                border: '1px solid #5A7590',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {/* Room Demand Summary Pills */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 8,
              }}
            >
              {[
                {
                  key: 'occupancy',
                  label: 'Occupancy %',
                  value: `${occupancyPct}%`,
                  accent: occupancyPct >= 85 ? '#2D53D3' : '#2D53D3',
                  Icon: Activity,
                },
                {
                  key: 'waiting',
                  label: 'Waiting Players',
                  value: String(totalWaiting),
                  accent: totalWaiting >= 7 ? '#2D53D3' : '#2D53D3',
                  Icon: Users,
                },
                {
                  key: 'idle',
                  label: 'Idle Tables',
                  value: String(idleTables),
                  accent: idleTables > 0 ? '#2D53D3' : '#7F97B0',
                  Icon: Layers,
                },
                {
                  key: 'high_priority',
                  label: 'High-Priority Actions',
                  value: String(highPriorityCount),
                  accent: highPriorityCount > 0 ? '#2D53D3' : '#2D53D3',
                  Icon: TrendingUp,
                },
              ].map((pill) => {
                const { Icon } = pill;
                return (
                  <div
                    key={pill.key}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: '#040D18',
                      border: '1px solid #2A4560',
                      display: 'grid',
                      gap: 4,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>
                      <Icon size={13} color={legibleText(pill.accent)} aria-hidden="true" />
                      <span>{pill.label}</span>
                    </span>
                    <span style={{ fontSize: 20, fontWeight: 800, color: '#FFFFFF', lineHeight: 1.1 }}>
                      {pill.value}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Actionable Recommendation Cards */}
            <div style={{ display: 'grid', gap: 8 }}>
              <h4 style={{ margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#F2F7FF' }}>
                Actionable Floor Recommendations
              </h4>

              {recommendations.length === 0 ? (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: '#040D18',
                    border: '1px solid #2D53D3',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <Activity size={18} color="#F2F7FF" aria-hidden="true" />
                  <div>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#FFFFFF' }}>
                      Floor Capacity Is Balanced
                    </p>
                    <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
                      No Immediate Table Launches, Feeders, Or Consolidations Are Needed Right Now.
                    </p>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {recommendations.map((rec) => {
                    const pStyle = resolvePriorityStyle(rec.priority);
                    const recTitle = RECOMMENDATION_TITLES[rec.type] || rec.title || 'Floor Action';
                    const gameLabel = rec.game_label || `${rec.game_type || 'NLH'}${rec.stakes ? ` ${rec.stakes}` : ''}`;
                    const openGameHref = buildOpenGameHref(rec);
                    const showLaunchGame =
                      rec.type === 'launch_new_table' || rec.type === 'open_must_move_feeder';

                    return (
                      <article
                        key={rec.id || `${rec.type}-${rec.key}`}
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          background: '#040D18',
                          border: `1px solid ${pStyle.border}`,
                          display: 'grid',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 999,
                                background: pStyle.badgeBg,
                                border: `1px solid ${pStyle.badgeBorder}`,
                                color: legibleText(pStyle.badgeText),
                              }}
                            >
                              {pStyle.label}
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 999,
                                background: '#132A42',
                                color: '#F2F7FF',
                              }}
                            >
                              {gameLabel}
                            </span>
                            <strong style={{ fontSize: 13, color: '#FFFFFF' }}>{recTitle}</strong>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {rec.estimated_fill_minutes != null && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: '#0D192E',
                                  border: '1px solid #445E77',
                                  color: '#F2F7FF',
                                }}
                              >
                                <Clock size={11} aria-hidden="true" />
                                Est. Fill: {rec.estimated_fill_minutes} Min
                              </span>
                            )}
                            {rec.recommended_table_number != null ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: '#0D192E',
                                  border: '1px solid #2D53D3',
                                  color: '#F2F7FF',
                                }}
                              >
                                Table {rec.recommended_table_number}
                              </span>
                            ) : rec.type === 'launch_new_table' ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: '#2A0A0A',
                                  border: '1px solid #DC2626',
                                  color: '#FCA5A5',
                                }}
                              >
                                No Idle Table Available
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <p style={{ margin: 0, fontSize: 12, color: '#BDD0E2', lineHeight: 1.5 }}>
                          {rec.reason}
                        </p>

                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                          {showLaunchGame && (
                            <Link
                              href={openGameHref}
                              style={{
                                minHeight: 36,
                                padding: '6px 12px',
                                borderRadius: 8,
                                background: '#0C55C0',
                                border: '1px solid #2D53D3',
                                color: '#FFFFFF',
                                fontSize: 12,
                                fontWeight: 700,
                                textDecoration: 'none',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                              }}
                            >
                              <PlusCircle size={13} aria-hidden="true" />
                              <span>Launch Game</span>
                            </Link>
                          )}
                          <Link
                            href="/commander/waitlist/desk"
                            style={{
                              minHeight: 36,
                              padding: '6px 12px',
                              borderRadius: 8,
                              background: '#132A42',
                              border: '1px solid #5A7590',
                              color: '#F2F7FF',
                              fontSize: 12,
                              fontWeight: 700,
                              textDecoration: 'none',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <span>Open Waitlist</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </Link>
                          {rec.type === 'consolidate_short_handed' && (
                            <Link
                              href="/commander/tables"
                              style={{
                                minHeight: 36,
                                padding: '6px 12px',
                                borderRadius: 8,
                                background: '#0C55C0',
                                border: '1px solid #2D53D3',
                                color: '#FFFFFF',
                                fontSize: 12,
                                fontWeight: 700,
                                textDecoration: 'none',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                              }}
                            >
                              <span>Manage Tables</span>
                              <ArrowRight size={13} aria-hidden="true" />
                            </Link>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Per-Game Wait-Time Forecast Table */}
            <div style={{ display: 'grid', gap: 8 }}>
              <h4 style={{ margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#F2F7FF' }}>
                Per-Game Wait-Time Forecast
              </h4>
              {demandByGame.length === 0 ? (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: '#040D18',
                    border: '1px solid #2A4560',
                    fontSize: 12,
                    color: '#BDD0E2',
                  }}
                >
                  No Active Cash Games Or Waitlist Entries Yet.
                </div>
              ) : (
                <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: '#0D192E', color: '#F2F7FF', textAlign: 'left' }}>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Game</th>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Running Tables</th>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Seated / Seats</th>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Occupancy</th>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Waitlist</th>
                        <th style={{ padding: '8px 10px', fontWeight: 700 }}>Est. Wait</th>
                      </tr>
                    </thead>
                    <tbody>
                      {demandByGame.map((row) => {
                        const label = row.stakes ? `${row.game_type} ${row.stakes}` : row.game_type;
                        return (
                          <tr key={row.key} style={{ borderTop: '1px solid #2A4560' }}>
                            <td style={{ padding: '8px 10px', fontWeight: 700, color: '#FFFFFF' }}>{label}</td>
                            <td style={{ padding: '8px 10px', color: '#BDD0E2' }}>{row.running_tables}</td>
                            <td style={{ padding: '8px 10px', color: '#BDD0E2' }}>
                              {row.seated_players} / {row.total_seats}
                            </td>
                            <td style={{ padding: '8px 10px', fontWeight: 700, color: legibleText(row.occupancy_pct >= 85 ? '#F2F7FF' : '#F2F7FF') }}>
                              {row.occupancy_pct}%
                            </td>
                            <td style={{ padding: '8px 10px', fontWeight: 700, color: legibleText(row.waitlist_count >= 7 ? '#F2F7FF' : '#F2F7FF') }}>
                              {row.waitlist_count}
                            </td>
                            <td style={{ padding: '8px 10px', fontWeight: 700, color: legibleText(row.estimated_wait_minutes > 0 ? '#F2F7FF' : '#7F97B0') }}>
                              {row.estimated_wait_minutes > 0 ? `${row.estimated_wait_minutes} Min` : 'Immediate'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
