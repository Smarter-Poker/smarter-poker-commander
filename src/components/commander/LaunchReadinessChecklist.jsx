/**
 * 1-Click "New Room Launch Readiness" Pre-Flight Checklist (Phase 7 - P7-14)
 *
 * Fetches GET /api/system/launch-readiness?venue_id=... and displays the 7
 * pre-flight launch gates with pass/fail indicators and direct remediation links.
 * #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { CheckCircle2, CircleAlert, RefreshCw, Rocket, ArrowRight } from 'lucide-react';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiFailed, apiError, asArray, readJson } from '../../lib/commander/apiShape';
import { evaluateRoomLaunchReadiness } from '../../lib/commander/roomLaunchReadiness';
import { SatinButton } from './shared/Satin';

export default function LaunchReadinessChecklist({ venueId = null, compact = false }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const runCheck = useCallback(async (signal) => {
    if (!venueId) {
      setReport(evaluateRoomLaunchReadiness({}));
      setError('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const qs = `?venue_id=${encodeURIComponent(String(venueId))}`;
      const res = await commanderFetch(`/api/system/launch-readiness${qs}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'Could Not Load Launch Readiness'));
        setReport(null);
      } else {
        setReport(apiData(json));
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load Launch Readiness');
      setReport(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    runCheck(ctrl.signal);
    return () => ctrl.abort();
  }, [runCheck]);

  const checks = asArray(report?.checks);
  const passedCount = Number(report?.passed_count) || 0;
  const totalGates = Number(report?.total_gates) || checks.length || 7;
  const ready = report?.ready === true;

  return (
    <section
      data-testid="launch-readiness-checklist"
      aria-label="New Room Launch Readiness Checklist"
      className="rounded-xl border border-[#445E77] bg-[#0A1829] text-[#F2F7FF] overflow-hidden"
    >
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Rocket className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#F2F7FF]">
              New Room Launch Readiness
            </h3>
            <p className="text-xs text-[#BDD0E2]">
              7-Gate Pre-Flight Verification Before Opening Live Tables
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            data-testid="launch-readiness-score"
            className={`px-3 py-1 rounded-full text-xs font-bold border ${
              ready
                ? 'bg-[#1054AE] text-[#F2F7FF] border-[#445E77]'
                : 'bg-[#132A42] text-[#F2F7FF] border-[#EF4444]'
            }`}
          >
            {ready ? `Ready (${passedCount}/${totalGates})` : `${passedCount}/${totalGates} Gates Passed`}
          </span>

          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={loading}
            data-testid="launch-readiness-recheck"
            onClick={() => runCheck()}
            className="min-h-[44px] px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{loading ? 'Checking...' : 'Run Pre-Flight Check'}</span>
          </SatinButton>
        </div>
      </div>

      <div className={compact ? 'p-3 space-y-2' : 'p-4 space-y-2.5'}>
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[#EF4444] bg-[#040D18] px-3 py-2 text-xs text-[#F2F7FF]"
          >
            {error}
          </div>
        )}

        {!venueId && (
          <p className="text-xs text-[#BDD0E2]">
            Sign In To A Venue Staff Session To Verify Live Room Readiness Automatically.
          </p>
        )}

        <ul className="space-y-2" data-testid="launch-readiness-gates">
          {checks.map((gate) => (
            <li
              key={gate.key}
              data-testid={`launch-gate-${gate.key}`}
              data-passed={gate.passed ? 'true' : 'false'}
              className="rounded-lg border border-[#445E77] bg-[#132A42] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {gate.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <CircleAlert className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#F2F7FF]">{gate.label}</div>
                  <div className="text-xs text-[#BDD0E2]">{gate.detail}</div>
                </div>
              </div>

              {!gate.passed && gate.action_href && (
                <Link
                  href={gate.action_href}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1054AE] px-3 py-2 min-h-[44px] text-xs font-semibold text-[#F2F7FF] shrink-0"
                >
                  <span>Fix</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
