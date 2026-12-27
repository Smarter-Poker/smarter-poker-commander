import { readActiveReceiptVenueBrand } from '../../../../src/lib/commander/receiptVenueBrand';
/**
 * Tournament Director - Reports & Cash Drawer Reconciliation
 * /commander/td/[tournamentId]/reports
 * Tab-based report viewer: Registration, Cashier, Bounties, Activity, Drawer.
 * CSV export capability with full formula-injection-safe escaping.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets
 */
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import CommanderMetricCard from '../../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { busEmit } from '../../../../src/engine/EventBus';
import {
    Trophy, Users, DollarSign, LayoutGrid, Monitor,
    FileText, Download, Loader2, ClipboardList,
    UserCheck, CreditCard, ChevronRight, Scale, Printer,
    AlertTriangle, CheckCircle2, Receipt, Coins, Search, ExternalLink
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { getStaffData } from '../../../../src/lib/commander/clientAuth';
import { latestEntryCorrections, priorCorrectionRequest } from '../../../../src/lib/commander/tournamentCorrectionReview';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../../src/lib/commander/apiShape';
import {
    buildReconciliationHtml,
    buildThermalReceiptsForJob,
    autoPrintReceipt,
} from '../../../../src/lib/commander/receiptTemplates';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';
import { evaluateFloorCageExceptions } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { toFloorCageRadarEntries } from '../../../../src/lib/commander/floorCageRadarEntries';
import {
    computeMultiDayEscrowLedger,
    reconcilePhysicalBountyTokens,
} from '../../../../src/lib/commander/tournamentAnalytics';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';

const Wave4TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
    { ssr: false }
);
const Wave5TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave5TdOperationsPanels'),
    { ssr: false }
);
const Wave6TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave6TdOperationsPanels'),
    { ssr: false }
);

const REPORT_ARRAYS = ['corrections', 'entries', 'cashiers', 'activities', 'discrepancies', 'unpaid_itm', 'standings', 'w2g_candidates', 'bounty_leaderboard', 'pause_history'];
const REPORT_OBJECTS = ['summary', 'tournament', 'counts', 'variance', 'expected_in', 'actual_in', 'expected_out', 'actual_out', 'derivation'];

/** One shape for every report tab, whatever the server sent. */
function normaliseReport(d) {
    const out = { ...d };
    for (const k of REPORT_ARRAYS) out[k] = asArray(d[k]);
    for (const k of REPORT_OBJECTS) if (k in d) out[k] = asObject(d[k]);
    return out;
}

const NAV_ITEMS = [
    { key: 'control', label: 'Control', path: '' },
    { key: 'tables', label: 'Tables', path: '/tables' },
    { key: 'players', label: 'Players', path: '/players' },
    { key: 'payouts', label: 'Payouts', path: '/payouts' },
    { key: 'reports', label: 'Reports', path: '/reports' },
    { key: 'clock', label: 'Clock', path: '/clock' },
];

const NAV_ICONS = { control: Trophy, tables: LayoutGrid, players: Users, payouts: DollarSign, reports: FileText, clock: Monitor };

const REPORT_TABS = [
    { key: 'registration', label: 'Reg', icon: ClipboardList },
    { key: 'cashier', label: 'Cashier', icon: CreditCard },
    { key: 'bounties', label: 'Bounties', icon: Coins },
    { key: 'activity', label: 'Activity', icon: UserCheck },
    { key: 'corrections', label: 'Corrections', icon: Receipt },
    { key: 'reconciliation', label: 'Drawer', icon: Scale },
    { key: 'closeout', label: 'Closeout', icon: CheckCircle2 },
];

const ACTIVITY_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'registration', label: 'Registration' },
    { key: 'elimination', label: 'Elimination' },
    { key: 'rebuy', label: 'Rebuy' },
    { key: 'addon', label: 'Add-On' },
];

function formatPauseDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hrs > 0) return `${hrs}h ${mins}m ${rem}s`;
    if (mins > 0) return `${mins}m ${rem}s`;
    return `${rem}s`;
}

function formatMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '$0';
    const rounded = Math.round(num * 100) / 100;
    return '$' + rounded.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatSigned(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '$0';
    const rounded = Math.round(num * 100) / 100;
    const abs = Math.abs(rounded).toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (rounded > 0) return `+$${abs}`;
    if (rounded < 0) return `-$${abs}`;
    return '$0';
}

function ordinal(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '--';
    const rem100 = num % 100;
    if (rem100 >= 11 && rem100 <= 13) return `${num}th`;
    const rem10 = num % 10;
    if (rem10 === 1) return `${num}st`;
    if (rem10 === 2) return `${num}nd`;
    if (rem10 === 3) return `${num}rd`;
    return `${num}th`;
}

function extractError(json, fallback) {
    if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
    if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
    return fallback;
}

function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Formula-injection-safe CSV cell escaping (matches pages/api/tournaments/[id]/export.js).
 * Every cell is quoted, embedded quotes doubled, and leading =, +, -, @, tab, CR prefixed with '.
 */
export function csvCell(value) {
    if (value === null || value === undefined) return '""';
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
}

/**
 * Pure CSV generator for all 5 TD Report tabs.
 * Exported so regression tests verify P0-20 Cashier field alignment and universal csvCell escaping.
 */
export function buildReportCSV(tab, reportData, tournamentId) {
    if (!reportData) return { csv: '', filename: '' };

    if (tab === 'registration') {
        const lines = [['Player', 'Status', 'Table', 'Seat', 'Payment', 'Rebuys', 'Add-On', 'Payout', 'Registered'].map(csvCell).join(',')];
        (reportData.entries || []).forEach(e => {
            const name = entryPlayerName(e, undefined, 'Unknown');
            lines.push([
                name,
                e.status || '',
                e.table_number ?? '',
                e.seat_number ?? '',
                e.payment_method || 'unknown',
                Number(e.rebuy_count) || 0,
                e.addon_taken ? 'Yes' : 'No',
                e.payout_amount ?? '',
                e.registered_at || ''
            ].map(csvCell).join(','));
        });
        return { csv: lines.join('\n') + '\n', filename: `registration_report_${tournamentId}.csv` };
    }

    if (tab === 'cashier') {
        const lines = [['Cashier', 'Entries', 'Collected', 'Fees', 'Rebuys', 'Add-Ons', 'Payment Methods'].map(csvCell).join(',')];
        (reportData.cashiers || []).forEach(c => {
            const name = c.cashier_name || (c.cashier_staff_id ? 'Staff Member' : 'Unattributed / Self-Reg');
            const methodsMap = c.by_payment_method || {};
            const methodsSummary = Object.entries(methodsMap)
                .map(([method, amount]) => `${method}: $${Number(amount) || 0}`)
                .join('; ');
            lines.push([
                name,
                Number(c.entries) || 0,
                Number(c.collected) || 0,
                Number(c.fees) || 0,
                Number(c.rebuys) || 0,
                Number(c.addons) || 0,
                methodsSummary
            ].map(csvCell).join(','));
        });
        return { csv: lines.join('\n') + '\n', filename: `cashier_report_${tournamentId}.csv` };
    }

    if (tab === 'bounties') {
        const mystery = reportData.summary?.tournament_type === 'mystery_bounty';
        const lines = [['Rank', 'Player', 'Knockouts', 'Bounty Winnings',
            ...(mystery ? ['Finish Prize', 'Total Payout'] : ['Current Head Value']), 'Status'].map(csvCell).join(',')];
        (reportData.bounty_leaderboard || []).forEach((b, idx) => {
            lines.push([
                idx + 1,
                b.player_name || 'Player',
                Number(b.knockouts) || 0,
                Number(b.bounty_winnings) || 0,
                ...(mystery ? [b.finish_prize, b.total_payout] : [Number(b.bounty_value) || 0]),
                b.status || ''
            ].map(csvCell).join(','));
        });
        return { csv: lines.join('\n') + '\n', filename: `bounty_leaderboard_${tournamentId}.csv` };
    }

    if (tab === 'closeout') {
        const counts = reportData.counts || {};
        const rows = [
            ['Tournament', reportData.tournament?.name],
            ['Status', reportData.tournament?.status],
            ['Entries', counts.entries],
            ['Rebuys', counts.rebuys],
            ['Eliminations', reportData.eliminations],
            ['Recorded Payouts', reportData.expected_out?.payouts],
            ['Drawer Payouts', reportData.actual_out?.total],
            [],
            ['Entry ID', 'Finish', 'Player', 'Recorded Payout', 'Payment Recorded'],
            ...(reportData.standings || []).map(entry => [
                entry.entry_id, entry.finish_position, entry.player_name, entry.payout_amount,
                entry.payout_amount > 0 ? (entry.paid ? 'Yes' : 'No') : ''
            ]),
            [],
            ['Discrepancy Severity', 'Code', 'Message'],
            ...(reportData.discrepancies || []).map(item => [item.severity, item.code, item.message])
        ];
        return { csv: rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n', filename: `tournament_closeout_${tournamentId}.csv` };
    }

    if (tab === 'reconciliation') {
        const v = reportData.variance || {};
        const rows = [
            ['Bucket', 'Expected', 'Actual', 'Difference'],
            ['Buy-Ins', reportData.expected_in?.buyins?.amount ?? 0, reportData.actual_in?.by_type?.buyin?.amount ?? 0, ''],
            ['Rebuys', reportData.expected_in?.rebuys?.amount ?? 0, reportData.actual_in?.by_type?.rebuy?.amount ?? 0, ''],
            ['Add-Ons', reportData.expected_in?.addons?.amount ?? 0, reportData.actual_in?.by_type?.addon?.amount ?? 0, ''],
            ['Dealer Bonus', reportData.expected_in?.dealer_bonus ?? 0, reportData.actual_in?.by_type?.dealer_bonus?.amount ?? 0, ''],
            ['Total Cash In', v.cash_in?.expected ?? 0, v.cash_in?.actual ?? 0, v.cash_in?.variance ?? 0],
            ['Total Cash Out', v.cash_out?.expected ?? 0, v.cash_out?.actual ?? 0, v.cash_out?.variance ?? 0],
            ['Bounty Winnings (Paid At Table)', reportData.expected_out?.bounty_winnings ?? 0, 'Paid At Table', '--'],
            ['Net', v.net?.expected ?? 0, v.net?.actual ?? 0, v.net?.variance ?? 0],
            ['Over Short', '', '', v.over_short ?? 0]
        ];
        let csv = rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n\n';
        csv += ['Discrepancy Severity', 'Code', 'Message'].map(csvCell).join(',') + '\n';
        (reportData.discrepancies || []).forEach(d => {
            csv += [d.severity, d.code, d.message].map(csvCell).join(',') + '\n';
        });
        csv += '\n' + ['Unpaid In The Money', 'Position', 'Payout', 'Bounty Winnings'].map(csvCell).join(',') + '\n';
        (reportData.unpaid_itm || []).forEach(u => {
            csv += [u.player_name, u.finish_position ?? '', u.payout_amount ?? 0, u.bounty_winnings ?? 0]
                .map(csvCell).join(',') + '\n';
        });
        csv += '\n' + ['W-2G Required', 'Gross', 'Buy-In', 'Net'].map(csvCell).join(',') + '\n';
        (reportData.w2g_candidates || []).forEach(w => {
            csv += [w.player_name, w.gross_amount, w.buy_in, w.net_amount].map(csvCell).join(',') + '\n';
        });
        return { csv, filename: `cash_drawer_reconciliation_${tournamentId}.csv` };
    }

    if (tab === 'corrections') {
        const rows = [['Time', 'Actor', 'Action', 'Entry ID', 'Player', 'Changes'],
            ...(reportData.corrections || []).map(row => [
                row.at, row.actor, row.action, row.entry_id, row.player_name, JSON.stringify(row.changes ?? {})
            ])];
        return { csv: rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n', filename: `tournament_corrections_${tournamentId}.csv` };
    }

    const lines = [['Type', 'Player', 'Details', 'Time'].map(csvCell).join(',')];
    (reportData.activities || []).forEach(a => {
        lines.push([a.type || '', a.player_name || '', a.details || '', a.timestamp || ''].map(csvCell).join(','));
    });
    if ((reportData.pause_history || []).length > 0) {
        lines.push('');
        lines.push(['Clock Pause Reason', 'Paused At', 'Resumed At', 'Duration Seconds', 'Actor'].map(csvCell).join(','));
        (reportData.pause_history || []).forEach(p => {
            lines.push([
                p.reason || 'Clock Paused',
                p.pausedAt || '',
                p.resumedAt || '',
                Number.isFinite(Number(p.durationSeconds)) ? Number(p.durationSeconds) : '',
                p.actor || ''
            ].map(csvCell).join(','));
        });
    }
    return { csv: lines.join('\n') + '\n', filename: `activity_report_${tournamentId}.csv` };
}

export default function TDReports() {
    useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-reports'); }, []);
    const router = useRouter();
    const { tournamentId } = router.query;
    const [tab, setTab] = useState('registration');
    useEffect(() => {
        if (router.query.tab === 'closeout' || router.query.tab === 'reconciliation') setTab(router.query.tab);
    }, [router.query.tab]);
    const toolSwitches = useTournamentToolSwitches();
    const [loading, setLoading] = useState(true);
    const [reportData, setReportData] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [busy, setBusy] = useState(false);
    const [restoring, setRestoring] = useState(null);
    const [confirmRestore, setConfirmRestore] = useState(null);
    const [toast, setToast] = useState(null);
    const [regQuery, setRegQuery] = useState('');
    const [activityFilter, setActivityFilter] = useState('all');
    const [activityLimit, setActivityLimit] = useState(100);
    const [radarEntries, setRadarEntries] = useState([]);
    const [scorecardData, setScorecardData] = useState(null);
    const [scorecardVersion, setScorecardVersion] = useState(0);
    const latestRequest = useRef(0);
    const activeReport = useRef({ tournamentId, tab });
    activeReport.current = { tournamentId, tab };

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 5000);
        return () => clearTimeout(t);
    }, [toast]);

    const fetchReport = useCallback(async (type, signal) => {
        if (!tournamentId) return;
        const safeOpts = signal instanceof AbortSignal ? { signal } : {};
        const request = ++latestRequest.current;
        const isCurrent = () => request === latestRequest.current && !safeOpts.signal?.aborted &&
            activeReport.current.tournamentId === tournamentId && activeReport.current.tab === type;
        setLoading(true);
        try {
            const apiType = type === 'bounties' ? 'registration' : type;
            const isCloseout = type === 'closeout';
            const url = type === 'reconciliation' || isCloseout
                ? `/api/commander/tournaments/${tournamentId}/reconciliation${isCloseout ? '?view=closeout' : ''}`
                : `/api/commander/tournaments/${tournamentId}/reports?type=${apiType}`;
            const res = await commanderFetch(url, safeOpts);
            const json = await readJson(res);
            if (!isCurrent()) return;
            const payload = apiData(json);
            if (apiFailed(res, json) || Object.keys(payload).length === 0) {
                setReportData(null);
                setLoadError(apiError(res, json, 'This Report'));
            } else {
                setReportData(normaliseReport(payload));
                setLoadError('');
            }
        } catch (err) {
            if (isCurrent() && err?.name !== 'AbortError') {
                console.warn('Fetch report error:', err);
                setReportData(null);
                setLoadError(`Could Not Load This Report${err?.message ? `: ${err.message}` : ''}`);
            }
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [tournamentId]);

    useEffect(() => {
        if (!router.isReady || !tournamentId) return;
        const controller = new AbortController();
        fetchReport(tab, controller.signal);
        return () => controller.abort();
    }, [router.isReady, tournamentId, tab, fetchReport]);

    useEffect(() => {
        if (!router.isReady || !tournamentId) return;
        const controller = new AbortController();
        (async () => {
            try {
                const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries`, { signal: controller.signal });
                const json = await readJson(res);
                if (!controller.signal.aborted && !apiFailed(res, json)) {
                    const d = apiData(json);
                    setRadarEntries(asArray(d.entries || d));
                }
            } catch { /* non-blocking radar refresh */ }
        })();
        return () => controller.abort();
    }, [router.isReady, tournamentId, tab]);

    // The owner scorecards sit under every tab but their figures live only in the
    // drawer reconciliation, so they are read on their own.
    useEffect(() => {
        if (!router.isReady || !tournamentId) return;
        const controller = new AbortController();
        (async () => {
            try {
                const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/reconciliation`, { signal: controller.signal });
                const json = await readJson(res);
                if (!controller.signal.aborted) setScorecardData(apiFailed(res, json) ? null : normaliseReport(apiData(json)));
            } catch {
                if (!controller.signal.aborted) setScorecardData(null);
            }
        })();
        return () => controller.abort();
    }, [router.isReady, tournamentId, scorecardVersion]);

    const floorCageRadar = useMemo(() => {
        const source = reportData?.entries?.length > 0 ? reportData.entries : radarEntries;
        return evaluateFloorCageExceptions({ entries: toFloorCageRadarEntries(source) });
    }, [reportData?.entries, radarEntries]);

    useTournamentRealtime(tournamentId, () => fetchReport(tab));

    async function restorePrevious(row) {
        const correction = priorCorrectionRequest(row);
        if (!correction || restoring) return;
        setRestoring(row.id);
        const unconfirmed = () => setToast({
            type: 'error',
            text: 'Outcome Unavailable. Check The Current Ticket Or Seat Before Trying Again.'
        });
        try {
            const url = `/api/commander/tournaments/${tournamentId}/entries/${row.entry_id}/${correction.endpoint}`;
            const res = await commanderFetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(correction.fields)
            });
            const payload = await readJson(res);
            if (res.ok && payload?.success === true) {
                setToast({ type: 'success', text: 'Previous Value Restored' });
            } else if (res.status >= 500 || res.status === 408 || (res.ok && payload?.success !== false)) {
                unconfirmed();
            } else {
                setToast({ type: 'error', text: apiError(res, payload, 'Previous Value') });
            }
        } catch {
            unconfirmed();
        } finally {
            setConfirmRestore(null);
            if (activeReport.current.tournamentId === tournamentId && activeReport.current.tab === 'corrections') {
                await fetchReport('corrections');
            }
            setRestoring(null);
        }
    }

    const printReconciliation = async () => {
        if (!tournamentId || !reportData?.variance) return;

        let staff = {};
        try { staff = getStaffData() || {}; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
        let venue = {};
        try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; }
        catch (e) { console.warn('[App] Handled exception:', e?.message || e); }

        const receipt = {
            receipt_kind: 'reconciliation',
            venue_name: staff.venue_name || venue.name || '',
            venue_city: staff.venue_city || venue.city || '',
            venue_state: staff.venue_state || venue.state || '',
            tournament_name: reportData.tournament?.name || 'Tournament',
            started_at: reportData.tournament?.actual_start || reportData.tournament?.scheduled_start || null,
            ended_at: reportData.tournament?.ended_at || null,
            timestamp: new Date().toISOString(),
            counts: reportData.counts,
            expected_in: reportData.expected_in,
            actual_in: reportData.actual_in,
            expected_out: reportData.expected_out,
            actual_out: reportData.actual_out,
            derivation: reportData.derivation,
            variance: reportData.variance,
            balanced: reportData.balanced,
            discrepancies: reportData.discrepancies,
            unpaid_itm: reportData.unpaid_itm,
            w2g_candidates: reportData.w2g_candidates
        };

        setBusy(true);
        try {
            const brand = await readActiveReceiptVenueBrand(reportData.tournament?.venue_id ?? staff.venue_id);
            receipt.venue_name = brand.venueName || receipt.venue_name;
            receipt.venue_logo_url = brand.venueLogoUrl;
            const title = `Cash Drawer Reconciliation, ${reportData.tournament?.name || 'Tournament'}`;
            const html = buildReconciliationHtml([receipt], { title });
            const thermalReceipts = buildThermalReceiptsForJob({ job_type: 'payout', payload: { receipts: [receipt] } });
            const localRes = await autoPrintReceipt({ html, thermalReceipts, title });
            if (localRes.printed) {
                setToast({ type: 'success', text: 'Reconciliation Sheet Auto-Printed.' });
                return;
            }
            const res = await commanderFetch('/api/commander/print-jobs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    job_type: 'payout',
                    tournament_id: tournamentId,
                    receipts: [receipt],
                    title,
                    source: 'td_reports_reconciliation'
                })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Queue The Reconciliation Sheet.') });
                return;
            }
            setToast({ type: 'success', text: 'Reconciliation Sheet Queued At The Print Station.' });
        } catch (err) {
            console.warn('Print reconciliation error:', err);
            setToast({ type: 'error', text: 'Failed To Queue The Reconciliation Sheet.' });
        } finally {
            setBusy(false);
        }
    };

    const printBountySheet = () => {
        const leaders = reportData?.bounty_leaderboard || [];
        if (leaders.length === 0) return;
        const pw = window.open('', '_blank', 'width=760,height=900');
        if (!pw) {
            setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print The Bounty Sheet.' });
            return;
        }
        const tName = reportData?.tournament_name || 'Tournament';
        const mystery = reportData?.summary?.tournament_type === 'mystery_bounty';
        const rowsHtml = leaders.map((b, i) => `<tr>
            <td class="num">${i + 1}</td>
            <td>${escapeHtml(b.player_name)}</td>
            <td class="num">${Number(b.knockouts) || 0}</td>
            <td class="num">${escapeHtml(formatMoney(b.bounty_winnings))}</td>
            ${mystery ? `<td class="num">${escapeHtml(formatMoney(b.finish_prize))}</td>` : ''}
            <td class="num">${escapeHtml(formatMoney(mystery ? b.total_payout : b.bounty_value))}</td>
        </tr>`).join('');
        pw.document.write(`<!DOCTYPE html><html><head><title>Bounty Leaderboard Sheet</title>
<style>
@page { margin: 12mm; }
body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 13px; }
h1 { font-size: 20px; margin-bottom: 4px; }
.meta { font-size: 12px; color: #444; margin-bottom: 12px; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #888; padding: 6px 8px; text-align: left; }
th { background: #eee; font-size: 12px; text-transform: uppercase; }
td.num, th.num { text-align: right; }
</style></head><body>
<h1>Bounty Leaderboard</h1>
<div class="meta"><strong>${escapeHtml(tName)}</strong> &middot; Bounty Pool ${escapeHtml(formatMoney(reportData?.summary?.bounty_pool))} &middot; Paid On Knockouts ${escapeHtml(formatMoney(reportData?.summary?.total_bounty_winnings))} &middot; ${escapeHtml(new Date().toLocaleString())}</div>
<table>
  <thead><tr><th class="num">#</th><th>Player</th><th class="num">Knockouts</th><th class="num">Bounty Winnings</th>${mystery ? '<th class="num">Finish Prize</th><th class="num">Total Payout</th>' : '<th class="num">Head Value</th>'}</tr></thead>
  <tbody>${rowsHtml}</tbody>
</table>
</body></html>`);
        pw.document.close();
        setTimeout(() => { pw.print(); pw.close(); }, 350);
    };

    const exportCSV = () => {
        if (!reportData) return;
        const { csv, filename } = buildReportCSV(tab, reportData, tournamentId);
        if (!csv) return;
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
    };

    const navigateTo = (path) => {
        router.push(`/commander/td/${tournamentId}${path}`);
    };

    const filteredEntries = useMemo(() => {
        const list = reportData?.entries || [];
        const q = regQuery.trim().toLowerCase();
        if (!q) return list;
        return list.filter(e => {
            const name = String(entryPlayerName(e, undefined, '')).toLowerCase();
            const method = String(e.payment_method || '').toLowerCase();
            return name.includes(q) || method.includes(q);
        });
    }, [reportData, regQuery]);

    const filteredActivities = useMemo(() => {
        const list = reportData?.activities || [];
        if (activityFilter === 'all') return list;
        return list.filter(a => a.type === activityFilter);
    }, [reportData, activityFilter]);

    const availableRestores = useMemo(() => latestEntryCorrections(reportData?.corrections || []), [reportData]);

    const backHref = tournamentId ? `/commander/td/${tournamentId}` : '/commander/tournaments';

    if (!router.isReady) {
        return (
            <CommanderLayout title="Reports" backHref={backHref}>
                <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
                    <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title="Reports" backHref={backHref}>
            <SEOHead title="TD Reports" noindex={true} />
            <div className="min-h-screen bg-[#040D18] pb-24">
                {/* Header */}
                <PageBar
                    title="Reports"
                    summary="Review Activity, Cash Drawer Reconciliation And Tournament Closeout."
                    className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
                    innerClassName="max-w-2xl mx-auto"
                    sticky
                >
                    <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                        {tab === 'reconciliation' && (
                            <SatinButton variant="secondary" onClick={printReconciliation} disabled={busy || loading || !reportData?.variance}
                                className="h-11 px-3 rounded-xl text-[#F2F7FF] text-sm font-medium flex items-center gap-2 active:scale-95 disabled:opacity-50">
                                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} Print
                            </SatinButton>
                        )}
                        {tab === 'bounties' && (
                            <SatinButton variant="secondary" onClick={printBountySheet} disabled={loading || !(reportData?.bounty_leaderboard?.length > 0)}
                                className="h-11 px-3 rounded-xl text-[#F2F7FF] text-sm font-medium flex items-center gap-2 active:scale-95 disabled:opacity-50">
                                <Printer className="w-4 h-4" /> Print
                            </SatinButton>
                        )}
                        <SatinButton variant="secondary" onClick={exportCSV} disabled={loading || !reportData}
                            className="h-11 px-3 rounded-xl text-[#F2F7FF] text-sm font-medium flex items-center gap-2 active:scale-95 disabled:opacity-50">
                            <Download className="w-4 h-4" /> CSV
                        </SatinButton>
                    </div>
                </PageBar>

                <div className="max-w-2xl mx-auto px-4 py-4 space-y-4">
                    {/* Final Results link */}
                    <SatinButton variant="secondary" onClick={() => navigateTo('/results')}
                        className="w-full border border-[#445E77] rounded-xl p-4 flex items-center justify-between active:bg-[#132A42] transition-colors">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center flex-shrink-0">
                                <Trophy className="w-5 h-5 text-[#F2F7FF]" />
                            </div>
                            <div className="flex flex-col items-start">
                                <span className="text-white font-semibold text-base">Final Results</span>
                                <span className="text-[#BDD0E2] text-xs text-left">Finishing Order, Payouts And Finalize</span>
                            </div>
                        </div>
                        <ChevronRight className="w-5 h-5 text-[#BDD0E2] flex-shrink-0" />
                    </SatinButton>

                    {/* Real-Time Floor-vs-Cage Exception Radar */}
                    {toolSwitches.isOn('exception_radar') && (
                    <div
                        role="region"
                        aria-label="Floor Vs Cage Exception Radar"
                        className="rounded-xl p-3.5 border space-y-2"
                        style={{
                            background: '#0D192E',
                            borderColor: floorCageRadar.healthy ? '#1E3A5F' : '#EF4444',
                        }}
                    >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                                {floorCageRadar.healthy
                                    ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                                    : <AlertTriangle className="w-4 h-4 text-[#EF4444]" />}
                                <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                                    Floor-Vs-Cage Exception Radar
                                </span>
                            </div>
                            <span
                                className="px-2 py-0.5 rounded-full text-[11px] font-bold"
                                style={{
                                    background: floorCageRadar.healthy ? '#132240' : '#DC2626',
                                    color: '#FFFFFF',
                                }}
                            >
                                {floorCageRadar.healthy ? 'Cage & Floor In Sync' : `${floorCageRadar.totalCount} Open Flag${floorCageRadar.totalCount === 1 ? '' : 's'}`}
                            </span>
                        </div>
                        {!floorCageRadar.healthy && (
                            <div className="space-y-2">
                                {floorCageRadar.unseatedPaid.length > 0 && (
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                                        <div className="text-xs text-[#F2F7FF]">
                                            <strong className="text-[#EF4444]">{floorCageRadar.unseatedPaid.length} Unseated Paid &gt; 5m:</strong>{' '}
                                            <span className="text-[#A9BDD1]">
                                                {floorCageRadar.unseatedPaid.slice(0, 3).map((u) => `${u.player_name} (${u.minutes_waiting}m)`).join(', ')}
                                            </span>
                                        </div>
                                        <SatinButton size="sm" variant="primary" onClick={() => navigateTo('/tables')}>Assign Seats</SatinButton>
                                    </div>
                                )}
                                {floorCageRadar.unpaidItm.length > 0 && (
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                                        <div className="text-xs text-[#F2F7FF]">
                                            <strong className="text-[#EF4444]">{floorCageRadar.unpaidItm.length} Unpaid ITM Bust{floorCageRadar.unpaidItm.length === 1 ? '' : 's'}:</strong>{' '}
                                            <span className="text-[#A9BDD1]">
                                                {floorCageRadar.unpaidItm.slice(0, 3).map((u) => `${u.player_name} (${formatMoney(u.payout_amount)})`).join(', ')}
                                            </span>
                                        </div>
                                        <SatinButton size="sm" variant="primary" onClick={() => navigateTo('/payouts')}>Disburse</SatinButton>
                                    </div>
                                )}
                                {floorCageRadar.zeroChipActive.length > 0 && (
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2">
                                        <div className="text-xs text-[#F2F7FF]">
                                            <strong className="text-[#EF4444]">{floorCageRadar.zeroChipActive.length} Zero-Chip Active Seat{floorCageRadar.zeroChipActive.length === 1 ? '' : 's'}:</strong>{' '}
                                            <span className="text-[#A9BDD1]">
                                                {floorCageRadar.zeroChipActive.slice(0, 3).map((u) => `${u.player_name} (T${u.table_number})`).join(', ')}
                                            </span>
                                        </div>
                                        <SatinButton size="sm" variant="primary" onClick={() => navigateTo('/players')}>Audit Seats</SatinButton>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                    )}

                    {/* Wave 4: Multi-Day Prize Pool Escrow Sub-Ledger & Physical Bounty Token Custody Reconciliation */}
                    <Wave4TdOperationsPanels
                        mode="reports"
                        reportData={reportData}
                        radarEntries={radarEntries}
                    />

                    {/* Wave 5: Dual-Custody Cage Handoff, Owner Event Net P&L & Cash-Floor Surge Forecaster */}
                    <Wave5TdOperationsPanels
                        mode="reports"
                        tournamentId={tournamentId}
                        reportData={scorecardData}
                        radarEntries={radarEntries}
                        onToast={setToast}
                        onSaved={() => setScorecardVersion((v) => v + 1)}
                    />

                    {/* Wave 6: Best-Stack-Forward Forfeiture Audit & Player Satisfaction Pulse Vs. Owner Net P&L */}
                    <Wave6TdOperationsPanels
                        mode="reports"
                        tournamentId={tournamentId}
                        reportData={scorecardData}
                        radarEntries={radarEntries}
                        onToast={setToast}
                    />

                    {/* Tabs */}
                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 pb-1">
                        {REPORT_TABS.map(t => {
                            const Icon = t.icon;
                            return (
                                <SatinButton variant={tab === t.key ? 'primary' : 'secondary'} key={t.key} aria-pressed={tab === t.key} disabled={restoring !== null} onClick={() => {
                                    if (tab === t.key) return;
                                    latestRequest.current += 1;
                                    setConfirmRestore(null);
                                    setReportData(null);
                                    setLoadError('');
                                    setLoading(true);
                                    setTab(t.key);
                                }}
                                    className={`flex-1 min-w-[96px] min-h-[44px] py-2 px-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 transition-colors ${tab === t.key ? 'text-white' : 'text-[#BDD0E2] active:bg-[#1B3753]'
                                        }`}>
                                    <Icon className="w-4 h-4 flex-shrink-0" />
                                    <span>{t.label}</span>
                                </SatinButton>
                            );
                        })}
                    </div>

                    {loading ? (
                        <div className="flex items-center justify-center py-20">
                            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                        </div>
                    ) : loadError && tab !== 'reconciliation' ? (
                        <LoadError message={loadError} onRetry={() => fetchReport(tab)} />
                    ) : (
                        <>
                            {/* Registration Report */}
                            {tab === 'registration' && reportData && (
                                <div className="space-y-4">
                                    <div className="grid grid-cols-2 gap-3">
                                        <SummaryCard label="Entries" value={reportData.summary?.total_entries || 0} />
                                        <SummaryCard label="Prize Pool" value={formatMoney(reportData.summary?.prize_pool)} color="#F2F7FF" />
                                        <SummaryCard label="House Fees" value={formatMoney(reportData.summary?.house_fees)} color="#F2F7FF" />
                                        <SummaryCard label="Rebuys" value={reportData.summary?.total_rebuys || 0} />
                                    </div>

                                    {/* Quick Bounty Leaderboard Preview on Registration Tab */}
                                    {(reportData.bounty_leaderboard || []).length > 0 && (
                                        <div className="bg-[#0A1829] rounded-xl border border-[#1054AE]/40 overflow-hidden">
                                            <div className="px-4 py-2.5 border-b border-[#445E77] flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <Coins className="w-4 h-4 text-[#F2F7FF]" />
                                                    <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Bounty Leaders</h3>
                                                </div>
                                                <button onClick={() => setTab('bounties')} className="text-xs text-[#F2F7FF] font-semibold">
                                                    View Full Board
                                                </button>
                                            </div>
                                            <div className="divide-y divide-[#445E77]">
                                                {(reportData.bounty_leaderboard || []).slice(0, 3).map((b, idx) => (
                                                    <div key={b.entry_id || idx} className="px-4 py-2.5 flex items-center justify-between gap-2">
                                                        <span className="text-sm text-[#F2F7FF] truncate">
                                                            {idx + 1}. {b.player_name} ({b.knockouts} KO)
                                                        </span>
                                                        <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                                            {formatMoney(b.bounty_winnings)}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {/* Search box for cage lookup */}
                                    <div className="relative">
                                        <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3.5 top-1/2 -translate-y-1/2" />
                                        <input
                                            type="text"
                                            value={regQuery}
                                            onChange={e => setRegQuery(e.target.value)}
                                            placeholder="Search Player Or Payment Method..."
                                            aria-label="Search Registration Entries"
                                            className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#1054AE]"
                                        />
                                    </div>

                                    {/* Entries Table */}
                                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                                        <div className="px-4 py-2 border-b border-[#445E77] flex items-center justify-between">
                                            <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Entry Details</h3>
                                            <span className="text-xs text-[#BDD0E2]">{filteredEntries.length}</span>
                                        </div>
                                        <div className="divide-y divide-[#445E77]">
                                            {filteredEntries.map((e, i) => (
                                                <div key={e.id || i} className="px-4 py-2.5 flex items-center gap-3">
                                                    <div className={`w-2 h-2 rounded-full flex-shrink-0 ${e.status === 'eliminated' ? 'bg-[#EF4444]' :
                                                        e.status === 'winner' ? 'bg-[#1054AE]' :
                                                            e.status === 'bagged' ? 'bg-[#1054AE]' :
                                                                ['active', 'seated'].includes(e.status) ? 'bg-[#0C55C0]' : 'bg-[#0C55C0]'
                                                        }`} />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-sm text-[#F2F7FF] truncate">{entryPlayerName(e, undefined, 'Unknown')}</p>
                                                        <p className="text-xs text-[#BDD0E2] capitalize">
                                                            T{e.table_number || '?'}-S{e.seat_number || '?'} | {e.payment_method || 'Unknown'} | {e.rebuy_count || 0}R
                                                            {e.addon_taken ? ' +A' : ''}
                                                        </p>
                                                    </div>
                                                    <div className="text-right flex-shrink-0">
                                                        {e.payout_amount ? (
                                                            <p className="text-sm font-bold text-[#F2F7FF]">{formatMoney(e.payout_amount)}</p>
                                                        ) : null}
                                                        <p className="text-xs text-[#BDD0E2]">
                                                            {e.registered_at ? new Date(e.registered_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                                                        </p>
                                                    </div>
                                                </div>
                                            ))}
                                            {filteredEntries.length === 0 && (
                                                <div className="px-4 py-8 text-center text-[#BDD0E2] text-sm">No Matching Entries</div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Cashier Report (P0-20 aligned fields) */}
                            {tab === 'cashier' && reportData && (
                                <div className="space-y-4">
                                    <div className="grid grid-cols-2 gap-3">
                                        <SummaryCard label="Entry Collected" value={formatMoney(reportData.total_collected)} color="#F2F7FF" />
                                        <SummaryCard label="House Fees" value={formatMoney(reportData.total_fees)} color="#F2F7FF" />
                                        <SummaryCard label="Rebuy Cash" value={formatMoney(reportData.rebuy_collected)} />
                                        <SummaryCard label="Add-On Cash" value={formatMoney(reportData.addon_collected)} />
                                    </div>

                                    {reportData.reconciliation_note && (
                                        <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl px-4 py-3 text-xs text-[#F2F7FF]">
                                            {reportData.reconciliation_note}
                                        </div>
                                    )}

                                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                                        <div className="px-4 py-2 border-b border-[#445E77]">
                                            <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Cashier Breakdown</h3>
                                        </div>
                                        <div className="divide-y divide-[#445E77]">
                                            {(reportData.cashiers || []).map((c, i) => {
                                                const label = c.cashier_name || (c.cashier_staff_id ? 'Staff Member' : 'Unattributed / Self-Reg');
                                                const methodEntries = Object.entries(c.by_payment_method || {});
                                                return (
                                                    <div key={c.cashier_staff_id || `unattributed-${i}`} className="px-4 py-3">
                                                        <div className="flex items-center justify-between mb-1">
                                                            <p className="text-sm font-medium text-[#F2F7FF]">{label}</p>
                                                            <p className="text-sm font-bold text-[#F2F7FF]">{formatMoney(c.collected)}</p>
                                                        </div>
                                                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#BDD0E2]">
                                                            <span>{Number(c.entries) || 0} Entr{Number(c.entries) === 1 ? 'y' : 'ies'}</span>
                                                            <span>{Number(c.rebuys) || 0} Rebuys</span>
                                                            <span>{Number(c.addons) || 0} Add-Ons</span>
                                                            <span>Fees: {formatMoney(c.fees)}</span>
                                                        </div>
                                                        {methodEntries.length > 0 && (
                                                            <div className="flex flex-wrap gap-2 mt-2">
                                                                {methodEntries.map(([method, amount]) => (
                                                                    <span key={method} className="px-2 py-0.5 rounded bg-[#132A42] text-xs text-[#BDD0E2] capitalize">
                                                                        {method}: {formatMoney(amount)}
                                                                    </span>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                            {(reportData.cashiers || []).length === 0 && (
                                                <div className="px-4 py-8 text-center text-[#BDD0E2] text-sm">No Cashier Data Recorded</div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* P1-22: Bounty Leaderboard Tab */}
                            {tab === 'bounties' && reportData && (
                                <div className="space-y-4">
                                    <div className="grid grid-cols-3 gap-3">
                                        <SummaryCard label="Bounty Pool" value={formatMoney(reportData.summary?.bounty_pool)} color="#F2F7FF" />
                                        <SummaryCard label="Paid Out" value={formatMoney(reportData.summary?.total_bounty_winnings)} color="#F2F7FF" />
                                        <SummaryCard
                                            label="Remaining"
                                            value={formatMoney(Math.max(0, (Number(reportData.summary?.bounty_pool) || 0) - (Number(reportData.summary?.total_bounty_winnings) || 0)))}
                                        />
                                    </div>

                                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                                        <div className="px-4 py-2.5 border-b border-[#445E77] flex items-center justify-between">
                                            <div className="flex items-center gap-2">
                                                <Coins className="w-4 h-4 text-[#F2F7FF]" />
                                                <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Bounty Leaderboard</h3>
                                            </div>
                                            <span className="text-xs text-[#BDD0E2]">{(reportData.bounty_leaderboard || []).length} Player{(reportData.bounty_leaderboard || []).length === 1 ? '' : 's'}</span>
                                        </div>
                                        <div className="divide-y divide-[#445E77]">
                                            {(reportData.bounty_leaderboard || []).map((b, idx) => (
                                                <div key={b.entry_id || idx} className="px-4 py-3 flex items-center gap-3">
                                                    <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${idx === 0 ? 'bg-[#1054AE]/20 text-[#F2F7FF]' : 'bg-[#132A42] text-[#BDD0E2]'}`}>
                                                        {idx + 1}
                                                    </span>
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-sm font-medium text-[#F2F7FF] truncate">{b.player_name}</p>
                                                        <p className="text-xs text-[#BDD0E2]">
                                                            {Number(b.knockouts) || 0} Knockout{Number(b.knockouts) === 1 ? '' : 's'}
                                                            {b.total_payout != null && <> · <span>Prize</span> {formatMoney(b.finish_prize)} · <span>Bounty Winnings</span> {formatMoney(b.bounty_winnings)}</>}
                                                            {Number(b.bounty_value) > 0 ? ` · Head ${formatMoney(b.bounty_value)}` : ''}
                                                            {b.table_number ? ` · T${b.table_number}-S${b.seat_number ?? '-'}` : ''}
                                                        </p>
                                                    </div>
                                                    <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                                        {b.total_payout != null ? <><span>Total Payout</span> {formatMoney(b.total_payout)}</> : formatMoney(b.bounty_winnings)}
                                                    </span>
                                                </div>
                                            ))}
                                            {(reportData.bounty_leaderboard || []).length === 0 && (
                                                <div className="px-4 py-8 text-center text-[#BDD0E2] text-sm">
                                                    {Number(reportData.summary?.bounty_pool) > 0
                                                        ? 'No Knockouts Recorded Yet'
                                                        : 'This Tournament Has No Bounty Pool'}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Activity Report */}
                            {tab === 'activity' && reportData && (
                                <div className="space-y-4">
                                    <SummaryCard label="Total Events" value={reportData.total_events || 0} />

                                    {((reportData.pause_history || []).length > 0 || Number(reportData.total_paused_ms) > 0) && (
                                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                                            <div className="px-4 py-2.5 border-b border-[#445E77] flex items-center justify-between gap-2">
                                                <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Clock Pause History</h3>
                                                <span className="text-xs text-[#BDD0E2] tabular-nums">
                                                    {(reportData.pause_history || []).length} Pause{(reportData.pause_history || []).length === 1 ? '' : 's'} · Total {formatPauseDuration(Math.round((Number(reportData.total_paused_ms) || 0) / 1000))}
                                                </span>
                                            </div>
                                            <div className="divide-y divide-[#445E77]">
                                                {(reportData.pause_history || []).slice().reverse().map((p, idx) => (
                                                    <div key={`${p.pausedAt || idx}-${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-3">
                                                        <div className="min-w-0">
                                                            <p className="text-sm font-medium text-[#F2F7FF] truncate">
                                                                {p.reason || 'Clock Paused'}
                                                            </p>
                                                            <p className="text-xs text-[#BDD0E2]">
                                                                {p.pausedAt ? new Date(p.pausedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                                                                {p.actor ? ` · ${p.actor}` : ''}
                                                            </p>
                                                        </div>
                                                        <span className="text-xs font-semibold text-[#F2F7FF] tabular-nums flex-shrink-0">
                                                            {p.resumedAt && Number.isFinite(Number(p.durationSeconds))
                                                                ? formatPauseDuration(p.durationSeconds)
                                                                : 'Active Pause'}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex gap-1.5 overflow-x-auto pb-1">
                                        {ACTIVITY_FILTERS.map(f => (
                                            <SatinButton variant={activityFilter === f.key ? 'primary' : 'secondary'}
                                                key={f.key}
                                                onClick={() => { setActivityFilter(f.key); setActivityLimit(100); }}
                                                className={`px-3 min-h-[44px] sm:min-h-[36px] rounded-lg text-xs font-semibold flex-shrink-0 ${activityFilter === f.key
                                                    ? 'text-white'
                                                    : 'text-[#BDD0E2]'}`}
                                            >
                                                {f.label}
                                            </SatinButton>
                                        ))}
                                    </div>

                                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                                        <div className="divide-y divide-[#445E77]">
                                            {filteredActivities.slice(0, activityLimit).map((a, i) => (
                                                <div key={i} className="px-4 py-2.5 flex items-center gap-3">
                                                    <div className={`w-2 h-2 rounded-full flex-shrink-0 ${a.type === 'elimination' ? 'bg-[#EF4444]' :
                                                        a.type === 'registration' ? 'bg-[#0C55C0]' :
                                                            a.type === 'rebuy' ? 'bg-[#1054AE]' : 'bg-[#0C55C0]'
                                                        }`} />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-sm text-[#F2F7FF]">
                                                            <span className="font-medium">{a.player_name}</span>
                                                        </p>
                                                        <p className="text-xs text-[#BDD0E2]">{a.details}</p>
                                                    </div>
                                                    <div className="text-right flex-shrink-0">
                                                        <span className={`text-xs px-2 py-0.5 rounded uppercase font-medium ${a.type === 'elimination' ? 'bg-[#EF4444]/10 text-[#EF4444]' :
                                                            a.type === 'registration' ? 'bg-[#1054AE]/10 text-[#F2F7FF]' :
                                                                'bg-[#1054AE]/10 text-[#F2F7FF]'
                                                            }`}>{a.type}</span>
                                                        <p className="text-xs text-[#BDD0E2] mt-0.5">
                                                            {a.timestamp ? new Date(a.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                                                        </p>
                                                    </div>
                                                </div>
                                            ))}
                                            {filteredActivities.length === 0 && (
                                                <div className="px-4 py-8 text-center text-[#BDD0E2] text-sm">No Activity Yet</div>
                                            )}
                                        </div>
                                        {filteredActivities.length > activityLimit && (
                                            <div className="p-3 border-t border-[#445E77]">
                                                <SatinButton variant="secondary"
                                                    onClick={() => setActivityLimit(prev => prev + 100)}
                                                    className="w-full min-h-[44px] rounded-xl text-[#F2F7FF] text-sm font-semibold active:bg-[#1B3753]"
                                                >
                                                    Show More ({filteredActivities.length - activityLimit} Remaining)
                                                </SatinButton>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}

                            {tab === 'corrections' && reportData && (
                                <section aria-label="Recent Tournament Corrections" className="space-y-3">
                                    {reportData.corrections.length === 0 && <p>No Corrections Recorded.</p>}
                                    {reportData.corrections.map(row => (
                                        <article key={row.id} className="space-y-2 rounded-xl border border-[#445E77] p-3">
                                            <header className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                                <h2 className="font-semibold capitalize">{row.action.replaceAll('_', ' ')}{row.player_name ? ` · ${row.player_name}` : ''}</h2>
                                                <time dateTime={row.at} className="text-[#BDD0E2]">{new Date(row.at).toLocaleString()}</time>
                                            </header>
                                            <p className="break-words text-sm text-[#BDD0E2]">By {row.actor}</p>
                                            <dl className="space-y-1 text-sm">
                                                {Object.entries(row.changes || {}).filter(([, change]) => change && change.old !== change.new).map(([field, change]) => (
                                                    <div key={field} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
                                                        <dt className="capitalize text-[#BDD0E2]">{field.replaceAll('_', ' ')}</dt>
                                                        <dd className="break-words">{String(change.old ?? 'Unrecorded')} → {String(change.new ?? 'Unrecorded')}</dd>
                                                    </div>
                                                ))}
                                            </dl>
                                            {reportData.can_correct && availableRestores.has(row.id) && priorCorrectionRequest(row) && (
                                                confirmRestore === row.id
                                                    ? <div className="flex flex-wrap gap-2">
                                                        <SatinButton variant="primary" className="min-h-11 rounded-lg px-3" disabled={!!restoring} onClick={() => restorePrevious(row)}>Confirm Restore</SatinButton>
                                                        <button className="min-h-11 px-3" disabled={!!restoring} onClick={() => setConfirmRestore(null)}>Cancel</button>
                                                    </div>
                                                    : <button className="min-h-11 underline" disabled={!!restoring} onClick={() => setConfirmRestore(row.id)}>Restore Previous Value</button>
                                            )}
                                        </article>
                                    ))}
                                </section>
                            )}
                            {tab === 'closeout' && reportData && <CloseoutSection data={reportData} />}

                            {/* Cash Drawer Reconciliation */}
                            {tab === 'reconciliation' && reportData && (
                                <ReconciliationSection
                                    data={reportData}
                                    onOpenCageWindow={() => navigateTo('/payouts')}
                                    onOpenTaxCompliance={() => router.push('/commander/reports/tax-compliance')}
                                />
                            )}
                            {tab === 'reconciliation' && !reportData && (
                                <LoadError message={loadError ? `The Cash Drawer Could Not Be Reconciled For This Tournament. ${loadError}` : 'The Cash Drawer Could Not Be Reconciled For This Tournament.'} onRetry={() => fetchReport(tab)} />
                            )}
                        </>
                    )}
                </div>

                {/* Toast */}
                {toast && (
                    <div className="fixed bottom-24 left-4 right-4 z-50 flex justify-center">
                        <div className={`max-w-md w-full px-4 py-3 rounded-xl text-sm font-semibold text-white shadow-lg ${toast.type === 'error' ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                            {toast.text}
                        </div>
                    </div>
                )}

                {/* Bottom Nav */}
                <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
                    <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
                        {NAV_ITEMS.map(item => {
                            const Icon = NAV_ICONS[item.key];
                            const isActive = item.key === 'reports';
                            return (
                                <button key={item.key} onClick={() => navigateTo(item.path)}
                                    className={`flex flex-col items-center justify-center gap-0.5 w-14 h-14 rounded-lg ${isActive ? 'text-[#F2F7FF]' : 'text-[#BDD0E2] active:text-[#F2F7FF]'}`}>
                                    <Icon className="w-5 h-5" />
                                    <span className="text-xs font-medium">{item.label}</span>
                                </button>
                            );
                        })}
                    </div>
                </nav>
            </div>
        </CommanderLayout>
    );
}

function SummaryCard({ label, value, color }) {
    return (
        <CommanderMetricCard
          label={label} value={value} color={color} labelFirst
          className="p-3 text-lg"
        />
    );
}

function VarianceRow({ label, expected, actual }) {
    const diff = (Number(actual) || 0) - (Number(expected) || 0);
    const balanced = Math.abs(diff) <= 0.01;
    return (
        <div className="flex items-center gap-2 px-4 py-2.5 text-sm">
            <span className="flex-1 min-w-0 truncate text-[#F2F7FF]">{label}</span>
            <span className="w-20 text-right text-[#BDD0E2] tabular-nums">{formatMoney(expected)}</span>
            <span className="w-20 text-right text-[#F2F7FF] tabular-nums">{formatMoney(actual)}</span>
            <span
                className="w-20 text-right font-bold tabular-nums"
                style={{ color: balanced ? '#BDD0E2' : '#EF4444' }}
            >
                {balanced ? '--' : formatSigned(diff)}
            </span>
        </div>
    );
}

function CloseoutSection({ data }) {
    const counts = data.counts || {};
    return (
        <section aria-label="Tournament Closeout" className="space-y-4">
            <header>
                <h2 className="text-lg font-semibold">{data.tournament?.name || 'Tournament Closeout'}</h2>
                <p className="text-sm text-[#BDD0E2]">Event Status {data.tournament?.status || 'unknown'}</p>
            </header>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <SummaryCard label="Entries" value={counts.entries ?? 0} />
                <SummaryCard label="Rebuys" value={counts.rebuys ?? 0} />
                <SummaryCard label="Eliminations" value={data.eliminations ?? 0} />
                <SummaryCard label="Recorded Payouts" value={formatMoney(data.expected_out?.payouts)} />
                <SummaryCard label="Drawer Payouts" value={formatMoney(data.actual_out?.total)} />
            </div>
            <div className="space-y-2">
                <h3 className="font-semibold">Discrepancies For Review</h3>
                {data.discrepancies.length ? (
                    <ul className="space-y-2">
                        {data.discrepancies.map((item, index) => (
                            <li key={`${item.code}-${index}`} className="rounded-lg border border-[#445E77] p-3 text-sm">
                                {item.message}
                            </li>
                        ))}
                    </ul>
                ) : <p className="text-sm text-[#BDD0E2]">No Discrepancies Reported.</p>}
            </div>
            <div className="space-y-2">
                <h3 className="font-semibold">Recorded Standings</h3>
                {data.standings.length ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead><tr>
                                <th scope="col" className="p-2">Finish</th>
                                <th scope="col" className="p-2">Player</th>
                                <th scope="col" className="p-2">Payout</th>
                                <th scope="col" className="p-2">Payment</th>
                            </tr></thead>
                            <tbody>
                                {data.standings.map(entry => (
                                    <tr key={entry.entry_id} className="border-t border-[#445E77]">
                                        <td className="p-2">{entry.finish_position ? ordinal(entry.finish_position) : 'Unrecorded'}</td>
                                        <td className="p-2 break-words">{entry.player_name}</td>
                                        <td className="p-2">{formatMoney(entry.payout_amount)}</td>
                                        <td className="p-2">{entry.payout_amount > 0 ? (entry.paid ? 'Recorded' : 'Pending') : 'None Due'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="text-sm text-[#BDD0E2]">No Finishes Or Payouts Recorded.</p>}
            </div>
        </section>
    );
}

function ReconciliationSection({ data, onOpenCageWindow, onOpenTaxCompliance }) {
    const v = data.variance || {};
    const expIn = data.expected_in || {};
    const actIn = data.actual_in || {};
    const expOut = data.expected_out || {};
    const actOut = data.actual_out || {};
    const derivation = data.derivation || {};
    const counts = data.counts || {};
    const overShort = Number(v.over_short) || 0;
    const balanced = data.balanced === true;
    const discrepancies = data.discrepancies || [];
    const unpaid = data.unpaid_itm || [];
    const w2g = data.w2g_candidates || [];
    const methods = Object.entries(actIn.by_payment_method || {});

    return (
        <div className="space-y-4">
            {/* Headline figure */}
            <div
                className="rounded-xl border p-5 text-center"
                style={{
                    background: balanced ? 'rgba(16, 84, 174,0.10)' : 'rgba(239,68,68,0.10)',
                    borderColor: balanced ? 'rgba(16, 84, 174,0.35)' : 'rgba(239,68,68,0.35)'
                }}
            >
                <div className="flex items-center justify-center gap-2 mb-1">
                    {balanced
                        ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" />
                        : <AlertTriangle className="w-5 h-5 text-[#EF4444]" />}
                    <p className="text-xs uppercase tracking-wider text-[#BDD0E2]">Cash Drawer</p>
                </div>
                <p className="text-3xl font-bold" style={{ color: balanced ? '#F2F7FF' : '#EF4444' }}>
                    {balanced ? 'Balanced' : formatSigned(overShort)}
                </p>
                <p className="text-xs mt-1" style={{ color: balanced ? '#F2F7FF' : '#EF4444' }}>
                    {balanced
                        ? 'Expected And Actual Cash Agree'
                        : `Drawer Is ${v.over_short_label || (overShort > 0 ? 'Over' : 'Short')}`}
                </p>
            </div>

            {/* Field */}
            <div className="grid grid-cols-2 gap-3">
                <SummaryCard label="Entries" value={Number(counts.entries || 0).toLocaleString()} />
                <SummaryCard label="Rebuys" value={Number(counts.rebuys || 0).toLocaleString()} />
                <SummaryCard label="Add-Ons" value={Number(counts.addons || 0).toLocaleString()} />
                <SummaryCard label="Paid Places" value={Number(counts.paid_places || 0).toLocaleString()} />
            </div>

            {/* Cash in */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                <div className="px-4 py-2 border-b border-[#445E77] flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-[#BDD0E2]" />
                    <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider flex-1">Cash In</h3>
                </div>
                <div className="flex items-center gap-2 px-4 py-1.5 text-xs uppercase tracking-wider text-[#BDD0E2] border-b border-[#445E77]">
                    <span className="flex-1">Bucket</span>
                    <span className="w-20 text-right">Expected</span>
                    <span className="w-20 text-right">Actual</span>
                    <span className="w-20 text-right">Diff</span>
                </div>
                <div className="divide-y divide-[#445E77]">
                    <VarianceRow
                        label={`Buy-Ins X${Number(expIn.buyins?.count || 0)}`}
                        expected={expIn.buyins?.amount}
                        actual={actIn.by_type?.buyin?.amount}
                    />
                    <VarianceRow
                        label={`Rebuys X${Number(expIn.rebuys?.count || 0)}`}
                        expected={expIn.rebuys?.amount}
                        actual={actIn.by_type?.rebuy?.amount}
                    />
                    <VarianceRow
                        label={`Add-Ons X${Number(expIn.addons?.count || 0)}`}
                        expected={expIn.addons?.amount}
                        actual={actIn.by_type?.addon?.amount}
                    />
                    {(Number(expIn.dealer_bonus) > 0 || Number(actIn.by_type?.dealer_bonus?.amount) > 0) && (
                        <VarianceRow label="Dealer Bonus" expected={expIn.dealer_bonus} actual={actIn.by_type?.dealer_bonus?.amount} />
                    )}
                    <VarianceRow label="Total In" expected={expIn.total} actual={actIn.total} />
                </div>
                {methods.length > 0 && (
                    <div className="px-4 py-2.5 border-t border-[#445E77] flex flex-wrap gap-2">
                        {methods.map(([method, m]) => (
                            <span key={method} className="px-2 py-0.5 rounded bg-[#132A42] text-xs text-[#BDD0E2] capitalize">
                                {method}: {formatMoney(m?.amount)}
                            </span>
                        ))}
                    </div>
                )}
            </div>

            {/* Pool derivation */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-2">
                <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-1">Pool Derivation</h3>
                <DerivationRow label="House Fees" value={formatMoney(derivation.house_fees)} color="#F2F7FF" />
                {Number(derivation.bounty_pool_collected) > 0 && (
                    <DerivationRow label="Bounty Pool" value={formatMoney(derivation.bounty_pool_collected)} color="#F2F7FF" />
                )}
                <DerivationRow label="Prize Pool Collected" value={formatMoney(derivation.prize_pool_collected)} />
                {Number(derivation.overlay) > 0 && (
                    <DerivationRow label="Overlay" value={formatMoney(derivation.overlay)} color="#EF4444" />
                )}
                <DerivationRow label="Effective Prize Pool" value={formatMoney(derivation.effective_prize_pool)} color="#F2F7FF" />
            </div>

            {/* Cash out */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                <div className="px-4 py-2 border-b border-[#445E77]">
                    <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Cash Out</h3>
                </div>
                <div className="flex items-center gap-2 px-4 py-1.5 text-xs uppercase tracking-wider text-[#BDD0E2] border-b border-[#445E77]">
                    <span className="flex-1">Bucket</span>
                    <span className="w-20 text-right">Expected</span>
                    <span className="w-20 text-right">Actual</span>
                    <span className="w-20 text-right">Diff</span>
                </div>
                <div className="divide-y divide-[#445E77]">
                    <VarianceRow label="Payouts" expected={expOut.payouts} actual={actOut.by_type?.payout?.amount} />
                    {/* P0-20: Table-paid bounties are NOT a cage drawer shortage */}
                    {Number(expOut.bounty_winnings) > 0 && (
                        <div className="flex items-center gap-2 px-4 py-2.5 text-sm bg-[#1054AE]/5">
                            <span className="flex-1 min-w-0 truncate text-[#F2F7FF]">Bounty Winnings</span>
                            <span className="w-20 text-right text-[#F2F7FF] tabular-nums">{formatMoney(expOut.bounty_winnings)}</span>
                            <span className="w-20 text-right text-xs font-semibold text-[#F2F7FF]">At Table</span>
                            <span className="w-20 text-right font-bold text-[#BDD0E2] tabular-nums">--</span>
                        </div>
                    )}
                    <VarianceRow label="Total Out" expected={expOut.total} actual={actOut.total} />
                </div>
            </div>

            {/* Discrepancies */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                <div className="px-4 py-2 border-b border-[#445E77] flex items-center justify-between">
                    <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Discrepancies</h3>
                    <span className="text-xs text-[#BDD0E2]">{discrepancies.length}</span>
                </div>
                <div className="divide-y divide-[#445E77]">
                    {discrepancies.length === 0 ? (
                        <div className="px-4 py-6 text-center text-sm text-[#F2F7FF]">Nothing To Investigate</div>
                    ) : discrepancies.map((d, i) => (
                        <div key={`${d.code}-${i}`} className="px-4 py-3 flex items-start gap-3">
                            <div
                                className="w-2 h-2 rounded-full flex-shrink-0 mt-1.5"
                                style={{ background: d.severity === 'error' ? '#EF4444' : '#1054AE' }}
                            />
                            <div className="flex-1 min-w-0">
                                <p className="text-sm text-[#F2F7FF]">{d.message}</p>
                                <p className="text-xs text-[#BDD0E2] mt-0.5">{d.code}</p>
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* Unpaid in the money (P1-22 direct Pay / Cage link) */}
            {unpaid.length > 0 && (
                <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                    <div className="px-4 py-2 border-b border-[#445E77] flex items-center justify-between">
                        <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Unpaid In The Money</h3>
                        <span className="text-xs text-[#BDD0E2]">{unpaid.length}</span>
                    </div>
                    <div className="divide-y divide-[#445E77]">
                        {unpaid.map(u => (
                            <div key={u.entry_id} className="px-4 py-3 flex items-center gap-3">
                                <span className="w-10 text-xs font-bold text-[#BDD0E2] flex-shrink-0">
                                    {ordinal(u.finish_position)}
                                </span>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm text-[#F2F7FF] truncate">{u.player_name}</p>
                                    {Number(u.bounty_winnings) > 0 && (
                                        <p className="text-xs text-[#F2F7FF]">
                                            Plus {formatMoney(u.bounty_winnings)} Bounty
                                        </p>
                                    )}
                                </div>
                                <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                    {formatMoney(Number(u.payout_amount) > 0 ? u.payout_amount : u.scheduled_amount)}
                                </span>
                                <SatinButton variant="primary"
                                    onClick={onOpenCageWindow}
                                    className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-white text-xs font-bold flex items-center gap-1 flex-shrink-0 active:opacity-90"
                                >
                                    <DollarSign className="w-3.5 h-3.5" /> Pay
                                </SatinButton>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* W-2G (P1-22 direct W-2G Form action link) */}
            {w2g.length > 0 && (
                <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 overflow-hidden">
                    <div className="px-4 py-2 border-b border-[#EF4444]/30 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                        <h3 className="text-xs font-bold text-[#EF4444] uppercase tracking-wider flex-1">
                            W-2G Required
                        </h3>
                        <span className="text-xs text-[#EF4444]">{w2g.length}</span>
                    </div>
                    <div className="divide-y divide-[#EF4444]/20">
                        {w2g.map(x => (
                            <div key={x.entry_id} className="px-4 py-3 flex items-center gap-3">
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm text-[#F2F7FF] truncate">{x.player_name}</p>
                                    <p className="text-xs text-[#BDD0E2]">
                                        Gross {formatMoney(x.gross_amount)}, Buy-In {formatMoney(x.buy_in)}
                                    </p>
                                </div>
                                <span className="text-sm font-bold text-[#EF4444] flex-shrink-0">
                                    Net {formatMoney(x.net_amount)}
                                </span>
                                <SatinButton variant="danger"
                                    onClick={onOpenTaxCompliance}
                                    className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-white text-xs font-bold flex items-center gap-1 flex-shrink-0 active:opacity-90"
                                >
                                    <ExternalLink className="w-3.5 h-3.5" /> Record W-2G
                                </SatinButton>
                            </div>
                        ))}
                    </div>
                    <p className="px-4 py-2.5 text-xs text-[#F2F7FF] border-t border-[#EF4444]/20">
                        Reportable Amount Is Net Of That Entry Buy-In. Collect The Taxpayer Identification
                        Number Before The Player Leaves The Building.
                    </p>
                </div>
            )}
        </div>
    );
}

function DerivationRow({ label, value, color }) {
    return (
        <div className="flex items-center justify-between">
            <span className="text-sm text-[#BDD0E2]">{label}</span>
            <span className="text-sm font-bold tabular-nums" style={{ color: color || '#F2F7FF' }}>{value}</span>
        </div>
    );
}
