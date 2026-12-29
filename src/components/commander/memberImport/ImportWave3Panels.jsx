/**
 * Member Import Wave 3 Panels (2026-12-28):
 *  - MultiFileJoinPanel: drop a secondary CSV/XLSX file and join on Member Number, Email, or Phone.
 *  - UpdateDiffPanel: side-by-side Before -> After field diffs for Update & Merge rows.
 *  - CompliancePreFlightPanel: Expired IDs & Underage DOBs + Pre-Flight Summary CSV download.
 *  - RosterSyncPanel: opt-in dual-custody Mark Missing Active Members As Expired.
 *  - StagedJobsPanel: cross-device owner approval queue for staged imports.
 *
 * No emoji, no em-dashes, Title Case UI text.
 */
import { useEffect, useState } from 'react';
import {
  GitMerge,
  FileDiff,
  ShieldAlert,
  Download,
  UserX,
  ClipboardCheck,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export function MultiFileJoinPanel({
  primaryHeaders,
  secondaryTable,
  onPickSecondaryFile,
  onApplyJoin,
  onClearSecondary,
  joinStats,
}) {
  const [primaryKeyCol, setPrimaryKeyCol] = useState(0);
  const [secondaryKeyCol, setSecondaryKeyCol] = useState(0);
  const [keyType, setKeyType] = useState('member_number');

  useEffect(() => {
    setPrimaryKeyCol(0);
  }, [primaryHeaders?.length]);

  useEffect(() => {
    setSecondaryKeyCol(0);
  }, [secondaryTable]);

  if (!Array.isArray(primaryHeaders) || primaryHeaders.length === 0) return null;

  const safePrimaryKeyCol = primaryKeyCol >= 0 && primaryKeyCol < primaryHeaders.length ? primaryKeyCol : 0;
  const secondaryHeaderLen = Array.isArray(secondaryTable?.headers) ? secondaryTable.headers.length : 0;
  const safeSecondaryKeyCol = secondaryKeyCol >= 0 && secondaryKeyCol < secondaryHeaderLen ? secondaryKeyCol : 0;

  return (
    <div data-testid="multi-file-join-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitMerge className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Join A Second File (Optional)</p>
        </div>
        {secondaryTable && (
          <SatinButton
            variant="ghost"
            size="sm"
            type="button"
            onClick={onClearSecondary}
            className="text-xs px-2 py-1"
          >
            Remove Second File
          </SatinButton>
        )}
      </div>
      <p className="text-xs text-[#BDD0E2]">
        Combine A Separate Comp Balance, Ban List, Or Status Export Into This Roster Without Using Excel VLOOKUP.
      </p>

      {!secondaryTable ? (
        <label className="inline-flex items-center gap-2 bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer min-h-[44px]">
          <GitMerge className="w-4 h-4" />
          Choose Second CSV Or XLSX File
          <input
            type="file"
            accept=".csv,.tsv,.txt,.xlsx"
            data-testid="secondary-join-file-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onPickSecondaryFile(f);
              e.target.value = '';
            }}
            className="sr-only"
          />
        </label>
      ) : (
        <div className="space-y-2.5">
          <p className="text-xs text-[#F2F7FF]">
            Loaded Second File: {secondaryTable.fileName} ({secondaryTable.rows.length} Rows)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span>Primary Roster Key Column</span>
              <select
                value={safePrimaryKeyCol}
                onChange={(e) => setPrimaryKeyCol(Number(e.target.value))}
                data-testid="join-primary-col"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-2 text-xs text-white"
              >
                {primaryHeaders.map((h, idx) => (
                  <option key={`${h}-${idx}`} value={idx}>{h || `Column ${idx + 1}`}</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span>Second File Key Column</span>
              <select
                value={safeSecondaryKeyCol}
                onChange={(e) => setSecondaryKeyCol(Number(e.target.value))}
                data-testid="join-secondary-col"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-2 text-xs text-white"
              >
                {secondaryTable.headers.map((h, idx) => (
                  <option key={`${h}-${idx}`} value={idx}>{h || `Column ${idx + 1}`}</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span>Match Key Type</span>
              <select
                value={keyType}
                onChange={(e) => setKeyType(e.target.value)}
                data-testid="join-key-type"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-2 text-xs text-white"
              >
                <option value="member_number">Member Number</option>
                <option value="email">Email Address</option>
                <option value="phone">Phone Number</option>
              </select>
            </label>
          </div>
          <SatinButton
            variant="primary"
            type="button"
            data-testid="apply-multi-file-join-btn"
            onClick={() => onApplyJoin({ primaryKeyCol: safePrimaryKeyCol, secondaryKeyCol: safeSecondaryKeyCol, keyType })}
            className="min-h-[44px] px-4 text-xs font-semibold"
          >
            Merge Second File Into Roster
          </SatinButton>
        </div>
      )}

      {joinStats && (
        <p data-testid="multi-file-join-stats" className="text-xs text-[#F2F7FF]" role="status">
          Joined {joinStats.matched} Matched Rows ({joinStats.unmatchedPrimary} Unmatched In Primary, {joinStats.unmatchedSecondary} Unmatched In Second File)
        </p>
      )}
    </div>
  );
}

export function UpdateDiffPanel({ diffs }) {
  const [expanded, setExpanded] = useState(false);
  if (!Array.isArray(diffs) || diffs.length === 0) return null;
  const visible = expanded ? diffs : diffs.slice(0, 8);
  return (
    <div data-testid="update-diff-panel" className="bg-[#0A1829] border border-[#1054AE]/60 rounded-xl p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileDiff className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Field Changes Preview ({diffs.length} Members)</p>
        </div>
        {diffs.length > 8 && (
          <SatinButton
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-xs px-2 py-1"
          >
            {expanded ? 'Show Fewer' : `Show All ${diffs.length}`}
          </SatinButton>
        )}
      </div>
      <div className="max-h-64 overflow-y-auto space-y-2">
        {visible.map((item, idx) => (
          <div key={`${item.member_id || item.row}-${idx}`} className="bg-[#132A42] rounded-lg p-2.5 space-y-1">
            <p className="text-xs font-semibold text-white">
              Row {item.row}: {item.name}{item.member_number ? ` (#${item.member_number})` : ''} ({item.matched_by})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(item.diffs || []).map((d, j) => (
                <span
                  key={`${d.field}-${j}`}
                  className={`text-[11px] px-2 py-0.5 rounded ${d.preserved ? 'bg-[#0A1829] text-[#F2F7FF] border border-[#1054AE]' : 'bg-[#0A1829] text-[#BDD0E2]'}`}
                >
                  {d.label}: {d.before} To {d.after}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CompliancePreFlightPanel({
  complianceFlags,
  suspendExpiredIds,
  onToggleSuspendExpired,
  onDownloadPreFlightSummary,
}) {
  const expired = Array.isArray(complianceFlags?.expired_ids) ? complianceFlags.expired_ids : [];
  const underage = Array.isArray(complianceFlags?.underage) ? complianceFlags.underage : [];
  const hasFlags = expired.length > 0 || underage.length > 0;

  return (
    <div data-testid="compliance-preflight-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">ID And Age Pre-Flight Check</p>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          type="button"
          data-testid="download-preflight-summary-btn"
          onClick={onDownloadPreFlightSummary}
          className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" /> Download Pre-Flight Summary
        </SatinButton>
      </div>

      {!hasFlags ? (
        <p className="text-xs text-[#BDD0E2]">
          No Expired Government IDs Or Underage Members Detected (Minimum Age {complianceFlags?.min_age || 18}+).
        </p>
      ) : (
        <div className="space-y-2">
          {expired.length > 0 && (
            <div className="bg-[#132A42] rounded-lg p-3 space-y-2">
              <p className="text-xs font-semibold text-[#F2F7FF]">
                Expired Government IDs Found ({expired.length})
              </p>
              <div className="max-h-28 overflow-y-auto space-y-1">
                {expired.slice(0, 20).map((e, i) => (
                  <p key={`${e.row}-${i}`} className="text-[11px] text-[#BDD0E2]">
                    Row {e.row}: {e.name} (Expired {e.id_expiry})
                  </p>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs text-white min-h-[36px]">
                <input
                  type="checkbox"
                  checked={suspendExpiredIds}
                  onChange={(e) => onToggleSuspendExpired(e.target.checked)}
                  data-testid="suspend-expired-ids-checkbox"
                  className="w-4 h-4"
                />
                Auto-Suspend Members With Expired IDs Until Renewed At Desk
              </label>
            </div>
          )}
          {underage.length > 0 && (
            <div className="bg-[#132A42] rounded-lg p-3 space-y-1">
              <p className="text-xs font-semibold text-[#EF4444]">
                Underage Rows Blocked ({underage.length} Below Venue Minimum Age {complianceFlags?.min_age || 21}+)
              </p>
              <div className="max-h-24 overflow-y-auto space-y-1">
                {underage.slice(0, 20).map((u, i) => (
                  <p key={`${u.row}-${i}`} className="text-[11px] text-[#EF4444]">
                    Row {u.row}: {u.name} (DOB {u.date_of_birth})
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function RosterSyncPanel({
  enabled,
  onToggleEnabled,
  missingFromFile,
  approverPin,
  onChangePin,
  syncing,
  syncResult,
  onExpireMissing,
}) {
  const [confirmed, setConfirmed] = useState(false);
  const count = Number(missingFromFile?.count || 0);
  const sample = Array.isArray(missingFromFile?.sample) ? missingFromFile.sample : [];

  return (
    <div data-testid="roster-sync-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UserX className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Master Roster Sync (Optional)</p>
        </div>
        <label className="flex items-center gap-2 text-xs text-[#F2F7FF]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => { setConfirmed(false); onToggleEnabled(e.target.checked); }}
            data-testid="roster-sync-enable-checkbox"
            className="w-4 h-4"
          />
          Check For Missing Active Members
        </label>
      </div>
      <p className="text-xs text-[#BDD0E2]">
        For Monthly Club Or Charity Refreshes: Preview Active Players Who Are Not In This File And Optionally Mark Them Expired With Dual-Custody Approval.
      </p>

      {enabled && count > 0 && (
        <div className="bg-[#132A42] rounded-lg p-3 space-y-2.5">
          <p className="text-xs font-semibold text-white">
            {count} Active Players Are Missing From This File
          </p>
          <div className="max-h-32 overflow-y-auto space-y-1">
            {sample.slice(0, 25).map((m) => (
              <p key={m.id} className="text-[11px] text-[#BDD0E2]">
                {m.name}{m.member_number ? ` (#${m.member_number})` : ''} ({m.membership_tier})
              </p>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-white min-h-[36px]">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              data-testid="roster-sync-confirm-checkbox"
              className="w-4 h-4"
            />
            I Reviewed This List And Want To Mark These {count} Members Expired
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              inputMode="numeric"
              value={approverPin}
              onChange={(e) => onChangePin(e.target.value)}
              placeholder="Second Manager Or Owner PIN"
              data-testid="roster-sync-pin-input"
              className="bg-[#0A1829] border border-[#5A7590] rounded-lg px-3 py-2 text-xs text-white min-h-[40px]"
            />
            <SatinButton
              variant="secondary"
              type="button"
              disabled={!confirmed || syncing}
              data-testid="roster-sync-execute-btn"
              onClick={onExpireMissing}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold"
            >
              {syncing ? 'Expiring Members...' : `Mark ${count} Missing Members Expired`}
            </SatinButton>
          </div>
        </div>
      )}

      {enabled && missingFromFile && count === 0 && (
        <p className="text-xs text-[#BDD0E2]">Every Active Player On Your Roster Appears In This File.</p>
      )}
      {syncResult && (
        <p className="text-xs text-[#F2F7FF]" role="status">{syncResult}</p>
      )}
    </div>
  );
}

export function StagedJobsPanel({
  jobs,
  activeFileSha,
  canStage,
  staging,
  onStageCurrent,
  onApproveJob,
  onRejectJob,
  onCancelJob,
  selectedApprovedJobId,
  onSelectApprovedJob,
  busyJobId,
  statusMsg,
}) {
  const [pinByJob, setPinByJob] = useState({});
  const list = Array.isArray(jobs) ? jobs : [];

  return (
    <div data-testid="staged-jobs-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Cross-Device Owner Approvals ({list.length})</p>
        </div>
        {canStage && (
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={staging}
            data-testid="stage-for-owner-approval-btn"
            onClick={onStageCurrent}
            className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
          >
            {staging ? 'Staging...' : 'Stage For Owner Approval'}
          </SatinButton>
        )}
      </div>
      <p className="text-xs text-[#BDD0E2]">
        Stage A Preview Here So The Owner Can Review Totals And Approve From Their Phone Or Office Before You Commit.
      </p>

      {list.length > 0 && (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {list.map((job) => {
            const matchesCurrentFile = activeFileSha && String(job.file_sha256 || '').toLowerCase() === String(activeFileSha).toLowerCase();
            const isSelected = selectedApprovedJobId === job.job_id;
            return (
              <div key={job.job_id} className="bg-[#132A42] rounded-lg p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-white">{job.file_name}</p>
                    <p className="text-[11px] text-[#BDD0E2]">
                      {job.valid_rows} Rows · Comps ${Number(job.opening_comp_dollars || 0).toFixed(2)} · Time {job.opening_time_minutes || 0} Min · Staged By {job.staged_by_name}
                    </p>
                  </div>
                  <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded bg-[#0A1829] text-[#F2F7FF]">
                    {job.status === 'approved' ? 'Approved' : job.status === 'rejected' ? 'Rejected' : 'Pending Approval'}
                  </span>
                </div>

                {job.status === 'pending_approval' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      value={pinByJob[job.job_id] || ''}
                      onChange={(e) => setPinByJob((prev) => ({ ...prev, [job.job_id]: e.target.value }))}
                      placeholder="Owner Or Approver PIN"
                      data-testid={`staged-job-pin-${job.job_id}`}
                      className="bg-[#0A1829] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white min-h-[36px]"
                    />
                    <SatinButton
                      variant="primary"
                      size="sm"
                      type="button"
                      disabled={busyJobId === job.job_id}
                      data-testid={`staged-job-approve-${job.job_id}`}
                      onClick={() => onApproveJob(job.job_id, pinByJob[job.job_id] || '')}
                      className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      disabled={busyJobId === job.job_id}
                      onClick={() => onRejectJob(job.job_id)}
                      className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Reject
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={busyJobId === job.job_id}
                      onClick={() => onCancelJob(job.job_id)}
                      className="min-h-[44px] sm:min-h-[36px] px-2 text-xs"
                    >
                      Remove
                    </SatinButton>
                  </div>
                )}

                {job.status === 'approved' && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-[#BDD0E2]">
                      Approved By {job.approved_by_name} ({job.approved_by_role})
                    </p>
                    {matchesCurrentFile && typeof onSelectApprovedJob === 'function' && (
                      <SatinButton
                        variant={isSelected ? 'primary' : 'secondary'}
                        size="sm"
                        type="button"
                        pressed={isSelected}
                        data-testid={`staged-job-use-${job.job_id}`}
                        onClick={() => onSelectApprovedJob(isSelected ? null : job)}
                        className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
                      >
                        {isSelected ? 'Using Owner Approval' : 'Use This Approval'}
                      </SatinButton>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {statusMsg && <p className="text-xs text-[#F2F7FF]" role="status">{statusMsg}</p>}
    </div>
  );
}
