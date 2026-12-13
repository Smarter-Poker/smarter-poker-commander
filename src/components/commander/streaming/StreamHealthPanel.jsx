/**
 * Broadcast Stream Health & Honest Telemetry Panel
 *
 * Calls GET /api/commander/streaming/health?venue_id=... to validate configured
 * public watch URLs via YouTube Data API v3, Twitch Helix API, or public
 * YouTube oEmbed / safe HTTPS reachability checks.
 * Honestly reports telemetry_mode ('api' | 'oembed' | 'manual') and never
 * fabricates audience counts when platform API credentials are not configured.
 */
import { useState, useEffect, useCallback } from 'react';
import { Activity, RefreshCw, CheckCircle2, AlertTriangle, Radio, Loader2 } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

const MODE_LABELS = {
  api: 'Live Platform API',
  oembed: 'Public oEmbed Verification',
  manual: 'Manual Status Tracking',
};

export default function StreamHealthPanel({ venueId, streamsVersion = 0 }) {
  const [loading, setLoading] = useState(Boolean(venueId));
  const [health, setHealth] = useState(null);
  const [error, setError] = useState('');

  const fetchHealth = useCallback(async (signal = null) => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const res = await commanderFetch(
        `/api/commander/streaming/health?venue_id=${encodeURIComponent(venueId)}`,
        safeSignal ? { signal: safeSignal } : {}
      );
      const json = await readJson(res);
      if (safeSignal?.aborted) return;
      if (!res.ok || json?.success !== true) {
        setError('Could Not Check Broadcast Telemetry Right Now.');
        return;
      }
      setHealth(apiData(json));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Could Not Check Broadcast Telemetry Right Now.');
      }
    } finally {
      if (!(signal instanceof AbortSignal && signal.aborted)) {
        setLoading(false);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchHealth(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, streamsVersion, fetchHealth]);

  const items = asArray(health?.streams);
  const modeKey = health?.telemetry_mode || 'manual';
  const modeLabel = loading && !health ? 'Checking...' : (MODE_LABELS[modeKey] || MODE_LABELS.manual);

  return (
    <SatinPanel as="section" depth="raised" id="stream-health" className="scroll-mt-24 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Activity className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            Broadcast Telemetry &amp; Stream Health
          </h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">
            Verifies Public Watch URLs And Reports Live Audience Counts Only When Platform API Keys Are Configured.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-telemetry-mode={modeKey}
            className="px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
          >
            <Radio className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Mode: {modeLabel}
          </span>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading || !venueId}
            onClick={() => fetchHealth()}
            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
            Check Health
          </SatinButton>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs font-semibold text-[#EF4444]">
          {error}
        </p>
      )}

      {!error && items.length === 0 && !loading && (
        <p className="text-xs text-[#BDD0E2]">
          Add A Public Watch URL In Any Feature Table Settings To Verify Reachability And Broadcast Telemetry.
        </p>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {items.map((item) => {
            const isReachable = item.reachable === true;
            const isFailed = item.reachable === false;
            const hasApiAudience = item.telemetry_mode === 'api' && typeof item.concurrent_viewers === 'number';
            return (
              <SatinPanel key={item.table_id || item.table_number} depth="inset" className="p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">
                    Table {item.table_number ?? 'Feature'}
                  </span>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#2A4560] text-[#F2F7FF] uppercase">
                    {MODE_LABELS[item.telemetry_mode] || 'Manual'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {isReachable && (
                    <span className="inline-flex items-center gap-1 font-semibold text-[#F2F7FF]">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      URL Verified
                    </span>
                  )}
                  {isFailed && (
                    <span className="inline-flex items-center gap-1 font-semibold text-[#EF4444]">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      URL Unreachable
                    </span>
                  )}
                  {hasApiAudience && (
                    <span className="font-mono font-bold text-[#F2F7FF]">
                      {item.concurrent_viewers.toLocaleString()} Watching Live
                    </span>
                  )}
                  {item.oembed_title && (
                    <span className="text-[#BDD0E2] truncate max-w-full">
                      {item.oembed_title}
                    </span>
                  )}
                </div>
                {item.note && (
                  <p className="text-[11px] text-[#93A9C0]">{item.note}</p>
                )}
              </SatinPanel>
            );
          })}
        </div>
      )}
    </SatinPanel>
  );
}
