/**
 * Jackpot Solvency & Reserve Risk Forecasting Panel
 *
 * #SMARTERDESIGN reusable panel built with SatinPanel, SatinButton, and SatinChip.
 * Connects to GET /api/commander/promotions/solvency-forecast to surface:
 *  - Daily Drop Velocity
 *  - Projected Days To Seed Recovery
 *  - Double-Hit House Exposure (Primary BBJ hitting twice in 30 days)
 *  - 30-Day Promotional Net Margin & Comp Redemption Velocity
 *  - Pool-By-Pool Solvency Forecast Cards
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  TrendingUp,
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const STATUS_LABELS = {
  healthy: 'Healthy Reserves',
  watch: 'Reserve Watch',
  deficit: 'Net Deficit',
  critical: 'Critical Exposure',
};

function formatCentsUsd(cents, signed = false) {
  const val = (Number(cents) || 0) / 100;
  const abs = Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (signed && val > 0) return `+$${abs}`;
  if (val < 0) return `-$${abs}`;
  return `$${abs}`;
}

function formatMoney(v, signed = false) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (signed && n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return `$${abs}`;
}

export default function JackpotSolvencyForecastPanel({
  venueId = null,
  defaultDays = 30,
  title = 'Jackpot Solvency & Reserve Risk Forecast',
}) {
  const [days, setDays] = useState(defaultDays);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [forecast, setForecast] = useState(null);

  const loadForecast = useCallback(async (signal) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({ days: String(days) });
      if (venueId) params.set('venue_id', String(venueId));
      const res = await commanderFetch(
        `/api/commander/promotions/solvency-forecast?${params.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Jackpot Solvency Forecast'));
        setForecast(null);
        return;
      }
      setForecast(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Unable To Load Jackpot Solvency Forecast');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, days]);

  useEffect(() => {
    const controller = new AbortController();
    loadForecast(controller.signal);
    return () => controller.abort();
  }, [loadForecast]);

  const statusKey = String(forecast?.solvency_status || 'healthy').toLowerCase();
  const statusLabel = STATUS_LABELS[statusKey] || 'Healthy Reserves';
  const isRisky = statusKey === 'critical' || statusKey === 'deficit';
  const pools = useMemo(() => asArray(forecast?.pool_forecasts), [forecast]);
  const exposureCents = asNumber(forecast?.double_hit_house_exposure_cents, 0);
  const recoveryDays = forecast?.projected_days_to_seed_recovery;

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label={title}
      data-jackpot-solvency-panel="true"
      className="rounded-xl overflow-hidden text-[#F2F7FF]"
    >
      <div className="px-4 py-3.5 bg-[#0D192E] border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
              isRisky ? 'bg-[#2A0A0A] border-[#DC2626] text-[#FCA5A5]' : 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
            }`}
          >
            {isRisky ? (
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            ) : (
              <TrendingUp className="w-4 h-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[#FFFFFF] truncate">{title}</h3>
              {!loading && !errorMsg && (
                <span
                  className={`text-xs font-bold px-2 py-0.5 rounded-full border ${
                    isRisky
                      ? 'bg-[#2A0A0A] border-[#DC2626] text-[#FCA5A5]'
                      : 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
                  }`}
                >
                  {statusLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Drop Velocity, Seed Recovery Horizon, Double-Hit House Exposure, And Comp Burn
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1" role="group" aria-label="Forecast Window">
            {[7, 30, 90].map((d) => (
              <SatinChip
                key={d}
                selected={days === d}
                onClick={() => setDays(d)}
                className="min-h-[44px] px-2.5 py-1.5 text-xs font-semibold"
              >
                {d} Days
              </SatinChip>
            ))}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadForecast()}
            disabled={loading}
            aria-label="Refresh Solvency Forecast"
            className="min-h-[44px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </SatinButton>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {loading ? (
          <div className="py-8 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">Calculating Reserve Risk Forecast...</span>
          </div>
        ) : errorMsg ? (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A0A0A] border border-[#DC2626] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#FCA5A5]">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => loadForecast()}
              className="min-h-[44px] px-3 py-1.5 text-xs font-bold"
            >
              Retry
            </SatinButton>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <SatinPanel depth="inset" className="rounded-lg p-3.5">
                <p className="text-[11px] font-semibold text-[#9FB3C8]">Daily Drop Velocity</p>
                <p className="text-lg font-extrabold text-[#FFFFFF] mt-1">
                  {formatCentsUsd(forecast?.daily_drop_velocity_cents)}
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  Window Drops: {formatCentsUsd(forecast?.total_drops_window_cents ?? forecast?.total_drops_30d_cents)}
                </p>
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5">
                <p className="text-[11px] font-semibold text-[#9FB3C8]">Seed Recovery Projection</p>
                <p className="text-lg font-extrabold text-[#FFFFFF] mt-1">
                  {recoveryDays === null || recoveryDays === undefined
                    ? 'No Drop Velocity'
                    : recoveryDays === 0
                      ? 'Funded'
                      : `${recoveryDays} Days`}
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  Total Reserves: {formatCentsUsd(forecast?.total_reserves_cents)}
                </p>
              </SatinPanel>

              <SatinPanel
                depth="inset"
                className={`rounded-lg p-3.5 border ${
                  exposureCents > 0 ? 'border-[#DC2626] bg-[#2A0A0A]' : 'border-[#1054AE]'
                }`}
              >
                <p className="text-[11px] font-semibold text-[#9FB3C8]">Double-Hit House Exposure</p>
                <p className={`text-lg font-extrabold mt-1 ${exposureCents > 0 ? 'text-[#FCA5A5]' : 'text-[#FFFFFF]'}`}>
                  {formatCentsUsd(exposureCents)}
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  Backup Reserve: {formatCentsUsd(forecast?.backup_reserve_available_cents)}
                </p>
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5">
                <p className="text-[11px] font-semibold text-[#9FB3C8]">Promo Net Margin</p>
                <p
                  className={`text-lg font-extrabold mt-1 ${
                    asNumber(forecast?.promo_net_margin_30d, 0) < 0 ? 'text-[#FCA5A5]' : 'text-[#FFFFFF]'
                  }`}
                >
                  {formatMoney(forecast?.promo_net_margin_30d, true)}
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  Comp Redemption: {asNumber(forecast?.comp_redemption_rate_pct, 0).toFixed(1)}%
                </p>
              </SatinPanel>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <SatinPanel depth="inset" className="rounded-lg p-3 flex items-center justify-between gap-2">
                <span className="text-xs text-[#9FB3C8]">Comps Awarded</span>
                <span className="text-xs font-bold text-[#F2F7FF]">{formatMoney(forecast?.comps_awarded_30d)}</span>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-3 flex items-center justify-between gap-2">
                <span className="text-xs text-[#9FB3C8]">Comps Redeemed</span>
                <span className="text-xs font-bold text-[#F2F7FF]">{formatMoney(forecast?.comps_redeemed_30d)}</span>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-3 flex items-center justify-between gap-2">
                <span className="text-xs text-[#9FB3C8]">Total Promo Payouts</span>
                <span className="text-xs font-bold text-[#F2F7FF]">
                  {formatCentsUsd(forecast?.total_payouts_window_cents ?? forecast?.total_payouts_30d_cents)}
                </span>
              </SatinPanel>
            </div>

            {pools.length === 0 ? (
              <SatinPanel depth="inset" className="rounded-lg p-4 flex items-center gap-3">
                <ShieldCheck className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                <div>
                  <p className="text-sm font-bold text-[#FFFFFF]">No Active Jackpot Pools Configured</p>
                  <p className="text-xs text-[#BDD0E2] mt-0.5">
                    Add A Progressive Jackpot Or Record Reserve Drops To Activate Pool Forecasts.
                  </p>
                </div>
              </SatinPanel>
            ) : (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">Pool Reserve Forecasts</h4>
                {pools.map((pool) => {
                  const poolCritical = pool.risk_status === 'critical';
                  return (
                    <SatinPanel
                      key={pool.pool_key}
                      depth="row"
                      className="rounded-lg p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-[#FFFFFF]">{pool.pool_name}</span>
                          <span
                            className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                              poolCritical
                                ? 'bg-[#2A0A0A] text-[#FCA5A5] border border-[#DC2626]'
                                : 'bg-[#132A42] text-[#F2F7FF]'
                            }`}
                          >
                            {poolCritical ? 'Critical' : pool.risk_status === 'watch' ? 'Watch' : 'Healthy'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#BDD0E2] mt-0.5">
                          <span>{`Drops: ${formatCentsUsd(pool.drops_30d_cents)}`}</span>
                          <span>{`Daily Velocity: ${formatCentsUsd(pool.daily_drop_velocity_cents)}`}</span>
                          <span>
                            {pool.projected_days_to_seed_recovery === null
                              ? 'Seed Recovery: No Drop Velocity'
                              : pool.projected_days_to_seed_recovery === 0
                                ? 'Seed Recovery: Funded'
                                : `Seed Recovery: ${pool.projected_days_to_seed_recovery} Days`}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-extrabold text-[#FFFFFF]">{formatCentsUsd(pool.current_balance_cents)}</p>
                        <p className="text-[11px] text-[#9FB3C8]">
                          Seed: {formatCentsUsd(pool.seed_amount_cents)}
                        </p>
                      </div>
                    </SatinPanel>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </SatinPanel>
  );
}
