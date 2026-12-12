/**
 * Series & Player-Of-The-Year (POY) Points Engine Panel
 * Interactive #SMARTERDESIGN leaderboard panel with formula selector,
 * year picker, ranked standings table, formula-safe CSV export, and
 * printable POY certificate support.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Trophy, Award, Download, Printer, RefreshCw, Loader2, Crown, Tv, Calendar, SlidersHorizontal, X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { yearOfKey } from '../../../lib/commander/businessDate';
import { useBusinessToday } from '../../../hooks/useVenueTimeZone';
import { POY_FORMULAS, formatLeaderboardCsv } from '../../../lib/commander/seriesPointsEngine';

const FORMULA_OPTIONS = Object.entries(POY_FORMULAS).map(([value, label]) => ({
  value,
  label,
}));

function formatCurrency(amount) {
  const n = Number(amount);
  const safe = Number.isFinite(n) ? n : 0;
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function extractErrorMessage(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function SeriesPoyPanel({ venueId = null, venueName = '', onClose = null }) {
  const todayKey = useBusinessToday();

  const [year, setYear] = useState(null);
  const [formula, setFormula] = useState('wsop_weighted');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [payload, setPayload] = useState({
    year: null,
    venue: { id: venueId, name: venueName },
    formula: 'wsop_weighted',
    formula_label: POY_FORMULAS.wsop_weighted,
    total_events: 0,
    total_players: 0,
    standings: [],
  });

  // Initialize default business year after mount (never in useState initializer)
  useEffect(() => {
    if (year !== null) return;
    const derived = todayKey ? yearOfKey(todayKey) : null;
    if (derived && Number.isInteger(derived)) {
      setYear(derived);
    } else if (typeof window !== 'undefined') {
      setYear(new Date().getFullYear());
    }
  }, [todayKey, year]);

  useEffect(() => {
    if (!statusNotice) return undefined;
    const timer = setTimeout(() => setStatusNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [statusNotice]);

  const yearChoices = useMemo(() => {
    const baseYear = (todayKey ? yearOfKey(todayKey) : null) || year || 2026;
    return [0, 1, 2, 3, 4].map((offset) => baseYear - offset);
  }, [todayKey, year]);

  const fetchPoyStandings = useCallback(async (signal = undefined) => {
    if (!year) return;
    setLoading(true);
    setErrorMessage('');
    try {
      const params = new URLSearchParams({
        year: String(year),
        formula,
        format: 'json',
      });
      if (venueId) params.set('venue_id', String(venueId));

      const res = await commanderFetch(
        `/api/commander/tournaments/series-poy?${params.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMessage(extractErrorMessage(json, 'Could Not Load Series POY Standings'));
        return;
      }

      const data = apiData(json);
      setPayload({
        year: data.year || year,
        venue: data.venue || { id: venueId, name: venueName },
        formula: data.formula || formula,
        formula_label: data.formula_label || POY_FORMULAS[formula] || POY_FORMULAS.wsop_weighted,
        total_events: Number(data.total_events || 0),
        total_players: Number(data.total_players || 0),
        standings: asArray(data.standings),
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[SeriesPoyPanel] Fetch error:', err);
      setErrorMessage('Could Not Load Series POY Standings');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [year, formula, venueId, venueName]);

  useEffect(() => {
    if (!year) return undefined;
    const controller = new AbortController();
    fetchPoyStandings(controller.signal);
    return () => controller.abort();
  }, [year, fetchPoyStandings]);

  const handleDownloadCsv = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (!payload.standings.length) {
      setStatusNotice('No POY Standings Available To Export');
      return;
    }
    const csvContent = formatLeaderboardCsv(payload.standings);
    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `series-poy-${payload.year || year || 'season'}-${payload.formula}.csv`);
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
    setStatusNotice('POY CSV Downloaded');
  };

  const handlePrintCertificate = () => {
    if (typeof window === 'undefined') return;
    window.print();
  };

  const standings = payload.standings;
  const leader = standings[0] || null;
  const displayVenueName = payload.venue?.name || venueName || 'Club Commander Poker Room';
  const tvPoyHref = `/commander/displays/leaderboard?mode=poy${venueId ? `&venue_id=${encodeURIComponent(venueId)}` : ''}`;

  return (
    <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden text-[#F2F7FF]">
      {/* Printable POY Certificate Banner */}
      <div className="hidden print:block p-6 border-b-2 border-[#0C55C0] bg-[#FFFFFF] text-[#040D18]">
        <p className="text-xs font-bold uppercase tracking-widest text-[#0C55C0]">
          Official Player Of The Year Certificate
        </p>
        <h2 className="text-2xl font-extrabold mt-1">
          {displayVenueName} - {payload.year || year} Series POY Standings
        </h2>
        <p className="text-sm text-[#445E77] mt-1">
          Scoring Model: {payload.formula_label} | Events Scored: {payload.total_events.toLocaleString()} | Ranked Players: {payload.total_players.toLocaleString()}
        </p>
        {leader && (
          <div className="mt-4 p-4 border border-[#0C55C0] rounded-xl bg-[#F2F7FF]">
            <p className="text-xs font-bold uppercase tracking-wider text-[#0C55C0]">
              Current Player Of The Year Leader
            </p>
            <p className="text-xl font-extrabold text-[#040D18] mt-1">{leader.player_name}</p>
            <p className="text-sm text-[#132A42] mt-1">
              {Number(leader.total_points || 0).toLocaleString()} Points | {leader.wins} Wins | {leader.final_tables} Final Tables | {leader.cashes} Cashes | {formatCurrency(leader.total_prizes)} Total Prizes
            </p>
          </div>
        )}
      </div>

      {/* Header */}
      <div className="px-5 py-4 bg-[#0D192E] border-b border-[#2A4560] flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
            <Trophy className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-[#FFFFFF] truncate">Series POY Engine</h2>
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/30">
                {payload.formula_label}
              </span>
            </div>
            <p className="text-xs text-[#BDD0E2] mt-0.5 truncate">
              Multi-Event Player Of The Year Points Across {displayVenueName}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={tvPoyHref}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] px-3 rounded-xl bg-[#132A42] border border-[#2A4560] text-[#F2F7FF] hover:text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5"
          >
            <Tv className="w-4 h-4 text-[#F2F7FF]" />
            POY TV Display
          </a>
          <button
            type="button"
            onClick={handlePrintCertificate}
            className="min-h-[40px] px-3 rounded-xl bg-[#132A42] border border-[#2A4560] text-[#BDD0E2] hover:text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5"
          >
            <Printer className="w-4 h-4 text-[#F2F7FF]" />
            Print POY Certificate
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="min-h-[40px] px-3.5 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            Download POY CSV
          </button>
          {typeof onClose === 'function' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Series POY Engine"
              className="min-w-[40px] min-h-[40px] rounded-xl bg-[#132A42] border border-[#2A4560] text-[#BDD0E2] hover:text-[#FFFFFF] flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Controls Bar */}
      <div className="px-5 py-4 border-b border-[#2A4560] bg-[#040D18]/50 flex flex-wrap items-end gap-3 print:hidden">
        <div className="flex-1 min-w-[220px]">
          <label
            htmlFor="series-poy-formula"
            className="flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#F2F7FF]" />
            Scoring Formula
          </label>
          <select
            id="series-poy-formula"
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] text-sm text-[#FFFFFF] focus:border-[#1054AE] focus:outline-none"
          >
            {FORMULA_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="w-36">
          <label
            htmlFor="series-poy-year"
            className="flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5"
          >
            <Calendar className="w-3.5 h-3.5 text-[#F2F7FF]" />
            Season Year
          </label>
          <select
            id="series-poy-year"
            value={year || ''}
            onChange={(e) => setYear(parseInt(e.target.value, 10))}
            className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] text-sm text-[#FFFFFF] focus:border-[#1054AE] focus:outline-none"
          >
            {yearChoices.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => fetchPoyStandings()}
          disabled={loading}
          className="min-h-[44px] px-4 rounded-xl bg-[#132A42] border border-[#2A4560] text-[#F2F7FF] hover:text-[#FFFFFF] text-xs font-bold flex items-center gap-2 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh Standings
        </button>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-5 py-4 border-b border-[#2A4560] print:hidden">
        <div className="rounded-xl bg-[#0D192E] border border-[#2A4560] p-3">
          <p className="text-xs font-semibold text-[#7F97B0] uppercase tracking-wider">Season Year</p>
          <p className="text-lg font-extrabold text-[#FFFFFF] mt-1 font-mono">{payload.year || year || '--'}</p>
        </div>
        <div className="rounded-xl bg-[#0D192E] border border-[#2A4560] p-3">
          <p className="text-xs font-semibold text-[#7F97B0] uppercase tracking-wider">Events Scored</p>
          <p className="text-lg font-extrabold text-[#F2F7FF] mt-1 font-mono">
            {payload.total_events.toLocaleString()}
          </p>
        </div>
        <div className="rounded-xl bg-[#0D192E] border border-[#2A4560] p-3">
          <p className="text-xs font-semibold text-[#7F97B0] uppercase tracking-wider">Ranked Players</p>
          <p className="text-lg font-extrabold text-[#F2F7FF] mt-1 font-mono">
            {payload.total_players.toLocaleString()}
          </p>
        </div>
        <div className="rounded-xl bg-[#0D192E] border border-[#2A4560] p-3">
          <p className="text-xs font-semibold text-[#7F97B0] uppercase tracking-wider">Current Leader</p>
          <p className="text-sm font-bold text-[#F2F7FF] mt-1 truncate">
            {leader ? `${leader.player_name} (${Number(leader.total_points || 0).toLocaleString()} Pts)` : 'No Leader Yet'}
          </p>
        </div>
      </div>

      {/* Inline Status / Error Banner */}
      {statusNotice && (
        <div className="mx-5 mt-4 px-4 py-2.5 rounded-xl bg-[#0C55C0]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF] print:hidden">
          {statusNotice}
        </div>
      )}

      {errorMessage && (
        <div className="mx-5 mt-4 px-4 py-3 rounded-xl bg-[#2A0A0A] border border-[#445E77] flex items-center justify-between gap-3 print:hidden">
          <p className="text-xs font-semibold text-[#F2F7FF]">{errorMessage}</p>
          <button
            type="button"
            onClick={() => fetchPoyStandings()}
            className="px-3 py-1.5 rounded-lg bg-[#132A42] text-[#F2F7FF] text-xs font-bold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Standings Table */}
      <div className="p-5">
        {loading ? (
          <div className="py-14 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
            <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" />
            <span>Calculating Series POY Standings...</span>
          </div>
        ) : standings.length === 0 ? (
          <div className="py-12 px-4 text-center rounded-xl bg-[#040D18]/60 border border-[#2A4560]">
            <Award className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
            <p className="text-sm font-bold text-[#F2F7FF]">No POY Results For {payload.year || year}</p>
            <p className="text-xs text-[#BDD0E2] mt-1">
              Complete Tournaments With Finishing Positions To Populate Player Of The Year Standings.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#2A4560]">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-[#040D18] border-b border-[#2A4560] text-xs text-[#BDD0E2] uppercase tracking-wider">
                  <th className="text-left py-3 px-3 font-semibold">Rank</th>
                  <th className="text-left py-3 px-3 font-semibold">Player</th>
                  <th className="text-right py-3 px-3 font-semibold">Points</th>
                  <th className="text-right py-3 px-3 font-semibold">Wins</th>
                  <th className="text-right py-3 px-3 font-semibold">Final Tables</th>
                  <th className="text-right py-3 px-3 font-semibold">Cashes</th>
                  <th className="text-right py-3 px-3 font-semibold">Total Prizes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#132A42]">
                {standings.map((row) => {
                  const isFirst = row.rank === 1;
                  const isTopThree = row.rank <= 3;
                  return (
                    <tr
                      key={row.player_key || `${row.rank}-${row.player_name}`}
                      className={isFirst ? 'bg-[#0C55C0]/15' : 'hover:bg-[#132A42]/50'}
                    >
                      <td className="py-3 px-3 font-mono font-bold whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                            isFirst
                              ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                              : isTopThree
                                ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                                : 'bg-[#132A42] text-[#BDD0E2]'
                          }`}
                        >
                          {isFirst && <Crown className="w-3.5 h-3.5" />}
                          #{row.rank}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-semibold text-[#FFFFFF]">
                        <div className="flex flex-col">
                          <span>{row.player_name}</span>
                          <span className="text-xs font-normal text-[#7F97B0]">
                            {row.events_played} Event{row.events_played === 1 ? '' : 's'}
                            {row.best_finish ? ` | Best Finish #${row.best_finish}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-extrabold text-[#F2F7FF]">
                        {Number(row.total_points || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-[#F2F7FF]">
                        {Number(row.wins || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-[#F2F7FF]">
                        {Number(row.final_tables || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-[#BDD0E2]">
                        {Number(row.cashes || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-semibold text-[#F2F7FF]">
                        {formatCurrency(row.total_prizes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
