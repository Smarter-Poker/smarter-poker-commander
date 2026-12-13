/**
 * Tournament Director - Unified Selector
 * Lists all active/scheduled tournaments with live mini-clock, quick play/pause,
 * and one-tap launch into TD Controls, Registration, TV Clock Display, and Settings.
 * Route: /commander/tournament-controls
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
    LayoutGrid, Search, Users, Loader2, Play, Pause, Monitor, Settings, UserPlus,
    Clock, Plus, RefreshCw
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
import styles from '../../styles/Director.module.css';
import { PhotoKey, Scene, money } from '../../src/components/commander/td/DirectorUI';
import { SatinPanel, SatinButton } from '../../src/components/commander/shared/Satin';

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
        body: 'Select A Tournament To See Its Blinds, Time Remaining, Entries And Prize Pool.',
        target: '[data-tour="td-list"]',
    },
    {
        title: 'Run The Event',
        body: 'Open Control Center To Run The Floor, Register Players, Move Seats And Print Receipts.',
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
    const [query, setQuery] = useState('');
    const [selectedId, select] = useState(null);
    const readVersion = useRef(0);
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
        const version = ++readVersion.current;
        const venueId = syncVenueId || getVenueId();
        if (!venueId) {
            setLoading(false);
            return;
        }
        if (showRefresh) setRefreshing(true);
        try {
            // Fix P0-08: request status=current_future & limit=200 so historical completed events never hide active/upcoming ones
            const res = await commanderFetch(
                `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&status=current_future&limit=200&sort=asc`,
                signal ? { signal } : {}
            );
            const json = await readJson(res);
            if (version !== readVersion.current || signal?.aborted) return;
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Tournaments'));
                return;
            }
            setLoadError(null);
            const rows = asArray(apiData(json).tournaments)
                .filter(t => !['completed', 'cancelled'].includes(t.status));
            setTournaments(rows);
        } catch (err) {
            if (version !== readVersion.current || err?.name === 'AbortError') return;
            console.warn(err);
            setLoadError('Could Not Load Tournaments');
        } finally {
            if (version === readVersion.current && !signal?.aborted) {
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

    const list = tab === 'current' ? currentTournaments : upcomingTournaments;
    const displayList = list.filter(t => (t.name || 'Tournament').toLowerCase().includes(query.trim().toLowerCase()));
    const t = displayList.find(event => event.id === selectedId) || displayList[0];
    const live = t && (LIVE_STATUSES.includes(t.status) || t.status === 'paused');
    const when = event => {
        const date = new Date(event.scheduled_start);
        return event.scheduled_start && Number.isFinite(date.getTime())
            ? date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                ...(venueTz ? { timeZone: venueTz } : {}) }) : 'Time TBD';
    };
    // The same pool as Payouts, including rebuys, add-ons and guarantees.
    // Never replace an unavailable total with an estimate from the buy-in.
    const pool = event => event.prize_pool != null ? money(event.prize_pool)
        : Number(event.actual_prizepool) > 0 ? money(event.actual_prizepool) : 'Pending';
    const status = event => (STATUS_COLORS[event.status] || STATUS_COLORS.scheduled).label;
    const switchTab = key => { setTab(key); setQuery(''); select(null); };

    const initialized = useRef(false);
    useEffect(() => {
        if (loading || initialized.current || !(currentTournaments.length || upcomingTournaments.length)) return;
        initialized.current = true;
        if (!currentTournaments.length) setTab('upcoming');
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
    const remaining = t && formatClockMMSS(computeRemainingSeconds(t, nowMs));

    return (
        <CommanderLayout title="Tournament Director | Commander" backHref="/commander/dashboard?card=tournaments">
            <SEOHead title="Commander - Tournament Director" description="Club Commander Poker Room Management Tool." noindex={true} />
            <div className={styles.root}>
                <PageBar title="Tournament Director" summary="Manage Live Tournaments, Controls, Clock Display, And Settings." steps={TD_STEPS}>
                    <div className={styles.searchBar}>
                        <label className={styles.search}>
                            <Search size={20} />
                            <input type="search" aria-label="Search Tournaments" placeholder="Search Tournaments"
                                value={query} onChange={e => setQuery(e.target.value)} />
                        </label>
                        <SatinButton onClick={() => router.push('/commander/tournaments')}><Plus size={18} />Tournament Manager</SatinButton>
                        <SatinButton onClick={() => fetchTournaments(undefined, true)} disabled={refreshing}
                            aria-label="Refresh Tournaments" title="Refresh">
                            <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} />
                        </SatinButton>
                    </div>
                </PageBar>
                <div className={styles.two} data-tour="td-tabs">
                    <PhotoKey title="Current" art="commander-chip-counts" value={currentTournaments.length}
                        detail="In Play & Registration" pressed={tab === 'current'} onClick={() => switchTab('current')} />
                    <PhotoKey title="Upcoming" art="tournament-calendar" value={upcomingTournaments.length}
                        detail="Scheduled Events" pressed={tab === 'upcoming'} onClick={() => switchTab('upcoming')} />
                </div>
                {loadError ? <LoadError message={loadError} onRetry={() => fetchTournaments(undefined, true)} />
                    : loading ? <Loader2 className="w-8 h-8 animate-spin mx-auto" aria-label="Loading Tournaments" />
                    : !t ? (
                        <SatinPanel className="p-8 text-center space-y-4">
                            <p>{query ? 'No Matching Tournaments' : tab === 'current' ? 'No Live Tournaments' : 'No Upcoming Tournaments'}</p>
                            {query ? <SatinButton onClick={() => setQuery('')}>Clear Search</SatinButton>
                                : <SatinButton onClick={() => router.push('/commander/tournament-settings')}>Launch From Template</SatinButton>}
                        </SatinPanel>
                    ) : (
                        <div className={styles.split}>
                            <SatinPanel className={styles.schedule} data-tour="td-list">
                                <div className={styles.columns}><span>Tournament</span><span>Players</span><span>Prize Pool</span></div>
                                <div className={styles.events}>
                                    {displayList.map(event => (
                                        <SatinButton className={styles.event} key={event.id}
                                            pressed={event.id === t.id} onClick={() => select(event.id)}>
                                            <span><b>{event.name || 'Tournament'}</b><small>{when(event)}</small>
                                                <span className={styles.badge}>{status(event)}</span></span>
                                            <span>{event.players_remaining ?? event.current_entries ?? 0} / {event.current_entries ?? 0}</span>
                                            <strong>{pool(event)}</strong>
                                        </SatinButton>
                                    ))}
                                </div>
                            </SatinPanel>
                            <SatinPanel as="section" aria-label="Selected Tournament" className={styles.detail} data-tour="td-actions">
                                <div className={styles.banner}>
                                    <Scene art="commander-td-control" />
                                    <small>{when(t)}</small>
                                    <h2>{t.name || 'Tournament'}</h2>
                                    <span className={styles.badge}>{status(t)}</span>
                                </div>
                                <div className={styles.pad}>
                                    {live && (
                                        <div className={styles.between}>
                                            <span><b>{levelLabel(t)}</b><small>{blindsText(t)}</small></span>
                                            <strong className={styles.time}>{remaining ?? '--:--'}</strong>
                                            <SatinButton onClick={() => toggleQuickClock(t)} disabled={!!clockBusyId}
                                                aria-label={t.status === 'paused' ? 'Resume Clock' : 'Pause Clock'}>
                                                {clockBusyId === t.id ? <Loader2 size={16} className="animate-spin" />
                                                    : t.status === 'paused' ? <><Play size={16} />Resume</> : <><Pause size={16} />Pause</>}
                                            </SatinButton>
                                        </div>
                                    )}
                                    <dl className={styles.facts}>
                                        <div><dt>Buy-In + Fee</dt><dd>{money(t.buyin_amount)} + {money(t.buyin_fee)}</dd></div>
                                        <div><dt>Starting Stack</dt><dd>{Number(t.starting_chips || 0).toLocaleString()}</dd></div>
                                        <div><dt>Prize Pool</dt><dd>{pool(t)}</dd></div>
                                    </dl>
                                    <SatinButton variant="primary" size="lg" onClick={() => router.push(`/commander/td/${t.id}`)}>
                                        <Clock size={19} />Open Control Center
                                    </SatinButton>
                                    <div className={styles.two}>
                                        <SatinButton onClick={() => router.push(`/commander/td/${t.id}/register`)}><UserPlus size={17} />Entries &amp; Tickets</SatinButton>
                                        <SatinButton onClick={() => router.push(`/commander/td/${t.id}/players`)}><Users size={17} />Players</SatinButton>
                                        <SatinButton onClick={() => router.push(`/commander/td/${t.id}/tables`)}><LayoutGrid size={17} />Tables &amp; Seats</SatinButton>
                                        <SatinButton onClick={() => router.push(`/commander/tournaments/${t.id}/settings`)}><Settings size={17} />Settings</SatinButton>
                                    </div>
                                    <button
                                        onClick={() => window.open(`/commander/tournaments/${t.id}/clock-display`, '_blank')}
                                        className="min-h-[48px] flex items-center justify-center gap-2 py-3 px-2 hover:bg-[#132A42] transition-colors text-sm"
                                    >
                                        <Monitor className="w-4 h-4 text-[#F2F7FF]" />
                                        <span className="text-[#F2F7FF] font-medium">Launch Clock</span>
                                    </button>
                                </div>
                            </SatinPanel>
                        </div>
                    )}
                {toast && <SatinPanel role="status" className={styles.notice}>{toast.text}</SatinPanel>}
            </div>
        </CommanderLayout>
    );
}
