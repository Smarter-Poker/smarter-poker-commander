/**
 * Tournament Season Leaderboards
 * /commander/tournament-leaderboards
 * Create, edit, activate/deactivate season points leaderboards,
 * inspect per-player event history drilldowns, print standings, and export CSV.
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
    Trophy, Plus, Loader2, ChevronDown, Check, Power, Medal, Edit2, Download, Printer, X
} from 'lucide-react';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import { endOfYearKey, formatDateKey, isDateKey } from '../../src/lib/commander/businessDate';
import { downloadCsv, openPrintReport } from '../../src/lib/commander/reportExport';
import { useBusinessToday } from '../../src/hooks/useVenueTimeZone';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { calculateDynamicPoyPoints } from '../../src/lib/commander/tournamentOperationsWave3';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const POY_FORMULA_OPTIONS = [
    { id: 'wsop_gpi', label: 'WSOP / GPI Weighted', desc: 'Log(Buy-In) × √(Entries) ÷ √(Finish)' },
    { id: 'cardplayer', label: 'CardPlayer Weighted', desc: 'Buy-In Tier × √(Entries) ÷ Finish^0.7' },
    { id: 'fixed_rank', label: 'Fixed Rank Table', desc: 'Static Points By Finishing Place' },
];

const SeriesPoyPanel = dynamic(
    () => import('../../src/components/commander/tournaments/SeriesPoyPanel'),
    { ssr: false }
);

const DEFAULT_STRUCTURE = [
    { position: 1, points: 100 },
    { position: 2, points: 75 },
    { position: 3, points: 60 },
    { position: 4, points: 50 },
    { position: 5, points: 40 },
    { position: 6, points: 35 },
    { position: 7, points: 30 },
    { position: 8, points: 25 },
    { position: 9, points: 20 },
    { position: 10, points: 15 }
];

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function formatDate(ts) {
    if (!ts) return '--';
    if (isDateKey(String(ts).slice(0, 10)) && String(ts).length <= 10) {
        return formatDateKey(ts, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '--';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function TournamentLeaderboards() {
    useEffect(() => { busEmit.sessionStart('commander-tournament-leaderboards'); }, []);
    const router = useRouter();
    const { requestConfirm, ConfirmDialog } = useConfirmAction();

    const [staff, setStaff] = useState(null);
    const [boards, setBoards] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [expandedId, setExpandedId] = useState(null);
    const [detailByBoard, setDetailByBoard] = useState({});
    const [detailLoadingId, setDetailLoadingId] = useState(null);
    const [expandedPlayerKey, setExpandedPlayerKey] = useState(null);

    const [showCreate, setShowCreate] = useState(false);
    const [activeTab, setActiveTab] = useState('seasons');
    const [editingBoardId, setEditingBoardId] = useState(null);
    const [toast, setToast] = useState(null);

    useEffect(() => {
        if (router.query.tab === 'poy') {
            setActiveTab('poy');
        }
    }, [router.query.tab]);

    const [form, setForm] = useState({
        name: '',
        season_start: '',
        season_end: '',
        point_for_entry: '1',
        poy_formula: 'wsop_gpi',
        structure: DEFAULT_STRUCTURE.map(s => ({ ...s })),
        is_active: true
    });

    // Wave 3 Dynamic POY Points Formula Selector + Live Preview
    const [poyFormula, setPoyFormula] = useState('wsop_gpi');
    const [poyPreviewEntries, setPoyPreviewEntries] = useState(80);
    const [poyPreviewBuyin, setPoyPreviewBuyin] = useState(300);

    const poyPreviewRows = useMemo(() => (
        Array.from({ length: 10 }, (_, idx) => {
            const pos = idx + 1;
            const pts = calculateDynamicPoyPoints({
                finishPosition: pos,
                totalEntries: poyPreviewEntries,
                buyinAmount: poyPreviewBuyin,
                formula: poyFormula,
                customTable: form.structure,
            });
            return { position: pos, points: pts };
        })
    ), [poyFormula, poyPreviewEntries, poyPreviewBuyin, form.structure]);

    const today = useBusinessToday();
    useEffect(() => {
        if (!today || editingBoardId) return;
        setForm(f => ({
            ...f,
            season_start: f.season_start || today,
            season_end: f.season_end || endOfYearKey(today),
        }));
    }, [today, editingBoardId]);

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(t);
    }, [toast]);

    useEffect(() => {
        const raw = getStaffSession();
        if (!raw) { router.push('/commander/login').catch(() => {}); return; }
        try {
            const s = JSON.parse(raw);
            if (!s?.venue_id) { router.push('/commander/login').catch(() => {}); return; }
            setStaff(s);
        } catch {
            router.push('/commander/login').catch(() => {});
        }
    }, [router]);

    const fetchBoards = useCallback(async (signal = undefined) => {
        try {
            const res = await commanderFetch(
                '/api/commander/tournaments/leaderboards',
                signal ? { signal } : {}
            );
            const json = await readJson(res);
            if (signal?.aborted) return;
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Leaderboards'));
                return;
            }
            setLoadError(null);
            setBoards(asArray(apiData(json).leaderboards));
        } catch (err) {
            if (err?.name === 'AbortError') return;
            console.warn('Fetch leaderboards error:', err);
            setLoadError('Could Not Load Leaderboards');
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!staff) return;
        const c = new AbortController();
        fetchBoards(c.signal);
        return () => c.abort();
    }, [staff, fetchBoards]);

    useCommanderSync(staff?.venue_id || '', () => { fetchBoards(); }, { entities: ['tournaments'] });

    // Fetch per-player event-history breakdown when expanding a season (P1-06)
    const fetchBoardDetail = useCallback(async (boardId) => {
        setDetailLoadingId(boardId);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/leaderboards/${boardId}`);
            const json = await readJson(res);
            if (!apiFailed(res, json)) {
                setDetailByBoard(prev => ({ ...prev, [boardId]: asArray(apiData(json).standings) }));
            }
        } catch (err) {
            console.warn('Fetch board detail error:', err);
        } finally {
            setDetailLoadingId(null);
        }
    }, []);

    const toggleExpandBoard = (boardId) => {
        if (expandedId === boardId) {
            setExpandedId(null);
            setExpandedPlayerKey(null);
        } else {
            setExpandedId(boardId);
            setExpandedPlayerKey(null);
            fetchBoardDetail(boardId);
        }
    };

    // Scan Player QR Card to Spotlight Their Season Points Rank & Expand Event Breakdown
    useEffect(() => {
        if (!staff?.venue_id) return undefined;
        const onHardwareScan = async (event) => {
            if (event?.defaultPrevented) return;
            const parsed = event?.detail;
            if (!isMemberCardScan(parsed)) return;
            const code = parsed.code || parsed.raw;
            if (!code) return;
            event.preventDefault();
            try {
                const res = await commanderFetch('/api/commander/members/scan', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ qr_code: code, venue_id: staff.venue_id, record_visit: false }),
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
                const targetBoard = boards.find((b) => b.id === expandedId)
                    || boards.find((b) => b.is_active)
                    || boards[0];
                if (!targetBoard) {
                    playScanTone('alert');
                    setToast({ type: 'error', text: 'No Season Leaderboards Found' });
                    return;
                }
                let standings = detailByBoard[targetBoard.id] || asArray(targetBoard.standings);
                if (!detailByBoard[targetBoard.id]) {
                    try {
                        const dRes = await commanderFetch(`/api/commander/tournaments/leaderboards/${targetBoard.id}`);
                        const dJson = await readJson(dRes);
                        if (!apiFailed(dRes, dJson)) {
                            standings = asArray(apiData(dJson).standings);
                            setDetailByBoard((prev) => ({ ...prev, [targetBoard.id]: standings }));
                        }
                    } catch { /* fallback to existing standings */ }
                }
                setActiveTab('seasons');
                setExpandedId(targetBoard.id);
                const match = standings.find((r) => (
                    (r.player_id && targetIds.has(String(r.player_id))) ||
                    (normName && String(r.player_name || '').trim().toLowerCase() === normName)
                ));
                if (match) {
                    playScanTone('success');
                    setExpandedPlayerKey(`${targetBoard.id}-${match.player_id || match.player_name}`);
                    recordScanTelemetry({
                        venueId: staff.venue_id,
                        eventType: 'league_qr_scan',
                        message: `Leaderboard QR Lookup: ${fullName} (#${match.rank || '-'})`,
                        memberId: member.id,
                    });
                    setToast({
                        type: 'success',
                        text: `${fullName}: Rank #${match.rank || '-'} · ${Number(match.total_points || match.points || 0).toLocaleString()} Pts (${targetBoard.name})`,
                    });
                } else {
                    playScanTone('alert');
                    setToast({ type: 'error', text: `${fullName} Has No Recorded Points On ${targetBoard.name} Yet` });
                }
            } catch {
                playScanTone('error');
                setToast({ type: 'error', text: 'Could Not Look Up Leaderboard Standing' });
            }
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [staff?.venue_id, boards, expandedId, detailByBoard]);

    // ── Structure editing ─────────────────────────────────────────────────
    const setStructurePoints = (index, value) => {
        setForm(prev => {
            const next = prev.structure.map((s, i) =>
                i === index ? { ...s, points: value === '' ? '' : Number(value) } : s
            );
            return { ...prev, structure: next };
        });
    };

    const addPlace = () => {
        setForm(prev => ({
            ...prev,
            structure: [...prev.structure, { position: prev.structure.length + 1, points: 0 }]
        }));
    };

    const removePlace = () => {
        setForm(prev => ({
            ...prev,
            structure: prev.structure.length > 1 ? prev.structure.slice(0, -1) : prev.structure
        }));
    };

    const openCreateForm = () => {
        setEditingBoardId(null);
        setForm({
            name: '',
            season_start: today || '',
            season_end: today ? endOfYearKey(today) : '',
            point_for_entry: '1',
            poy_formula: poyFormula,
            structure: DEFAULT_STRUCTURE.map(s => ({ ...s })),
            is_active: true
        });
        setShowCreate(true);
    };

    const openEditForm = (board) => {
        setEditingBoardId(board.id);
        const struct = Array.isArray(board.point_structure) && board.point_structure.length > 0
            ? board.point_structure.map((s, idx) => ({ position: s.position || idx + 1, points: s.points ?? 0 }))
            : DEFAULT_STRUCTURE.map(s => ({ ...s }));
        setForm({
            name: board.name || '',
            season_start: String(board.season_start || '').slice(0, 10),
            season_end: String(board.season_end || '').slice(0, 10),
            point_for_entry: String(board.point_for_entry ?? 1),
            poy_formula: board.poy_formula || board.settings?.poy_formula || poyFormula,
            structure: struct,
            is_active: Boolean(board.is_active)
        });
        setShowCreate(true);
    };

    // ── Create OR Update Season (P1-06) ───────────────────────────────────
    const saveSeason = async () => {
        if (busy || busyRef.current) return;
        if (!form.name.trim()) {
            setToast({ type: 'error', text: 'Season Name Is Required.' });
            return;
        }
        if (!form.season_start || !form.season_end) {
            setToast({ type: 'error', text: 'Season Start And Season End Are Required.' });
            return;
        }
        if (new Date(form.season_end) < new Date(form.season_start)) {
            setToast({ type: 'error', text: 'Season End Must Not Be Before Season Start.' });
            return;
        }

        busyRef.current = true;
        setBusy(true);
        try {
            const isEdit = Boolean(editingBoardId);
            const url = isEdit
                ? `/api/commander/tournaments/leaderboards/${editingBoardId}`
                : '/api/commander/tournaments/leaderboards';
            const res = await commanderFetch(url, {
                method: isEdit ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: form.name.trim(),
                    season_start: form.season_start,
                    season_end: form.season_end,
                    point_for_entry: Number(form.point_for_entry) || 0,
                    poy_formula: form.poy_formula || poyFormula,
                    point_structure: form.structure.map((s, i) => ({
                        position: s.position || i + 1,
                        points: Number(s.points) || 0
                    })),
                    is_active: form.is_active
                })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, isEdit ? 'Failed To Update The Season.' : 'Failed To Create The Season.') });
                return;
            }
            setToast({
                type: 'success',
                text: isEdit ? `Season "${form.name.trim()}" Updated.` : `Season "${form.name.trim()}" Created.`
            });
            setShowCreate(false);
            setEditingBoardId(null);
            broadcastChange('tournaments');
            await fetchBoards();
        } catch (err) {
            console.warn('Save season error:', err);
            setToast({ type: 'error', text: 'Failed To Save The Season.' });
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    // ── Activate / Deactivate (ConfirmDialog before deactivating active season) ──
    const runToggleActive = async (board) => {
        if (busy || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/leaderboards/${board.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ is_active: !board.is_active })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Update The Season.') });
                return;
            }
            setToast({
                type: 'success',
                text: board.is_active
                    ? 'Season Deactivated. New Finishes Will Not Score Into It.'
                    : 'Season Activated. New Finishes Score Into It Automatically.'
            });
            broadcastChange('tournaments');
            await fetchBoards();
        } catch (err) {
            console.warn('Toggle season error:', err);
            setToast({ type: 'error', text: 'Failed To Update The Season.' });
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const toggleActive = (board) => {
        if (board.is_active) {
            requestConfirm(
                `Deactivate "${board.name}"? New Tournament Finishes Will Stop Scoring Into This Season.`,
                () => runToggleActive(board),
                { confirmLabel: 'Deactivate', variant: 'warning' }
            );
            return;
        }
        runToggleActive(board);
    };

    // ── CSV Export & Print Standings (P1-06) ──────────────────────────────
    const exportBoardCsv = (board, rows) => {
        if (!rows || rows.length === 0) {
            setToast({ type: 'error', text: 'No Standings Data To Export.' });
            return;
        }
        const headers = ['Rank', 'Player Name', 'Total Points', 'Events Played', 'Best Finish'];
        const csvRows = rows.map(r => [
            r.rank ?? '',
            r.player_name || 'Player',
            r.total_points ?? 0,
            r.events_played ?? 0,
            r.best_finish ?? ''
        ]);
        downloadCsv({
            filename: `${String(board.name || 'leaderboard').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-standings.csv`,
            headers,
            rows: csvRows
        });
        setToast({ type: 'success', text: 'Leaderboard CSV Exported.' });
    };

    const printBoard = (board, rows) => {
        const list = Array.isArray(rows) ? rows : [];
        const opened = openPrintReport({
            title: board.name || 'Season Leaderboard',
            subtitle: `${formatDate(board.season_start)} To ${formatDate(board.season_end)} - ${list.length} Players`,
            venueName: staff?.venue_name || '',
            sections: [
                {
                    title: 'Standings',
                    headers: ['Rank', 'Player', 'Events', 'Best Finish', 'Points'],
                    rows: list.map(r => [
                        r.rank ?? '',
                        r.player_name || 'Player',
                        (r.events_played || 0).toLocaleString(),
                        r.best_finish ? `#${r.best_finish}` : '--',
                        (r.total_points || 0).toLocaleString()
                    ])
                }
            ]
        });
        if (!opened) {
            setToast({ type: 'error', text: 'Allow Pop-Ups To Print Standings.' });
        }
    };

    const activeCount = boards.filter(b => b.is_active).length;

    if (!staff) {
        return (
            <CommanderLayout title="Tournament Leaderboards" backHref="/commander/dashboard?card=tournaments">
                <SEOHead title="Commander - Tournament Leaderboards" description="Club Commander Poker Room Management Tool." noindex={true} />
                <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
                    <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title="Tournament Leaderboards" backHref="/commander/dashboard?card=tournaments">
            <SEOHead
                title="Commander - Tournament Leaderboards"
                description="Club Commander Poker Room Management Tool."
                noindex={true}
            />
            <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans pb-16">

                <PageBar
                    title="Tournament Leaderboards"
                    summary="Season Points From Tournament Finishes. Points Are Awarded Automatically When A Tournament Is Finalized. Click Any Player Row To View Their Event Breakdown, Edit Season Rules, Or Export CSV."
                    className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
                    innerClassName="max-w-3xl mx-auto"
                >
                    <div className="flex items-center gap-2 flex-shrink-0">
                        <SatinButton variant={activeTab === 'poy' ? 'primary' : 'secondary'}
                            type="button"
                            onClick={() => setActiveTab(activeTab === 'poy' ? 'seasons' : 'poy')}
                            className={`h-11 px-3.5 rounded-xl text-sm font-semibold flex items-center gap-2 border flex-shrink-0 ${
                                activeTab === 'poy'
                                    ? 'border-[#1054AE] text-[#FFFFFF]'
                                    : 'border-[#2A4560] text-[#F2F7FF] hover:text-[#FFFFFF]'
                            }`}
                        >
                            <Trophy className="w-4 h-4" />
                            Series POY Engine
                        </SatinButton>
                        {activeTab === 'seasons' && (
                            <SatinButton variant="primary"
                                onClick={() => (showCreate ? (setShowCreate(false), setEditingBoardId(null)) : openCreateForm())}
                                className="h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center gap-2 active:opacity-90 flex-shrink-0"
                            >
                                {showCreate ? <><X className="w-4 h-4" /> Close</> : <><Plus className="w-4 h-4" /> New Season</>}
                            </SatinButton>
                        )}
                    </div>
                </PageBar>

                <div className="max-w-3xl mx-auto px-4 py-4 space-y-4">

                    {/* Mode Switcher Tabs */}
                    <div className="flex items-center gap-2 bg-[#0A1829] border border-[#2A4560] rounded-xl p-1.5 print:hidden">
                        <SatinButton variant={activeTab === 'seasons' ? 'primary' : 'secondary'}
                            type="button"
                            onClick={() => setActiveTab('seasons')}
                            className={`flex-1 min-h-[44px] sm:min-h-[40px] px-3 rounded-lg text-xs font-bold transition-colors ${
                                activeTab === 'seasons'
                                    ? 'text-[#FFFFFF]'
                                    : 'text-[#BDD0E2] hover:text-[#FFFFFF]'
                            }`}
                        >
                            Season Leaderboards
                        </SatinButton>
                        <SatinButton variant={activeTab === 'poy' ? 'primary' : 'secondary'}
                            type="button"
                            onClick={() => setActiveTab('poy')}
                            className={`flex-1 min-h-[44px] sm:min-h-[40px] px-3 rounded-lg text-xs font-bold transition-colors ${
                                activeTab === 'poy'
                                    ? 'text-[#FFFFFF]'
                                    : 'text-[#BDD0E2] hover:text-[#FFFFFF]'
                            }`}
                        >
                            Series POY Engine
                        </SatinButton>
                    </div>

                    {activeTab === 'poy' ? (
                        <SeriesPoyPanel
                            venueId={staff.venue_id}
                            venueName={staff.venue_name || ''}
                        />
                    ) : (
                    <>

                    {loadError && <LoadError message={loadError} onRetry={() => fetchBoards()} />}

                    {activeCount === 0 && !loading && !loadError && (
                        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3">
                            <p className="text-xs text-[#F2F7FF] font-medium">
                                No Active Season. Create Or Activate One So Finishes Start Scoring.
                            </p>
                        </div>
                    )}

                    {/* Dynamic POY Points Formula Selector & Live Preview */}
                    <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div>
                                <h2 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                                    Dynamic POY Points Formula Engine
                                </h2>
                                <p className="text-xs text-[#A9BDD1] mt-0.5">
                                    Compare WSOP / GPI Weighted, CardPlayer Weighted, And Fixed Rank Points Live Before Saving A Season.
                                </p>
                            </div>
                            {showCreate && (
                                <SatinButton
                                    size="sm"
                                    variant="primary"
                                    onClick={() => {
                                        setForm((prev) => ({
                                            ...prev,
                                            poy_formula: poyFormula,
                                            structure: poyPreviewRows.map((r) => ({ position: r.position, points: Math.round(r.points) })),
                                        }));
                                        setToast({ type: 'success', text: 'Applied Formula Preview To Season Form.' });
                                    }}
                                >
                                    Apply To Season Form
                                </SatinButton>
                            )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            {POY_FORMULA_OPTIONS.map((opt) => (
                                <SatinButton
                                    key={opt.id}
                                    variant={poyFormula === opt.id ? 'primary' : 'secondary'}
                                    onClick={() => {
                                        setPoyFormula(opt.id);
                                        setForm((prev) => ({ ...prev, poy_formula: opt.id }));
                                    }}
                                    className="flex-col items-start text-left p-2.5 h-auto"
                                >
                                    <span className="text-xs font-bold text-[#F2F7FF]">{opt.label}</span>
                                    <span className="text-[11px] text-[#A9BDD1] font-normal mt-0.5">{opt.desc}</span>
                                </SatinButton>
                            ))}
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <label className="block space-y-1">
                                <span className="text-[11px] uppercase font-semibold text-[#A9BDD1]">Sample Field Entries</span>
                                <input
                                    type="number"
                                    min="2"
                                    max="5000"
                                    value={poyPreviewEntries}
                                    onChange={(e) => setPoyPreviewEntries(Math.max(2, Number(e.target.value) || 2))}
                                    className="w-full px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="text-[11px] uppercase font-semibold text-[#A9BDD1]">Sample Buy-In ($)</span>
                                <input
                                    type="number"
                                    min="1"
                                    max="250000"
                                    value={poyPreviewBuyin}
                                    onChange={(e) => setPoyPreviewBuyin(Math.max(1, Number(e.target.value) || 1))}
                                    className="w-full px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                                />
                            </label>
                        </div>

                        <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 text-center">
                            {poyPreviewRows.map((row) => (
                                <div key={row.position} className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                                    <div className="text-[10px] text-[#A9BDD1] font-semibold">#{row.position}</div>
                                    <div className="text-xs font-bold text-[#F2F7FF] mt-0.5">{row.points}</div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Create / Edit Season Form */}
                    {showCreate && (
                        <div className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-4 space-y-4">
                            <h2 className="text-sm font-bold text-white">
                                {editingBoardId ? 'Edit Season' : 'Create Season'}
                            </h2>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Season Name</label>
                                <input
                                    type="text"
                                    value={form.name}
                                    onChange={e => setForm({ ...form, name: e.target.value })}
                                    placeholder="Fall Points Race"
                                    className="w-full h-12 px-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Season Start</label>
                                    <input
                                        type="date"
                                        value={form.season_start}
                                        onChange={e => setForm({ ...form, season_start: e.target.value })}
                                        className="w-full h-12 px-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE]"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Season End</label>
                                    <input
                                        type="date"
                                        value={form.season_end}
                                        onChange={e => setForm({ ...form, season_end: e.target.value })}
                                        className="w-full h-12 px-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE]"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">Points Per Entry</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={form.point_for_entry}
                                        onChange={e => setForm({ ...form, point_for_entry: e.target.value })}
                                        className="w-full h-12 px-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE]"
                                    />
                                    <p className="text-xs text-[#BDD0E2] mt-1">Awarded To Every Scored Finisher</p>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] uppercase tracking-wider mb-1">
                                        {editingBoardId ? 'Season Status' : 'Activate On Create'}
                                    </label>
                                    <SatinButton variant={form.is_active ? 'primary' : 'secondary'}
                                        onClick={() => setForm({ ...form, is_active: !form.is_active })}
                                        className={`w-full h-12 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 ${form.is_active ? 'text-white' : 'text-[#BDD0E2]'}`}
                                    >
                                        {form.is_active ? <Check className="w-4 h-4" /> : <Power className="w-4 h-4" />}
                                        {form.is_active ? 'Active' : 'Inactive'}
                                    </SatinButton>
                                    <p className="text-xs text-[#BDD0E2] mt-1">Deactivates Any Other Active Season</p>
                                </div>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <label className="text-xs text-[#BDD0E2] uppercase tracking-wider">Points By Finishing Position</label>
                                    <div className="flex gap-2">
                                        <SatinButton variant="secondary"
                                            onClick={removePlace}
                                            className="h-11 sm:h-10 px-3 rounded-xl text-[#F2F7FF] text-xs font-medium active:bg-[#1B3753]"
                                        >
                                            Remove Place
                                        </SatinButton>
                                        <SatinButton variant="secondary"
                                            onClick={addPlace}
                                            className="h-11 sm:h-10 px-3 rounded-xl text-[#F2F7FF] text-xs font-medium active:bg-[#1B3753]"
                                        >
                                            Add Place
                                        </SatinButton>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    {form.structure.map((slot, i) => (
                                        <div key={slot.position || i} data-search-shell="" className="flex items-center gap-2 bg-[#071420] border border-[#445E77] rounded-xl px-3 h-12">
                                            <span className="text-xs text-[#BDD0E2] w-10 flex-shrink-0">
                                                #{slot.position || i + 1}
                                            </span>
                                            <input
                                                type="number"
                                                min="0"
                                                value={slot.points}
                                                onChange={e => setStructurePoints(i, e.target.value)}
                                                className="flex-1 min-w-0 bg-transparent text-[#F2F7FF] text-sm text-right focus:outline-none"
                                            />
                                            <span className="text-xs text-[#BDD0E2] flex-shrink-0">Pts</span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="flex gap-2">
                                <SatinButton variant="secondary"
                                    onClick={() => { setShowCreate(false); setEditingBoardId(null); }}
                                    disabled={busy}
                                    className="flex-1 h-12 rounded-xl text-[#F2F7FF] text-sm font-bold active:bg-[#1B3753] disabled:opacity-50"
                                >
                                    Cancel
                                </SatinButton>
                                <SatinButton variant="primary"
                                    onClick={saveSeason}
                                    disabled={busy}
                                    className="flex-1 h-12 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
                                >
                                    {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : editingBoardId ? <Check className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                                    {editingBoardId ? 'Save Changes' : 'Create Season'}
                                </SatinButton>
                            </div>
                        </div>
                    )}

                    {/* Board List */}
                    {loading ? (
                        <div className="flex items-center justify-center py-20">
                            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                        </div>
                    ) : !loadError && boards.length === 0 ? (
                        <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-8 text-center">
                            <Trophy className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
                            <p className="text-[#BDD0E2] text-sm">No Seasons Yet</p>
                            <p className="text-[#BDD0E2] text-xs mt-1">Create One To Start Tracking Tournament Points.</p>
                        </div>
                    ) : boards.map(board => {
                        const isExpanded = expandedId === board.id;
                        const detailedRows = detailByBoard[board.id];
                        const standings = detailedRows || asArray(board.standings);

                        return (
                            <div
                                key={board.id}
                                className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden"
                                style={{ borderLeft: `4px solid ${board.is_active ? '#1054AE' : '#2A4560'}` }}
                            >
                                <div className="p-4 flex items-center gap-2 flex-wrap">
                                    <button
                                        onClick={() => toggleExpandBoard(board.id)}
                                        className="flex-1 min-w-[200px] px-3 py-2 text-left"
                                    >
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <h3 className="text-base font-semibold text-white truncate">{board.name}</h3>
                                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0 ${board.is_active ? 'bg-[#1054AE]/15 text-[#F2F7FF]' : 'bg-[#132A42] text-[#BDD0E2]'}`}>
                                                {board.is_active ? 'Active' : 'Inactive'}
                                            </span>
                                        </div>
                                        <p className="text-xs text-[#BDD0E2] mt-0.5">
                                            {formatDate(board.season_start)} To {formatDate(board.season_end)},
                                            {' '}{(board.point_for_entry || 0).toLocaleString()} Per Entry,
                                            {' '}{standings.length.toLocaleString()} Player{standings.length === 1 ? '' : 's'}
                                        </p>
                                    </button>
                                    <SatinButton variant="secondary"
                                        onClick={() => openEditForm(board)}
                                        disabled={busy}
                                        title="Edit Season"
                                        aria-label="Edit Season"
                                        className="h-11 px-3 rounded-xl text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 flex-shrink-0"
                                    >
                                        <Edit2 className="w-3.5 h-3.5" /> Edit
                                    </SatinButton>
                                    <SatinButton variant={board.is_active ? 'danger' : 'primary'}
                                        onClick={() => toggleActive(board)}
                                        disabled={busy}
                                        className={`h-11 px-3 rounded-xl text-xs font-bold flex-shrink-0 disabled:opacity-50 ${board.is_active ? 'text-[#EF4444]' : 'text-white'}`}
                                    >
                                        {board.is_active ? 'Deactivate' : 'Activate'}
                                    </SatinButton>
                                    <button
                                        onClick={() => toggleExpandBoard(board.id)}
                                        aria-label="Toggle Standings"
                                        className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
                                    >
                                        <ChevronDown className={`w-5 h-5 text-[#BDD0E2] transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                                    </button>
                                </div>

                                {isExpanded && (
                                    <div className="border-t border-[#445E77]">
                                        {/* Export / Print Toolbar */}
                                        <div className="px-4 py-2.5 bg-[#0D192E] border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
                                            <span className="text-xs text-[#9FB3C8] font-semibold">
                                                Tap Any Player To Inspect Event History
                                            </span>
                                            <div className="flex items-center gap-2">
                                                <SatinButton variant="secondary"
                                                    onClick={() => printBoard(board, standings)}
                                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <Printer className="w-3.5 h-3.5" /> Print
                                                </SatinButton>
                                                <SatinButton variant="secondary"
                                                    onClick={() => exportBoardCsv(board, standings)}
                                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <Download className="w-3.5 h-3.5" /> Export CSV
                                                </SatinButton>
                                            </div>
                                        </div>

                                        {detailLoadingId === board.id && standings.length === 0 ? (
                                            <div className="py-8 flex items-center justify-center">
                                                <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" />
                                            </div>
                                        ) : standings.length === 0 ? (
                                            <p className="px-4 py-6 text-center text-sm text-[#BDD0E2]">
                                                No Points Awarded Yet. Finalize A Tournament To Populate This Board.
                                            </p>
                                        ) : (
                                            <div className="divide-y divide-[#445E77]">
                                                {standings.slice(0, 100).map(row => {
                                                    const pKey = `${board.id}-${row.player_id || row.player_name}`;
                                                    const playerExpanded = expandedPlayerKey === pKey;
                                                    const results = asArray(row.results);

                                                    return (
                                                        <div key={pKey}>
                                                            <button
                                                                onClick={() => setExpandedPlayerKey(playerExpanded ? null : pKey)}
                                                                className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[#132A42]/40 transition-colors"
                                                            >
                                                                <span className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${row.rank === 1
                                                                    ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                                                                    : row.rank <= 3
                                                                        ? 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                                                                        : 'bg-[#132A42] text-[#BDD0E2]'
                                                                    }`}>
                                                                    {row.rank}
                                                                </span>
                                                                <div className="flex-1 min-w-0">
                                                                    <p className="text-sm text-[#F2F7FF] font-medium truncate">{row.player_name || 'Player'}</p>
                                                                    <p className="text-xs text-[#BDD0E2]">
                                                                        {(row.events_played || 0).toLocaleString()} Event{row.events_played === 1 ? '' : 's'}
                                                                        {row.best_finish ? `, Best Finish #${row.best_finish}` : ''}
                                                                    </p>
                                                                </div>
                                                                <div className="flex items-center gap-1.5 flex-shrink-0">
                                                                    <Medal className="w-4 h-4 text-[#F2F7FF]" />
                                                                    <span className="text-sm font-bold text-white">
                                                                        {(row.total_points || 0).toLocaleString()}
                                                                    </span>
                                                                </div>
                                                                <ChevronDown className={`w-4 h-4 text-[#9FB3C8] transition-transform ${playerExpanded ? 'rotate-180' : ''}`} />
                                                            </button>

                                                            {playerExpanded && (
                                                                <div className="px-4 pb-3 pt-1 bg-[#040D18]/70">
                                                                    {results.length === 0 ? (
                                                                        <p className="text-xs text-[#9FB3C8] py-2">
                                                                            {detailLoadingId === board.id ? 'Loading Event History...' : 'No Individual Event Details Available.'}
                                                                        </p>
                                                                    ) : (
                                                                        <div className="space-y-1.5">
                                                                            {results.map((ev, idx) => (
                                                                                <div key={idx} className="px-3 py-2 rounded-lg bg-[#0D192E] flex items-center justify-between gap-2 text-xs">
                                                                                    <div className="min-w-0">
                                                                                        <p className="text-[#F2F7FF] font-semibold truncate">{ev.tournament_name || 'Tournament'}</p>
                                                                                        <p className="text-[#9FB3C8]">{formatDate(ev.tournament_date)}</p>
                                                                                    </div>
                                                                                    <div className="flex items-center gap-3 flex-shrink-0">
                                                                                        {ev.finish_position && (
                                                                                            <span className="px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF] font-semibold">
                                                                                                #{ev.finish_position}
                                                                                            </span>
                                                                                        )}
                                                                                        <span className="text-[#F2F7FF] font-bold">
                                                                                            +{(ev.points || 0).toLocaleString()} Pts
                                                                                        </span>
                                                                                    </div>
                                                                                </div>
                                                                            ))}
                                                                        </div>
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
                            </div>
                        );
                    })}
                    </>
                    )}
                </div>

                {toast && (
                    <div className="fixed bottom-6 left-4 right-4 z-50 flex justify-center">
                        <div className={`max-w-md w-full px-4 py-3 rounded-xl text-sm font-semibold text-white shadow-lg ${toast.type === 'error' ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                            {toast.text}
                        </div>
                    </div>
                )}
            </div>
            <ConfirmDialog />
        </CommanderLayout>
    );
}
