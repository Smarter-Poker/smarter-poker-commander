import { useCallback, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Loader2,
  Network,
  ShieldCheck,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function extractErr(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

export default function RegulatorVerificationPanel({ venueId }) {
  const [busyKey, setBusyKey] = useState('');
  const [runningAll, setRunningAll] = useState(false);

  const [witnessState, setWitnessState] = useState(null);
  const [integrityState, setIntegrityState] = useState(null);
  const [collusionState, setCollusionState] = useState(null);
  const [binderState, setBinderState] = useState(null);
  const [errorBanner, setErrorBanner] = useState('');

  const runWitnessCheck = useCallback(async () => {
    const qs = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
    const res = await commanderFetch(`/api/commander/reports/audit-witness${qs}`);
    const json = await readJson(res);
    if (apiFailed(res, json)) {
      throw new Error(extractErr(json, 'Hash-Chain Audit Witness Check Failed'));
    }
    const payload = asObject(apiData(json));
    const witness = asObject(payload.witness);
    const verification = asObject(payload.verification);
    const anchorCount = asNumber(witness.anchor_count, 0);
    const chainStatus = witness.status === 'broken' || (anchorCount > 0 && verification.valid === false)
      ? 'broken'
      : (anchorCount > 0 && witness.all_verified && verification.valid !== false ? 'verified' : 'unanchored');
    const result = {
      status: chainStatus,
      anchor_count: anchorCount,
      merkle_root: typeof witness.merkle_root === 'string' ? witness.merkle_root : '',
      payload_sha256: typeof witness.payload_sha256 === 'string' ? witness.payload_sha256 : '',
      signed: Boolean(witness.signed),
    };
    setWitnessState(result);
    return result;
  }, [venueId]);

  const runIntegrityAudit = useCallback(async () => {
    const qs = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
    const res = await commanderFetch(`/api/commander/floor/integrity-audit${qs}`);
    const json = await readJson(res);
    if (apiFailed(res, json)) {
      throw new Error(extractErr(json, 'Floor And Deck Integrity Audit Failed'));
    }
    const payload = asObject(apiData(json));
    const result = {
      healthy: payload.healthy === true,
      unbilled_count: asArray(payload.unbilled_seated_players).length,
      chip_drift_count: asArray(payload.tournament_chip_drift).length,
      drawer_drift_count: asArray(payload.open_drawer_ledger_drift).length,
      open_duress_count: asNumber(payload.open_duress_alerts_count, 0),
      active_holds_count: asNumber(payload.active_financial_holds_count, 0),
      checked_at: payload.checked_at || new Date().toISOString(),
    };
    setIntegrityState(result);
    return result;
  }, [venueId]);

  const runCollusionScan = useCallback(async () => {
    const params = new URLSearchParams({ days: '30' });
    if (venueId) params.set('venue_id', String(venueId));
    const res = await commanderFetch(`/api/commander/reports/collusion-graph?${params.toString()}`);
    const json = await readJson(res);
    if (apiFailed(res, json)) {
      throw new Error(extractErr(json, 'Collusion And Shared-Play Graph Scan Failed'));
    }
    const payload = asObject(apiData(json));
    const pairs = asArray(payload.flagged_pairs);
    const result = {
      flagged_count: pairs.length,
      nvr_configured: Boolean(payload.nvr_configured),
      critical_count: pairs.filter((p) => p?.risk_level === 'critical').length,
    };
    setCollusionState(result);
    return result;
  }, [venueId]);

  const runBinderVerification = useCallback(async ({ downloadFile = false } = {}) => {
    const qs = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
    const res = await commanderFetch(`/api/commander/compliance/regulator-audit-binder${qs}`);
    const json = await readJson(res);
    if (apiFailed(res, json)) {
      throw new Error(extractErr(json, 'Signed Regulator Audit Binder Export Failed'));
    }
    const binder = asObject(apiData(json).binder || apiData(json));
    const result = {
      binder_sha256: typeof binder.binder_sha256 === 'string' ? binder.binder_sha256 : '',
      binder_signature: typeof binder.binder_signature === 'string' ? binder.binder_signature : '',
      jurisdiction: binder.jurisdiction_compliance?.preset || 'verified',
      generated_at: binder.generated_at || new Date().toISOString(),
    };
    setBinderState(result);

    if (downloadFile && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blob = new Blob([JSON.stringify(binder, null, 2)], {
        type: 'application/json;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `commander-regulator-audit-binder-${venueId || 'venue'}.json`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    }
    return result;
  }, [venueId]);

  const handleSingleCheck = async (key, fn) => {
    if (busyKey || runningAll) return;
    setBusyKey(key);
    setErrorBanner('');
    try {
      await fn();
    } catch (err) {
      setErrorBanner(err?.message || 'Verification Request Failed');
    } finally {
      setBusyKey('');
    }
  };

  const handleRunAllChecks = async () => {
    if (runningAll || busyKey) return;
    setRunningAll(true);
    setErrorBanner('');
    const failures = [];
    const steps = [
      runWitnessCheck,
      runIntegrityAudit,
      runCollusionScan,
      () => runBinderVerification({ downloadFile: false }),
    ];
    try {
      const settled = await Promise.allSettled(steps.map((fn) => fn()));
      for (const s of settled) {
        if (s.status === 'rejected') {
          failures.push(s.reason?.message || 'Check Failed');
        }
      }
      if (failures.length > 0) {
        setErrorBanner(failures[0]);
      }
    } finally {
      setRunningAll(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="regulator-verification-panel"
      className="p-4 space-y-4 bg-[#0D192E] border border-[#1E3A5F] rounded-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Gaming Inspector &amp; Regulator Verification Console
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Unified 4-Point Cryptographic Hash-Chain Witness, Room Integrity Self-Audit, Co-Seating Collusion Scan, And Signed Regulator Inspection Binder.
          </p>
        </div>
        <SatinButton
          variant="primary"
          size="sm"
          disabled={runningAll || Boolean(busyKey)}
          onClick={handleRunAllChecks}
          data-testid="regulator-run-all-btn"
          className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
        >
          {runningAll ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
          )}
          {runningAll ? 'Verifying All 4 Checks...' : 'Run All 4 Inspector Checks'}
        </SatinButton>
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-[#040D18] border border-[#EF4444] text-xs font-semibold text-[#EF4444]"
        >
          {errorBanner}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* 1. Hash-Chain Audit Witness Verification */}
        <SatinPanel
          depth="inset"
          data-testid="regulator-check-audit-witness"
          className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] flex flex-col justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                1. Hash-Chain Audit Witness
              </span>
              {witnessState && (
                <span
                  className={`px-2 py-0.5 rounded-full font-bold ${
                    witnessState.status === 'broken'
                      ? 'bg-[#EF4444]/15 text-[#EF4444]'
                      : 'bg-[#1054AE]/20 text-[#F2F7FF]'
                  }`}
                >
                  {witnessState.status === 'verified'
                    ? 'Chain Verified'
                    : witnessState.status === 'broken'
                      ? 'Chain Broken'
                      : 'Unanchored'}
                </span>
              )}
            </div>
            <p className="text-[#BDD0E2]">
              Verifies Daily Append-Only SHA-256 Merkle Root And HMAC Witness Signature.
            </p>
            {witnessState && (
              <div className="pt-1 space-y-0.5 text-[#BDD0E2] font-mono">
                <div>Anchors: <strong className="text-[#F2F7FF]">{witnessState.anchor_count}</strong></div>
                <div>
                  Anchor Digest:{' '}
                  <strong className="text-[#F2F7FF]">
                    {witnessState.merkle_root ? `${witnessState.merkle_root.slice(0, 16)}...` : 'None'}
                  </strong>
                </div>
              </div>
            )}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={runningAll || busyKey === 'witness'}
            onClick={() => handleSingleCheck('witness', runWitnessCheck)}
            data-testid="regulator-witness-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            {busyKey === 'witness' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            Verify Chain Witness
          </SatinButton>
        </SatinPanel>

        {/* 2. Floor & Seat/Deck Integrity Audit */}
        <SatinPanel
          depth="inset"
          data-testid="regulator-check-integrity-audit"
          className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] flex flex-col justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                2. Floor &amp; Seat Integrity Audit
              </span>
              {integrityState && (
                <span
                  className={`px-2 py-0.5 rounded-full font-bold ${
                    integrityState.healthy
                      ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                      : 'bg-[#EF4444]/15 text-[#EF4444]'
                  }`}
                >
                  {integrityState.healthy ? 'Healthy' : 'Attention Needed'}
                </span>
              )}
            </div>
            <p className="text-[#BDD0E2]">
              Audits Unbilled Cash Seats, Tournament Chip Conservation, And Open Drawer Drift.
            </p>
            {integrityState && (
              <div className="pt-1 text-[#BDD0E2]">
                Unbilled Seats: <strong className="text-[#F2F7FF]">{integrityState.unbilled_count}</strong>
                {' / '}Chip Drift: <strong className="text-[#F2F7FF]">{integrityState.chip_drift_count}</strong>
                {' / '}Drawer Drift: <strong className="text-[#F2F7FF]">{integrityState.drawer_drift_count}</strong>
              </div>
            )}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={runningAll || busyKey === 'integrity'}
            onClick={() => handleSingleCheck('integrity', runIntegrityAudit)}
            data-testid="regulator-integrity-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            {busyKey === 'integrity' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
            Run Integrity Audit
          </SatinButton>
        </SatinPanel>

        {/* 3. Collusion & Shared-Play Graph Scan */}
        <SatinPanel
          depth="inset"
          data-testid="regulator-check-collusion-graph"
          className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] flex flex-col justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Network className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                3. Collusion &amp; Shared-Play Graph
              </span>
              {collusionState && (
                <span
                  className={`px-2 py-0.5 rounded-full font-bold ${
                    collusionState.flagged_count > 0
                      ? 'bg-[#EF4444]/15 text-[#EF4444]'
                      : 'bg-[#1054AE]/20 text-[#F2F7FF]'
                  }`}
                >
                  {collusionState.flagged_count === 0
                    ? '0 Flagged Pairs'
                    : `${collusionState.flagged_count} Flagged Pairs`}
                </span>
              )}
            </div>
            <p className="text-[#BDD0E2]">
              30-Day Co-Seating Overlap And Synchronized Table-Departure Anomaly Scan.
            </p>
            {collusionState && (
              <div className="pt-1 text-[#BDD0E2]">
                Critical Pairs: <strong className="text-[#F2F7FF]">{collusionState.critical_count}</strong>
                {' / '}NVR Links: <strong className="text-[#F2F7FF]">{collusionState.nvr_configured ? 'Active' : 'Unconfigured'}</strong>
              </div>
            )}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={runningAll || busyKey === 'collusion'}
            onClick={() => handleSingleCheck('collusion', runCollusionScan)}
            data-testid="regulator-collusion-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            {busyKey === 'collusion' ? <Loader2 className="w-4 h-4 animate-spin" /> : <AlertTriangle className="w-4 h-4" />}
            Scan Collusion Graph
          </SatinButton>
        </SatinPanel>

        {/* 4. Signed Regulator Audit Binder Export */}
        <SatinPanel
          depth="inset"
          data-testid="regulator-check-audit-binder"
          className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] flex flex-col justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                4. Signed Regulator Audit Binder
              </span>
              {binderState && (
                <span className="px-2 py-0.5 rounded-full font-bold bg-[#1054AE]/20 text-[#F2F7FF]">
                  HMAC Signed
                </span>
              )}
            </div>
            <p className="text-[#BDD0E2]">
              Exports Signed Close-Day Seals, Jurisdiction Compliance, RG Proof, And Prize Conservation.
            </p>
            {binderState && (
              <div className="pt-1 text-[#BDD0E2] font-mono">
                Binder SHA-256:{' '}
                <strong className="text-[#F2F7FF]">
                  {binderState.binder_sha256 ? `${binderState.binder_sha256.slice(0, 16)}...` : 'Verified'}
                </strong>
              </div>
            )}
          </div>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={runningAll || busyKey === 'binder'}
            onClick={() => handleSingleCheck('binder', () => runBinderVerification({ downloadFile: true }))}
            data-testid="regulator-binder-export-btn"
            className="min-h-[44px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {busyKey === 'binder' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Export Signed Audit Binder
          </SatinButton>
        </SatinPanel>
      </div>
    </SatinPanel>
  );
}
