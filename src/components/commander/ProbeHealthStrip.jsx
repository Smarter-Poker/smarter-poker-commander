/**
 * Read-Only Automated Probe & Cron Health Strip (Phase-5 P5-05)
 * Mounted on `/commander/system-info` for managers/owners (`MANAGER_ROLES`).
 * Reads `GET /api/commander/admin/probe-health`.
 */
import { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray } from '../../lib/commander/apiShape';
import { SatinButton } from './shared/Satin';

const STATUS_STYLE = {
  ok: {
    label: 'Healthy',
    badgeClass: 'bg-[#0F2C1E] text-[#6EE7B7] border-[#1F5E3F]',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Failed',
    badgeClass: 'bg-[#36111A] text-[#FF8FA3] border-[#7A1D31]',
    Icon: AlertTriangle,
  },
  stale: {
    label: 'Stale',
    badgeClass: 'bg-[#10253F] text-[#93C5FD] border-[#2C5282]',
    Icon: Clock,
  },
  never_run: {
    label: 'No Record',
    badgeClass: 'bg-[#122031] text-[#BDD0E2] border-[#334E68]',
    Icon: Clock,
  },
};

function formatAge(ageMinutes) {
  if (ageMinutes === null || ageMinutes === undefined) return 'Never';
  if (ageMinutes < 1) return 'Just now';
  if (ageMinutes < 60) return `${ageMinutes}m ago`;
  const hrs = Math.floor(ageMinutes / 60);
  const mins = ageMinutes % 60;
  return mins > 0 ? `${hrs}h ${mins}m ago` : `${hrs}h ago`;
}

export default function ProbeHealthStrip() {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async ({ showRefresh = false, signal } = {}) => {
    if (showRefresh) setRefreshing(true);
    try {
      const res = await commanderFetch('/api/commander/admin/probe-health', signal ? { signal } : {});
      if (signal?.aborted) return;
      const json = await res.json().catch(() => null);
      if (apiFailed(res, json)) {
        setSummary(null);
        setLoadError(apiError(res, json, 'Automated Probe Health'));
        return;
      }
      setSummary(apiData(json));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setSummary(null);
      setLoadError('Could Not Load Automated Probe Health');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load({ showRefresh: false, signal: controller.signal });
    return () => controller.abort();
  }, [load]);

  const probes = asArray(summary?.probes);

  return (
    <section
      aria-label="Automated Probe and Cron Health"
      data-testid="probe-health-strip"
      className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <Activity className="w-5 h-5 text-[#60A5FA]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold text-[#F2F7FF]">Automated Probe &amp; Cron Health</h2>
            <p className="text-xs text-[#BDD0E2]">
              Read-only heartbeat from <code className="text-[#F2F7FF]">cron_execution_log</code> for all 9 Commander probes and scheduled jobs.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {summary && (
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#0F2236] border border-[#2A4560] text-[#F2F7FF]">
              {summary.healthy_count}/{summary.total} Healthy
              {summary.failed_count > 0 ? ` • ${summary.failed_count} Failed` : ''}
              {summary.stale_count > 0 ? ` • ${summary.stale_count} Stale` : ''}
            </span>
          )}
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => load({ showRefresh: true })}
            disabled={refreshing}
            aria-label="Refresh Automated Probe Health"
            className="min-w-[44px] min-h-[44px] px-3 flex items-center gap-1.5 text-xs"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </SatinButton>
        </div>
      </div>

      {loading ? (
        <div className="py-6 text-center text-sm text-[#BDD0E2]" data-probe-health-loading="1">
          Loading automated probe status…
        </div>
      ) : loadError ? (
        <div
          role="alert"
          data-probe-health-error="1"
          className="rounded-lg border border-[#7A1D31] bg-[#36111A] px-4 py-3 text-sm text-[#FF8FA3]"
        >
          {loadError}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {probes.map((probe) => {
            const style = STATUS_STYLE[probe.health] || STATUS_STYLE.never_run;
            const StatusIcon = style.Icon;
            return (
              <div
                key={probe.key}
                data-probe-key={probe.key}
                data-probe-health={probe.health}
                className="rounded-lg border border-[#2A4560] bg-[#0F2236] px-3 py-2.5 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#F2F7FF] truncate">{probe.label}</span>
                  <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${style.badgeClass}`}>
                    <StatusIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    {style.label}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                  <span>Last run: {formatAge(probe.age_minutes)}</span>
                  {typeof probe.duration_ms === 'number' && (
                    <span>{probe.duration_ms} ms</span>
                  )}
                </div>
                {probe.error && (
                  <p className="text-[11px] text-[#FF8FA3] truncate" title={probe.error}>
                    {probe.error}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
