/**
 * Orphan Public Media Storage Sweep Panel (Phase 8 - P8-06)
 * Mounted dynamically (`ssr: false`) inside `SystemInfoDetails.jsx`.
 *
 * Safe 2-step workflow over `POST /api/commander/compliance/orphan-media-sweep`:
 *  - Step 1: "Run Dry-Run Scan" (`dry_run: true`) listing unreferenced blobs in
 *    `club-logos` and `commander-assets` while displaying the statutory guarantee
 *    that `commander-member-ids` is strictly excluded.
 *  - Step 2: Manager-confirmed "Delete Orphan Blobs" (`dry_run: false, confirm_delete: true`).
 */
import { useState } from 'react';
import {
  HardDrive,
  Search,
  Trash2,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function OrphanMediaSweepPanel({ venueId }) {
  const [scanning, setScanning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [scanReport, setScanReport] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  async function handleDryRunScan() {
    if (!venueId || scanning || deleting) return;
    setScanning(true);
    setErrorMsg('');
    setStatusMsg('');
    setConfirmDelete(false);
    try {
      const res = await commanderFetch('/api/commander/compliance/orphan-media-sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          dry_run: true,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Orphan Media Dry-Run Scan'));
        return;
      }
      const data = asObject(apiData(json));
      setScanReport(data);
      const count = asNumber(data.orphan_count, 0);
      setStatusMsg(
        count > 0
          ? `Dry-Run Scan Found ${count} Unreferenced Media Blob(s) Across ${asArray(data.buckets_scanned).join(', ')}.`
          : `Dry-Run Scan Complete: 0 Unreferenced Blobs Found (${asNumber(data.scanned_count, 0)} Objects Checked).`,
      );
    } catch {
      setErrorMsg('Network Error Running Orphan Media Dry-Run Scan');
    } finally {
      setScanning(false);
    }
  }

  async function handleDeleteOrphans() {
    if (!venueId || !confirmDelete || deleting || scanning) return;
    setDeleting(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/compliance/orphan-media-sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          dry_run: false,
          confirm_delete: true,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Delete Orphan Media Blobs'));
        return;
      }
      const data = asObject(apiData(json));
      setScanReport(data);
      setConfirmDelete(false);
      setStatusMsg(`Deleted ${asNumber(data.deleted_count, 0)} Unreferenced Public Media Blob(s).`);
    } catch {
      setErrorMsg('Network Error Deleting Orphan Media Blobs');
    } finally {
      setDeleting(false);
    }
  }

  const orphans = asArray(scanReport?.orphans);
  const orphanCount = asNumber(scanReport?.orphan_count, orphans.length);

  return (
    <CobaltSection title="Orphan Public Media Sweep (Dry-Run &amp; Purge)" icon={HardDrive}>
      <div data-testid="orphan-media-sweep-panel" className="space-y-3 text-xs">
        <SatinPanel depth="inset" data-testid="member-ids-exclusion-guarantee" className="p-3 border border-[#0C55C0] flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-[#0C55C0] shrink-0 mt-0.5" />
          <div className="space-y-0.5 text-[#F2F7FF]">
            <div className="font-bold">Statutory Member ID Protection Guarantee</div>
            <p className="text-[#BDD0E2]">
              Scans Venue-Scoped Public Assets In <code className="font-mono text-[#F2F7FF]">club-logos</code> And{' '}
              <code className="font-mono text-[#F2F7FF]">commander-assets</code> Only. Private Bucket{' '}
              <code className="font-mono text-[#F2F7FF]">commander-member-ids</code> Is Strictly Excluded And Governed Exclusively By Statutory ID Retention Rules.
            </p>
          </div>
        </SatinPanel>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[#BDD0E2]">
            Step 1: Preview Unreferenced Logos And Promotional Images Safely Without Deleting Any Storage Objects.
          </p>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={scanning || deleting}
            onClick={handleDryRunScan}
            data-testid="run-orphan-dry-run-btn"
            className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
          >
            {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            {scanning ? 'Scanning Storage...' : 'Run Dry-Run Scan'}
          </SatinButton>
        </div>

        {errorMsg && (
          <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
            <span>{errorMsg}</span>
          </SatinPanel>
        )}

        {statusMsg && (
          <SatinPanel depth="inset" role="status" className="p-3 border border-[#0C55C0] text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" />
            <span>{statusMsg}</span>
          </SatinPanel>
        )}

        {scanReport && (
          <SatinPanel depth="inset" className="p-3.5 border border-[#1E3A5F] space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Objects Scanned</div>
                <div className="text-base font-bold text-[#F2F7FF]">{asNumber(scanReport.scanned_count, 0)}</div>
              </SatinPanel>
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Orphan Blobs</div>
                <div className="text-base font-bold text-[#F2F7FF]">{orphanCount}</div>
              </SatinPanel>
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Deleted This Run</div>
                <div className="text-base font-bold text-[#F2F7FF]">{asNumber(scanReport.deleted_count, 0)}</div>
              </SatinPanel>
            </div>

            {orphans.length > 0 && scanReport.dry_run !== false && (
              <div className="space-y-2">
                <div className="font-bold text-[#F2F7FF]">Unreferenced Blobs Found ({orphans.length})</div>
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {orphans.map((blob) => (
                    <SatinPanel
                      key={`${blob.bucket}:${blob.path}`}
                      depth="row"
                      className="p-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="font-mono text-[#F2F7FF] break-all">
                        {blob.bucket}/{blob.path}
                      </span>
                      <span className="text-[#BDD0E2]">{formatBytes(blob.size_bytes)}</span>
                    </SatinPanel>
                  ))}
                </div>

                <div className="pt-2 border-t border-[#1E3A5F] flex flex-wrap items-center justify-between gap-3">
                  <SatinChip
                    selected={confirmDelete}
                    onClick={() => setConfirmDelete((prev) => !prev)}
                    data-testid="confirm-orphan-delete-toggle"
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    {confirmDelete
                      ? 'Manager Confirmed: Ready To Delete Orphan Blobs'
                      : 'Step 2: Tap To Confirm Permanent Deletion'}
                  </SatinChip>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    disabled={!confirmDelete || deleting}
                    onClick={handleDeleteOrphans}
                    data-testid="delete-orphan-blobs-btn"
                    className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                  >
                    {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    {deleting ? 'Deleting Orphans...' : 'Delete Orphan Blobs'}
                  </SatinButton>
                </div>
              </div>
            )}
          </SatinPanel>
        )}
      </div>
    </CobaltSection>
  );
}
