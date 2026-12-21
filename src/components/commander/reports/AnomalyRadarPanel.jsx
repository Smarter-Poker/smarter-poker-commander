/**
 * AI Floor & Cage Anomaly Radar Panel
 *
 * #SMARTERDESIGN collapsible live risk radar displaying:
 *  - Risk Score Gauge (0-100) and Risk Level Badge
 *  - Severity Filter Pills (All, Critical, Warning)
 *  - Actionable Anomaly Cards with Recommended Action callouts
 *  - 1-Click Live Refresh
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Loader2,
  Activity,
} from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const CATEGORY_LABELS = {
  repeated_voids: 'Repeated Voids',
  void_spike: 'Void Spike',
  time_billing_override: 'Time-Billing Override',
  unusual_comp_spike: 'Comp Spike',
  comp_burst: 'Comp Burst',
  pin_lockout: 'PIN Lockout',
  rapid_cashout: 'Rapid Cash-Out',
  cash_variance_pattern: 'Cash Variance',
  off_hours_cage_activity: 'Off-Hours Cage',
  rapid_high_value_adjustments: 'Rapid Adjustments',
  promo_threshold_structuring: 'Promo Structuring',
  jackpot_manual_adjustment: 'Jackpot Adjustment',
  rapid_repeat_high_hand: 'Repeat High Hand',
  comp_print_then_void: 'Comp Print-Then-Void',
};

const PROMO_FRAUD_CATEGORIES = new Set([
  'promo_threshold_structuring',
  'jackpot_manual_adjustment',
  'rapid_repeat_high_hand',
  'comp_print_then_void',
]);

const RISK_LEVEL_LABELS = {
  low: 'Low Risk',
  elevated: 'Elevated Risk',
  high: 'High Risk',
  critical: 'Critical Risk',
};

function formatDetectedTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '';
  }
}

function resolveRiskVisuals(level) {
  switch (level) {
    case 'critical':
      return {
        accent: '#FCA5A5',
        border: '#DC2626',
        badgeBg: '#2A0A0A',
        barColor: '#DC2626',
      };
    case 'high':
      return {
        accent: '#F2F7FF',
        border: '#1054AE',
        badgeBg: '#0D192E',
        barColor: '#F2F7FF',
      };
    case 'elevated':
      return {
        accent: '#F2F7FF',
        border: '#1054AE',
        badgeBg: '#0D192E',
        barColor: '#F2F7FF',
      };
    default:
      return {
        accent: '#F2F7FF',
        border: '#1054AE',
        badgeBg: '#0A1829',
        barColor: '#F2F7FF',
      };
  }
}

const RADAR_SOURCE_LABELS = {
  day_closes: 'Cage Closes',
  time_clock: 'Time Clock',
  thresholds: 'Approval Thresholds',
  comp_logs: 'Comp Logs',
  time_sessions: 'Time Sessions',
  promotion_awards: 'Promotion Awards',
  high_hands: 'High Hands',
  jackpot_ledger: 'Jackpot Ledger',
};

function matchesHighlightedAlert(item, target) {
  if (!item || !target) return false;
  const cleanTarget = String(target).trim().toLowerCase();
  if (!cleanTarget) return false;
  const candidates = [
    item.id,
    item.category,
    item.alert_key,
    item.alert_key ? `anomaly:${item.alert_key}` : null,
    item.category ? `anomaly:${item.category}` : null,
  ]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  return candidates.includes(cleanTarget);
}

/** "Incomplete: Time Clock Unavailable" style note, or '' when every source was read. */
export function radarIncompleteNote(radar) {
  const missing = asArray(radar?.sources_unavailable).map((k) => RADAR_SOURCE_LABELS[k] || 'A Source');
  const parts = [];
  if (missing.length) parts.push(`Incomplete: ${missing.join(', ')} Unavailable`);
  if (radar?.rows_truncated === true) parts.push('Range Too Large To Read In Full');
  return parts.join('. ');
}

export default function AnomalyRadarPanel({
  venueId = null,
  range = 'week',
  compact = false,
  title = 'Floor & Cage Anomaly Radar',
  defaultExpanded = true,
  highlightAlert = '',
  onLoaded = null,
}) {
  const [expanded, setExpanded] = useState(defaultExpanded || Boolean(highlightAlert));
  const [severityFilter, setSeverityFilter] = useState('all'); // all | critical | warning
  const [domainFilter, setDomainFilter] = useState('all'); // all | floor_cage | promo_jackpot
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [radar, setRadar] = useState(null);
  const highlightedCardRef = useRef(null);

  useEffect(() => {
    if (highlightAlert) {
      setExpanded(true);
      setSeverityFilter('all');
      setDomainFilter('all');
    }
  }, [highlightAlert]);

  const fetchRadar = useCallback(async (signal) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({ range: range || 'week' });
      if (venueId) params.set('venue_id', String(venueId));
      const res = await commanderFetch(
        `/api/commander/reports/anomaly-radar?${params.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Anomaly Radar'));
        setRadar(null);
        return;
      }
      const payload = asObject(apiData(json));
      setRadar(payload);
      if (typeof onLoaded === 'function') {
        onLoaded(payload);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Unable To Load Anomaly Radar');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, range, onLoaded]);

  useEffect(() => {
    const controller = new AbortController();
    fetchRadar(controller.signal);
    return () => controller.abort();
  }, [fetchRadar]);

  const riskScore = Math.max(0, Math.min(100, asNumber(radar?.risk_score, 0)));
  const riskLevel = String(radar?.risk_level || 'low').toLowerCase();
  const riskLabel = RISK_LEVEL_LABELS[riskLevel] || 'Low Risk';
  const visuals = resolveRiskVisuals(riskLevel);

  const allAnomalies = useMemo(() => asArray(radar?.anomalies), [radar]);
  const promoFraudCount = useMemo(
    () => allAnomalies.filter((a) => PROMO_FRAUD_CATEGORIES.has(a.category) || PROMO_FRAUD_CATEGORIES.has(a.alert_key)).length,
    [allAnomalies]
  );
  const floorCageCount = useMemo(
    () => allAnomalies.length - promoFraudCount,
    [allAnomalies.length, promoFraudCount]
  );
  const criticalCount = useMemo(
    () => allAnomalies.filter((a) => a.severity === 'critical').length,
    [allAnomalies]
  );
  const warningCount = useMemo(
    () => allAnomalies.filter((a) => a.severity === 'warning').length,
    [allAnomalies]
  );

  const filteredAnomalies = useMemo(() => {
    return allAnomalies.filter((a) => {
      if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
      const isPromoFraud = PROMO_FRAUD_CATEGORIES.has(a.category) || PROMO_FRAUD_CATEGORIES.has(a.alert_key);
      if (domainFilter === 'promo_jackpot' && !isPromoFraud) return false;
      if (domainFilter === 'floor_cage' && isPromoFraud) return false;
      return true;
    });
  }, [allAnomalies, severityFilter, domainFilter]);

  const evaluated = asObject(radar?.evaluated_counts);
  // r3 sweep 2026-12-11: a source the route could not read is named, never
  // scored as zero.
  const incompleteNote = radarIncompleteNote(radar);

  useEffect(() => {
    if (!highlightAlert || loading || !expanded) return;
    if (highlightedCardRef.current && typeof highlightedCardRef.current.scrollIntoView === 'function') {
      highlightedCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightAlert, loading, expanded, filteredAnomalies.length]);

  return (
    <section
      aria-label={title}
      data-anomaly-radar-panel="true"
      className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden text-[#F2F7FF]"
    >
      {/* Header Bar */}
      <div className={`flex flex-wrap items-center justify-between gap-2 ${compact ? 'px-3.5 py-2.5' : 'px-4 py-3.5'} bg-[#0D192E] border-b border-[#445E77]`}>
        <SatinButton
          variant="ghost"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex items-center gap-2.5 text-left min-w-0 basis-full sm:flex-1 min-h-[44px] px-2 py-1.5"
          aria-expanded={expanded}
        >
          <span
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border"
            style={{
              backgroundColor: visuals.badgeBg,
              borderColor: visuals.border,
              color: visuals.accent,
            }}
          >
            {riskScore === 0 ? (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[#FFFFFF] whitespace-normal break-words">{title}</h3>
              {!loading && !errorMsg && (
                <span
                  className="text-xs font-bold px-2 py-0.5 rounded-full border"
                  style={{
                    backgroundColor: visuals.badgeBg,
                    borderColor: visuals.border,
                    color: visuals.accent,
                  }}
                >
                  {riskLabel} ({riskScore}/100)
                </span>
              )}
            </div>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              {loading
                ? 'Scanning Floor & Cage Telemetry...'
                : errorMsg
                  ? errorMsg
                  : `${allAnomalies.length} Active Alert${allAnomalies.length === 1 ? '' : 's'} Across ${asNumber(evaluated.cash_transactions, 0)} Cage & ${asNumber(evaluated.audit_logs, 0)} Audit Events${incompleteNote ? `. ${incompleteNote}` : ''}`}
            </p>
          </div>
        </SatinButton>

        <div className="flex items-center gap-2 shrink-0">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchRadar()}
            disabled={loading}
            aria-label="Refresh Anomaly Radar"
            className="min-h-[44px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#F2F7FF] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse Anomaly Radar' : 'Expand Anomaly Radar'}
            className="min-w-[44px] min-h-[44px] p-2 flex items-center justify-center"
          >
            {expanded ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
          </SatinButton>
        </div>
      </div>

      {/* Expandable Body */}
      {expanded && (
        <div className={`${compact ? 'p-3.5 space-y-3' : 'p-4 space-y-4'}`}>
          {loading ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
              <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
              <span className="text-xs font-semibold">Evaluating Floor &amp; Cage Signals...</span>
            </div>
          ) : errorMsg ? (
            <div className="p-3.5 rounded-lg bg-[#2A0A0A] border border-[#DC2626] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#FCA5A5]">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchRadar()}
                className="min-h-[44px] px-3 py-1.5 text-xs font-bold"
              >
                Retry
              </SatinButton>
            </div>
          ) : (
            <>
              {/* Risk Score Gauge + Severity Filters */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-[#040D18] border border-[#445E77]">
                <div className="flex-1 min-w-[200px] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#BDD0E2] inline-flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      Live Risk Score
                    </span>
                    <span className="font-bold" style={{ color: visuals.accent }}>
                      {riskScore} / 100
                    </span>
                  </div>
                  <div
                    className="w-full h-2.5 rounded-full bg-[#132A42] overflow-hidden"
                    role="progressbar"
                    aria-valuenow={riskScore}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Operational Risk Score"
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(riskScore > 0 ? 6 : 0, riskScore)}%`,
                        backgroundColor: visuals.barColor,
                      }}
                    />
                  </div>
                </div>

                {/* Severity Filter Pills */}
                <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter By Severity">
                  {[
                    { key: 'all', label: `All (${allAnomalies.length})` },
                    { key: 'critical', label: `Critical (${criticalCount})` },
                    { key: 'warning', label: `Warning (${warningCount})` },
                  ].map((pill) => {
                    const active = severityFilter === pill.key;
                    return (
                      <SatinButton
                        key={pill.key}
                        variant={active ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => setSeverityFilter(pill.key)}
                        aria-pressed={active}
                        className="min-h-[44px] px-3 py-1.5 text-xs font-bold"
                      >
                        {pill.label}
                      </SatinButton>
                    );
                  })}
                </div>

                {/* Domain Filter Chips */}
                <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter By Signal Domain">
                  {[
                    { key: 'all', label: `All Domains (${allAnomalies.length})` },
                    { key: 'floor_cage', label: `Floor & Cage (${floorCageCount})` },
                    { key: 'promo_jackpot', label: `Promos & Jackpots (${promoFraudCount})` },
                  ].map((chip) => {
                    const active = domainFilter === chip.key;
                    return (
                      <SatinChip
                        key={chip.key}
                        selected={active}
                        onClick={() => setDomainFilter(chip.key)}
                        className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
                      >
                        {chip.label}
                      </SatinChip>
                    );
                  })}
                </div>
              </div>

              {/* Anomaly Cards */}
              {filteredAnomalies.length === 0 ? (
                <div className="p-4 rounded-lg bg-[#040D18] border border-[#1054AE]/40 flex items-center gap-3">
                  <ShieldCheck className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-bold text-[#FFFFFF]">No Operational Anomalies Detected</p>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">
                      {severityFilter === 'all' && domainFilter === 'all'
                        ? 'Floor, Cage, And Promotion Activity Is Within Configured Compliance Thresholds.'
                        : 'No Alerts Match The Selected Filters.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredAnomalies.map((item) => {
                    const isCritical = item.severity === 'critical';
                    const isHighlighted = matchesHighlightedAlert(item, highlightAlert);
                    const catLabel = CATEGORY_LABELS[item.category] || CATEGORY_LABELS[item.alert_key] || 'Operational Alert';
                    const timeStr = formatDetectedTimestamp(item.detected_at);
                    return (
                      <article
                        key={item.id || `${item.category}-${item.detected_at}`}
                        ref={isHighlighted ? highlightedCardRef : undefined}
                        data-alert-key={item.alert_key || item.category || ''}
                        data-highlighted-alert={isHighlighted ? 'true' : undefined}
                        className={`p-3.5 rounded-lg bg-[#040D18] border space-y-2 transition-shadow ${
                          isHighlighted ? 'ring-2 ring-[#1054AE] shadow-lg shadow-[#1054AE]/20' : ''
                        }`}
                        style={{ borderColor: isHighlighted ? '#1054AE' : (isCritical ? '#DC2626' : '#1054AE') }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className="text-xs font-bold px-2 py-0.5 rounded-full uppercase"
                              style={{
                                backgroundColor: isCritical ? '#2A0A0A' : '#132A42',
                                color: isCritical ? '#FCA5A5' : '#F2F7FF',
                              }}
                            >
                              {isCritical ? 'Critical' : item.severity === 'warning' ? 'Warning' : 'Info'}
                            </span>
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF]">
                              {catLabel}
                            </span>
                            {isHighlighted && (
                              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#0C55C0]/30 border border-[#1054AE] text-[#F2F7FF]">
                                Highlighted Alert
                              </span>
                            )}
                            <h4 className="text-sm font-bold text-[#FFFFFF]">{item.title}</h4>
                          </div>
                          {timeStr && (
                            <span className="text-xs text-[#7F97B0] font-mono">{timeStr}</span>
                          )}
                        </div>
                        <p className="text-xs text-[#BDD0E2] leading-relaxed">{item.detail}</p>
                        {item.recommended_action && (
                          <div className="px-3 py-2 rounded-lg bg-[#0D192E] border border-[#445E77] text-xs">
                            <span className="font-bold text-[#F2F7FF]">Recommended Action: </span>
                            <span className="text-[#F2F7FF]">{item.recommended_action}</span>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
