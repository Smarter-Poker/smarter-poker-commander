/**
 * Cage Counterfeit Bill Serial-Prefix Alert & Same-Owner Sister-Club Flash Warning Banner
 * (Phase 3 - Item #26)
 *
 * Viewport Fold Invariant:
 *  - When mounted on `/commander/cashier` (default `allowReportWhenEmpty = false`),
 *    `if (!activeAlerts.length) return null;` guarantees 0px height and zero fold
 *    clipping on the 522x864 cashier viewport when there are 0 active counterfeit alerts.
 *  - When mounted on `/commander/reports/loss-prevention` (`allowReportWhenEmpty = true`),
 *    exposes the full serial-prefix scanner and rejected-bill reporter console.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { ShieldAlert, ArrowRight, Search, PlusCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';

export default function CounterfeitSerialRadarBanner({ venueId, allowReportWhenEmpty = false }) {
  const router = useRouter();
  const [activeAlerts, setActiveAlerts] = useState([]);
  const [sisterCount, setSisterCount] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Interactive serial check & report controls (used on Loss-Prevention dashboard)
  const [checkSerial, setCheckSerial] = useState('');
  const [checkDenom, setCheckDenom] = useState('100');
  const [serialCheckResult, setSerialCheckResult] = useState(null);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportSerial, setReportSerial] = useState('');
  const [reportDenom, setReportDenom] = useState('100');
  const [reportDesc, setReportDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isManager = hasRole(getStaffData(), MANAGER_ROLES);

  const loadAlerts = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    try {
      const res = await commanderFetch(
        `/api/commander/cashier/counterfeit-alerts?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        const d = asObject(apiData(json));
        setActiveAlerts(asArray(d.active_alerts));
        setSisterCount(Number(d.sister_club_alerts_count) || 0);
      }
      setLoaded(true);
    } catch {
      if (!signal?.aborted) setLoaded(true);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadAlerts(ctrl.signal);
    return () => ctrl.abort();
  }, [loadAlerts]);

  // Strict zero-clipping cashier viewport guard when 0 active alerts!
  if (!allowReportWhenEmpty) {
    if (!loaded || !activeAlerts.length) return null;

    const topPrefixes = activeAlerts
      .slice(0, 3)
      .map((a) => `$${a.denomination_dollars} ${a.serial_prefix}${a.is_sister_club ? ' (Sister Club)' : ''}`)
      .join(' · ');

    return (
      <SatinPanel
        depth="inset"
        data-testid="counterfeit-serial-radar-banner"
        className="mt-3 p-3 border border-[#EF4444] flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5 text-xs">
          <ShieldAlert className="w-4 h-4 shrink-0 text-[#EF4444]" />
          <div>
            <span className="font-bold text-[#EF4444]">
              Counterfeit Bill Serial Alert ({activeAlerts.length}{sisterCount > 0 ? `, ${sisterCount} Sister-Club` : ''})
            </span>
            <span className="text-[#F2F7FF] ml-2 font-mono">{topPrefixes}</span>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => {
            if (!window.__cashierPractice?.outside()) {
              router.push('/commander/reports/loss-prevention');
            }
          }}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          Inspect Counterfeit Bulletins
          <ArrowRight className="w-3.5 h-3.5" />
        </SatinButton>
      </SatinPanel>
    );
  }

  const handleCheckSerial = async (e) => {
    e.preventDefault();
    if (!checkSerial.trim()) return;
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        serial_number: checkSerial.trim(),
        denomination_dollars: checkDenom,
      });
      const res = await commanderFetch(`/api/commander/cashier/counterfeit-alerts?${qs.toString()}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Counterfeit Serial Check'));
        return;
      }
      setSerialCheckResult(asObject(apiData(json)).serial_check || null);
    } catch {
      setErrorMsg('Network Error Checking Bill Serial Prefix');
    }
  };

  const handleReportBill = async (e) => {
    e.preventDefault();
    if (!reportSerial.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/counterfeit-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'report_bill',
          denomination_dollars: Number(reportDenom) || 100,
          serial_number: reportSerial.trim(),
          suspect_description: reportDesc.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Report Counterfeit Bill'));
        return;
      }
      setReportSerial('');
      setReportDesc('');
      setShowReportForm(false);
      await loadAlerts();
    } catch {
      setErrorMsg('Network Error Reporting Counterfeit Bill');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveAlert = async (alertId) => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/counterfeit-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'resolve_alert',
          alert_id: alertId,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Resolve Counterfeit Alert'));
        return;
      }
      await loadAlerts();
    } catch {
      setErrorMsg('Network Error Resolving Counterfeit Alert');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="counterfeit-serial-radar-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <ShieldAlert className={`w-4 h-4 ${activeAlerts.length > 0 ? 'text-[#EF4444]' : 'text-[#0C55C0]'}`} />
            Cage Counterfeit Bill Serial-Prefix &amp; Sister-Club Flash Radar ({activeAlerts.length})
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Flags Rejected Federal Reserve Note Batch Prefixes Across This Cage And Same-Owner Sister Venues Only.
          </p>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setShowReportForm((v) => !v)}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          <PlusCircle className="w-4 h-4" />
          Report Rejected Bill
        </SatinButton>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#EF4444] text-xs text-[#F2F7FF]">
          {errorMsg}
        </SatinPanel>
      )}

      <form onSubmit={handleCheckSerial} className="flex flex-wrap items-center gap-2 text-xs">
        <select
          value={checkDenom}
          onChange={(e) => setCheckDenom(e.target.value)}
          aria-label="Check Bill Denomination"
          className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
        >
          {[100, 50, 20, 10, 5, 2, 1].map((d) => (
            <option key={d} value={String(d)}>${d} Note</option>
          ))}
        </select>
        <input
          type="text"
          value={checkSerial}
          onChange={(e) => setCheckSerial(e.target.value)}
          placeholder="Enter Federal Reserve Serial (e.g. MB48291044A)..."
          aria-label="Check Federal Reserve Serial"
          className="flex-1 min-w-[220px] px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] font-mono text-[#F2F7FF]"
        />
        <SatinButton
          type="submit"
          variant="secondary"
          size="sm"
          className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
        >
          <Search className="w-3.5 h-3.5" />
          Verify Prefix
        </SatinButton>
      </form>

      {serialCheckResult && (
        <SatinPanel
          depth="inset"
          className={`p-3 text-xs border ${serialCheckResult.flagged ? 'border-[#EF4444]' : 'border-[#0C55C0]'}`}
        >
          {serialCheckResult.flagged ? (
            <span className="font-bold text-[#EF4444]">
              ALERT: Serial {serialCheckResult.queried_serial} Matched ({serialCheckResult.match_kind.toUpperCase()}) On Prefix {serialCheckResult.queried_prefix}!
            </span>
          ) : (
            <span className="font-semibold text-[#F2F7FF] flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" />
              No Active Cage Or Sister-Club Counterfeit Bulletins Match Prefix {serialCheckResult.queried_prefix}.
            </span>
          )}
        </SatinPanel>
      )}

      {showReportForm && (
        <form onSubmit={handleReportBill} className="space-y-2 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs">
          <div className="font-bold text-[#F2F7FF]">Broadcast Rejected Counterfeit Note To Cage &amp; Same-Owner Sister Clubs</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={reportDenom}
              onChange={(e) => setReportDenom(e.target.value)}
              aria-label="Reported Bill Denomination"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            >
              {[100, 50, 20, 10, 5, 2, 1].map((d) => (
                <option key={d} value={String(d)}>${d} Bill</option>
              ))}
            </select>
            <input
              type="text"
              value={reportSerial}
              onChange={(e) => setReportSerial(e.target.value)}
              placeholder="Serial Number (e.g. MB48291044A)"
              aria-label="Reported Bill Serial Number"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] font-mono text-[#F2F7FF]"
            />
            <input
              type="text"
              value={reportDesc}
              onChange={(e) => setReportDesc(e.target.value)}
              placeholder="Window / UV-MG Notes"
              aria-label="Counterfeit Detection Notes"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setShowReportForm(false)}
              className="min-h-[44px] px-3 text-xs"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="danger"
              size="sm"
              disabled={!reportSerial.trim() || submitting}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Broadcast Counterfeit Alert'}
            </SatinButton>
          </div>
        </form>
      )}

      {activeAlerts.length === 0 ? (
        <SatinPanel depth="inset" className="p-3.5 text-xs text-[#BDD0E2]">
          Zero Active Counterfeit Serial Bulletins Across This Cage Or Sister Venues.
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {activeAlerts.map((a) => (
            <SatinPanel key={a.id} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-[#EF4444]">
                  ${a.denomination_dollars} Federal Reserve Note · Prefix {a.serial_prefix} (Serial {a.serial_number})
                </div>
                <div className="text-[#BDD0E2]">
                  {a.is_sister_club ? `Sister-Club Flash (${a.origin_venue_name})` : 'Local Cage Alert'}
                  {' · '}Reported By {a.reported_by_name}
                  {a.suspect_description ? ` · ${a.suspect_description}` : ''}
                </div>
              </div>
              {isManager && !a.is_sister_club && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => handleResolveAlert(a.id)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Resolve Bulletin
                </SatinButton>
              )}
            </SatinPanel>
          ))}
        </div>
      )}
    </SatinPanel>
  );
}
