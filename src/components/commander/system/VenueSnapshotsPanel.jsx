/**
 * Logical Venue Configuration Snapshots & Dual-Custody Restore UI (P5-02)
 *
 * Mounted dynamically (`ssr: false`) inside `SystemInfoDetails.jsx`
 * and `SettingsMorePanel.jsx`.
 *
 * Endpoints:
 *  - GET  /api/commander/admin/venue-snapshots?venue_id=...
 *  - POST /api/commander/admin/venue-snapshots ({ action: 'capture', label })
 *  - POST /api/commander/admin/venue-snapshots ({ action: 'preview', snapshot_id }) (dry run, no writes)
 *  - POST /api/commander/admin/venue-snapshots ({ action: 'restore', snapshot_id, approver_pin })
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Database,
  RotateCcw,
  ShieldCheck,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  X,
} from 'lucide-react';
import { SatinPanel, SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';

const SNAPSHOT_ADMIN_ROLES = ['owner', 'admin'];
const PIN_RE = /^\d{4,6}$/;

function fmtDateTime(raw) {
  if (!raw) return 'Unavailable';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleString('en-US');
}

function truncateSha256(hex) {
  const s = String(hex || '').trim();
  if (s.length <= 20) return s || 'Unavailable';
  return `${s.slice(0, 12)}...${s.slice(-6)}`;
}

export default function VenueSnapshotsPanel({ venueId = null, staffRole = undefined }) {
  const staff = getStaffData();
  const resolvedVenueId = venueId || staff?.venue_id || null;
  const resolvedRole = String(
    staffRole !== undefined ? staffRole : (staff?.role || '')
  ).trim().toLowerCase();
  const canManageSnapshots = SNAPSHOT_ADMIN_ROLES.includes(resolvedRole);
  const isOwner = resolvedRole === 'owner';

  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Dual-Custody Restore Dialog State
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [approverPin, setApproverPin] = useState('');
  const [soloOwnerSelfApprove, setSoloOwnerSelfApprove] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);

  const loadSnapshots = useCallback(async (signal = undefined) => {
    if (!canManageSnapshots || !resolvedVenueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/admin/venue-snapshots?venue_id=${encodeURIComponent(String(resolvedVenueId))}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Venue Configuration Snapshots'));
        return;
      }
      setSnapshots(asArray(apiData(json).snapshots));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Venue Configuration Snapshots');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [canManageSnapshots, resolvedVenueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadSnapshots(ctrl.signal);
    return () => ctrl.abort();
  }, [loadSnapshots]);

  const handleCaptureSnapshot = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!canManageSnapshots || !resolvedVenueId || capturing) return;
    setCapturing(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/admin/venue-snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: resolvedVenueId,
          action: 'capture',
          ...(snapshotLabel.trim() ? { label: snapshotLabel.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Capture Configuration Snapshot'));
        return;
      }
      const created = asObject(apiData(json).snapshot);
      setStatusMsg(`Captured Snapshot "${created.label || 'Venue Snapshot'}" (SHA-256 ${truncateSha256(created.payload_sha256)})`);
      setSnapshotLabel('');
      await loadSnapshots();
    } catch {
      setErrorMsg('Network Error Capturing Venue Configuration Snapshot');
    } finally {
      setCapturing(false);
    }
  };

  const openRestoreDialog = (snap) => {
    setRestoreTarget(snap);
    setPreview(null);
    setApproverPin('');
    setSoloOwnerSelfApprove(false);
    setRestoreError('');
  };

  const closeRestoreDialog = () => {
    if (restoring) return;
    setRestoreTarget(null);
    setPreview(null);
    setApproverPin('');
    setSoloOwnerSelfApprove(false);
    setRestoreError('');
  };

  const handlePreviewRestore = async () => {
    if (!restoreTarget?.id || !resolvedVenueId || previewing || restoring) return;
    setPreviewing(true);
    setRestoreError('');
    try {
      const res = await commanderFetch('/api/commander/admin/venue-snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: resolvedVenueId, action: 'preview', snapshot_id: restoreTarget.id }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setRestoreError(apiError(res, json, 'Preview Venue Configuration Restore'));
        return;
      }
      setPreview(asObject(apiData(json).preview));
    } catch {
      setRestoreError('Network Error Previewing Venue Configuration Restore');
    } finally {
      setPreviewing(false);
    }
  };

  const handleConfirmRestore = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!restoreTarget?.id || !resolvedVenueId || restoring) return;

    const cleanPin = approverPin.replace(/\D/g, '');
    if (!PIN_RE.test(cleanPin) && !(isOwner && soloOwnerSelfApprove)) {
      setRestoreError('Enter A Valid 4-6 Digit Second Distinct Manager Or Owner PIN');
      return;
    }

    setRestoring(true);
    setRestoreError('');
    try {
      const res = await commanderFetch('/api/commander/admin/venue-snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: resolvedVenueId,
          action: 'restore',
          snapshot_id: restoreTarget.id,
          ...(cleanPin ? { approver_pin: cleanPin } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setRestoreError(apiError(res, json, 'Restore Venue Configuration Snapshot'));
        return;
      }
      const result = asObject(apiData(json));
      setStatusMsg(
        `Restored "${result.label || restoreTarget.label}" (${asNumber(result.membership_plans_restored, 0)} Membership Plan(s) Verified)`
      );
      setRestoreTarget(null);
      setApproverPin('');
      await loadSnapshots();
    } catch {
      setRestoreError('Network Error Restoring Venue Configuration Snapshot');
    } finally {
      setRestoring(false);
    }
  };

  if (!canManageSnapshots) {
    return (
      <SatinPanel depth="raised" data-testid="venue-snapshots-readonly-notice" className="p-4 space-y-2 text-xs">
        <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
          <Lock className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
          Logical Venue Configuration Snapshots &amp; Dual-Custody Restore
        </div>
        <p className="text-[#BDD0E2]">
          Read-Only Notice: Owner Or Admin Authorization Is Required To Capture Or Restore SHA-256 Verified Venue Configuration Snapshots.
        </p>
      </SatinPanel>
    );
  }

  return (
    <SatinPanel depth="raised" data-testid="venue-snapshots-panel" className="p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Database className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Logical Venue Configuration Snapshots ({snapshots.length})
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Capture Canonical SHA-256 Checkpoints Of Venue Settings, Tables, Games, Membership Plans, And Promotions With Two-Person Dual-Custody Rollback.
          </p>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => loadSnapshots()}
          disabled={loading}
          aria-label="Refresh Venue Snapshots"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </SatinButton>
      </div>

      <form onSubmit={handleCaptureSnapshot} className="flex flex-wrap items-center gap-2">
        <SatinInput
          type="text"
          value={snapshotLabel}
          onChange={(e) => setSnapshotLabel(e.target.value)}
          placeholder="Optional Snapshot Label (e.g. Pre-Series Pricing Checkpoint)"
          aria-label="Configuration Snapshot Label"
          maxLength={120}
          className="flex-1 min-w-[220px] min-h-[44px] px-3 py-2 text-xs"
        />
        <SatinButton
          type="submit"
          variant="primary"
          size="sm"
          disabled={capturing || !resolvedVenueId}
          data-testid="venue-snapshots-capture-btn"
          className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
        >
          {capturing ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
          {capturing ? 'Capturing Snapshot...' : 'Capture Configuration Snapshot'}
        </SatinButton>
      </form>

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-2.5 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {statusMsg && (
        <SatinPanel depth="inset" role="status" className="p-2.5 border border-[#0C55C0] text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </SatinPanel>
      )}

      {loading && snapshots.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-[#BDD0E2] flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Loading Venue Configuration Snapshots...</span>
        </SatinPanel>
      ) : snapshots.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-[#BDD0E2]">
          No Logical Venue Configuration Snapshots Captured Yet. Press Capture Configuration Snapshot To Seal A Baseline Checkpoint.
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {snapshots.map((snap) => {
            const counts = asObject(snap.row_counts);
            return (
              <SatinPanel
                key={snap.id}
                depth="row"
                data-testid="venue-snapshot-row"
                className="p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="font-bold text-[#F2F7FF]">
                    {snap.label || 'Venue Snapshot'}
                    <span className="ml-2 font-mono text-[#BDD0E2]">
                      SHA-256: {truncateSha256(snap.payload_sha256)}
                    </span>
                  </div>
                  <div className="text-[#BDD0E2]">
                    Captured {fmtDateTime(snap.created_at)}
                    {' · '}Settings: <strong className="text-[#F2F7FF]">{asNumber(counts.venue_settings, 0)}</strong>
                    {' · '}Tables: <strong className="text-[#F2F7FF]">{asNumber(counts.tables, 0)}</strong>
                    {' · '}Games: <strong className="text-[#F2F7FF]">{asNumber(counts.games, 0)}</strong>
                    {' · '}Plans: <strong className="text-[#F2F7FF]">{asNumber(counts.membership_plans, 0)}</strong>
                    {' · '}Promos: <strong className="text-[#F2F7FF]">{asNumber(counts.promotions, 0)}</strong>
                  </div>
                  {snap.restored_at && (
                    <div className="text-[#F2F7FF] font-semibold">
                      Last Restored: {fmtDateTime(snap.restored_at)}
                    </div>
                  )}
                </div>

                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => openRestoreDialog(snap)}
                  data-testid="venue-snapshot-open-restore-btn"
                  className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Restore Snapshot (Dual Custody)
                </SatinButton>
              </SatinPanel>
            );
          })}
        </div>
      )}

      <SatinDialog
        id="venue-snapshot-restore-dual-custody"
        open={Boolean(restoreTarget)}
        onDismiss={closeRestoreDialog}
        tone="warning"
        labelledBy="venue-snapshot-restore-dialog-title"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#040D18]/85"
        sheetClassName="w-full max-w-lg rounded-2xl p-5 space-y-4 text-xs"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#1E3A5F] pb-3">
          <div>
            <h3 id="venue-snapshot-restore-dialog-title" className="text-base font-bold text-[#F2F7FF]">
              Restore Snapshot (Dual Custody)
            </h3>
            <p className="text-[#BDD0E2] mt-0.5">
              Verifies Canonical SHA-256 Digest Before Restoring Allowlisted Venue Settings And Membership Plans.
            </p>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={closeRestoreDialog}
            aria-label="Close Restore Snapshot Dialog"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </SatinButton>
        </div>

        {restoreTarget && (
          <form onSubmit={handleConfirmRestore} className="space-y-3">
            <SatinPanel depth="inset" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF]">{restoreTarget.label || 'Venue Snapshot'}</div>
              <div className="text-[#BDD0E2]">Captured: {fmtDateTime(restoreTarget.created_at)}</div>
              <div className="font-mono text-[#BDD0E2] break-all">
                SHA-256: {restoreTarget.payload_sha256 || 'Unavailable'}
              </div>
            </SatinPanel>

            <div className="space-y-1.5" data-testid="venue-snapshot-preview">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handlePreviewRestore}
                disabled={previewing || restoring}
                data-testid="venue-snapshot-preview-btn"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                {previewing ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
                {previewing ? 'Comparing...' : 'Preview Changes (Dry Run)'}
              </SatinButton>
              {preview && (
                <SatinPanel depth="inset" className="p-3 space-y-1 text-[#BDD0E2]">
                  <div className="font-bold text-[#F2F7FF]">
                    {asNumber(preview.change_count, 0)} Change(s) Would Be Written
                  </div>
                  <div>Venue Settings Changed: {asArray(asObject(preview.venue_settings).changes).map((c) => c.field).join(', ') || 'None'}</div>
                  <div>
                    Membership Plans: {asArray(asObject(preview.membership_plans).will_update).length} Updated, {asArray(asObject(preview.membership_plans).will_insert).length} Re-Created, {asArray(asObject(preview.membership_plans).kept_not_in_snapshot).length} Left In Place
                  </div>
                  <div>
                    Not Restored: {asNumber(asObject(preview.not_restored).tables, 0)} Tables, {asNumber(asObject(preview.not_restored).games, 0)} Games, {asNumber(asObject(preview.not_restored).promotions, 0)} Promotions
                  </div>
                </SatinPanel>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="venue-snapshot-approver-pin" className="block font-bold text-[#F2F7FF]">
                Second Distinct Manager Or Owner PIN (4-6 Digits)
              </label>
              <SatinInput
                id="venue-snapshot-approver-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={approverPin}
                onChange={(e) => setApproverPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter 4-6 Digit Second Supervisor PIN"
                data-testid="venue-snapshot-approver-pin-input"
                className="w-full min-h-[44px] px-3 py-2 text-xs font-mono"
              />
              {isOwner && (
                <div className="pt-1">
                  <SatinButton
                    variant={soloOwnerSelfApprove ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setSoloOwnerSelfApprove((v) => !v)}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    Solo-Owner Roster Self-Approval: {soloOwnerSelfApprove ? 'Enabled' : 'Off'}
                  </SatinButton>
                </div>
              )}
            </div>

            {restoreError && (
              <SatinPanel depth="inset" role="alert" className="p-2.5 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                <span>{restoreError}</span>
              </SatinPanel>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#1E3A5F]">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={closeRestoreDialog}
                disabled={restoring}
                className="min-h-[44px] px-3.5 text-xs font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="danger"
                size="sm"
                disabled={restoring}
                data-testid="venue-snapshot-confirm-restore-btn"
                className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
              >
                {restoring ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="w-4 h-4" aria-hidden="true" />}
                {restoring ? 'Verifying & Restoring...' : 'Verify Dual Custody & Restore'}
              </SatinButton>
            </div>
          </form>
        )}
      </SatinDialog>
    </SatinPanel>
  );
}
