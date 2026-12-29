/**
 * Tournament Results Report
 * /commander/reports/tournament-results
 * Passes required venue_id + sort=desc to /api/commander/tournaments so it NEVER leaks
 * cross-venue upcoming events. Includes KPI summary strip, date/search filters, full field
 * toggle, 1-click Hendon Mob CSV, Full Results CSV, and Official Printable Results Sheet.
 */
import { mysteryPayouts } from '../../../src/lib/commander/mysteryPayouts';
import MysteryPayoutTotals from '../../../src/components/commander/MysteryPayoutTotals';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Trophy, ChevronDown, Loader2, RefreshCw, Download, Printer, Search,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { isDateKey } from '../../../src/lib/commander/businessDate';
import { useBusinessDate } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);

const PAGE_LIMIT = 500;

function fmtMoney(v) {
  return '$' + asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

// The event's date on the venue's calendar. It was formatted in the viewing
// device's zone, so a late-night event read a day early or late off-site.
export function eventDate(t, timeZone) {
  const stamp = t?.actual_start || t?.scheduled_start;
  if (!stamp) return '';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString('en-US', timeZone ? { timeZone } : undefined);
  } catch {
    return d.toLocaleDateString('en-US');
  }
}

// The pool paid out: the API's prize_pool (collected money, or the guarantee
// when that is larger).
export function eventPrizePool(t) {
  if (!t) return 0;
  return asNumber(t.prize_pool, asNumber(t.actual_prizepool, asNumber(t.guaranteed_pool, 0)));
}

/**
 * What the house added to reach the pool. prize_pool is already
 * max(collected, guarantee), so comparing it with the guarantee (the old
 * rule) gave $0 for every event. collected_pool is what entries, rebuys and
 * add-ons put in; entries x buy-in stands in for it on an older API answer.
 */
export function eventOverlay(t) {
  const pool = eventPrizePool(t);
  const collected = t?.collected_pool === undefined || t?.collected_pool === null
    ? asNumber(t?.current_entries, 0) * asNumber(t?.buyin_amount, 0)
    : asNumber(t.collected_pool, 0);
  return Math.max(0, Math.round((pool - collected) * 100) / 100);
}

export function tournamentKpis(list) {
  let totalEntries = 0;
  let totalPrizePools = 0;
  let totalHouseFees = 0;
  let totalOverlay = 0;
  (Array.isArray(list) ? list : []).forEach((t) => {
    const entries = asNumber(t.current_entries, 0);
    totalEntries += entries;
    totalPrizePools += eventPrizePool(t);
    totalHouseFees += entries * asNumber(t.buyin_fee, 0);
    totalOverlay += eventOverlay(t);
  });
  return { events: Array.isArray(list) ? list.length : 0, totalEntries, totalPrizePools, totalHouseFees, totalOverlay };
}

export default function TournamentResultsReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-tournament-results'); }, []);
  const { today, timeZone: venueTimeZone } = useBusinessDate();

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);

  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [search, setSearch] = useState('');

  const [expanded, setExpanded] = useState(null);
  const [entriesState, setEntriesState] = useState({}); // { [id]: { loading, error, entries, showAll } }
  const [exportNotice, setExportNotice] = useState('');
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    setStaffChecked(true);
  }, []);

  const rangeError = isDateKey(fromDate) && isDateKey(toDate) && fromDate > toDate
    ? 'From Date Must Be On Or Before To Date'
    : '';

  // `silent` refreshes (live room events) keep the list and any open finishing
  // order on screen instead of swapping the page for a spinner.
  const fetchTournaments = useCallback(async (signal, { silent = false } = {}) => {
    if (!staffChecked) return;
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }
    if (rangeError) {
      setTournaments([]);
      setLoadError('');
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        status: 'completed',
        sort: 'desc',
        limit: String(PAGE_LIMIT),
      });
      if (isDateKey(fromDate)) params.set('from_date', fromDate);
      if (isDateKey(toDate)) params.set('to_date', toDate);

      const res = await commanderFetch(`/api/commander/tournaments?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setTournaments([]);
        setLoadError(apiError(res, json, 'Tournament Results'));
        return;
      }
      const list = asArray(apiData(json).tournaments);
      const normalized = list.length > 0 ? list : asArray(json?.data);
      // Guarantee newest-first display
      const sorted = [...normalized].sort((a, b) => {
        const ta = new Date(a.ended_at || a.actual_start || a.scheduled_start || 0).getTime();
        const tb = new Date(b.ended_at || b.actual_start || b.scheduled_start || 0).getTime();
        return tb - ta;
      });
      setTournaments(sorted);
      setLoadError('');
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setTournaments([]);
      setLoadError('Could Not Load Tournament Results');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, venueId, fromDate, toDate, rangeError]);

  useEffect(() => {
    const controller = new AbortController();
    fetchTournaments(controller.signal);
    return () => controller.abort();
  }, [fetchTournaments]);

  // Completed results only change when a tournament does.
  useCommanderSync(venueId || '', () => fetchTournaments(undefined, { silent: true }), {
    entities: ['tournaments'],
  });

  const loadEntries = async (tournamentId) => {
    setEntriesState((prev) => ({
      ...prev,
      [tournamentId]: { loading: true, error: '', entries: null, showAll: false },
    }));

    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries?status=all`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setEntriesState((prev) => ({
          ...prev,
          [tournamentId]: { loading: false, error: apiError(res, json, 'Finishing Order'), entries: null, showAll: false },
        }));
        return;
      }
      const list = asArray(apiData(json).entries);
      const entries = list.length > 0 ? list : asArray(json?.data);
      setEntriesState((prev) => ({
        ...prev,
        [tournamentId]: { loading: false, error: '', entries, showAll: false },
      }));
    } catch {
      setEntriesState((prev) => ({
        ...prev,
        [tournamentId]: { loading: false, error: 'Could Not Load Finishing Order', entries: null, showAll: false },
      }));
    }
  };

  // A failed load stores no entries, so opening the event again (or Try
  // Again) asks once more. It used to cache the failure as an empty list and
  // show the error until the page was reloaded.
  const fetchEntries = (tournamentId) => {
    if (expanded === tournamentId) {
      setExpanded(null);
      return;
    }
    setExpanded(tournamentId);
    const st = entriesState[tournamentId];
    if (st?.loading || Array.isArray(st?.entries)) return;
    loadEntries(tournamentId);
  };

  const filteredTournaments = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tournaments;
    return tournaments.filter((t) =>
      String(t.name || '').toLowerCase().includes(q)
      || String(t.tournament_type || '').toLowerCase().includes(q)
    );
  }, [tournaments, search]);

  const kpis = useMemo(() => tournamentKpis(filteredTournaments), [filteredTournaments]);
  const canExport = !loading && !loadError && filteredTournaments.length > 0;

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (f.fromDate === '' || isDateKey(f.fromDate)) setFromDate(f.fromDate);
    if (f.toDate === '' || isDateKey(f.toDate)) setToDate(f.toDate);
    if (typeof f.search === 'string') setSearch(f.search);
  };

  const openTournamentKpiDrillDown = (label, val) => {
    setDrillDown({
      title: `${label} Breakdown`,
      subtitle: `${filteredTournaments.length} Completed Tournaments`,
      value: String(val),
      columns: ['Date', 'Tournament', 'Entries', 'Prize Pool', 'House Fees', 'Overlay'],
      rows: filteredTournaments.slice(0, 40).map((t) => [
        eventDate(t, venueTimeZone) || '--',
        t.name || 'Tournament',
        String(asNumber(t.current_entries, 0)),
        fmtMoney(eventPrizePool(t)),
        fmtMoney(asNumber(t.current_entries, 0) * asNumber(t.buyin_fee, 0)),
        fmtMoney(eventOverlay(t)),
      ]),
    });
  };

  const handleDownloadHendonMob = async (tournament) => {
    setExportNotice('');
    try {
      const res = await commanderFetch(`/api/commander/exports/hendon-mob?tournament_id=${tournament.id}&venue_id=${venueId}`, {});
      if (!res.ok) {
        setExportNotice('Hendon Mob Export Unavailable For This Event');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hendon-mob-${String(tournament.name || tournament.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    } catch {
      setExportNotice('Failed To Download Hendon Mob CSV');
    }
  };

  const handleDownloadGpiPoy = async (tournament, format = 'gpi_csv') => {
    const isCardPlayer = format === 'cardplayer_csv';
    setExportNotice('');
    try {
      const res = await commanderFetch(
        `/api/commander/exports/gpi-poy?tournament_id=${encodeURIComponent(tournament.id)}&format=${encodeURIComponent(format)}`,
        {}
      );
      if (!res.ok) {
        setExportNotice('Export Failed');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = String(tournament.name || tournament.id).replace(/[^a-zA-Z0-9_-]/g, '_');
      a.href = url;
      a.download = isCardPlayer ? `cardplayer-poy-${slug}.csv` : `gpi-${slug}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    } catch {
      setExportNotice('Export Failed. Please Try Again');
    }
  };

  const handleExportSummaryCsv = () => {
    downloadCsv({
      filename: `tournament-results-${today || 'export'}.csv`,
      headers: ['Date', 'Tournament', 'Buy-In', 'Fee', 'Entries', 'Prize Pool', 'Guarantee', 'Overlay', 'Status'],
      rows: filteredTournaments.map((t) => [
        eventDate(t, venueTimeZone),
        t.name || '',
        fmtMoney(t.buyin_amount),
        fmtMoney(t.buyin_fee),
        asNumber(t.current_entries, 0),
        fmtMoney(eventPrizePool(t)),
        fmtMoney(t.guaranteed_pool),
        fmtMoney(eventOverlay(t)),
        'Completed',
      ]),
    });
  };

  const singleResults = (tournament, ranked, forPrint = false) => {
    const isMystery = tournament.tournament_type === 'mystery_bounty';
    const byFinisher = new Map(isMystery ? mysteryPayouts(ranked).map(r => [r.entry_id, r]) : []);
    return {
      headers: ['Place', 'Player', 'Rebuys', 'Add-On', 'Payout', ...(isMystery ? ['Table Bounties', 'Total Payout'] : [])],
      rows: ranked.map(e => {
        const r = byFinisher.get(e.id);
        return [
          forPrint ? String(e.finish_position || '--') : (e.finish_position || '--'),
          e.player_name || 'Unknown Player',
          forPrint ? String(asNumber(e.rebuy_count, 0)) : asNumber(e.rebuy_count, 0),
          e.addon_taken ? 'Yes' : 'No',
          forPrint && asNumber(e.payout_amount) <= 0 ? '--' : fmtMoney(e.payout_amount),
          ...(isMystery ? [r?.bounty_winnings ?? '', r?.total_payout ?? ''] : []),
        ];
      }),
    };
  };

  const handleExportSingleCsv = (tournament, entries) => {
    const ranked = [...asArray(entries)].sort((a, b) => (a.finish_position || 9999) - (b.finish_position || 9999));
    downloadCsv({
      filename: `results-${String(tournament.name || tournament.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`,
      ...singleResults(tournament, ranked),
    });
  };

  const handlePrintSingle = (tournament, entries) => {
    const ranked = [...asArray(entries)].sort((a, b) => (a.finish_position || 9999) - (b.finish_position || 9999));
    openPrintReport({
      title: `Official Results - ${tournament.name || 'Tournament'}`,
      subtitle: `${eventDate(tournament, venueTimeZone)} - $${asNumber(tournament.buyin_amount)}+$${asNumber(tournament.buyin_fee)}`,
      venueName,
      summaryPairs: [
        { label: 'Total Entries', value: String(asNumber(tournament.current_entries, ranked.length)) },
        { label: 'Prize Pool', value: fmtMoney(eventPrizePool(tournament)) },
        { label: 'Buy-In', value: `$${asNumber(tournament.buyin_amount)}+$${asNumber(tournament.buyin_fee)}` },
        { label: 'Paid Places', value: String(ranked.filter((e) => asNumber(e.payout_amount) > 0).length) },
      ],
      sections: [
        {
          title: 'Official Finishing Order',
          ...singleResults(tournament, ranked, true),
        },
      ],
    });
  };

  const handlePrintAll = () => {
    openPrintReport({
      title: 'Completed Tournament Results',
      subtitle: `${filteredTournaments.length} Completed Events`,
      venueName,
      summaryPairs: [
        { label: 'Events', value: String(kpis.events) },
        { label: 'Entries', value: String(kpis.totalEntries) },
        { label: 'Prize Pools', value: fmtMoney(kpis.totalPrizePools) },
        { label: 'Est. House Fees', value: fmtMoney(kpis.totalHouseFees) },
      ],
      sections: [
        {
          title: 'Tournament Ledger',
          headers: ['Date', 'Event', 'Buy-In + Fee', 'Entries', 'Prize Pool'],
          rows: filteredTournaments.map((t) => [
            (eventDate(t, venueTimeZone) || '--'),
            t.name || '',
            `$${asNumber(t.buyin_amount)}+$${asNumber(t.buyin_fee)}`,
            String(asNumber(t.current_entries, 0)),
            fmtMoney(eventPrizePool(t)),
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Tournament Results" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Tournament Results"
        description="Club Commander Completed Tournament Results And Official Payout Sheets."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Tournament Results"
          summary="Every Completed Tournament For Your Venue, Newest First. Filter By Date Or Name, Expand Any Event To Inspect The Full Finishing Order, Download Hendon Mob CSV, Or Print An Official Results Sheet."
          status={`${filteredTournaments.length} Events`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => window.print()}
              data-no-print=""
              style={{ minHeight: 44 }}
              className="print:hidden min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" /> Print Report
            </SatinButton>
            {filteredTournaments.length > 0 && (
              <>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleExportSummaryCsv}
                  disabled={!canExport}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handlePrintAll}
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
              onClick={() => fetchTournaments()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Tournament Results"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Freshness & Saved Presets */}
        <div className="px-4 pt-3 space-y-2.5">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            onRefresh={() => fetchTournaments()}
            refreshing={loading}
          />
          <ReportPresetsBar
            venueId={venueId}
            reportKey="tournament_results"
            currentFilters={{ fromDate, toDate, search }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range: 'month' }}
          />
        </div>

        {/* Filters */}
        <CobaltSection title="Find Tournament Results" className="mx-4 my-3" data-report-filters="">
          <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Tournament Name..."
              aria-label="Search Tournaments"
              className="w-full pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
            />
          </div>
          <label className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
            <span>From</span>
            <input type="date" value={fromDate} max={toDate || today || undefined} onChange={(e) => setFromDate(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-2 text-xs text-white" />
          </label>
          <label className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
            <span>To</span>
            <input type="date" value={toDate} min={fromDate || undefined} max={today || undefined} onChange={(e) => setToDate(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-2 text-xs text-white" />
          </label>
          {(fromDate || toDate || search) && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => { setFromDate(''); setToDate(''); setSearch(''); }}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold"
            >
              Clear
            </SatinButton>
          )}
        </div>
        </CobaltSection>

        {rangeError && (
          <p role="alert" className="mx-4 mb-3 text-xs font-semibold text-[#FCA5A5]">{rangeError}</p>
        )}

        {exportNotice && (
          <div className="mx-4 mb-3 px-3 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444]">
            {exportNotice}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchTournaments()} />
        ) : (
          <div className="px-4 pb-8 space-y-4" data-print-unclip="">
            {/* Summary KPI Strip */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: 'Completed Events', value: kpis.events },
                { label: 'Total Entries', value: kpis.totalEntries.toLocaleString() },
                { label: 'Total Prize Pools', value: fmtMoney(kpis.totalPrizePools) },
                { label: 'Est. House Fees', value: fmtMoney(kpis.totalHouseFees) },
                { label: 'Total Overlays', value: fmtMoney(kpis.totalOverlay) },
              ].map((c) => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                  label={c.label}
                  value={c.value}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${c.label} Breakdown`}
                  onClick={() => openTournamentKpiDrillDown(c.label, c.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openTournamentKpiDrillDown(c.label, c.value);
                    }
                  }}
                />
              ))}
            </div>

            {tournaments.length >= PAGE_LIMIT && (
              <p className="px-3 py-2 rounded-lg bg-[#1054AE]/10 border border-[#1054AE]/30 text-xs text-[#F2F7FF]">
                Showing The Newest {PAGE_LIMIT} Completed Events. Set A Date Range To Reach Older Results And Exact Totals.
              </p>
            )}

            {filteredTournaments.length === 0 ? (
              (fromDate || toDate || search) ? (
                <ReportEmptyState
                  id="tournament-results-filtered-empty"
                  icon={Trophy}
                  title="No Completed Tournaments Found"
                  description="No Completed Tournaments Match The Active Search Or Date Filter."
                  actionLabel="Clear Filters"
                  onAction={() => { setFromDate(''); setToDate(''); setSearch(''); }}
                />
              ) : (
                <ReportEmptyState
                  id="tournament-results-empty"
                  icon={Trophy}
                  title="No Completed Tournaments Found"
                  description="Once Your Venue Completes Its First Tournament, Prize Pools, Overlays, Official Finishing Orders, And Hendon Mob Exports Will Appear Here."
                  steps={[
                    'Create And Schedule A Tournament In Tournament Manager.',
                    'Register Entrants And Record Final Payouts Through Tournament Director.',
                    'Mark The Tournament Complete To Generate Official Results And Hendon Mob CSV Files.',
                  ]}
                  actionLabel="Open Tournaments"
                  actionHref="/commander/tournaments"
                />
              )
            ) : (
              <div className="space-y-3" data-print-unclip="">
                {filteredTournaments.map((t) => {
                  const isOpen = expanded === t.id;
                  const st = entriesState[t.id] || {};
                  const ranked = asArray(st.entries)
                    .filter((e) => e.finish_position)
                    .sort((a, b) => a.finish_position - b.finish_position);
                  const unranked = asArray(st.entries).filter((e) => !e.finish_position);
                  // With no finishing order recorded the entrants are still
                  // listed; the panel used to claim there was nothing to show.
                  const displayList = st.showAll || ranked.length === 0 ? [...ranked, ...unranked] : ranked.slice(0, 20);
                  const prizePool = eventPrizePool(t);
                  const overlay = eventOverlay(t);

                  return (
                    <div key={t.id} className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                      <SatinButton
                        variant="card"
                        onClick={() => fetchEntries(t.id)}
                        aria-expanded={isOpen}
                        className="w-full p-4 flex items-center gap-3 text-left rounded-none border-0"
                      >
                        <Trophy className="w-6 h-6 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                        <div className="flex-1 min-w-0">
                          <p className="text-base font-semibold text-white truncate">{t.name}</p>
                          <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2] mt-0.5">
                            <span>{(eventDate(t, venueTimeZone) || '--')}</span>
                            <span>${asNumber(t.buyin_amount)} + ${asNumber(t.buyin_fee)} Fee</span>
                            <span>{asNumber(t.current_entries, 0)} Entries</span>
                            <span className="text-[#F2F7FF] font-semibold">{fmtMoney(prizePool)} Pool</span>
                            {overlay > 0 && <span className="text-[#FCA5A5] font-semibold">{fmtMoney(overlay)} Overlay</span>}
                          </div>
                        </div>
                        <ChevronDown className={`w-5 h-5 text-[#BDD0E2] shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                      </SatinButton>

                      {isOpen && (
                        <div className="border-t border-[#445E77] px-4 py-3 space-y-3 bg-[#040D18]/60">
                          {/* Per-Event Action Row */}
                          <div className="flex flex-wrap items-center gap-2">
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => handleDownloadHendonMob(t)}
                              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Download className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" /> Hendon Mob CSV
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => handleDownloadGpiPoy(t, 'gpi_csv')}
                              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Download className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" /> Export GPI CSV
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => handleDownloadGpiPoy(t, 'cardplayer_csv')}
                              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Download className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" /> Export CardPlayer POY CSV
                            </SatinButton>
                            {asArray(st.entries).length > 0 && (
                              <>
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleExportSingleCsv(t, st.entries)}
                                  className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                                >
                                  <Download className="w-3.5 h-3.5" aria-hidden="true" /> Full Results CSV
                                </SatinButton>
                                <SatinButton
                                  variant="primary"
                                  size="sm"
                                  onClick={() => handlePrintSingle(t, st.entries)}
                                  className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                                >
                                  <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Official Results Sheet
                                </SatinButton>
                              </>
                            )}
                          </div>

                          {st.loading ? (
                            <div className="py-6 text-center"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin mx-auto" /></div>
                          ) : st.error ? (
                            <div role="alert" className="flex flex-wrap items-center gap-3 py-2">
                              <p className="text-xs text-[#FCA5A5]">{st.error}</p>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => loadEntries(t.id)}
                                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
                              >
                                Try Again
                              </SatinButton>
                            </div>
                          ) : displayList.length === 0 ? (
                            <p className="text-xs text-[#BDD0E2] py-3 text-center">No Entries Recorded For This Tournament</p>
                          ) : (
                            <>
                              {t.tournament_type === 'mystery_bounty' && (
                                <MysteryPayoutTotals rows={mysteryPayouts(asArray(st.entries))} currency={t.settings?.currency} />
                              )}
                              {ranked.length === 0 && (
                                <p className="text-xs text-[#BDD0E2]">No Finishing Positions Recorded. Showing All Entrants.</p>
                              )}
                              <div className="divide-y divide-[#445E77]/40">
                                {displayList.map((e) => (
                                  <div key={e.id} className="flex items-center gap-3 py-2">
                                    <span className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                                      e.finish_position === 1
                                        ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                                        : e.finish_position && e.finish_position <= 3
                                          ? 'bg-[#0C55C0]/25 text-[#F2F7FF]'
                                          : 'bg-[#132A42] text-[#BDD0E2]'
                                    }`}>
                                      {e.finish_position || '--'}
                                    </span>
                                    <span className="flex-1 text-sm text-[#F2F7FF] truncate">{e.player_name || 'Unknown Player'}</span>
                                    {asNumber(e.payout_amount) > 0 && (
                                      <span className="text-sm font-semibold text-[#F2F7FF] shrink-0">
                                        {fmtMoney(e.payout_amount)}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                              {ranked.length > 0 && asArray(st.entries).length > Math.min(20, ranked.length) && (
                                <SatinButton
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setEntriesState((prev) => ({
                                    ...prev,
                                    [t.id]: { ...prev[t.id], showAll: !prev[t.id]?.showAll },
                                  }))}
                                  className="w-full min-h-[44px] py-2 text-xs font-semibold"
                                >
                                  {st.showAll
                                    ? 'Show Top 20 Only'
                                    : `Show All ${asArray(st.entries).length} Entries`}
                                </SatinButton>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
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
          />
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
