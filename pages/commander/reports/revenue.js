/**
 * Revenue Report
 * /commander/reports/revenue
 * Breakdown: Time Billing, Membership Sales, Tournament Fees & Add-Ons, Payment Split, Comps,
 * Stacked Daily Revenue Chart (venue timezone), Custom Date Range, CSV & Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Loader2, RefreshCw, Download, Printer, Banknote, DollarSign,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import useGroupSummary from '../../../src/hooks/useGroupSummary';
import { cashTxPaymentMethodLabel } from '../../../src/lib/commander/paymentMethods';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import RestrictedLeagueEscrowCard from '../../../src/components/commander/reports/RestrictedLeagueEscrowCard';
import { GroupScopeToggle } from '../../../src/components/commander/reports/GroupScopeToggle';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const GroupComparisonPanel = dynamic(
  () => import('../../../src/components/commander/reports/GroupComparisonPanel'),
  { ssr: false }
);

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 Days' },
  { value: 'month', label: '30 Days' },
  { value: 'quarter', label: '90 Days' },
  { value: 'custom', label: 'Custom' },
];

const COMP_CATEGORY_LABELS = {
  free_food: 'Food & Beverage',
  free_time: 'Free Time',
  free_membership: 'Free Membership',
  free_chips: 'Free Chips',
  cash_bonus: 'Cash Bonus',
  promo_credit: 'Promo Credit',
  tournament_entry: 'Tournament Entry',
  auto_hourly: 'Seat-Time Auto-Comp',
  food_beverage: 'Food & Beverage',
  merchandise: 'Merchandise',
  other: 'Other',
};

// Unknown category keys still read as words, never as raw snake_case.
function compCategoryLabel(cat) {
  if (COMP_CATEGORY_LABELS[cat]) return COMP_CATEGORY_LABELS[cat];
  return String(cat || 'Other').split('_').filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function fmt(n) {
  return '$' + asNumber(n, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// A cost reads "-$12.00"; no cost reads "$0.00", never "-$0.00".
function fmtCost(n) {
  const v = Math.abs(asNumber(n, 0));
  return v > 0 ? `-${fmt(v)}` : fmt(0);
}

// "final_table" reads "Final Table".
function statusLabel(status) {
  return String(status || 'Scheduled').split('_').filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export default function RevenueReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-revenue'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [range, setRange] = useState('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  // Pick up ?range= / ?start= / ?end= from Reports Hub navigation
  useEffect(() => {
    if (!router.isReady) return;
    const qRange = String(router.query.range || '');
    if (RANGES.some((r) => r.value === qRange)) setRange(qRange);
    if (isDateKey(String(router.query.start || ''))) setCustomStart(String(router.query.start));
    if (isDateKey(String(router.query.end || ''))) setCustomEnd(String(router.query.end));
  }, [router.isReady, router.query.range, router.query.start, router.query.end]);

  useEffect(() => {
    if (today) {
      setCustomEnd((prev) => prev || today);
      setCustomStart((prev) => prev || addDaysToKey(today, -29));
    }
  }, [today]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    setStaffChecked(true);
  }, []);

  // A custom range is only sent once both dates are real and in order. The
  // early return used to leave `loading` true after an aborted request, so
  // clearing a date mid-load left the spinner up for good, and a reversed
  // range came back as a server error with a Retry that could never succeed.
  const rangeError = range !== 'custom'
    ? ''
    : (!isDateKey(customStart) || !isDateKey(customEnd))
      ? 'Choose A Start Date And An End Date'
      : customStart > customEnd
        ? 'Start Date Must Be On Or Before End Date'
        : '';

  // `silent` refreshes (live room events) keep the report on screen instead of
  // swapping it for a spinner on every table, waitlist or cashier event.
  const fetchData = useCallback(async (signal, { silent = false } = {}) => {
    if (!staffChecked) return;
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }
    if (rangeError) {
      setData(null);
      setLoadError('');
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ venue_id: String(venueId), range });
      if (range === 'custom') {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await commanderFetch(`/api/commander/reports/revenue?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setData(null);
        setLoadError(apiError(res, json, 'Revenue Report'));
        return;
      }
      setData(apiData(json));
      setDataAsOf(new Date().toISOString());
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setData(null);
      setLoadError('Could Not Load Revenue Report');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, venueId, range, customStart, customEnd, rangeError]);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => controller.abort();
  }, [fetchData]);

  useCommanderSync(venueId || '', () => fetchData(undefined, { silent: true }), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  const groupState = useGroupSummary({
    enabled: Boolean(venueId),
    range,
    customStart,
    customEnd,
    rangeError,
  });

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (RANGES.some((r) => r.value === f.range)) setRange(f.range);
    if (isDateKey(String(f.customStart || ''))) setCustomStart(String(f.customStart));
    if (isDateKey(String(f.customEnd || ''))) setCustomEnd(String(f.customEnd));
    if (f.scope === 'group' && groupState.authorizedVenueCount > 1) {
      groupState.setScope('group');
    } else if (f.scope === 'venue') {
      groupState.setScope('venue');
    }
  };

  const totals = asObject(data?.totals);
  const tb = asObject(data?.time_billing);
  const mb = asObject(data?.memberships);
  const tn = asObject(data?.tournaments);
  const comps = asObject(data?.comps);
  const paymentSplit = asObject(data?.payment_split);
  const dailyChart = asArray(data?.daily_chart);
  const tournamentsList = asArray(tn.tournaments);
  const leagueEscrow = asObject(data?.league_escrow);
  const liveLeagueEscrow = asObject(leagueEscrow.cumulative || leagueEscrow);

  const maxDaily = dailyChart.reduce((m, d) => {
    const total = asNumber(d.total_revenue, asNumber(d.time_revenue) + asNumber(d.membership_revenue) + asNumber(d.tournament_fees));
    return Math.max(m, total, asNumber(d.comps_cost));
  }, 1);

  const rangeLabel = range === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === range)?.label || '30 Days');

  const openStreamDrillDown = (streamKey) => {
    if (streamKey === 'time') {
      setDrillDown({
        title: 'Time Billing Breakdown',
        subtitle: `Period: ${rangeLabel}`,
        value: fmt(totals.time_revenue),
        columns: ['Date', 'Time Sales'],
        rows: dailyChart.filter((d) => asNumber(d.time_revenue) !== 0).map((d) => [d.date, fmt(d.time_revenue)]),
        footnote: `${asNumber(tb.sessions)} Sessions · ${Math.round(asNumber(tb.total_minutes) / 60)} Hours Billed`,
      });
    } else if (streamKey === 'memberships') {
      setDrillDown({
        title: 'Membership Sales Breakdown',
        subtitle: `Period: ${rangeLabel}`,
        value: fmt(totals.membership_revenue),
        columns: ['Date', 'Membership Sales'],
        rows: dailyChart.filter((d) => asNumber(d.membership_revenue) !== 0).map((d) => [d.date, fmt(d.membership_revenue)]),
        footnote: `${asNumber(mb.count)} Sales · Avg ${fmt(mb.avg_per_sale)} Per Sale`,
      });
    } else if (streamKey === 'tournaments') {
      setDrillDown({
        title: 'Tournament House Fees Breakdown',
        subtitle: `Period: ${rangeLabel}`,
        value: fmt(totals.tournament_fees),
        columns: ['Tournament', 'Entries', 'Fees Collected', 'Status'],
        rows: tournamentsList.map((evt) => [evt.name, String(asNumber(evt.entries)), fmt(evt.fees_collected), statusLabel(evt.status)]),
      });
    } else if (streamKey === 'prize_pools') {
      setDrillDown({
        title: 'Tournament Prize Pools (Pass-Through)',
        subtitle: `Period: ${rangeLabel}`,
        value: fmt(totals.tournament_prize_pools),
        columns: ['Tournament', 'Buy-In', 'Entries', 'Prize Pool'],
        rows: tournamentsList.map((evt) => [evt.name, fmt(evt.buyin), String(asNumber(evt.entries)), fmt(evt.prize_pool)]),
        footnote: 'Prize Pools Are Player Funds Paid Out To Winners And Excluded From House Revenue.',
      });
    } else if (streamKey === 'comps') {
      const catRows = Object.entries(asObject(comps.by_category))
        .sort((a, b) => b[1] - a[1])
        .map(([cat, amt]) => [compCategoryLabel(cat), fmt(amt)]);
      setDrillDown({
        title: 'Comp Cost Breakdown',
        subtitle: `Period: ${rangeLabel}`,
        value: fmtCost(totals.comps_net),
        columns: ['Category', 'Net Amount'],
        rows: catRows.length > 0 ? catRows : [
          ['Comps Issued', fmt(totals.comps_issued)],
          ['Comps Voided', fmt(totals.comps_voided)],
          ['Net Comp Cost', fmt(totals.comps_net)],
        ],
        footnote: `${asNumber(comps.count)} Issued · ${asNumber(comps.void_count)} Voided`,
      });
    }
  };

  // Only the period on screen is exported: while a new period loads, `data`
  // still holds the previous one under the new label.
  const canExport = Boolean(data) && !loading && !loadError && !rangeError;

  const handleExportCsv = () => {
    if (!canExport) return;
    downloadCsv({
      filename: `revenue-report-${range}-${today || 'export'}.csv`,
      sections: [
        {
          title: `Revenue Summary (${rangeLabel})`,
          headers: ['Stream', 'Amount'],
          rows: [
            ['Total House Revenue', fmt(totals.total_revenue)],
            ['Time Billing', fmt(totals.time_revenue)],
            ['Membership Sales', fmt(totals.membership_revenue)],
            ['Tournament House Fees', fmt(totals.tournament_fees)],
            ['Comps Issued', fmt(totals.comps_issued)],
            ['Comps Voided', fmt(totals.comps_voided)],
            ['Net Comps', fmt(totals.comps_net)],
            ['Net After Comps', fmt(totals.net_after_comps)],
            ['Tournament Prize Pools (Pass-Through)', fmt(totals.tournament_prize_pools)],
            ['Restricted League Escrow Liability (Non-House Funds)', fmt(liveLeagueEscrow.restricted_escrow_balance)],
          ],
        },
        {
          title: 'Daily Revenue Breakdown',
          headers: ['Date', 'Time Sales', 'Memberships', 'Tournament Fees', 'Total House Revenue', 'Comps Cost', 'Net Revenue'],
          rows: dailyChart.map((d) => [
            d.date,
            fmt(d.time_revenue),
            fmt(d.membership_revenue),
            fmt(d.tournament_fees),
            fmt(d.total_revenue),
            fmt(d.comps_cost),
            fmt(d.net_revenue),
          ]),
        },
      ],
    });
  };

  const handlePrint = () => {
    if (!canExport) return;
    openPrintReport({
      title: 'Revenue Report',
      subtitle: `Period: ${rangeLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Total House Revenue', value: fmt(totals.total_revenue) },
        { label: 'Time Sales', value: fmt(totals.time_revenue) },
        { label: 'Memberships', value: fmt(totals.membership_revenue) },
        { label: 'Net After Comps', value: fmt(totals.net_after_comps) },
      ],
      sections: [
        {
          title: 'Revenue Streams',
          headers: ['Category', 'Volume', 'Amount'],
          rows: [
            ['Time Billing', `${asNumber(tb.sessions)} Sessions`, fmt(totals.time_revenue)],
            ['Membership Sales', `${asNumber(mb.count)} Sales`, fmt(totals.membership_revenue)],
            ['Tournament Fees', `${asNumber(tn.entries)} Entries / ${asNumber(tn.rebuys)} Rebuys`, fmt(totals.tournament_fees)],
            ['Net Comps', `${asNumber(comps.count)} Issued`, fmtCost(totals.comps_net)],
            { className: 'total', cells: ['Net Revenue After Comps', '', fmt(totals.net_after_comps)] },
          ],
        },
        {
          title: 'Daily Breakdown',
          headers: ['Date', 'Time', 'Memberships', 'Tourney Fees', 'Total', 'Comps'],
          rows: dailyChart.map((d) => [
            d.date,
            fmt(d.time_revenue),
            fmt(d.membership_revenue),
            fmt(d.tournament_fees),
            fmt(d.total_revenue),
            fmt(d.comps_cost),
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Revenue Report" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Revenue"
        description="Club Commander Poker Room Revenue Report."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Revenue Report"
          summary="Total House Revenue Broken Down By Time Billing, Memberships, Tournament Fees, Payment Methods, And Comps. Choose A Preset Period Or Custom Dates, Then Export CSV Or Print."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {data && (
              <>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleExportCsv}
                  disabled={!canExport}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handlePrint}
                  disabled={!canExport}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" aria-hidden="true" /> Print
                </SatinButton>
              </>
            )}
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchData()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Revenue Report"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        <CobaltSection title="Reporting Period & Scope" className="mx-4 my-3" data-report-filters="">
          <div className="space-y-3">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <SatinChip
                key={r.value}
                selected={range === r.value}
                onClick={() => setRange(r.value)}
                className="flex-1 justify-center min-w-[76px] min-h-[44px] py-2.5 px-3 text-xs font-semibold whitespace-nowrap"
              >
                {r.label}
              </SatinChip>
            ))}
          </div>

          {range === 'custom' && (
            <div className="flex flex-wrap items-center gap-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>Start Date</span>
                <input
                  type="date"
                  value={customStart}
                  max={customEnd || today || undefined}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </label>
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>End Date</span>
                <input
                  type="date"
                  value={customEnd}
                  min={customStart || undefined}
                  max={today || undefined}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </label>
              {rangeError && <p role="alert" className="w-full text-xs font-semibold text-[#FCA5A5]">{rangeError}</p>}
            </div>
          )}

          <GroupScopeToggle
            scope={groupState.scope}
            onChangeScope={groupState.setScope}
            authorizedVenueCount={groupState.authorizedVenueCount}
          />

          <ReportFreshnessBar
            asOf={groupState.scope === 'group' ? (groupState.groupData?.generated_at || dataAsOf) : dataAsOf}
            timeZone={data?.range?.timezone || groupState.primaryTimeZone || venueTimeZone || ''}
            rolloverHour={groupState.rolloverHour}
            onRefresh={() => (groupState.scope === 'group' ? groupState.refreshGroup() : fetchData())}
            refreshing={groupState.scope === 'group' ? groupState.groupLoading : loading}
          />

          <ReportPresetsBar
            venueId={venueId}
            reportKey="revenue"
            currentFilters={{ range, customStart, customEnd, scope: groupState.scope }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range, start: customStart, end: customEnd, disabled: Boolean(rangeError) }}
          />
        </div>
        </CobaltSection>

        {groupState.scope === 'group' ? (
          <div className="px-4 pb-8">
            <GroupComparisonPanel
              groupData={groupState.groupData}
              loading={groupState.groupLoading}
              error={groupState.groupError}
              focus="revenue"
              onDownloadJournalCsv={groupState.downloadGroupJournalCsv}
              downloadingCsv={groupState.downloadingCsv}
            />
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchData()} />
        ) : !data ? null : (
          <div className="px-4 pb-8 space-y-4">
            {/* Total Hero */}
            <div className="cmd-panel rounded-2xl p-5 text-center">
              <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Total House Revenue</p>
              <p className="text-3xl sm:text-4xl font-bold text-white break-words">{fmt(totals.total_revenue)}</p>
              <p className="text-sm text-[#BDD0E2] mt-1">Net After Comps: {fmt(totals.net_after_comps)}</p>
            </div>

            {/* Stream Cards */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { key: 'time', label: 'Time Billing', value: totals.time_revenue, sub: `${asNumber(tb.sessions)} Sessions`, sub2: `${Math.round(asNumber(tb.total_minutes) / 60)}h Billed`, color: '#F2F7FF' },
                { key: 'memberships', label: 'Membership Sales', value: totals.membership_revenue, sub: `${asNumber(mb.count)} Memberships`, sub2: `Avg ${fmt(mb.avg_per_sale)}`, color: '#F2F7FF' },
                { key: 'tournaments', label: 'Tournament Fees', value: totals.tournament_fees, sub: `${asNumber(tn.count)} ${asNumber(tn.count) === 1 ? 'Event' : 'Events'} (${asNumber(tn.events_run)} Run)`, sub2: `${asNumber(tn.entries)} Entries / ${asNumber(tn.rebuys)} Rebuys`, color: '#F2F7FF' },
                { key: 'prize_pools', label: 'Prize Pools (Pass-Through)', value: totals.tournament_prize_pools, sub: `${asNumber(tn.addons)} Add-Ons Included`, sub2: 'Paid To Players', color: '#F2F7FF' },
                { key: 'comps', label: 'Comps (Net)', value: totals.comps_net, sub: `${fmt(totals.comps_issued)} Issued`, sub2: `${fmt(totals.comps_voided)} Voided`, color: '#EF4444', neg: true },
              ].map((c) => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                  label={c.label}
                  value={c.neg ? fmtCost(c.value) : fmt(c.value)}
                  color={c.color}
                  labelFirst
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${c.label} Breakdown`}
                  onClick={() => openStreamDrillDown(c.key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openStreamDrillDown(c.key);
                    }
                  }}
                  footer={
                    <>
                      <p className="text-xs text-[#BDD0E2] mt-1">{c.sub}</p>
                      <p className="text-xs text-[#93A9C0]">{c.sub2}</p>
                    </>
                  }
                />
              ))}
            </div>

            {/* Segregated Non-House Custodial League Escrow Liability */}
            <RestrictedLeagueEscrowCard escrow={data?.league_escrow} periodLabel={rangeLabel} />

            {/* Payment Method Split */}
            {Object.keys(paymentSplit).length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
                  <Banknote className="w-4 h-4 text-[#F2F7FF]" /> Payment Method Split (Time & Memberships)
                </h2>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                  {Object.entries(paymentSplit)
                    .sort((a, b) => b[1] - a[1])
                    .map(([method, amount]) => (
                      <CommanderMetricCard
                        key={method}
                        className="p-3.5 text-xl"
                        label={cashTxPaymentMethodLabel(method)}
                        value={fmt(amount)}
                        labelFirst
                      />
                    ))}
                </div>
              </div>
            )}

            {/* Stacked Daily Revenue Chart (Full Range — No Silent 14-Day Clip) */}
            {dailyChart.length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h2 className="text-sm font-bold text-white">
                    Daily Revenue Breakdown ({dailyChart.length} {dailyChart.length === 1 ? 'Day' : 'Days'} With Activity)
                  </h2>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#0C55C0]" /> Time</span>
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#1054AE]" /> Memberships</span>
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#1054AE]" /> Tournament Fees</span>
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#EF4444]" /> Comps</span>
                  </div>
                </div>
                <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                  {dailyChart.map((d) => {
                    const timePct = (asNumber(d.time_revenue) / maxDaily) * 100;
                    const memPct = (asNumber(d.membership_revenue) / maxDaily) * 100;
                    const feePct = (asNumber(d.tournament_fees) / maxDaily) * 100;
                    const dayTotal = asNumber(d.total_revenue, asNumber(d.time_revenue) + asNumber(d.membership_revenue) + asNumber(d.tournament_fees));
                    return (
                      <div key={d.date} className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-[#BDD0E2] w-16 shrink-0 font-mono">{String(d.date || '').slice(5)}</span>
                          <div className="flex-1 h-5 bg-[#132A42] rounded-full overflow-hidden flex">
                            {timePct > 0 && <div className="h-full bg-[#0C55C0]" style={{ width: `${timePct}%` }} title={`Time: ${fmt(d.time_revenue)}`} />}
                            {memPct > 0 && <div className="h-full bg-[#1054AE]" style={{ width: `${memPct}%` }} title={`Memberships: ${fmt(d.membership_revenue)}`} />}
                            {feePct > 0 && <div className="h-full bg-[#1054AE]" style={{ width: `${feePct}%` }} title={`Tournament Fees: ${fmt(d.tournament_fees)}`} />}
                          </div>
                          <span className="text-xs text-white w-24 text-right font-mono shrink-0">{fmt(dayTotal)}</span>
                        </div>
                        {asNumber(d.comps_cost) > 0 && (
                          <div className="flex items-center gap-2 pl-16">
                            <div className="flex-1 h-1.5 bg-[#040D18] rounded-full overflow-hidden">
                              <div className="h-full bg-[#EF4444]" style={{ width: `${Math.min(100, (asNumber(d.comps_cost) / maxDaily) * 100)}%` }} />
                            </div>
                            <span className="text-xs text-[#EF4444] w-24 text-right font-mono shrink-0">-{fmt(d.comps_cost)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Tournaments List */}
            {tournamentsList.length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3">Tournaments ({tournamentsList.length})</h2>
                <div className="space-y-2">
                  {tournamentsList.map((evt) => (
                    <div key={evt.id} className="flex items-center justify-between px-3 py-2.5 bg-[#132A42]/50 rounded-lg gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{evt.name}</p>
                        <p className="text-xs text-[#BDD0E2]">
                          ${asNumber(evt.buyin)} + ${asNumber(evt.fee)} Fee - {asNumber(evt.entries)} Entries
                          {asNumber(evt.rebuys) > 0 ? `, ${evt.rebuys} Rebuys` : ''}
                          {asNumber(evt.addons) > 0 ? `, ${evt.addons} Add-Ons` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-bold text-[#F2F7FF]">{fmt(evt.fees_collected)}</p>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          evt.status === 'completed'
                            ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                            : evt.status === 'running'
                              ? 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                              : 'bg-[#132A42] text-[#BDD0E2]'
                        }`}>
                          {statusLabel(evt.status)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Comp Breakdown */}
            {(asNumber(comps.count) > 0 || asNumber(comps.void_count) > 0) && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3">Comp Breakdown</h2>
                <div className="grid grid-cols-3 gap-3 text-center mb-3">
                  <div><p className="text-lg font-bold text-white">{asNumber(comps.count)}</p><p className="text-xs text-[#BDD0E2]">Issued</p></div>
                  <div><p className="text-lg font-bold text-[#EF4444]">{asNumber(comps.void_count)}</p><p className="text-xs text-[#BDD0E2]">Voided</p></div>
                  <div><p className="text-lg font-bold text-[#F2F7FF]">{fmt(comps.net)}</p><p className="text-xs text-[#BDD0E2]">Net Cost</p></div>
                </div>
                {(asNumber(comps.auto_hourly) > 0 || asNumber(comps.manual) > 0) && (
                  <div className="grid grid-cols-2 gap-3 mb-3">
                    <div className="px-3 py-2 bg-[#132A42]/50 rounded-lg text-center">
                      <p className="text-sm font-bold text-[#F2F7FF]">{fmt(comps.auto_hourly)}</p>
                      <p className="text-xs text-[#BDD0E2]">Auto (Hourly)</p>
                    </div>
                    <div className="px-3 py-2 bg-[#132A42]/50 rounded-lg text-center">
                      <p className="text-sm font-bold text-[#F2F7FF]">{fmt(comps.manual)}</p>
                      <p className="text-xs text-[#BDD0E2]">Manual (Staff)</p>
                    </div>
                  </div>
                )}
                {Object.keys(asObject(comps.by_category)).length > 0 && (
                  <div className="space-y-1.5">
                    {Object.entries(asObject(comps.by_category))
                      .sort((a, b) => b[1] - a[1])
                      .map(([cat, amt]) => (
                        <div key={cat} className="flex items-center justify-between px-3 py-2 bg-[#132A42]/50 rounded-lg">
                          <span className="text-sm text-[#F2F7FF]">{compCategoryLabel(cat)}</span>
                          <span className="text-sm font-bold text-[#EF4444]">{fmt(amt)}</span>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* Empty-Venue Zero-State Guidance */}
            {dailyChart.length === 0
              && tournamentsList.length === 0
              && asNumber(totals.total_revenue) === 0
              && asNumber(comps.count) === 0
              && asNumber(comps.void_count) === 0 && (
              <ReportEmptyState
                id="revenue-empty"
                icon={DollarSign}
                title="No Revenue Recorded For This Period"
                description="House Revenue Tracks Time Billing Sales, Membership Purchases, Tournament House Fees, And Net Comp Costs Once Your Cashier And Floor Are Active."
                steps={[
                  'Record Seat-Time Or Membership Sales At The Cashier Cage.',
                  'Run A Tournament With Buy-In House Fees To Track Event Revenue.',
                  'Award Or Redeem Player Comps To Monitor Net Revenue After Comps.',
                ]}
                actionLabel="Open Cashier Cage"
                actionHref="/commander/cashier"
                secondaryActionLabel="Open Time Billing"
                secondaryActionHref="/commander/time-billing"
              />
            )}
          </div>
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
            footnote={drillDown?.footnote}
          />
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
