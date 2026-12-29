/**
 * Public Read-Only Club Commander Status Page (Phase 7 - P7-15)
 * /commander/status
 *
 * Queries GET /api/health without requiring staff login.
 * Registered in PUBLIC_SCREEN_ROUTES in pages/_app.js so it displays the
 * branding-only public header and passes tests/integrity/global-header.test.mjs.
 * #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback } from 'react';
import SEOHead from '../../src/components/seo/SEOHead';
import { Activity, CheckCircle2, CircleAlert, RefreshCw } from 'lucide-react';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { readJson } from '../../src/lib/commander/apiShape';

export default function CommanderStatusPage() {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadHealth = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/health', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || !json) {
        setError('Status Endpoint Returned An Unexpected Response');
        setHealth(null);
      } else {
        setHealth(json);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Reach Club Commander Status Service');
      setHealth(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadHealth(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHealth]);

  const isOperational = health?.status === 'ok';
  const authReady = health?.auth?.ready === true;

  return (
    <>
      <SEOHead
        title="Club Commander System Status"
        description="Live Operational Status For Club Commander Poker Room Services."
        noindex={true}
      />
      <main
        data-testid="commander-public-status-page"
        className="min-h-screen bg-[#040D18] text-[#F2F7FF] px-4 py-8 font-sans"
      >
        <div className="max-w-3xl mx-auto space-y-5">
          <header className="rounded-xl border border-[#445E77] bg-[#0A1829] p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Activity className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
              <div>
                <h1 className="text-xl font-bold text-[#F2F7FF]">Club Commander System Status</h1>
                <p className="text-xs text-[#BDD0E2]">
                  Public Read-Only Service Health Monitor
                </p>
              </div>
            </div>

            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={loading}
              data-testid="status-refresh-btn"
              onClick={() => loadHealth()}
              className="min-h-[44px] px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{loading ? 'Refreshing...' : 'Refresh Status'}</span>
            </SatinButton>
          </header>

          {error && (
            <div
              role="alert"
              data-testid="status-error-banner"
              className="rounded-xl border border-[#EF4444] bg-[#0A1829] p-4 text-sm text-[#F2F7FF]"
            >
              {error}
            </div>
          )}

          <section
            data-testid="status-summary-card"
            className="rounded-xl border border-[#445E77] bg-[#0A1829] p-5 space-y-4"
          >
            <div className="flex items-center gap-3">
              {isOperational ? (
                <CheckCircle2 className="w-6 h-6 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              ) : (
                <CircleAlert className="w-6 h-6 text-[#EF4444] shrink-0" aria-hidden="true" />
              )}
              <div>
                <div
                  data-testid="status-overall-label"
                  className="text-lg font-bold text-[#F2F7FF]"
                >
                  {loading && !health
                    ? 'Checking Service Health...'
                    : isOperational
                      ? 'All Systems Operational'
                      : 'Service Degraded'}
                </div>
                <div className="text-xs text-[#BDD0E2]">
                  {health?.timestamp ? `Last Checked: ${health.timestamp}` : 'Awaiting Health Heartbeat'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-lg border border-[#445E77] bg-[#132A42] p-3.5">
                <div className="text-xs text-[#BDD0E2]">Service</div>
                <div className="text-sm font-bold text-[#F2F7FF] mt-0.5">
                  {health?.service || 'smarter-poker-commander'}
                </div>
              </div>
              <div className="rounded-lg border border-[#445E77] bg-[#132A42] p-3.5">
                <div className="text-xs text-[#BDD0E2]">Build Version</div>
                <div className="text-sm font-bold text-[#F2F7FF] font-mono mt-0.5" data-testid="status-version">
                  {health?.version || '--'}
                </div>
              </div>
              <div className="rounded-lg border border-[#445E77] bg-[#132A42] p-3.5">
                <div className="text-xs text-[#BDD0E2]">Database &amp; Auth Readiness</div>
                <div className="text-sm font-bold text-[#F2F7FF] mt-0.5">
                  {health ? (authReady ? 'Ready' : 'Attention Required') : '--'}
                </div>
              </div>
              <div className="rounded-lg border border-[#445E77] bg-[#132A42] p-3.5">
                <div className="text-xs text-[#BDD0E2]">Push Notifications</div>
                <div className="text-sm font-bold text-[#F2F7FF] mt-0.5">
                  {health ? (health.webpush_configured ? 'Configured' : 'Standby') : '--'}
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
