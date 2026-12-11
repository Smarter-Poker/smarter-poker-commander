/**
 * Waitlist Metrics Report
 * /commander/reports/waitlist-metrics
 * Full funnel analytics: avg/median/max wait, call-to-seat response time, conversion rate,
 * abandonment & no-show rate, pass rate, signup source mix, full 24h venue-TZ demand, CSV & Print.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Users, Phone, Loader2, RefreshCw, AlertTriangle, CheckCircle2,
  Clock, Download, Printer, UserX, SkipForward
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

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
  const today = useBusinessToday();

  const [report, setReport] = useState(null);
  const reportRead = useRef(0);
  const [range, setRange] = useState('week');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);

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

  const rangeLabel = range === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === range)?.label || '7 Days');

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
            ['Average Wait (Minutes)', asNumber(wt.average_minutes)],
            ['Median Wait (Minutes)', asNumber(wt.median_minutes)],
            ['Max Wait (Minutes)', asNumber(wt.max_minutes)],
            ['Avg Call-To-Seat Response (Minutes)', asNumber(wt.avg_call_to_seat_minutes)],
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
        { label: 'Average Wait', value: `${asNumber(wt.average_minutes)}m` },
        { label: 'Call-To-Seat Response', value: `${asNumber(wt.avg_call_to_seat_minutes)}m` },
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
      <SEOHead
        title="Commander - Waitlist Metrics"
        description="Club Commander Waitlist Conversion, Abandonment, And 24-Hour Demand Metrics."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Waitlist Metrics"
          summary="Track Wait Times, Conversion, And Demand By Signup Date. Entries Removed From Storage Are Excluded."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {data && (
              <>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="min-h-[40px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-white hover:bg-[#1B3753] flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#86DAFF]" /> CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold hover:bg-[#0A4AA8] flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" /> Print
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => fetchData()}
              className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
              aria-label="Refresh Waitlist Metrics"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </PageBar>

        {/* Date Range Strip */}
        <div className="px-4 py-3 space-y-2">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <button
                type="button"
                key={r.value}
                onClick={() => setRange(r.value)}
                className={`flex-1 min-w-[76px] py-2.5 px-3 rounded-xl text-xs font-semibold whitespace-nowrap ${
                  range === r.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2] hover:bg-[#1B3753]'
                }`}
              >
                {r.label}
              </button>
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
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" /></div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchData()} />
        ) : asNumber(summary.total_entries) === 0 ? (
          <div className="mx-4 bg-[#0A1829] border border-[#445E77] rounded-2xl p-12 text-center">
            <Users className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
            <p className="text-base font-semibold text-white">No Waitlist Entries For This Period</p>
            <p className="text-xs text-[#BDD0E2] mt-1">Select A Wider Date Range Or Check Back After Players Join The Waitlist</p>
          </div>
        ) : (
          <div className="px-4 pb-8 space-y-4">
            {/* Hero Wait + Call-to-Seat Response */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="bg-gradient-to-br from-[#0C55C0]/20 to-[#5AA9FF]/10 border border-[#1981EC]/30 rounded-2xl p-5 text-center">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Average Wait Time</p>
                <p className="text-4xl font-bold text-white">
                  {asNumber(wt.average_minutes)}<span className="text-lg text-[#BDD0E2] ml-1">Min</span>
                </p>
                <p className="text-xs text-[#BDD0E2] mt-1">
                  Median {asNumber(wt.median_minutes)}m - Max {asNumber(wt.max_minutes)}m
                </p>
              </div>
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 text-center flex flex-col justify-center">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Avg Call-To-Seat Response</p>
                <p className="text-4xl font-bold text-[#22D3EE]">
                  {asNumber(wt.avg_call_to_seat_minutes)}<span className="text-lg text-[#BDD0E2] ml-1">Min</span>
                </p>
                <p className="text-xs text-[#93A9C0] mt-1">Time From SMS/Podium Call Until Seated</p>
              </div>
            </div>

            {/* Funnel KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: 'Total Entries', value: asNumber(summary.total_entries), icon: Users, color: '#1981EC' },
                { label: 'Seated (Conv)', value: `${asNumber(summary.seated)} (${asNumber(summary.call_to_seat_rate)}%)`, icon: CheckCircle2, color: '#5AA9FF' },
                { label: 'Abandonment', value: `${asNumber(summary.abandonment_rate)}%`, icon: UserX, color: '#EF4444' },
                { label: 'No-Shows', value: `${asNumber(summary.no_shows)} (${asNumber(summary.no_show_rate)}%)`, icon: AlertTriangle, color: '#EF4444' },
                { label: 'Pass Rate', value: `${asNumber(summary.pass_rate)}%`, icon: SkipForward, color: '#22D3EE' },
                { label: 'Phone Coverage', value: `${asNumber(summary.phone_coverage)}%`, icon: Phone, color: '#5AA9FF' },
              ].map((c) => (
                <div key={c.label} className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-3.5">
                  <div className="flex items-center gap-2 mb-1.5">
                    <c.icon className="w-4 h-4 shrink-0" style={{ color: c.color }} />
                    <span className="text-xs text-[#BDD0E2] truncate">{c.label}</span>
                  </div>
                  <p className="text-lg font-bold text-white">{c.value}</p>
                </div>
              ))}
            </div>

            {/* Live Status Banner */}
            {(asNumber(summary.currently_waiting) > 0 || asNumber(summary.currently_called) > 0) && (
              <div className="bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl p-3.5 flex flex-wrap items-center justify-center gap-4 text-xs text-[#86DAFF] font-semibold">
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
                    <div key={src.source} className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-3">
                      <p className="text-xs text-[#BDD0E2]">{SOURCE_LABELS[src.source] || src.source}</p>
                      <p className="text-xl font-bold text-white mt-0.5">{src.count}</p>
                      <p className="text-xs text-[#86DAFF]">{src.percent}% Share</p>
                    </div>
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
                        <div><p className="text-sm font-bold text-[#5AA9FF]">{g.conversion_rate}%</p><p className="text-xs text-[#93A9C0]">Conv Rate</p></div>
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
                              background: isTop ? '#22D3EE' : v > 0 ? '#1981EC' : '#132A42',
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
      </div>
    </CommanderLayout>
  );
}
