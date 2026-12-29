/**
 * Tournament Director - Payouts Calculator & Manager
 * /commander/td/[tournamentId]/payouts
 * Auto-calculates payouts from payout structure, allows live override for deals/chops,
 * surfaces W-2G compliance thresholds, and prints signed deal agreements.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { SatinButton, SatinDialog } from '../../../../src/components/commander/shared/Satin';

const MysteryBountyDrawer = dynamic(
    () => import('../../../../src/components/commander/td/MysteryBountyDrawer'),
    { ssr: false }
);
const TdLeagueContextStrip = dynamic(
    () => import('../../../../src/components/commander/leagues/TdLeagueContextStrip'),
    { ssr: false }
);
const Wave4TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
    { ssr: false }
);
const Wave5TdOperationsPanels = dynamic(
    () => import('../../../../src/components/commander/td/Wave5TdOperationsPanels'),
    { ssr: false }
);
const TournamentStakingPanel = dynamic(
    () => import('../../../../src/components/commander/td/TournamentStakingPanel'),
    { ssr: false }
);
const IcmChopButton = dynamic(
    () => import('../../../../src/components/commander/tournaments/IcmChopModal').then((m) => m.IcmChopButton),
    { ssr: false }
);
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../../src/engine/EventBus';
import {
    Trophy, Users, DollarSign, LayoutGrid, Monitor,
    Save, RefreshCw, Loader2, FileText,
    ChevronDown, AlertTriangle, Handshake, X, Coins, Ticket, Printer, ExternalLink,
    Copy, Check, CheckCircle2, Plus, Trash2, RotateCcw, Download, Pause, Play
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { calculateICM, calculateChipChop, formatPrize } from '../../../../src/lib/commander/icm-utils';
import {
    calculateIcmDeal,
    reconcileSplitTenderSettlement,
    buildTaxComplianceFormsSummary,
    buildBustToCashConversionOffer,
} from '../../../../src/lib/commander/tournamentAnalytics';
import { calculateSatellitePayouts } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { roundPayoutsToDenomination } from '../../../../src/lib/commander/payoutRounding';
import { mysteryPayouts } from '../../../../src/lib/commander/mysteryPayouts';
import MysteryPayoutTotals from '../../../../src/components/commander/MysteryPayoutTotals';
import CagePayoutsCard from '../../../../src/components/commander/tournaments/CagePayoutsCard';
import { isEntryPaid, entryPayoutStatus } from '../../../../src/lib/commander/payoutPayments';
import { assessW2G, entryTotalInvested, W2G_NET_THRESHOLD } from '../../../../src/lib/commander/taxEvents';
import { ordinal } from '../../../../src/lib/commander/ordinal';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../../src/lib/commander/apiShape';
import { readPayoutCode } from '../../../../src/lib/commander/payoutScan';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';
import { recordedDealAmount } from '../../../../src/lib/commander/recordedDeal';

const NAV_ITEMS = [
    { key: 'control', label: 'Control', path: '' },
    { key: 'tables', label: 'Tables', path: '/tables' },
    { key: 'players', label: 'Players', path: '/players' },
    { key: 'payouts', label: 'Payouts', path: '/payouts' },
    { key: 'reports', label: 'Reports', path: '/reports' },
    { key: 'clock', label: 'Clock', path: '/clock' },
];

const NAV_ICONS = { control: Trophy, tables: LayoutGrid, players: Users, payouts: DollarSign, reports: FileText, clock: Monitor };

function formatMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '$0';
    return '$' + Math.round(num).toLocaleString();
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

// Cash denominations the cage can actually pay in. 1 means exact dollars.
const DENOMINATIONS = [
    { value: 1, label: 'Exact' },
    { value: 5, label: '$5' },
    { value: 25, label: '$25' },
    { value: 100, label: '$100' },
];

export default function TDPayouts() {
    useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-payouts'); }, []);
    const router = useRouter();
    const { tournamentId } = router.query;
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [saving, setSaving] = useState(false);
    const [calcData, setCalcData] = useState(null);
    const [tournamentInfo, setTournamentInfo] = useState(null);
    const [entries, setEntries] = useState([]);
    const [tournamentStatus, setTournamentStatus] = useState(null);
    const [overrides, setOverrides] = useState({});
    const [showDealCalc, setShowDealCalc] = useState(false);
    const [dealPanelOpen, setDealPanelOpen] = useState(false);
    const [denomination, setDenomination] = useState(null);
    const [savingDenom, setSavingDenom] = useState(false);
    const [downloadingTaxPacket, setDownloadingTaxPacket] = useState(false);
    const [clockPaused, setClockPaused] = useState(false);
    const [clockToggleBusy, setClockToggleBusy] = useState(false);
    const [escrowRecords, setEscrowRecords] = useState([]);
    const [escrowSummary, setEscrowSummary] = useState(null);
    const [escrowBusyId, setEscrowBusyId] = useState('');
    const [claimTxByEscrowId, setClaimTxByEscrowId] = useState({});

    // Phase 7 (P7-06): Official Results Pack state
    const [publishingResultsPack, setPublishingResultsPack] = useState(false);
    const [resultsPack, setResultsPack] = useState(null);
    const [copiedResultsTarget, setCopiedResultsTarget] = useState('');

    // Phase 7 (P7-07): Dead-Stack / Color-Up Burn Tracker state
    const [deadStackRecords, setDeadStackRecords] = useState([]);
    const [deadStackTotal, setDeadStackTotal] = useState(0);
    const [deadStackSubmitting, setDeadStackSubmitting] = useState(false);
    const [deadStackForm, setDeadStackForm] = useState({
        player_name: '',
        table_number: '',
        seat_number: '',
        blinded_off_chips: '',
        reason: 'absent_blind_out',
    });

    const [toast, setToast] = useState(null);
    const [scannedPayoutEntryId, setScannedPayoutEntryId] = useState(null);
    useEffect(() => {
        if (!toast) return;
        // Hold warning toasts (such as denomination-rounded deals) open longer so TDs can announce them.
        const ms = toast.type === 'warning' ? 12000 : 5000;
        const t = setTimeout(() => setToast(null), ms);
        return () => clearTimeout(t);
    }, [toast]);

    const fetchPayouts = useCallback(async (signal) => {
        if (!tournamentId) return;
        const safeOpts = signal instanceof AbortSignal ? { signal } : {};
        try {
            const denomParam = denomination === null ? '' : `&denomination=${denomination}`;
            const [payoutRes, tournamentRes, entriesRes, clockRes, escrowRes, deadStacksRes] = await Promise.all([
                commanderFetch(`/api/commander/tournaments/${tournamentId}/payout?mode=calculate${denomParam}`, safeOpts),
                commanderFetch(`/api/commander/tournaments/${tournamentId}`, safeOpts).catch(() => null),
                commanderFetch(`/api/commander/tournaments/${tournamentId}/entries`, safeOpts).catch(() => null),
                commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, safeOpts).catch(() => null),
                commanderFetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/unclaimed-escrow`, safeOpts).catch(() => null),
                commanderFetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/dead-stacks`, safeOpts).catch(() => null),
            ]);

            const [json, tJson, entriesJson, clockJson, escrowJson, deadStacksJson] = await Promise.all([
                readJson(payoutRes),
                tournamentRes ? readJson(tournamentRes) : Promise.resolve(null),
                entriesRes ? readJson(entriesRes) : Promise.resolve(null),
                clockRes ? readJson(clockRes) : Promise.resolve(null),
                escrowRes ? readJson(escrowRes) : Promise.resolve(null),
                deadStacksRes ? readJson(deadStacksRes) : Promise.resolve(null),
            ]);

            if (escrowJson && escrowRes?.ok && escrowJson?.success !== false) {
                const eData = apiData(escrowJson);
                setEscrowRecords(asArray(eData.records));
                setEscrowSummary(asObject(eData.summary));
            }
            if (deadStacksJson && deadStacksRes?.ok && deadStacksJson?.success !== false) {
                const dData = apiData(deadStacksJson);
                setDeadStackRecords(asArray(dData.records));
                setDeadStackTotal(Number(dData.total_dead_chips) || 0);
            }

            let loadedStatus = null;
            if (tJson && !apiFailed(tournamentRes, tJson)) {
                const tData = apiData(tJson);
                const tObj = asObject(tData.tournament && typeof tData.tournament === 'object' ? tData.tournament : tData);
                if (tObj.id || tObj.name) {
                    setTournamentInfo(tObj);
                    loadedStatus = tObj.status || null;
                    setTournamentStatus(loadedStatus);
                }
            }
            if (clockJson && clockRes?.ok && clockJson?.success) {
                const cInfo = asObject(apiData(clockJson).clock);
                setClockPaused(Boolean(cInfo.isPaused || loadedStatus === 'paused'));
            } else if (loadedStatus) {
                setClockPaused(loadedStatus === 'paused');
            }

            if (entriesJson && !apiFailed(entriesRes, entriesJson)) {
                setEntries(asArray(apiData(entriesJson).entries));
            }

            if (apiFailed(payoutRes, json)) {
                setCalcData(null);
                setLoadError(apiError(payoutRes, json, 'Payouts'));
            } else {
                const payload = apiData(json);
                setCalcData(payload);
                setLoadError('');
                if (denomination === null && payload.denomination != null) {
                    setDenomination(Number(payload.denomination) || 1);
                }
                const initial = {};
                // A recorded share belongs to the player, not to the place: the
                // deal lists players in chip order, so reading it by place put
                // one player's money against another once the finish differed.
                asArray(payload.calculated_payouts).forEach(p => {
                    initial[p.position] = p.recorded_amount ?? recordedDealAmount(payload.final_payouts, p) ?? p.amount;
                });
                setOverrides(initial);
            }
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.warn('Fetch payouts error:', err);
                setLoadError('Could Not Load Payouts. Please Try Again.');
            }
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [tournamentId, denomination]);

    const handleMoveUnpaidToEscrow = async (entryIds) => {
        if (!tournamentId || escrowBusyId) return;
        const ids = Array.isArray(entryIds) ? entryIds.filter(Boolean) : [entryIds].filter(Boolean);
        setEscrowBusyId(ids.length === 1 ? String(ids[0]) : 'bulk');
        try {
            const res = await commanderFetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/unclaimed-escrow`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'escrow',
                    ...(ids.length === 1 ? { entry_id: ids[0] } : ids.length > 1 ? { entry_ids: ids } : {}),
                }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', msg: extractError(json, 'Could Not Move Unpaid Winner To Escrow') });
                return;
            }
            setToast({ type: 'success', msg: 'Unpaid Winner Moved To Unclaimed Prize Escrow' });
            await fetchPayouts();
            broadcastChange('tournaments');
        } catch {
            setToast({ type: 'error', msg: 'Network Error Moving Unpaid Winner To Escrow' });
        } finally {
            setEscrowBusyId('');
        }
    };

    const handleClaimEscrowedPrize = async (escrowId) => {
        if (!tournamentId || !escrowId || escrowBusyId) return;
        const payoutTxId = String(claimTxByEscrowId[escrowId] || '').trim();
        if (!payoutTxId) {
            setToast({ type: 'error', msg: 'Enter Cage Payout Transaction ID Before Claiming Escrowed Prize' });
            return;
        }
        setEscrowBusyId(String(escrowId));
        try {
            const res = await commanderFetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/unclaimed-escrow`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'claim',
                    escrow_id: escrowId,
                    payout_transaction_id: payoutTxId,
                }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', msg: extractError(json, 'Could Not Claim Escrowed Prize') });
                return;
            }
            setClaimTxByEscrowId((prev) => ({ ...prev, [escrowId]: '' }));
            setToast({ type: 'success', msg: 'Escrowed Prize Marked As Claimed' });
            await fetchPayouts();
            broadcastChange('tournaments');
        } catch {
            setToast({ type: 'error', msg: 'Network Error Claiming Escrowed Prize' });
        } finally {
            setEscrowBusyId('');
        }
    };

    useTournamentRealtime(tournamentId, () => fetchPayouts());
    useEffect(() => {
        if (!router.isReady || !tournamentId) return;
        const controller = new AbortController();
        fetchPayouts(controller.signal);
        return () => controller.abort();
    }, [router.isReady, tournamentId, fetchPayouts]);

    const handleOverride = (position, value) => {
        setOverrides(prev => ({ ...prev, [position]: parseInt(value, 10) || 0 }));
    };

    const applyDenomination = async (value) => {
        const next = Number(value) || 1;
        setDenomination(next);
        if (!tournamentId) return;
        setSavingDenom(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ settings_patch: { payout_denomination: next } })
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setToast({
                    type: 'error',
                    text: extractError(json, 'Denomination Previewed But Not Saved. Busts Will Still Use The Old Setting.')
                });
            }
        } catch (err) {
            console.warn('Save denomination error:', err);
            setToast({ type: 'error', text: 'Denomination Previewed But Not Saved.' });
        } finally {
            setSavingDenom(false);
        }
    };

    const handleSave = async () => {
        if (!calcData) return;

        // Filter out projected slots (players still playing) so mid-tournament
        // saves never stamp real payout amounts onto provisional projections.
        const payouts = asArray(calcData.calculated_payouts).map(p => ({
            entry_id: p.entry_id || null,
            player_id: p.player_id,
            position: p.position,
            is_projected: !!p.is_projected,
            amount: overrides[p.position] !== undefined ? overrides[p.position] : p.amount
        })).filter(p => (p.entry_id || p.player_id) && !p.is_projected);

        // P0-18 guard: never send payouts: [] from Save, which previously wiped
        // any recorded deal in commander_tournaments.final_payouts.
        if (payouts.length === 0) {
            setToast({
                type: 'warning',
                text: 'No Finalized Places To Save Yet. Use The Deal Calculator To Record A Mid-Tournament Deal.'
            });
            return;
        }

        setSaving(true);
        try {
            const isFinalizing = tournamentStatus === 'completed';

            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ payouts, deal_only: !isFinalizing })
            });
            const json = await readJson(res);

            if (res.ok && json?.success) {
                const payload = apiData(json);
                setToast({
                    type: 'success',
                    text: payload.message || (isFinalizing
                        ? 'Payouts Saved And Finishing Order Recorded.'
                        : 'Payouts Saved. Play Continues.')
                });
                await fetchPayouts();
                broadcastChange('tournaments');
            } else {
                setToast({ type: 'error', text: extractError(json, 'Failed To Save Payouts. Please Try Again.') });
            }
        } catch (err) {
            console.warn('Save payouts error:', err);
            setToast({ type: 'error', text: 'Failed To Save Payouts. Please Try Again.' });
        } finally {
            setSaving(false);
        }
    };

    const navigateTo = (path) => {
        router.push(`/commander/td/${tournamentId}${path}`);
    };

    const isClockCurrentlyPaused = Boolean(clockPaused || tournamentStatus === 'paused');

    const handleToggleDealClock = useCallback(async () => {
        if (!tournamentId || clockToggleBusy) return;
        const action = isClockCurrentlyPaused ? 'resume' : 'pause';
        setClockToggleBusy(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/clock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action,
                    ...(action === 'pause'
                        ? {
                            reason: 'ICM / Deal Discussion',
                            pause_reason: 'ICM / Deal Discussion',
                            client_paused_at: new Date().toISOString(),
                            idempotency_key: `payouts-deal-${tournamentId}-${Date.now()}`,
                        }
                        : {}),
                }),
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
                setToast({
                    type: 'error',
                    text: extractError(json, `Could Not ${action === 'pause' ? 'Pause' : 'Resume'} Tournament Clock.`),
                });
                return;
            }
            const nextPaused = action === 'pause';
            setClockPaused(nextPaused);
            if (nextPaused) {
                setTournamentStatus('paused');
                const vid = tournamentInfo?.venue_id || getVenueId();
                if (vid) {
                    commanderFetch('/api/commander/displays/takeover', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            action: 'announce_audio',
                            venue_id: vid,
                            clip_key: 'deal_discussion',
                            message: 'Clock Paused For Deal Discussion.',
                            chime: true,
                        }),
                    }).catch(() => {});
                }
            } else if (tournamentStatus === 'paused') {
                setTournamentStatus('running');
            }
            broadcastChange('tournaments');
            setToast({
                type: 'success',
                text: nextPaused ? 'Clock Paused For Deal Discussion.' : 'Tournament Clock Resumed.',
            });
        } catch (err) {
            console.warn('Deal clock toggle error:', err);
            setToast({ type: 'error', text: 'Could Not Update Tournament Clock.' });
        } finally {
            setClockToggleBusy(false);
        }
    }, [tournamentId, clockToggleBusy, isClockCurrentlyPaused, tournamentInfo?.venue_id, tournamentStatus]);

    const handlePublishResultsPack = async () => {
        if (!tournamentId || publishingResultsPack) return;
        setPublishingResultsPack(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/publish-results-pack`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Publish Official Results Pack.') });
                return;
            }
            const payload = apiData(json);
            setResultsPack(payload);
            setToast({ type: 'success', text: 'Official Results Pack Published.' });
            broadcastChange('tournaments');
        } catch {
            setToast({ type: 'error', text: 'Network Error Publishing Official Results Pack.' });
        } finally {
            setPublishingResultsPack(false);
        }
    };

    const handleDownloadHendonMobCsv = () => {
        const rows = asArray(resultsPack?.hendon_mob_rows);
        if (rows.length === 0) return;
        const headers = ['Place', 'Player Name', 'Payout USD', 'Currency', 'Event Name', 'Event Date', 'Buy-In USD', 'Entries'];
        const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [
            headers.join(','),
            ...rows.map((r) => [
                r.place,
                r.player_name,
                r.payout_usd,
                r.currency || 'USD',
                r.event_name,
                r.event_date,
                r.buyin_usd,
                r.entries_count,
            ].map(csvEscape).join(',')),
        ];
        const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `hendon-mob-results-${String(tournamentId || 'event').replace(/[^a-zA-Z0-9_-]/g, '')}.csv`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    };

    const handleDownloadGpiJson = () => {
        const rows = asArray(resultsPack?.gpi_rows);
        if (rows.length === 0) return;
        const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `gpi-results-${String(tournamentId || 'event').replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    };

    const handleCopyResultsTarget = async (targetKey, textValue) => {
        try {
            await navigator.clipboard.writeText(textValue);
            setCopiedResultsTarget(targetKey);
            setTimeout(() => setCopiedResultsTarget(''), 2000);
            setToast({ type: 'success', text: 'Copied To Clipboard.' });
        } catch {
            setToast({ type: 'error', text: 'Clipboard Copy Not Available.' });
        }
    };

    const handleRecordDeadStack = async (e) => {
        e?.preventDefault?.();
        if (!tournamentId || deadStackSubmitting) return;
        const chips = parseInt(String(deadStackForm.blinded_off_chips || ''), 10);
        const label = String(deadStackForm.player_name || '').trim() || (
            deadStackForm.reason === 'color_up_rounding' ? 'Color-Up Burn' : 'Dead Stack'
        );
        if (!Number.isInteger(chips) || chips <= 0) {
            setToast({ type: 'error', text: 'Enter A Positive Integer Chip Count For Dead Stack / Burn.' });
            return;
        }
        setDeadStackSubmitting(true);
        try {
            const payload = {
                player_name: label,
                blinded_off_chips: chips,
                reason: deadStackForm.reason || 'absent_blind_out',
                ...(deadStackForm.table_number ? { table_number: parseInt(deadStackForm.table_number, 10) } : {}),
                ...(deadStackForm.seat_number ? { seat_number: parseInt(deadStackForm.seat_number, 10) } : {}),
            };
            const res = await commanderFetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/dead-stacks`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Record Dead-Stack Chip Burn.') });
                return;
            }
            const dData = apiData(json);
            setDeadStackRecords(asArray(dData.records));
            setDeadStackTotal(Number(dData.total_dead_chips) || 0);
            setDeadStackForm({
                player_name: '',
                table_number: '',
                seat_number: '',
                blinded_off_chips: '',
                reason: 'absent_blind_out',
            });
            setToast({ type: 'success', text: `Recorded ${chips.toLocaleString()} Dead-Stack / Color-Up Burn Chips.` });
            broadcastChange('tournaments');
        } catch {
            setToast({ type: 'error', text: 'Network Error Recording Dead Stack.' });
        } finally {
            setDeadStackSubmitting(false);
        }
    };

    const handleDownloadTournamentTaxPacket = async () => {
        if (!tournamentId || downloadingTaxPacket) return;
        setDownloadingTaxPacket(true);
        try {
            const res = await commanderFetch(
                `/api/commander/reports/tax-packet?tournamentId=${encodeURIComponent(tournamentId)}&format=csv`
            );
            if (!res.ok) {
                const errJson = await readJson(res);
                setToast({
                    type: 'error',
                    text: extractError(errJson, `Failed To Download W-2G Tax Packet (${res.status})`)
                });
                return;
            }
            const csvText = await res.text();
            const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `irs-w2g-tax-packet-tournament-${String(tournamentId).replace(/[^a-zA-Z0-9_-]/g, '')}.csv`;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => {
                try { URL.revokeObjectURL(url); } catch { /* ignore */ }
            }, 1000);
            setToast({ type: 'success', text: 'Tournament W-2G Tax Packet Downloaded.' });
        } catch (err) {
            console.warn('Download tournament tax packet error:', err);
            setToast({ type: 'error', text: 'Could Not Download W-2G Tax Packet. Please Try Again.' });
        } finally {
            setDownloadingTaxPacket(false);
        }
    };

    const entryById = useMemo(() => {
        const map = new Map();
        (entries || []).forEach(e => {
            if (e?.id) map.set(String(e.id), e);
        });
        return map;
    }, [entries]);

    const cageRows = useMemo(() => (entries || [])
        .filter(e => e.status !== 'cancelled' && Number(e.payout_amount) > 0)
        .map(e => ({
            entry_id: e.id,
            player_id: e.player_id || null,
            member_id: e.member_id || e.metadata?.member_id || null,
            tournament_name: tournamentInfo?.name || 'Tournament',
            player_name: entryPlayerName(e),
            position: Number(e.payout_position) || Number(e.finish_position) || null,
            amount: Number(e.payout_amount) || 0,
            invested: entryTotalInvested(tournamentInfo, e),
            paid: isEntryPaid(e),
            paid_at: e.paid_at || null,
            payout_status: entryPayoutStatus(e),
            projected: false
        }))
        .sort((a, b) => (a.position || 9999) - (b.position || 9999)), [entries, tournamentInfo]);

    const cageRowsRef = useRef(cageRows);
    cageRowsRef.current = cageRows;

    // Scan-to-Payout QR Listener: scanning a finisher's member card opens their payout sheet directly
    useEffect(() => {
        const onHardwareScan = async (event) => {
            if (event?.defaultPrevented) return;
            const parsed = event?.detail;
            if (parsed?.kind === 'payout_lookup') {
                event.preventDefault();
                const ref = readPayoutCode(parsed.raw || parsed.code);
                const match = ref && ref.tournamentId === tournamentId && (cageRowsRef.current || []).find(row =>
                    String(row.entry_id) === ref.entryId && !row.projected && Number(row.amount) > 0);
                if (!match || document.querySelector('[data-satin-dialog], [aria-modal="true"], dialog[open]')) {
                    playScanTone('alert');
                    setToast({ type: 'error', text: match ? 'Close The Open Sheet First' : 'No Recorded Payout Matches This Receipt In This Tournament' });
                    return;
                }
                setScannedPayoutEntryId({ id: ref.entryId, nonce: Date.now(), ticket: true });
                return;
            }
            if (!isMemberCardScan(parsed)) return;
            const code = parsed.code || parsed.raw;
            const vid = getVenueId();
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
                    setToast({ type: 'error', text: apiError(res, json, 'Member Card Not Found') });
                    return;
                }
                const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
                const normName = fullName.toLowerCase();
                const ids = new Set([member.id, member.user_id].filter(Boolean).map(String));
                const match = (cageRowsRef.current || []).find((r) =>
                    (r.member_id && ids.has(String(r.member_id))) ||
                    (r.player_id && ids.has(String(r.player_id))) ||
                    (normName && String(r.player_name || '').trim().toLowerCase() === normName)
                );
                if (!match) {
                    playScanTone('alert');
                    setToast({ type: 'warning', text: `${fullName || 'Member'} Has No Recorded Payout Row In This Tournament` });
                    return;
                }
                const w2g = assessW2G({ grossPayout: match.amount, totalInvested: match.invested });
                playScanTone(w2g.reportable ? 'mtl_warning' : 'success');
                setScannedPayoutEntryId({ id: String(match.entry_id), nonce: Date.now() });
                recordScanTelemetry({
                    venueId: vid,
                    eventType: 'payout_qr_scan',
                    message: `TD Payout QR Match: ${match.player_name} ($${Math.round(match.amount).toLocaleString()})`,
                    memberId: member.id,
                    metadata: { tournament_id: tournamentId, entry_id: match.entry_id, w2g_reportable: w2g.reportable },
                });
                setToast({
                    type: w2g.reportable ? 'warning' : 'success',
                    text: w2g.reportable
                        ? `${match.player_name} ($${Math.round(match.amount).toLocaleString()}) - W-2G Tax Form Required Before Paying`
                        : `Opened Payout Sheet For ${match.player_name} ($${Math.round(match.amount).toLocaleString()})`,
                });
            } catch {
                playScanTone('error');
                setToast({ type: 'error', text: 'Could Not Verify Scanned Member Card' });
            }
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [tournamentId]);

    // P1-18: Inline W-2G compliance assessment across all payable cage rows
    // and projected/overridden breakdown slots so the cage sees W-2G before paying.
    const w2gAlerts = useMemo(() => {
        const byKey = new Map();

        cageRows.forEach(r => {
            const assessment = assessW2G({ grossPayout: r.amount, totalInvested: r.invested });
            if (assessment.reportable) {
                byKey.set(String(r.entry_id), {
                    key: String(r.entry_id),
                    position: r.position,
                    player_name: r.player_name,
                    gross: assessment.gross,
                    buy_in: assessment.buy_in,
                    net: assessment.net,
                    paid: r.paid,
                    projected: false
                });
            }
        });

        asArray(calcData?.calculated_payouts).forEach(slot => {
            const amount = overrides[slot.position] !== undefined ? overrides[slot.position] : Number(slot.amount) || 0;
            const entry = slot.entry_id ? entryById.get(String(slot.entry_id)) : null;
            const invested = entry
                ? entryTotalInvested(tournamentInfo, entry)
                : Math.max(0, (Number(tournamentInfo?.buyin_amount) || 0) + (Number(tournamentInfo?.buyin_fee) || 0));
            const assessment = assessW2G({ grossPayout: amount, totalInvested: invested });
            const key = slot.entry_id ? String(slot.entry_id) : `pos-${slot.position}`;
            if (assessment.reportable && !byKey.has(key)) {
                byKey.set(key, {
                    key,
                    position: slot.position,
                    player_name: slot.player_name || `${ordinal(slot.position)} Place`,
                    gross: assessment.gross,
                    buy_in: assessment.buy_in,
                    net: assessment.net,
                    paid: false,
                    projected: !!slot.is_projected || !slot.entry_id
                });
            }
        });

        return [...byKey.values()].sort((a, b) => b.net - a.net);
    }, [cageRows, calcData, overrides, entryById, tournamentInfo]);

    const totalOverridden = Object.values(overrides || {}).reduce((sum, v) => sum + (Number(v) || 0), 0);
    const prizePool = Number(calcData?.prize_pool) || 0;
    const diff = totalOverridden - prizePool;
    const activeDenom = denomination === null ? (calcData?.denomination ?? 1) : denomination;
    const roundingRemainder = Number(calcData?.rounding_remainder) || 0;
    const isSatellite = !!calcData?.is_satellite;
    const seatValue = Number(calcData?.seat_value) || 0;
    const seatsAwarded = Number(calcData?.seats_awarded) || 0;
    const bountyPool = Number(calcData?.bounty_pool) || 0;
    const tournamentType = String(calcData?.tournament_type || tournamentInfo?.tournament_type || '').toLowerCase();
    const isPKO = tournamentType === 'pko';
    const isMysteryBounty = tournamentType === 'mystery_bounty' || Boolean(tournamentInfo?.settings?.mystery_bounty);
    const bountyPerEntry = Number(calcData?.bounty_per_entry ?? tournamentInfo?.bounty_amount) || 0;
    const effectiveBountyPool = bountyPool > 0
        ? bountyPool
        : ((isPKO || isMysteryBounty || tournamentType === 'bounty') && bountyPerEntry > 0
            ? bountyPerEntry * (Number(calcData?.total_entries) || 0)
            : 0);
    const isBountyEvent = effectiveBountyPool > 0 || isPKO || isMysteryBounty || tournamentType === 'bounty';
    const mysteryRows = useMemo(() => isMysteryBounty ? mysteryPayouts(entries) : [], [isMysteryBounty, entries]);
    const totalBountiesPaid = useMemo(
        () => (isMysteryBounty ? mysteryRows : entries).reduce((sum, e) => sum + (Number(e.bounty_winnings ?? e.metadata?.bounty_winnings) || 0), 0),
        [isMysteryBounty, mysteryRows, entries]
    );
    const backHref = tournamentId ? `/commander/td/${tournamentId}` : '/commander/tournaments';

    if (loading || !router.isReady) {
        return (
            <CommanderLayout title="Payouts" backHref={backHref}>
                <div className="flex items-center justify-center min-h-[50vh] bg-[#040D18]">
                    <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
            </CommanderLayout>
        );
    }

    if (loadError || !calcData) {
        return (
            <CommanderLayout title="Payouts" backHref={backHref}>
                <div className="min-h-screen bg-[#040D18] p-4">
                    <LoadError
                        message={loadError || 'Tournament Payouts Not Found'}
                        onRetry={() => { setLoading(true); fetchPayouts(); }}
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

    const toastBg = toast?.type === 'success'
        ? '#1054AE'
        : toast?.type === 'warning'
            ? '#0C55C0'
            : '#EF4444';

    return (
        <CommanderLayout title="Payouts" backHref={backHref}>
      {isMysteryBounty && <MysteryChestOverlay tournamentId={tournamentId} role="director" request={commanderFetch} />}
            <SEOHead title="TD Payouts" noindex={true} />
            <div className="min-h-screen bg-[#040D18] pb-24">
                {/* Header */}
                <PageBar
                    title="Payout Calculator"
                    summary="Work Out The Prize Split For This Tournament. Payouts Auto-Calculate From The Prize Pool And Places Paid, Or Override Any Place For A Deal. Once The Tournament Is Completed, Finalize Saves The Final Result."
                    className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
                    innerClassName="max-w-2xl mx-auto"
                    sticky
                >
                    <div className="flex items-center gap-2 ml-auto">
                        {Math.abs(diff) > 0 && (
                            <span
                                className={`px-2.5 py-1 rounded-lg text-xs font-bold ${diff > 0
                                    ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                                    : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'}`}
                            >
                                {diff > 0 ? `+${formatMoney(diff)} Over` : `${formatMoney(Math.abs(diff))} Short`}
                            </span>
                        )}
                        {!['completed', 'cancelled'].includes(String(tournamentStatus || '').toLowerCase()) && (
                            <SatinButton
                                variant={isClockCurrentlyPaused ? 'primary' : 'danger'}
                                onClick={handleToggleDealClock}
                                disabled={clockToggleBusy}
                                data-testid="payouts-deal-clock-toggle"
                                className="min-h-[44px] px-3 py-2 rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 active:scale-95 disabled:opacity-50"
                            >
                                {clockToggleBusy ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : isClockCurrentlyPaused ? (
                                    <Play className="w-4 h-4" />
                                ) : (
                                    <Pause className="w-4 h-4" />
                                )}
                                {isClockCurrentlyPaused ? 'Resume Clock' : 'Pause Clock For Deal Discussion'}
                            </SatinButton>
                        )}
                        <IcmChopButton
                            surface="tournament-director"
                            remainingPlayers={entries.filter((e) => ['active', 'seated', 'registered'].includes(String(e.status || '').toLowerCase())).length || Number(tournamentInfo?.players_remaining || 0)}
                            paidPlaces={asArray(calcData?.calculated_payouts).length || asArray(tournamentInfo?.payout_structure).length}
                            status={tournamentStatus}
                            tournamentId={tournamentId}
                            tournamentName={tournamentInfo?.name || 'Tournament'}
                            players={entries.filter((e) => ['active', 'seated', 'registered'].includes(String(e.status || '').toLowerCase()))}
                            remainingPrizes={asArray(calcData?.calculated_payouts).map((p) => Number(p?.amount) || 0)}
                            expectedTotalChips={Number(calcData?.total_chips_in_play || 0)}
                            deadStackChips={deadStackTotal}
                            onCommitted={() => { fetchPayouts?.(); }}
                            className="min-h-[44px] px-3 py-2 rounded-xl text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 active:scale-95"
                        />
                        <SatinButton variant="secondary" onClick={() => setShowDealCalc(true)}
                            className="min-h-[44px] px-3 py-2 rounded-xl text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 active:scale-95">
                            <Handshake className="w-4 h-4" /> ICM Deal
                        </SatinButton>
                        <SatinButton variant="primary" onClick={handleSave} disabled={saving}
                            className="min-h-[44px] px-4 py-2 rounded-xl text-white text-sm font-medium flex items-center gap-2 active:scale-95 disabled:opacity-50">
                            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            {tournamentStatus === 'completed' ? 'Finalize' : 'Save'}
                        </SatinButton>
                    </div>
                </PageBar>

                <div className="max-w-2xl mx-auto px-4 py-4 space-y-4">
                    {tournamentInfo && (
                        <TdLeagueContextStrip
                            tournament={tournamentInfo}
                            mode="payouts"
                            fieldSize={calcData?.total_entries || entries.length}
                            payingPlaces={asArray(calcData?.calculated_payouts).length || 3}
                            playersRemaining={
                                entries.filter((e) => ['seated', 'active', 'bagged'].includes(e?.status) && !e?.finish_position).length
                            }
                        />
                    )}

                    {/* Prize Pool Summary */}
                    <div className="grid grid-cols-3 gap-3">
                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-3 text-center">
                            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Prize Pool</p>
                            <p className="text-xl font-bold text-[#F2F7FF]">{formatMoney(prizePool)}</p>
                        </div>
                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-3 text-center">
                            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Entries</p>
                            <p className="text-xl font-bold text-white">{calcData.total_entries || 0}</p>
                        </div>
                        <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-3 text-center">
                            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">House Fees</p>
                            <p className="text-xl font-bold text-[#F2F7FF]">{formatMoney(calcData.house_fees)}</p>
                        </div>
                    </div>

                    {calcData.seats_underfunded && (
                        <div className="px-3 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40">
                            <p className="text-xs font-bold text-[#EF4444]">
                                Seat Schedule Exceeds The Prize Pool By {formatMoney(calcData.seat_shortfall)}.
                                The Room Funds The Difference.
                            </p>
                        </div>
                    )}

                    {calcData.is_overlay && (
                        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl px-4 py-3 flex items-center gap-3">
                            <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                            <div>
                                <p className="text-sm font-medium text-[#EF4444]">Overlay Alert</p>
                                <p className="text-xs text-[#BDD0E2]">
                                    Guaranteed {formatMoney(calcData.guaranteed)} Exceeds Collected {formatMoney(calcData.collected_pool)} By {formatMoney(calcData.overlay)} Overlay
                                </p>
                            </div>
                        </div>
                    )}

                    {(isSatellite || tournamentInfo?.tournament_type === 'satellite') && (() => {
                        const targetSeatCostVal = Number(
                            tournamentInfo?.settings?.satellite_target_seat_cost
                            ?? tournamentInfo?.settings?.satellite?.seat_value
                            ?? calcData?.seat_value
                            ?? seatValue
                        ) || 0;
                        const milestoneChipsVal = Number(
                            tournamentInfo?.settings?.milestone_chips
                            ?? calcData?.milestone_chips
                            ?? 0
                        ) || 0;
                        const totalChipsPlay = entries.reduce((s, e) => s + (Number(e?.current_chips) || 0), 0);
                        const satBreakdown = calculateSatellitePayouts({
                            prizePool,
                            targetSeatCost: targetSeatCostVal,
                            milestoneChips: milestoneChipsVal,
                            totalChipsInPlay: totalChipsPlay,
                        });
                        return (
                            <div className="bg-[#0D192E] border border-[#1054AE] rounded-xl p-4 space-y-3">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-2">
                                        <Ticket className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                                        <p className="text-sm font-bold text-[#F2F7FF]">Satellite Seats + Odd-Chip Remainder Breakdown</p>
                                    </div>
                                    <span className="px-2 py-0.5 rounded-md bg-[#1054AE] text-[#F2F7FF] text-xs font-bold">
                                        Target Seat: {formatMoney(satBreakdown.targetSeatCost || seatValue)}
                                    </span>
                                </div>
                                <div className="grid grid-cols-3 gap-2 text-center">
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                                        <p className="text-[11px] uppercase text-[#A9BDD1]">Full Seats</p>
                                        <p className="text-lg font-bold text-[#F2F7FF]">
                                            {satBreakdown.valid ? satBreakdown.seatsAwarded : seatsAwarded}
                                        </p>
                                    </div>
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                                        <p className="text-[11px] uppercase text-[#A9BDD1]">Odd-Chip Cash</p>
                                        <p className="text-lg font-bold text-[#F2F7FF]">
                                            {formatMoney(satBreakdown.oddChipRemainder)}
                                        </p>
                                    </div>
                                    <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                                        <p className="text-[11px] uppercase text-[#A9BDD1]">Cash Bubble Spot</p>
                                        <p className="text-lg font-bold text-[#F2F7FF]">
                                            {satBreakdown.bubbleSpot ? `#${satBreakdown.bubbleSpot}` : 'Exact'}
                                        </p>
                                    </div>
                                </div>
                                {satBreakdown.valid && satBreakdown.payouts.length > 0 && (
                                    <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                                        {satBreakdown.payouts.map((row) => (
                                            <div key={row.position} className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs">
                                                <span className="font-semibold text-[#F2F7FF]">
                                                    #{row.position} · {row.label}
                                                </span>
                                                <span className="font-bold" style={{ color: row.type === 'seat' ? '#F2F7FF' : '#F2F7FF' }}>
                                                    {formatMoney(row.amount)}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                <p className="text-xs text-[#A9BDD1]">
                                    {(satBreakdown.valid ? satBreakdown.seatsAwarded : seatsAwarded).toLocaleString()} Seat{(satBreakdown.valid ? satBreakdown.seatsAwarded : seatsAwarded) === 1 ? '' : 's'} At {formatMoney(satBreakdown.targetSeatCost || seatValue)} Each.
                                    {satBreakdown.oddChipRemainder > 0
                                        ? ` Odd-Chip Remainder Of ${formatMoney(satBreakdown.oddChipRemainder)} Paid To Place #${satBreakdown.bubbleSpot}.`
                                        : ' Prize Pool Divides Evenly Into Target Seats.'}
                                </p>
                            </div>
                        );
                    })()}

                    {isBountyEvent && (
                        <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-xl p-4 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <Coins className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                                    <h3 className="text-sm font-bold text-[#F2F7FF]">
                                        Prize Pool Vs Bounty Pool Separation
                                    </h3>
                                </div>
                                <span className="px-2 py-0.5 rounded-md bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                                    {isPKO ? 'Progressive Knockout (PKO)' : isMysteryBounty ? 'Mystery Bounty' : 'Bounty Event'}
                                </span>
                            </div>
                            <div className="grid grid-cols-3 gap-2 text-center">
                                <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                                    <p className="text-xs text-[#9FB3C8]">Regular Prize Pool</p>
                                    <p className="text-base font-bold text-[#F2F7FF] mt-0.5">{formatMoney(prizePool)}</p>
                                </div>
                                <div className="rounded-lg bg-[#0D192E] border border-[#1054AE]/35 p-2.5">
                                    <p className="text-xs text-[#9FB3C8]">Bounty Pool</p>
                                    <p className="text-base font-bold text-[#F2F7FF] mt-0.5">{formatMoney(effectiveBountyPool)}</p>
                                </div>
                                <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-2.5">
                                    <p className="text-xs text-[#9FB3C8]">Combined Total</p>
                                    <p className="text-base font-bold text-[#F2F7FF] mt-0.5">{formatMoney(prizePool + effectiveBountyPool)}</p>
                                </div>
                            </div>
                            <div className="flex items-center justify-between text-xs text-[#A9BDD1] pt-1 border-t border-[#1E3A5F]">
                                <span>Bounties Paid: <strong className="text-[#F2F7FF]">{formatMoney(totalBountiesPaid)}</strong></span>
                                <span>Bounty Pool Remaining: <strong className="text-[#F2F7FF]">{formatMoney(Math.max(0, effectiveBountyPool - totalBountiesPaid))}</strong></span>
                            </div>
                            <p className="text-xs text-[#9FB3C8]">
                                {isPKO
                                    ? `Starting Head Bounty ${formatMoney(calcData.pko_starting_bounty || bountyPerEntry)} Held Out Of Main Ladder (50% Cash Knockout, 50% Added To Eliminator Head).`
                                    : isMysteryBounty
                                        ? <><span>Bounty Winnings</span> · <span>Paid At Table</span></>
                                        : `Held Out Of The Regular Prize Pool And Paid On Knockouts (${formatMoney(bountyPerEntry)} Per Entry).`}
                            </p>
                        </div>
                    )}

                    {isMysteryBounty && <MysteryPayoutTotals rows={mysteryRows} currency={tournamentInfo?.settings?.currency} />}

                    {/* Denomination Rounding */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] px-4 py-3">
                        <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                                <Coins className="w-4 h-4 text-[#BDD0E2]" />
                                <span className="text-sm font-medium text-[#F2F7FF]">Round Payouts To</span>
                            </div>
                            {savingDenom && <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" />}
                        </div>
                        <div className="flex gap-2">
                            {DENOMINATIONS.map(d => (
                                <SatinButton variant={activeDenom === d.value ? 'primary' : 'secondary'} key={d.value}
                                    onClick={() => applyDenomination(d.value)}
                                    disabled={savingDenom || isSatellite}
                                    className={`flex-1 h-11 rounded-xl text-sm font-medium disabled:opacity-50 ${activeDenom === d.value
                                        ? 'text-white'
                                        : 'text-[#BDD0E2] active:bg-[#1B3753]'}`}>
                                    {d.label}
                                </SatinButton>
                            ))}
                        </div>
                        <p className="text-xs text-[#BDD0E2] mt-2">
                            {isSatellite
                                ? 'Satellites Pay Whole Seats, So There Is Nothing To Round.'
                                : activeDenom > 1
                                    ? `Every Place Is Floored To The Nearest $${activeDenom.toLocaleString()} And The Remainder Goes To 1st Place.`
                                    : 'Places Are Paid To The Exact Dollar.'}
                        </p>
                        {!isSatellite && activeDenom > 1 && roundingRemainder !== 0 && (
                            <p className="text-xs text-[#F2F7FF] mt-1">
                                {roundingRemainder > 0
                                    ? `${formatMoney(roundingRemainder)} Of Rounding Went To 1st Place.`
                                    : `1st Place Gave Up ${formatMoney(Math.abs(roundingRemainder))} So Every Paying Place Keeps At Least One $${activeDenom.toLocaleString()} Unit.`}
                            </p>
                        )}
                    </div>

                    {/* Payout Table */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                        <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
                            <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                                {isSatellite ? 'Seat Breakdown' : 'Payout Breakdown'}
                            </h2>
                            <button onClick={() => fetchPayouts()} className="min-h-[36px] px-2 text-[#F2F7FF] text-xs font-medium flex items-center gap-1 rounded-lg active:bg-[#132A42]">
                                <RefreshCw className="w-3.5 h-3.5" /> Recalculate
                            </button>
                        </div>

                        <div className="divide-y divide-[#445E77]">
                            {asArray(calcData.calculated_payouts).map(slot => {
                                const overrideAmount = overrides[slot.position];
                                const effectiveAmount = overrideAmount !== undefined ? overrideAmount : slot.amount;
                                const isOverridden = overrideAmount !== undefined && overrideAmount !== slot.amount;
                                const linkedEntry = slot.entry_id ? entryById.get(String(slot.entry_id)) : null;
                                const slotInvested = linkedEntry
                                    ? entryTotalInvested(tournamentInfo, linkedEntry)
                                    : Math.max(0, (Number(tournamentInfo?.buyin_amount) || 0) + (Number(tournamentInfo?.buyin_fee) || 0));
                                const slotW2g = assessW2G({ grossPayout: effectiveAmount, totalInvested: slotInvested });

                                return (
                                    <div key={slot.position} className="px-4 py-3 flex items-center gap-3">
                                        {/* Position */}
                                        <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 ${slot.position === 1 ? 'bg-[#1054AE]/20 text-[#F2F7FF]' :
                                            slot.position === 2 ? 'bg-[#BDD0E2]/20 text-[#BDD0E2]' :
                                                slot.position === 3 ? 'bg-[#0C55C0]/25 text-[#F2F7FF]' :
                                                    'bg-[#132A42] text-[#BDD0E2]'
                                            }`}>
                                            {slot.position}
                                        </div>

                                        {/* Player Name */}
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <p className="text-sm text-[#F2F7FF] truncate">
                                                    {slot.player_name || <span className="text-[#BDD0E2] italic">TBD</span>}
                                                </p>
                                                {slotW2g.reportable && (
                                                    <span className="px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-bold text-[#EF4444]">
                                                        W-2G
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-[#BDD0E2]">
                                                {slot.is_seat
                                                    ? `Seat, ${formatMoney(slot.amount)} Value`
                                                    : slot.is_bubble
                                                        ? 'Bubble, Cash Prize'
                                                        : `${slot.percentage}%`}
                                                {slot.is_projected ? ' · Projected' : ''}
                                            </p>
                                        </div>

                                        {/* Auto Amount */}
                                        <div className={`text-right text-xs flex-shrink-0 w-16 ${slot.is_seat ? 'text-[#F2F7FF] font-medium' : 'text-[#BDD0E2]'}`}>
                                            {slot.is_seat ? 'Seat' : formatMoney(slot.amount)}
                                        </div>

                                        {/* Override Input */}
                                        <div className="flex-shrink-0 w-24">
                                            <input
                                                type="number"
                                                aria-label={`Payout Override For Position ${slot.position}`}
                                                value={overrideAmount !== undefined ? overrideAmount : slot.amount}
                                                onChange={e => handleOverride(slot.position, e.target.value)}
                                                className={`w-full px-2 py-1.5 rounded-lg text-sm text-right font-medium ${isOverridden
                                                    ? 'bg-[#0C55C0]/20 border border-[#1054AE]/40 text-[#F2F7FF]'
                                                    : 'bg-[#132A42] border border-[#5A7590] text-[#F2F7FF]'
                                                    }`}
                                            />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Totals */}
                        <div className="px-4 py-3 border-t border-[#445E77] bg-[#0F2236]">
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-[#BDD0E2]">Total Payouts</span>
                                <span className={`text-lg font-bold ${Math.abs(diff) > 0 ? (diff > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]') : 'text-[#F2F7FF]'
                                    }`}>
                                    {formatMoney(totalOverridden)}
                                </span>
                            </div>
                            {Number(calcData?.saved_for_first) > 0 && (
                                <p className="text-xs text-[#BDD0E2] mt-1">
                                    Plus {formatMoney(calcData.saved_for_first)} Saved To Play For 1st Place. It Is Paid To Whoever Wins.
                                </p>
                            )}
                            {Math.abs(diff) > 0 && (
                                <p className="text-xs text-[#BDD0E2] mt-1">
                                    {diff > 0 ? `${formatMoney(diff)} Over Prize Pool` : `${formatMoney(Math.abs(diff))} Remaining`}
                                </p>
                            )}
                        </div>
                    </div>

                    {/* P1-18: Inline W-2G Compliance Alert & Direct W-2G Link */}
                    {w2gAlerts.length > 0 && (
                        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 overflow-hidden">
                            <div className="px-4 py-2.5 border-b border-[#EF4444]/30 flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                                    <h3 className="text-xs font-bold text-[#EF4444] uppercase tracking-wider">
                                        W-2G Required (Net {formatMoney(W2G_NET_THRESHOLD)} Or More)
                                    </h3>
                                </div>
                                <div className="flex items-center gap-2 flex-wrap justify-end">
                                    <SatinButton variant="primary"
                                        type="button"
                                        onClick={handleDownloadTournamentTaxPacket}
                                        disabled={downloadingTaxPacket}
                                        className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 flex-shrink-0 disabled:opacity-50"
                                    >
                                        {downloadingTaxPacket ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                            <Download className="w-3.5 h-3.5 text-[#F2F7FF]" />
                                        )}
                                        Download Tournament W-2G Tax Packet
                                    </SatinButton>
                                    <SatinButton variant="danger"
                                        type="button"
                                        onClick={() => router.push('/commander/reports/tax-compliance')}
                                        className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 flex-shrink-0"
                                    >
                                        <ExternalLink className="w-3.5 h-3.5" /> Open W-2G Forms
                                    </SatinButton>
                                </div>
                            </div>
                            <div className="divide-y divide-[#EF4444]/20">
                                {w2gAlerts.map(item => (
                                    <div key={item.key} className="px-4 py-2.5 flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="text-sm font-medium text-[#F2F7FF] truncate">
                                                {item.position ? `${ordinal(item.position)} · ` : ''}{item.player_name}
                                            </p>
                                            <p className="text-xs text-[#BDD0E2]">
                                                Gross {formatMoney(item.gross)} · Buy-In {formatMoney(item.buy_in)}
                                                {item.projected ? ' · Projected' : item.paid ? ' · Paid' : ' · Unpaid'}
                                            </p>
                                        </div>
                                        <span className="text-sm font-bold text-[#EF4444] flex-shrink-0">
                                            Net {formatMoney(item.net)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                            <p className="px-4 py-2 text-xs text-[#F2F7FF] border-t border-[#EF4444]/20">
                                Collect The Taxpayer Identification Number At The Cage Window Before Paying Out.
                            </p>
                        </div>
                    )}

                    {/* Wave 4: ITM Bust-to-Cage Express Queue, Split-Tender Payouts & IRS Form W-2G / 1042-S / 5754 Split */}
                    <Wave4TdOperationsPanels
                        mode="payouts"
                        tournamentId={tournamentId}
                        tournament={tournamentInfo}
                        cageRows={cageRows}
                        onFocusEntry={(eid) => setScannedPayoutEntryId({ id: String(eid), nonce: Date.now() })}
                        onRefresh={async () => { await fetchPayouts(); broadcastChange('tournaments'); }}
                        onToast={setToast}
                    />

                    {/* Wave 5: Final-Table Deal / Chop Negotiation Suite & Form 5754 Action-Swap Registry */}
                    <Wave5TdOperationsPanels
                        mode="payouts"
                        tournamentId={tournamentId}
                        tournament={tournamentInfo}
                        entries={entries}
                        remainingPayouts={calcData?.payouts || []}
                        wave5DealData={calcData}
                        onToast={setToast}
                    />

                    <TournamentStakingPanel
                        tournamentId={tournamentId}
                        entries={entries}
                        onNotify={setToast}
                    />

                    {/* Cage window: money actually leaving the drawer */}
                    <CagePayoutsCard
                        tournamentId={tournamentId}
                        rows={cageRows}
                        focusedEntryTrigger={scannedPayoutEntryId}
                        setToast={setToast}
                        onRefresh={async () => { await fetchPayouts(); broadcastChange('tournaments'); }}
                    />

                    {/* Phase 6 (P6-09): Unclaimed Prize Escrow Closeout Gate */}
                    <div
                        data-testid="unclaimed-prize-escrow-panel"
                        className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-[#F2F7FF]">Unclaimed Prize Escrow</p>
                                <p className="text-xs text-[#BDD0E2]">
                                    Transfer Departed Unpaid Winners Into Escrow Before Tournament Closeout, And Claim Escrowed Prizes At The Cage.
                                </p>
                            </div>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                data-testid="move-unpaid-to-escrow"
                                disabled={Boolean(escrowBusyId)}
                                onClick={() => handleMoveUnpaidToEscrow(
                                    cageRows
                                        .filter((r) => !r.paid && !escrowRecords.some((er) => String(er.entry_id) === String(r.entry_id) && er.status !== 'voided'))
                                        .map((r) => r.entry_id)
                                )}
                                className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold"
                            >
                                Move Unpaid Winner To Escrow
                            </SatinButton>
                        </div>

                        {escrowSummary && (
                            <div className="flex flex-wrap items-center gap-4 text-xs text-[#BDD0E2]">
                                <span>Escrowed Liability: <strong className="text-[#F2F7FF]">{formatMoney(escrowSummary.escrowed_total || 0)}</strong> ({Number(escrowSummary.escrowed_count || 0)})</span>
                                <span>Claimed Total: <strong className="text-[#F2F7FF]">{formatMoney(escrowSummary.claimed_total || 0)}</strong> ({Number(escrowSummary.claimed_count || 0)})</span>
                            </div>
                        )}

                        {escrowRecords.length > 0 && (
                            <div className="space-y-2">
                                {escrowRecords.map((rec) => (
                                    <div
                                        key={rec.id}
                                        className="rounded-lg border border-[#445E77]/60 bg-[#0F2236] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                                    >
                                        <div>
                                            <div className="font-semibold text-[#F2F7FF]">
                                                {rec.finish_position ? `${ordinal(rec.finish_position)} · ` : ''}{rec.player_name || 'Winner'} - {formatMoney(rec.amount_dollars)}
                                            </div>
                                            <div className="text-[#9FB3C8]">
                                                Status: {String(rec.status || 'escrowed').toUpperCase()}
                                                {rec.payout_transaction_id ? ` · Cage Tx: ${rec.payout_transaction_id}` : ''}
                                            </div>
                                        </div>
                                        {rec.status === 'escrowed' && (
                                            <div className="flex flex-wrap items-center gap-2">
                                                <input
                                                    type="text"
                                                    aria-label={`Cage Payout Transaction ID For ${rec.player_name || 'Winner'}`}
                                                    placeholder="Cage Payout Tx ID"
                                                    value={claimTxByEscrowId[rec.id] || ''}
                                                    onChange={(e) => setClaimTxByEscrowId((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                                                    className="min-h-[38px] rounded bg-[#132A42] border border-[#445E77] px-2.5 py-1 text-xs text-[#F2F7FF]"
                                                />
                                                <SatinButton
                                                    variant="primary"
                                                    type="button"
                                                    data-testid="claim-escrowed-prize"
                                                    disabled={escrowBusyId === String(rec.id)}
                                                    onClick={() => handleClaimEscrowedPrize(rec.id)}
                                                    className="min-h-[44px] px-3 py-2 text-xs font-bold"
                                                >
                                                    Claim Escrowed Prize
                                                </SatinButton>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Phase 7 (P7-06): 1-Click Publish Official Results Pack */}
                    <div
                        data-testid="td-results-pack-panel"
                        className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-[#F2F7FF]">Official Results Pack</p>
                                <p className="text-xs text-[#BDD0E2]">
                                    Publish Audited Hendon Mob CSV, GPI JSON, ITM/W-2G Totals &amp; Zero-PII Public Club Recap.
                                </p>
                            </div>
                            <SatinButton
                                variant="primary"
                                type="button"
                                data-testid="td-publish-results-pack-btn"
                                disabled={publishingResultsPack}
                                onClick={handlePublishResultsPack}
                                className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-[#F2F7FF] flex items-center gap-2 disabled:opacity-50"
                            >
                                {publishingResultsPack ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trophy className="w-4 h-4" />}
                                Publish Results Pack
                            </SatinButton>
                        </div>

                        {resultsPack && (
                            <div className="space-y-3 pt-2 border-t border-[#445E77]/60">
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                                    <div className="rounded-lg bg-[#040D18] border border-[#445E77]/60 p-2.5">
                                        <span className="block text-[#BDD0E2]">Pack SHA-256</span>
                                        <span data-testid="results-pack-hash" className="font-mono font-bold text-[#F2F7FF] break-all">
                                            {String(resultsPack.pack_hash || '').slice(0, 16)}...
                                        </span>
                                    </div>
                                    <div className="rounded-lg bg-[#040D18] border border-[#445E77]/60 p-2.5">
                                        <span className="block text-[#BDD0E2]">ITM Finishers</span>
                                        <span className="text-sm font-bold text-[#F2F7FF]">
                                            {Number(resultsPack.itm_receipt_summary?.total_itm_count || 0)}
                                        </span>
                                        <span className="block text-[11px] text-[#BDD0E2]">
                                            Paid {Number(resultsPack.itm_receipt_summary?.paid_count || 0)} · Unpaid {Number(resultsPack.itm_receipt_summary?.unpaid_count || 0)}
                                        </span>
                                    </div>
                                    <div className="rounded-lg bg-[#040D18] border border-[#445E77]/60 p-2.5">
                                        <span className="block text-[#BDD0E2]">W-2G Reportable</span>
                                        <span className="text-sm font-bold text-[#F2F7FF]">
                                            {Number(resultsPack.w2g_summary?.required_count || 0)}
                                        </span>
                                        <span className="block text-[11px] text-[#BDD0E2]">
                                            Generated {Number(resultsPack.w2g_summary?.generated_count || 0)} · Pending {Number(resultsPack.w2g_summary?.pending_count || 0)}
                                        </span>
                                    </div>
                                </div>

                                <div className="flex flex-wrap gap-2">
                                    <SatinButton
                                        variant="secondary"
                                        type="button"
                                        onClick={handleDownloadHendonMobCsv}
                                        className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5"
                                    >
                                        <Download className="w-4 h-4" /> Download Hendon Mob CSV
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        type="button"
                                        onClick={handleDownloadGpiJson}
                                        className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5"
                                    >
                                        <Download className="w-4 h-4" /> Download GPI JSON
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        type="button"
                                        onClick={() => handleCopyResultsTarget('gpi', JSON.stringify(asArray(resultsPack.gpi_rows), null, 2))}
                                        className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5"
                                    >
                                        {copiedResultsTarget === 'gpi' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                                        Copy GPI JSON
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        type="button"
                                        onClick={() => handleCopyResultsTarget('recap', JSON.stringify(asObject(resultsPack.public_club_recap), null, 2))}
                                        className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5"
                                    >
                                        {copiedResultsTarget === 'recap' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                                        Copy Zero-PII Club Recap
                                    </SatinButton>
                                </div>

                                {asArray(resultsPack.public_club_recap?.finishers).length > 0 && (
                                    <div className="rounded-lg bg-[#040D18] border border-[#445E77]/60 p-3 space-y-1">
                                        <p className="text-xs font-bold text-[#F2F7FF]">
                                            Zero-PII Club Recap ({asArray(resultsPack.public_club_recap?.finishers).length} Finishers)
                                        </p>
                                        <div className="max-h-36 overflow-y-auto divide-y divide-[#445E77]/40 text-xs">
                                            {asArray(resultsPack.public_club_recap?.finishers).map((f) => (
                                                <div key={`${f.place}-${f.display_name}`} className="py-1 flex items-center justify-between text-[#BDD0E2]">
                                                    <span>#{f.place} · {f.display_name}</span>
                                                    <span className="font-bold text-[#F2F7FF]">{formatMoney(f.payout_usd)}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Phase 7 (P7-07): Dead-Stack / Color-Up Burn Tracker */}
                    <div
                        data-testid="td-dead-stacks-panel"
                        className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-[#F2F7FF]">Dead-Stack &amp; Color-Up Burn Tracker</p>
                                <p className="text-xs text-[#BDD0E2]">
                                    Audited Dead Chips Automatically Deduct From Expected Chips In Play For ICM Chop Reconciliation.
                                </p>
                            </div>
                            <span
                                data-testid="dead-stacks-total-badge"
                                className="px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF]"
                            >
                                Dead Chips: {deadStackTotal.toLocaleString()}
                            </span>
                        </div>

                        <form onSubmit={handleRecordDeadStack} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <input
                                type="text"
                                aria-label="Dead Stack Player Or Label"
                                placeholder="Player Name Or Burn Label"
                                value={deadStackForm.player_name}
                                onChange={(e) => setDeadStackForm((prev) => ({ ...prev, player_name: e.target.value }))}
                                className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
                            />
                            <input
                                type="number"
                                min="1"
                                step="1"
                                aria-label="Dead Stack Chips"
                                placeholder="Chips Removed (e.g. 15000)"
                                value={deadStackForm.blinded_off_chips}
                                onChange={(e) => setDeadStackForm((prev) => ({ ...prev, blinded_off_chips: e.target.value }))}
                                className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
                            />
                            <div className="grid grid-cols-2 gap-2">
                                <input
                                    type="number"
                                    min="1"
                                    max="999"
                                    aria-label="Dead Stack Table Number"
                                    placeholder="Table #"
                                    value={deadStackForm.table_number}
                                    onChange={(e) => setDeadStackForm((prev) => ({ ...prev, table_number: e.target.value }))}
                                    className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
                                />
                                <input
                                    type="number"
                                    min="1"
                                    max="20"
                                    aria-label="Dead Stack Seat Number"
                                    placeholder="Seat #"
                                    value={deadStackForm.seat_number}
                                    onChange={(e) => setDeadStackForm((prev) => ({ ...prev, seat_number: e.target.value }))}
                                    className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
                                />
                            </div>
                            <select
                                aria-label="Dead Stack Removal Reason"
                                value={deadStackForm.reason}
                                onChange={(e) => setDeadStackForm((prev) => ({ ...prev, reason: e.target.value }))}
                                className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
                            >
                                <option value="absent_blind_out">Absent Blind-Out</option>
                                <option value="late_reg_no_show">Late-Reg No-Show</option>
                                <option value="disqualified_removal">Disqualified Removal</option>
                                <option value="color_up_rounding">Color-Up Rounding Burn</option>
                            </select>
                            <div className="sm:col-span-2 flex justify-end">
                                <SatinButton
                                    variant="primary"
                                    type="submit"
                                    data-testid="log-dead-stack-btn"
                                    disabled={deadStackSubmitting}
                                    className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-[#F2F7FF] flex items-center gap-2 disabled:opacity-50"
                                >
                                    {deadStackSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                                    Log Dead Stack / Color-Up Burn
                                </SatinButton>
                            </div>
                        </form>

                        {deadStackRecords.length > 0 && (
                            <div className="space-y-1.5 pt-2 border-t border-[#445E77]/60 max-h-40 overflow-y-auto">
                                {deadStackRecords.map((rec) => (
                                    <div
                                        key={rec.id || `${rec.player_name}-${rec.created_at}`}
                                        className="rounded-lg bg-[#040D18] border border-[#445E77]/50 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                    >
                                        <div className="min-w-0">
                                            <span className="font-semibold text-[#F2F7FF]">{rec.player_name}</span>
                                            <span className="text-[#BDD0E2] ml-2">
                                                {rec.table_number ? `T${rec.table_number}` : ''}
                                                {rec.seat_number ? ` S${rec.seat_number}` : ''} · {String(rec.reason || '').replace(/_/g, ' ')}
                                            </span>
                                        </div>
                                        <span className="font-mono font-bold text-[#EF4444] flex-shrink-0">
                                            -{Number(rec.blinded_off_chips || 0).toLocaleString()}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* IRS W-2G & Annual Win/Loss Tax Packet Export */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-[#F2F7FF]">IRS W-2G &amp; Tournament Tax Packet</p>
                            <p className="text-xs text-[#BDD0E2]">
                                Export W-2G Reportable Wins And Buy-In / Payout Statements For This Event.
                            </p>
                        </div>
                        <SatinButton variant="primary"
                            type="button"
                            onClick={handleDownloadTournamentTaxPacket}
                            disabled={downloadingTaxPacket}
                            className="min-h-[44px] px-4 py-2 rounded-xl hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-bold flex items-center gap-2 active:scale-95 disabled:opacity-50"
                        >
                            {downloadingTaxPacket ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                                <Download className="w-4 h-4 text-[#F2F7FF]" />
                            )}
                            Download Tournament W-2G Tax Packet
                        </SatinButton>
                    </div>

                    {/* Collapsible ICM & Chip-Chop Deal Calculator */}
                    <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setDealPanelOpen(prev => !prev)}
                            aria-expanded={dealPanelOpen}
                            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between active:bg-[#132240]"
                        >
                            <div className="flex items-center gap-3 text-left">
                                <div className="w-9 h-9 rounded-full bg-[#1054AE]/20 flex items-center justify-center flex-shrink-0">
                                    <Handshake className="w-5 h-5 text-[#F2F7FF]" />
                                </div>
                                <div>
                                    <span className="block text-sm font-bold text-[#F2F7FF]">ICM &amp; Chip-Chop Deal Calculator</span>
                                    <span className="block text-xs text-[#9FB3C8]">Side-By-Side ICM Equity, Chip-Chop Share &amp; Even Split</span>
                                </div>
                            </div>
                            <ChevronDown className={`w-5 h-5 text-[#F2F7FF] transition-transform flex-shrink-0 ${dealPanelOpen ? 'rotate-180' : ''}`} />
                        </button>

                        {dealPanelOpen && (
                            <InlineDealCalculatorPanel
                                tournamentId={tournamentId}
                                tournamentName={tournamentInfo?.name || 'Tournament'}
                                entries={entries}
                                calcData={calcData}
                                overrides={overrides}
                                setToast={setToast}
                                onOpenOfficialDealModal={() => setShowDealCalc(true)}
                            />
                        )}
                    </div>
                </div>

                {/* ===== DEAL CALCULATOR SHEET ===== */}
                {showDealCalc && (
                    <DealCalculator
                        tournamentId={tournamentId}
                        tournamentName={tournamentInfo?.name || 'Tournament'}
                        tournamentInfo={tournamentInfo}
                        calcData={calcData}
                        overrides={overrides}
                        setToast={setToast}
                        isClockPaused={isClockCurrentlyPaused}
                        clockToggleBusy={clockToggleBusy}
                        onToggleDealClock={handleToggleDealClock}
                        onClose={() => setShowDealCalc(false)}
                        onApplied={async () => { await fetchPayouts(); broadcastChange('tournaments'); }}
                    />
                )}

                {/* Mystery Bounty Pool, Atomic Draw & Live Chip-Count Color-Up Auditor */}
                {tournamentId && (
                    <div className="max-w-4xl mx-auto px-4">
                        <MysteryBountyDrawer
                            tournamentId={tournamentId}
                            tournament={tournamentInfo}
                            entries={entries}
                        />
                    </div>
                )}

                {/* Bottom Nav */}
                <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
                    <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
                        {NAV_ITEMS.map(item => {
                            const Icon = NAV_ICONS[item.key];
                            const isActive = item.key === 'payouts';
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

            {/* TOAST */}
            {toast && (
                <div style={{
                    position: 'fixed', bottom: 84, right: 16, left: 16, zIndex: 9999,
                    padding: '12px 16px', borderRadius: 12,
                    background: toastBg,
                    color: '#fff', fontSize: 13, fontWeight: 600,
                    boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                    display: 'flex', alignItems: 'center', gap: 8,
                    maxWidth: 460, marginLeft: 'auto', marginRight: 'auto',
                }}>
                    <span style={{ flex: 1 }}>{toast.text}</span>
                    <button onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{
                        background: 'none', border: 'none', color: '#fff',
                        cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: '0 4px',
                    }}>×</button>
                </div>
            )}
        </CommanderLayout>
    );
}

const DEAL_MODES = [
    { key: 'icm', label: 'ICM' },
    { key: 'chip_chop', label: 'Chip Chop' },
    { key: 'hybrid', label: '50/50 Hybrid' },
    { key: 'even', label: 'Even Split' },
];

const SAVE_FOR_FIRST_PRESETS = [0, 5, 10];

function reconcileCentsToTarget(rawDollars, targetPool, stacks) {
    const cents = rawDollars.map((v) => Math.round((Number(v) || 0) * 100));
    const targetCents = Math.round((Number(targetPool) || 0) * 100);
    let drift = targetCents - cents.reduce((a, b) => a + b, 0);
    if (drift !== 0 && cents.length > 0) {
        const order = cents
            .map((c, i) => ({ c, s: Number(stacks?.[i]) || 0, i }))
            .sort((a, b) => (b.c - a.c) || (b.s - a.s))
            .map((x) => x.i);
        let k = 0;
        const step = drift > 0 ? 1 : -1;
        while (drift !== 0) {
            cents[order[k % order.length]] += step;
            drift -= step;
            k += 1;
        }
    }
    return cents.map((c) => c / 100);
}

/**
 * Single authoritative penny-exact ICM / Chip-Chop / 50-50 Hybrid / Even Split
 * calculator shared by DealCalculator and InlineDealCalculatorPanel so both
 * surfaces ALWAYS produce identical figures to the cent.
 */
function computeUnifiedDealShares({ stacks, totalPool, basePrizes, saveForFirstPct = 0 }) {
    const n = Array.isArray(stacks) ? stacks.length : 0;
    const pool = Math.max(0, Math.round((Number(totalPool) || 0) * 100) / 100);
    if (n === 0 || pool <= 0) {
        return {
            totalPool: pool,
            savedForFirst: 0,
            distributablePool: 0,
            icm: [],
            chipChop: [],
            hybrid: [],
            even: [],
        };
    }
    const pct = Math.max(0, Math.min(50, Number(saveForFirstPct) || 0));
    const savedForFirst = pct > 0 ? Math.round(pool * (pct / 100) * 100) / 100 : 0;
    const distributablePool = Math.max(0, Math.round((pool - savedForFirst) * 100) / 100);

    const slicedBase = (Array.isArray(basePrizes) ? basePrizes : [])
        .slice(0, n)
        .map((v) => Math.max(0, Number(v) || 0));
    const baseSum = slicedBase.reduce((s, a) => s + a, 0);
    const activePrizes = baseSum > 0
        ? reconcileCentsToTarget(slicedBase.map((a) => (a / baseSum) * distributablePool), distributablePool, stacks)
        : [distributablePool];

    const totalChips = stacks.reduce((s, c) => s + Math.max(0, Number(c) || 0), 0);
    const even = reconcileEvenSplit(n, distributablePool, stacks);
    const icm = totalChips > 0
        ? calculateICM(stacks, activePrizes).map((r) => r.equity)
        : even;
    const chipChop = totalChips > 0
        ? calculateChipChop(stacks, activePrizes).map((r) => r.chop)
        : even;
    const hybrid = totalChips > 0
        ? reconcileCentsToTarget(icm.map((v, i) => ((v + (chipChop[i] ?? v)) / 2)), distributablePool, stacks)
        : even;

    return {
        totalPool: pool,
        savedForFirst,
        distributablePool,
        activePrizes,
        icm,
        chipChop,
        hybrid,
        even,
    };
}

function DealCalculator({ tournamentId, tournamentName, tournamentInfo, calcData, overrides, setToast, isClockPaused, clockToggleBusy, onToggleDealClock, onClose, onApplied }) {
    const [players, setPlayers] = useState(null);
    const [mode, setMode] = useState('icm');
    const [moneyInput, setMoneyInput] = useState('');
    const [saveForFirstPct, setSaveForFirstPct] = useState(0);
    const [customAmounts, setCustomAmounts] = useState({});
    const [applying, setApplying] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await commanderFetch(
                    `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,stats,stacks,entries`,
                    {}
                );
                const json = await readJson(res);
                if (cancelled) return;
                let remaining = [];
                if (!apiFailed(res, json)) {
                    const data = apiData(json);
                    remaining = asArray(data.entries)
                        .filter(e => ['active', 'seated', 'bagged'].includes(e.status))
                        .map(e => ({
                            entry_id: e.entry_id,
                            player_id: e.user_id || null,
                            name: e.player_name || 'Player',
                            chips: Math.max(0, Number(e.current_chips) || 0),
                            rebuy_count: Number(e.rebuy_count) || 0,
                            addon_taken: Boolean(e.addon_taken),
                            total_invested: e.total_invested != null ? Number(e.total_invested) : undefined
                        }));
                    if (remaining.length === 0) {
                        remaining = asArray(asObject(data.stats).player_stacks).map(p => ({
                            entry_id: null, player_id: null,
                            name: p.name || 'Player',
                            chips: Math.max(0, Number(p.chips) || 0)
                        }));
                    }
                }
                remaining.sort((a, b) => b.chips - a.chips);
                setPlayers(remaining);
                const slots = asArray(calcData?.calculated_payouts).filter(p => p.position <= remaining.length);
                const prefill = slots.reduce((sum, p) => sum + (overrides?.[p.position] !== undefined ? overrides[p.position] : (p.amount || 0)), 0);
                // A deal made again before 1st is decided splits the saved money too.
                const pool = prefill + (Number(calcData?.saved_for_first) || 0);
                setMoneyInput(pool > 0 ? String(Math.round(pool)) : '');
            } catch (err) {
                console.warn('Deal calc floor fetch:', err);
                if (!cancelled) setPlayers([]);
            }
        })();
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tournamentId]);

    const updatePlayerChips = (idx, raw) => {
        const clean = Math.max(0, parseInt(String(raw || '').replace(/[^0-9]/g, ''), 10) || 0);
        setPlayers(prev => (prev || []).map((p, i) => (i === idx ? { ...p, chips: clean } : p)));
        setCustomAmounts({});
    };

    const handleModeChange = (nextMode) => {
        setMode(nextMode);
        setCustomAmounts({});
    };

    const handleSavePctChange = (nextPct) => {
        setSaveForFirstPct(nextPct);
        setCustomAmounts({});
    };

    const n = players?.length || 0;
    const money = Math.max(0, Math.round((Number(moneyInput) || 0) * 100) / 100);
    const totalChips = (players || []).reduce((s, p) => s + (Number(p.chips) || 0), 0);

    const unifiedShares = useMemo(() => {
        if (!players || players.length === 0 || money <= 0) {
            return { totalPool: money, savedForFirst: 0, distributablePool: money, icm: [], chipChop: [], hybrid: [], even: [] };
        }
        const baseSlots = asArray(calcData?.calculated_payouts).filter(p => p.position <= players.length);
        const basePrizes = baseSlots.map(p => (overrides?.[p.position] !== undefined ? Number(overrides[p.position]) || 0 : (Number(p.amount) || 0)));
        const stacks = players.map(p => Math.max(0, Number(p.chips) || 0));
        return computeUnifiedDealShares({
            stacks,
            totalPool: money,
            basePrizes,
            saveForFirstPct,
        });
    }, [players, money, saveForFirstPct, calcData, overrides]);

    const reserve = unifiedShares.savedForFirst || 0;
    const chopAmount = unifiedShares.distributablePool ?? Math.max(0, Math.round((money - reserve) * 100) / 100);

    const dealDenomination = Math.max(1, Math.floor(Number(calcData?.denomination) || 1));
    const calculatedAmounts = useMemo(() => {
        if (n === 0 || money <= 0) return [];
        const base = mode === 'chip_chop'
            ? unifiedShares.chipChop
            : mode === 'hybrid'
                ? unifiedShares.hybrid
                : mode === 'even'
                    ? unifiedShares.even
                    : unifiedShares.icm;
        if (dealDenomination > 1 && base.length > 0) {
            return roundPayoutsToDenomination(base, Math.round(chopAmount), dealDenomination).amounts;
        }
        return base;
    }, [n, money, chopAmount, mode, unifiedShares, dealDenomination]);

    const amounts = (players || []).map((_, i) => (
        customAmounts[i] !== undefined ? customAmounts[i] : (calculatedAmounts[i] || 0)
    ));
    const hasCustomEdits = Object.keys(customAmounts).length > 0;
    const allocatedChopSum = Math.round(amounts.reduce((s, a) => s + (Number(a) || 0), 0) * 100) / 100;
    const poolVariance = Math.round((allocatedChopSum - chopAmount) * 100) / 100;
    const poolSumValid = money > 0 && Math.round(poolVariance * 100) === 0;

    const canApply = n > 0 && money > 0 && poolSumValid && !applying && players.every(p => p.entry_id);

    const printDealAgreement = () => {
        if (n === 0 || money <= 0) return;
        const pw = window.open('', '_blank', 'width=820,height=920');
        if (!pw) {
            setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print The Deal Sign-Off Sheet.' });
            return;
        }
        const modeLabel = DEAL_MODES.find(m => m.key === mode)?.label || 'Deal';
        const rowsHtml = players.map((p, i) => {
            const pct = totalChips > 0 ? ((p.chips / totalChips) * 100).toFixed(1) : (100 / n).toFixed(1);
            const agreed = amounts[i] || 0;
            const invested = entryTotalInvested(tournamentInfo, p);
            const w2g = assessW2G({ grossPayout: agreed, totalInvested: invested });
            return `<tr>
                <td class="num">${i + 1}</td>
                <td>${escapeHtml(p.name)}</td>
                <td class="num">${p.chips.toLocaleString()} (${pct}%)</td>
                <td class="num"><strong>$${agreed.toLocaleString()}</strong>${w2g.reportable ? '<div class="w2g">W-2G Required</div>' : ''}</td>
                <td class="sig"></td>
                <td class="date"></td>
            </tr>`;
        }).join('');

        pw.document.write(`<!DOCTYPE html><html><head><title>Tournament Deal Sign-Off Sheet</title>
<style>
@page { margin: 14mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 13px; line-height: 1.45; }
h1 { font-size: 20px; margin-bottom: 4px; }
.meta { font-size: 12px; color: #444; margin-bottom: 14px; }
.summary { display: flex; gap: 20px; padding: 10px 12px; border: 1px solid #333; margin-bottom: 14px; background: #f7f7f7; }
.summary div strong { display: block; font-size: 15px; }
table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
th, td { border: 1px solid #666; padding: 8px; text-align: left; vertical-align: middle; }
th { background: #e8e8e8; font-size: 12px; text-transform: uppercase; letter-spacing: 0.4px; }
td.num, th.num { text-align: right; }
td.sig { width: 28%; height: 42px; }
td.date { width: 14%; }
.w2g { font-size: 11px; color: #b91c1c; font-weight: bold; }
.terms { font-size: 12px; color: #333; margin-bottom: 24px; }
.td-sign { display: flex; gap: 24px; margin-top: 24px; }
.td-sign div { flex: 1; border-top: 1px solid #111; padding-top: 4px; font-size: 12px; }
</style></head><body>
<h1>Tournament Payout Deal Sign-Off Sheet</h1>
<div class="meta"><strong>${escapeHtml(tournamentName)}</strong> &middot; Method: ${escapeHtml(modeLabel)}${hasCustomEdits ? ' (Custom Adjusted)' : ''} &middot; ${escapeHtml(new Date().toLocaleString())}</div>
<div class="summary">
  <div><span>Players In Deal</span><strong>${n}</strong></div>
  <div><span>Total Pool Chopped</span><strong>$${chopAmount.toLocaleString()}</strong></div>
  ${reserve > 0 ? `<div><span>Saved For 1st (${saveForFirstPct}%)</span><strong>$${reserve.toLocaleString()}</strong></div>` : ''}
  <div><span>Grand Total</span><strong>$${money.toLocaleString()}</strong></div>
</div>
<table>
  <thead>
    <tr>
      <th class="num">#</th>
      <th>Player Name</th>
      <th class="num">Chip Count</th>
      <th class="num">Agreed Payout</th>
      <th>Player Signature</th>
      <th>Date / Time</th>
    </tr>
  </thead>
  <tbody>${rowsHtml}</tbody>
</table>
<p class="terms">By Signing Above, Each Player Agrees To The Prize Pool Distribution Shown Above As Full And Final Settlement Of The Chopped Prize Pool${reserve > 0 ? `, With $${reserve.toLocaleString()} (${saveForFirstPct}%) Saved To Be Played Out For 1st Place` : ''}. ${dealDenomination > 1 ? `Amounts Are Rounded To $${dealDenomination.toLocaleString()} Notes And Match Cage Payouts.` : 'Amounts Match Exact Cage Payouts.'} All Payouts Of $5,000 Or More Net Profit Are Subject To IRS W-2G Tax Reporting.</p>
<div class="td-sign">
  <div>Tournament Director Signature</div>
  <div>Floor / Cage Witness Signature</div>
  <div>Date &amp; Time</div>
</div>
</body></html>`);
        pw.document.close();
        setTimeout(() => { try { pw.print(); pw.close(); } catch { /* ignore */ } }, 350);
    };

    const applyDeal = async () => {
        if (!canApply) return;
        setApplying(true);
        try {
            const payouts = players.map((p, i) => ({
                entry_id: p.entry_id,
                player_id: p.player_id,
                player_name: p.name,
                chips: p.chips,
                position: i + 1,
                amount: amounts[i] || 0,
            }));
            // One request: the shares, what was agreed, and the money left to
            // play for are recorded together or refused together.
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    payouts,
                    deal_only: true,
                    denomination: dealDenomination,
                    deal: { mode, saved_for_first: reserve },
                }),
            });
            const json = await readJson(res);
            if (res.ok && json?.success) {
                const payload = apiData(json);
                const adj = asArray(payload.rounding_adjustments);
                if (payload.deal_recorded === false) {
                    setToast({ type: 'error', text: payload.message || 'The Deal Was Not Fully Recorded. Apply It Again.' });
                } else if (adj.length > 0) {
                    const denom = payload.denomination || 1;
                    const detail = adj
                        .map(a => `${ordinal(a.position)} ${formatMoney(a.from)} To ${formatMoney(a.to)}`)
                        .join(', ');
                    setToast({
                        type: 'warning',
                        text: `Deal Applied, Rounded To ${formatMoney(denom)} Notes: ${detail}. Tell The Table Before Paying.`
                    });
                } else {
                    setToast({ type: 'success', text: `Deal Applied. ${payload.updated ?? payouts.length} Payouts Saved.` });
                }
                await onApplied();
                onClose();
            } else {
                setToast({ type: 'error', text: extractError(json, 'Failed To Apply Deal.') });
            }
        } catch (err) {
            console.warn('Apply deal error:', err);
            setToast({ type: 'error', text: 'Failed To Apply Deal. Please Try Again.' });
        } finally {
            setApplying(false);
        }
    };

    return (
        <SatinDialog
            id="td-payouts-deal-calculator"
            open
            onDismiss={() => { if (!applying) onClose(); }}
            disableEscape={applying}
            labelledBy="td-deal-calculator-title"
            className="items-end sm:items-center justify-center p-0 sm:p-4"
            sheetClassName="w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col p-0 rounded-t-2xl sm:rounded-2xl"
        >
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-[#445E77]">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center">
                            <Handshake className="w-5 h-5 text-[#F2F7FF]" />
                        </div>
                        <div>
                            <h3 id="td-deal-calculator-title" className="text-lg font-bold text-white">Live ICM / Chip-Chop Deal Calculator</h3>
                            <p className="text-xs text-[#9FB3C8]">{n} Player{n === 1 ? '' : 's'} Remaining</p>
                        </div>
                    </div>
                        <SatinButton variant="secondary" onClick={onClose} disabled={applying} aria-label="Close Deal Calculator"
                            className="w-11 h-11 rounded-full flex items-center justify-center active:bg-[#0D192E]">
                            <X className="w-5 h-5 text-[#F2F7FF]" />
                        </SatinButton>
                </div>
                {onToggleDealClock && (
                    <div className="px-5 py-2.5 border-b border-[#445E77] flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-[#BDD0E2]">
                            {isClockPaused ? 'Clock Frozen For Deal Discussion' : 'Pause Tournament Clock While Negotiating Chop'}
                        </span>
                        <SatinButton
                            variant={isClockPaused ? 'primary' : 'danger'}
                            size="sm"
                            disabled={clockToggleBusy}
                            data-testid="deal-modal-clock-toggle"
                            onClick={onToggleDealClock}
                            className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-white text-xs font-bold flex items-center gap-1.5"
                        >
                            {clockToggleBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : isClockPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                            {isClockPaused ? 'Resume Clock' : 'Pause Clock For Deal Discussion'}
                        </SatinButton>
                    </div>
                )}

                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                    {players === null ? (
                        <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" /></div>
                    ) : n === 0 ? (
                        <p className="text-sm text-[#A9BDD1] text-center py-8">No Remaining Players Found</p>
                    ) : (
                        <>
                            {/* Mode Tabs */}
                            <div className="flex gap-2">
                                {DEAL_MODES.map(m => (
                                    <SatinButton variant={mode === m.key ? 'primary' : 'secondary'} key={m.key} onClick={() => handleModeChange(m.key)}
                                        className={`flex-1 min-h-[44px] py-2.5 rounded-xl text-sm font-medium ${mode === m.key
                                            ? 'text-white'
                                            : 'text-[#A9BDD1] active:bg-[#0D192E]'}`}>
                                        {m.label}
                                    </SatinButton>
                                ))}
                            </div>

                            {/* Pool Input & Save For 1st % Selector */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs text-[#9FB3C8] mb-1 block">Remaining Prize Pool ($)</label>
                                    <input type="number" value={moneyInput} onChange={e => { setMoneyInput(e.target.value); setCustomAmounts({}); }}
                                        placeholder="Amount"
                                        className="w-full bg-[#0D192E] border border-[#1E3A5F] rounded-xl px-4 py-2.5 text-white text-base font-bold text-center focus:outline-none focus:border-[#1054AE]" />
                                </div>
                                <div>
                                    <label className="text-xs text-[#9FB3C8] mb-1 block">Save For 1st % ({formatMoney(reserve)})</label>
                                    <div className="grid grid-cols-3 gap-1.5">
                                        {SAVE_FOR_FIRST_PRESETS.map((pct) => (
                                            <SatinButton
                                                key={pct}
                                                type="button"
                                                variant={saveForFirstPct === pct ? 'primary' : 'secondary'}
                                                onClick={() => handleSavePctChange(pct)}
                                                className="h-11 rounded-xl text-xs font-bold text-white"
                                            >
                                                {pct}%
                                            </SatinButton>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            {/* Live Pool-Sum Validation Pill */}
                            <div className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                                poolSumValid
                                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                                    : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]'
                            }`}>
                                <span className="text-xs font-bold">
                                    {poolSumValid
                                        ? `Pool Balanced: ${formatPrize(allocatedChopSum)} / ${formatPrize(chopAmount)}`
                                        : poolVariance > 0
                                            ? `Over Pool By ${formatPrize(poolVariance)} (Sum Must Equal ${formatPrize(chopAmount)})`
                                            : `Short Of Pool By ${formatPrize(Math.abs(poolVariance))} (Sum Must Equal ${formatPrize(chopAmount)})`}
                                </span>
                                {hasCustomEdits && (
                                    <button
                                        type="button"
                                        onClick={() => setCustomAmounts({})}
                                        className="text-xs font-semibold underline text-[#F2F7FF] flex-shrink-0"
                                    >
                                        Reset To Auto
                                    </button>
                                )}
                            </div>

                            {/* Results with editable stacks & custom deal amounts + W-2G badge */}
                            <div className="bg-[#0A1829] rounded-xl border border-[#1E3A5F] divide-y divide-[#0D192E]">
                                {players.map((p, i) => {
                                    const agreedAmt = amounts[i] || 0;
                                    const invested = entryTotalInvested(tournamentInfo, p);
                                    const rowW2g = assessW2G({ grossPayout: agreedAmt, totalInvested: invested });
                                    return (
                                        <div key={p.entry_id || `${p.name}-${i}`} className="px-3.5 py-3 flex items-center gap-3">
                                            <span className="w-7 h-7 rounded-full bg-[#0D192E] text-[#F2F7FF] flex items-center justify-center text-xs font-bold flex-shrink-0">{i + 1}</span>
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <p className="text-sm font-semibold text-[#F2F7FF] truncate">{p.name}</p>
                                                    {rowW2g.reportable && (
                                                        <span className="px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[10px] font-bold text-[#EF4444]">
                                                            W-2G
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="flex items-center gap-1.5 mt-1">
                                                    <input
                                                        type="number"
                                                        aria-label={`Chip Count For ${p.name}`}
                                                        value={p.chips}
                                                        onChange={e => updatePlayerChips(i, e.target.value)}
                                                        className="w-24 px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF] text-right font-mono"
                                                    />
                                                    <span className="text-xs text-[#9FB3C8]">
                                                        ({totalChips > 0 ? `${((p.chips / totalChips) * 100).toFixed(1)}%` : '0%'})
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="flex-shrink-0 w-28">
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    aria-label={`Deal Payout For ${p.name}`}
                                                    value={agreedAmt}
                                                    onChange={e => {
                                                        const parsed = Number(e.target.value);
                                                        const val = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : 0;
                                                        setCustomAmounts(prev => ({ ...prev, [i]: val }));
                                                    }}
                                                    className="w-full px-2 py-1.5 rounded-lg bg-[#0D192E] border border-[#1054AE]/50 text-sm font-bold text-[#F2F7FF] text-right font-mono"
                                                />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {reserve > 0 && (
                                <p className="text-xs text-[#F2F7FF]">
                                    Plus {formatMoney(reserve)} ({saveForFirstPct}%) Saved To Play For 1st Place. It Is Paid To Whoever Wins.
                                </p>
                            )}

                            <div className="flex items-center justify-between px-1">
                                <span className="text-sm text-[#A9BDD1]">Total{reserve > 0 ? ' (Chop + Saved For 1st)' : ''}</span>
                                <span className="text-base font-bold text-white">{formatMoney(allocatedChopSum + reserve)}</span>
                            </div>
                            <p className="text-xs text-[#9FB3C8] px-1">
                                {dealDenomination > 1
                                    ? `Rounded To $${dealDenomination.toLocaleString()} Notes. Amounts Match Cage Payouts.`
                                    : 'Amounts Match Exact Dollar Cage Payouts.'}
                            </p>

                            {!players.every(p => p.entry_id) && (
                                <p className="text-xs text-[#A9BDD1]">Entry Records Were Not Found For Every Player, So This Deal Can Be Calculated But Not Applied.</p>
                            )}
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="px-5 pb-5 pt-3 border-t border-[#445E77] space-y-2">
                    <SatinButton variant="secondary"
                        onClick={printDealAgreement}
                        disabled={n === 0 || money <= 0}
                        aria-label="Print Deal Agreement"
                        className="w-full min-h-[44px] py-2.5 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-40"
                    >
                        <Printer className="w-4 h-4" /> Print Deal Sign-Off Sheet
                    </SatinButton>
                    <div className="flex gap-3">
                        <SatinButton variant="secondary" onClick={onClose} disabled={applying}
                            className="flex-1 min-h-[44px] py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#0D192E]">Close</SatinButton>
                        <SatinButton variant="primary" onClick={applyDeal} disabled={!canApply}
                            className="flex-1 min-h-[44px] py-3 rounded-xl text-white font-bold active:scale-[0.98] transition-transform disabled:opacity-50 flex items-center justify-center gap-2">
                            {applying ? <><Loader2 className="w-4 h-4 animate-spin" /> Applying…</> : 'Apply Deal'}
                        </SatinButton>
                    </div>
                </div>
        </SatinDialog>
    );
}

function reconcileEvenSplit(count, totalPool, stacks) {
    if (count <= 0 || totalPool <= 0) return Array(Math.max(0, count)).fill(0);
    const targetCents = Math.round(totalPool * 100);
    const baseCents = Math.floor(targetCents / count);
    const cents = Array(count).fill(baseCents);
    let drift = targetCents - (baseCents * count);
    if (drift > 0) {
        const order = stacks
            .map((s, i) => ({ s: Number(s) || 0, i }))
            .sort((a, b) => b.s - a.s)
            .map(x => x.i);
        for (let k = 0; k < drift; k++) {
            cents[order[k % order.length]] += 1;
        }
    }
    return cents.map(c => c / 100);
}

function InlineDealCalculatorPanel({ tournamentId, tournamentName, entries, calcData, overrides, setToast, onOpenOfficialDealModal }) {
    const buildLivePlayers = useCallback(() => {
        const live = asArray(entries)
            .filter(e => !e.finish_position && ['active', 'seated', 'bagged'].includes(e.status))
            .map((e, idx) => ({
                id: String(e.id || `live-${idx}`),
                entry_id: e.id ? String(e.id) : null,
                player_id: e.player_id ? String(e.player_id) : null,
                name: entryPlayerName(e, undefined, `Player ${idx + 1}`),
                chips: Math.max(0, Number(e.current_chips) || 0)
            }))
            .sort((a, b) => b.chips - a.chips);
        if (live.length > 0) return live;
        return [
            { id: 'custom-1', entry_id: null, player_id: null, name: 'Player 1', chips: 100000 },
            { id: 'custom-2', entry_id: null, player_id: null, name: 'Player 2', chips: 100000 },
        ];
    }, [entries]);

    const computeDefaultPool = useCallback((playerCount) => {
        const slots = asArray(calcData?.calculated_payouts).filter(p => p.position <= Math.max(1, playerCount));
        const slotSum = slots.reduce((sum, p) => sum + (overrides?.[p.position] !== undefined ? Number(overrides[p.position]) || 0 : (Number(p.amount) || 0)), 0);
        const total = slotSum + (Number(calcData?.saved_for_first) || 0);
        if (total > 0) return Math.round(total * 100) / 100;
        return Math.round((Number(calcData?.prize_pool) || 0) * 100) / 100;
    }, [calcData, overrides]);

    const [rows, setRows] = useState(() => buildLivePlayers());
    const [poolInput, setPoolInput] = useState(() => String(computeDefaultPool(buildLivePlayers().length) || ''));
    const [copied, setCopied] = useState(false);

    // Cryptographically Signed ICM Chop Consent state (commander_tournament_chop_agreements)
    const [chopMethod, setChopMethod] = useState('icm');
    const [activeAgreement, setActiveAgreement] = useState(null);
    const [chopBusy, setChopBusy] = useState('');
    const [qrScanInputs, setQrScanInputs] = useState({});

    const loadChopAgreement = useCallback(async () => {
        if (!tournamentId) return;
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/chop-agreement`);
            const json = await readJson(res);
            if (res.ok && json?.success) {
                setActiveAgreement(apiData(json).active_agreement || null);
            }
        } catch {
            // Non-fatal
        }
    }, [tournamentId]);

    useEffect(() => {
        loadChopAgreement();
    }, [loadChopAgreement]);

    const handleResetToLive = () => {
        const live = buildLivePlayers();
        setRows(live);
        const defPool = computeDefaultPool(live.length);
        setPoolInput(defPool > 0 ? String(defPool) : '');
    };

    const handleUpdateRow = (idx, field, val) => {
        setRows(prev => prev.map((r, i) => {
            if (i !== idx) return r;
            if (field === 'chips') {
                const clean = Math.max(0, parseInt(String(val || '').replace(/[^0-9]/g, ''), 10) || 0);
                return { ...r, chips: clean };
            }
            return { ...r, [field]: val };
        }));
    };

    const handleAddPlayer = () => {
        setRows(prev => [...prev, { id: `custom-${Date.now()}`, entry_id: null, player_id: null, name: `Player ${prev.length + 1}`, chips: 0 }]);
    };

    const handleRemovePlayer = (idx) => {
        setRows(prev => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
    };

    const remainingPool = Math.max(0, Math.round((Number(poolInput) || 0) * 100) / 100);
    const stacks = useMemo(() => rows.map(r => Math.max(0, Number(r.chips) || 0)), [rows]);
    const totalChips = useMemo(() => stacks.reduce((s, c) => s + c, 0), [stacks]);

    const comparison = useMemo(() => {
        const n = rows.length;
        if (n === 0 || remainingPool <= 0) {
            return { items: [], icmSum: 0, chopSum: 0, hybridSum: 0, evenSum: 0, verified: false };
        }
        const baseSlots = asArray(calcData?.calculated_payouts).filter(p => p.position <= n);
        const basePrizes = baseSlots.map(p => (overrides?.[p.position] !== undefined ? Number(overrides[p.position]) || 0 : (Number(p.amount) || 0)));
        const unified = computeUnifiedDealShares({
            stacks,
            totalPool: remainingPool,
            basePrizes,
            saveForFirstPct: 0,
        });

        const items = rows.map((r, i) => ({
            ...r,
            chipPct: totalChips > 0 ? ((stacks[i] / totalChips) * 100) : (100 / n),
            icm: unified.icm[i] ?? 0,
            chop: unified.chipChop[i] ?? 0,
            hybrid: unified.hybrid[i] ?? 0,
            even: unified.even[i] ?? 0,
        }));

        const icmSum = Math.round(items.reduce((s, x) => s + x.icm, 0) * 100) / 100;
        const chopSum = Math.round(items.reduce((s, x) => s + x.chop, 0) * 100) / 100;
        const hybridSum = Math.round(items.reduce((s, x) => s + x.hybrid, 0) * 100) / 100;
        const evenSum = Math.round(items.reduce((s, x) => s + x.even, 0) * 100) / 100;
        const targetCents = Math.round(remainingPool * 100);
        const verified = targetCents > 0
            && Math.round(icmSum * 100) === targetCents
            && Math.round(chopSum * 100) === targetCents
            && Math.round(hybridSum * 100) === targetCents
            && Math.round(evenSum * 100) === targetCents;

        return { items, icmSum, chopSum, hybridSum, evenSum, verified };
    }, [rows, stacks, totalChips, remainingPool, calcData, overrides]);

    const handleProposeChopAgreement = async () => {
        if (!tournamentId || comparison.items.length < 2 || remainingPool <= 0 || chopBusy) return;
        setChopBusy('propose');
        try {
            const vector = comparison.items.map((item, idx) => ({
                position: idx + 1,
                entry_id: item.entry_id || item.id,
                player_id: item.player_id || null,
                player_name: item.name,
                chips: item.chips,
                amount: chopMethod === 'chip_chop'
                    ? item.chop
                    : chopMethod === 'hybrid'
                        ? item.hybrid
                        : chopMethod === 'custom'
                            ? item.even
                            : item.icm,
            }));
            const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/chop-agreement`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'propose',
                    deal_method: chopMethod,
                    distributable_pool: remainingPool,
                    left_to_play_amount: 0,
                    payout_vector: vector,
                }),
            });
            const json = await readJson(res);
            if (res.ok && json?.success) {
                const created = apiData(json).agreement;
                setActiveAgreement(created);
                setToast({ type: 'success', text: `Chop Agreement Minted (SHA-256 ${String(created?.agreement_hash || '').slice(0, 10)}). Collect Finalist Consents.` });
            } else {
                setToast({ type: 'error', text: extractError(json, 'Could Not Mint Chop Agreement.') });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error Minting Chop Agreement.' });
        } finally {
            setChopBusy('');
        }
    };

    const handleRecordFinalistConsent = async (slot) => {
        if (!tournamentId || !activeAgreement?.id || chopBusy) return;
        setChopBusy(`consent:${slot.entry_id}`);
        try {
            const qrCode = String(qrScanInputs[slot.entry_id] || '').trim();
            const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/chop-agreement`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'consent',
                    agreement_id: activeAgreement.id,
                    entry_id: slot.entry_id,
                    expected_hash: activeAgreement.agreement_hash,
                    ...(qrCode ? { qr_code: qrCode } : {}),
                }),
            });
            const json = await readJson(res);
            if (res.ok && json?.success) {
                setActiveAgreement(apiData(json).agreement);
                setToast({ type: 'success', text: `Recorded Signed Consent For ${slot.player_name}.` });
            } else {
                setToast({ type: 'error', text: extractError(json, 'Could Not Record Finalist Consent.') });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error Recording Consent.' });
        } finally {
            setChopBusy('');
        }
    };

    const handleLockChopAgreement = async () => {
        if (!tournamentId || !activeAgreement?.id || chopBusy) return;
        setChopBusy('lock');
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/chop-agreement`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'lock',
                    agreement_id: activeAgreement.id,
                    expected_hash: activeAgreement.agreement_hash,
                }),
            });
            const json = await readJson(res);
            if (res.ok && json?.success) {
                setActiveAgreement(apiData(json).agreement);
                broadcastChange('tournaments');
                setToast({ type: 'success', text: 'Player-Signed Chop Agreement Cryptographically Locked And Audited.' });
            } else {
                setToast({ type: 'error', text: extractError(json, 'Could Not Lock Chop Agreement.') });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error Locking Chop Agreement.' });
        } finally {
            setChopBusy('');
        }
    };

    const handleCopyOfficialDealSummary = async () => {
        if (comparison.items.length === 0 || remainingPool <= 0) return;
        const header = [
            `Official Deal Summary - ${tournamentName}`,
            `Remaining Prize Pool: ${formatPrize(remainingPool)} | Total Chips: ${totalChips.toLocaleString()} | Players: ${rows.length}`,
            ''
        ];
        const playerLines = comparison.items.map((item, idx) =>
            `${idx + 1}. ${item.name} (${item.chips.toLocaleString()} Chips, ${item.chipPct.toFixed(1)}%) -> ICM: ${formatPrize(item.icm)} | Chip-Chop: ${formatPrize(item.chop)} | Even Split: ${formatPrize(item.even)}`
        );
        const footer = [
            '',
            `Verified Totals (100% Pool): ICM ${formatPrize(comparison.icmSum)} | Chip-Chop ${formatPrize(comparison.chopSum)} | Even Split ${formatPrize(comparison.evenSum)}`
        ];
        const text = [...header, ...playerLines, ...footer].join('\n');
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
            } else if (typeof document !== 'undefined') {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
            setToast({ type: 'success', text: 'Official Deal Summary Copied To Clipboard.' });
        } catch {
            setToast({ type: 'error', text: 'Could Not Copy Official Deal Summary.' });
        }
    };

    return (
        <div className="border-t border-[#445E77] p-4 space-y-4 bg-[#0D192E]">
            {/* Pool Input + Reset Controls */}
            <div className="flex items-end gap-2 flex-wrap">
                <div className="flex-1 min-w-[160px]">
                    <label className="text-xs font-semibold text-[#9FB3C8] uppercase tracking-wider block mb-1">
                        Remaining Prize Pool ($)
                    </label>
                    <input
                        type="number"
                        value={poolInput}
                        onChange={e => setPoolInput(e.target.value)}
                        aria-label="Remaining Prize Pool"
                        className="w-full h-11 rounded-xl bg-[#132240] border border-[#445E77] px-3 text-base font-bold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                    />
                </div>
                <SatinButton variant="secondary"
                    type="button"
                    onClick={handleResetToLive}
                    className="h-11 px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#1E3A5F]"
                >
                    <RotateCcw className="w-3.5 h-3.5" /> Live Stacks
                </SatinButton>
                <SatinButton variant="secondary"
                    type="button"
                    onClick={handleAddPlayer}
                    className="h-11 px-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#1E3A5F]"
                >
                    <Plus className="w-3.5 h-3.5 text-[#F2F7FF]" /> Add Player
                </SatinButton>
            </div>

            {/* Editable Players & Side-By-Side Equity Comparison */}
            <div className="rounded-xl border border-[#1E3A5F] bg-[#0A1829] overflow-hidden">
                <div className="grid grid-cols-[1fr_5.2rem_5.2rem_5.2rem_5.2rem] gap-2 px-3 py-2 border-b border-[#1E3A5F] text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">
                    <span>Player &amp; Stack</span>
                    <span className="text-right text-[#F2F7FF]">ICM</span>
                    <span className="text-right text-[#F2F7FF]">Chip-Chop</span>
                    <span className="text-right text-[#F2F7FF]">Hybrid</span>
                    <span className="text-right text-[#F2F7FF]">Even</span>
                </div>

                <div className="divide-y divide-[#1E3A5F]">
                    {comparison.items.map((item, idx) => (
                        <div key={item.id} className="px-3 py-2.5 space-y-2">
                            <div className="grid grid-cols-[1fr_5.2rem_5.2rem_5.2rem_5.2rem] gap-2 items-center">
                                <div className="min-w-0 flex items-center gap-1.5">
                                    <input
                                        type="text"
                                        value={item.name}
                                        onChange={e => handleUpdateRow(idx, 'name', e.target.value)}
                                        aria-label={`Deal Player ${idx + 1} Name`}
                                        className="w-full min-w-0 bg-transparent text-sm font-semibold text-[#F2F7FF] focus:outline-none border-b border-transparent focus:border-[#1054AE] truncate"
                                    />
                                    {rows.length > 2 && (
                                        <button
                                            type="button"
                                            onClick={() => handleRemovePlayer(idx)}
                                            aria-label={`Remove ${item.name}`}
                                            className="p-1 text-[#9FB3C8] active:text-[#EF4444] flex-shrink-0"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    )}
                                </div>
                                <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                                    {formatPrize(item.icm)}
                                </span>
                                <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                                    {formatPrize(item.chop)}
                                </span>
                                <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                                    {formatPrize(item.hybrid)}
                                </span>
                                <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                                    {formatPrize(item.even)}
                                </span>
                            </div>
                            <div className="flex items-center gap-2">
                                <input
                                    type="number"
                                    value={item.chips}
                                    onChange={e => handleUpdateRow(idx, 'chips', e.target.value)}
                                    aria-label={`Inline Chip Stack For ${item.name}`}
                                    className="w-28 h-9 px-2.5 rounded-lg bg-[#132240] border border-[#445E77] text-xs font-bold text-white text-right font-mono focus:outline-none focus:border-[#1054AE]"
                                />
                                <span className="text-xs text-[#9FB3C8]">
                                    Chips ({item.chipPct.toFixed(1)}% Share)
                                </span>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Totals Verification Row */}
                <div className="grid grid-cols-[1fr_5.2rem_5.2rem_5.2rem_5.2rem] gap-2 px-3 py-2.5 border-t border-[#445E77] bg-[var(--cmd-surface-2)] items-center">
                    <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                        Total (100%)
                    </span>
                    <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                        {formatPrize(comparison.icmSum)}
                    </span>
                    <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                        {formatPrize(comparison.chopSum)}
                    </span>
                    <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                        {formatPrize(comparison.hybridSum)}
                    </span>
                    <span className="text-xs font-bold text-[#F2F7FF] text-right tabular-nums">
                        {formatPrize(comparison.evenSum)}
                    </span>
                </div>
            </div>

            {/* Pool Integrity Pill */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
                {comparison.verified ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5" /> 100% Pool Verified (Zero Rounding Drift)
                    </span>
                ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                        Enter Remaining Prize Pool And Stacks
                    </span>
                )}
                <span className="text-xs text-[#9FB3C8] font-mono">
                    {totalChips.toLocaleString()} Total Chips
                </span>
            </div>

            {/* Action Buttons */}
            <div className="grid grid-cols-2 gap-2">
                <SatinButton variant="primary"
                    type="button"
                    onClick={handleCopyOfficialDealSummary}
                    disabled={comparison.items.length === 0 || remainingPool <= 0}
                    className="min-h-[44px] px-3 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 active:bg-[#1E3A5F] disabled:opacity-40"
                >
                    {copied ? <Check className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4" />}
                    {copied ? 'Summary Copied' : 'Copy Official Deal Summary'}
                </SatinButton>
                <SatinButton variant="primary"
                    type="button"
                    onClick={onOpenOfficialDealModal}
                    className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-1.5 active:opacity-90"
                >
                    <Printer className="w-4 h-4" /> Apply / Print Agreement
                </SatinButton>
            </div>

            {/* Inline Cryptographically Signed Chop Consent Panel (commander_tournament_chop_agreements) */}
            <div
                data-testid="lock-player-signed-chop-panel"
                className="rounded-xl border border-[#1054AE]/60 bg-[#0A1829] p-3.5 space-y-3"
            >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                        <p className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                            Lock Player-Signed Chop Agreement
                        </p>
                        <p className="text-[11px] text-[#9FB3C8]">
                            SHA-256 Tamper-Evident Payout Vector + Per-Finalist Consent Timestamps &amp; Member QR Verification
                        </p>
                    </div>
                    {activeAgreement?.status && (
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase border ${
                            activeAgreement.status === 'locked'
                                ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                                : 'bg-[#132240] border-[#445E77] text-[#BDD0E2]'
                        }`}>
                            {activeAgreement.status === 'locked' ? 'Locked & Audited' : 'Pending Consent'}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    {[
                        { key: 'icm', label: 'ICM' },
                        { key: 'chip_chop', label: 'Chip-Chop' },
                        { key: 'hybrid', label: '50/50 Hybrid' },
                        { key: 'custom', label: 'Even Split' },
                    ].map((opt) => (
                        <SatinButton
                            key={opt.key}
                            type="button"
                            size="sm"
                            variant={chopMethod === opt.key ? 'primary' : 'secondary'}
                            onClick={() => setChopMethod(opt.key)}
                            className="min-h-[44px] px-2.5 text-xs font-bold"
                        >
                            {opt.label}
                        </SatinButton>
                    ))}
                    <SatinButton
                        type="button"
                        size="sm"
                        variant="primary"
                        data-testid="propose-chop-agreement-btn"
                        disabled={Boolean(chopBusy) || comparison.items.length < 2 || remainingPool <= 0}
                        onClick={handleProposeChopAgreement}
                        className="min-h-[44px] px-3 text-xs font-extrabold ml-auto"
                    >
                        {chopBusy === 'propose' ? 'Minting Hash...' : 'Mint Agreement Hash'}
                    </SatinButton>
                </div>

                {activeAgreement && (
                    <div className="space-y-2.5 pt-1 border-t border-[#1E3A5F]">
                        <div className="text-[11px] font-mono text-[#BDD0E2] break-all">
                            SHA-256: <span data-testid="chop-agreement-hash" className="text-[#F2F7FF] font-bold">{activeAgreement.agreement_hash}</span>
                        </div>
                        <div className="divide-y divide-[#1E3A5F] rounded-lg border border-[#1E3A5F] bg-[#0D192E]">
                            {asArray(activeAgreement.payout_vector).map((slot) => {
                                const consent = asArray(activeAgreement.player_consents).find(
                                    (c) => String(c?.entry_id) === String(slot.entry_id)
                                );
                                return (
                                    <div key={slot.entry_id} className="p-2.5 flex items-center justify-between gap-2 flex-wrap">
                                        <div className="min-w-0">
                                            <p className="text-xs font-bold text-[#F2F7FF] truncate">
                                                {slot.player_name} · {formatPrize(slot.amount)}
                                            </p>
                                            <p className="text-[10px] text-[#9FB3C8]">
                                                {consent
                                                    ? `Consented (${consent.method}) · ${new Date(consent.consented_at).toLocaleTimeString()}`
                                                    : 'Awaiting Player Consent / Card Scan'}
                                            </p>
                                        </div>
                                        {activeAgreement.status === 'pending' && !consent && (
                                            <div className="flex items-center gap-1.5">
                                                <input
                                                    type="text"
                                                    value={qrScanInputs[slot.entry_id] || ''}
                                                    onChange={(e) => setQrScanInputs((prev) => ({ ...prev, [slot.entry_id]: e.target.value }))}
                                                    placeholder="Optional Member QR"
                                                    aria-label={`Member QR For ${slot.player_name}`}
                                                    className="w-32 h-8 px-2 rounded bg-[#0A1829] border border-[#445E77] text-[11px] font-mono text-[#F2F7FF]"
                                                />
                                                <SatinButton
                                                    type="button"
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={Boolean(chopBusy)}
                                                    data-testid={`consent-chop-btn-${slot.entry_id}`}
                                                    onClick={() => handleRecordFinalistConsent(slot)}
                                                    className="min-h-[44px] px-2.5 text-[11px] font-bold"
                                                >
                                                    Confirm Consent
                                                </SatinButton>
                                            </div>
                                        )}
                                        {consent && (
                                            <span className="px-2 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF]">
                                                Signed
                                            </span>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                        {activeAgreement.status === 'pending' && (
                            <SatinButton
                                type="button"
                                variant="primary"
                                disabled={
                                    Boolean(chopBusy)
                                    || !asArray(activeAgreement.payout_vector).every((slot) =>
                                        asArray(activeAgreement.player_consents).some((c) => String(c?.entry_id) === String(slot.entry_id))
                                    )
                                }
                                data-testid="lock-chop-agreement-btn"
                                onClick={handleLockChopAgreement}
                                className="w-full min-h-[44px] rounded-xl text-xs font-extrabold text-white"
                            >
                                {chopBusy === 'lock' ? 'Locking Agreement...' : 'Lock Player-Signed Chop Agreement'}
                            </SatinButton>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
