/**
 * Exports Hub
 * /commander/exports
 * Create & stream CSV/JSON exports across all room datasets plus Hendon Mob tournament results.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Download, FileText, Loader2, RefreshCw, Clock, Users, Trophy, BarChart3,
  Gift, Shield, X, DollarSign, ListChecks, Sparkles, FileSpreadsheet, RotateCcw, Search,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { busEmit } from '../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';
import { addDaysToKey, businessDateKey, formatDateKey } from '../../src/lib/commander/businessDate';

export const EXPORT_TYPES = [
  { value: 'players', label: 'Player Data', icon: Users, desc: 'Player Stats And Visit History', color: '#1981EC' },
  { value: 'member_roster', label: 'Member Roster', icon: Users, desc: 'Club Members, Tiers, Balances', color: '#38BDF8' },
  { value: 'sessions', label: 'Player Sessions', icon: Clock, desc: 'Check-Ins And Time Played', color: '#31A24C' },
  { value: 'tournaments', label: 'Tournaments', icon: Trophy, desc: 'Results, Entries, Payouts', color: '#22D3EE' },
  { value: 'analytics', label: 'Daily Analytics', icon: BarChart3, desc: 'Daily Metrics And Revenue', color: '#5AA9FF' },
  { value: 'cashier_ledger', label: 'Cashier Ledger', icon: DollarSign, desc: 'Buy-Ins, Cash-Outs, Time Sales', color: '#10B981' },
  { value: 'comps', label: 'Comp Transactions', icon: Gift, desc: 'Comp Earn And Redeem Log', color: '#86DAFF' },
  { value: 'promotions', label: 'Promotions', icon: Sparkles, desc: 'Room Promos And Payouts', color: '#3B82F6' },
  { value: 'waitlist_history', label: 'Waitlist History', icon: ListChecks, desc: 'Wait Times And Seating Rates', color: '#22D3EE' },
  { value: 'tax_w2g', label: 'Tax & W-2G Forms', icon: FileSpreadsheet, desc: 'Reportable Wins And Filings', color: '#EF4444' },
  { value: 'audit_logs', label: 'Audit Logs', icon: Shield, desc: 'Staff Actions And Security', color: '#BDD0E2' },
];

const STATUS_STYLES = {
  pending: { bg: 'bg-[#22D3EE]/15', text: 'text-[#22D3EE]', label: 'Pending' },
  processing: { bg: 'bg-[#0C55C0]/15', text: 'text-[#86DAFF]', label: 'Processing' },
  completed: { bg: 'bg-[#31A24C]/15', text: 'text-[#31A24C]', label: 'Ready' },
  failed: { bg: 'bg-[#EF4444]/15', text: 'text-[#EF4444]', label: 'Failed' },
};

/* Page Help tour (Dan, 2026-10-17: the header words moved behind the "?"). */
const EXPORT_STEPS = [
  {
    title: 'Create Export',
    body: 'Pick What To Export, Then Choose CSV Or JSON And An Optional Date Range.',
    target: '[data-tour="exp-create"]',
  },
  {
    title: 'Hendon Mob Export',
    body: 'Export Completed Tournament Results In Hendon Mob Format, Newest First.',
    target: '[data-tour="exp-hendon"]',
  },
  {
    title: 'Recent Exports',
    body: 'Every Export You Create Is Listed Here, Ready To Stream Download Again.',
    target: '[data-tour="exp-recent"]',
  },
];

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export function sortTournamentsNewestFirst(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const da = new Date(a?.scheduled_start || a?.actual_start || a?.ended_at || a?.created_at || 0).getTime();
    const db = new Date(b?.scheduled_start || b?.actual_start || b?.ended_at || b?.created_at || 0).getTime();
    return db - da;
  });
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export default function ExportsHub() {
  useEffect(() => { busEmit.sessionStart('commander-exports'); }, []);
  const router = useRouter();
  const [exportsList, setExportsList] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [creatingType, setCreatingType] = useState(null);
  const [downloadingExportId, setDownloadingExportId] = useState(null);
  const [downloadingTournamentKey, setDownloadingTournamentKey] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [message, setMessage] = useState(null);
  const [showOptions, setShowOptions] = useState(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [format, setFormat] = useState('csv');
  const [modalError, setModalError] = useState('');
  const [hendonSearch, setHendonSearch] = useState('');
  const [showAllTournaments, setShowAllTournaments] = useState(false);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        setLoading(false);
        return;
      }
      setVenueId(s.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
    }
  }, [router]);

  const fetchData = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    try {
      const [expRes, tRes] = await Promise.all([
        commanderFetch(`/api/commander/exports?venue_id=${venueId}&limit=50`).catch(() => null),
        commanderFetch(`/api/commander/tournaments?venue_id=${venueId}&status=completed&sort=desc&limit=50`).catch(() => null),
      ]);

      const expJson = expRes ? await readJson(expRes) : null;
      const tJson = tRes ? await readJson(tRes) : null;

      if (!expRes || apiFailed(expRes, expJson)) {
        setLoadError(apiError(expRes, expJson, 'Exports'));
        return;
      }

      setLoadError('');
      const parsedExports = asArray(apiData(expJson).exports).length > 0
        ? asArray(apiData(expJson).exports)
        : asArray(expJson?.exports);
      setExportsList(parsedExports);

      if (tRes && !apiFailed(tRes, tJson)) {
        const rawTournaments = asArray(apiData(tJson).tournaments).length > 0
          ? asArray(apiData(tJson).tournaments)
          : asArray(tJson?.data);
        setTournaments(sortTournamentsNewestFirst(rawTournaments));
      } else {
        setTournaments([]);
      }
    } catch (err) {
      console.warn(err);
      setLoadError('Could Not Load Exports');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (venueId) fetchData();
  }, [venueId, fetchData]);

  useCommanderSync(venueId || '', () => fetchData(), { entities: ['exports', 'tournaments'] });

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(t);
  }, [message]);

  const openOptionsModal = (exportType) => {
    setDateFrom('');
    setDateTo('');
    setFormat('csv');
    setModalError('');
    setShowOptions(exportType);
  };

  const applyDatePreset = (preset) => {
    const today = businessDateKey(new Date());
    setModalError('');
    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
    } else if (preset === 'today') {
      setDateFrom(today);
      setDateTo(today);
    } else if (preset === '7d') {
      setDateFrom(addDaysToKey(today, -6));
      setDateTo(today);
    } else if (preset === '30d') {
      setDateFrom(addDaysToKey(today, -29));
      setDateTo(today);
    } else if (preset === 'ytd') {
      setDateFrom(`${today.slice(0, 4)}-01-01`);
      setDateTo(today);
    }
  };

  const createExport = async (exportType, overrides = null) => {
    const useFrom = overrides ? overrides.date_from : dateFrom;
    const useTo = overrides ? overrides.date_to : dateTo;
    const useFmt = overrides ? overrides.format : format;

    if (useFrom && useTo && useFrom > useTo) {
      setModalError('From Date Must Be On Or Before To Date');
      return;
    }

    setModalError('');
    setCreatingType(exportType);
    try {
      const res = await commanderFetch('/api/commander/exports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          export_type: exportType,
          date_from: useFrom || undefined,
          date_to: useTo || undefined,
          format: useFmt || 'csv',
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setMessage({ type: 'error', text: extractErrorMsg(json, `Export Failed (${res.status})`) });
        return;
      }

      const createdJob = apiData(json).export || json?.export;
      if (createdJob?.status === 'failed') {
        setMessage({ type: 'error', text: createdJob.error_message || 'Export Processing Failed' });
      } else {
        setMessage({ type: 'success', text: 'Export Ready For Download' });
      }
      setShowOptions(null);
      await fetchData();
      broadcastChange('exports');
    } catch {
      setMessage({ type: 'error', text: 'Network Error Creating Export' });
    } finally {
      setCreatingType(null);
    }
  };

  const downloadExport = async (exp) => {
    if (!exp?.id) return;
    setDownloadingExportId(exp.id);
    try {
      const res = await commanderFetch(`/api/commander/exports/${exp.id}/download`);
      if (!res.ok) {
        const json = await readJson(res);
        setMessage({ type: 'error', text: extractErrorMsg(json, `Download Failed (${res.status})`) });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateSlug = exp.created_at ? businessDateKey(new Date(exp.created_at)) : businessDateKey(new Date());
      a.href = url;
      a.download = `${exp.export_type || 'export'}_${dateSlug}.${exp.format || 'csv'}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setMessage({ type: 'error', text: 'Network Error Downloading Export' });
    } finally {
      setDownloadingExportId(null);
    }
  };

  const exportHendonMob = async (tournamentId, fmt = 'csv') => {
    const lockKey = `${tournamentId}:${fmt}`;
    setDownloadingTournamentKey(lockKey);
    try {
      const res = await commanderFetch(`/api/commander/exports/hendon-mob?tournament_id=${tournamentId}&format=${fmt}`);
      if (!res.ok) {
        const json = await readJson(res);
        setMessage({ type: 'error', text: extractErrorMsg(json, `Hendon Mob Export Failed (${res.status})`) });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hendon_mob_${tournamentId}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
      setMessage({ type: 'success', text: `Hendon Mob ${fmt.toUpperCase()} Downloaded` });
    } catch {
      setMessage({ type: 'error', text: 'Network Error Downloading Hendon Mob Export' });
    } finally {
      setDownloadingTournamentKey(null);
    }
  };

  const filteredTournaments = useMemo(() => {
    const q = hendonSearch.trim().toLowerCase();
    const list = q
      ? tournaments.filter(t => String(t.name || '').toLowerCase().includes(q))
      : tournaments;
    return showAllTournaments ? list : list.slice(0, 6);
  }, [tournaments, hendonSearch, showAllTournaments]);

  const activeExportMeta = EXPORT_TYPES.find(et => et.value === showOptions);

  return (
    <CommanderLayout title="Data Exports" backHref="/commander/reports">
      <SEOHead
        title="Commander - Data Exports"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Data Exports"
          summary="Download Venue Data As CSV Or JSON, Stream Completed Exports, Or Generate Hendon Mob Tournament Files."
          steps={EXPORT_STEPS}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button
            type="button"
            onClick={() => fetchData()}
            className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#445E77] flex items-center justify-center active:bg-[#1B3753]"
            aria-label="Refresh Exports"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </button>
        </PageBar>

        {message && (
          <div className="px-4 pt-3">
            <div className={`px-4 py-2.5 rounded-xl text-sm font-medium ${
              message.type === 'success'
                ? 'bg-[#31A24C]/15 text-[#31A24C] border border-[#31A24C]/30'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
            }`}>
              {message.text}
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
          </div>
        ) : loadError ? (
          <div className="px-4 py-6">
            <LoadError message={loadError} onRetry={() => fetchData()} />
          </div>
        ) : (
          <div className="px-4 py-4 space-y-4">
            {/* Export Catalog */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4" data-tour="exp-create">
              <h2 className="text-sm font-bold text-white mb-3">Create Export</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {EXPORT_TYPES.map(et => (
                  <button
                    key={et.value}
                    type="button"
                    onClick={() => openOptionsModal(et.value)}
                    className="bg-[#132A42]/40 rounded-xl p-3.5 text-left hover:bg-[#132A42]/70 border border-[#445E77]/60 hover:border-[#86DAFF]/60 transition-colors"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <et.icon className="w-4 h-4 shrink-0" style={{ color: et.color }} />
                      <span className="text-sm font-semibold text-white">{et.label}</span>
                    </div>
                    <p className="text-xs text-[#BDD0E2]">{et.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Hendon Mob Section (Newest First + Search + Show All) */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4" data-tour="exp-hendon">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-[#22D3EE]" />
                  Hendon Mob Export ({tournaments.length})
                </h2>
                {tournaments.length > 0 && (
                  <div className="relative min-w-[200px]">
                    <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={hendonSearch}
                      onChange={e => setHendonSearch(e.target.value)}
                      placeholder="Filter Tournaments..."
                      aria-label="Filter Completed Tournaments"
                      className="w-full pl-9 pr-3 py-1.5 bg-[#132A42] border border-[#445E77] rounded-lg text-xs text-white placeholder-[#93A9C0] focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {filteredTournaments.length === 0 ? (
                <p className="text-sm text-[#BDD0E2] py-4 text-center">No Completed Tournaments Found</p>
              ) : (
                <div className="space-y-2">
                  {filteredTournaments.map(t => {
                    const eventDate = t.scheduled_start || t.actual_start || t.ended_at || t.created_at;
                    const eventDateKey = eventDate ? businessDateKey(new Date(eventDate)) : '';
                    const prizePool = Number(t.actual_prizepool) || Number(t.guaranteed_pool) || 0;
                    const csvBusy = downloadingTournamentKey === `${t.id}:csv`;
                    const jsonBusy = downloadingTournamentKey === `${t.id}:json`;
                    return (
                      <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-[#132A42]/40 border border-[#445E77]/40 rounded-xl">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white truncate">{t.name}</p>
                          <p className="text-xs text-[#BDD0E2]">
                            {eventDateKey ? formatDateKey(eventDateKey, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Completed'}
                            {t.current_entries ? ` • ${t.current_entries} Entries` : ''}
                            {prizePool > 0 ? ` • $${prizePool.toLocaleString()} Pool` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => exportHendonMob(t.id, 'csv')}
                            disabled={csvBusy}
                            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold disabled:opacity-50 flex items-center gap-1"
                          >
                            {csvBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                            CSV
                          </button>
                          <button
                            type="button"
                            onClick={() => exportHendonMob(t.id, 'json')}
                            disabled={jsonBusy}
                            className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-[#F2F7FF] text-xs font-semibold disabled:opacity-50 flex items-center gap-1"
                          >
                            {jsonBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                            JSON
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {tournaments.length > 6 && !hendonSearch.trim() && (
                <button
                  type="button"
                  onClick={() => setShowAllTournaments(prev => !prev)}
                  className="mt-3 text-xs font-semibold text-[#86DAFF] hover:underline"
                >
                  {showAllTournaments ? 'Show Recent 6 Tournaments' : `Show All ${tournaments.length} Tournaments`}
                </button>
              )}
            </div>

            {/* Recent Exports (Streaming Download + Failed Retry) */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden" data-tour="exp-recent">
              <div className="px-4 py-3 border-b border-[#445E77]">
                <h2 className="text-sm font-bold text-white">Recent Exports</h2>
              </div>
              {exportsList.length > 0 ? (
                <div className="divide-y divide-[#445E77]/60">
                  {exportsList.map(exp => {
                    const st = STATUS_STYLES[exp.status] || STATUS_STYLES.pending;
                    const meta = EXPORT_TYPES.find(e => e.value === exp.export_type);
                    const isDownloading = downloadingExportId === exp.id;
                    const isRetrying = creatingType === exp.export_type;
                    const createdKey = exp.created_at ? businessDateKey(new Date(exp.created_at)) : '';
                    return (
                      <div key={exp.id} className="px-4 py-3 flex items-center gap-3">
                        <FileText className="w-5 h-5 text-[#86DAFF] shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-white">
                            {meta?.label || String(exp.export_type || 'Export').replace(/_/g, ' ')}
                          </p>
                          <p className="text-xs text-[#BDD0E2]">
                            {String(exp.format || 'csv').toUpperCase()}
                            {exp.row_count != null ? ` • ${exp.row_count} Rows` : ''}
                            {exp.file_size ? ` • ${formatBytes(exp.file_size)}` : ''}
                            {createdKey ? ` • ${formatDateKey(createdKey, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                          </p>
                          {exp.status === 'failed' && exp.error_message && (
                            <p className="text-xs text-[#EF4444] mt-0.5">{exp.error_message}</p>
                          )}
                        </div>
                        <span className={`text-xs px-2.5 py-0.5 rounded-full font-semibold ${st.bg} ${st.text}`}>
                          {st.label}
                        </span>
                        {exp.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => downloadExport(exp)}
                            disabled={isDownloading}
                            aria-label={`Download ${meta?.label || exp.export_type}`}
                            className="px-3 py-1.5 rounded-lg bg-[#31A24C]/15 border border-[#31A24C]/40 text-[#31A24C] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {isDownloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                            Download
                          </button>
                        )}
                        {exp.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => createExport(exp.export_type, {
                              date_from: exp.date_from || '',
                              date_to: exp.date_to || '',
                              format: exp.format || 'csv',
                            })}
                            disabled={isRetrying}
                            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {isRetrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                            Retry
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-[#BDD0E2] text-sm">No Exports Yet</div>
              )}
            </div>
          </div>
        )}

        {/* Export Options Modal */}
        {showOptions && (
          <div className="fixed inset-0 bg-black/75 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Export Options">
            <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-lg rounded-t-3xl sm:rounded-2xl overflow-hidden">
              <div className="px-4 py-4 border-b border-[#445E77] flex items-center justify-between">
                <h2 className="text-lg font-bold text-white">
                  Export {activeExportMeta?.label || showOptions.replace(/_/g, ' ')}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowOptions(null)}
                  className="p-2 rounded-lg active:bg-[#132A42]"
                  aria-label="Close Modal"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>
              <div className="p-4 space-y-4">
                {/* Date Presets */}
                <div>
                  <label className="text-xs text-[#BDD0E2] mb-1.5 block">Quick Date Presets</label>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { k: 'today', l: 'Today' },
                      { k: '7d', l: 'Last 7 Days' },
                      { k: '30d', l: 'Last 30 Days' },
                      { k: 'ytd', l: 'Year To Date' },
                      { k: 'all', l: 'All Time' },
                    ].map(pr => (
                      <button
                        key={pr.k}
                        type="button"
                        onClick={() => applyDatePreset(pr.k)}
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:border-[#86DAFF]"
                      >
                        {pr.l}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] mb-1.5 block">From Date</label>
                    <input
                      type="date"
                      value={dateFrom}
                      onChange={e => { setDateFrom(e.target.value); setModalError(''); }}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] mb-1.5 block">To Date</label>
                    <input
                      type="date"
                      value={dateTo}
                      onChange={e => { setDateTo(e.target.value); setModalError(''); }}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>
                </div>

                {modalError && (
                  <p className="text-xs font-medium text-[#EF4444]">{modalError}</p>
                )}

                <div>
                  <label className="text-xs text-[#BDD0E2] mb-1.5 block">Format</label>
                  <div className="flex gap-2">
                    {['csv', 'json'].map(f => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFormat(f)}
                        className={`flex-1 py-2.5 rounded-xl text-sm font-semibold uppercase ${
                          format === f ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => createExport(showOptions)}
                  disabled={Boolean(creatingType)}
                  className="w-full py-3.5 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-bold text-base flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {creatingType ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
                  Create Export
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </CommanderLayout>
  );
}
