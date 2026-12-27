import { readActiveReceiptVenueBrand } from '../../../../src/lib/commander/receiptVenueBrand';
/**
 * Tournament Director - Final Results / End Of Event
 * /commander/td/[tournamentId]/results
 *
 * Shows finishing order, payout per place, champion, W-2G alerts, cage payouts,
 * pre-close checklist, one-click Publish To Club Page, and Hendon Mob + CSV exports.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets.
 */
import CommanderMetricCard from '../../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import useClientNow from '../../../../src/hooks/useClientNow';
import { busEmit } from '../../../../src/engine/EventBus';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import {
    Trophy, Users, DollarSign, LayoutGrid, Monitor, FileText,
    Download, Loader2, Printer, CheckCircle2, AlertTriangle, Clock, Ticket, Coins,
    FileJson, FileSpreadsheet, Scale, X, Share2, ExternalLink, ClipboardCheck
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { canPublishTournamentMedia } from '../../../../src/lib/commander/tournamentRoles';
import { getStaffData, getVenueId } from '../../../../src/lib/commander/clientAuth';
import { readPayoutCode } from '../../../../src/lib/commander/payoutScan';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import { formatTournamentCurrency } from '../../../../src/lib/commander/tournamentAnalytics';
import { mysteryPayouts } from '../../../../src/lib/commander/mysteryPayouts';
import MysteryPayoutTotals from '../../../../src/components/commander/MysteryPayoutTotals';
import CagePayoutsCard from '../../../../src/components/commander/tournaments/CagePayoutsCard';
import { isEntryPaid, entryPayoutStatus } from '../../../../src/lib/commander/payoutPayments';
import { assessW2G, entryTotalInvested, W2G_NET_THRESHOLD } from '../../../../src/lib/commander/taxEvents';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../../src/lib/commander/apiShape';
import {
    buildResultsHtml,
    buildThermalReceiptsForJob,
    autoPrintReceipt,
} from '../../../../src/lib/commander/receiptTemplates';
import { SatinButton, SatinDialog, SatinPanel } from '../../../../src/components/commander/shared/Satin';
import { buildAccountingGlJournalCsv } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { computePostEventStructureAutoTune } from '../../../../src/lib/commander/tournamentAnalytics';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';
import { recordedDealAmount } from '../../../../src/lib/commander/recordedDeal';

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
const TdMediaFeedComposerPanel = dynamic(
    () => import('../../../../src/components/commander/td/TdMediaFeedComposerPanel'),
    { ssr: false }
);

const TdLeagueContextStrip = dynamic(
    () => import('../../../../src/components/commander/leagues/TdLeagueContextStrip'),
    { ssr: false }
);

const NAV_ITEMS = [
    { key: 'control', label: 'Control', path: '' },
    { key: 'tables', label: 'Tables', path: '/tables' },
    { key: 'players', label: 'Players', path: '/players' },
    { key: 'payouts', label: 'Payouts', path: '/payouts' },
    { key: 'reports', label: 'Reports', path: '/reports' },
    { key: 'clock', label: 'Clock', path: '/clock' },
];

const NAV_ICONS = {
    control: Trophy, tables: LayoutGrid, players: Users,
    payouts: DollarSign, reports: FileText, clock: Monitor
};

const ACTIVE_STATUSES = ['seated', 'active', 'bagged'];

const PRINT_CSS = `
@media print {
  nav, .no-print { display: none !important; }
  body, .print-root { background: #fff !important; color: #111 !important; }
}
`;

function formatMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '$0';
    return '$' + Math.round(num).toLocaleString();
}

function formatCount(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString();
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

function formatDateTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '--';
    return d.toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
}

function formatDuration(startTs, endTs, clientNow) {
    if (!startTs) return '--';
    const start = new Date(startTs).getTime();
    const end = endTs ? new Date(endTs).getTime() : (clientNow ? clientNow.getTime() : NaN);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return '--';
    const totalMinutes = Math.round((end - start) / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) return `${minutes}m`;
    return `${hours}h ${minutes}m`;
}

function csvCell(value) {
    if (value === null || value === undefined) return '""';
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
}

function extractError(json, fallback) {
    if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
    if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
    return fallback;
}

export default function TDResults() {
    useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-results'); }, []);
    const router = useRouter();
    const { tournamentId } = router.query;
    const [clientNow] = useClientNow({ intervalMs: 60000 });
    // B-29 (2026-12-07): the cashier pays prizes from this screen. The cage
    // gets a pay-only view: the per-place Pay / Void controls and the exports,
    // without Finalize, Publish or the Tournament Director navigation (other
    // TD screens stay closed to the cashier role).
    const mayReport = canPublishTournamentMedia(getStaffData());
    const [isCashier, setIsCashier] = useState(false);
    useEffect(() => {
        try { setIsCashier((getStaffData() || {}).role === 'cashier'); } catch (e) { setIsCashier(false); }
    }, []);

    const [tournament, setTournament] = useState(null);
    const [payoutData, setPayoutData] = useState(null);
    const [entries, setEntries] = useState([]);
    const [reconciliation, setReconciliation] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [busy, setBusy] = useState(false);
    const [downloadingCloseout, setDownloadingCloseout] = useState(false);
    const [publishing, setPublishing] = useState(false);
    const [confirmFinalize, setConfirmFinalize] = useState(false);
    const [exportOpen, setExportOpen] = useState(false);
    const [toast, setToast] = useState(null);
    const [focusedEntryTrigger, setFocusedEntryTrigger] = useState(null);
    const [closeoutChecks, setCloseoutChecks] = useState({
        entries: false,
        payouts: false,
        chips: false,
        hendonMob: false
    });

    useEffect(() => {
        if (!tournamentId || typeof window === 'undefined') return;
        try {
            const raw = localStorage.getItem(`commander_closeout_${tournamentId}`);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    setCloseoutChecks(prev => ({ ...prev, ...parsed }));
                }
            }
        } catch { /* ignore storage errors */ }
    }, [tournamentId]);

    const updateCloseoutCheck = useCallback((key, value) => {
        setCloseoutChecks(prev => {
            const nextVal = typeof value === 'boolean' ? value : !prev[key];
            const next = { ...prev, [key]: nextVal };
            if (tournamentId && typeof window !== 'undefined') {
                try {
                    localStorage.setItem(`commander_closeout_${tournamentId}`, JSON.stringify(next));
                } catch { /* ignore storage errors */ }
            }
            return next;
        });
    }, [tournamentId]);

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 5000);
        return () => clearTimeout(t);
    }, [toast]);

    // P0-21: Check all response statuses cleanly instead of swallowing errors into blank results
    const fetchAll = useCallback(async (signal) => {
        if (!tournamentId) return;
        const opts = signal instanceof AbortSignal ? { signal } : {};
        try {
            const [tRes, pRes, eRes, rRes] = await Promise.all([
                commanderFetch(`/api/commander/tournaments/${tournamentId}`, opts),
                commanderFetch(`/api/commander/tournaments/${tournamentId}/payout?mode=calculate`, opts),
                commanderFetch(`/api/commander/tournaments/${tournamentId}/entries`, opts),
                commanderFetch(`/api/commander/tournaments/${tournamentId}/reconciliation`, opts).catch(() => null),
            ]);

            const [tJson, pJson, eJson, rJson] = await Promise.all([
                readJson(tRes),
                readJson(pRes),
                readJson(eRes),
                rRes ? readJson(rRes) : Promise.resolve(null),
            ]);

            const tFailed = apiFailed(tRes, tJson);
            const pFailed = apiFailed(pRes, pJson);
            const eFailed = apiFailed(eRes, eJson);

            if (tFailed && pFailed && eFailed) {
                setLoadError(apiError(tRes, tJson, 'Final Results'));
                setTournament(null);
                setPayoutData(null);
                setEntries([]);
                setReconciliation(null);
                return;
            }

            if (tFailed) {
                setLoadError(apiError(tRes, tJson, 'Tournament Details'));
                return;
            }

            const tData = apiData(tJson);
            const tObj = asObject(tData.tournament && typeof tData.tournament === 'object' ? tData.tournament : tData);
            setTournament(tObj.id || tObj.name ? tObj : null);
            setPayoutData(pFailed ? null : apiData(pJson));
            setEntries(eFailed ? [] : asArray(apiData(eJson).entries));
            setReconciliation(rRes && !apiFailed(rRes, rJson) ? apiData(rJson) : null);
            setLoadError('');
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.warn('Fetch results error:', err);
                setLoadError('Could Not Load Final Results. Please Check Your Connection And Retry.');
            }
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [tournamentId]);

    // P0-21: Live updates when payouts are marked paid on another tablet
    useTournamentRealtime(tournamentId, () => fetchAll());

    useEffect(() => {
        if (!router.isReady || !tournamentId) return;
        const c = new AbortController();
        fetchAll(c.signal);
        return () => c.abort();
    }, [router.isReady, tournamentId, fetchAll]);

    // ── Derived ───────────────────────────────────────────────────────────
    const liveEntries = useMemo(
        () => (entries || []).filter(e => e.status !== 'cancelled'),
        [entries]
    );

    const playersRemaining = useMemo(
        () => liveEntries.filter(e => !e.finish_position && ACTIVE_STATUSES.includes(e.status)).length,
        [liveEntries]
    );

    const dealTable = useMemo(() => {
        const deal = payoutData?.final_payouts;
        if (!Array.isArray(deal) || deal.length === 0) return null;
        return deal;
    }, [payoutData]);

    const seatPositions = useMemo(() => {
        const set = new Set();
        asArray(payoutData?.calculated_payouts).forEach(slot => {
            if (slot.is_seat) set.add(Number(slot.position));
        });
        return set;
    }, [payoutData]);

    const isSatellite = !!payoutData?.is_satellite;
    const seatValue = Number(payoutData?.seat_value) || 0;

    const wonSeatAt = useCallback((position, entry) => {
        if (dealTable && recordedDealAmount(dealTable, { entry_id: entry?.id, player_id: entry?.player_id, position }) !== null) return false;
        if (entry?.metadata?.won_seat) return true;
        return seatPositions.has(Number(position));
    }, [dealTable, seatPositions]);

    const standings = useMemo(() => {
        const finished = liveEntries
            .filter(e => e.finish_position)
            .sort((a, b) => a.finish_position - b.finish_position)
            .map(e => ({
                position: e.finish_position,
                player_name: entryPlayerName(e),
                amount: Number(e.payout_amount) || recordedDealAmount(dealTable, { entry_id: e.id, player_id: e.player_id, position: e.finish_position }) || 0,
                entry_id: e.id,
                player_id: e.player_id || null,
                rebuys: e.rebuy_count || 0,
                addon: !!e.addon_taken,
                invested: entryTotalInvested(tournament, e),
                eliminated_at: e.eliminated_at || null,
                knockouts: Number(e.bounties_collected) || 0,
                bounty_winnings: Number(e.bounty_winnings ?? e.metadata?.bounty_winnings) || 0,
                is_seat: wonSeatAt(e.finish_position, e),
                projected: false,
                paid: isEntryPaid(e),
                paid_at: e.paid_at || null,
                payout_status: entryPayoutStatus(e)
            }));

        const takenPositions = new Set(finished.map(r => r.position));
        const projected = asArray(payoutData?.calculated_payouts)
            .filter(slot => slot.is_projected && !takenPositions.has(slot.position))
            .map(slot => {
                const entry = liveEntries.find(e => e.id === slot.entry_id) || {};
                return {
                    position: slot.position,
                    player_name: slot.player_name || entry.player_name || 'Player',
                    // The money a deal saved to play for goes with 1st place.
                    amount: dealTable
                        ? (recordedDealAmount(dealTable, slot) ?? (Number(entry.payout_amount) || 0))
                            + (slot.position === 1 ? Number(payoutData?.saved_for_first) || 0 : 0)
                        : (Number(slot.amount) || 0),
                    entry_id: slot.entry_id || null,
                    player_id: slot.player_id || null,
                    rebuys: entry.rebuy_count || 0,
                    addon: !!entry.addon_taken,
                    invested: entryTotalInvested(tournament, entry),
                    eliminated_at: null,
                    knockouts: Number(entry.bounties_collected) || 0,
                    bounty_winnings: Number(entry.bounty_winnings ?? entry.metadata?.bounty_winnings) || 0,
                    is_seat: wonSeatAt(slot.position, entry),
                    projected: true,
                    paid: false,
                    paid_at: null,
                    payout_status: 'unpaid'
                };
            });

        return [...finished, ...projected].sort((a, b) => a.position - b.position);
    }, [liveEntries, payoutData, dealTable, wonSeatAt, tournament]);

    const w2gRows = useMemo(() => standings
        .map(r => ({ row: r, assessment: assessW2G({ grossPayout: r.amount, totalInvested: r.invested }) }))
        .filter(x => x.assessment.reportable)
        .sort((a, b) => b.assessment.net - a.assessment.net)
        .map(({ row, assessment }) => ({
            key: row.entry_id || `${row.position}-${row.player_name}`,
            position: row.position,
            player_name: row.player_name,
            projected: row.projected,
            gross: assessment.gross,
            buy_in: assessment.buy_in,
            net: assessment.net
        })), [standings]);

    const isMystery = (tournament?.tournament_type || payoutData?.tournament_type) === 'mystery_bounty';
    const mysteryRows = useMemo(() => isMystery ? mysteryPayouts(liveEntries) : [], [isMystery, liveEntries]);
    const bountyStandings = useMemo(() => {
        if (isMystery) return [];
        if (!(Number(payoutData?.bounty_pool) > 0)) return [];
        return liveEntries
            .map(e => ({
                entry_id: e.id,
                player_name: entryPlayerName(e),
                knockouts: Number(e.bounties_collected) || 0,
                winnings: Number(e.bounty_winnings ?? e.metadata?.bounty_winnings) || 0
            }))
            .filter(r => r.knockouts > 0 || r.winnings > 0)
            .sort((a, b) => b.winnings - a.winnings || b.knockouts - a.knockouts);
    }, [isMystery, liveEntries, payoutData]);

    const totalBountyWinnings = isMystery
        ? mysteryRows.reduce((s, r) => s + r.bounty_winnings, 0)
        : bountyStandings.reduce((s, r) => s + r.winnings, 0);
    const mysteryTotal = mysteryRows.reduce((sum, r) => sum + Math.round(r.total_payout * 100), 0) / 100;
    const mysteryMoney = amount => formatTournamentCurrency(amount, tournament?.settings?.currency, {
        decimals: Number.isInteger(amount) ? 0 : 2
    });
    const winner = tournament?.status === 'completed'
        ? standings.find(r => Number(r.position) === 1 && !r.projected) || null
        : null;
    const totalPaid = standings.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const isCompleted = tournament?.status === 'completed';
    const hasProjected = standings.some(r => r.projected);

    const cageRows = useMemo(
        () => standings.filter(r => Number(r.amount) > 0),
        [standings]
    );

    // Scan Finisher Member Card QR -> Immediately Open Their Cage Payout Sheet
    useEffect(() => {
        if (!tournamentId) return undefined;
        const onHardwareScan = async (event) => {
            if (event?.defaultPrevented) return;
            const parsed = event?.detail;
            if (parsed?.kind === 'payout_lookup') {
                event.preventDefault();
                const ref = readPayoutCode(parsed.raw || parsed.code);
                const match = ref && ref.tournamentId === tournamentId && (cageRows || []).find(row =>
                    String(row.entry_id) === ref.entryId && !row.projected && Number(row.amount) > 0);
                if (!match || document.querySelector('[data-satin-dialog], [aria-modal="true"], dialog[open]')) {
                    playScanTone('alert');
                    setToast({ type: 'error', text: match ? 'Close The Open Sheet First' : 'No Recorded Payout Matches This Receipt In This Tournament' });
                    return;
                }
                setFocusedEntryTrigger({ id: ref.entryId, nonce: Date.now(), ticket: true });
                return;
            }
            if (!isMemberCardScan(parsed)) return;
            const code = parsed.code || parsed.raw;
            const vid = tournament?.venue_id || getVenueId();
            if (!code || !vid) return;
            event.preventDefault();
            try {
                const res = await commanderFetch('/api/commander/members/scan', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
                });
                const json = await readJson(res);
                const member = apiData(json).member;
                if (!res.ok || !json?.success || !member?.id) {
                    playScanTone('error');
                    setToast({ type: 'error', text: extractError(json, 'Member Card Not Recognized') });
                    return;
                }
                const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
                const normName = fullName.toLowerCase();
                const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
                const matched = cageRows.find((r) => (
                    (r.player_id && targetIds.has(String(r.player_id))) ||
                    (normName && String(r.player_name || '').trim().toLowerCase() === normName)
                ));
                if (!matched?.entry_id) {
                    playScanTone('alert');
                    setToast({ type: 'error', text: `${fullName} Does Not Have A Payable Finish In This Event` });
                    return;
                }
                if (matched.projected) {
                    playScanTone('alert');
                    setToast({ type: 'error', text: `${fullName}'s Payout Is Still Provisional - Finalize Standings First` });
                    return;
                }
                playScanTone('success');
                setFocusedEntryTrigger({ id: matched.entry_id, nonce: Date.now() });
                recordScanTelemetry({
                    venueId: vid,
                    eventType: 'payout_qr_scan',
                    message: `Results Payout QR Focus: ${fullName} (${ordinal(matched.position)} · ${formatMoney(matched.amount)})`,
                    memberId: member.id,
                    metadata: { tournament_id: tournamentId, entry_id: matched.entry_id },
                });
                setToast({
                    type: 'success',
                    text: `Opened Payout Sheet For ${fullName} (${ordinal(matched.position)} · ${formatMoney(matched.amount)})`,
                });
            } catch {
                playScanTone('error');
                setToast({ type: 'error', text: 'Could Not Verify Finisher Card' });
            }
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [tournamentId, tournament?.venue_id, cageRows]);

    // ── Finalize ──────────────────────────────────────────────────────────
    const finalize = async () => {
        if (!tournamentId) return;
        const payouts = standings
            .filter(r => r.entry_id || r.player_id)
            .map(r => ({
                entry_id: r.entry_id || undefined,
                player_id: r.player_id || undefined,
                position: r.position,
                amount: Number(r.amount) || 0
            }));

        if (payouts.length === 0) {
            setToast({ type: 'error', text: 'No Finishing Order To Record Yet.' });
            setConfirmFinalize(false);
            return;
        }

        setBusy(true);
        try {
            const payoutRes = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ payouts, deal_only: false })
            });
            const payoutJson = await readJson(payoutRes);
            if (!payoutRes.ok || !payoutJson?.success) {
                setToast({ type: 'error', text: extractError(payoutJson, 'Failed To Record The Finishing Order.') });
                return;
            }

            if (tournament?.status === 'completed') {
                setToast({ type: 'success', text: 'Final Results Updated.' });
            } else {
                const clockRes = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'end' })
                });
                const clockJson = await readJson(clockRes);

                if (!clockRes.ok || !clockJson?.success) {
                    setToast({
                        type: 'error',
                        text: `Results Saved, But The Clock Did Not End: ${extractError(clockJson, 'Unknown Error')}`
                    });
                } else {
                    setToast({ type: 'success', text: 'Tournament Finalized. Results Recorded And Clock Ended.' });
                }
            }

            broadcastChange('tournaments');
            await fetchAll();
        } catch (err) {
            console.warn('Finalize error:', err);
            setToast({ type: 'error', text: 'Finalize Failed. Check The Connection And Try Again.' });
        } finally {
            setBusy(false);
            setConfirmFinalize(false);
        }
    };

    const publishToClubPage = async (update) => {
        if (!mayReport || !tournament?.id || tournament.id !== tournamentId || publishing) return false;
        setPublishing(true);
        try {
            const enabling = tournament.broadcast_to_smarter === false;
            const url = enabling
                ? '/api/commander/tournaments/' + tournamentId
                : '/api/commander/sync-tournament-to-club';
            const res = await commanderFetch(url, {
                method: enabling ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(enabling
                    ? { venue_id: tournament.venue_id, broadcast_to_smarter: true }
                    : {
                        venue_id: tournament.venue_id, tournament: { id: tournamentId },
                        mode: update ? 'update' : 'results', ...update,
                    }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json) || !json?.success) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Publish Results To Club Page.') });
                return false;
            }
            if (enabling) {
                if (apiData(json).tournament?.broadcast_to_smarter !== true) throw Error('Public Coverage Not Confirmed');
                await fetchAll();
                setToast({ type: 'success', text: 'Public Coverage Enabled' });
                return true;
            }
            if (json.synced !== true) {
                const reason = json.reason || 'No Club Page Is Linked To This Venue Yet.';
                setToast({ type: 'error', text: json.update_id ? 'Saved On The Public Tournament Page. ' + reason : reason });
                return false;
            }
            setToast({ type: 'success', text: update ? 'Tournament Update Published' : 'Official Results Published To Your Club Page.' });
            return true;
        } catch (err) {
            console.warn('Publish to club error:', err);
            setToast({ type: 'error', text: 'Publication Not Confirmed. Retry The Same Update.' });
            return false;
        } finally {
            setPublishing(false);
        }
    };

    // ── Print ─────────────────────────────────────────────────────────────
    const printResults = async () => {
        if (!tournamentId) return;
        if (standings.length === 0) {
            setToast({ type: 'error', text: 'Nothing To Print Until A Finishing Order Exists.' });
            return;
        }

        let staff = {};
        try { staff = getStaffData() || {}; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
        let venue = {};
        try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; }
        catch (e) { console.warn('[App] Handled exception:', e?.message || e); }

        const receipt = {
            receipt_kind: 'tournament_results',
            venue_name: staff.venue_name || venue.name || '',
            venue_city: staff.venue_city || venue.city || '',
            venue_state: staff.venue_state || venue.state || '',
            tournament_name: tournament?.name || 'Tournament',
            started_at: tournament?.actual_start || tournament?.scheduled_start || null,
            ended_at: tournament?.ended_at || null,
            total_entries: payoutData?.total_entries ?? liveEntries.length,
            total_rebuys: payoutData?.total_rebuys ?? 0,
            total_addons: payoutData?.total_addons ?? 0,
            prize_pool: payoutData?.prize_pool ?? 0,
            total_paid: totalPaid,
            overlay: payoutData?.overlay ?? 0,
            timestamp: new Date().toISOString(),
            is_satellite: isSatellite,
            seat_value: seatValue,
            seats_awarded: Number(payoutData?.seats_awarded) || 0,
            bounty_pool: Number(payoutData?.bounty_pool) || 0,
            total_bounty_winnings: totalBountyWinnings,
            results: standings
                .filter(r => Number(r.amount) > 0 || r.position <= 9)
                .map(r => ({
                    position: r.position,
                    player_name: r.player_name,
                    amount: Number(r.amount) || 0,
                    is_seat: !!r.is_seat,
                    bounty_winnings: Number(r.bounty_winnings) || 0
                }))
        };

        setBusy(true);
        try {
            const brand = await readActiveReceiptVenueBrand(tournament?.venue_id ?? staff.venue_id);
            receipt.venue_name = brand.venueName || receipt.venue_name;
            receipt.venue_logo_url = brand.venueLogoUrl;
            const title = `Final Results, ${tournament?.name || 'Tournament'}`;
            const html = buildResultsHtml([receipt], { title });
            const thermalReceipts = buildThermalReceiptsForJob({ job_type: 'payout', payload: { receipts: [receipt] } });
            const localRes = await autoPrintReceipt({ html, thermalReceipts, title });
            if (localRes.printed) {
                setToast({ type: 'success', text: 'Results Sheet Auto-Printed.' });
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
                    source: 'td_results'
                })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Queue The Results Sheet.') });
                return;
            }
            setToast({ type: 'success', text: 'Results Sheet Queued At The Print Station.' });
        } catch (err) {
            console.warn('Print results error:', err);
            setToast({ type: 'error', text: 'Failed To Queue The Results Sheet.' });
        } finally {
            setBusy(false);
        }
    };

    const downloadDirectorsCloseoutPacket = async () => {
        if (!tournamentId || downloadingCloseout) return;
        setDownloadingCloseout(true);
        try {
            const triggerDownload = (content, mime, filename) => {
                const blob = new Blob([content], { type: mime });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1200);
            };

            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/closeout-pack`);
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setToast({
                    type: 'error',
                    text: extractError(json, `Failed To Build Director's Closeout Packet (${res.status}).`),
                });
                return;
            }
            const packet = apiData(json);
            const safeId = String(tournamentId).replace(/[^a-zA-Z0-9_-]/g, '');
            triggerDownload(
                JSON.stringify(packet, null, 2),
                'application/json;charset=utf-8;',
                `directors_closeout_packet_${safeId}.json`
            );

            const embeddedCsv = packet?.hendon_mob_csv || packet?.hendonMobCsv || packet?.csv || null;
            if (typeof embeddedCsv === 'string' && embeddedCsv.trim().length > 0) {
                setTimeout(() => {
                    triggerDownload(
                        `\uFEFF${embeddedCsv}`,
                        'text/csv;charset=utf-8;',
                        `hendon_mob_${safeId}.csv`
                    );
                }, 250);
            } else {
                const hmRes = await commanderFetch(
                    `/api/commander/exports/hendon-mob?tournament_id=${encodeURIComponent(tournamentId)}`
                ).catch(() => null);
                if (hmRes && hmRes.ok) {
                    const hmCsv = await hmRes.text();
                    setTimeout(() => {
                        triggerDownload(
                            `\uFEFF${hmCsv}`,
                            'text/csv;charset=utf-8;',
                            `hendon_mob_${safeId}.csv`
                        );
                    }, 250);
                }
            }
            updateCloseoutCheck('hendonMob', true);
            setToast({ type: 'success', text: "Director's Closeout Packet (JSON + Hendon Mob CSV) Downloaded." });
        } catch (err) {
            console.warn('Closeout packet error:', err);
            setToast({ type: 'error', text: "Could Not Download Director's Closeout Packet." });
        } finally {
            setDownloadingCloseout(false);
        }
    };

    const exportHendonMobCSV = async () => {
        if (!tournamentId) return;
        setExportOpen(false);
        setBusy(true);
        try {
            const res = await commanderFetch(
                `/api/commander/exports/hendon-mob?tournament_id=${encodeURIComponent(tournamentId)}`
            );
            if (!res.ok) {
                const json = await readJson(res);
                setToast({ type: 'error', text: extractError(json, 'Failed To Export Hendon Mob CSV.') });
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `hendon_mob_${tournamentId}.csv`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
            updateCloseoutCheck('hendonMob', true);
            setToast({ type: 'success', text: 'Hendon Mob CSV Downloaded.' });
        } catch (err) {
            console.warn('Hendon Mob export error:', err);
            setToast({ type: 'error', text: 'Failed To Export Hendon Mob CSV.' });
        } finally {
            setBusy(false);
        }
    };

    const exportGpiOrCardPlayerCsv = async (format = 'gpi_csv') => {
        if (!tournamentId) return;
        const isCardPlayer = format === 'cardplayer_csv';
        const label = isCardPlayer ? 'CardPlayer POY CSV' : 'GPI CSV';
        setExportOpen(false);
        setBusy(true);
        try {
            const res = await commanderFetch(
                `/api/commander/exports/gpi-poy?tournament_id=${encodeURIComponent(tournamentId)}&format=${encodeURIComponent(format)}`
            );
            if (!res.ok) {
                const json = await readJson(res);
                setToast({ type: 'error', text: extractError(json, `Failed To Export ${label}.`) });
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = isCardPlayer ? `cardplayer_poy_${tournamentId}.csv` : `gpi_${tournamentId}.csv`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
            setToast({ type: 'success', text: `${label} Downloaded.` });
        } catch (err) {
            console.warn('GPI/CardPlayer export error:', err);
            setToast({ type: 'error', text: `Failed To Export ${label}.` });
        } finally {
            setBusy(false);
        }
    };

    const downloadPacket = async (format, filename) => {
        if (!tournamentId) return;
        setExportOpen(false);
        setBusy(true);
        try {
            const res = await commanderFetch(
                `/api/commander/tournaments/${tournamentId}/export?format=${encodeURIComponent(format)}`
            );
            if (!res.ok) {
                const json = await readJson(res);
                setToast({ type: 'error', text: extractError(json, 'Failed To Build The Export.') });
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            setToast({ type: 'success', text: 'Export Downloaded.' });
        } catch (err) {
            console.warn('Export error:', err);
            setToast({ type: 'error', text: 'Failed To Build The Export.' });
        } finally {
            setBusy(false);
        }
    };

    const exportCSV = () => {
        setExportOpen(false);
        if (standings.length === 0) return;
        const header = ['Position', 'Player', 'Payout', 'Prize Type', 'Knockouts', 'Bounty Winnings', 'Rebuys', 'Add-On', 'Total Invested', 'Eliminated At', 'Provisional'].map(csvCell).join(',') + '\n';
        const rows = standings.map(r => [
            r.position,
            r.player_name,
            Number(r.amount) || 0,
            Number(r.amount) > 0 ? (r.is_seat ? 'Seat' : 'Cash') : '',
            r.knockouts || 0,
            Number(r.bounty_winnings) || 0,
            r.rebuys,
            r.addon ? 'Yes' : 'No',
            r.invested,
            r.eliminated_at || '',
            r.projected ? 'Yes' : 'No'
        ].map(csvCell).join(','));

        const totals = mysteryRows.length ? [
            ['Player', 'Entries', 'Table Bounties', 'Finish Prize', 'Total Payout'],
            ...mysteryRows.map(r => [r.player_name, r.entries, r.bounty_winnings, r.finish_prize, r.total_payout])
        ].map(row => row.map(csvCell).join(',')).join('\n') : '';
        const csv = header + rows.join('\n') + '\n' + (totals ? '\n' + totals + '\n' : '');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tournament_results_${tournamentId}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const exportAccountingGlCsv = () => {
        setExportOpen(false);
        const recPayload = {
            prize_pool_collected: reconciliation?.expected_in?.prize_pool ?? payoutData?.collected_pool ?? payoutData?.prize_pool ?? tournament?.prize_pool ?? 0,
            house_fees_collected: reconciliation?.expected_in?.house_fees ?? payoutData?.house_fees ?? 0,
            staff_fees_collected: reconciliation?.expected_in?.staff_fees ?? reconciliation?.expected_in?.dealer_bonus ?? 0,
            overlay_amount: reconciliation?.overlay ?? payoutData?.overlay ?? 0,
        };
        const journal = buildAccountingGlJournalCsv(tournament || { id: tournamentId }, recPayload);
        const blob = new Blob([journal.csv + '\n'], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `gl_journal_quickbooks_xero_${tournamentId}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        setToast({
            type: 'success',
            text: `GL Accounting Journal CSV Downloaded (${journal.rowCount} Lines · ${journal.balanced ? 'Balanced' : 'Check Variance'}).`,
        });
    };

    const downloadWinnerSocialCard = () => {
        if (!winner) return;
        setExportOpen(false);
        const escXml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const venueBrand = (() => {
            try { return readActiveReceiptVenueBrand()?.name || getStaffData()?.venue_name || 'Club Commander'; } catch { return 'Club Commander'; }
        })();
        const eventTitle = tournament?.name || 'Championship Event';
        const championName = winner?.player_name || 'Tournament Champion';
        const championPrize = formatMoney(winner.amount || 0);
        const totalEntriesNum = Number(payoutData?.total_entries ?? liveEntries.length) || 0;
        const totalPoolStr = formatMoney(payoutData?.prize_pool ?? tournament?.prize_pool ?? 0);
        const dateLabel = new Date(tournament?.completed_at || tournament?.scheduled_start || Date.now()).toLocaleDateString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric',
        });

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
  <rect width="1200" height="675" fill="#0A1829"/>
  <rect x="32" y="32" width="1136" height="611" rx="28" fill="#0D192E" stroke="#1E3A5F" stroke-width="4"/>
  <rect x="32" y="32" width="1136" height="108" rx="28" fill="#132240"/>
  <text x="80" y="96" font-family="Inter, -apple-system, sans-serif" font-size="28" font-weight="800" fill="#F2F7FF" letter-spacing="3">${escXml(venueBrand.toUpperCase())}</text>
  <text x="1120" y="96" text-anchor="end" font-family="Inter, -apple-system, sans-serif" font-size="22" font-weight="600" fill="#A9BDD1">${escXml(dateLabel)}</text>
  <text x="600" y="210" text-anchor="middle" font-family="Inter, -apple-system, sans-serif" font-size="24" font-weight="700" fill="#A9BDD1" letter-spacing="4">OFFICIAL TOURNAMENT CHAMPION</text>
  <text x="600" y="295" text-anchor="middle" font-family="Inter, -apple-system, sans-serif" font-size="64" font-weight="900" fill="#F2F7FF">${escXml(championName)}</text>
  <rect x="400" y="330" width="400" height="72" rx="16" fill="#1054AE"/>
  <text x="600" y="378" text-anchor="middle" font-family="Inter, -apple-system, sans-serif" font-size="38" font-weight="800" fill="#F2F7FF">${escXml(championPrize)}</text>
  <text x="600" y="458" text-anchor="middle" font-family="Inter, -apple-system, sans-serif" font-size="30" font-weight="700" fill="#F2F7FF">${escXml(eventTitle)}</text>
  <g transform="translate(180, 505)">
    <rect x="0" y="0" width="260" height="92" rx="14" fill="#132240" stroke="#1E3A5F" stroke-width="2"/>
    <text x="130" y="34" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="700" fill="#A9BDD1">ENTRIES</text>
    <text x="130" y="72" text-anchor="middle" font-family="Inter, sans-serif" font-size="30" font-weight="800" fill="#F2F7FF">${escXml(formatCount(totalEntriesNum))}</text>
    <rect x="290" y="0" width="260" height="92" rx="14" fill="#132240" stroke="#1E3A5F" stroke-width="2"/>
    <text x="420" y="34" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="700" fill="#A9BDD1">PRIZE POOL</text>
    <text x="420" y="72" text-anchor="middle" font-family="Inter, sans-serif" font-size="30" font-weight="800" fill="#F2F7FF">${escXml(totalPoolStr)}</text>
    <rect x="580" y="0" width="260" height="92" rx="14" fill="#132240" stroke="#1E3A5F" stroke-width="2"/>
    <text x="710" y="34" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="700" fill="#A9BDD1">POWERED BY</text>
    <text x="710" y="72" text-anchor="middle" font-family="Inter, sans-serif" font-size="22" font-weight="800" fill="#F2F7FF">SMARTER.POKER</text>
  </g>
</svg>`;
        const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `winner_card_${tournamentId}.svg`;
        a.click();
        URL.revokeObjectURL(url);
        setToast({ type: 'success', text: 'Branded Winner Social Card Downloaded.' });
    };

    const navigateTo = (path) => router.push(`/commander/td/${tournamentId}${path}`);
    const backHref = tournamentId ? `/commander/td/${tournamentId}` : '/commander/tournaments';

    const allRanked = playersRemaining <= 1 && !hasProjected && standings.length > 0;
    const drawerBalanced = reconciliation?.balanced === true;

    const closeoutStatus = useMemo(() => {
        const paidCageCount = cageRows.filter(r => r.paid).length;
        const autoEntriesOk = drawerBalanced;
        const autoPayoutsOk = cageRows.length > 0 && paidCageCount === cageRows.length;

        const startingChips = Number(tournament?.starting_chips) || 0;
        const rebuyChips = Number(tournament?.rebuy_chips) || startingChips;
        const addonChips = Number(tournament?.addon_chips) || startingChips;
        const totalEntriesCount = Number(payoutData?.total_entries ?? liveEntries.length) || 0;
        const totalRebuysCount = Number(payoutData?.total_rebuys) || liveEntries.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0);
        const totalAddonsCount = Number(payoutData?.total_addons) || liveEntries.filter(e => e.addon_taken).length;
        const expectedChips = startingChips > 0
            ? (totalEntriesCount * startingChips) + (totalRebuysCount * rebuyChips) + (totalAddonsCount * addonChips)
            : null;
        const activeChipSum = liveEntries
            .filter(e => ACTIVE_STATUSES.includes(e.status))
            .reduce((s, e) => s + (Number(e.current_chips) || 0), 0);
        const autoChipsOk = expectedChips !== null && expectedChips > 0 && activeChipSum === expectedChips;

        const entriesOk = autoEntriesOk || Boolean(closeoutChecks.entries);
        const payoutsOk = autoPayoutsOk || Boolean(closeoutChecks.payouts);
        const chipsOk = autoChipsOk || Boolean(closeoutChecks.chips);
        const hendonMobOk = Boolean(closeoutChecks.hendonMob);
        const completedCount = [entriesOk, payoutsOk, chipsOk, hendonMobOk].filter(Boolean).length;

        return {
            entriesOk,
            payoutsOk,
            chipsOk,
            hendonMobOk,
            paidCageCount,
            expectedChips,
            activeChipSum,
            completedCount
        };
    }, [cageRows, drawerBalanced, tournament, payoutData, liveEntries, closeoutChecks]);

    if (loading || !router.isReady) {
        return (
            <CommanderLayout title="Final Results" backHref={backHref}>
                <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
                    <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
            </CommanderLayout>
        );
    }

    if (loadError) {
        return (
            <CommanderLayout title="Final Results" backHref={backHref}>
                <div className="min-h-screen bg-[#040D18] p-4">
                    <LoadError
                        message={loadError}
                        onRetry={() => { setLoading(true); fetchAll(); }}
                    >
                        <SatinButton variant="secondary"
                            onClick={() => returnToPreviousPage(router, `/commander/td/${tournamentId}`)}
                            className="min-h-[44px] px-6 py-3 text-[#F2F7FF] rounded-lg text-base font-medium"
                        >
                            Back
                        </SatinButton>
                    </LoadError>
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title="Final Results" backHref={backHref}>
            <SEOHead title="TD Final Results" noindex={true} />
            <InlineStyle css={PRINT_CSS} />
            <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans pb-24 print-root">

                {/* Header */}
                <PageBar
                    title="Final Results"
                    summary="The Finishing Order And Prizes For This Tournament. Review The Pre-Close Checklist, Export For Hendon Mob Or CSV, Print Official Results, And Finalize To Award Season Leaderboard Points."
                    status={tournament?.name || 'Tournament'}
                    className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5 no-print"
                    innerClassName="max-w-2xl mx-auto"
                    sticky
                >
                    <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                        <SatinButton variant="secondary" onClick={() => window.print()} disabled={standings.length === 0}
                            className="h-11 px-3 rounded-xl text-[#F2F7FF] text-sm font-medium flex items-center gap-1.5 active:scale-95 disabled:opacity-50"
                            title="Print Final Results Sheet">
                            <Printer className="w-4 h-4" /> Print
                        </SatinButton>
                        <SatinButton variant="primary" onClick={() => setExportOpen(true)} disabled={busy}
                            className="h-11 px-3 rounded-xl text-white text-sm font-medium flex items-center gap-1.5 active:scale-95 disabled:opacity-50">
                            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Export
                        </SatinButton>
                    </div>
                </PageBar>

                <div className="max-w-2xl mx-auto px-4 py-4 space-y-4">

                    {mayReport && tournament?.id === tournamentId && tournament?.id && tournament.status !== 'cancelled' &&
                        tournament.settings?.test_batch == null && !tournament.settings?.is_test_data && (
                            <CoverageEditor key={tournament.id} tournament={tournament} busy={publishing} publish={publishToClubPage} />
                        )}

                    {tournament && (
                        <TdLeagueContextStrip
                            tournament={tournament}
                            mode="results"
                            fieldSize={liveEntries.length}
                            payingPlaces={asArray(payoutData?.calculated_payouts).length || 3}
                            playersRemaining={playersRemaining}
                            standings={standings}
                        />
                    )}

                    {/* Champion */}
                    <div className="bg-gradient-to-br from-[#0A1829] to-[#132A42] border border-[#5A7590] rounded-xl p-5 text-center">
                        <Trophy className="w-8 h-8 text-[#F2F7FF] mx-auto mb-2" />
                        <p className="text-xs uppercase tracking-wider text-[#BDD0E2]">
                            Champion
                        </p>
                        <p className="text-2xl font-bold text-white mt-1 break-words">
                            {winner ? winner.player_name : 'Not Decided Yet'}
                        </p>
                        {winner && Number(winner.amount) > 0 && (
                            winner.is_seat ? (
                                <p className="text-lg font-bold text-[#F2F7FF] mt-1 flex items-center justify-center gap-2">
                                    <Ticket className="w-5 h-5" /> Seat, {formatMoney(winner.amount)} Value
                                </p>
                            ) : (
                                <p className="text-lg font-bold text-[#F2F7FF] mt-1">{formatMoney(winner.amount)}</p>
                            )
                        )}
                        {winner?.projected && (
                            <p className="text-xs text-[#F2F7FF] mt-2">
                                Provisional. Finalize To Lock This In.
                            </p>
                        )}
                    </div>

                    {/* Quick Director Closeout Packet + Hendon Mob + CSV Export & Publish Bar (P1-23) */}
                    <div className="grid grid-cols-2 gap-2 no-print">
                        <SatinButton variant="primary"
                            type="button"
                            onClick={downloadDirectorsCloseoutPacket}
                            disabled={downloadingCloseout || busy}
                            className="col-span-2 min-h-[46px] px-4 rounded-xl border border-[#1054AE] text-white text-xs font-bold flex items-center justify-center gap-2 active:scale-[0.99] disabled:opacity-50"
                        >
                            {downloadingCloseout
                                ? <Loader2 className="w-4 h-4 animate-spin" />
                                : <FileJson className="w-4 h-4 text-[#F2F7FF]" />}
                            {downloadingCloseout ? "Building Director's Closeout Packet…" : "1-Click Director's Closeout Packet (JSON + Hendon Mob CSV)"}
                        </SatinButton>
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={exportHendonMobCSV}
                            disabled={busy}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <Scale className="w-4 h-4 text-[#F2F7FF]" /> Export Hendon Mob CSV
                        </SatinButton>
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={() => exportGpiOrCardPlayerCsv('gpi_csv')}
                            disabled={busy}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <Download className="w-4 h-4 text-[#F2F7FF]" /> Export GPI CSV
                        </SatinButton>
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={() => exportGpiOrCardPlayerCsv('cardplayer_csv')}
                            disabled={busy}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <Download className="w-4 h-4 text-[#F2F7FF]" /> Export CardPlayer POY CSV
                        </SatinButton>
                        <SatinButton variant="secondary"
                            onClick={() => downloadPacket('csv', `results_${tournamentId}.csv`)}
                            disabled={busy}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <FileSpreadsheet className="w-4 h-4 text-[#F2F7FF]" /> Official Results CSV
                        </SatinButton>
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={exportAccountingGlCsv}
                            disabled={busy}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <DollarSign className="w-4 h-4 text-[#F2F7FF]" /> QuickBooks / Xero GL CSV
                        </SatinButton>
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={downloadWinnerSocialCard}
                            disabled={busy || !winner}
                            className="min-h-[44px] px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42] disabled:opacity-50"
                        >
                            <Share2 className="w-4 h-4 text-[#F2F7FF]" /> Branded Winner Social Card
                        </SatinButton>
                        {mayReport && isCompleted && tournament?.broadcast_to_smarter !== false && <SatinButton variant="primary"
                            onClick={() => publishToClubPage()}
                            disabled={publishing || !tournament}
                            className="col-span-2 min-h-[44px] px-4 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#0C55C0]/30 disabled:opacity-50"
                        >
                            {publishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
                            {publishing ? 'Publishing Results...' : 'Publish Official Results To Club Page'}
                        </SatinButton>}
                    </div>

                    {/* Money summary */}
                    <div className="grid grid-cols-2 gap-3">
                        <SummaryCard label="Prize Pool" value={formatMoney(payoutData?.prize_pool)} color="#F2F7FF" />
                        <SummaryCard label="Total Awarded" value={isMystery
                            ? mysteryMoney(mysteryTotal)
                            : formatMoney(totalPaid)} color="#F2F7FF" />
                        <SummaryCard label="Collected" value={formatMoney(payoutData?.collected_pool)} />
                        <SummaryCard
                            label="Overlay"
                            value={formatMoney(payoutData?.overlay)}
                            color={Number(payoutData?.overlay) > 0 ? '#EF4444' : '#BDD0E2'}
                        />
                        <SummaryCard label="Entries" value={formatCount(payoutData?.total_entries ?? liveEntries.length)} />
                        <SummaryCard label="House Fees" value={formatMoney(payoutData?.house_fees)} color="#F2F7FF" />
                        <SummaryCard label="Rebuys" value={formatCount(payoutData?.total_rebuys)} />
                        <SummaryCard label="Add-Ons" value={formatCount(payoutData?.total_addons)} />
                        {isSatellite && (
                            <>
                                <SummaryCard label="Seats Awarded" value={formatCount(payoutData?.seats_awarded)} color="#F2F7FF" />
                                <SummaryCard label="Seat Value" value={formatMoney(seatValue)} color="#F2F7FF" />
                            </>
                        )}
                        {Number(payoutData?.bounty_pool) > 0 && (
                            <>
                                <SummaryCard label="Bounty Pool" value={formatMoney(payoutData?.bounty_pool)} color="#F2F7FF" />
                                <SummaryCard label="Bounties Paid" value={isMystery ? mysteryMoney(totalBountyWinnings) : formatMoney(totalBountyWinnings)} color="#F2F7FF" />
                            </>
                        )}
                    </div>

                    {/* W-2G */}
                    {w2gRows.length > 0 && (
                        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 overflow-hidden">
                            <div className="px-4 py-2 border-b border-[#EF4444]/30 flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                                    <h3 className="text-xs font-bold text-[#EF4444] uppercase tracking-wider">
                                        W-2G Required ({w2gRows.length})
                                    </h3>
                                </div>
                                <SatinButton variant="danger"
                                    onClick={() => router.push('/commander/reports/tax-compliance')}
                                    className="no-print min-h-[44px] sm:min-h-[34px] px-2.5 rounded-lg text-white text-xs font-bold flex items-center gap-1"
                                >
                                    <ExternalLink className="w-3.5 h-3.5" /> Open W-2G Forms
                                </SatinButton>
                            </div>
                            <div className="divide-y divide-[#EF4444]/20">
                                {w2gRows.map(x => (
                                    <div key={x.key} className="px-4 py-3 flex items-center gap-3">
                                        <span className="w-10 text-xs font-bold text-[#BDD0E2] flex-shrink-0">
                                            {ordinal(x.position)}
                                        </span>
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm text-[#F2F7FF] truncate">{x.player_name}</p>
                                            <p className="text-xs text-[#BDD0E2]">
                                                Gross {formatMoney(x.gross)}, Buy-In {formatMoney(x.buy_in)}
                                                {x.projected ? ', Provisional' : ''}
                                            </p>
                                        </div>
                                        <span className="text-sm font-bold text-[#EF4444] flex-shrink-0">
                                            Net {formatMoney(x.net)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                            <p className="px-4 py-2.5 text-xs text-[#F2F7FF] border-t border-[#EF4444]/20">
                                Reportable Amount Is Net Of That Entry Buy-In, Over {formatMoney(W2G_NET_THRESHOLD)}.
                                Collect The Taxpayer Identification Number At The Window.
                            </p>
                        </div>
                    )}

                    {/* Cage payouts */}
                    <div className="no-print">
                        <CagePayoutsCard
                            tournamentId={tournamentId}
                            rows={cageRows}
                            focusedEntryTrigger={focusedEntryTrigger}
                            setToast={setToast}
                            onRefresh={async () => { broadcastChange('tournaments'); await fetchAll(); }}
                        />
                    </div>

                    {/* Bounty winnings */}
                    {isMystery && <MysteryPayoutTotals rows={mysteryRows} currency={tournament?.settings?.currency} />}
                    {bountyStandings.length > 0 && (
                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                            <div className="px-4 py-2 border-b border-[#445E77] flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <Coins className="w-4 h-4 text-[#F2F7FF]" />
                                    <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Bounty Winnings</h3>
                                </div>
                                <span className="text-xs text-[#BDD0E2]">
                                    {formatMoney(totalBountyWinnings)} Paid On Knockouts
                                </span>
                            </div>
                            <div className="divide-y divide-[#445E77]">
                                {bountyStandings.map(r => (
                                    <div key={r.entry_id} className="px-4 py-3 flex items-center gap-3">
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm text-[#F2F7FF] truncate">{r.player_name}</p>
                                            <p className="text-xs text-[#BDD0E2]">
                                                {formatCount(r.knockouts)} Knockout{r.knockouts === 1 ? '' : 's'}
                                            </p>
                                        </div>
                                        <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                            {formatMoney(r.winnings)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Timing */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-2">
                        <div className="flex items-center gap-2 mb-1">
                            <Clock className="w-4 h-4 text-[#BDD0E2]" />
                            <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Event Timing</h3>
                        </div>
                        <InfoRow label="Started" value={formatDateTime(tournament?.actual_start || tournament?.scheduled_start)} />
                        <InfoRow label="Ended" value={formatDateTime(tournament?.ended_at)} />
                        <InfoRow
                            label="Duration"
                            value={formatDuration(
                                tournament?.actual_start || tournament?.scheduled_start,
                                tournament?.ended_at,
                                clientNow
                            )}
                        />
                        <InfoRow label="Players Remaining" value={formatCount(playersRemaining)} />
                    </div>

                    {/* Finishing order */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                        <div className="px-4 py-2 border-b border-[#445E77] flex items-center justify-between">
                            <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Finishing Order</h3>
                            <span className="text-xs text-[#BDD0E2]">{standings.length} Place{standings.length === 1 ? '' : 's'}</span>
                        </div>
                        <div className="divide-y divide-[#445E77]">
                            {standings.length === 0 ? (
                                <div className="px-4 py-8 text-center text-[#BDD0E2] text-sm">
                                    No Finishing Order Recorded Yet
                                </div>
                            ) : standings.map(r => (
                                <div key={`${r.position}-${r.entry_id || r.player_name}`} className="px-4 py-3 flex items-center gap-3">
                                    <span className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${r.position === 1 ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                                        : r.position <= 3 ? 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                                            : 'bg-[#132A42] text-[#BDD0E2]'
                                        }`}>
                                        {r.position}
                                    </span>
                                    <div className="flex-1 min-w-0">
                                        <p className="text-sm text-[#F2F7FF] truncate">{r.player_name}</p>
                                        <p className="text-xs text-[#BDD0E2]">
                                            {ordinal(r.position)}
                                            {r.rebuys > 0 ? `, ${r.rebuys}R` : ''}
                                            {r.addon ? ', Add-On' : ''}
                                            {r.knockouts > 0 ? `, ${r.knockouts} KO` : ''}
                                            {r.bounty_winnings > 0 ? `, ${formatMoney(r.bounty_winnings)} Bounty` : ''}
                                            {r.is_seat && Number(r.amount) > 0 ? `, Seat Worth ${formatMoney(r.amount)}` : ''}
                                            {r.paid ? ', Paid' : ''}
                                            {r.projected ? ', Provisional' : ''}
                                        </p>
                                    </div>
                                    <span className={`text-sm font-bold flex-shrink-0 ${Number(r.amount) <= 0
                                        ? 'text-[#BDD0E2]'
                                        : r.is_seat ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                                        {Number(r.amount) <= 0 ? '--' : (r.is_seat ? 'Seat' : formatMoney(r.amount))}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Phase 4: Live Media Feed Composer, Winner SVG Card Studio & Satisfaction Pulse Summary */}
                    <div className="no-print">
                        <TdMediaFeedComposerPanel
                            tournamentId={tournamentId}
                            totalEntries={payoutData?.total_entries}
                            tournament={tournament}
                            venueName={tournament?.venue_name || 'Poker Room'}
                            entries={liveEntries}
                            onNotify={setToast}
                        />
                    </div>

                    {/* Wave 4: Post-Event Structure Auto-Tuner Debrief */}
                    <div className="no-print">
                        <Wave4TdOperationsPanels
                            mode="results"
                            tournamentId={tournamentId}
                            tournament={tournament}
                            entries={liveEntries}
                            onToast={setToast}
                        />
                    </div>

                    {/* Wave 5: 1-Click Hendon Mob CSV / GPI JSON Official Results & Winner Media Pack */}
                    <div className="no-print">
                        <Wave5TdOperationsPanels
                            mode="results"
                            payoutData={payoutData}
                            tournamentId={tournamentId}
                            tournament={tournament}
                            entries={liveEntries}
                            venueName={tournament?.venue_name || 'Poker Room'}
                            onToast={setToast}
                        />
                    </div>

                    {/* Wave 6: 1-Click Festival Compliance & CPA Audit Binder */}
                    <div className="no-print">
                        <Wave6TdOperationsPanels
                            mode="results"
                            tournamentId={tournamentId}
                            tournament={tournament}
                            entries={liveEntries}
                            venueName={tournament?.venue_name || 'Poker Room'}
                            onToast={setToast}
                        />
                    </div>

                    {/* Post-Tournament Closeout Checklist */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3 no-print">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <ClipboardCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                <h3 className="text-sm font-bold text-[#F2F7FF]">Post-Tournament Closeout Checklist</h3>
                            </div>
                            <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${closeoutStatus.completedCount === 4
                                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                                    : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'}`}
                            >
                                {closeoutStatus.completedCount} / 4 Complete
                            </span>
                        </div>
                        <div className="space-y-2">
                            <CloseoutChecklistRow
                                checked={closeoutStatus.entriesOk}
                                title="Entries Reconciled"
                                detail={drawerBalanced ? 'Drawer And Entries Balanced' : 'Verify Entries In Cash Drawer'}
                                onToggle={() => updateCloseoutCheck('entries')}
                                actionLabel="Reports"
                                onAction={() => navigateTo('/reports')}
                            />
                            <CloseoutChecklistRow
                                checked={closeoutStatus.payoutsOk}
                                title="Prize Pool Paid"
                                detail={cageRows.length > 0
                                    ? `${closeoutStatus.paidCageCount} Of ${cageRows.length} Paid Places Settled`
                                    : 'Confirm All Cage Payouts Settled'}
                                onToggle={() => updateCloseoutCheck('payouts')}
                                actionLabel="Payouts"
                                onAction={() => navigateTo('/payouts')}
                            />
                            <CloseoutChecklistRow
                                checked={closeoutStatus.chipsOk}
                                title="Chip Count Verified"
                                detail={closeoutStatus.expectedChips !== null
                                    ? (closeoutStatus.activeChipSum === closeoutStatus.expectedChips
                                        ? `Balanced (${closeoutStatus.expectedChips.toLocaleString()} Chips)`
                                        : `Expected ${closeoutStatus.expectedChips.toLocaleString()} Chips`)
                                    : 'Verify Final Chip Inventory'}
                                onToggle={() => updateCloseoutCheck('chips')}
                                actionLabel="Chip Counts"
                                onAction={() => navigateTo('/chips')}
                            />
                            <CloseoutChecklistRow
                                checked={closeoutStatus.hendonMobOk}
                                title="Hendon Mob Exported"
                                detail={closeoutStatus.hendonMobOk ? 'Hendon Mob CSV Exported' : 'Export Official Hendon Mob CSV'}
                                onToggle={() => updateCloseoutCheck('hendonMob')}
                                actionLabel={closeoutStatus.hendonMobOk ? 'Re-Export' : 'Export CSV'}
                                onAction={exportHendonMobCSV}
                            />
                        </div>
                    </div>

                    {/* P1-23: Pre-Close Checklist & Finalize */}
                    {!isCompleted && !isCashier && (
                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3 no-print">
                            <h3 className="text-sm font-bold text-white">Pre-Close Checklist &amp; Finalize</h3>
                            <p className="text-xs text-[#BDD0E2]">
                                Stamps The Finishing Order And Payouts Onto Every Paid Entry, Awards Season
                                Leaderboard Points And Ends The Clock. This Marks The Event Completed.
                            </p>

                            <div className="space-y-2">
                                <ChecklistRow
                                    ok={allRanked}
                                    label={allRanked ? 'All Finishers Ranked' : `${playersRemaining} Player${playersRemaining === 1 ? '' : 's'} Still In Or Provisional`}
                                />
                                <ChecklistRow
                                    ok={w2gRows.length === 0}
                                    label={w2gRows.length === 0
                                        ? 'No W-2G Forms Pending'
                                        : `${w2gRows.length} W-2G Form${w2gRows.length === 1 ? '' : 's'} Required`}
                                    actionLabel={w2gRows.length > 0 ? 'W-2G Forms' : undefined}
                                    onAction={w2gRows.length > 0 ? () => router.push('/commander/reports/tax-compliance') : undefined}
                                />
                                <ChecklistRow
                                    ok={drawerBalanced}
                                    label={reconciliation
                                        ? (drawerBalanced ? 'Cash Drawer Balanced' : `Cash Drawer Variance (${reconciliation.variance?.over_short_label || 'Check'})`)
                                        : 'Cash Drawer Status Unavailable'}
                                    actionLabel={!drawerBalanced ? 'View Drawer' : undefined}
                                    onAction={!drawerBalanced ? () => navigateTo('/reports') : undefined}
                                />
                            </div>

                            {playersRemaining > 1 && (
                                <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30">
                                    <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                                    <p className="text-xs text-[#F2F7FF]">
                                        {playersRemaining} Players Are Still In. Finalizing Now Ends The Event Early
                                        And Locks The Provisional Order Above.
                                    </p>
                                </div>
                            )}

                            {!confirmFinalize ? (
                                <SatinButton variant="primary" onClick={() => setConfirmFinalize(true)} disabled={busy || standings.length === 0}
                                    className="w-full h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50">
                                    <CheckCircle2 className="w-5 h-5" /> Finalize Tournament
                                </SatinButton>
                            ) : (
                                <div className="space-y-2">
                                    <p className="text-xs text-[#F2F7FF]">
                                        {playersRemaining > 1
                                            ? `Confirm Early Finalize With ${playersRemaining} Players Still Seated?`
                                            : 'Confirm Finalize? This Cannot Be Undone From This Screen.'}
                                    </p>
                                    <div className="flex gap-2">
                                        <SatinButton variant="secondary" onClick={() => setConfirmFinalize(false)} disabled={busy}
                                            className="flex-1 h-12 rounded-xl text-[#F2F7FF] text-sm font-bold active:bg-[#1B3753] disabled:opacity-50">
                                            Cancel
                                        </SatinButton>
                                        <SatinButton variant="danger" onClick={finalize} disabled={busy}
                                            className="flex-1 h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50">
                                            {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
                                            Yes, Finalize
                                        </SatinButton>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {isCompleted && (
                        <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30">
                            <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                            <p className="text-sm text-[#F2F7FF] font-medium">This Tournament Is Completed.</p>
                        </div>
                    )}
                </div>

                {/* Export sheet */}
                {exportOpen && (
                    <SatinDialog
                        id="td-results-export-sheet"
                        open
                        onDismiss={() => setExportOpen(false)}
                        labelledBy="td-results-export-title"
                        className="items-end sm:items-center justify-center p-0 sm:p-4 no-print"
                        sheetClassName="w-full max-w-md rounded-t-xl sm:rounded-2xl p-4 pb-8 space-y-2"
                    >
                            <div className="flex items-center justify-between mb-2">
                                <h3 id="td-results-export-title" className="text-sm font-bold text-white">Export Event</h3>
                                <button onClick={() => setExportOpen(false)} aria-label="Close Export Menu"
                                    className="w-11 h-11 rounded-xl flex items-center justify-center text-[#BDD0E2] active:bg-[#132A42]">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <ExportOption
                                icon={FileJson}
                                title="Compliance Packet, JSON"
                                subtitle="Configuration, Structure Played, Full Finishing Order, Pool Derivation, W-2G Events And The Drawer Reconciliation"
                                onClick={() => downloadPacket('json', `event_packet_${tournamentId}.json`)}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={FileSpreadsheet}
                                title="Finishing Order, CSV"
                                subtitle="Flat Sheet With Payouts, Bounties, Investment And Net Result"
                                onClick={() => downloadPacket('csv', `results_${tournamentId}.csv`)}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={Scale}
                                title="Export Hendon Mob CSV"
                                subtitle="Official Hendon Mob Tournament Database Import Format"
                                onClick={exportHendonMobCSV}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={Download}
                                title="Export GPI CSV"
                                subtitle="Global Poker Index Official Results Format With Self-Exclusion Redaction"
                                onClick={() => exportGpiOrCardPlayerCsv('gpi_csv')}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={Download}
                                title="Export CardPlayer POY CSV"
                                subtitle="CardPlayer Player Of The Year Official Results Format"
                                onClick={() => exportGpiOrCardPlayerCsv('cardplayer_csv')}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={Download}
                                title="Screen Results, CSV"
                                subtitle="Exactly What Is Shown Above, Including Provisional Places"
                                onClick={exportCSV}
                                disabled={standings.length === 0}
                            />
                            <ExportOption
                                icon={DollarSign}
                                title="QuickBooks / Xero GL Accounting Journal CSV"
                                subtitle="Double-Entry Balanced Cash, Prize Liability, Fees, Overlay & Toke Journal"
                                onClick={exportAccountingGlCsv}
                                disabled={busy}
                            />
                            <ExportOption
                                icon={Share2}
                                title="1-Click Branded Winner Social Card"
                                subtitle="Downloads High-Res Branded Winner Graphic With Event, Entries & Prize Pool"
                                onClick={downloadWinnerSocialCard}
                                disabled={busy || !winner}
                            />
                            <ExportOption
                                icon={Printer}
                                title="Queue At Floor Print Station"
                                subtitle="Sends The Final Results Sheet To The Floor Print Station"
                                onClick={() => { setExportOpen(false); printResults(); }}
                                disabled={busy || standings.length === 0}
                            />
                    </SatinDialog>
                )}

                {/* Toast */}
                {toast && (
                    <div className="fixed bottom-24 left-4 right-4 z-50 flex justify-center no-print">
                        <div className={`max-w-md w-full px-4 py-3 rounded-xl text-sm font-semibold text-white shadow-lg ${toast.type === 'error' ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                            {toast.text}
                        </div>
                    </div>
                )}

                {/* Bottom Nav (the cashier gets one way back to the cage instead) */}
                {isCashier ? (
                <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40 no-print">
                    <div className="flex items-center justify-center h-16 max-w-2xl mx-auto">
                        <SatinButton variant="primary" onClick={() => returnToPreviousPage(router, '/commander/cashier')}
                            className="min-h-[44px] px-6 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90">
                            <DollarSign className="w-4 h-4" /> Back
                        </SatinButton>
                    </div>
                </nav>
                ) : (
                <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40 no-print">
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
                )}
            </div>
        </CommanderLayout>
    );
}

function CloseoutChecklistRow({ checked, title, detail, onToggle, actionLabel, onAction }) {
    return (
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
            <button
                type="button"
                onClick={onToggle}
                aria-pressed={checked}
                className="flex-1 min-w-0 flex items-center gap-2.5 px-2.5 text-left min-h-[44px]"
            >
                <span
                    className={`w-5 h-5 rounded-md flex items-center justify-center border flex-shrink-0 transition-colors ${checked
                        ? 'bg-[#0C55C0] border-[#1054AE] text-[#040D18]'
                        : 'bg-[#132240] border-[#445E77] text-transparent'}`}
                >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                </span>
                <span className="min-w-0">
                    <span className={`block text-xs font-bold truncate ${checked ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                        {title}
                    </span>
                    <span className="block text-xs text-[#9FB3C8] truncate">{detail}</span>
                </span>
            </button>
            {actionLabel && onAction && (
                <SatinButton variant="secondary"
                    type="button"
                    onClick={onAction}
                    className="min-h-[44px] sm:min-h-[36px] px-2.5 py-1 rounded-lg border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex-shrink-0 active:bg-[#1E3A5F]"
                >
                    {actionLabel}
                </SatinButton>
            )}
        </div>
    );
}

function ChecklistRow({ ok, label, actionLabel, onAction }) {
    return (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77]">
            <div className="flex items-center gap-2 min-w-0">
                {ok
                    ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    : <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />}
                <span className={`text-xs font-medium truncate ${ok ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                    {label}
                </span>
            </div>
            {actionLabel && onAction && (
                <SatinButton variant="secondary"
                    onClick={onAction}
                    className="px-2.5 py-1 rounded-lg text-[#F2F7FF] text-xs font-semibold flex-shrink-0 active:bg-[#1B3753]"
                >
                    {actionLabel}
                </SatinButton>
            )}
        </div>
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

function ExportOption({ icon: Icon, title, subtitle, onClick, disabled }) {
    return (
        <SatinButton variant="secondary"
            onClick={onClick}
            disabled={disabled}
            className="w-full min-h-[56px] px-4 py-3 rounded-xl text-left flex items-center gap-3 active:bg-[#1B3753] disabled:opacity-50"
        >
            <Icon className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
            <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-[#F2F7FF]">{title}</span>
                <span className="block text-xs text-[#BDD0E2] leading-snug">{subtitle}</span>
            </span>
        </SatinButton>
    );
}

function InfoRow({ label, value }) {
    return (
        <div className="flex items-center justify-between">
            <span className="text-sm text-[#BDD0E2]">{label}</span>
            <span className="text-sm font-medium text-white">{value}</span>
        </div>
    );
}

function CoverageEditor({ tournament, busy, publish }) {
    const [headline, setHeadline] = useState('');
    const [byline, setByline] = useState('');
    const [text, setText] = useState('');
    const [photo, setPhoto] = useState('');
    const [processing, setProcessing] = useState(false);
    const [message, setMessage] = useState('');
    const request = useRef(null);
    const picker = useRef(null);

    async function choosePhoto(file) {
        if (!file) return;
        setMessage('');
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20000000) {
            setMessage('Choose A JPG, PNG Or WebP Up To 20 MB');
            return;
        }
        setProcessing(true);
        const url = URL.createObjectURL(file);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            setPhoto(canvas.toDataURL('image/jpeg', 0.88));
        } catch {
            setMessage('Choose A Valid JPG, PNG Or WebP Image');
        } finally {
            URL.revokeObjectURL(url);
            setProcessing(false);
        }
    }

    async function submit() {
        if (processing || busy || (!text.trim() && !photo)) return;
        if (!headline.trim() && text.length > 2000) {
            setMessage('Add A Story Headline For Longer Updates');
            return;
        }
        if (request.current?.text !== text || request.current?.upload !== photo ||
            request.current.headline !== headline || request.current.byline !== byline) {
            request.current = { headline, byline, text, upload: photo, request_id: window.crypto.randomUUID() };
        }
        if (await publish(request.current)) {
            request.current = null;
            setPhoto('');
            setText('');
            setHeadline('');
            setByline('');
            setMessage('');
        }
    }

    return (
        <SatinPanel as="section" className="p-4 space-y-3 no-print">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">Live Tournament Updates</h2>
                {tournament.broadcast_to_smarter !== false &&
                    <a className="underline text-sm" href={'/commander/tournaments/' + tournament.id + '/public'} target="_blank" rel="noopener noreferrer">
                        View Public Page
                    </a>}
            </div>
            {tournament.broadcast_to_smarter === false ? (
                <SatinButton variant="primary" disabled={busy} onClick={() => publish()}>Enable Public Coverage</SatinButton>
            ) : (
                <>
                    <div className="grid gap-3 md:grid-cols-3">
                        <label className="text-sm md:col-span-2">
                            Story Headline (Optional)
                            <input type="text" maxLength={180} value={headline} disabled={processing || busy}
                                onChange={event => setHeadline(event.target.value)}
                                className="block w-full p-3 mt-2 rounded-lg text-base text-white bg-[#040D18]" />
                        </label>
                        <label className="text-sm">
                            Public Byline (Optional)
                            <input type="text" maxLength={80} value={byline} disabled={processing || busy}
                                onChange={event => setByline(event.target.value)}
                                className="block w-full p-3 mt-2 rounded-lg text-base text-white bg-[#040D18]" />
                        </label>
                    </div>
                    <label className="block text-sm">
                        Share Text Or A Photo On The Public Tournament And Club Pages
                        <textarea rows={headline.trim() ? 10 : 3} maxLength={4000} value={text} disabled={processing || busy}
                            onChange={event => setText(event.target.value)}
                            className="block w-full p-3 mt-2 rounded-lg text-base text-white bg-[#040D18]" />
                    </label>
                    {photo && <img src={photo} alt="Tournament Photo Preview" className="max-h-48 max-w-full rounded-lg" />}
                    <input ref={picker} hidden type="file" accept="image/jpeg,image/png,image/webp"
                        onChange={event => { choosePhoto(event.target.files?.[0]); event.target.value = ''; }} />
                    <div className="flex flex-wrap gap-3">
                        <SatinButton disabled={processing || busy} onClick={() => photo ? setPhoto('') : picker.current?.click()}>
                            {photo ? 'Remove Photo' : 'Add Photo'}
                        </SatinButton>
                        <SatinButton variant="primary" disabled={processing || busy || (!text.trim() && !photo)} onClick={submit}>
                            Publish Update
                        </SatinButton>
                    </div>
                    {message && <p role="alert">{message}</p>}
                </>
            )}
        </SatinPanel>
    );
}
