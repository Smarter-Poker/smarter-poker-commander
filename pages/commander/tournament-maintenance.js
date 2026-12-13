/**
 * Tournament Maintenance - Calendar & Agenda Schedule Manager
 * Venue-timezone bucketed schedule with month-scoped date-range queries,
 * inline Reschedule, Clone, Cancel, Create-On-Date, Print Schedule, and CSV Export.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import CreateTournamentModal from '../../src/components/commander/modals/CreateTournamentModal';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
    Calendar, ChevronLeft, ChevronRight, Edit2, Loader2, Clock, DollarSign, Users,
    List, Copy, XCircle, Plus, Play, Printer, Download, CalendarClock, X
} from 'lucide-react';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import {
    businessDateKey, addDaysToKey, endOfMonthKey, formatDateKey
} from '../../src/lib/commander/businessDate';
import { downloadCsv, openPrintReport } from '../../src/lib/commander/reportExport';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { nextVenueLocalStart, parseVenueLocalStart, venueLocalStart } from '../../src/lib/commander/tournamentSchedule';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';

const MAINT_STEPS = [
    {
        title: 'The Calendar',
        body: 'Every Scheduled Tournament Shows On Its Local Venue Day. Use Arrows Or Today To Navigate, Or Switch To Agenda View.',
        target: '[data-tour="tm-calendar"]',
    },
    {
        title: 'Make A Correction',
        body: 'Tap A Day To Reschedule, Clone, Cancel, Launch TD Controls, Or Schedule A New Event On That Date.',
    },
];

const STATUS_COLORS = {
    scheduled: 'bg-[#0C55C0]/15 text-[#F2F7FF]',
    registration: 'bg-[#1054AE]/15 text-[#F2F7FF]',
    registering: 'bg-[#1054AE]/15 text-[#F2F7FF]',
    running: 'bg-[#1054AE]/15 text-[#F2F7FF]',
    break: 'bg-[#1054AE]/15 text-[#F2F7FF]',
    hand_for_hand: 'bg-[#EF4444]/15 text-[#EF4444]',
    completed: 'bg-[#9FB3C8]/15 text-[#9FB3C8]',
    cancelled: 'bg-[#EF4444]/15 text-[#EF4444]',
    paused: 'bg-[#1054AE]/15 text-[#F2F7FF]',
    final_table: 'bg-[#1054AE]/15 text-[#F2F7FF]'
};

const STATUS_DOT = {
    scheduled: 'text-[#F2F7FF]',
    registration: 'text-[#F2F7FF]',
    registering: 'text-[#F2F7FF]',
    running: 'text-[#F2F7FF]',
    break: 'text-[#F2F7FF]',
    hand_for_hand: 'text-[#EF4444]',
    completed: 'text-[#9FB3C8]',
    cancelled: 'text-[#EF4444]',
    paused: 'text-[#F2F7FF]',
    final_table: 'text-[#F2F7FF]'
};

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function formatStatusLabel(status) {
    return String(status || 'scheduled')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatVenueTime(iso, tz) {
    if (!iso) return '--';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--';
    const opts = { hour: 'numeric', minute: '2-digit' };
    if (tz) opts.timeZone = tz;
    return d.toLocaleTimeString('en-US', opts);
}

export default function TournamentMaintenance() {
    useEffect(() => { busEmit.sessionStart('commander-tournament-maintenance'); }, []);
    const router = useRouter();
    const { requestConfirm, ConfirmDialog } = useConfirmAction();
    const { timeZone: venueTz, today: businessToday } = useBusinessDate();

    const [staff, setStaff] = useState(null);
    const [tournaments, setTournaments] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [viewMode, setViewMode] = useState('calendar'); // 'calendar' | 'agenda'

    // Month state derived cleanly from venue business date (hydration-safe)
    const [monthAnchor, setMonthAnchor] = useState(null); // { year, month } (month 0-11)
    const [selectedDateKey, setSelectedDateKey] = useState(null);

    // Inline modals
    const [rescheduleTarget, setRescheduleTarget] = useState(null);
    const [rescheduleValue, setRescheduleValue] = useState('');
    const [rescheduling, setRescheduling] = useState(false);

    const [cloneTarget, setCloneTarget] = useState(null);
    const [cloneValue, setCloneValue] = useState('');
    const [cloneCount, setCloneCount] = useState(1);
    const [cloning, setCloning] = useState(false);
    const reschedulingRef = useRef(false);
    const cloningRef = useRef(false);
    const cancellingRef = useRef(false);

    const [showCreateModal, setShowCreateModal] = useState(false);
    const [toast, setToast] = useState(null);

    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(timer);
    }, [toast]);

    useEffect(() => {
        if (!businessToday || monthAnchor) return;
        const [y, m] = businessToday.split('-').map(Number);
        setMonthAnchor({ year: y, month: m - 1 });
        setSelectedDateKey(businessToday);
    }, [businessToday, monthAnchor]);

    useEffect(() => {
        const stored = getStaffSession();
        if (!stored) { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
        try {
            const s = JSON.parse(stored);
            if (!s.venue_id) { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
            setStaff(s);
        } catch {
            router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        }
    }, [router]);

    const year = monthAnchor?.year ?? 2026;
    const month = monthAnchor?.month ?? 0;

    // Month date-key bounds padded ±1 day for timezone safety
    const monthStartKey = useMemo(
        () => `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-01`,
        [year, month]
    );
    const monthEndKey = useMemo(() => endOfMonthKey(monthStartKey) || monthStartKey, [monthStartKey]);

    const calendarScope = useRef(null);
    const fetchTournaments = useCallback(async () => {
        const scope = calendarScope.current;
        if (!scope) return;
        scope.request?.abort();
        const controller = new AbortController();
        scope.request = controller;
        const isCurrent = () => calendarScope.current === scope && scope.request === controller && !controller.signal.aborted;
        setLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments?${scope.params}`, { signal: controller.signal });
            const json = await readJson(res);
            if (!isCurrent()) return;
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Schedule'));
                return;
            }
            setLoadError(null);
            setTournaments(asArray(apiData(json).tournaments));
        } catch (err) {
            if (!isCurrent() || err?.name === 'AbortError') return;
            console.warn(err);
            setLoadError('Could Not Load Schedule');
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, []);

    const venueId = staff?.venue_id;
    const hasMonth = monthAnchor !== null;
    useEffect(() => {
        if (!venueId || !hasMonth) return;
        const params = new URLSearchParams({
            venue_id: String(venueId),
            from_date: addDaysToKey(monthStartKey, -1) || monthStartKey,
            to_date: addDaysToKey(monthEndKey, 1) || monthEndKey,
            limit: '250',
        });
        const scope = { params, request: null };
        calendarScope.current = scope;
        setLoadError(null);
        fetchTournaments();
        return () => {
            scope.request?.abort();
            calendarScope.current = null;
        };
    }, [venueId, hasMonth, monthStartKey, monthEndKey, fetchTournaments]);

    // Mutation completions, retries and device sync all refresh the currently visible month.
    useCommanderSync(venueId || '', fetchTournaments, { entities: ['tournaments'] });

    // Bucket tournaments by VENUE business date (P0-10: eliminates UTC day-shift!)
    const tournamentsByDateKey = useMemo(() => {
        const map = {};
        for (const t of tournaments) {
            if (!t?.scheduled_start) continue;
            const key = businessDateKey(t.scheduled_start, venueTz || undefined);
            if (!key) continue;
            if (!map[key]) map[key] = [];
            map[key].push(t);
        }
        for (const k of Object.keys(map)) {
            map[k].sort((a, b) => new Date(a.scheduled_start) - new Date(b.scheduled_start));
        }
        return map;
    }, [tournaments, venueTz]);

    const monthTournaments = useMemo(() => {
        return tournaments
            .filter(t => {
                if (!t?.scheduled_start) return false;
                const k = businessDateKey(t.scheduled_start, venueTz || undefined);
                return Boolean(k && k >= monthStartKey && k <= monthEndKey);
            })
            .sort((a, b) => new Date(a.scheduled_start) - new Date(b.scheduled_start));
    }, [tournaments, venueTz, monthStartKey, monthEndKey]);

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const monthName = formatDateKey(monthStartKey, { month: 'long', year: 'numeric' });

    const prevMonth = () => {
        setMonthAnchor(prev => {
            if (!prev) return prev;
            const d = new Date(prev.year, prev.month - 1, 1);
            return { year: d.getFullYear(), month: d.getMonth() };
        });
        setSelectedDateKey(null);
    };

    const nextMonth = () => {
        setMonthAnchor(prev => {
            if (!prev) return prev;
            const d = new Date(prev.year, prev.month + 1, 1);
            return { year: d.getFullYear(), month: d.getMonth() };
        });
        setSelectedDateKey(null);
    };

    const jumpToToday = () => {
        if (!businessToday) return;
        const [y, m] = businessToday.split('-').map(Number);
        setMonthAnchor({ year: y, month: m - 1 });
        setSelectedDateKey(businessToday);
    };

    const selectedTournaments = selectedDateKey ? (tournamentsByDateKey[selectedDateKey] || []) : [];

    /* ── Inline Actions (P1-05) ── */
    const openReschedule = (t) => {
        setRescheduleTarget(t);
        setRescheduleValue(venueLocalStart(t.scheduled_start, venueTz));
    };

    const submitReschedule = async () => {
        if (!rescheduleTarget || !rescheduleValue || rescheduling || reschedulingRef.current) return;
        const dt = parseVenueLocalStart(rescheduleValue, venueTz, rescheduleTarget.scheduled_start);
        if (!dt) {
            setToast({ type: 'error', text: 'Enter A Valid Start Date And Time At The Venue.' });
            return;
        }
        reschedulingRef.current = true;
        setRescheduling(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${rescheduleTarget.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scheduled_start: dt.toISOString() })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Reschedule Tournament.') });
                return;
            }
            setToast({ type: 'success', text: `"${rescheduleTarget.name || 'Tournament'}" Rescheduled.` });
            setRescheduleTarget(null);
            broadcastChange('tournaments');
            fetchTournaments();
        } catch (err) {
            console.warn(err);
            setToast({ type: 'error', text: 'Failed To Reschedule Tournament.' });
        } finally {
            reschedulingRef.current = false;
            setRescheduling(false);
        }
    };

    const openClone = (t) => {
        setCloneTarget(t);
        setCloneValue(nextVenueLocalStart(t?.scheduled_start, venueTz));
        setCloneCount(1);
    };

    const submitClone = async () => {
        if (!cloneTarget || !cloneValue || cloning || cloningRef.current) return;
        const dt = parseVenueLocalStart(cloneValue, venueTz);
        if (!dt) {
            setToast({ type: 'error', text: 'Enter A Valid Start Date And Time At The Venue.' });
            return;
        }
        cloningRef.current = true;
        setCloning(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${cloneTarget.id}/clone`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scheduled_start: dt.toISOString(), count: cloneCount, interval_days: 7 })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Clone Tournament.') });
                return;
            }
            setToast({ type: 'success', text: apiData(json).message || 'Tournament Cloned.' });
            setCloneTarget(null);
            broadcastChange('tournaments');
            fetchTournaments();
        } catch (err) {
            console.warn(err);
            setToast({ type: 'error', text: 'Failed To Clone Tournament.' });
        } finally {
            cloningRef.current = false;
            setCloning(false);
        }
    };

    const handleCancelEvent = (t) => {
        if (cancellingRef.current) return;
        requestConfirm(
            `Cancel "${t.name || 'Tournament'}"? This Marks The Event As Cancelled On The Schedule.`,
            async () => {
                if (cancellingRef.current) return;
                cancellingRef.current = true;
                try {
                    const res = await commanderFetch(`/api/commander/tournaments/${t.id}`, {
                        method: 'DELETE'
                    });
                    const json = await readJson(res);
                    if (apiFailed(res, json)) {
                        setToast({ type: 'error', text: extractError(json, 'Failed To Cancel Event.') });
                        return;
                    }
                    setToast({ type: 'success', text: `"${t.name || 'Tournament'}" Cancelled.` });
                    broadcastChange('tournaments');
                    fetchTournaments();
                } catch (err) {
                    console.warn(err);
                    setToast({ type: 'error', text: 'Failed To Cancel Event.' });
                } finally {
                    cancellingRef.current = false;
                }
            },
            { confirmLabel: 'Cancel Event', variant: 'danger' }
        );
    };

    /* ── CSV Export & Print Schedule ── */
    const exportScheduleCsv = () => {
        if (monthTournaments.length === 0) {
            setToast({ type: 'error', text: 'No Scheduled Tournaments In This Month To Export.' });
            return;
        }
        const headers = ['Date', 'Time', 'Name', 'Type', 'Buy-In', 'House Fee', 'Starting Chips', 'Guaranteed', 'Entries', 'Status'];
        const rows = monthTournaments.map(t => [
            businessDateKey(t.scheduled_start, venueTz || undefined) || '',
            formatVenueTime(t.scheduled_start, venueTz),
            t.name || 'Tournament',
            t.tournament_type || '',
            t.buyin_amount ?? 0,
            t.buyin_fee ?? 0,
            t.starting_chips ?? '',
            t.guaranteed_pool ?? '',
            t.current_entries ?? 0,
            t.status || ''
        ]);
        downloadCsv({
            filename: `tournament-schedule-${monthStartKey.slice(0, 7)}.csv`,
            headers,
            rows
        });
        setToast({ type: 'success', text: 'Schedule CSV Exported.' });
    };

    const printSchedule = () => {
        const rows = monthTournaments.map(t => {
            const dk = businessDateKey(t.scheduled_start, venueTz || undefined);
            const dateLabel = dk ? formatDateKey(dk, { weekday: 'short', month: 'short', day: 'numeric' }) : '';
            const buyinStr = Number(t.buyin_amount) === 0
                ? 'Freeroll'
                : `$${t.buyin_amount}${t.buyin_fee ? `+$${t.buyin_fee}` : ''}`;
            return [
                dateLabel,
                formatVenueTime(t.scheduled_start, venueTz),
                t.name || 'Tournament',
                buyinStr,
                t.starting_chips ? Number(t.starting_chips).toLocaleString() : '--',
                t.guaranteed_pool ? `$${Number(t.guaranteed_pool).toLocaleString()}` : '--',
                formatStatusLabel(t.status)
            ];
        });

        const opened = openPrintReport({
            title: 'Tournament Schedule',
            subtitle: `${monthName} - ${monthTournaments.length} Event${monthTournaments.length === 1 ? '' : 's'}`,
            venueName: staff?.venue_name || 'Poker Room',
            sections: [
                {
                    title: 'Scheduled Tournaments',
                    headers: ['Date', 'Time', 'Tournament', 'Buy-In', 'Chips', 'Guarantee', 'Status'],
                    rows
                }
            ]
        });
        if (!opened) {
            setToast({ type: 'error', text: 'Allow Pop-Ups To Print The Schedule.' });
        }
    };

    if (!staff || !monthAnchor) {
        return (
            <CommanderLayout title="Tournament Maintenance | Commander" backHref="/commander/dashboard?card=tournaments">
                <SEOHead title="Commander - Tournament Maintenance" description="Tournament schedule calendar" noindex={true} />
                <div className="cmd-page flex items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title="Tournament Maintenance | Commander" backHref="/commander/dashboard?card=tournaments">
            <SEOHead title="Commander - Tournament Maintenance" description="Tournament schedule calendar" noindex={true} />
            <div className="cmd-page">
                {/* The Quick Jump toolbar reserves its own bottom space on every
                    page (src/lib/commander/quickJumpDock.js). */}
                <div className="max-w-3xl mx-auto px-4 py-6 space-y-4" data-maint-root="">

                    <PageBar
                        title="Tournament Maintenance"
                        summary="View The Venue Schedule, Reschedule Or Clone Events, Print Schedules, And Export CSV."
                        steps={MAINT_STEPS}
                    >
                        <div className="flex items-center gap-2 flex-wrap">
                            <SatinButton variant="secondary"
                                onClick={() => setViewMode(viewMode === 'calendar' ? 'agenda' : 'calendar')}
                                className="h-10 px-3 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                            >
                                {viewMode === 'calendar' ? <><List className="w-4 h-4" /> Agenda</> : <><Calendar className="w-4 h-4" /> Calendar</>}
                            </SatinButton>
                            <SatinButton variant="secondary"
                                onClick={printSchedule}
                                className="h-10 px-3 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                title="Print Monthly Schedule"
                            >
                                <Printer className="w-4 h-4" /> Print
                            </SatinButton>
                            <SatinButton variant="secondary"
                                onClick={exportScheduleCsv}
                                className="h-10 px-3 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                title="Export Schedule CSV"
                            >
                                <Download className="w-4 h-4" /> CSV
                            </SatinButton>
                        </div>
                    </PageBar>

                    {loadError && <LoadError message={loadError} onRetry={() => fetchTournaments()} />}

                    {/* Calendar / Agenda Panel */}
                    <div className="cmd-panel p-4" data-tour="tm-calendar">
                        {/* Month Navigation */}
                        <div className="flex items-center justify-between mb-4 gap-2">
                            <button onClick={prevMonth} aria-label="Previous Month" className="p-2 rounded-lg hover:bg-[#132240] text-[#9FB3C8] hover:text-white transition-colors">
                                <ChevronLeft className="w-5 h-5" />
                            </button>
                            <div className="flex items-center gap-3">
                                <h2 className="text-lg font-bold text-white">{monthName}</h2>
                                <SatinButton variant="secondary"
                                    onClick={jumpToToday}
                                    className="px-2.5 py-1 rounded-md hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold"
                                >
                                    Today
                                </SatinButton>
                            </div>
                            <button onClick={nextMonth} aria-label="Next Month" className="p-2 rounded-lg hover:bg-[#132240] text-[#9FB3C8] hover:text-white transition-colors">
                                <ChevronRight className="w-5 h-5" />
                            </button>
                        </div>

                        {viewMode === 'calendar' ? (
                            <>
                                {/* Day Headers */}
                                <div className="grid grid-cols-7 gap-1 mb-1">
                                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
                                        <div key={d} className="text-center text-xs font-semibold text-[#9FB3C8] uppercase py-1">{d}</div>
                                    ))}
                                </div>

                                {/* Calendar Grid */}
                                <div className="grid grid-cols-7 gap-1">
                                    {Array(firstDay).fill(null).map((_, i) => (
                                        <div key={`empty-${i}`} className="min-h-[48px] sm:min-h-[76px]" />
                                    ))}
                                    {Array(daysInMonth).fill(null).map((_, i) => {
                                        const day = i + 1;
                                        const dayKey = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                                        const dayTournaments = tournamentsByDateKey[dayKey] || [];
                                        const isTodayCell = businessToday === dayKey;
                                        const isSelected = selectedDateKey === dayKey;

                                        return (
                                            <SatinButton variant="primary"
                                                key={dayKey}
                                                aria-label={dayKey + ', ' + dayTournaments.length + ' Tournaments'}
                                                aria-pressed={isSelected}
                                                onClick={() => setSelectedDateKey(isSelected ? null : dayKey)}
                                                className={`min-h-[48px] sm:min-h-[76px] rounded-lg flex flex-col items-start p-1.5 transition-all relative text-left ${isSelected
                                                    ? 'text-white ring-2 ring-[#1054AE]/60'
                                                    : isTodayCell
                                                        ? 'text-white border border-[#1054AE]/40'
                                                        : 'text-[#D2E4F4] border border-[#324960] hover:bg-[#163550]'
                                                    }`}
                                            >
                                                <span className="text-xs font-semibold">{day}</span>
                                                {dayTournaments.length > 0 && (
                                                    <div className="mt-1 w-full space-y-0.5 overflow-hidden flex-1">
                                                        {dayTournaments.slice(0, 2).map((t, j) => {
                                                            const dotColor = isSelected ? 'text-white/90' : (STATUS_DOT[t.status] || 'text-[#F2F7FF]');
                                                            const safeName = t.name || 'Tournament';
                                                            const shortName = safeName.length > 10 ? safeName.slice(0, 9) + '…' : safeName;
                                                            return (
                                                                <div key={t.id || j} className={`text-xs leading-tight font-medium truncate ${dotColor}`}>
                                                                    {shortName}
                                                                </div>
                                                            );
                                                        })}
                                                        {dayTournaments.length > 2 && (
                                                            <div className={`text-xs leading-tight font-semibold ${isSelected ? 'text-white/80' : 'text-[#9FB3C8]'}`}>
                                                                +{dayTournaments.length - 2} More
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </SatinButton>
                                        );
                                    })}
                                </div>
                            </>
                        ) : (
                            /* Agenda View */
                            <div className="space-y-2">
                                {loading && monthTournaments.length === 0 ? null : monthTournaments.length === 0 ? (
                                    <p className="text-center text-sm text-[#9FB3C8] py-8">No Tournaments Scheduled In {monthName}</p>
                                ) : monthTournaments.map(t => {
                                    const dk = businessDateKey(t.scheduled_start, venueTz || undefined);
                                    return (
                                        <div key={t.id} className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-3 flex-wrap">
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="text-xs font-bold text-[#F2F7FF]">
                                                        {dk ? formatDateKey(dk, { weekday: 'short', month: 'short', day: 'numeric' }) : '--'} · {formatVenueTime(t.scheduled_start, venueTz)}
                                                    </span>
                                                    <span className={`px-2 py-0.5 rounded text-xs font-semibold ${STATUS_COLORS[t.status] || STATUS_COLORS.scheduled}`}>
                                                        {formatStatusLabel(t.status)}
                                                    </span>
                                                </div>
                                                <p className="text-sm font-semibold text-white truncate mt-1">{t.name || 'Tournament'}</p>
                                                <p className="text-xs text-[#9FB3C8] mt-0.5">
                                                    {Number(t.buyin_amount) === 0 ? 'Freeroll' : `$${t.buyin_amount}${t.buyin_fee ? `+$${t.buyin_fee}` : ''}`}
                                                    {' · '}{t.current_entries || 0}/{t.max_entries || '∞'} Entries
                                                </p>
                                            </div>
                                            <div className="flex items-center gap-1">
                                                <SatinButton variant="secondary" onClick={() => router.push(`/commander/td/${t.id}`)} className="p-2 rounded-lg text-[#F2F7FF]" title="TD Controls"><Play className="w-4 h-4" /></SatinButton>
                                                <SatinButton variant="secondary" onClick={() => openReschedule(t)} className="p-2 rounded-lg text-[#F2F7FF]" title="Reschedule"><CalendarClock className="w-4 h-4" /></SatinButton>
                                                <SatinButton variant="secondary" onClick={() => openClone(t)} className="p-2 rounded-lg text-[#BDD0E2]" title="Clone"><Copy className="w-4 h-4" /></SatinButton>
                                                <SatinButton variant="secondary" onClick={() => router.push(`/commander/tournaments/${t.id}/settings`)} className="p-2 rounded-lg text-[#BDD0E2]" title="Edit Settings"><Edit2 className="w-4 h-4" /></SatinButton>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Selected Date Detail (Calendar Mode) */}
                    {viewMode === 'calendar' && selectedDateKey && (
                        <div className="space-y-3">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                <p className="text-xs text-[#9FB3C8] font-semibold uppercase tracking-wider">
                                    {formatDateKey(selectedDateKey, { weekday: 'long', month: 'long', day: 'numeric' })}
                                </p>
                                <SatinButton variant="primary"
                                    onClick={() => setShowCreateModal(true)}
                                    className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5"
                                >
                                    <Plus className="w-3.5 h-3.5" /> New Tournament On This Date
                                </SatinButton>
                            </div>

                            {selectedTournaments.length > 0 ? (
                                <div className="space-y-2">
                                    {selectedTournaments.map(t => (
                                        <div key={t.id} className="cmd-panel p-4 space-y-3">
                                            <div className="flex items-start justify-between gap-3">
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-semibold text-white truncate">{t.name || 'Tournament'}</p>
                                                    <div className="flex items-center gap-3 mt-1 text-xs text-[#9FB3C8] flex-wrap">
                                                        <span className="flex items-center gap-1">
                                                            <Clock className="w-3.5 h-3.5" /> {formatVenueTime(t.scheduled_start, venueTz)}
                                                        </span>
                                                        <span className="flex items-center gap-1">
                                                            <DollarSign className="w-3.5 h-3.5" />
                                                            {Number(t.buyin_amount) === 0 ? 'Freeroll' : `$${t.buyin_amount}${t.buyin_fee ? `+$${t.buyin_fee}` : ''}`}
                                                        </span>
                                                        <span className="flex items-center gap-1">
                                                            <Users className="w-3.5 h-3.5" /> {t.current_entries || 0}/{t.max_entries || '∞'}
                                                        </span>
                                                    </div>
                                                </div>
                                                <span className={`px-2 py-0.5 rounded text-xs font-semibold flex-shrink-0 ${STATUS_COLORS[t.status] || STATUS_COLORS.scheduled}`}>
                                                    {formatStatusLabel(t.status)}
                                                </span>
                                            </div>

                                            <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-[#1E3A5F]">
                                                <SatinButton variant="primary"
                                                    onClick={() => router.push(`/commander/td/${t.id}`)}
                                                    className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <Play className="w-3.5 h-3.5" /> TD Controls
                                                </SatinButton>
                                                <SatinButton variant="secondary"
                                                    onClick={() => openReschedule(t)}
                                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <CalendarClock className="w-3.5 h-3.5" /> Reschedule
                                                </SatinButton>
                                                <SatinButton variant="secondary"
                                                    onClick={() => openClone(t)}
                                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <Copy className="w-3.5 h-3.5" /> Clone
                                                </SatinButton>
                                                <SatinButton variant="secondary"
                                                    onClick={() => router.push(`/commander/tournaments/${t.id}/settings`)}
                                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" /> Settings
                                                </SatinButton>
                                                {t.status !== 'cancelled' && t.status !== 'completed' && (
                                                    <SatinButton variant="danger"
                                                        onClick={() => handleCancelEvent(t)}
                                                        className="px-3 py-1.5 rounded-lg hover:bg-[#EF4444]/20 text-[#EF4444] text-xs font-semibold flex items-center gap-1.5 ml-auto"
                                                    >
                                                        <XCircle className="w-3.5 h-3.5" /> Cancel
                                                    </SatinButton>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : loading ? null : (
                                <div className="cmd-panel p-4 text-center text-[#9FB3C8] text-sm">
                                    No Tournaments Scheduled For This Date
                                </div>
                            )}
                        </div>
                    )}

                    {loading && (
                        <div className="flex items-center justify-center py-8">
                            <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                        </div>
                    )}
                </div>
            </div>

            {/* Reschedule Modal */}
            {rescheduleTarget && (
                <SatinDialog
                    id="tournament-maint-reschedule"
                    open
                    onDismiss={() => { if (!rescheduling) setRescheduleTarget(null); }}
                    disableEscape={rescheduling}
                    labelledBy="tournament-maint-reschedule-title"
                    sheetClassName="w-full max-w-md p-5 space-y-4"
                >
                    <div className="flex items-center justify-between">
                        <h3 id="tournament-maint-reschedule-title" className="text-base font-bold text-white">Reschedule Tournament</h3>
                        <SatinButton variant="secondary" onClick={() => !rescheduling && setRescheduleTarget(null)} disabled={rescheduling} aria-label="Close" className="p-1.5 rounded-lg text-[#BDD0E2]">
                            <X className="w-4 h-4" />
                        </SatinButton>
                    </div>
                    <p className="text-xs text-[#9FB3C8] truncate">{rescheduleTarget.name || 'Tournament'}</p>
                    <div>
                        <label htmlFor="reschedule-start" className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">New Start Date And Time ({venueTz})</label>
                        <input
                            id="reschedule-start"
                            type="datetime-local"
                            value={rescheduleValue}
                            onChange={e => setRescheduleValue(e.target.value)}
                            className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                        />
                    </div>
                    <div className="flex gap-2">
                        <SatinButton variant="secondary" onClick={() => setRescheduleTarget(null)} disabled={rescheduling} className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold">
                            Cancel
                        </SatinButton>
                        <SatinButton variant="primary" onClick={submitReschedule} disabled={rescheduling} className="flex-1 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                            {rescheduling ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarClock className="w-4 h-4" />}
                            Save Date
                        </SatinButton>
                    </div>
                </SatinDialog>
            )}

            {/* Clone Modal */}
            {cloneTarget && (
                <SatinDialog
                    id="tournament-maint-clone"
                    open
                    onDismiss={() => { if (!cloning) setCloneTarget(null); }}
                    disableEscape={cloning}
                    labelledBy="tournament-maint-clone-title"
                    sheetClassName="w-full max-w-md p-5 space-y-4"
                >
                    <div className="flex items-center justify-between">
                        <h3 id="tournament-maint-clone-title" className="text-base font-bold text-white">Clone To Another Day</h3>
                        <SatinButton variant="secondary" onClick={() => !cloning && setCloneTarget(null)} disabled={cloning} aria-label="Close" className="p-1.5 rounded-lg text-[#BDD0E2]">
                            <X className="w-4 h-4" />
                        </SatinButton>
                    </div>
                    <p className="text-xs text-[#9FB3C8] truncate">{cloneTarget.name || 'Tournament'}</p>
                    <div>
                        <label htmlFor="calendar-clone-start" className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Start Date And Time ({venueTz})</label>
                        <input
                            id="calendar-clone-start"
                            type="datetime-local"
                            value={cloneValue}
                            onChange={e => setCloneValue(e.target.value)}
                            className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Repeat Weekly</label>
                        <select
                            value={cloneCount}
                            onChange={e => setCloneCount(Number(e.target.value) || 1)}
                            className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                        >
                            {Array.from({ length: 12 }, (_, i) => i + 1).map(c => (
                                <option key={c} value={c}>{c === 1 ? '1 Event' : `${c} Weekly Events`}</option>
                            ))}
                        </select>
                    </div>
                    <div className="flex gap-2">
                        <SatinButton variant="secondary" onClick={() => setCloneTarget(null)} disabled={cloning} className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold">
                            Cancel
                        </SatinButton>
                        <SatinButton variant="primary" onClick={submitClone} disabled={cloning} className="flex-1 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                            {cloning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Copy className="w-4 h-4" />}
                            Clone
                        </SatinButton>
                    </div>
                </SatinDialog>
            )}

            <CreateTournamentModal
                isOpen={showCreateModal}
                onClose={() => setShowCreateModal(false)}
                onSubmit={() => {
                    fetchTournaments();
                    setToast({ type: 'success', text: 'Tournament Added To Schedule.' });
                }}
                venueId={staff?.venue_id}
            />

            {toast && (
                <div className="fixed bottom-6 left-4 right-4 z-50 flex justify-center">
                    <div className={`max-w-md w-full px-4 py-3 rounded-xl text-sm font-semibold text-white shadow-lg ${toast.type === 'error' ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                        {toast.text}
                    </div>
                </div>
            )}

            <ConfirmDialog />
        </CommanderLayout>
    );
}
