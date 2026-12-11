/**
 * Dealer Push-Schedule & Down-Time Fairness Optimizer Panel (#SMARTERDESIGN)
 *
 * Displays:
 * - Room Fairness Score (0-100) with status tier badge and shift KPI summary
 * - Break-Compliance & Skew Alerts highlighting overdue dealers
 * - Interactive Preview Optimal Push plan with projected score delta & mandatory breaks
 * - One-Click Apply Fair Rotation action with in-app confirmation & toast feedback
 * - Per-Dealer Down Distribution table (Total Downs, Premium Downs, Consecutive Downs, Break Status)
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Coffee,
  Eye,
  Play,
  RefreshCw,
  Scale,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  apiData,
  asArray,
  asObject,
  asNumber,
  apiFailed,
  apiError,
  readJson,
} from '../../../lib/commander/apiShape';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';

function getFairnessTone(score) {
  if (score >= 80) {
    return {
      label: 'Balanced',
      textColor: '#5AA9FF',
      borderColor: '#5AA9FF',
      bgColor: '#132A42',
    };
  }
  if (score >= 60) {
    return {
      label: 'Watch',
      textColor: '#22D3EE',
      borderColor: '#22D3EE',
      bgColor: '#132A42',
    };
  }
  return {
    label: 'Needs Rebalance',
    textColor: '#F2F7FF',
    borderColor: '#DC2626',
    bgColor: '#2A0A0A',
  };
}

function formatTierLabel(tier) {
  if (tier === 'premium') return 'Premium';
  if (tier === 'tournament') return 'Tournament';
  return 'Standard';
}

function getTierBadgeStyle(tier) {
  if (tier === 'premium') {
    return {
      borderColor: '#22D3EE',
      color: '#22D3EE',
      backgroundColor: '#132A42',
    };
  }
  if (tier === 'tournament') {
    return {
      borderColor: '#5AA9FF',
      color: '#86DAFF',
      backgroundColor: '#0D192E',
    };
  }
  return {
    borderColor: '#445E77',
    color: '#BDD0E2',
    backgroundColor: '#040D18',
  };
}

function formatDealerStatusLabel(status) {
  if (status === 'dealing') return 'Dealing';
  if (status === 'on_break') return 'On Break';
  if (status === 'off_duty') return 'Off Duty';
  return 'Available';
}

export default function DealerFairnessOptimizerPanel({
  venueId,
  requestConfirm,
  onApplied,
  onClose,
  refreshKey = 0,
}) {
  const [metrics, setMetrics] = useState(null);
  const [recommendedPush, setRecommendedPush] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [businessDate, setBusinessDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [pendingInlineConfirm, setPendingInlineConfirm] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const fetchFairness = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    try {
      const res = await commanderFetch(
        `/api/commander/dealers/fairness?venue_id=${encodeURIComponent(venueId)}`,
        sigOpt
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Dealer Fairness'));
        return;
      }
      setErrorMsg(null);
      const payload = apiData(json);
      setMetrics(asObject(payload.metrics));
      setRecommendedPush(asObject(payload.recommended_push));
      setPolicy(asObject(payload.policy));
      setBusinessDate(typeof payload.business_date === 'string' ? payload.business_date : '');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[DealerFairnessOptimizerPanel] Load error:', err);
      setErrorMsg('Could Not Load Dealer Fairness Metrics');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchFairness(controller.signal);
    const poll = setInterval(() => fetchFairness(controller.signal), 30000);
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [venueId, fetchFairness, refreshKey]);

  useCommanderSync(venueId, () => fetchFairness(), { entities: ['dealers', 'tables', 'games'] });

  const handlePreviewOptimalPush = async () => {
    if (!venueId || previewLoading) return;
    setPreviewLoading(true);
    setErrorMsg(null);
    setPendingInlineConfirm(false);
    try {
      const res = await commanderFetch('/api/commander/dealers/fairness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview_push',
          venue_id: venueId,
          policy: policy || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Optimal Push Preview');
        setErrorMsg(msg);
        setToast({ type: 'error', text: msg });
        return;
      }
      const payload = apiData(json);
      setMetrics(asObject(payload.metrics));
      setRecommendedPush(asObject(payload.recommended_push));
      setPolicy(asObject(payload.policy));
      if (typeof payload.business_date === 'string') setBusinessDate(payload.business_date);
      setShowPreview(true);
      setToast({ type: 'info', text: 'Optimal Fair Push Preview Ready' });
    } catch (err) {
      console.warn('[DealerFairnessOptimizerPanel] Preview error:', err);
      setToast({ type: 'error', text: 'Failed To Preview Optimal Push' });
    } finally {
      setPreviewLoading(false);
    }
  };

  const executeApplyPush = async () => {
    if (!venueId || applying) return;
    const assignments = asArray(recommendedPush?.assignments);
    const breaksRequired = asArray(recommendedPush?.breaks_required);
    if (assignments.length === 0 && breaksRequired.length === 0) {
      setToast({ type: 'error', text: 'No Eligible Dealer Assignments Available' });
      return;
    }

    setApplying(true);
    setPendingInlineConfirm(false);
    setErrorMsg(null);
    try {
      const res = await commanderFetch('/api/commander/dealers/fairness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'apply_push',
          venue_id: venueId,
          assignments,
          breaks_required: breaksRequired,
          policy: policy || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Fair Rotation');
        setErrorMsg(msg);
        setToast({ type: 'error', text: msg });
        return;
      }

      const payload = apiData(json);
      const appliedCount = asNumber(payload.applied_count, assignments.length);
      const successMsg = payload.message
        || `Applied Fair Rotation Across ${appliedCount} ${appliedCount === 1 ? 'Table' : 'Tables'}`;

      broadcastChange('dealers');
      broadcastChange('tables');
      await fetchFairness();
      setToast({ type: 'success', text: successMsg });

      if (typeof onApplied === 'function') {
        onApplied(successMsg, payload);
      }
    } catch (err) {
      console.warn('[DealerFairnessOptimizerPanel] Apply error:', err);
      setToast({ type: 'error', text: 'Failed To Apply Fair Rotation' });
    } finally {
      setApplying(false);
    }
  };

  const handleApplyClick = () => {
    const assignments = asArray(recommendedPush?.assignments);
    const breaksRequired = asArray(recommendedPush?.breaks_required);
    if (assignments.length === 0 && breaksRequired.length === 0) {
      setToast({ type: 'error', text: 'No Eligible Dealer Assignments Available' });
      return;
    }

    const summary = `Apply Fair Rotation Across ${assignments.length} ${assignments.length === 1 ? 'Table' : 'Tables'}${breaksRequired.length > 0 ? ` And Send ${breaksRequired.length} Overdue ${breaksRequired.length === 1 ? 'Dealer' : 'Dealers'} On Break` : ''}?`;

    if (typeof requestConfirm === 'function') {
      requestConfirm(summary, executeApplyPush, {
        confirmLabel: 'Apply Fair Rotation',
        cancelLabel: 'Cancel',
        variant: 'info',
      });
    } else {
      setPendingInlineConfirm(true);
    }
  };

  const fairnessScore = asNumber(metrics?.fairness_score, 100);
  const overdueBreakCount = asNumber(metrics?.overdue_break_count, 0);
  const averageDowns = asNumber(metrics?.average_downs, 0);
  const activeDealerCount = asNumber(metrics?.active_dealer_count, 0);
  const dealerRows = useMemo(() => asArray(metrics?.dealer_metrics), [metrics]);
  const imbalanceAlerts = useMemo(() => asArray(metrics?.imbalance_alerts), [metrics]);

  const previewAssignments = useMemo(() => asArray(recommendedPush?.assignments), [recommendedPush]);
  const previewBreaks = useMemo(() => asArray(recommendedPush?.breaks_required), [recommendedPush]);
  const unassignedTables = useMemo(() => asArray(recommendedPush?.unassigned_tables), [recommendedPush]);
  const projectedScore = asNumber(recommendedPush?.projected_fairness_score, fairnessScore);
  const scoreDelta = projectedScore - fairnessScore;
  const scoreTone = getFairnessTone(fairnessScore);

  const canApply = !applying && !loading && (previewAssignments.length > 0 || previewBreaks.length > 0);

  return (
    <section
      aria-label="Dealer Fairness Optimizer"
      className="rounded-2xl border border-[#2A4560] bg-[#0A1829] p-4 shadow-sm"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Scale className="w-4 h-4 text-[#86DAFF] shrink-0" />
            <h2 className="text-sm font-bold tracking-wide text-[#F2F7FF] uppercase">
              Fairness Optimizer
            </h2>
            <span
              className="inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-bold"
              style={{
                borderColor: scoreTone.borderColor,
                color: scoreTone.textColor,
                backgroundColor: scoreTone.bgColor,
              }}
            >
              {scoreTone.label}
            </span>
            {businessDate && (
              <span className="inline-flex items-center rounded-md border border-[#2A4560] bg-[#040D18] px-2 py-0.5 text-xs font-semibold text-[#9FB3C8]">
                Shift Date: {businessDate}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[#9FB3C8]">
            Balances Premium Table Distribution And Enforces Break Compliance Across Active Dealers
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fetchFairness()}
            disabled={loading}
            aria-label="Refresh Fairness Metrics"
            className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border border-[#2A4560] bg-[#040D18] text-[#BDD0E2] hover:border-[#1981EC] hover:text-[#F2F7FF] disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={handlePreviewOptimalPush}
            disabled={previewLoading || loading}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#38BDF8] bg-[#132A42] px-3.5 py-2 text-xs font-bold text-[#86DAFF] hover:bg-[#0C55C0] hover:text-[#FFFFFF] disabled:opacity-50"
          >
            <Eye className="w-4 h-4 shrink-0" />
            <span>{previewLoading ? 'Calculating Push...' : 'Preview Optimal Push'}</span>
          </button>

          <button
            type="button"
            onClick={handleApplyClick}
            disabled={!canApply}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#1981EC] px-4 py-2 text-xs font-bold text-[#FFFFFF] hover:bg-[#0C55C0] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Play className="w-4 h-4 shrink-0" />
            <span>{applying ? 'Applying Rotation...' : 'Apply Fair Rotation'}</span>
          </button>

          {typeof onClose === 'function' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Fairness Optimizer"
              className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border border-[#2A4560] bg-[#040D18] text-[#9FB3C8] hover:border-[#445E77] hover:text-[#FFFFFF]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Toast / Status Feedback */}
      {toast && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold"
          style={{
            borderColor: toast.type === 'success' ? '#5AA9FF' : toast.type === 'error' ? '#DC2626' : '#22D3EE',
            backgroundColor: toast.type === 'success' ? '#132A42' : toast.type === 'error' ? '#2A0A0A' : '#132A42',
            color: toast.type === 'success' ? '#F2F7FF' : toast.type === 'error' ? '#F2F7FF' : '#86DAFF',
          }}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notice"
            className="p-0.5 text-[#BDD0E2] hover:text-[#FFFFFF]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && !toast && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-[#DC2626] bg-[#2A0A0A] px-3.5 py-2.5 text-xs font-semibold text-[#F2F7FF]"
        >
          {errorMsg}
        </div>
      )}

      {/* Inline Confirmation Fallback When Parent Does Not Supply ConfirmModal */}
      {pendingInlineConfirm && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#22D3EE] bg-[#132A42] px-3.5 py-2.5">
          <div className="text-xs font-semibold text-[#F2F7FF]">
            Confirm Applying Fair Rotation Across {previewAssignments.length} {previewAssignments.length === 1 ? 'Table' : 'Tables'}
            {previewBreaks.length > 0 ? ` And Moving ${previewBreaks.length} Overdue ${previewBreaks.length === 1 ? 'Dealer' : 'Dealers'} To Break` : ''}?
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingInlineConfirm(false)}
              className="min-h-[34px] rounded-lg border border-[#445E77] bg-[#040D18] px-3 py-1 text-xs font-semibold text-[#BDD0E2] hover:text-[#FFFFFF]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={executeApplyPush}
              disabled={applying}
              className="min-h-[34px] rounded-lg bg-[#1981EC] px-3 py-1 text-xs font-bold text-[#FFFFFF] hover:bg-[#0C55C0] disabled:opacity-50"
            >
              Confirm Apply
            </button>
          </div>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3">
          <div className="flex items-center justify-between gap-1 text-xs font-semibold text-[#9FB3C8]">
            <span>Room Fairness Score</span>
            <Scale className="w-3.5 h-3.5 text-[#86DAFF]" />
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-2xl font-extrabold" style={{ color: scoreTone.textColor }}>
              {loading ? '--' : fairnessScore}
            </span>
            <span className="text-xs font-semibold text-[#7F97B0]">/ 100</span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#132A42]">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${Math.max(0, Math.min(100, fairnessScore))}%`,
                backgroundColor: scoreTone.borderColor,
              }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3">
          <div className="flex items-center justify-between gap-1 text-xs font-semibold text-[#9FB3C8]">
            <span>Overdue Breaks</span>
            <Coffee className="w-3.5 h-3.5 text-[#22D3EE]" />
          </div>
          <div
            className="mt-1 text-2xl font-extrabold"
            style={{ color: overdueBreakCount > 0 ? '#DC2626' : '#5AA9FF' }}
          >
            {loading ? '--' : overdueBreakCount}
          </div>
          <div className="mt-1 text-xs text-[#7F97B0]">
            Max {asNumber(policy?.maxConsecutiveDowns, 3)} Consecutive Downs
          </div>
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3">
          <div className="flex items-center justify-between gap-1 text-xs font-semibold text-[#9FB3C8]">
            <span>Average Downs</span>
            <Clock className="w-3.5 h-3.5 text-[#86DAFF]" />
          </div>
          <div className="mt-1 text-2xl font-extrabold text-[#F2F7FF]">
            {loading ? '--' : averageDowns.toFixed(1)}
          </div>
          <div className="mt-1 text-xs text-[#7F97B0]">
            {asNumber(metrics?.total_downs, 0)} Shift Downs Logged
          </div>
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3">
          <div className="flex items-center justify-between gap-1 text-xs font-semibold text-[#9FB3C8]">
            <span>Active Roster</span>
            <Users className="w-3.5 h-3.5 text-[#38BDF8]" />
          </div>
          <div className="mt-1 text-2xl font-extrabold text-[#F2F7FF]">
            {loading ? '--' : activeDealerCount}
          </div>
          <div className="mt-1 text-xs text-[#7F97B0]">
            {previewAssignments.length} Ready For Push
          </div>
        </div>
      </div>

      {/* Break-Compliance & Fairness Alerts */}
      <div className="mt-4">
        <div className="mb-2 flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#9FB3C8] uppercase">
          <ShieldAlert className="w-3.5 h-3.5 text-[#22D3EE]" />
          <span>Break-Compliance Alerts</span>
        </div>

        {imbalanceAlerts.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-[#5AA9FF] bg-[#132A42] px-3.5 py-2.5 text-xs font-semibold text-[#F2F7FF]">
            <CheckCircle2 className="w-4 h-4 text-[#5AA9FF] shrink-0" />
            <span>All Active Dealers Are Within Break Compliance And Fairness Thresholds</span>
          </div>
        ) : (
          <div className="space-y-2">
            {imbalanceAlerts.map((alert, idx) => {
              const isCritical = alert?.severity === 'critical' || alert?.type === 'break_overdue';
              return (
                <div
                  key={`${alert?.type || 'alert'}-${alert?.dealer_id || idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold"
                  style={{
                    borderColor: isCritical ? '#DC2626' : '#22D3EE',
                    backgroundColor: isCritical ? '#2A0A0A' : '#132A42',
                    color: '#F2F7FF',
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle
                      className="w-4 h-4 shrink-0"
                      style={{ color: isCritical ? '#DC2626' : '#22D3EE' }}
                    />
                    <span className="truncate">{alert?.message || 'Fairness Alert'}</span>
                  </div>
                  <span
                    className="shrink-0 rounded px-2 py-0.5 text-[11px] font-bold uppercase"
                    style={{
                      backgroundColor: '#040D18',
                      color: isCritical ? '#DC2626' : '#22D3EE',
                      border: `1px solid ${isCritical ? '#DC2626' : '#22D3EE'}`,
                    }}
                  >
                    {isCritical ? 'Break Overdue' : 'Imbalance'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Optimal Push Preview Section */}
      {showPreview && (
        <div className="mt-4 rounded-xl border border-[#1981EC] bg-[#040D18] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A4560] pb-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold tracking-wider text-[#86DAFF] uppercase">
                Optimal Push Schedule Preview
              </span>
              <span className="inline-flex items-center gap-1 rounded-md border border-[#2A4560] bg-[#0D192E] px-2 py-0.5 text-xs font-bold text-[#F2F7FF]">
                <span>{fairnessScore}</span>
                <ArrowRight className="w-3 h-3 text-[#22D3EE]" />
                <span style={{ color: scoreDelta >= 0 ? '#5AA9FF' : '#22D3EE' }}>
                  {projectedScore}
                </span>
                <span className="text-[#9FB3C8]">Projected Score</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowPreview(false)}
              className="text-xs font-semibold text-[#9FB3C8] hover:text-[#FFFFFF]"
            >
              Hide Preview
            </button>
          </div>

          {previewBreaks.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-xs font-bold text-[#22D3EE] uppercase">
                Mandatory Breaks ({previewBreaks.length})
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {previewBreaks.map((br) => (
                  <div
                    key={br.dealer_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#DC2626] bg-[#2A0A0A] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#FFFFFF] truncate">{br.dealer_name}</div>
                      <div className="text-[#BDD0E2]">{br.reason}</div>
                    </div>
                    <Coffee className="w-4 h-4 text-[#22D3EE] shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-3">
            <div className="mb-1.5 text-xs font-bold text-[#86DAFF] uppercase">
              Recommended Table Assignments ({previewAssignments.length})
            </div>
            {previewAssignments.length === 0 ? (
              <div className="rounded-lg border border-[#2A4560] bg-[#0A1829] px-3 py-3 text-xs text-[#9FB3C8]">
                No Active Tables Available For Assignment
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {previewAssignments.map((item) => {
                  const tierStyle = getTierBadgeStyle(item.table_tier);
                  return (
                    <div
                      key={`${item.dealer_id}-${item.table_number}`}
                      className="rounded-lg border border-[#2A4560] bg-[#0A1829] px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#FFFFFF] truncate">
                          Table {item.table_number} - {item.dealer_name}
                        </span>
                        <span
                          className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase"
                          style={tierStyle}
                        >
                          {formatTierLabel(item.table_tier)}
                        </span>
                      </div>
                      <div className="mt-1 text-[#9FB3C8]">{item.reason}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {unassignedTables.length > 0 && (
            <div className="mt-3 rounded-lg border border-[#22D3EE] bg-[#132A42] px-3 py-2 text-xs font-semibold text-[#F2F7FF]">
              Unassigned Active Tables ({unassignedTables.length}):{' '}
              {unassignedTables.map((t) => `Table ${t.table_number}`).join(', ')}
            </div>
          )}
        </div>
      )}

      {/* Per-Dealer Down Distribution Table */}
      <div className="mt-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-bold tracking-wider text-[#9FB3C8] uppercase">
            Per-Dealer Down Distribution ({dealerRows.length})
          </span>
          <span className="text-xs text-[#7F97B0]">
            Break Policy: {asNumber(policy?.maxConsecutiveDowns, 3)} Downs / {asNumber(policy?.maxMinutesWithoutBreak, 90)} Min
          </span>
        </div>

        {loading && dealerRows.length === 0 ? (
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-6 text-center text-xs text-[#9FB3C8]">
            Loading Dealer Fairness Metrics...
          </div>
        ) : dealerRows.length === 0 ? (
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-6 text-center text-xs text-[#9FB3C8]">
            No Active Dealers Found For Fairness Analysis
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#2A4560] bg-[#040D18]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#2A4560] bg-[#0D192E] text-[#9FB3C8]">
                  <th className="px-3 py-2.5 font-bold">Dealer</th>
                  <th className="px-3 py-2.5 font-bold text-right">Total Downs</th>
                  <th className="px-3 py-2.5 font-bold text-right">Premium Downs</th>
                  <th className="px-3 py-2.5 font-bold text-right">Consecutive Downs</th>
                  <th className="px-3 py-2.5 font-bold text-right">Break Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#132A42]">
                {dealerRows.map((row) => {
                  const isOverdue = row.break_overdue === true;
                  const isOnBreak = row.current_status === 'on_break';
                  const isOffDuty = row.current_status === 'off_duty';

                  return (
                    <tr
                      key={row.dealer_id}
                      className="transition-colors hover:bg-[#0D192E]"
                      style={isOverdue ? { backgroundColor: '#2A0A0A' } : undefined}
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-[#FFFFFF]">{row.dealer_name}</div>
                        <div className="text-[11px] text-[#9FB3C8]">
                          {formatDealerStatusLabel(row.current_status)}
                          {row.last_table_number != null ? ` · Last Table ${row.last_table_number}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-[#F2F7FF]">
                        {asNumber(row.total_downs, 0)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="font-bold text-[#86DAFF]">
                          {asNumber(row.premium_downs, 0)}
                        </span>
                        <span className="ml-1 text-[11px] text-[#7F97B0]">
                          ({asNumber(row.premium_share_pct, 0)}%)
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span
                          className="font-bold"
                          style={{ color: isOverdue ? '#DC2626' : '#F2F7FF' }}
                        >
                          {asNumber(row.consecutive_downs, 0)}
                        </span>
                        <span className="ml-1 text-[11px] text-[#7F97B0]">
                          ({asNumber(row.minutes_since_break, 0)}m)
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {isOverdue ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#DC2626] bg-[#2A0A0A] px-2 py-0.5 text-[11px] font-bold text-[#FFFFFF]">
                            <AlertTriangle className="w-3 h-3 text-[#DC2626]" />
                            Break Overdue
                          </span>
                        ) : isOnBreak ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#22D3EE] bg-[#132A42] px-2 py-0.5 text-[11px] font-bold text-[#22D3EE]">
                            <Coffee className="w-3 h-3" />
                            On Break
                          </span>
                        ) : isOffDuty ? (
                          <span className="inline-flex items-center rounded-md border border-[#445E77] bg-[#0D192E] px-2 py-0.5 text-[11px] font-bold text-[#9FB3C8]">
                            Off Duty
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#5AA9FF] bg-[#132A42] px-2 py-0.5 text-[11px] font-bold text-[#F2F7FF]">
                            <CheckCircle2 className="w-3 h-3 text-[#5AA9FF]" />
                            Compliant
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
