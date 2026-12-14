/**
 * Waitlist Metrics Report
 * /commander/reports/waitlist-metrics
 * Full funnel analytics: avg/median/max wait, call-to-seat response time, conversion rate,
 * abandonment & no-show rate, pass rate, signup source mix, full 24h venue-TZ demand, CSV & Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Loader2, RefreshCw, Clock, Download, Printer,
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
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 Days' },
  { value: 'month', label: '30 Days' },
  { value: 'quarter', label: '90 Days' },
  { value: 'custom', label: 'Custom' },
];

const SOURCE_LABELS = {
  app: 'Mobile App / Web',
  kiosk: 'Lobby Kiosk / QR',
  desk: 'Brush Desk / Walk-In',
  phone: 'Call-In / SMS',
};

function fmtHour(h) {
  return h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`;
}

export default function WaitlistMetrics() {
  useEffect(() => { busEmit.sessionStart('commander-reports-waitlist-metrics'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [report, setReport] = useState(null);
  const reportRead = useRef(0);
  const [range, setRange] = useState('week');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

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
      setCustomStart((prev) => prev || addDaysToKey(today, -6));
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

  const params = new URLSearchParams({ venue_id: String(venueId || ''), range });
  if (range === 'custom') {
    params.set('start', customStart);
    params.set('end', customEnd);
  }
  const reportKey = params.toString();
  const invalidDates = range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd);
  const currentReport = report?.key === reportKey ? report : null;
  const data = currentReport?.data;
  const loadError = currentReport?.error;
  const loading = !currentReport || currentReport.loading;

  const fetchData = useCallback(async (signal) => {
    if (!staffChecked) return;
    const request = ++reportRead.current;
    const isCurrent = () => request === reportRead.current && !signal?.aborted;
    const key = reportKey;
    if (!venueId) {
      setReport({ key, error: 'Missing Venue Context. Please Sign In Again.' });
      return;
    }
    if (invalidDates) {
      setReport({ key, error: 'Enter A Valid Start And End Date' });
      return;
    }

    setReport({ key, loading: true });
    try {
      const res = await commanderFetch(`/api/commander/reports/waitlist-metrics?${reportKey}`, { signal });
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (apiFailed(res, json)) {
        setReport({ key, error: apiError(res, json, 'Waitlist Metrics') });
        return;
      }
      setReport({ key, data: apiData(json) });
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (!isCurrent() || err?.name === 'AbortError') return;
      setReport({ key, error: 'Could Not Load Waitlist Metrics' });
    }
  }, [staffChecked, venueId, reportKey, invalidDates]);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => { reportRead.current++; controller.abort(); };
  }, [fetchData]);

  useCommanderSync(venueId || '', () => fetchData(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  const summary = asObject(data?.summary);
  const wt = asObject(data?.wait_times);
  const gameBreakdown = asArray(data?.game_breakdown);
  const signupSources = asArray(data?.signup_sources);
  const hourlyDemand = asArray(data?.hourly_demand);
  const maxHourly = hourlyDemand.reduce((m, v) => Math.max(m, asNumber(v)), 1);
  // Older API answers carry no sample counts; treat those as measured.
  const hasWaitSamples = wt.wait_samples === undefined || asNumber(wt.wait_samples) > 0;
  const hasResponseSamples = wt.call_to_seat_samples === undefined || asNumber(wt.call_to_seat_samples) > 0;
  const widerRanges = RANGES.filter((r) => r.value !== 'custom' && r.value !== 'today' && r.value !== range);

  const rangeLabel = range === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === range)?.label || '7 Days');

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (RANGES.some((r) => r.value === f.range)) setRange(f.range);
    if (isDateKey(String(f.customStart || ''))) setCustomStart(String(f.customStart));
    if (isDateKey(String(f.customEnd || ''))) setCustomEnd(String(f.customEnd));
  };

  const openKpiDrillDown = (kpi) => {
    setDrillDown({
      title: `${kpi.label} Breakdown By Game`,
      subtitle: `Period: ${rangeLabel}`,
      value: String(kpi.value),
      columns: ['Game', 'Entries', 'Seated', 'Conv %', 'No-Shows', 'Abandoned', 'Avg Wait'],
      rows: gameBreakdown.map((g) => [
        g.game,
        String(asNumber(g.total)),
        String(asNumber(g.seated)),
        `${asNumber(g.conversion_rate)}%`,
        String(asNumber(g.no_show)),
        `${asNumber(g.abandonment_rate)}%`,
        `${asNumber(g.avg_wait)}m`,
      ]),
      footnote: `${asNumber(summary.resolved_entries)} Resolved Entries · ${asNumber(summary.total_passes)} Total Passes`,
    });
  };

  const handleExportCsv = () => {
    downloadCsv({
      filename: `waitlist-metrics-${range}-${today || 'export'}.csv`,
      sections: [
        {
          title: `Waitlist Funnel Summary (${rangeLabel})`,
          headers: ['Metric', 'Value'],
          rows: [
            ['Total Entries', asNumber(summary.total_entries)],
            ['Seated', asNumber(summary.seated)],
            ['Conversion Rate (Resolved)', `${asNumber(summary.call_to_seat_rate)}%`],
            ['Abandonment Rate', `${asNumber(summary.abandonment_rate)}%`],
            ['No-Shows', `${asNumber(summary.no_shows)} (${asNumber(summary.no_show_rate)}%)`],
            ['Removed / Walk-Aways', asNumber(summary.removed)],
            ['Pass Rate', `${asNumber(summary.pass_rate)}% (${asNumber(summary.total_passes)} Passes)`],
            ['Average Wait (Minutes)', hasWaitSamples ? asNumber(wt.average_minutes) : 'No Data'],
            ['Median Wait (Minutes)', hasWaitSamples ? asNumber(wt.median_minutes) : 'No Data'],
            ['Max Wait (Minutes)', hasWaitSamples ? asNumber(wt.max_minutes) : 'No Data'],
            ['Avg Call-To-Seat Response (Minutes)', hasResponseSamples ? asNumber(wt.avg_call_to_seat_minutes) : 'No Data'],
            ['Phone Coverage', `${asNumber(summary.phone_coverage)}%`],
          ],
        },
        {
          title: 'Game Type Breakdown',
          headers: ['Game', 'Entries', 'Seated', 'Conversion %', 'No-Shows', 'Removed', 'Avg Wait (Min)'],
          rows: gameBreakdown.map((g) => [
            g.game, g.total, g.seated, `${g.conversion_rate}%`, g.no_show, g.removed || 0, g.avg_wait,
          ]),
        },
      ],
    });
  };

  const handlePrint = () => {
    openPrintReport({
      title: 'Waitlist Metrics Report',
      subtitle: `Period: ${rangeLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Average Wait', value: hasWaitSamples ? `${asNumber(wt.average_minutes)}m` : 'No Data' },
        { label: 'Call-To-Seat Response', value: hasResponseSamples ? `${asNumber(wt.avg_call_to_seat_minutes)}m` : 'No Data' },
        { label: 'Conversion Rate', value: `${asNumber(summary.call_to_seat_rate)}%` },
        { label: 'Abandonment Rate', value: `${asNumber(summary.abandonment_rate)}%` },
      ],
      sections: [
        {
          title: 'Game Type Breakdown',
          headers: ['Game', 'Entries', 'Conv %', 'Seated', 'No-Shows', 'Avg Wait'],
          rows: gameBreakdown.map((g) => [
            g.game, String(g.total), `${g.conversion_rate}%`, String(g.seated), String(g.no_show), `${g.avg_wait}m`,
          ]),
        },
        {
          title: 'Signup Channels',
          headers: ['Channel', 'Entries', 'Share'],
          rows: signupSources.map((src) => [
            SOURCE_LABELS[src.source] || src.source,
            String(src.count),
            `${src.percent}%`,
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Waitlist Metrics" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Waitlist Metrics"
        description="Club Commander Waitlist Conversion, Abandonment, And 24-Hour Demand Metrics."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Waitlist Metrics"
          summary="Track Wait Times, Conversion, And Demand By Signup Date. Entries Removed From Storage Are Excluded."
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
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handlePrint}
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
              aria-label="Refresh Waitlist Metrics"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Date Range Strip */}
        <CobaltSection title="Reporting Period" className="mx-4 my-3" data-report-filters="">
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
                <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
              </label>
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>End Date</span>
                <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
              </label>
            </div>
          )}

          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={data?.range?.timezone || venueTimeZone || ''}
            rolloverHour={0}
            onRefresh={() => fetchData()}
            refreshing={loading}
          />

          <ReportPresetsBar
            venueId={venueId}
            reportKey="waitlist_metrics"
            currentFilters={{ range, customStart, customEnd }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range, start: customStart, end: customEnd, disabled: invalidDates }}
          />
        </div>
        </CobaltSection>

        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchData()} />
        ) : asNumber(summary.total_entries) === 0 ? (
          <div className="px-4 pb-8 space-y-3">
            <ReportEmptyState
              id="waitlist-metrics-empty"
              icon={Clock}
              title="No Waitlist Entries For This Period"
              description="Wait Times, Conversion, And Demand Appear Here Once Players Join The Waitlist."
              steps={[
                'Add Walk-In Players Or Call-Ins At The Waitlist Desk.',
                'Call And Seat Waiting Players To Measure Call-To-Seat Response And Conversion.',
                'Display Your Lobby QR Code Or Kiosk To Track Self-Signup Channels.',
              ]}
              actionLabel="Open Waitlist Desk"
              actionHref="/commander/waitlist/desk"
            />
            {widerRanges.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <span className="text-xs text-[#93A9C0]">Look Further Back:</span>
                {widerRanges.map((r) => (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    key={r.value}
                    onClick={() => setRange(r.value)}
                    className="min-h-[44px] px-4 py-2 text-xs font-semibold"
                  >
                    {r.label}
                  </SatinButton>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="px-4 pb-8 space-y-4">
            {/* Hero Wait + Call-to-Seat Response */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="bg-gradient-to-br from-[#0C55C0]/20 to-[#1054AE]/10 border border-[#1054AE]/30 rounded-2xl p-5 text-center">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Average Wait Time</p>
                <p className="text-4xl font-bold text-white">
                  {hasWaitSamples
                    ? <>{asNumber(wt.average_minutes)}<span className="text-lg text-[#BDD0E2] ml-1">Min</span></>
                    : 'No Data'}
                </p>
                <p className="text-xs text-[#BDD0E2] mt-1">
                  {hasWaitSamples
                    ? `Median ${asNumber(wt.median_minutes)}m - Max ${asNumber(wt.max_minutes)}m`
                    : 'No Entry Has Been Called Or Seated Yet'}
                </p>
              </div>
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 text-center flex flex-col justify-center">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Avg Call-To-Seat Response</p>
                <p className="text-4xl font-bold text-[#F2F7FF]">
                  {hasResponseSamples
                    ? <>{asNumber(wt.avg_call_to_seat_minutes)}<span className="text-lg text-[#BDD0E2] ml-1">Min</span></>
                    : 'No Data'}
                </p>
                <p className="text-xs text-[#93A9C0] mt-1">Time From SMS/Podium Call Until Seated</p>
              </div>
            </div>

            {/* Funnel KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: 'Total Entries', value: asNumber(summary.total_entries) },
                { label: 'Seated (Conv)', value: `${asNumber(summary.seated)} (${asNumber(summary.call_to_seat_rate)}%)` },
                { label: 'Abandonment', value: `${asNumber(summary.abandonment_rate)}%` },
                { label: 'No-Shows', value: `${asNumber(summary.no_shows)} (${asNumber(summary.no_show_rate)}%)` },
                { label: 'Pass Rate', value: `${asNumber(summary.pass_rate)}%` },
                { label: 'Phone Coverage', value: `${asNumber(summary.phone_coverage)}%` },
              ].map((c) => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                  label={c.label}
                  value={c.value}
                  labelFirst
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${c.label} Breakdown`}
                  onClick={() => openKpiDrillDown(c)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openKpiDrillDown(c);
                    }
                  }}
                />
              ))}
            </div>

            {/* Live Status Banner */}
            {(asNumber(summary.currently_waiting) > 0 || asNumber(summary.currently_called) > 0) && (
              <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3.5 flex flex-wrap items-center justify-center gap-4 text-xs text-[#F2F7FF] font-semibold">
                <span className="flex items-center gap-1.5"><Clock className="w-4 h-4" /> {asNumber(summary.currently_waiting)} Currently Waiting</span>
                <span>{asNumber(summary.currently_called)} Currently Called</span>
              </div>
            )}

            {/* Signup Channel Breakdown */}
            {signupSources.length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3">Signup Source Mix</h2>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {signupSources.map((src) => (
                    <CommanderMetricCard
                      key={src.source}
                      className="p-3.5 text-xl"
                      label={SOURCE_LABELS[src.source] || src.source}
                      value={src.count}
                      labelFirst
                      footer={<p className="text-xs text-[#F2F7FF]">{src.percent}% Share</p>}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Game Type Breakdown (Fixed Distinct Column Headers) */}
            {gameBreakdown.length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3">By Game Type</h2>
                <div className="space-y-2.5">
                  {gameBreakdown.map((g) => (
                    <div key={g.game} className="bg-[#132A42]/40 rounded-xl p-3.5 border border-[#445E77]/60">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm font-semibold text-white">{g.game}</p>
                        <span className="text-xs text-[#BDD0E2]">{g.total} Entries</span>
                      </div>
                      <div className="grid grid-cols-5 gap-2 text-center">
                        <div><p className="text-sm font-bold text-[#F2F7FF]">{g.conversion_rate}%</p><p className="text-xs text-[#93A9C0]">Conv Rate</p></div>
                        <div><p className="text-sm font-bold text-white">{g.seated}</p><p className="text-xs text-[#93A9C0]">Seated</p></div>
                        <div><p className="text-sm font-bold text-[#EF4444]">{g.no_show}</p><p className="text-xs text-[#93A9C0]">No-Shows</p></div>
                        <div><p className="text-sm font-bold text-[#EF4444]">{g.abandonment_rate}%</p><p className="text-xs text-[#93A9C0]">Abandoned</p></div>
                        <div><p className="text-sm font-bold text-white">{g.avg_wait}m</p><p className="text-xs text-[#93A9C0]">Avg Wait</p></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full 24-Hour Venue-Timezone Demand Curve */}
            {hourlyDemand.some((v) => v > 0) && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-bold text-white">24-Hour Demand Curve (Venue Timezone)</h2>
                  <span className="text-xs text-[#93A9C0]">12 AM - 11 PM</span>
                </div>
                <div className="overflow-x-auto">
                  <div className="min-w-[680px] flex items-end gap-1" style={{ height: 140 }}>
                    {hourlyDemand.map((count, hour) => {
                      const v = asNumber(count);
                      const pct = (v / maxHourly) * 100;
                      const isTop = v === maxHourly && v > 0;
                      return (
                        <div key={hour} className="flex-1 flex flex-col items-center justify-end h-full">
                          {v > 0 && <span className="text-xs text-[#BDD0E2] mb-0.5">{v}</span>}
                          <div
                            className="w-full rounded-t"
                            style={{
                              height: `${Math.max(pct, v > 0 ? 6 : 0)}%`,
                              background: isTop ? '#1054AE' : v > 0 ? '#1054AE' : '#132A42',
                              minHeight: v > 0 ? 4 : 2,
                            }}
                            title={`${fmtHour(hour)}: ${v} Joins`}
                          />
                          <span className="text-xs text-[#93A9C0] mt-1">{hour % 2 === 0 ? fmtHour(hour) : ''}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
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
