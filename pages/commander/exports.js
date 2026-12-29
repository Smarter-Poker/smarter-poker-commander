/**
 * Exports Hub
 * /commander/exports
 * Pick a dataset, pick a range and format, and the file downloads. Recent
 * exports stay for seven days. Accounting journals, the room snapshot and
 * Hendon Mob tournament files sit below.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Download, Loader2, RefreshCw, X, RotateCcw, Search, ChevronRight,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import cobaltStyles from '../../src/components/commander/reports/CobaltReports.module.css';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';
const AccountingConnections = dynamic(
  () => import('../../src/components/commander/exports/AccountingConnections'),
  { ssr: false }
);
const DealerPayrollExportCard = dynamic(
  () => import('../../src/components/commander/exports/DealerPayrollExportCard'),
  { ssr: false }
);
import {
  canRoleExportType,
  exportStageForProgress,
  isSensitiveExportType,
} from '../../src/lib/commander/asyncExportRunner';
import { busEmit } from '../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { businessDateKey, formatDateKey } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { exportPresetRange } from '../../src/lib/commander/exportPresets';
import {
  buildAccountingJournalLines,
  journalSummaryFromDayMoney,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  triggerTextDownload,
} from '../../src/lib/commander/accountingExport';
import styles from '../../styles/CommanderExports.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
/** Rendered Commander tool artwork (public/images/commander/poker-tools). */
export const exportArtSrc = (art) => `${ASSET_PREFIX}/images/commander/poker-tools/${art}.webp`;

export const EXPORT_TYPES = [
  { value: 'players', label: 'Player Data', art: 'reports-player-activity', desc: 'Player Stats And Visit History' },
  { value: 'member_roster', label: 'Member Roster', art: 'members', desc: 'Club Members, Tiers, Balances' },
  { value: 'sessions', label: 'Player Sessions', art: 'time-billing', desc: 'Check-Ins And Time Played' },
  { value: 'tournaments', label: 'Tournaments', art: 'reports-tournament-results', desc: 'Results, Entries, Payouts' },
  { value: 'analytics', label: 'Daily Analytics', art: 'reports-analytics-daily', desc: 'Daily Metrics And Revenue' },
  { value: 'cashier_ledger', label: 'Cashier Ledger', art: 'cashier', desc: 'Buy-Ins, Cash-Outs, Time Sales' },
  { value: 'comps', label: 'Comp Transactions', art: 'comps', desc: 'Comp Earn And Redeem Log' },
  { value: 'promotions', label: 'Promotions', art: 'promotions', desc: 'Room Promos And Payouts' },
  { value: 'waitlist_history', label: 'Waitlist History', art: 'reports-waitlist-metrics', desc: 'Wait Times And Seating Rates' },
  { value: 'tax_w2g', label: 'Tax & W-2G Forms', art: 'reports-tax-compliance', desc: 'Reportable Wins And Filings' },
  { value: 'audit_logs', label: 'Audit Logs', art: 'reports-staff-activity', desc: 'Staff Actions And Security' },
];

/**
 * The export processor reads 1,000 rows a page and stops at this many rows
 * (EXPORT_ROW_LIMIT in src/lib/commander/pagedRead.js); a job that stopped
 * there carries row_limit_reached.
 */
export const EXPORT_ROW_CAP = 250000;

const STATUS_STYLES = {
  pending: { color: '#F2F7FF', label: 'Pending' },
  processing: { color: '#F2F7FF', label: 'Processing' },
  completed: { color: '#F2F7FF', label: 'Ready' },
  empty: { color: '#BDD0E2', label: 'No Rows' },
  expired: { color: '#BDD0E2', label: 'Expired' },
  failed: { color: '#F87171', label: 'Failed' },
};

const DATE_PRESETS = [
  { k: 'all', l: 'All Time' },
  { k: 'today', l: 'Today' },
  { k: '7d', l: 'Last 7 Days' },
  { k: '30d', l: 'Last 30 Days' },
  { k: 'ytd', l: 'Year To Date' },
];

const FORMAT_CHOICES = [
  { k: 'csv', l: 'CSV (Spreadsheet)' },
  { k: 'json', l: 'JSON (Raw Data)' },
];

/* Page Help tour (Dan, 2026-10-17: the header words moved behind the "?"). */
const EXPORT_STEPS = [
  {
    title: 'Export A Dataset',
    body: 'Pick What To Export, Then Choose A Date Range And CSV Or JSON. The File Downloads As Soon As It Is Ready.',
    target: '[data-tour="exp-create"]',
  },
  {
    title: 'Recent Exports',
    body: 'Every Export Is Kept Here For Seven Days, Ready To Download Again.',
    target: '[data-tour="exp-recent"]',
  },
  {
    title: 'Accounting And Room Snapshot',
    body: 'Download Today\'s Balanced Journal For QuickBooks Online Or Xero, Post A Closed Day Straight To A Connected QuickBooks Online Or Xero, Or Download A JSON Snapshot Of The Room.',
    target: '[data-tour="exp-accounting"]',
  },
  {
    title: 'Hendon Mob Export',
    body: 'Export Completed Tournament Results In Hendon Mob Format, Newest First.',
    target: '[data-tour="exp-hendon"]',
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

/**
 * What a recent export row can do right now. A finished job whose seven days
 * are up is 'expired' (the download route answers 410), and a finished job
 * with no rows is 'empty' (its CSV is a zero-byte file).
 */
export function exportRowState(exp, nowMs = Date.now()) {
  const status = String(exp?.status || 'pending');
  if (status !== 'completed') return STATUS_STYLES[status] ? status : 'pending';
  const expiresMs = exp?.expires_at ? new Date(exp.expires_at).getTime() : NaN;
  if (Number.isFinite(expiresMs) && expiresMs < nowMs) return 'expired';
  if (exp?.row_count === 0) return 'empty';
  return 'completed';
}

/** The words for a job's date range: "All Time", one day, or "From - To". */
export function exportRangeLabel(from, to) {
  const fmt = (k) => formatDateKey(String(k).slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' });
  if (!from && !to) return 'All Time';
  if (from && to) return from === to ? fmt(from) : `${fmt(from)} To ${fmt(to)}`;
  return from ? `From ${fmt(from)}` : `Through ${fmt(to)}`;
}

function ExportArt({ art, small = false }) {
  return (
    <span className={`${styles.artWell} ${small ? styles.artSmall : ''}`} aria-hidden="true">
      <img src={exportArtSrc(art)} width={160} height={160} alt="" draggable={false} loading="lazy" />
    </span>
  );
}

export default function ExportsHub() {
  useEffect(() => { busEmit.sessionStart('commander-exports'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const [exportsList, setExportsList] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [tournamentError, setTournamentError] = useState('');
  const [creatingType, setCreatingType] = useState(null);
  const [retryingId, setRetryingId] = useState(null);
  const [downloadingExportId, setDownloadingExportId] = useState(null);
  const [downloadingTournamentKey, setDownloadingTournamentKey] = useState(null);
  const [exportingAccounting, setExportingAccounting] = useState(null);
  const [downloadingServerGlFormat, setDownloadingServerGlFormat] = useState('');
  const [downloadingSnapshot, setDownloadingSnapshot] = useState(false);
  const [downloadingLeagueAudit, setDownloadingLeagueAudit] = useState(null);
  const [downloadingRegulatorBinder, setDownloadingRegulatorBinder] = useState(false);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('Poker Room');
  const [staffRole, setStaffRole] = useState('');
  const [permissionDenied, setPermissionDenied] = useState(null);
  const [message, setMessage] = useState(null);
  const [showOptions, setShowOptions] = useState(null);
  const [preset, setPreset] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [format, setFormat] = useState('csv');
  const [modalError, setModalError] = useState('');
  const [hendonSearch, setHendonSearch] = useState('');
  const [showAllTournaments, setShowAllTournaments] = useState(false);
  const [showAllExports, setShowAllExports] = useState(false);
  const [nowMs, setNowMs] = useState(0);
  const [businessToday, setBusinessToday] = useState('');
  const loadedOnce = useRef(false);
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef(null);
  const savingFileIdsRef = useRef(new Set());

  useEffect(() => {
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        setLoading(false);
        return;
      }
      setVenueId(s.venue_id);
      if (s.venue_name) setVenueName(s.venue_name);
      if (s.role) setStaffRole(String(s.role).toLowerCase());
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
    }
  }, [router]);

  const fetchData = useCallback(async () => {
    if (!venueId) return;
    const seq = ++fetchSeqRef.current;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const { signal } = controller;

    // Only the first load blanks the page; a refresh keeps what is on screen.
    if (loadedOnce.current) setRefreshing(true);
    else setLoading(true);
    try {
      const [expRes, tRes] = await Promise.all([
        commanderFetch(`/api/commander/exports?venue_id=${venueId}&limit=50`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/tournaments?venue_id=${venueId}&status=completed&sort=desc&limit=50`, { signal }).catch(() => null),
      ]);
      if (signal.aborted || seq !== fetchSeqRef.current) return;

      const expJson = expRes ? await readJson(expRes) : null;
      const tJson = tRes ? await readJson(tRes) : null;
      if (signal.aborted || seq !== fetchSeqRef.current) return;

      if (!expRes || apiFailed(expRes, expJson)) {
        setLoadError(apiError(expRes, expJson, 'Exports'));
        return;
      }

      setLoadError('');
      loadedOnce.current = true;
      setNowMs(Date.now());
      const parsedExports = asArray(apiData(expJson).exports).length > 0
        ? asArray(apiData(expJson).exports)
        : asArray(expJson?.exports);
      setExportsList(parsedExports);
      if (typeof apiData(expJson).business_today === 'string') setBusinessToday(apiData(expJson).business_today);

      if (tRes && !apiFailed(tRes, tJson)) {
        const rawTournaments = asArray(apiData(tJson).tournaments).length > 0
          ? asArray(apiData(tJson).tournaments)
          : asArray(tJson?.data);
        setTournaments(sortTournamentsNewestFirst(rawTournaments));
        setTournamentError('');
      } else {
        setTournaments([]);
        setTournamentError(apiError(tRes, tJson, 'Completed Tournaments'));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted || seq !== fetchSeqRef.current) return;
      console.warn(err);
      setLoadError('Could Not Load Exports');
    } finally {
      if (!signal.aborted && seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    fetchData();
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [venueId, fetchData]);

  useCommanderSync(venueId || '', () => fetchData(), { entities: ['exports', 'tournaments'] });

  // A failure stays up longer than a confirmation: it is the one to read.
  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), message.type === 'error' ? 9000 : 4500);
    return () => clearTimeout(t);
  }, [message]);

  // Poll running/processing export jobs for live chunked progress until terminal state.
  const activePollIdsKey = useMemo(
    () => exportsList
      .filter((exp) => exp?.id && (exp.status === 'pending' || exp.status === 'processing'))
      .map((exp) => exp.id)
      .slice(0, 5)
      .join(','),
    [exportsList]
  );

  const exportPollGenRef = useRef(0);
  useEffect(() => {
    exportPollGenRef.current += 1;
    return () => {
      exportPollGenRef.current += 1;
    };
  }, [venueId, activePollIdsKey]);

  const pollActiveExportJobs = useCallback(async () => {
    if (!venueId || !activePollIdsKey) return;
    const ids = activePollIdsKey.split(',').filter(Boolean);
    if (ids.length === 0) return;
    const gen = exportPollGenRef.current;

    const updates = await Promise.all(
      ids.map(async (jobId) => {
        try {
          const res = await commanderFetch(
            `/api/commander/exports?venue_id=${encodeURIComponent(venueId)}&job_id=${encodeURIComponent(jobId)}`
          );
          const json = await readJson(res);
          if (!res.ok || apiFailed(res, json)) return null;
          return apiData(json).job || apiData(json).export || json?.job || null;
        } catch { /* ignore transient export poll error */
          return null;
        }
      })
    );
    if (gen !== exportPollGenRef.current) return;
    const byId = new Map(updates.filter((j) => j?.id).map((j) => [j.id, j]));
    if (byId.size === 0) return;
    setExportsList((prev) => prev.map((row) => (byId.has(row.id) ? { ...row, ...byId.get(row.id) } : row)));
  }, [venueId, activePollIdsKey]);

  useVisibilityPolling(pollActiveExportJobs, 2000, {
    enabled: Boolean(venueId && activePollIdsKey),
  });

  const closeOptions = useCallback(() => {
    setShowOptions(null);
  }, []);

  const openOptionsModal = (exportType) => {
    if (staffRole && !canRoleExportType(staffRole, exportType)) {
      const label = EXPORT_TYPES.find((et) => et.value === exportType)?.label || 'Export';
      setPermissionDenied({
        exportType,
        label,
        message: isSensitiveExportType(exportType)
          ? 'Manager Or Owner Role Required To Export Sensitive Financial, Tax, Or Audit Datasets.'
          : 'Your Role Does Not Have Permission To Export This Dataset.',
      });
      return;
    }
    setPermissionDenied(null);
    setPreset('all');
    setDateFrom('');
    setDateTo('');
    setFormat('csv');
    setModalError('');
    setShowOptions(exportType);
  };

  const applyDatePreset = (key) => {
    // The venue's business today from the exports route (zone and rollover).
    const { from, to } = exportPresetRange(key, businessToday || businessDateKey(new Date(), venueTimeZone));
    setModalError('');
    setPreset(key);
    setDateFrom(from);
    setDateTo(to);
  };

  const saveExportFile = async (exp) => {
    const fileKey = String(exp?.id || '');
    if (!fileKey || savingFileIdsRef.current.has(fileKey)) return;
    savingFileIdsRef.current.add(fileKey);
    try {
      const res = await commanderFetch(`/api/commander/exports/${exp.id}/download`);
      if (!res.ok) {
        const json = await readJson(res);
        throw new Error(extractErrorMsg(json, `Download Failed (${res.status})`));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateSlug = exp.created_at ? businessDateKey(new Date(exp.created_at), venueTimeZone) : businessDateKey(new Date(), venueTimeZone);
      a.href = url;
      a.download = `${exp.export_type || 'export'}_${dateSlug}.${exp.format || 'csv'}`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      savingFileIdsRef.current.delete(fileKey);
    }
  };

  const createExport = async (exportType, overrides = null) => {
    if (creatingType || retryingId) return;
    const useFrom = overrides ? overrides.date_from : dateFrom;
    const useTo = overrides ? overrides.date_to : dateTo;
    const useFmt = overrides ? overrides.format : format;
    const label = EXPORT_TYPES.find(et => et.value === exportType)?.label || 'Export';

    if (useFrom && useTo && useFrom > useTo) {
      setModalError('From Date Must Be On Or Before To Date');
      return;
    }

    setModalError('');
    if (overrides?.retryId) setRetryingId(overrides.retryId);
    else setCreatingType(exportType);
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
          async: true,
        }),
      });
      const json = await readJson(res);
      let createdJob = apiData(json).export || apiData(json).job || json?.export || json?.job;

      if (!res.ok || json?.success === false || createdJob?.status === 'failed') {
        const text = createdJob?.status === 'failed'
          ? (createdJob.error_message || 'Export Processing Failed')
          : extractErrorMsg(json, `Export Failed (${res.status})`);
        if (res.status === 403 || json?.code === 'EXPORT_PERMISSION_DENIED' || json?.error?.code === 'EXPORT_FORBIDDEN') {
          setPermissionDenied({ exportType, label, message: text });
          if (!overrides) closeOptions();
          return;
        }
        if (createdJob?.id) {
          // The failed job is now in Recent Exports with its reason and a Retry.
          setMessage({ type: 'error', text });
          if (!overrides) closeOptions();
          await fetchData();
          broadcastChange('exports');
        } else if (overrides) {
          setMessage({ type: 'error', text });
        } else {
          // Nothing was created: keep the choices open beside the reason.
          setModalError(text);
        }
        return;
      }

      if (!overrides) closeOptions();

      // If queued/processing asynchronously (202 Accepted), insert into Recent Exports
      // immediately so the live role="progressbar" renders and drive /step chunks to completion.
      if (createdJob?.id && createdJob.status !== 'completed' && createdJob.status !== 'failed') {
        const initialRow = { ...createdJob, status: createdJob.status === 'queued' ? 'pending' : createdJob.status };
        setExportsList((prev) => [initialRow, ...prev.filter((row) => row.id !== initialRow.id)]);

        const MAX_STEPS = 20;
        for (let stepIdx = 0; stepIdx < MAX_STEPS; stepIdx += 1) {
          const stepRes = await commanderFetch(`/api/commander/exports/${encodeURIComponent(createdJob.id)}/step`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          const stepJson = await readJson(stepRes);
          const nextJob = apiData(stepJson).job || apiData(stepJson).export || stepJson?.job || stepJson?.export;
          if (nextJob?.id) {
            createdJob = nextJob;
            setExportsList((prev) => prev.map((row) => (row.id === nextJob.id ? { ...row, ...nextJob } : row)));
          }
          if (!stepRes.ok || stepJson?.success === false || nextJob?.status === 'failed') {
            const failMsg = nextJob?.error_message || extractErrorMsg(stepJson, 'Export Processing Failed');
            setMessage({ type: 'error', text: failMsg });
            await fetchData();
            broadcastChange('exports');
            return;
          }
          if (stepJson?.done || nextJob?.status === 'completed' || nextJob?.status === 'expired') {
            break;
          }
        }
      }

      if (createdJob?.row_count === 0) {
        setMessage({ type: 'error', text: `No ${label} Rows Found For That Range. Nothing To Download.` });
      } else if (createdJob?.id && createdJob.status === 'completed') {
        try {
          await saveExportFile(createdJob);
          const rows = createdJob.row_count != null ? ` (${Number(createdJob.row_count).toLocaleString()} Rows)` : '';
          const capNote = createdJob.row_limit_reached === true
            ? `. Row Limit Reached (${EXPORT_ROW_CAP.toLocaleString()}). Export A Shorter Date Range To Get The Rest.`
            : '';
          setMessage({ type: 'success', text: `${label} Export Downloaded${rows}${capNote}` });
        } catch (err) {
          setMessage({ type: 'error', text: `${label} Export Is Ready, But The Download Did Not Start. Use Download In Recent Exports. ${err?.message || ''}`.trim() });
        }
      } else {
        setMessage({ type: 'success', text: `${label} Export Is Ready In Recent Exports` });
      }
      await fetchData();
      broadcastChange('exports');
    } catch {
      const text = 'Network Error Creating Export';
      if (overrides) setMessage({ type: 'error', text });
      else setModalError(text);
    } finally {
      setCreatingType(null);
      setRetryingId(null);
    }
  };

  const downloadExport = async (exp) => {
    if (!exp?.id || downloadingExportId) return;
    setDownloadingExportId(exp.id);
    try {
      await saveExportFile(exp);
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Network Error Downloading Export' });
      // A 410 means the seven days ran out since the list loaded.
      fetchData();
    } finally {
      setDownloadingExportId(null);
    }
  };

  const exportHendonMob = async (tournamentId, fmt = 'csv') => {
    if (downloadingTournamentKey) return;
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

  const exportGpiOrCardPlayer = async (tournamentId, fmt = 'gpi_csv') => {
    if (downloadingTournamentKey) return;
    const isCardPlayer = fmt === 'cardplayer_csv';
    const lockKey = `${tournamentId}:${fmt}`;
    setDownloadingTournamentKey(lockKey);
    try {
      const res = await commanderFetch(
        `/api/commander/exports/gpi-poy?tournament_id=${encodeURIComponent(tournamentId)}&format=${encodeURIComponent(fmt)}`
      );
      if (!res.ok) {
        const json = await readJson(res);
        setMessage({ type: 'error', text: extractErrorMsg(json, `Export Failed (${res.status})`) });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = isCardPlayer ? `cardplayer_poy_${tournamentId}.csv` : `gpi_${tournamentId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setMessage({ type: 'success', text: 'Export Downloaded' });
    } catch {
      setMessage({ type: 'error', text: 'Network Error' });
    } finally {
      setDownloadingTournamentKey(null);
    }
  };

  const handleAccountingExport = async (provider) => {
    if (!venueId || exportingAccounting) return;
    setExportingAccounting(provider);
    try {
      const closeJson = await commanderFetchJSON(
        `/api/commander/close-day?venue_id=${venueId}&limit=1&include_summary=1`
      );
      const payload = apiData(closeJson);
      // No summary means no figures: a journal built from it would be an
      // empty file that reads as "nothing happened today".
      if (apiFailed(null, closeJson) || !payload.summary || typeof payload.summary !== 'object') {
        throw new Error('Could Not Build The Journal. Today\'s Close Day Figures Are Unavailable.');
      }
      const latestClose = asArray(payload.closes)[0] || null;
      const latestTotals = asObject(latestClose?.totals);
      const dateKey = payload.today_key || businessDateKey(new Date(), venueTimeZone);

      // One mapping shared with the server's QuickBooks / Xero post route.
      const summaryObj = journalSummaryFromDayMoney(asObject(payload.summary), {
        dateKey,
        venueName,
        cashVariance: latestClose?.close_date === dateKey ? asNumber(latestTotals.cash_variance, 0) : 0,
      });

      const dateWords = formatDateKey(dateKey, { month: 'short', day: 'numeric', year: 'numeric' });
      if (buildAccountingJournalLines(summaryObj, { venueName }).length === 0) {
        setMessage({ type: 'error', text: `No Money Activity To Journal For ${dateWords}. Nothing To Download.` });
        return;
      }

      const isQuickBooks = provider === 'quickbooks';
      const csv = isQuickBooks
        ? buildQuickBooksJournalCsv(summaryObj, { venueName })
        : buildXeroJournalCsv(summaryObj, { venueName });
      const filename = isQuickBooks
        ? `quickbooks-gl-journal-${dateKey}.csv`
        : `xero-manual-journal-${dateKey}.csv`;
      triggerTextDownload(filename, csv, 'text/csv;charset=utf-8;');
      setMessage({
        type: 'success',
        text: isQuickBooks
          ? `QuickBooks Online GL Journal For ${dateWords} Downloaded`
          : `Xero Manual Journal For ${dateWords} Downloaded`,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: err?.message || 'Failed To Export Accounting Journal',
      });
    } finally {
      setExportingAccounting(null);
    }
  };

  const handleDownloadServerAccountingJournal = async (glFormat) => {
    if (!venueId || downloadingServerGlFormat) return;
    const safeFmt = glFormat === 'xero_csv' ? 'xero_csv' : 'quickbooks_csv';
    setDownloadingServerGlFormat(safeFmt);
    try {
      const dateSlug = businessToday || businessDateKey(new Date(), venueTimeZone);
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        date: String(dateSlug),
        format: safeFmt,
      });
      const res = await commanderFetch(`/api/commander/exports/accounting-journal?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setMessage({
          type: 'error',
          text: extractErrorMsg(errJson, `Export Failed (${res.status})`),
        });
        return;
      }
      const csvText = await res.text();
      const filename = safeFmt === 'xero_csv'
        ? `commander-xero-gl-${venueId}-${dateSlug}.csv`
        : `commander-quickbooks-gl-${venueId}-${dateSlug}.csv`;
      triggerTextDownload(filename, csvText, 'text/csv;charset=utf-8;');
      setMessage({
        type: 'success',
        text: safeFmt === 'xero_csv' ? 'Xero GL CSV Downloaded' : 'QuickBooks GL CSV Downloaded',
      });
    } catch {
      setMessage({ type: 'error', text: 'Network Error Exporting Accounting Journal CSV' });
    } finally {
      setDownloadingServerGlFormat('');
    }
  };

  const handleDownloadLeagueAudit = async (fmt = 'csv') => {
    if (!venueId || downloadingLeagueAudit) return;
    const safeFmt = fmt === 'json' ? 'json' : 'csv';
    setDownloadingLeagueAudit(safeFmt);
    try {
      const res = await commanderFetch(
        `/api/commander/exports/league-audit?venue_id=${encodeURIComponent(venueId)}&format=${safeFmt}`
      );
      if (!res.ok) {
        const errJson = await readJson(res);
        setMessage({
          type: 'error',
          text: extractErrorMsg(errJson, `Export Failed (${res.status})`),
        });
        return;
      }
      const dateSlug = businessToday || businessDateKey(new Date(), venueTimeZone);
      if (safeFmt === 'csv') {
        const csvText = await res.text();
        triggerTextDownload(`league_escrow_audit_${venueId}_${dateSlug}.csv`, csvText, 'text/csv;charset=utf-8;');
        setMessage({ type: 'success', text: 'League Audit CSV Downloaded' });
      } else {
        const jsonPayload = await readJson(res);
        triggerTextDownload(
          `league_escrow_audit_${venueId}_${dateSlug}.json`,
          JSON.stringify(apiData(jsonPayload), null, 2),
          'application/json;charset=utf-8;'
        );
        setMessage({ type: 'success', text: 'League Audit JSON Downloaded' });
      }
    } catch {
      setMessage({ type: 'error', text: 'Network Error Downloading League Audit Package' });
    } finally {
      setDownloadingLeagueAudit(null);
    }
  };

  const handleDownloadRegulatorBinder = async () => {
    if (!venueId || downloadingRegulatorBinder) return;
    setDownloadingRegulatorBinder(true);
    try {
      const res = await commanderFetch(
        `/api/commander/compliance/regulator-audit-binder?venue_id=${encodeURIComponent(venueId)}`
      );
      const jsonPayload = await readJson(res);
      if (!res.ok || apiFailed(res, jsonPayload)) {
        setMessage({
          type: 'error',
          text: extractErrorMsg(jsonPayload, 'Failed To Download Regulator Inspection Binder'),
        });
        return;
      }
      const dateSlug = businessToday || businessDateKey(new Date(), venueTimeZone);
      const filename = `regulator_inspection_binder_${venueId}_${dateSlug}_${Date.now()}.json`;
      triggerTextDownload(
        filename,
        JSON.stringify(apiData(jsonPayload), null, 2),
        'application/json;charset=utf-8;'
      );
      setMessage({ type: 'success', text: 'Regulator Inspection Binder Downloaded' });
    } catch {
      setMessage({ type: 'error', text: 'Network Error Downloading Regulator Inspection Binder' });
    } finally {
      setDownloadingRegulatorBinder(false);
    }
  };

  const handleDownloadRoomSnapshot = async () => {
    if (!venueId || downloadingSnapshot) return;
    setDownloadingSnapshot(true);
    try {
      const sources = [
        ['Close Day', '/close-day', '&limit=7&include_summary=1'],
        ['Settings', '/settings', ''],
        ['Tables', '/tables', ''],
        ['Members', '/members', '&limit=250'],
      ];
      const [closeJson, settingsJson, tablesJson, membersJson] = await Promise.all(
        sources.map(async ([label, path, query]) => {
          try {
            const json = await commanderFetchJSON(`/api/commander${path}?venue_id=${venueId}${query}`);
            if (apiFailed(null, json)) throw new Error('Invalid Snapshot Response');
            return json;
          } catch {
            throw new Error(`Could Not Build Room Snapshot. ${label} Data Is Unavailable.`);
          }
        })
      );

      const closePayload = apiData(closeJson);
      const settingsPayload = apiData(settingsJson);
      const rawSettings = asObject(settingsPayload.settings || settingsPayload);
      const tablesPayload = apiData(tablesJson);
      const tablesList = asArray(tablesPayload.tables).length > 0
        ? asArray(tablesPayload.tables)
        : asArray(tablesJson?.data);
      const membersPayload = apiData(membersJson);
      const membersList = asArray(membersPayload.members).length > 0
        ? asArray(membersPayload.members)
        : asArray(membersJson?.data);

      const dateKey = closePayload.today_key || businessDateKey(new Date(), venueTimeZone);
      const snapshot = {
        snapshot_version: '1.0',
        generated_at: new Date().toISOString(),
        business_date: dateKey,
        venue_id: venueId,
        venue_name: venueName,
        summary: asObject(closePayload.summary),
        recent_closes: asArray(closePayload.closes),
        settings_metadata: {
          room_open: Boolean(rawSettings.room_open),
          default_game_type: rawSettings.default_game_type || null,
          default_stakes: rawSettings.default_stakes || null,
          max_tables: asNumber(rawSettings.max_tables, 0),
          default_seats_per_table: asNumber(rawSettings.default_seats_per_table, 0),
          time_billing_rate: asNumber(rawSettings.time_billing_rate, 0),
          auto_comp_rate: asNumber(rawSettings.auto_comp_rate, 0),
          venue_type: rawSettings.venue_type || null,
        },
        tables_metadata: {
          total_tables: tablesList.length,
          active_tables: tablesList.filter((t) => ['in_use', 'reserved'].includes(t?.status)).length,
          tables: tablesList.map((t) => ({
            id: t.id,
            table_number: t.table_number,
            table_name: t.table_name || null,
            status: t.status || null,
            mode: t.mode || null,
            game_type: t.game_type || null,
            stakes: t.stakes || null,
            max_seats: t.max_seats ?? null,
          })),
        },
        members_metadata: {
          returned_count: membersList.length,
          total_count: asNumber(membersPayload.total ?? membersList.length, membersList.length),
          members: membersList.map((m) => ({
            id: m.id,
            member_number: m.member_number || null,
            membership_tier: m.membership_tier || null,
            membership_status: m.membership_status || null,
            total_visits: asNumber(m.total_visits, 0),
            last_visit: m.last_visit || null,
          })),
        },
      };

      const stamp = Date.now();
      const filename = `daily-room-snapshot-${venueId}-${dateKey}-${stamp}.json`;
      triggerTextDownload(filename, JSON.stringify(snapshot, null, 2), 'application/json;charset=utf-8;');
      setMessage({ type: 'success', text: 'Daily Room Snapshot Downloaded' });
    } catch (err) {
      setMessage({
        type: 'error',
        text: err?.message || 'Failed To Download Daily Room Snapshot',
      });
    } finally {
      setDownloadingSnapshot(false);
    }
  };

  // A search looks through every completed tournament, not only the six shown.
  const searching = hendonSearch.trim().length > 0;
  const matchingTournaments = useMemo(() => {
    const q = hendonSearch.trim().toLowerCase();
    return q ? tournaments.filter(t => String(t.name || '').toLowerCase().includes(q)) : tournaments;
  }, [tournaments, hendonSearch]);
  const filteredTournaments = searching || showAllTournaments ? matchingTournaments : matchingTournaments.slice(0, 6);

  const visibleExports = showAllExports ? exportsList : exportsList.slice(0, 6);
  const readyCount = useMemo(
    () => exportsList.filter(exp => exportRowState(exp, nowMs) === 'completed').length,
    [exportsList, nowMs]
  );

  const activeExportMeta = EXPORT_TYPES.find(et => et.value === showOptions);
  const busyCreating = Boolean(creatingType);
  const todayKey = showOptions ? (businessToday || businessDateKey(new Date(), venueTimeZone)) : '';

  return (
    <CommanderLayout title="Data Exports" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Data Exports"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Data Exports"
          summary="Download Venue Data As CSV Or JSON, Stream Completed Exports, Or Generate Hendon Mob Tournament Files."
          steps={EXPORT_STEPS}
          status={loading || loadError
            ? ''
            : `${readyCount} Ready To Download${exportsList.length > 0 ? ' - Kept For 7 Days' : ''}`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchData()}
            disabled={loading || refreshing}
            className="min-h-[44px] px-3 flex items-center justify-center gap-1.5 text-xs font-semibold"
            aria-label="Refresh Exports"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading || refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </SatinButton>
        </PageBar>

        <div className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4 pointer-events-none" role="status" aria-live="polite">
          {message && (
            <div
              data-export-message={message.type}
              className={`pointer-events-auto max-w-xl px-4 py-3 rounded-xl text-sm font-semibold shadow-[0_10px_26px_#000c] border ${
                message.type === 'success'
                  ? 'bg-[#0B2A4A] text-[#F2F7FF] border-[#1054AE]'
                  : 'bg-[#3A1016] text-[#FECACA] border-[#EF4444]'
              }`}
            >
              {message.text}
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : loadError ? (
          <div className="px-4 py-6">
            <LoadError message={loadError} onRetry={() => fetchData()} />
          </div>
        ) : (
          <div className={`${styles.page} ${cobaltStyles.exportWorkspace}`}>
            {permissionDenied && (
              <div
                role="alert"
                data-export-permission-denied=""
                className="rounded-2xl bg-[#2A0A0A] border border-[#EF4444]/60 p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#FCA5A5]">
                    Export Permission Denied: {permissionDenied.label}
                  </p>
                  <p className="text-xs text-[#F2F7FF] mt-0.5">{permissionDenied.message}</p>
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setPermissionDenied(null)}
                  className="min-h-[44px] px-3 text-xs font-semibold shrink-0"
                >
                  Dismiss
                </SatinButton>
              </div>
            )}

            {/* 1. Pick a dataset */}
            <section className={styles.panel} data-tour="exp-create" aria-label="Export A Dataset">
              <h2 className={styles.title}>Export A Dataset</h2>
              <div className={styles.tileGrid}>
                {EXPORT_TYPES.map(et => {
                  const busy = creatingType === et.value;
                  const restricted = Boolean(staffRole && !canRoleExportType(staffRole, et.value));
                  return (
                    <button
                      key={et.value}
                      type="button"
                      onClick={(e) => openOptionsModal(et.value, e.currentTarget)}
                      disabled={busyCreating}
                      data-export-type={et.value}
                      data-export-restricted={restricted ? 'true' : undefined}
                      className={styles.tile}
                    >
                      <ExportArt art={et.art} />
                      <span className="min-w-0">
                        <span className={styles.tileName}>
                          {et.label}
                          {restricted && (
                            <span className="ml-2 px-2 py-0.5 rounded-full text-xs font-semibold bg-[#2A0A0A] border border-[#EF4444]/50 text-[#FCA5A5]">
                              Restricted
                            </span>
                          )}
                        </span>
                        <span className={styles.tileDesc}>{et.desc}</span>
                      </span>
                      <span className={styles.tileGo} aria-hidden="true">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ChevronRight className="w-4 h-4" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2. Recent exports: download again, or retry a failure */}
            <section className={styles.panel} data-tour="exp-recent" aria-label="Recent Exports">
              <div className={styles.head}>
                <h2 className={styles.title}>
                  Recent Exports
                  {exportsList.length > 0 && <span className={styles.count}>{exportsList.length}</span>}
                </h2>
              </div>
              {exportsList.length > 0 ? (
                <div className={styles.rows}>
                  {visibleExports.map(exp => {
                    const state = exportRowState(exp, nowMs);
                    const st = STATUS_STYLES[state] || STATUS_STYLES.pending;
                    const meta = EXPORT_TYPES.find(e => e.value === exp.export_type);
                    const name = meta?.label || String(exp.export_type || 'Export').replace(/_/g, ' ');
                    const isDownloading = downloadingExportId === exp.id;
                    const isRetrying = retryingId === exp.id;
                    const createdKey = exp.created_at ? businessDateKey(new Date(exp.created_at), venueTimeZone) : '';
                    const capped = exp.row_limit_reached === true || Number(exp.row_count) >= EXPORT_ROW_CAP;
                    const stageInfo = exportStageForProgress(exp.status, exp.progress);
                    const stageLabel = exp.stage_label || stageInfo.label;
                    const progressPct = stageInfo.progress;
                    const isRunning = state === 'pending' || state === 'processing';
                    return (
                      <div key={exp.id} className={styles.row} data-export-row={state}>
                        <ExportArt art={meta?.art || 'exports'} small />
                        <div className="min-w-0">
                          <p className={styles.rowName}>{name}</p>
                          <p className={styles.rowMeta}>
                            {String(exp.format || 'csv').toUpperCase()}
                            {exp.row_count != null ? ` • ${Number(exp.row_count).toLocaleString()} Rows` : ''}
                            {exp.file_size ? ` • ${formatBytes(exp.file_size)}` : ''}
                            {` • ${exportRangeLabel(exp.date_from, exp.date_to)}`}
                            {createdKey ? ` • Created ${formatDateKey(createdKey, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                          </p>
                          {isRunning && (
                            <div className="mt-2 space-y-1" data-export-progress={exp.id}>
                              <div className="flex items-center justify-between gap-2 text-xs text-[#F2F7FF]">
                                <span>{stageLabel}</span>
                                <span className="font-mono tabular-nums">{progressPct}%</span>
                              </div>
                              <div
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={progressPct}
                                aria-label={`${name} Export Progress`}
                                className="w-full h-2 rounded-full bg-[#040D18] border border-[#2A4560] overflow-hidden"
                              >
                                <div
                                  className="h-full bg-[#0C55C0] transition-all duration-300"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                            </div>
                          )}
                          {state === 'failed' && exp.error_message && (
                            <p className={`${styles.rowNote} text-[#FCA5A5]`}>{exp.error_message}</p>
                          )}
                          {state === 'completed' && capped && (
                            <p className={`${styles.rowNote} text-[#F2F7FF]`}>
                              Row Limit Reached ({EXPORT_ROW_CAP.toLocaleString()}). Export A Shorter Date Range To Get The Rest.
                            </p>
                          )}
                        </div>
                        <div className={styles.rowActions}>
                          <span className={styles.pill} style={{ color: st.color }}>{st.label}</span>
                          {state === 'completed' && (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              onClick={() => downloadExport(exp)}
                              disabled={Boolean(downloadingExportId)}
                              aria-label={`Download ${name}`}
                              className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                            >
                              {isDownloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                              Download
                            </SatinButton>
                          )}
                          {(state === 'failed' || state === 'expired') && (
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => createExport(exp.export_type, {
                                retryId: exp.id,
                                date_from: exp.date_from ? String(exp.date_from).slice(0, 10) : '',
                                date_to: exp.date_to ? String(exp.date_to).slice(0, 10) : '',
                                format: exp.format || 'csv',
                              })}
                              disabled={busyCreating || Boolean(retryingId)}
                              aria-label={`${state === 'expired' ? 'Export Again' : 'Retry'} ${name}`}
                              className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                            >
                              {isRetrying ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                              {state === 'expired' ? 'Export Again' : 'Retry'}
                            </SatinButton>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.empty}>No Exports Yet</p>
              )}
              {exportsList.length > 6 && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowAllExports(prev => !prev)}
                  className="justify-self-start min-h-[44px] px-4 text-sm font-semibold"
                >
                  {showAllExports ? 'Show Latest 6 Exports' : `Show All ${exportsList.length} Exports`}
                </SatinButton>
              )}
            </section>

            {/* 3. Accounting journals and the room snapshot */}
            <section className={styles.panel} data-tour="exp-accounting" aria-label="Accounting And Room Snapshot">
              <h2 className={styles.title}>Accounting &amp; Room Snapshot</h2>
              <div className={styles.tileGrid}>
                <button
                  type="button"
                  onClick={() => handleAccountingExport('quickbooks')}
                  disabled={Boolean(exportingAccounting)}
                  className={styles.tile}
                >
                  <ExportArt art="reports-revenue" />
                  <span className="min-w-0">
                    <span className={styles.tileName}>QuickBooks Online GL Journal</span>
                    <span className={styles.tileDesc}>Today&apos;s Balanced Double-Entry Journal (CSV)</span>
                  </span>
                  <span className={styles.tileGo} aria-hidden="true">
                    {exportingAccounting === 'quickbooks' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleAccountingExport('xero')}
                  disabled={Boolean(exportingAccounting)}
                  className={styles.tile}
                >
                  <ExportArt art="reports-daily-summary" />
                  <span className="min-w-0">
                    <span className={styles.tileName}>Xero Manual Journal</span>
                    <span className={styles.tileDesc}>Today&apos;s Balanced Double-Entry Journal (CSV)</span>
                  </span>
                  <span className={styles.tileGo} aria-hidden="true">
                    {exportingAccounting === 'xero' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleDownloadRoomSnapshot}
                  disabled={downloadingSnapshot}
                  aria-label="Download Daily Room Snapshot (JSON)"
                  className={styles.tile}
                >
                  <ExportArt art="poker-room" />
                  <span className="min-w-0">
                    <span className={styles.tileName}>{downloadingSnapshot ? 'Building Snapshot...' : 'Daily Room Snapshot'}</span>
                    <span className={styles.tileDesc}>Tables, Members, Settings And Recent Closes (JSON)</span>
                  </span>
                  <span className={styles.tileGo} aria-hidden="true">
                    {downloadingSnapshot ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  </span>
                </button>
              </div>
              <div className={styles.rows} data-testid="league-audit-export-card">
                <div className={styles.row} data-testid="server-gl-journal-export-card">
                  <ExportArt art="reports-revenue" small />
                  <div className="min-w-0">
                    <p className={styles.rowName}>Audited Double-Entry General Ledger Journal</p>
                    <p className={styles.rowMeta}>
                      Server-Verified Cage Cash, Chip Liability, Time Revenue, Promotions, Escrow &amp; Toke Pool (CSV)
                    </p>
                  </div>
                  <div className={styles.rowActions}>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => handleDownloadServerAccountingJournal('quickbooks_csv')}
                      disabled={Boolean(downloadingServerGlFormat)}
                      data-testid="exports-quickbooks-gl-csv-btn"
                      className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                    >
                      {downloadingServerGlFormat === 'quickbooks_csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      QuickBooks GL CSV
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => handleDownloadServerAccountingJournal('xero_csv')}
                      disabled={Boolean(downloadingServerGlFormat)}
                      data-testid="exports-xero-gl-csv-btn"
                      className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                    >
                      {downloadingServerGlFormat === 'xero_csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      Xero GL CSV
                    </SatinButton>
                  </div>
                </div>
                <div className={styles.row}>
                  <ExportArt art="tournaments" small />
                  <div className="min-w-0">
                    <p className={styles.rowName}>League Season &amp; Escrow Audit Package</p>
                    <p className={styles.rowMeta}>
                      Standings, Withholdings, Paid Dues &amp; Restricted Escrow Reconciliation
                    </p>
                  </div>
                  <div className={styles.rowActions}>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => handleDownloadLeagueAudit('csv')}
                      disabled={Boolean(downloadingLeagueAudit)}
                      aria-label="Download League Season & Escrow Audit CSV"
                      className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                    >
                      {downloadingLeagueAudit === 'csv' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      CSV
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => handleDownloadLeagueAudit('json')}
                      disabled={Boolean(downloadingLeagueAudit)}
                      aria-label="Download League Season & Escrow Audit JSON"
                      className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                    >
                      {downloadingLeagueAudit === 'json' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      JSON
                    </SatinButton>
                  </div>
                </div>
                <div className={styles.row} data-testid="regulator-audit-binder-card">
                  <ExportArt art="reports-tax-compliance" small />
                  <div className="min-w-0">
                    <p className={styles.rowName}>Regulator Inspection Binder</p>
                    <p className={styles.rowMeta}>
                      Close-Day Seals, Jurisdiction Rules, Responsible Gaming, Tax/AML Totals &amp; Prize Conservation (JSON)
                    </p>
                  </div>
                  <div className={styles.rowActions}>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={handleDownloadRegulatorBinder}
                      disabled={downloadingRegulatorBinder}
                      aria-label="Download Regulator Inspection Binder"
                      className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                    >
                      {downloadingRegulatorBinder ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      Download Binder
                    </SatinButton>
                  </div>
                </div>
              </div>
              <h3 className={styles.fieldLabel}>Post Straight To Your Books</h3>
              <AccountingConnections venueId={venueId} onMessage={setMessage} />
              <DealerPayrollExportCard venueId={venueId} businessToday={businessToday} onMessage={setMessage} />
            </section>

            {/* 4. Hendon Mob (newest first, search across all) */}
            <section className={styles.panel} data-tour="exp-hendon" aria-label="Hendon Mob Export">
              <div className={styles.head}>
                <h2 className={styles.title}>
                  Hendon Mob Export
                  {!tournamentError && <span className={styles.count}>{tournaments.length}</span>}
                </h2>
                {tournaments.length > 0 && (
                  <div className="relative w-full sm:w-72">
                    <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      type="search"
                      value={hendonSearch}
                      onChange={e => setHendonSearch(e.target.value)}
                      placeholder="Filter Tournaments..."
                      aria-label="Filter Completed Tournaments"
                      className="w-full min-h-[44px] pl-9 pr-3 py-2 bg-[#132A42] border border-[#445E77] rounded-lg text-sm text-white placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {tournamentError ? (
                <LoadError message={tournamentError} onRetry={fetchData} />
              ) : filteredTournaments.length === 0 ? (
                <p className={styles.empty}>
                  {searching ? 'No Completed Tournaments Match That Filter' : 'No Completed Tournaments Found'}
                </p>
              ) : (
                <div className={styles.rows}>
                  {filteredTournaments.map(t => {
                    const eventDate = t.scheduled_start || t.actual_start || t.ended_at || t.created_at;
                    const eventDateKey = eventDate ? businessDateKey(new Date(eventDate), venueTimeZone) : '';
                    const prizePool = Number(t.actual_prizepool) || Number(t.guaranteed_pool) || 0;
                    const csvBusy = downloadingTournamentKey === `${t.id}:csv`;
                    const jsonBusy = downloadingTournamentKey === `${t.id}:json`;
                    const gpiBusy = downloadingTournamentKey === `${t.id}:gpi_csv`;
                    const cpBusy = downloadingTournamentKey === `${t.id}:cardplayer_csv`;
                    return (
                      <div key={t.id} className={styles.row} data-hendon-row={t.id}>
                        <ExportArt art="tournaments" small />
                        <div className="min-w-0">
                          <p className={styles.rowName}>{t.name}</p>
                          <p className={styles.rowMeta}>
                            {eventDateKey ? formatDateKey(eventDateKey, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Completed'}
                            {t.current_entries ? ` • ${t.current_entries} Entries` : ''}
                            {prizePool > 0 ? ` • $${prizePool.toLocaleString()} Pool` : ''}
                          </p>
                        </div>
                        <div className={`${styles.rowActions} flex-wrap`}>
                          <SatinButton
                            variant="primary"
                            size="sm"
                            onClick={() => exportHendonMob(t.id, 'csv')}
                            disabled={Boolean(downloadingTournamentKey)}
                            aria-label={`Download ${t.name} Hendon Mob CSV`}
                            className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                          >
                            {csvBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                            CSV
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => exportHendonMob(t.id, 'json')}
                            disabled={Boolean(downloadingTournamentKey)}
                            aria-label={`Download ${t.name} Hendon Mob JSON`}
                            className="min-h-[44px] px-4 text-sm font-semibold flex items-center gap-1.5"
                          >
                            {jsonBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                            JSON
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => exportGpiOrCardPlayer(t.id, 'gpi_csv')}
                            disabled={Boolean(downloadingTournamentKey)}
                            aria-label={`Download ${t.name}`}
                            className="min-h-[44px] px-3 text-sm font-semibold flex items-center gap-1.5"
                          >
                            {gpiBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                            Export GPI CSV
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => exportGpiOrCardPlayer(t.id, 'cardplayer_csv')}
                            disabled={Boolean(downloadingTournamentKey)}
                            aria-label={`Download ${t.name}`}
                            className="min-h-[44px] px-3 text-sm font-semibold flex items-center gap-1.5"
                          >
                            {cpBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                            Export CardPlayer POY CSV
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {!tournamentError && tournaments.length > 6 && !searching && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowAllTournaments(prev => !prev)}
                  className="justify-self-start min-h-[44px] px-4 text-sm font-semibold"
                >
                  {showAllTournaments ? 'Show Recent 6 Tournaments' : `Show All ${tournaments.length} Tournaments`}
                </SatinButton>
              )}
            </section>
          </div>
        )}

        {/* Export options: range, format, go */}
        {showOptions && (
          <SatinDialog
            id="export-options"
            open={Boolean(showOptions)}
            onDismiss={() => { if (!busyCreating) closeOptions(); }}
            disableEscape={busyCreating}
            labelledBy="export-options-title"
            className="items-end sm:items-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg rounded-t-3xl sm:rounded-2xl overflow-hidden p-0"
          >
            <div className={styles.sheetHead}>
              <ExportArt art={activeExportMeta?.art || 'exports'} small />
              <h2 id="export-options-title" className={styles.sheetTitle}>
                Export {activeExportMeta?.label || showOptions.replace(/_/g, ' ')}
              </h2>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={closeOptions}
                disabled={busyCreating}
                className="w-11 h-11 min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
                aria-label="Close Export Options"
              >
                <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
              </SatinButton>
            </div>
            <div className="p-4 space-y-4">
              <div className={styles.field}>
                <span className={styles.fieldLabel} id="exp-range-label">Date Range</span>
                <div className={styles.choices} role="group" aria-labelledby="exp-range-label">
                  {DATE_PRESETS.map(pr => (
                    <button
                      key={pr.k}
                      type="button"
                      onClick={() => applyDatePreset(pr.k)}
                      aria-pressed={preset === pr.k}
                      className={styles.choice}
                    >
                      {pr.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className={styles.field}>
                  <span className="text-xs text-[#BDD0E2]">From Date</span>
                  <input
                    type="date"
                    value={dateFrom}
                    max={dateTo || todayKey || undefined}
                    onChange={e => { setDateFrom(e.target.value); setPreset('custom'); setModalError(''); }}
                    className="w-full min-h-[44px] px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm focus:border-[#1054AE] focus:outline-none"
                  />
                </label>
                <label className={styles.field}>
                  <span className="text-xs text-[#BDD0E2]">To Date</span>
                  <input
                    type="date"
                    value={dateTo}
                    min={dateFrom || undefined}
                    max={todayKey || undefined}
                    onChange={e => { setDateTo(e.target.value); setPreset('custom'); setModalError(''); }}
                    className="w-full min-h-[44px] px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm focus:border-[#1054AE] focus:outline-none"
                  />
                </label>
              </div>

              <div className={styles.field}>
                <span className={styles.fieldLabel} id="exp-format-label">File Format</span>
                <div className={styles.choices} role="group" aria-labelledby="exp-format-label">
                  {FORMAT_CHOICES.map(f => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setFormat(f.k)}
                      aria-pressed={format === f.k}
                      className={`${styles.choice} flex-1`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>
              </div>

              <p className={styles.summary} data-export-summary="">
                {activeExportMeta?.label || 'Export'} • {exportRangeLabel(dateFrom, dateTo)} • {format.toUpperCase()}
              </p>

              {modalError && (
                <p className="text-sm font-semibold text-[#FCA5A5]" role="alert">{modalError}</p>
              )}

              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => createExport(showOptions)}
                disabled={busyCreating}
                className="w-full min-h-[56px] py-3.5 font-bold text-lg flex items-center justify-center gap-2"
              >
                {busyCreating ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
                {busyCreating ? 'Building Export...' : 'Export And Download'}
              </SatinButton>
            </div>
          </SatinDialog>
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
