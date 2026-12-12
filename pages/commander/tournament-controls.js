/**
 * Tournament Director - Unified Selector
 * Lists all active/scheduled tournaments with live mini-clock, quick play/pause,
 * and one-tap launch into TD Controls, Registration, TV Clock Display, and Settings.
 * Route: /commander/tournament-controls
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
    Trophy, Users, Loader2, Play, Pause, Monitor, Settings, UserPlus,
    DollarSign, Clock, Plus, RefreshCw
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import useClientNow from '../../src/hooks/useClientNow';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const LIVE_STATUSES = ['running', 'break', 'final_table', 'hand_for_hand'];
const CURRENT_STATUSES = ['running', 'paused', 'break', 'final_table', 'hand_for_hand', 'registration', 'registering'];

const STATUS_PRIORITY = {
    hand_for_hand: 0,
    final_table: 1,
    running: 2,
    break: 3,
    paused: 4,
    registration: 5,
    registering: 5,
    scheduled: 6,
};

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function parseBlinds(t) {
    let bs = t?.blind_structure;
    if (typeof bs === 'string') { try { bs = JSON.parse(bs); } catch { bs = []; } }
    return Array.isArray(bs) ? bs : [];
}

function levelLabel(t) {
    const bs = parseBlinds(t);
    const idx = t?.current_level || 0;
    if (!bs.length) return `Level ${idx + 1}`;
    const row = bs[idx];
    if (row?.is_break) return row.label || 'Break';
    return `Level ${bs.slice(0, idx + 1).filter(l => !l.is_break).length}`;
}

function blindsText(t) {
    const bs = parseBlinds(t);
    const row = bs[t?.current_level || 0];
    if (!row) return null;
    if (row.is_break) return row.label || 'Break';
    const sb = row.small_blind ?? row.small ?? 0;
    const bb = row.big_blind ?? row.big ?? 0;
    const ante = row.ante || 0;
    if (!sb && !bb) return null;
    if (ante <= 0) return `${sb.toLocaleString()}/${bb.toLocaleString()}`;
    const anteTag = bb > 0 && Number(ante) === Number(bb)
        ? `BBA ${ante.toLocaleString()}`
        : `Ante ${ante.toLocaleString()}`;
    return `${sb.toLocaleString()}/${bb.toLocaleString()} (${anteTag})`;
}

function computeRemainingSeconds(t, nowMs) {
    const cs = t?.settings?.clock_state;
    if (!cs || typeof cs !== 'object') return null;
    const base = Number(cs.remainingSeconds ?? cs.seconds_remaining ?? cs.timeRemaining);
    if (Number.isFinite(base)) {
        if (cs.isRunning && cs.lastUpdated && nowMs) {
            const elapsed = Math.floor((nowMs - new Date(cs.lastUpdated).getTime()) / 1000);
            if (Number.isFinite(elapsed) && elapsed > 0) return Math.max(0, base - elapsed);
        }
        return Math.max(0, Math.floor(base));
    }
    if (cs.levelStartedAt) {
        const bs = parseBlinds(t);
        const row = bs[t?.current_level || 0];
        const durationMin = Number(row?.duration ?? row?.duration_minutes ?? 0);
        if (durationMin > 0) {
            const durationMs = durationMin * 60 * 1000;
            const startedMs = new Date(cs.levelStartedAt).getTime();
            const pausedMs = Number(cs.pausedDuration) || 0;
            const refMs = cs.isRunning
                ? (nowMs || Date.now())
                : (cs.pausedAt ? new Date(cs.pausedAt).getTime() : startedMs);
            if (Number.isFinite(startedMs) && Number.isFinite(refMs)) {
                const elapsedMs = refMs - startedMs - pausedMs;
                return Math.max(0, Math.floor((durationMs - elapsedMs) / 1000));
            }
        }
    }
    return null;
}

function formatClockMMSS(sec) {
    if (sec === null || sec === undefined) return null;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const STATUS_COLORS = {
    running: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', label: 'Running' },
    break: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', label: 'On Break' },
    paused: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', label: 'Paused' },
    final_table: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]', label: 'Final Table' },
    registration: { bg: 'bg-[#0C55C0]/10', text: 'text-[#F2F7FF]', label: 'Registration' },
    registering: { bg: 'bg-[#0C55C0]/10', text: 'text-[#F2F7FF]', label: 'Registration' },
    hand_for_hand: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]', label: 'Hand For Hand' },
    scheduled: { bg: 'bg-[#BDD0E2]/10', text: 'text-[#BDD0E2]', label: 'Scheduled' }
};

const TD_STEPS = [
    {
        title: 'Current Or Upcoming',
        body: 'Switch Between Tournaments On The Floor Right Now And The Ones Still To Start.',
        target: '[data-tour="td-tabs"]',
    },
    {
        title: 'Your Tournaments',
        body: 'Each Card Shows Live Blinds, Remaining Clock, Entries, Prize Pool And Quick Pause Or Resume.',
        target: '[data-tour="td-list"]',
    },
    {
        title: 'Run The Event',
        body: 'TD Controls Opens The Director Screen, Register Adds Players, Launch Clock Opens The TV Clock, And Settings Edits The Structure.',
        target: '[data-tour="td-actions"]',
    },
];

export default function TournamentDirector() {
    const router = useRouter();
    const [now] = useClientNow({ intervalMs: 1000 });
    const venueTz = useVenueTimeZone();

    useEffect(() => { busEmit.sessionStart('commander-tournament-controls'); }, []);

    const [tournaments, setTournaments] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const [tab, setTab] = useState('current');
    // Fix P0-08: initialize null (SSR-safe) and populate in useEffect after reading staff session
    const [syncVenueId, setSyncVenueId] = useState(null);
    const [clockBusyId, setClockBusyId] = useState(null);
    const [toast, setToast] = useState(null);

    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(timer);
    }, [toast]);

    const fetchTournaments = useCallback(async (signal = undefined, showRefresh = false) => {
        const venueId = syncVenueId || getVenueId();
        if (!venueId) {
            setLoading(false);
            return;
        }
        if (showRefresh) setRefreshing(true);
        try {
            // Fix P0-08: request status=current_future & limit=200 so historical completed events never hide active/upcoming ones
            const res = await commanderFetch(
                `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&status=current_future&limit=200&sort=desc`,
                signal ? { signal } : {}
            );
            const json = await readJson(res);
            if (signal?.aborted) return;
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Tournaments'));
                return;
            }
            setLoadError(null);
            const rows = asArray(apiData(json).tournaments)
                .filter(t => !['completed', 'cancelled'].includes(t.status));
            setTournaments(rows);
        } catch (err) {
            if (err?.name === 'AbortError') return;
            console.warn(err);
            setLoadError('Could Not Load Tournaments');
        } finally {
            if (!signal?.aborted) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, [syncVenueId]);

    useEffect(() => {
        const staffRaw = getStaffSession();
        if (!staffRaw) {
            router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
            return;
        }
        try {
            const parsed = JSON.parse(staffRaw);
            if (!parsed?.venue_id) {
                router.push('/commander/login').catch(() => {});
                return;
            }
            setSyncVenueId(parsed.venue_id);
        } catch {
            router.push('/commander/login').catch(() => {});
        }
    }, [router]);

    useEffect(() => {
        if (!syncVenueId) return;
        const controller = new AbortController();
        fetchTournaments(controller.signal);
        return () => controller.abort();
    }, [syncVenueId, fetchTournaments]);

    useCommanderSync(syncVenueId, () => { fetchTournaments(); }, { entities: ['tournaments'] });

    // Sort live/registration first, then newest scheduled_start
    const currentTournaments = useMemo(() => {
        return tournaments
            .filter(t => CURRENT_STATUSES.includes(t.status))
            .sort((a, b) => {
                const pa = STATUS_PRIORITY[a.status] ?? 9;
                const pb = STATUS_PRIORITY[b.status] ?? 9;
                if (pa !== pb) return pa - pb;
                return new Date(b.scheduled_start || 0) - new Date(a.scheduled_start || 0);
            });
    }, [tournaments]);

    const upcomingTournaments = useMemo(() => {
        return tournaments
            .filter(t => !CURRENT_STATUSES.includes(t.status))
            .sort((a, b) => new Date(a.scheduled_start || 0) - new Date(b.scheduled_start || 0));
    }, [tournaments]);

    const displayList = tab === 'current' ? currentTournaments : upcomingTournaments;

    useEffect(() => {
        if (loading) return;
        if (currentTournaments.length === 0 && upcomingTournaments.length > 0) setTab('upcoming');
    }, [loading, currentTournaments.length, upcomingTournaments.length]);

    /* ── Quick Play / Pause Clock from Director Hub (P1-03) ── */
    const toggleQuickClock = async (t) => {
        if (clockBusyId) return;
        const isPaused = t.status === 'paused';
        const isUnstarted = ['scheduled', 'registration', 'registering'].includes(t.status);
        const action = isUnstarted ? 'start' : isPaused ? 'resume' : 'pause';
        setClockBusyId(t.id);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${t.id}/clock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Clock Action Failed') });
                return;
            }
            const verb = action === 'pause' ? 'Paused' : action === 'resume' ? 'Resumed' : 'Started';
            setToast({ type: 'success', text: `${t.name || 'Tournament'} ${verb}` });
            broadcastChange('tournaments');
            fetchTournaments();
        } catch (err) {
            console.warn('Quick clock error:', err);
            setToast({ type: 'error', text: 'Clock Action Failed' });
        } finally {
            setClockBusyId(null);
        }
    };

    const nowMs = now ? now.getTime() : null;

    return (
        <CommanderLayout title="Tournament Director | Commander" backHref="/commander/dashboard?card=tournaments">
            <SEOHead title="Commander - Tournament Director" description="Club Commander Poker Room Management Tool." noindex={true} />
            <div className="cmd-page">
                <div className="max-w-2xl mx-auto px-4 py-6 space-y-4">
                    <PageBar
                        title="Tournament Director"
                        summary="Manage Live Tournaments, Controls, Clock Display, And Settings."
                        steps={TD_STEPS}
                    >
                        <div className="flex flex-1 gap-2 items-center" data-tour="td-tabs">
                            <SatinButton variant={tab === 'current' ? 'primary' : 'secondary'}
                                onClick={() => setTab('current')}
                                className={`flex-1 py-2.5 rounded-lg text-sm font-semibold transition-colors ${tab === 'current'
                                    ? 'text-white'
                                    : 'text-[#BDD0E2] hover:bg-[#1B3753]'
                                    }`}
                            >
                                Current ({currentTournaments.length})
                            </SatinButton>
                            <SatinButton variant={tab === 'upcoming' ? 'primary' : 'secondary'}
                                onClick={() => setTab('upcoming')}
                                className={`flex-1 py-2.5 rounded-lg text-sm font-semibold transition-colors ${tab === 'upcoming'
                                    ? 'text-white'
                                    : 'text-[#BDD0E2] hover:bg-[#1B3753]'
                                    }`}
                            >
                                Upcoming ({upcomingTournaments.length})
                            </SatinButton>
                            <SatinButton variant="secondary"
                                onClick={() => fetchTournaments(undefined, true)}
                                disabled={refreshing}
                                aria-label="Refresh Tournaments"
                                title="Refresh"
                                className="min-h-[44px] min-w-[44px] rounded-lg text-[#BDD0E2] hover:bg-[#1B3753] flex items-center justify-center flex-shrink-0"
                            >
                                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                            </SatinButton>
                        </div>
                    </PageBar>

                    {loadError ? (
                        <LoadError message={loadError} onRetry={() => fetchTournaments(undefined, true)} />
                    ) : loading ? (
                        <div className="py-20 text-center">
                            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto" />
                        </div>
                    ) : displayList.length === 0 ? (
                        <div className="cmd-panel p-8 text-center">
                            <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/commander-td-control-seal.webp`} width="80" height="80" className="rounded-full mx-auto mb-3" />
                            <p className="text-[#BDD0E2] mb-4">
                                {tab === 'current' ? 'No Live Tournaments' : 'No Upcoming Tournaments'}
                            </p>
                            <div className="flex items-center justify-center gap-3 flex-wrap">
                                <button
                                    onClick={() => router.push('/commander/tournaments')}
                                    className="px-4 py-2.5 cmd-btn cmd-btn-primary rounded-lg text-sm font-medium inline-flex items-center gap-2"
                                >
                                    <Plus className="w-4 h-4" /> Tournament Manager
                                </button>
                                <SatinButton variant="secondary"
                                    onClick={() => router.push('/commander/tournament-settings')}
                                    className="px-4 py-2.5 hover:bg-[#1B3753] text-[#F2F7FF] rounded-lg text-sm font-medium"
                                >
                                    Launch From Template
                                </SatinButton>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-4" data-tour="td-list">
                            {displayList.map(t => {
                                const sc = STATUS_COLORS[t.status] || STATUS_COLORS.scheduled;
                                const isLive = LIVE_STATUSES.includes(t.status);
                                const isPaused = t.status === 'paused';
                                const remSec = computeRemainingSeconds(t, nowMs);
                                const clockStr = formatClockMMSS(remSec);
                                const blinds = blindsText(t);
                                const prizePool = t.actual_prizepool || (t.current_entries || 0) * (Number(t.buyin_amount) || 0);
                                const playersLeft = t.players_remaining ?? t.current_entries ?? 0;

                                return (
                                    <div key={t.id} className={`cmd-panel overflow-hidden ${isLive ? 'border-[#1054AE]/40' : ''}`}>
                                        {/* Tournament Info Header */}
                                        <div className="p-4 pb-3">
                                            <div className="flex items-start gap-3">
                                                <div className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 ${isLive ? 'bg-[#0C55C0]/15' : 'bg-[#0A1829]'}`}>
                                                    <Trophy className={`w-5 h-5 ${isLive ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`} />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-semibold text-white truncate">{t.name || 'Tournament'}</p>
                                                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                                                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${sc.bg} ${sc.text}`}>{sc.label}</span>
                                                        {t.scheduled_start && (
                                                            <span className="text-xs text-[#BDD0E2]">
                                                                {new Date(t.scheduled_start).toLocaleDateString('en-US', {
                                                                    month: 'short', day: 'numeric',
                                                                    ...(venueTz ? { timeZone: venueTz } : {})
                                                                })}
                                                                {' '}
                                                                {new Date(t.scheduled_start).toLocaleTimeString('en-US', {
                                                                    hour: 'numeric', minute: '2-digit',
                                                                    ...(venueTz ? { timeZone: venueTz } : {})
                                                                })}
                                                            </span>
                                                        )}
                                                        <span className="text-xs text-[#BDD0E2] flex items-center gap-1">
                                                            <Users className="w-3 h-3" /> {playersLeft}/{t.current_entries || 0}
                                                        </span>
                                                        {prizePool > 0 && (
                                                            <span className="text-xs text-[#F2F7FF] font-semibold flex items-center gap-0.5">
                                                                <DollarSign className="w-3 h-3" />{prizePool.toLocaleString()}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-2 flex-shrink-0">
                                                    {isLive && (
                                                        <span className="flex items-center gap-1 text-xs font-medium text-[#F2F7FF]">
                                                            <span className="w-2 h-2 bg-[#0C55C0] rounded-full animate-pulse" />
                                                            LIVE
                                                        </span>
                                                    )}
                                                    {(isLive || isPaused) && (
                                                        <SatinButton variant="primary"
                                                            onClick={() => toggleQuickClock(t)}
                                                            disabled={clockBusyId === t.id}
                                                            title={isPaused ? 'Resume Clock' : 'Pause Clock'}
                                                            aria-label={isPaused ? 'Resume Clock' : 'Pause Clock'}
                                                            className={`min-h-[36px] px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${isPaused
                                                                ? 'text-white'
                                                                : 'text-[#F2F7FF] border border-[#1054AE]/30 hover:bg-[#1B3753]'
                                                                }`}
                                                        >
                                                            {clockBusyId === t.id ? (
                                                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                            ) : isPaused ? (
                                                                <><Play className="w-3.5 h-3.5" /> Resume</>
                                                            ) : (
                                                                <><Pause className="w-3.5 h-3.5" /> Pause</>
                                                            )}
                                                        </SatinButton>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Live Mini-Clock Strip (P1-03) */}
                                            {(isLive || isPaused || clockStr) && (
                                                <div className="mt-3 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-3 flex-wrap">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-xs font-bold text-[#F2F7FF]">{levelLabel(t)}</span>
                                                        {blinds && <span className="text-xs text-[#F2F7FF] font-semibold">Blinds {blinds}</span>}
                                                    </div>
                                                    {clockStr && (
                                                        <span className={`text-sm font-mono font-bold flex items-center gap-1 ${isPaused ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                                                            <Clock className="w-3.5 h-3.5" /> {clockStr}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* 2x2 Action Buttons */}
                                        <div className="border-t border-[#445E77] grid grid-cols-2 divide-x divide-y divide-[#445E77]" data-tour="td-actions">
                                            <button
                                                onClick={() => router.push(`/commander/td/${t.id}`)}
                                                className="min-h-[48px] flex items-center justify-center gap-2 py-3 px-2 hover:bg-[#132A42] transition-colors text-sm"
                                            >
                                                <Play className="w-4 h-4 text-[#F2F7FF]" />
                                                <span className="text-[#F2F7FF] font-medium">Live Controls</span>
                                            </button>
                                            <button
                                                onClick={() => router.push(`/commander/td/${t.id}/register`)}
                                                className="min-h-[48px] flex items-center justify-center gap-2 py-3 px-2 hover:bg-[#132A42] transition-colors text-sm"
                                            >
                                                <UserPlus className="w-4 h-4 text-[#F2F7FF]" />
                                                <span className="text-[#F2F7FF] font-medium">Entries &amp; Tickets</span>
                                            </button>
                                            <button onClick={() => router.push(`/commander/td/${t.id}/players`)} className="min-h-[48px] text-sm text-[#D2E4F4]">Player Corrections</button>
                                            <button onClick={() => router.push(`/commander/td/${t.id}/tables`)} className="min-h-[48px] text-sm text-[#D2E4F4]">Tables &amp; Seat Moves</button>
                                            <button
                                                onClick={() => window.open(`/commander/tournaments/${t.id}/clock-display`, '_blank')}
                                                className="min-h-[48px] flex items-center justify-center gap-2 py-3 px-2 hover:bg-[#132A42] transition-colors text-sm"
                                            >
                                                <Monitor className="w-4 h-4 text-[#F2F7FF]" />
                                                <span className="text-[#F2F7FF] font-medium">Launch Clock</span>
                                            </button>
                                            <button
                                                onClick={() => router.push(`/commander/tournaments/${t.id}/settings`)}
                                                className="min-h-[48px] flex items-center justify-center gap-2 py-3 px-2 hover:bg-[#132A42] transition-colors text-sm"
                                            >
                                                <Settings className="w-4 h-4 text-[#BDD0E2]" />
                                                <span className="text-[#F2F7FF] font-medium">Settings</span>
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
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
        </CommanderLayout>
    );
}
