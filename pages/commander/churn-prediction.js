/**
 * Player Churn Prediction
 * /commander/churn-prediction
 * AI-powered view of players at risk of not returning, with actionable Win-Back Outreach.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  AlertTriangle, Loader2, ChevronDown, ChevronUp, RefreshCw, Search,
  Download, Send, Gift, BellOff, CheckCircle2,
} from 'lucide-react';
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import ReportFreshnessBar from '../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../src/components/commander/reports/ReportEmptyState';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';

const RoomEconomicsWinBackPanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomEconomicsWinBackPanel'),
  { ssr: false }
);
const KpiDrillDownDialog = dynamic(
  () => import('../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const WinBackOfferDialog = dynamic(
  () => import('../../src/components/commander/churn/WinBackOfferDialog'),
  { ssr: false }
);

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  let safe = str;
  if (/^[=+\-@\t\r]/.test(safe)) safe = `'${safe}`;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe !== str) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatAttributionChannel(channel) {
  const key = String(channel || 'in_app').trim().toLowerCase();
  if (key === 'sms') return 'SMS';
  if (key === 'push') return 'Push';
  if (key === 'email') return 'Email';
  if (key === 'in_app') return 'In-App';
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const RISK_STYLES = {
  high: {
    badgeBg: 'bg-[#EF4444]/15',
    badgeTextClass: 'text-[#EF4444]',
    border: 'border-[#EF4444]/40',
    bar: '#EF4444',
    label: 'High Risk',
  },
  medium: {
    badgeBg: 'bg-[#1054AE]/15',
    badgeTextClass: 'text-[#F2F7FF]',
    border: 'border-[#1054AE]/40',
    bar: '#1054AE',
    label: 'Medium Risk',
  },
  low: {
    badgeBg: 'bg-[#1054AE]/15',
    badgeTextClass: 'text-[#F2F7FF]',
    border: 'border-[#445E77]',
    bar: '#1054AE',
    label: 'Low Risk',
  },
};

export default function ChurnPrediction() {
  useEffect(() => { busEmit.sessionStart('commander-churn-prediction'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const [staff, setStaff] = useState(null);
  const [predictions, setPredictions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState('all'); // all | high | medium | low | needs_outreach
  const [sortBy, setSortBy] = useState('risk'); // risk | days | visits
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [toast, setToast] = useState(null);
  const [showRoomEconomics, setShowRoomEconomics] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  // Closed-Loop Tracked Win-Back Outreach & 14-Day Return Attribution state
  const [attribution, setAttribution] = useState(null);
  const [attributionLoading, setAttributionLoading] = useState(false);

  // Unified Win-Back Offer SatinDialog state
  const [offerSentIds, setOfferSentIds] = useState({});
  const [winBackDialogPlayer, setWinBackDialogPlayer] = useState(null);

  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s?.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        setLoading(false);
        return;
      }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchPredictions = useCallback(async (maybeSignal) => {
    if (!staff?.venue_id) return;
    // Guard: only treat arg 1 as AbortSignal when it actually IS an AbortSignal
    // (never pass 'members' entity string or React SyntheticEvent to fetch!)
    const validSignal = maybeSignal && typeof maybeSignal === 'object' && 'aborted' in maybeSignal
      ? maybeSignal
      : undefined;
    setLoading(true);
    try {
      const json = await commanderFetchJSON(
        `/api/commander/ai/churn-prediction?venue_id=${staff.venue_id}&limit=100`,
        validSignal ? { signal: validSignal } : {}
      );
      if (validSignal?.aborted) return;
      if (apiFailed(null, json)) {
        setLoadError(apiError(null, json, 'Churn Predictions'));
        return;
      }
      setLoadError('');
      const payload = apiData(json);
      setPredictions(asArray(payload.predictions));
      setSummary(asObject(payload.summary));
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Churn Predictions');
      console.warn(err);
    } finally {
      if (!validSignal?.aborted) setLoading(false);
    }
  }, [staff?.venue_id]);

  const fetchAttribution = useCallback(async (signal) => {
    if (!staff?.venue_id) return;
    setAttributionLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/analytics/churn-outreach?venue_id=${staff.venue_id}&window_days=14`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        const d = apiData(json);
        if (d && (typeof d.sent_count === 'number' || Array.isArray(d.per_player))) {
          setAttribution(d);
        }
      }
    } catch {
      // Non-fatal: attribution degrades cleanly
    } finally {
      if (!signal?.aborted) setAttributionLoading(false);
    }
  }, [staff?.venue_id]);

  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const controller = new AbortController();
    fetchPredictions(controller.signal);
    fetchAttribution(controller.signal);
    return () => controller.abort();
  }, [staff?.venue_id, fetchPredictions, fetchAttribution]);

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (['all', 'high', 'medium', 'low', 'needs_outreach'].includes(f.filter)) setFilter(f.filter);
    if (['risk', 'days', 'visits'].includes(f.sortBy)) setSortBy(f.sortBy);
    if (typeof f.searchQuery === 'string') setSearchQuery(f.searchQuery);
  };

  const openKpiDrillDown = (tierKey, label, val) => {
    const subset = tierKey === 'all'
      ? predictions
      : predictions.filter((p) => p.risk === tierKey);
    setDrillDown({
      title: `${label} Players Breakdown`,
      subtitle: `Showing Up To 25 Players (${subset.length} Total)`,
      value: String(val),
      columns: ['Player', 'Risk Score', 'Days Away', 'Visits (30d)', 'Outreach'],
      rows: subset.slice(0, 25).map((p) => [
        p.player_name || 'Player',
        String(p.risk_score ?? 0),
        `${p.days_since_visit ?? 0}d`,
        String(p.visits_last_30 ?? 0),
        p.outreach_status ? String(p.outreach_status).replace(/\b\w/g, (c) => c.toUpperCase()) : 'Pending',
      ]),
    });
  };

  // Wrap callback so useCommanderSync entity string ('members') is NEVER forwarded as AbortSignal
  useCommanderSync(staff?.venue_id || '', () => fetchPredictions(), { entities: ['members'] });

  const updateLocalOutreachStatus = (playerId, status) => {
    const nowIso = new Date().toISOString();
    setPredictions(prev => prev.map(p => (
      p.player_id === playerId
        ? {
            ...p,
            outreach_status: status,
            last_outreach_at: status === 'contacted' ? nowIso : p.last_outreach_at,
            snoozed_at: status === 'snoozed' ? nowIso : p.snoozed_at,
          }
        : p
    )));
  };

  const logOutreachActivity = async (player, eventType, message, detail) => {
    if (!staff?.venue_id) return;
    try {
      await commanderFetch('/api/commander/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          event_type: eventType,
          message,
          detail,
          member_id: player.member_id || null,
          metadata: {
            player_id: player.profile_id || null,
            risk_score: player.risk_score,
          },
        }),
      });
    } catch (err) {
      console.warn('Log outreach activity failed:', err);
    }
  };

  const handleMarkStatus = async (player, status) => {
    const isSnooze = status === 'snoozed';
    await logOutreachActivity(
      player,
      isSnooze ? 'churn_snoozed' : 'win_back_outreach',
      isSnooze
        ? `Snoozed Churn Alert For ${player.player_name}`
        : `Marked ${player.player_name} Contacted`,
      `Risk Score ${player.risk_score}`
    );
    updateLocalOutreachStatus(player.player_id, status);
    setToast({
      type: 'success',
      text: isSnooze ? `Snoozed ${player.player_name}` : `Marked ${player.player_name} As Contacted`,
    });
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = predictions.filter(p => {
      if (filter === 'high' && p.risk !== 'high') return false;
      if (filter === 'medium' && p.risk !== 'medium') return false;
      if (filter === 'low' && p.risk !== 'low') return false;
      if (filter === 'needs_outreach' && (p.outreach_status === 'contacted' || p.outreach_status === 'snoozed')) return false;
      if (q) {
        const hay = `${p.player_name || ''} ${p.phone || ''} ${p.email || ''} ${asArray(p.factors).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'days') return (b.days_since_visit || 0) - (a.days_since_visit || 0);
      if (sortBy === 'visits') return (b.total_sessions ?? b.total_sessions_90d ?? 0) - (a.total_sessions ?? a.total_sessions_90d ?? 0);
      return (b.risk_score || 0) - (a.risk_score || 0);
    });
  }, [predictions, filter, sortBy, searchQuery]);

  const handleExportCSV = () => {
    const header = [
      'Player Name', 'Risk Level', 'Risk Score', 'Days Since Visit',
      'Avg Gap Days', 'Visits Last 30d', 'Visits Prev 30d', 'Sessions (12 Mo)',
      'Avg Session Mins', 'Outreach Status', 'Risk Factors',
    ];
    const rows = filtered.map(p => [
      p.player_name || '',
      p.risk || '',
      p.risk_score ?? 0,
      p.days_since_visit ?? 0,
      p.avg_gap_days ?? 0,
      p.visits_last_30 ?? 0,
      p.visits_prev_30 ?? 0,
      p.total_sessions ?? p.total_sessions_90d ?? 0,
      p.avg_session_minutes ?? 0,
      p.outreach_status || 'pending',
      asArray(p.factors).join('; '),
    ].map(csvCell).join(','));
    const csv = `\uFEFF${[header.map(csvCell).join(','), ...rows].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `churn_predictions_${businessDateKey(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ type: 'success', text: 'Churn Predictions CSV Downloaded' });
  };

  return (
    <CommanderLayout title="Churn Prediction" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Churn Prediction"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Player Churn Prediction"
          summary="AI Analysis Of At-Risk Players. Each Player Gets A Risk Level From Their Recent Visit Pattern, With Direct Win-Back Outreach And Welcome-Back Comps."
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <SatinButton
            variant={showRoomEconomics ? 'primary' : 'secondary'}
            size="sm"
            pressed={showRoomEconomics}
            onClick={() => setShowRoomEconomics((prev) => !prev)}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Gift className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Room Economics &amp; VIP Win-Back
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleExportCSV}
            disabled={filtered.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label="Export CSV"
          >
            <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchPredictions()}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Predictions"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </PageBar>

        {toast && (
          <div className="max-w-4xl mx-auto px-4 pt-3">
            <div className={`px-4 py-2.5 rounded-xl text-sm font-medium ${
              toast.type === 'success'
                ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
            }`}>
              {toast.text}
            </div>
          </div>
        )}

        <div className="max-w-4xl mx-auto px-4 py-4 space-y-4">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={attribution?.timezone || venueTimeZone || ''}
            rolloverHour={attribution?.rollover_hour ?? 0}
            onRefresh={() => { fetchPredictions(); fetchAttribution(); }}
            refreshing={loading || attributionLoading}
          />

          <ReportPresetsBar
            venueId={staff?.venue_id}
            reportKey="churn_prediction"
            currentFilters={{ filter, sortBy, searchQuery }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range: 'month' }}
          />

          {showRoomEconomics && staff?.venue_id && (
            <RoomEconomicsWinBackPanel
              venueId={staff.venue_id}
              defaultTab="winback"
              compact
              onClose={() => setShowRoomEconomics(false)}
              onCampaignQueued={(campaign) => {
                const count = Number(campaign?.total_targeted) || 0;
                setToast({
                  type: 'success',
                  text: `Queued VIP Win-Back Campaign For ${count} Players`,
                });
              }}
            />
          )}
          {/* Summary KPI Strip */}
          {summary && !loadError && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { key: 'all', label: 'Analyzed', val: summary.total_players_analyzed ?? 0 },
                { key: 'high', label: 'High Risk', val: summary.high_risk ?? 0 },
                { key: 'medium', label: 'Medium Risk', val: summary.medium_risk ?? 0 },
                { key: 'low', label: 'Low Risk', val: summary.low_risk ?? 0 },
              ].map(c => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                  label={c.label}
                  value={c.val}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${c.label} Players`}
                  onClick={() => openKpiDrillDown(c.key, c.label, c.val)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openKpiDrillDown(c.key, c.label, c.val);
                    }
                  }}
                />
              ))}
            </div>
          )}

          {/* 14-Day Return Attribution Panel */}
          <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3" data-return-attribution-panel="">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#F2F7FF]">
                  14-Day Return Attribution
                </h2>
                <p className="text-xs text-[#BDD0E2]">
                  Closed-Loop Tracking Of Win-Back Offers Matched Against Subsequent Check-Ins And Table Sessions Within 14 Days
                </p>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => fetchAttribution()}
                disabled={attributionLoading}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#F2F7FF] ${attributionLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh Attribution</span>
              </SatinButton>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="bg-[#132A42]/60 border border-[#445E77]/60 rounded-xl p-3 text-center">
                <p className="text-lg font-bold text-[#F2F7FF]">{asNumber(attribution?.sent_count, 0)}</p>
                <p className="text-xs text-[#BDD0E2]">Offers Sent</p>
              </div>
              <div className="bg-[#132A42]/60 border border-[#445E77]/60 rounded-xl p-3 text-center">
                <p className="text-lg font-bold text-[#F2F7FF]">{asNumber(attribution?.returned_count, 0)}</p>
                <p className="text-xs text-[#BDD0E2]">Returned (14d)</p>
              </div>
              <div className="bg-[#132A42]/60 border border-[#445E77]/60 rounded-xl p-3 text-center">
                <p className="text-lg font-bold text-[#F2F7FF]">{asNumber(attribution?.conversion_rate_pct, 0)}%</p>
                <p className="text-xs text-[#BDD0E2]">Return Conversion</p>
              </div>
            </div>

            {asArray(attribution?.per_player).length > 0 ? (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {asArray(attribution?.per_player).slice(0, 12).map((row, idx) => (
                  <div
                    key={row.outreach_id || `${row.player_id}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#132A42]/50 border border-[#445E77]/50 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[#F2F7FF] truncate">
                        {row.player_name}
                        {row.offer_code ? <span className="ml-2 text-[#F2F7FF] font-mono">[{row.offer_code}]</span> : null}
                        {row.comp_credited && Number(row.comp_amount) > 0 ? (
                          <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] font-semibold">
                            +${Number(row.comp_amount).toFixed(0)} Comp
                          </span>
                        ) : null}
                      </p>
                      <p className="text-[#93A9C0] truncate">
                        {row.offer_title} · {formatAttributionChannel(row.channel)}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      {row.returned ? (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full font-semibold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                          Returned In {row.days_to_return ?? 0}d
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full font-semibold bg-[#132A42] text-[#BDD0E2] border border-[#445E77]">
                          Awaiting Return
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#93A9C0] text-center py-2">
                No Tracked Win-Back Offers Logged Yet. Send A Win-Back Offer Below To Begin 14-Day Return Attribution.
              </p>
            )}
          </div>

          <CobaltSection title="Find Players For Outreach" actions={
            <span className="text-xs text-[#BDD0E2]" role="status">{filtered.length} Of {predictions.length} Players</span>
          }>
          {/* Search, Sort & Risk Filter */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search Players Or Risk Factors..."
                aria-label="Search Players"
                className="w-full pl-9 pr-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
              />
            </div>
            <select
              value={sortBy}
              onChange={e => setSortBy(e.target.value)}
              aria-label="Sort Players"
              className="px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
            >
              <option value="risk">Sort By Risk Score</option>
              <option value="days">Sort By Days Away</option>
              <option value="visits">Sort By Sessions (12 Mo)</option>
            </select>
          </div>

          <div className="flex gap-2 overflow-x-auto pt-3 pb-1" role="group" aria-label="Player Risk Filters">
            {[
              { v: 'all', l: 'All Players' },
              { v: 'high', l: 'High Risk' },
              { v: 'medium', l: 'Medium Risk' },
              { v: 'low', l: 'Low Risk' },
              { v: 'needs_outreach', l: 'Needs Outreach' },
            ].map(f => (
              <SatinChip
                key={f.v}
                selected={filter === f.v}
                tone={f.v === 'high' ? 'danger' : 'default'}
                onClick={() => setFilter(f.v)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
              >
                {f.l}
              </SatinChip>
            ))}
          </div>

          </CobaltSection>

          {/* List */}
          {loading ? (
            <div className="flex justify-center py-16">
              <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchPredictions()} />
          ) : filtered.length === 0 ? (
            predictions.length === 0 ? (
              <ReportEmptyState
                id="churn-prediction-empty"
                icon={AlertTriangle}
                title="No Player Has Two Or More Sessions In The Last 12 Months Yet."
                description="Churn Risk Scoring Begins Automatically Once Club Members Record Multiple Visits So The Model Can Compare Each Regular's Cadence."
                steps={[
                  'Enroll Players In The Member Directory And Check Them In On Each Visit.',
                  'Track Table Sessions Or Buy-Ins Over Time To Establish Visit Gaps.',
                  'Return Here To Launch 1-Tap Win-Back Offers With 14-Day Return Attribution.',
                ]}
                actionLabel="Open Member Directory"
                actionHref="/commander/members"
              />
            ) : (
              <ReportEmptyState
                id="churn-prediction-filtered-empty"
                icon={Search}
                compact
                title="No Players Match The Search Or Filter."
                description="Try Clearing Your Search Query Or Selecting All Players."
                actionLabel="Clear Filters"
                onAction={() => { setFilter('all'); setSearchQuery(''); }}
              />
            )
          ) : (
            <div className="space-y-2.5">
              {filtered.map(p => {
                const rc = RISK_STYLES[p.risk] || RISK_STYLES.low;
                const factors = asArray(p.factors);
                const isExpanded = expandedId === p.player_id;
                const offerSentAmt = offerSentIds[p.player_id];
                const isAtRisk = p.risk === 'high' || p.risk === 'medium';
                return (
                  <div
                    key={p.player_id}
                    className={`bg-[#0A1829] rounded-xl border ${rc.border} overflow-hidden`}
                  >
                    <div className="p-3.5 flex flex-wrap sm:flex-nowrap items-center gap-3 hover:bg-[#132A42]/40 transition-colors">
                      <SatinButton
                        variant="ghost"
                        onClick={() => setExpandedId(isExpanded ? null : p.player_id)}
                        className="w-full sm:w-auto sm:flex-1 min-w-0 flex items-center justify-start gap-3 text-left border-0"
                      >
                        <div className={`w-11 h-11 rounded-full ${rc.badgeBg} flex items-center justify-center shrink-0`}>
                          <span className={`text-sm font-extrabold ${rc.badgeTextClass}`}>{p.risk_score}</span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-sm text-white truncate">{p.player_name}</span>
                            {offerSentAmt !== undefined && (
                              <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] font-semibold">
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                {offerSentAmt > 0 ? `Offer Sent ($${offerSentAmt})` : 'Offer Sent'}
                              </span>
                            )}
                            {offerSentAmt === undefined && p.outreach_status === 'contacted' && (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] font-semibold">
                                Contacted
                              </span>
                            )}
                            {p.outreach_status === 'snoozed' && (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] font-semibold">
                                Snoozed
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#BDD0E2] flex flex-wrap gap-3 mt-0.5">
                            <span>{p.days_since_visit}d Ago</span>
                            <span>{p.visits_last_30} Visits/30d</span>
                            {p.membership_tier && <span className="text-[#F2F7FF] capitalize">{p.membership_tier}</span>}
                          </div>
                        </div>
                      </SatinButton>

                      <div className="flex items-center gap-2 shrink-0 ml-auto">
                        {isAtRisk && (
                          <SatinButton
                            variant={offerSentAmt !== undefined ? 'secondary' : 'primary'}
                            size="sm"
                            onClick={() => setWinBackDialogPlayer(p)}
                            className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Gift className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{offerSentAmt !== undefined ? 'Offer Sent' : 'Send Win-Back Offer'}</span>
                          </SatinButton>
                        )}
                        <span className={`text-xs font-bold px-2.5 py-1 rounded-lg ${rc.badgeBg} ${rc.badgeTextClass}`}>
                          {rc.label}
                        </span>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setExpandedId(isExpanded ? null : p.player_id)}
                          aria-label={isExpanded ? 'Collapse Player Details' : 'Expand Player Details'}
                          className="min-h-[44px] min-w-[44px] p-1.5 flex items-center justify-center"
                        >
                          {isExpanded
                            ? <ChevronUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                            : <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />}
                        </SatinButton>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-4 pb-4 pt-3 border-t border-[#445E77]/60 space-y-3">
                        {/* Risk progress bar */}
                        <div className="h-2 bg-[#132A42] rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{ width: `${Math.min(100, p.risk_score || 0)}%`, backgroundColor: rc.bar }}
                          />
                        </div>

                        {/* Metric tiles */}
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { label: 'Last Visit', val: `${p.days_since_visit}d Ago` },
                            { label: 'Avg Gap', val: `${p.avg_gap_days}d` },
                            { label: 'Sessions (12 Mo)', val: p.total_sessions ?? p.total_sessions_90d },
                          ].map(s => (
                            <div key={s.label} className="text-center p-2.5 bg-[#132A42]/60 rounded-lg">
                              <div className="text-sm font-bold text-white">{s.val}</div>
                              <div className="text-xs text-[#BDD0E2]">{s.label}</div>
                            </div>
                          ))}
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div className={`p-2.5 rounded-lg text-center ${
                            p.visits_last_30 < p.visits_prev_30 ? 'bg-[#EF4444]/10' : 'bg-[#1054AE]/10'
                          }`}>
                            <div className="text-xs text-[#BDD0E2]">Last 30d</div>
                            <div className={`text-lg font-extrabold ${
                              p.visits_last_30 < p.visits_prev_30 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                            }`}>
                              {p.visits_last_30}
                            </div>
                          </div>
                          <div className="p-2.5 bg-[#132A42]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Prev 30d</div>
                            <div className="text-lg font-extrabold text-white">{p.visits_prev_30}</div>
                          </div>
                          <div className="p-2.5 bg-[#132A42]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Avg Session</div>
                            <div className="text-lg font-extrabold text-white">{p.avg_session_minutes}m</div>
                          </div>
                        </div>

                        {/* Risk factors */}
                        {factors.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-xs font-bold text-[#BDD0E2]">Risk Factors</div>
                            {factors.map((f, i) => (
                              <div key={i} className="flex items-center gap-2 text-sm text-[#F2F7FF]">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: rc.bar }} />
                                <span>{f}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Actionable Win-Back Bar */}
                        <div className="pt-2 border-t border-[#445E77]/50 flex flex-wrap gap-2">
                          <SatinButton
                            variant="primary"
                            size="sm"
                            onClick={() => setWinBackDialogPlayer(p)}
                            className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Send className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Send Win-Back Offer</span>
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => handleMarkStatus(p, 'contacted')}
                            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Mark Contacted
                          </SatinButton>
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            onClick={() => handleMarkStatus(p, 'snoozed')}
                            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                            Snooze
                          </SatinButton>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {winBackDialogPlayer && staff?.venue_id && (
          <WinBackOfferDialog
            open={Boolean(winBackDialogPlayer)}
            player={winBackDialogPlayer}
            venueId={staff.venue_id}
            onClose={() => setWinBackDialogPlayer(null)}
            onSuccess={({ player, compAmount: sentAmt, sentCount, partialWarning, message: okMsg }) => {
              if (sentCount > 0 || sentAmt > 0) {
                if (sentCount > 0) {
                  setOfferSentIds((prev) => ({ ...prev, [player.player_id]: sentAmt }));
                  updateLocalOutreachStatus(player.player_id, 'contacted');
                }
                fetchAttribution();
              }
              setToast({
                type: partialWarning ? 'error' : 'success',
                text: partialWarning || okMsg,
              });
            }}
          />
        )}
        {drillDown && (
          <KpiDrillDownDialog
            open={Boolean(drillDown)}
            onClose={() => setDrillDown(null)}
            title={drillDown?.title}
            subtitle={drillDown?.subtitle}
            value={drillDown?.value}
            columns={drillDown?.columns}
            rows={drillDown?.rows}
          />
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
