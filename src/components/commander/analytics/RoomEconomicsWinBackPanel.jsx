/**
 * Live Room Profitability & VIP Win-Back Campaign Panel
 *
 * #SMARTERDESIGN interactive panel lazily loaded on Analytics, Churn Prediction,
 * and Promotions pages via next/dynamic(..., { ssr: false }).
 * Two tabs:
 *   1. Live Room Economics: table-hour revenue, dealer cost ratio, hourly net
 *      margin, projected tonight net, and per-game profitability breakdown.
 *   2. VIP Win-Back Engine: inactive-days/comp-offer/budget controls, live
 *      recipient preview (PII-stripped), and 1-click audited campaign queue
 *      with an in-app confirmation drawer.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  DollarSign,
  Gift,
  Layers,
  Loader2,
  Percent,
  RefreshCw,
  Send,
  ShieldCheck,
  Sliders,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import {
  apiData,
  apiError,
  apiFailed,
  asArray,
  asNumber,
  asObject,
  readJson,
} from '../../../lib/commander/apiShape';

function formatCurrency(value, decimals = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '$0';
  const abs = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

function formatSegmentLabel(segment) {
  if (segment === 'at_risk_vips') return 'At-Risk VIP';
  if (segment === 'lapsed_regulars') return 'Lapsed Regular';
  return 'Eligible Member';
}

export default function RoomEconomicsWinBackPanel({
  venueId = null,
  defaultTab = 'economics',
  compact = false,
  title = 'Room Economics & VIP Win-Back',
  onClose = null,
  onCampaignQueued = null,
}) {
  const [activeTab, setActiveTab] = useState(defaultTab === 'winback' ? 'winback' : 'economics');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [payload, setPayload] = useState(null);

  // VIP Win-Back targeting controls
  const [inactiveDaysMin, setInactiveDaysMin] = useState(14);
  const [compOfferUsd, setCompOfferUsd] = useState(25);
  const [maxBudgetUsd, setMaxBudgetUsd] = useState(2500);

  // In-app confirmation drawer & queue status
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [queuing, setQueuing] = useState(false);
  const [queueError, setQueueError] = useState('');
  const [queuedNotice, setQueuedNotice] = useState(null);

  const fetchRoomEconomics = useCallback(
    async (signal) => {
      if (!venueId) return;
      setLoading(true);
      setErrorMsg('');
      try {
        const params = new URLSearchParams({
          venue_id: String(venueId),
          inactive_days_min: String(inactiveDaysMin),
          comp_offer_usd: String(compOfferUsd),
          max_budget_usd: String(maxBudgetUsd),
        });
        const res = await commanderFetch(
          `/api/commander/analytics/room-economics?${params.toString()}`,
          signal ? { signal } : {}
        );
        const json = await readJson(res);
        if (signal?.aborted) return;
        if (apiFailed(res, json)) {
          setErrorMsg(apiError(res, json, 'Room Economics'));
          setPayload(null);
          return;
        }
        setPayload(asObject(apiData(json)));
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setErrorMsg('Unable To Load Room Economics');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [venueId, inactiveDaysMin, compOfferUsd, maxBudgetUsd]
  );

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchRoomEconomics(controller.signal);
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [venueId, fetchRoomEconomics]);

  useCommanderSync(
    venueId || null,
    () => fetchRoomEconomics(),
    { entities: ['games', 'tables', 'members'] }
  );

  const handleQueueCampaign = async () => {
    if (!venueId || queuing) return;
    setQueuing(true);
    setQueueError('');
    try {
      const res = await commanderFetch('/api/commander/analytics/room-economics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'queue_win_back_campaign',
          comp_offer_usd: compOfferUsd,
          inactive_days_min: inactiveDaysMin,
          max_budget_usd: maxBudgetUsd,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setQueueError(apiError(res, json, 'VIP Win-Back Campaign'));
        return;
      }
      const result = asObject(apiData(json));
      const campaign = asObject(result.campaign);
      setConfirmOpen(false);
      setQueuedNotice({
        totalTargeted: asNumber(campaign.total_targeted, 0),
        estimatedBudgetUsd: asNumber(campaign.estimated_budget_usd, 0),
        compOfferUsd: asNumber(campaign.comp_offer_usd, compOfferUsd),
      });
      onCampaignQueued?.(campaign);
    } catch (_err) {
      setQueueError('Unable To Queue VIP Win-Back Campaign');
    } finally {
      setQueuing(false);
    }
  };

  const economics = asObject(payload?.economics);
  const breakdown = asArray(economics.breakdown);
  const winBack = asObject(payload?.win_back_preview);
  const recipients = asArray(winBack.recipients);

  const activeTables = asNumber(economics.active_tables, 0);
  const totalSeated = asNumber(economics.total_seated_players, 0);
  const activeDealersCount = asNumber(economics.active_dealers_count, 0);
  const revenuePerTableHour = asNumber(economics.revenue_per_table_hour_usd, 0);
  const revenuePerSeatHour = asNumber(economics.revenue_per_seat_hour_usd, 0);
  const dealerCostRatioPct = asNumber(economics.dealer_cost_ratio_pct, 0);
  const hourlyGross = asNumber(economics.hourly_gross_revenue_usd, 0);
  const hourlyLabor = asNumber(economics.hourly_labor_cost_usd, 0);
  const hourlyNetMargin = asNumber(economics.hourly_net_margin_usd, 0);
  const netMarginPct = asNumber(economics.net_margin_pct, 0);
  const projectedTonightGross = asNumber(economics.projected_tonight_gross_usd, 0);
  const projectedTonightNet = asNumber(economics.projected_tonight_net_usd, 0);
  const cashierBuyinVolume = asNumber(economics.cashier_buyin_volume_usd, 0);

  const totalTargeted = asNumber(winBack.total_targeted, 0);
  const atRiskVipCount = asNumber(winBack.at_risk_vip_count, 0);
  const lapsedRegularCount = asNumber(winBack.lapsed_regular_count, 0);
  const estimatedBudgetUsd = asNumber(winBack.estimated_budget_usd, 0);
  const messageTemplate =
    typeof winBack.message_template === 'string' && winBack.message_template
      ? winBack.message_template
      : `We Miss You At The Tables! Return Within 7 Days To Claim Your $${compOfferUsd} VIP Come-Back Comp Credit At The Desk.`;

  const isPositiveMargin = hourlyNetMargin >= 0;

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
          padding: compact ? '12px 14px' : '14px 18px',
          background: '#0D192E',
          borderBottom: '1px solid #445E77',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: '#132A42',
              border: '1px solid #2D53D3',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <BarChart3 size={18} color="#F2F7FF" />
          </div>
          <div style={{ minWidth: 0 }}>
            <h2
              style={{
                margin: 0,
                fontSize: 15,
                fontWeight: 700,
                color: '#FFFFFF',
                lineHeight: 1.25,
              }}
            >
              {title}
            </h2>
            <p style={{ margin: 0, fontSize: 12, color: '#BDD0E2' }}>
              Live Table-Hour Margin, Labor Cost Ratios, And Budget-Capped VIP Win-Back Targeting
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => fetchRoomEconomics()}
            disabled={loading}
            aria-label="Refresh Room Economics"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 12px',
              borderRadius: 8,
              background: '#132A42',
              border: '1px solid #445E77',
              color: '#F2F7FF',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              opacity: loading ? 0.6 : 1,
            }}
          >
            <RefreshCw size={14} color="#F2F7FF" className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Room Economics Panel"
              style={{
                width: 34,
                height: 34,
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
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Tab Strip */}
      <div
        role="tablist"
        aria-label="Room Economics And Win-Back Tabs"
        style={{
          display: 'flex',
          gap: 8,
          padding: '10px 18px',
          background: '#040D18',
          borderBottom: '1px solid #445E77',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'economics'}
          onClick={() => setActiveTab('economics')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderRadius: 8,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            background: activeTab === 'economics' ? '#0C55C0' : '#0A1829',
            color: activeTab === 'economics' ? '#FFFFFF' : '#BDD0E2',
            border: `1px solid ${activeTab === 'economics' ? '#2D53D3' : '#445E77'}`,
          }}
        >
          <TrendingUp size={15} />
          Live Room Economics
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'winback'}
          onClick={() => setActiveTab('winback')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderRadius: 8,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            background: activeTab === 'winback' ? '#0C55C0' : '#0A1829',
            color: activeTab === 'winback' ? '#FFFFFF' : '#BDD0E2',
            border: `1px solid ${activeTab === 'winback' ? '#2D53D3' : '#445E77'}`,
          }}
        >
          <Gift size={15} />
          VIP Win-Back Engine
          {totalTargeted > 0 && (
            <span
              style={{
                padding: '1px 7px',
                borderRadius: 12,
                fontSize: 11,
                fontWeight: 700,
                background: '#132A42',
                color: '#F2F7FF',
                border: '1px solid #2D53D3',
              }}
            >
              {totalTargeted}
            </span>
          )}
        </button>
      </div>

      {/* Body */}
      <div style={{ padding: compact ? 14 : 18 }}>
        {errorMsg && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 14px',
              marginBottom: 14,
              borderRadius: 8,
              background: '#2A0A0A',
              border: '1px solid #445E77',
              color: '#F2F7FF',
              fontSize: 13,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={16} color="#F2F7FF" />
              {errorMsg}
            </span>
            <button
              type="button"
              onClick={() => fetchRoomEconomics()}
              style={{
                padding: '5px 10px',
                borderRadius: 6,
                background: '#132A42',
                border: '1px solid #445E77',
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          </div>
        )}

        {loading && !payload ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: '36px 0',
              color: '#BDD0E2',
              fontSize: 13,
            }}
          >
            <Loader2 size={20} color="#F2F7FF" className="animate-spin" />
            <span>Loading Live Room Economics...</span>
          </div>
        ) : activeTab === 'economics' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* 4 Primary KPI Cards */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                gap: 12,
              }}
            >
              <div
                style={{
                  background: '#040D18',
                  border: '1px solid #445E77',
                  borderRadius: 10,
                  padding: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>
                    Revenue Per Table-Hour
                  </span>
                  <DollarSign size={16} color="#F2F7FF" />
                </div>
                <div style={{ fontSize: 22, fontWeight: 800, color: '#FFFFFF' }}>
                  {formatCurrency(revenuePerTableHour, 2)}
                </div>
                <div style={{ fontSize: 11, color: '#7F97B0', marginTop: 4 }}>
                  {activeTables} Active Tables · {totalSeated} Seated
                </div>
              </div>

              <div
                style={{
                  background: '#040D18',
                  border: '1px solid #445E77',
                  borderRadius: 10,
                  padding: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>
                    Dealer Cost Ratio
                  </span>
                  <Percent size={16} color="#F2F7FF" />
                </div>
                <div style={{ fontSize: 22, fontWeight: 800, color: '#FFFFFF' }}>
                  {dealerCostRatioPct.toFixed(1)}%
                </div>
                <div style={{ fontSize: 11, color: '#7F97B0', marginTop: 4 }}>
                  {formatCurrency(hourlyLabor, 0)}/Hr Labor · {activeDealersCount} Dealers
                </div>
              </div>

              <div
                style={{
                  background: '#040D18',
                  border: `1px solid ${isPositiveMargin ? '#2D53D3' : '#445E77'}`,
                  borderRadius: 10,
                  padding: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>
                    Hourly Net Margin
                  </span>
                  <TrendingUp size={16} color={isPositiveMargin ? '#F2F7FF' : '#F2F7FF'} />
                </div>
                <div
                  style={{
                    fontSize: 22,
                    fontWeight: 800,
                    color: isPositiveMargin ? '#F2F7FF' : '#F2F7FF',
                  }}
                >
                  {formatCurrency(hourlyNetMargin, 2)}
                </div>
                <div style={{ fontSize: 11, color: '#7F97B0', marginTop: 4 }}>
                  {netMarginPct.toFixed(1)}% Margin · {formatCurrency(hourlyGross, 0)}/Hr Gross
                </div>
              </div>

              <div
                style={{
                  background: '#040D18',
                  border: '1px solid #2D53D3',
                  borderRadius: 10,
                  padding: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>
                    Projected Tonight Net
                  </span>
                  <Clock size={16} color="#F2F7FF" />
                </div>
                <div style={{ fontSize: 22, fontWeight: 800, color: '#F2F7FF' }}>
                  {formatCurrency(projectedTonightNet, 0)}
                </div>
                <div style={{ fontSize: 11, color: '#7F97B0', marginTop: 4 }}>
                  {formatCurrency(projectedTonightGross, 0)} Projected Gross
                </div>
              </div>
            </div>

            {/* Secondary Telemetry Bar */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 12,
                padding: '10px 14px',
                borderRadius: 10,
                background: '#0D192E',
                border: '1px solid #445E77',
                fontSize: 12,
                color: '#BDD0E2',
              }}
            >
              <span>
                Revenue Per Seat-Hour:{' '}
                <strong style={{ color: '#FFFFFF' }}>{formatCurrency(revenuePerSeatHour, 2)}</strong>
              </span>
              <span>
                Cashier Buy-In Volume:{' '}
                <strong style={{ color: '#F2F7FF' }}>{formatCurrency(cashierBuyinVolume, 0)}</strong>
              </span>
              <span>
                Hours Elapsed:{' '}
                <strong style={{ color: '#FFFFFF' }}>{asNumber(economics.hours_elapsed, 0)}h</strong>
              </span>
              <span>
                Planned Remaining:{' '}
                <strong style={{ color: '#FFFFFF' }}>{asNumber(economics.planned_remaining_hours, 4)}h</strong>
              </span>
            </div>

            {/* Per-Game Profitability Breakdown Table */}
            <div
              style={{
                background: '#040D18',
                border: '1px solid #445E77',
                borderRadius: 10,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '11px 14px',
                  borderBottom: '1px solid #445E77',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <h3
                  style={{
                    margin: 0,
                    fontSize: 13,
                    fontWeight: 700,
                    color: '#FFFFFF',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Layers size={15} color="#F2F7FF" />
                  Per-Game Profitability Breakdown
                </h3>
                <span style={{ fontSize: 11, color: '#7F97B0' }}>
                  {breakdown.length} Active Game Groups
                </span>
              </div>

              {breakdown.length === 0 ? (
                <div style={{ padding: '24px 16px', textAlign: 'center', fontSize: 13, color: '#BDD0E2' }}>
                  No Active Cash Games Running Right Now
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #445E77', background: '#0D192E' }}>
                        <th style={{ textAlign: 'left', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Game Type
                        </th>
                        <th style={{ textAlign: 'left', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Stakes
                        </th>
                        <th style={{ textAlign: 'right', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Tables
                        </th>
                        <th style={{ textAlign: 'right', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Seated
                        </th>
                        <th style={{ textAlign: 'right', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Est. Hourly Revenue
                        </th>
                        <th style={{ textAlign: 'right', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Est. Dealer Cost
                        </th>
                        <th style={{ textAlign: 'right', padding: '9px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Est. Hourly Net
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.map((row) => (
                        <tr
                          key={`${row.game_type}-${row.stakes}`}
                          style={{ borderBottom: '1px solid #132A42' }}
                        >
                          <td style={{ padding: '10px 12px', fontWeight: 700, color: '#FFFFFF' }}>
                            {row.game_type}
                          </td>
                          <td style={{ padding: '10px 12px', color: '#F2F7FF', fontWeight: 600 }}>
                            {row.stakes}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#F2F7FF' }}>
                            {row.tables}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#F2F7FF' }}>
                            {row.seated_players}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#F2F7FF' }}>
                            {formatCurrency(row.est_hourly_revenue_usd, 2)}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#BDD0E2' }}>
                            {formatCurrency(row.est_hourly_dealer_cost_usd, 2)}
                          </td>
                          <td
                            style={{
                              padding: '10px 12px',
                              textAlign: 'right',
                              fontWeight: 700,
                              color: row.est_hourly_net_usd >= 0 ? '#F2F7FF' : '#F2F7FF',
                            }}
                          >
                            {formatCurrency(row.est_hourly_net_usd, 2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Tab 2: VIP Win-Back Engine */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {queuedNotice && (
              <div
                role="status"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: '#132A42',
                  border: '1px solid #2D53D3',
                  color: '#F2F7FF',
                  fontSize: 13,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <CheckCircle2 size={16} color="#F2F7FF" />
                  Campaign Queued For {queuedNotice.totalTargeted} Players ({formatCurrency(queuedNotice.compOfferUsd, 0)} Comp Each, {formatCurrency(queuedNotice.estimatedBudgetUsd, 0)} Budget)
                </span>
                <button
                  type="button"
                  onClick={() => setQueuedNotice(null)}
                  aria-label="Dismiss Notice"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#BDD0E2',
                    cursor: 'pointer',
                  }}
                >
                  <X size={15} />
                </button>
              </div>
            )}

            {/* Targeting Controls */}
            <div
              style={{
                background: '#040D18',
                border: '1px solid #445E77',
                borderRadius: 10,
                padding: 14,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  marginBottom: 12,
                  fontSize: 13,
                  fontWeight: 700,
                  color: '#FFFFFF',
                }}
              >
                <Sliders size={15} color="#F2F7FF" />
                Targeting Parameters
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 14,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#BDD0E2', marginBottom: 6 }}>
                    <label htmlFor="winback-inactive-days">Inactive Days Minimum</label>
                    <strong style={{ color: '#F2F7FF' }}>{inactiveDaysMin} Days</strong>
                  </div>
                  <input
                    id="winback-inactive-days"
                    type="range"
                    min={7}
                    max={90}
                    step={1}
                    value={inactiveDaysMin}
                    onChange={(e) => setInactiveDaysMin(Number(e.target.value) || 14)}
                    style={{ width: '100%', accentColor: '#2D53D3' }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#BDD0E2', marginBottom: 6 }}>
                    <label htmlFor="winback-comp-offer">Comp Offer Per Player</label>
                    <strong style={{ color: '#F2F7FF' }}>{formatCurrency(compOfferUsd, 0)}</strong>
                  </div>
                  <input
                    id="winback-comp-offer"
                    type="range"
                    min={10}
                    max={250}
                    step={5}
                    value={compOfferUsd}
                    onChange={(e) => setCompOfferUsd(Number(e.target.value) || 25)}
                    style={{ width: '100%', accentColor: '#2D53D3' }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#BDD0E2', marginBottom: 6 }}>
                    <label htmlFor="winback-max-budget">Maximum Budget Cap</label>
                    <strong style={{ color: '#F2F7FF' }}>{formatCurrency(maxBudgetUsd, 0)}</strong>
                  </div>
                  <input
                    id="winback-max-budget"
                    type="range"
                    min={250}
                    max={10000}
                    step={50}
                    value={maxBudgetUsd}
                    onChange={(e) => setMaxBudgetUsd(Number(e.target.value) || 2500)}
                    style={{ width: '100%', accentColor: '#2D53D3' }}
                  />
                </div>
              </div>
            </div>

            {/* Segment KPI Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 10,
              }}
            >
              {[
                { label: 'Total Targeted', value: String(totalTargeted), color: '#F2F7FF' },
                { label: 'At-Risk VIPs', value: String(atRiskVipCount), color: '#F2F7FF' },
                { label: 'Lapsed Regulars', value: String(lapsedRegularCount), color: '#F2F7FF' },
                { label: 'Estimated Budget', value: formatCurrency(estimatedBudgetUsd, 0), color: '#F2F7FF' },
              ].map((stat) => (
                <div
                  key={stat.label}
                  style={{
                    background: '#040D18',
                    border: '1px solid #445E77',
                    borderRadius: 10,
                    padding: 12,
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: 20, fontWeight: 800, color: stat.color }}>{stat.value}</div>
                  <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>{stat.label}</div>
                </div>
              ))}
            </div>

            {/* Message Preview */}
            <div
              style={{
                background: '#0D192E',
                border: '1px solid #445E77',
                borderRadius: 10,
                padding: 12,
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: '#F2F7FF', marginBottom: 4 }}>
                Campaign Message Preview
              </div>
              <p style={{ margin: 0, fontSize: 13, color: '#F2F7FF', lineHeight: 1.45 }}>
                {messageTemplate}
              </p>
            </div>

            {/* Targeted Recipient Preview Table (PII-Stripped) */}
            <div
              style={{
                background: '#040D18',
                border: '1px solid #445E77',
                borderRadius: 10,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '10px 14px',
                  borderBottom: '1px solid #445E77',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: '#FFFFFF',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Users size={15} color="#F2F7FF" />
                  Targeted Recipients Preview
                </span>
                <span style={{ fontSize: 11, color: '#7F97B0' }}>
                  Showing {Math.min(recipients.length, 20)} Of {recipients.length} Eligible Members
                </span>
              </div>

              {recipients.length === 0 ? (
                <div style={{ padding: '22px 16px', textAlign: 'center', fontSize: 13, color: '#BDD0E2' }}>
                  No Eligible Inactive Members Match Current Targeting Parameters
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #445E77', background: '#0D192E' }}>
                        <th style={{ textAlign: 'left', padding: '8px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Player
                        </th>
                        <th style={{ textAlign: 'left', padding: '8px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Segment
                        </th>
                        <th style={{ textAlign: 'right', padding: '8px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Days Inactive
                        </th>
                        <th style={{ textAlign: 'right', padding: '8px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Lifetime Hours
                        </th>
                        <th style={{ textAlign: 'right', padding: '8px 12px', color: '#BDD0E2', fontWeight: 600 }}>
                          Comp Offer
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {recipients.slice(0, 20).map((r) => (
                        <tr key={r.member_id} style={{ borderBottom: '1px solid #132A42' }}>
                          <td style={{ padding: '9px 12px', fontWeight: 600, color: '#FFFFFF' }}>
                            {r.display_name}
                          </td>
                          <td style={{ padding: '9px 12px' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '2px 8px',
                                borderRadius: 12,
                                fontSize: 11,
                                fontWeight: 700,
                                background: '#132A42',
                                color: r.segment === 'at_risk_vips' ? '#F2F7FF' : '#F2F7FF',
                                border: `1px solid ${r.segment === 'at_risk_vips' ? '#2D53D3' : '#445E77'}`,
                              }}
                            >
                              {formatSegmentLabel(r.segment)}
                            </span>
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', color: '#F2F7FF' }}>
                            {r.days_inactive}d
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', color: '#BDD0E2' }}>
                            {r.lifetime_hours}h
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700, color: '#F2F7FF' }}>
                            {formatCurrency(r.offer_usd, 0)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Action Bar + In-App Confirmation Drawer */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={totalTargeted === 0 || queuing}
                onClick={() => {
                  setQueueError('');
                  setConfirmOpen(true);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 18px',
                  borderRadius: 10,
                  background: totalTargeted === 0 ? '#132A42' : '#0C55C0',
                  border: `1px solid ${totalTargeted === 0 ? '#445E77' : '#2D53D3'}`,
                  color: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: totalTargeted === 0 ? 'not-allowed' : 'pointer',
                  opacity: totalTargeted === 0 ? 0.55 : 1,
                }}
              >
                <Send size={15} />
                Queue VIP Win-Back Campaign
              </button>
            </div>

            {confirmOpen && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Confirm VIP Win-Back Campaign"
                style={{
                  background: '#0D192E',
                  border: '2px solid #2D53D3',
                  borderRadius: 12,
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ShieldCheck size={18} color="#F2F7FF" />
                    <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#FFFFFF' }}>
                      Confirm Audited VIP Win-Back Campaign
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    disabled={queuing}
                    aria-label="Close Confirmation Drawer"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#BDD0E2',
                      cursor: 'pointer',
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <p style={{ margin: 0, fontSize: 13, color: '#BDD0E2', lineHeight: 1.45 }}>
                  Queue An Audited Win-Back Campaign For <strong style={{ color: '#FFFFFF' }}>{totalTargeted}</strong> Eligible
                  Members ({atRiskVipCount} At-Risk VIPs, {lapsedRegularCount} Lapsed Regulars) At{' '}
                  <strong style={{ color: '#F2F7FF' }}>{formatCurrency(compOfferUsd, 0)}</strong> Per Player For A Total
                  Estimated Budget Of <strong style={{ color: '#F2F7FF' }}>{formatCurrency(estimatedBudgetUsd, 0)}</strong>.
                </p>

                {queueError && (
                  <div
                    role="alert"
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: '#2A0A0A',
                      border: '1px solid #445E77',
                      color: '#F2F7FF',
                      fontSize: 12,
                    }}
                  >
                    {queueError}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    disabled={queuing}
                    style={{
                      padding: '8px 14px',
                      borderRadius: 8,
                      background: '#132A42',
                      border: '1px solid #445E77',
                      color: '#BDD0E2',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleQueueCampaign}
                    disabled={queuing}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '8px 16px',
                      borderRadius: 8,
                      background: '#0C55C0',
                      border: '1px solid #2D53D3',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      opacity: queuing ? 0.65 : 1,
                    }}
                  >
                    {queuing ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                    Confirm & Queue Campaign
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
