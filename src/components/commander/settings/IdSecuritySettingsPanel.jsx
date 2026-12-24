/**
 * IdSecuritySettingsPanel
 * Dynamically loaded (ssr: false) on the Security & Approvals tab of
 * /commander/settings so initial First-Load JS stays flat.
 *
 * Manages:
 *  1. `desk_customization.id_security` (minimum age, Front+Back ID requirement,
 *     digital waiver requirement + custom text, ID image retention period) via
 *     PUT /api/commander/settings.
 *  2. Owner/Manager PIN-verified bulk ID retention purge via
 *     GET/POST /api/commander/compliance/id-retention-purge.
 *  3. ID Access Audit Trail ("Who Viewed Whose ID") with zero image bytes.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Loader2, RotateCcw, Save, Shield, Trash2, RefreshCw, Lock, Eye, AlertTriangle, Check,
} from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { normalizeIdSecurityConfig } from '../../../lib/commander/idSecurityConfig';
import { MAX_WAIVER_TEXT, standardMembershipAgreement } from '../../../lib/commander/membershipAgreement';
import MembershipFormButton from '../members/MembershipFormButton';
import s from './SettingsPage.module.css';

const RETENTION_CHOICES = [
  { value: null, label: 'Keep While Active' },
  { value: 90, label: '90 Days' },
  { value: 180, label: '180 Days' },
  { value: 365, label: '365 Days' },
  { value: 730, label: '730 Days' },
];

const AUDIT_ACTION_LABELS = {
  id_image_viewed: 'ID Viewed',
  id_images_uploaded: 'ID Uploaded',
  id_images_updated: 'ID Updated',
  id_images_deleted: 'ID Deleted',
  id_retention_purge: 'Retention Purge',
  member_id_images_saved: 'ID Saved',
  member_id_images_removed: 'ID Removed',
  expired_id_override: 'Expired ID Override',
  id_capture_exception: 'ID Capture Exception',
  members_csv_exported: 'Roster CSV Exported',
};

function formatAuditAction(action) {
  const key = String(action || '').trim().toLowerCase();
  return AUDIT_ACTION_LABELS[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || 'Audit Event';
}

function formatAuditTimestamp(raw) {
  if (!raw) return '--';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function IdSecuritySettingsPanel({
  venueId = null,
  initialIdSecurity = null,
  controlsDisabled = false,
  canManageSettings = true,
  settingsLoaded = true,
  onSaved = null,
  onDirtyChange = null,
  onLocalSave = null,
}) {
  const [config, setConfig] = useState(() => normalizeIdSecurityConfig(initialIdSecurity));
  const [savedConfig, setSavedConfig] = useState(() => normalizeIdSecurityConfig(initialIdSecurity));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // Retention purge & ID access audit state
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [eligibleCount, setEligibleCount] = useState(0);
  const [retentionTruncated, setRetentionTruncated] = useState(false);
  const [serverRetentionDays, setServerRetentionDays] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [purgePin, setPurgePin] = useState('');
  const [purging, setPurging] = useState(false);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false);
  const [purgeProgress, setPurgeProgress] = useState(null);
  const [purgeFeedback, setPurgeFeedback] = useState(null);

  const isDirty = JSON.stringify(config) !== JSON.stringify(savedConfig);
  const hasUnsavedRetentionEdit = isDirty && config.id_retention_days !== savedConfig.id_retention_days;
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    if (typeof onDirtyChange === 'function') onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => {
    if (typeof onDirtyChange === 'function') onDirtyChange(false);
  }, [onDirtyChange]);

  useEffect(() => {
    if (initialIdSecurity === undefined || initialIdSecurity === null) return;
    const normalized = normalizeIdSecurityConfig(initialIdSecurity);
    setSavedConfig(normalized);
    if (isDirtyRef.current) return;
    setConfig(normalized);
  }, [initialIdSecurity]);

  const loadRetentionAudit = useCallback(async () => {
    if (!venueId || !canManageSettings) return;
    setAuditLoading(true);
    setAuditError('');
    try {
      const res = await commanderFetch(
        `/api/commander/compliance/id-retention-purge?venue_id=${encodeURIComponent(venueId)}`,
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setAuditError(apiError(res, json, 'ID Retention & Access Audit'));
        return;
      }
      const d = apiData(json);
      setEligibleCount(Number(d.eligible_count) || 0);
      setRetentionTruncated(Boolean(d.truncated));
      setServerRetentionDays(d.id_retention_days ?? null);
      setAuditLogs(asArray(d.audit_logs));
    } catch {
      setAuditError('Could Not Load ID Retention & Access Audit');
    } finally {
      setAuditLoading(false);
    }
  }, [venueId, canManageSettings]);

  useEffect(() => {
    loadRetentionAudit();
  }, [loadRetentionAudit]);

  const disabled = controlsDisabled || !settingsLoaded || !canManageSettings || saving;

  const updateField = useCallback((key, value) => {
    setFeedback(null);
    if (key === 'id_retention_days') {
      setPurgeConfirmOpen(false);
      setPurgeProgress(null);
      setPurgeFeedback(null);
    }
    setConfig((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleReset = useCallback(() => {
    setConfig(savedConfig);
    setFeedback(null);
    setPurgeConfirmOpen(false);
    setPurgeProgress(null);
  }, [savedConfig]);

  const handleSave = useCallback(async () => {
    if (disabled || !isDirty) return;
    setSaving(true);
    setFeedback(null);
    const normalizedPayload = normalizeIdSecurityConfig(config);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          desk_customization: {
            id_security: normalizedPayload,
          },
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setFeedback({ tone: 'error', text: apiError(res, json, 'Could Not Save ID Security Settings') });
        return;
      }
      const d = apiData(json);
      const persisted = normalizeIdSecurityConfig(d?.desk_customization?.id_security || normalizedPayload);
      setConfig(persisted);
      setSavedConfig(persisted);
      setPurgeConfirmOpen(false);
      setPurgeProgress(null);
      setFeedback({ tone: 'ok', text: 'ID Security & Retention Settings Saved' });
      if (typeof onLocalSave === 'function') onLocalSave(persisted);
      if (typeof onSaved === 'function') onSaved(persisted);
      loadRetentionAudit();
    } catch {
      setFeedback({ tone: 'error', text: 'Network Error Saving ID Security Settings' });
    } finally {
      setSaving(false);
    }
  }, [disabled, isDirty, config, onLocalSave, onSaved, loadRetentionAudit]);

  const handleRequestRetentionPurge = useCallback(() => {
    if (!venueId || !canManageSettings || purging || eligibleCount === 0) return;
    if (hasUnsavedRetentionEdit) {
      setPurgeConfirmOpen(false);
      setPurgeFeedback({
        tone: 'error',
        text: 'Save Your ID Retention Period Change Above Before Running A Bulk Purge.',
      });
      return;
    }
    const cleanPin = purgePin.trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      setPurgeConfirmOpen(false);
      setPurgeFeedback({ tone: 'error', text: 'Enter A Valid 4 To 6 Digit Owner Or Manager PIN' });
      return;
    }
    setPurgeFeedback(null);
    setPurgeConfirmOpen(true);
  }, [venueId, canManageSettings, purging, eligibleCount, hasUnsavedRetentionEdit, purgePin]);

  const handleExecuteRetentionPurge = useCallback(async ({ isContinuation = false } = {}) => {
    if (!venueId || !canManageSettings || purging) return;
    if (hasUnsavedRetentionEdit) {
      setPurgeConfirmOpen(false);
      setPurgeFeedback({
        tone: 'error',
        text: 'Save Your ID Retention Period Change Above Before Running A Bulk Purge.',
      });
      return;
    }
    const cleanPin = purgePin.trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      setPurgeConfirmOpen(false);
      setPurgeFeedback({ tone: 'error', text: 'Enter A Valid 4 To 6 Digit Owner Or Manager PIN' });
      return;
    }
    const prior = isContinuation ? purgeProgress : null;
    setPurging(true);
    setPurgeConfirmOpen(false);
    setPurgeFeedback(null);
    try {
      const res = await commanderFetch('/api/commander/compliance/id-retention-purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, pin: cleanPin }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (res && res.status >= 400 && res.status < 500) {
          setPurgePin('');
        }
        const errMsg = apiError(res, json, 'ID Retention Purge Failed');
        setPurgeFeedback({
          tone: 'error',
          text: prior && prior.purgedTotal > 0
            ? `${errMsg} (Already Purged ${prior.purgedTotal} / ${prior.initialEligible})`
            : errMsg,
        });
        loadRetentionAudit();
        return;
      }
      const d = apiData(json);
      const purged = Number(d.purged_count) || 0;
      const skipped = Number(d.skipped_count) || 0;
      const failed = Number(d.failed_count) || 0;
      const remaining = Number(d.remaining_eligible) || 0;
      const truncated = Boolean(d.truncated);
      const nextPurgedTotal = (prior?.purgedTotal || 0) + purged;
      const nextSkippedTotal = (prior?.skippedTotal || 0) + skipped;
      const nextFailedTotal = (prior?.failedTotal || 0) + failed;
      const initialEligible = prior?.initialEligible || Math.max(eligibleCount, nextPurgedTotal + nextSkippedTotal + nextFailedTotal + remaining);
      setEligibleCount(remaining);
      setRetentionTruncated(truncated);
      setPurgeProgress({
        purgedTotal: nextPurgedTotal,
        skippedTotal: nextSkippedTotal,
        failedTotal: nextFailedTotal,
        initialEligible,
        remaining,
        truncated,
      });
      if (remaining === 0 && !truncated) {
        setPurgePin('');
      }
      const statusParts = [];
      if (nextSkippedTotal > 0) statusParts.push(`${nextSkippedTotal} Skipped`);
      if (nextFailedTotal > 0) statusParts.push(`${nextFailedTotal} Failed`);
      const initialEligibleLabel = `${initialEligible}${truncated ? '+' : ''}`;
      const remainingLabel = `${remaining}${truncated ? '+' : ''}`;
      setPurgeFeedback({
        tone: failed > 0 ? 'error' : 'ok',
        text: `Purged ${nextPurgedTotal} / ${initialEligibleLabel} Expired Member ID Image Set(s)${statusParts.length > 0 ? ` (${statusParts.join(', ')})` : ''}${remaining > 0 ? ` - ${remainingLabel} Remaining` : ''}`,
      });
      loadRetentionAudit();
    } catch {
      setPurgeFeedback({
        tone: 'error',
        text: prior && prior.purgedTotal > 0
          ? `Network Error Running Next Batch (Already Purged ${prior.purgedTotal} / ${prior.initialEligible})`
          : 'Network Error Running ID Retention Purge',
      });
      loadRetentionAudit();
    } finally {
      setPurging(false);
    }
  }, [venueId, canManageSettings, purging, hasUnsavedRetentionEdit, purgePin, purgeProgress, eligibleCount, loadRetentionAudit]);

  const eligibleCountLabel = `${eligibleCount}${retentionTruncated ? '+' : ''}`;
  const progressInitialLabel = purgeProgress ? `${purgeProgress.initialEligible}${purgeProgress.truncated ? '+' : ''}` : '';
  const progressRemainingLabel = purgeProgress ? `${purgeProgress.remaining}${purgeProgress.truncated ? '+' : ''}` : '';

  return (
    <section id="id-security" className="cmd-panel scroll-mt-40" aria-labelledby="id-security-heading" data-testid="id-security-settings-panel">
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="id-security-heading" className="font-semibold text-white flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Member ID Security, Waiver &amp; Retention
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Enforce Minimum Age, Front &amp; Back ID Capture, Membership Agreement, Retention Purge, And View ID Access Logs
          </p>
        </div>
        {canManageSettings && (
          <div className="flex items-center gap-2">
            {isDirty && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleReset}
                disabled={saving}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              size="sm"
              data-testid="save-id-security-button"
              onClick={handleSave}
              disabled={disabled || !isDirty}
              className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {saving ? 'Saving...' : 'Save ID Security'}
            </SatinButton>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`px-4 py-2.5 text-xs font-semibold border-b border-[#445E77] ${
            feedback.tone === 'error'
              ? 'bg-[#2A0A0A] text-[#EF4444]'
              : 'bg-[#1054AE]/15 text-[#F2F7FF]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="divide-y divide-[#445E77]">
        {/* 1. Minimum Age Gate */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel} id="id-security-min-age-label">Minimum Enrollment Age</p>
            <p className={s.rowHint}>
              Blocks Member Enrollment Automatically When Scanned Or Entered Date Of Birth Is Under This Age
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0" role="group" aria-labelledby="id-security-min-age-label">
            {[21, 18].map((ageVal) => (
              <SatinChip
                key={ageVal}
                selected={config.minimum_age === ageVal}
                disabled={disabled}
                aria-pressed={config.minimum_age === ageVal}
                data-testid={`id-security-age-${ageVal}`}
                onClick={() => updateField('minimum_age', ageVal)}
                className="min-h-[44px] px-4 text-sm font-semibold"
              >
                {ageVal} Years Old
              </SatinChip>
            ))}
          </div>
        </div>

        {/* 2. Require Front & Back ID Scan */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel}>Require Front &amp; Back ID Scan</p>
            <p className={s.rowHint}>
              Requires Both Front And Back ID Images (Or Passport MRZ Photo Page) Unless A Supervisor Approves A PIN Exception
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.require_front_and_back !== false}
            aria-label="Require Front & Back ID Scan"
            disabled={disabled}
            onClick={() => updateField('require_front_and_back', !(config.require_front_and_back !== false))}
            className={s.switch}
          >
            <span className={s.switchTrack} aria-hidden="true">
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        {/* 3. Require Digital Waiver Signature */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel}>Require A Signed Agreement On Enrollment</p>
            <p className={s.rowHint}>
              New Members Sign The Membership Agreement Before Payment Is Confirmed
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.require_waiver_on_enroll !== false}
            aria-label="Require A Signed Agreement On Enrollment"
            disabled={disabled}
            onClick={() => updateField('require_waiver_on_enroll', !(config.require_waiver_on_enroll !== false))}
            className={s.switch}
          >
            <span className={s.switchTrack} aria-hidden="true">
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        {config.require_waiver_on_enroll !== false && (
          <div className={s.row}>
            <div className={s.rowText}>
              <p className={s.rowLabel} id="id-security-method-label">Where Members Sign</p>
              <p className={s.rowHint}>
                Paper Uses The Printed Form. Both Lets The Desk Choose For Each Player.
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0" role="group" aria-labelledby="id-security-method-label">
              {[['paper', 'Paper'], ['screen', 'Screen'], ['both', 'Both']].map(([value, label]) => (
                <SatinChip
                  key={value}
                  selected={config.waiver_method === value}
                  disabled={disabled}
                  aria-pressed={config.waiver_method === value}
                  data-testid={`waiver-method-${value}`}
                  onClick={() => updateField('waiver_method', value)}
                  className="min-h-[44px] px-4 text-sm font-semibold"
                >
                  {label}
                </SatinChip>
              ))}
            </div>
          </div>
        )}

        {/* 4. Custom Waiver Version & Club Rules Text */}
        <div className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <label htmlFor="id-security-waiver-text" className={s.rowLabel}>
                Your Own Membership Agreement
              </label>
              <p className={s.rowHint}>
                Leave Blank To Use The Standard Agreement With Your House Rules Added. Have Your Lawyer Read It Before You Rely On It.
              </p>
              <p className={s.rowHint}>
                Changing The Wording Asks For New Signatures By Itself. The Version Name Is Only A Label.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <span>Version</span>
              <input
                type="text"
                maxLength={32}
                value={config.waiver_version}
                disabled={disabled}
                aria-label="Waiver Version"
                onChange={(e) => updateField('waiver_version', e.target.value)}
                className="w-24 h-10 px-2.5 cmd-input text-center text-xs font-mono"
              />
            </label>
          </div>
          <textarea
            id="id-security-waiver-text"
            rows={8}
            maxLength={MAX_WAIVER_TEXT}
            value={config.waiver_text}
            disabled={disabled}
            onChange={(e) => updateField('waiver_text', e.target.value)}
            placeholder="The Standard Agreement Is In Use"
            className="w-full px-3 py-2.5 bg-[#040D18] border border-[#5A7590] rounded-lg text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE] resize-y"
          />
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              type="button"
              variant="secondary"
              data-testid="load-standard-agreement"
              disabled={disabled || Boolean(config.waiver_text.trim())}
              onClick={() => updateField('waiver_text', standardMembershipAgreement({ minimumAge: config.minimum_age }))}
              className="min-h-[44px] px-3 text-sm font-medium"
            >
              Edit The Standard Agreement
            </SatinButton>
            <MembershipFormButton label="Preview And Print Form" disabled={isDirty} />
            {isDirty && <span className="text-xs text-[#BDD0E2]">Save First To Print Your Changes.</span>}
          </div>
        </div>

        {/* 5. ID Image Retention Policy */}
        <div className="p-4 space-y-3">
          <div>
            <p className={s.rowLabel} id="id-security-retention-label">ID Image Retention Period</p>
            <p className={s.rowHint}>
              Choose How Long To Retain Stored ID Images After A Member Becomes Inactive Or Expired Before Bulk Purge Eligibility
            </p>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="id-security-retention-label">
            {RETENTION_CHOICES.map((opt) => (
              <SatinChip
                key={String(opt.value)}
                selected={config.id_retention_days === opt.value}
                disabled={disabled}
                aria-pressed={config.id_retention_days === opt.value}
                data-testid={`id-retention-choice-${opt.value === null ? 'keep' : opt.value}`}
                onClick={() => updateField('id_retention_days', opt.value)}
                className="min-h-[44px] sm:min-h-[42px] px-3.5 text-xs font-semibold"
              >
                {opt.label}
              </SatinChip>
            ))}
          </div>
        </div>

        {/* 6. Owner / Manager Bulk Retention Purge */}
        <div className="p-4 space-y-3 bg-[#040D18]/40" data-testid="id-retention-purge-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Trash2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                Owner Bulk ID Retention Purge
              </h3>
              <p className="text-xs text-[#BDD0E2]">
                {serverRetentionDays
                  ? `Active Saved Policy: ${serverRetentionDays} Days - ${eligibleCountLabel} Expired / Inactive Member Record(s) Eligible For ID Image Purge`
                  : 'Save A Retention Period (90 To 730 Days) Above To Enable Bulk Purging Of Expired Inactive Member ID Images'}
              </p>
              {serverRetentionDays && retentionTruncated && (
                <p data-testid="id-retention-truncated-notice" className="text-[11px] text-[#9FB3C8] mt-0.5">
                  Scan Limit Reached - Additional Older Records May Remain After Current Batches Complete
                </p>
              )}
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={auditLoading}
              onClick={loadRetentionAudit}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs"
            >
              {auditLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
              Refresh
            </SatinButton>
          </div>

          {canManageSettings && hasUnsavedRetentionEdit && (
            <div
              role="alert"
              data-testid="id-retention-unsaved-warning"
              className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>Save Your ID Retention Period Change Above Before Running A Bulk Purge.</span>
            </div>
          )}

          {canManageSettings && serverRetentionDays && (
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-end gap-2.5">
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="id-retention-purge-pin" className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                    <Lock className="w-3 h-3" aria-hidden="true" /> Owner / Manager PIN Confirmation
                  </label>
                  <input
                    id="id-retention-purge-pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    value={purgePin}
                    onChange={(e) => {
                      setPurgePin(e.target.value.replace(/\D/g, '').slice(0, 6));
                      setPurgeFeedback(null);
                      setPurgeConfirmOpen(false);
                    }}
                    data-testid="id-retention-purge-pin-input"
                    placeholder="Enter 4-6 Digit Owner Or Manager PIN"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm font-mono tracking-widest text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
                <SatinButton
                  variant="danger"
                  size="sm"
                  type="button"
                  data-testid="id-retention-purge-run-button"
                  disabled={purging || hasUnsavedRetentionEdit || eligibleCount === 0 || !/^\d{4,6}$/.test(purgePin.trim())}
                  onClick={handleRequestRetentionPurge}
                  className="min-h-[44px] px-4 text-xs font-bold shrink-0"
                >
                  {purging ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                  {purging ? 'Purging...' : `Purge Eligible IDs (${eligibleCountLabel})`}
                </SatinButton>
              </div>

              {purgeConfirmOpen && !hasUnsavedRetentionEdit && (
                <div
                  role="alertdialog"
                  aria-label="Confirm Permanent ID Image Purge"
                  data-testid="id-retention-purge-confirm"
                  className="p-3 rounded-lg bg-[#2A0A0A] border border-[#EF4444]/60 space-y-2.5"
                >
                  <div className="flex items-start gap-2 text-xs text-[#F2F7FF]">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-[#FCA5A5]">Confirm Permanent ID Image Purge</p>
                      <p className="text-[#F2F7FF]">
                        Permanently Delete Stored ID Images For {eligibleCountLabel} Expired / Inactive Member Record(s) Older Than Your Saved {serverRetentionDays}-Day Retention Policy? Membership And Financial Records Stay Intact.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      disabled={purging}
                      onClick={() => setPurgeConfirmOpen(false)}
                      className="min-h-[44px] sm:min-h-[40px] px-3 text-xs"
                    >
                      Cancel
                    </SatinButton>
                    <SatinButton
                      variant="danger"
                      size="sm"
                      type="button"
                      disabled={purging}
                      data-testid="id-retention-purge-confirm-button"
                      onClick={() => handleExecuteRetentionPurge({ isContinuation: false })}
                      className="min-h-[44px] sm:min-h-[40px] px-4 text-xs font-bold"
                    >
                      {purging ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                      Confirm Permanent Purge
                    </SatinButton>
                  </div>
                </div>
              )}

              {purgeProgress && purgeProgress.remaining > 0 && !hasUnsavedRetentionEdit && (
                <div
                  data-testid="id-retention-purge-progress"
                  className="p-3 rounded-lg bg-[#0A1829] border border-[#1054AE] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-bold text-[#F2F7FF]">
                      Purged {purgeProgress.purgedTotal} / {progressInitialLabel}
                      {purgeProgress.skippedTotal > 0 ? ` (${purgeProgress.skippedTotal} Skipped)` : ''}
                    </p>
                    <p className="text-[#BDD0E2]">
                      {progressRemainingLabel} Remaining Eligible Record(s) Ready For Next Batch
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <SatinButton
                      variant="danger"
                      size="sm"
                      type="button"
                      data-testid="id-retention-purge-continue-button"
                      disabled={purging || !/^\d{4,6}$/.test(purgePin.trim())}
                      onClick={() => handleExecuteRetentionPurge({ isContinuation: true })}
                      className="min-h-[44px] sm:min-h-[40px] px-3.5 text-xs font-bold"
                    >
                      {purging ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                      {purging ? 'Purging...' : `Continue Next Batch (${progressRemainingLabel})`}
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      disabled={purging}
                      onClick={() => {
                        setPurgeProgress(null);
                        setPurgePin('');
                      }}
                      className="min-h-[44px] sm:min-h-[40px] px-3 text-xs"
                    >
                      Done
                    </SatinButton>
                  </div>
                </div>
              )}
            </div>
          )}

          {purgeFeedback && (
            <div
              role={purgeFeedback.tone === 'error' ? 'alert' : 'status'}
              className={`p-2.5 rounded-lg text-xs font-semibold flex items-center gap-2 ${
                purgeFeedback.tone === 'error'
                  ? 'bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#FCA5A5]'
                  : 'bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]'
              }`}
            >
              {purgeFeedback.tone === 'error'
                ? <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                : <Check className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />}
              <span>{purgeFeedback.text}</span>
            </div>
          )}
        </div>

        {/* 7. ID Access Audit Trail ("Who Viewed Whose ID") */}
        <div className="p-4 space-y-3" data-testid="id-access-audit-trail">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Eye className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                ID Access Audit Trail
              </h3>
              <p className="text-xs text-[#BDD0E2]">
                Recent Owner &amp; Supervisor ID Views, Overrides, Exceptions, Purges, And Roster Exports (Zero Image Data Stored Here)
              </p>
            </div>
          </div>

          {auditError && (
            <div role="alert" className="p-2.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#FCA5A5]">
              {auditError}
            </div>
          )}

          {auditLoading && auditLogs.length === 0 ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
              <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
              <span>Loading ID Access Audit Trail...</span>
            </div>
          ) : auditLogs.length === 0 ? (
            <p className="py-4 text-xs text-[#9FB3C8] text-center bg-[#040D18] rounded-lg border border-[#445E77]/60">
              No ID Access Or Compliance Events Recorded Yet.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto space-y-2">
              {auditLogs.map((entry, idx) => (
                <div
                  key={entry.id || idx}
                  className="p-3 rounded-lg bg-[#040D18] border border-[#445E77]/70 flex flex-wrap items-start justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-[#F2F7FF]">
                        {formatAuditAction(entry.action)}
                      </span>
                      {entry.side && (
                        <span className="px-1.5 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[10px] font-semibold uppercase text-[#BDD0E2]">
                          {entry.side}
                        </span>
                      )}
                      {entry.target_name && (
                        <span className="text-[#BDD0E2]">- {entry.target_name}</span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#9FB3C8]">
                      Staff: {entry.verifier_name || entry.actor_name || 'Staff'}
                      {entry.detail ? ` - ${entry.detail}` : ''}
                    </p>
                  </div>
                  <span className="text-[11px] text-[#9FB3C8] shrink-0 font-mono">
                    {formatAuditTimestamp(entry.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
