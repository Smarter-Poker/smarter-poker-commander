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
    Calendar, ChevronLeft, ChevronRight, Edit2, Loader2, Clock, Users, LayoutGrid, CalendarDays,
    ChevronDown, Copy, Trash2, Plus, Play, Printer, CalendarClock, X, Cloud, CloudCheck,
    MoreHorizontal, Eye, SlidersHorizontal, Search, Share2, Image as ImageIcon, Spade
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

import { scheduledRegistrationClose, weekFor, zoneName, published, entryLabel, eventCover, eventsForDay } from '../../src/lib/commander/calendarEvents';
import CopyDayModal from '../../src/components/commander/tournaments/CopyDayModal';
import CalendarDialog from '../../src/components/commander/tournaments/CalendarDialog';
import styles from '../../styles/TournamentCalendar.module.css';

const MAINT_STEPS = [
    {
        title: 'The Calendar',
        body: 'Choose A Day, Then Select A Tournament To See Its Details. Use The Week Arrows Or Return To Today.',
        target: '[data-tour="tm-calendar"]',
    },
    {
        title: 'Make A Correction',
        body: 'Tap A Day To Reschedule, Clone, Cancel, Launch TD Controls, Or Schedule A New Event On That Date.',
    },
];

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function formatStatusLabel(status) {
    if (status === "re_entry" || status === "reentry") return "Re-Entry";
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

function countText(n) {
    return n + (n === 1 ? ' Event' : ' Events');
}

function weekTitle(days) {
    if (!days.length) return '';
    const crossYear = days[0].slice(0,4) !== days[6].slice(0,4);
    const sameMonth = days[0].slice(0,7) === days[6].slice(0,7);
    return formatDateKey(days[0], { month: 'short', day: 'numeric', ...(crossYear && {year: 'numeric'}) }) +
        ' – ' + (sameMonth ? Number(days[6].slice(-2)) + ', ' + days[6].slice(0,4)
            : formatDateKey(days[6], {month:'short', day:'numeric', year:'numeric'}));
}

function stackLabel(n) {
    return n && n % 1000 === 0 ? n / 1000 + 'K' : Number(n || 0).toLocaleString('en-US');
}

function gameLabel(t) {
    const variant = String(t.variant || 'nlh').toLowerCase();
    return ({ nlh: 'No-Limit Hold’em', nlhe: 'No-Limit Hold’em', plo: 'Pot-Limit Omaha' })[variant] || variant.toUpperCase();
}

function registrationLabel(t, zone) {
    if (t.late_reg_open === false || ['cancelled','completed'].includes(t.status)) return 'Closed';
    const cutoff = scheduledRegistrationClose(t);
    if (cutoff && zone) {
        const date = businessDateKey(cutoff, zone);
        const day = date !== businessDateKey(t.scheduled_start, zone)
            ? formatDateKey(date, { month: 'short', day: 'numeric' }) + ' · ' : '';
        return day + formatVenueTime(cutoff, zone) + ' ' + zoneName(zone, date, true);
    }
    return t.late_registration_levels ? 'After Level ' + t.late_registration_levels : 'At Start';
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
    const [viewMode, setViewMode] = useState('week');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [showFilter, setShowFilter] = useState(false);
    const [picked, setPicked] = useState(null);
    const [dialog, setDialog] = useState(null);
    const [club, setClub] = useState(undefined);
    const [linkError, setLinkError] = useState(false);
    const [retry, setRetry] = useState(0);
    const [busy, setBusy] = useState(false);
    const writing = useRef(false);
    const navigated = useRef(false);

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
        if (!businessToday || navigated.current) return;
        const [y, m] = businessToday.split('-').map(Number);
        setMonthAnchor({ year: y, month: m - 1 });
        setSelectedDateKey(businessToday);
    }, [businessToday]);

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

    const days = weekFor(selectedDateKey);
    const firstKey = viewMode === 'week' && days[0] < monthStartKey ? days[0] : monthStartKey;
    const lastKey = viewMode === 'week' && days[6] > monthEndKey ? days[6] : monthEndKey;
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
            const items = [];
            const params = new URLSearchParams(scope.params);
            for (;;) {
                const res = await commanderFetch(`/api/commander/tournaments?${params}`, { signal: controller.signal });
                const json = await readJson(res);
                if (!isCurrent()) return;
                const batch = apiData(json).tournaments;
                if (apiFailed(res, json) || !Array.isArray(batch)) {
                    setLoadError(extractError(json, 'Could Not Load Schedule'));
                    return;
                }
                items.push(...asArray(batch).filter(t => t?.id && t.scheduled_start));
                const after = apiData(json).next_cursor;
                if (!after) break;
                if (typeof after !== 'string' || after <= (params.get('after') || '')) throw new Error('Unexpected Page Order');
                params.set('after', after);
            }
            setLoadError(null);
            setTournaments(items);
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
            from_date: addDaysToKey(firstKey, -1) || firstKey,
            to_date: addDaysToKey(lastKey, 1) || lastKey, view: 'manager', history: '1',
        });
        const scope = { params, request: null };
        calendarScope.current = scope;
        setTournaments([]);
        setLoadError(null);
        fetchTournaments();
        return () => {
            scope.request?.abort();
            calendarScope.current = null;
        };
    }, [venueId, hasMonth, firstKey, lastKey, fetchTournaments]);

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

    const socialEndpoint = '/api/commander/calendar-social?venue_id=' + encodeURIComponent(venueId);
    useEffect(() => {
        if (!venueId) return;
        const request = new AbortController();
        setLinkError(false);
        setClub(undefined);
        commanderFetch(socialEndpoint, { signal: request.signal }).then(async res => {
            const json = await readJson(res);
            if (request.signal.aborted) return;
            if (apiFailed(res, json)) throw new Error('Page Link Unavailable');
            const page = apiData(json).page;
            setClub(page?.id ? page : null);
        }).catch(() => { if (!request.signal.aborted) setLinkError(true); });
        return () => request.abort();
    }, [venueId, socialEndpoint, retry]);

    function choose(key, today = false) {
        if (!key) return;
        navigated.current = !today;
        const [y, m] = key.split('-').map(Number);
        setMonthAnchor({ year: y, month: m - 1 });
        setSelectedDateKey(key);
        setPicked(null);
    }
    const jumpToToday = () => choose(businessToday, true);
    function move(direction) {
        if (viewMode === 'week') return choose(addDaysToKey(selectedDateKey, direction * 7));
        const date = new Date(Date.UTC(year, month + direction, 1));
        choose(businessDateKey(date, 'UTC'));
    }
    const matches = t => (filter === 'all' || (filter === 'hidden' ? !t.broadcast_to_smarter : filter === 'public' ? published(t) : t.status === filter))
        && [t.name, t.variant, t.tournament_type].join(' ').toLowerCase().includes(search.toLowerCase().trim());
    const selectedTournaments = tournamentsByDateKey[selectedDateKey] || [];
    const agenda = viewMode === 'agenda';
    const rows = (agenda ? monthTournaments : selectedTournaments).filter(matches);
    const selected = rows.find(t => t.id === picked)
        || (!agenda && rows.find(t => t.settings?.featured && !['completed','cancelled'].includes(t.status)))
        || rows[0];
    const activeDay = selected && agenda ? businessDateKey(selected.scheduled_start, venueTz) : selectedDateKey;
    const zoneShort = zoneName(venueTz, activeDay, true);
    const shareRows = eventsForDay(tournaments, activeDay, venueTz);
    function refreshed(message) {
        if (message) setToast({ type: 'success', text: message });
        broadcastChange('tournaments');
        fetchTournaments();
    }
    function open(kind, event = selected) {
        setDialog({ kind, event, day: activeDay, events: kind === 'day' ? shareRows : event ? [event] : [] });
    }
    async function setVisibility(t) {
        if (writing.current) return;
        writing.current = true;
        setBusy(true);
        try {
            const res = await commanderFetch('/api/commander/tournaments/' + t.id, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ venue_id: venueId, broadcast_to_smarter: !t.broadcast_to_smarter })
            });
            const json = await readJson(res);
            if (apiFailed(res, json) || apiData(json).tournament?.broadcast_to_smarter !== !t.broadcast_to_smarter) {
                throw new Error(extractError(json, 'Could Not Confirm Publication'));
            }
            setTournaments(rows => rows.map(row => row.id === t.id
                ? { ...row, broadcast_to_smarter: !t.broadcast_to_smarter } : row));
            refreshed();
        } catch (err) {
            setToast({ type: 'error', text: err.message || 'Could Not Confirm Publication' });
            fetchTournaments();
        } finally {
            writing.current = false;
            setBusy(false);
        }
    }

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
                body: JSON.stringify({ venue_id: venueId, scheduled_start: dt.toISOString() })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Reschedule Tournament.') });
                return;
            }
            setToast({ type: 'success', text: `"${rescheduleTarget.name || 'Tournament'}" Rescheduled.` });
            setRescheduleTarget(null);
            const saved = apiData(json).tournament;
            if (saved?.id === rescheduleTarget.id && saved.scheduled_start) {
                choose(businessDateKey(saved.scheduled_start, venueTz));
                setPicked(saved.id);
            }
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
                body: JSON.stringify({ venue_id: venueId, scheduled_start: dt.toISOString(), count: cloneCount, interval_days: 7 })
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
                    const res = await commanderFetch(
                        `/api/commander/tournaments/${t.id}${venueId ? `?venue_id=${encodeURIComponent(venueId)}` : ''}`,
                        { method: 'DELETE' }
                    );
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

    const printSchedule = (dayOnly = false) => {
        const printRows = dayOnly ? (tournamentsByDateKey[activeDay] || []) : monthTournaments;
        const rows = printRows.map(t => {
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
            subtitle: `${dayOnly ? formatDateKey(activeDay) : monthName} - ${printRows.length} Event${printRows.length === 1 ? '' : 's'}`,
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
            <CommanderLayout title="Tournament Calendar | Commander" backHref="/commander/dashboard?card=tournaments">
                <SEOHead title="Commander - Tournament Calendar" description="Tournament schedule calendar" noindex={true} />
                <div className="cmd-page flex items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title="Tournament Calendar | Commander" backHref="/commander/dashboard?card=tournaments">
            <SEOHead title="Commander - Tournament Calendar" description="Tournament schedule calendar" noindex={true} />
            <div className="cmd-page">
                <div className="mx-auto px-4 py-6 space-y-4" data-maint-root="">
                  <div className={styles.calendar} data-dark-surface="" data-tour="tm-calendar">
                    <PageBar title="Tournament Calendar" summary="Manage The Weekly Schedule, Player View And Club Page." steps={MAINT_STEPS}>
                      <div className={styles.tools}>
                        <div className={styles.views}>
                          {[[Calendar, 'month', 'Month'], [CalendarDays, 'week', 'Week'], [LayoutGrid, 'flyers', 'Flyers']].map(([Icon, key, title]) =>
                            <SatinButton key={key} pressed={viewMode === key} variant={viewMode === key ? 'primary' : 'secondary'} onClick={() => setViewMode(key)}><Icon />{title}</SatinButton>)}
                        </div>
                        <div className={styles.connect}>
                          {club ? <span className={styles.synced} title={club.name}><CloudCheck />
                            {busy || loading ? 'Syncing Club Page' : loadError ? 'Check Club Schedule' : 'Club Page Synced'}</span> :
                            <SatinButton variant="ghost" onClick={() => setRetry(n => n + 1)}><Cloud />{linkError ? 'Retry Club Link' : club === undefined ? 'Checking Page' : 'No Linked Page'}</SatinButton>}
                          <SatinButton onClick={() => open('player')}><Eye />Player View</SatinButton>
                          <SatinButton variant="primary" onClick={() => open('add', null)}><Plus />Add Event</SatinButton>
                          <SatinButton aria-label="Calendar Tools" title="Calendar Tools" onClick={() => open('tools')}><MoreHorizontal /></SatinButton>
                        </div>
                      </div>
                    </PageBar>
                    <section className={styles.panel} aria-label="Calendar Navigation">
                      <div className={styles.navigation}>
                        <div className={styles.arrows}>
                          <SatinButton aria-label={viewMode === 'week' ? 'Previous Week' : 'Previous Month'} onClick={() => move(-1)}><ChevronLeft /></SatinButton>
                          <SatinButton aria-label={viewMode === 'week' ? 'Next Week' : 'Next Month'} onClick={() => move(1)}><ChevronRight /></SatinButton>
                          <strong>{viewMode === 'week' ? weekTitle(days) : monthName}</strong>
                          <SatinButton onClick={jumpToToday}>Today</SatinButton>
                        </div>
                        <div className={styles.filters}>
                          <SatinButton variant="ghost" className={styles.zone} title={venueTz} onClick={() => open('zone')}>
                            <Clock />{zoneName(venueTz,activeDay)}<ChevronDown />
                          </SatinButton>
                          <label><Search /><input type="search" placeholder="Search Tournaments" aria-label="Search Tournaments" value={search} onChange={e => setSearch(e.target.value)} /></label>
                          <SatinButton pressed={showFilter || filter !== 'all'} onClick={() => setShowFilter(v => !v)}><SlidersHorizontal />Filters</SatinButton>
                        </div>
                      </div>
                      {showFilter && <div className={styles.pills}>{['all','scheduled','registration','running','paused','completed','cancelled','public','hidden'].map(value =>
                        <SatinButton size="sm" key={value} pressed={filter === value} onClick={() => setFilter(value)}>{formatStatusLabel(value)}</SatinButton>)}</div>}
                      {viewMode === 'week' && <div className={styles.days}>
                        {days.map(key => <SatinButton variant="card" key={key} pressed={key === selectedDateKey} onClick={() => choose(key)} aria-current={key === businessToday ? 'date' : undefined}>
                          <b>{Number(key.slice(-2))}</b>
                          <span><strong data-short={formatDateKey(key,{weekday:'short'})}>{formatDateKey(key,{weekday:'long'})}</strong><small data-count={(tournamentsByDateKey[key] || []).filter(matches).length}>{loading && !tournaments.length ? '…' : countText((tournamentsByDateKey[key] || []).filter(matches).length)}</small></span>
                        </SatinButton>)}
                      </div>}
                      {viewMode === 'month' && <div className={styles.month}>
                        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => <b key={d}>{d}</b>)}
                        {Array.from({length:daysInMonth}, (_,i) => {
                          const key = addDaysToKey(monthStartKey, i);
                          const list = (tournamentsByDateKey[key] || []).filter(matches);
                          return <SatinButton key={key} style={i === 0 ? {gridColumnStart:firstDay + 1} : {}} variant="card" pressed={key === selectedDateKey} onClick={() => choose(key)}>
                            <b>{i+1}</b><small data-count={list.length || ''}>{list.length ? countText(list.length) : ''}</small>
                          </SatinButton>;
                        })}
                      </div>}
                    </section>
                    {loadError && <LoadError message={loadError} onRetry={() => fetchTournaments()} />}
                    {loading && <div role="status" className={styles.loading}><Loader2 className="animate-spin" /> Loading Schedule</div>}
                    {!loadError && (loading && monthTournaments.length === 0 ? null : (
                    <div className={styles.body}>
                      <section className={styles.panel} aria-label="Tournament Lineup">
                        <div className={styles.sectionHead}>
                          <strong>{agenda ? 'Agenda' : formatDateKey(selectedDateKey,{weekday:'long',month:'short',day:'numeric'})}</strong>
                          <small>{countText(rows.length)}</small>
                          <div>
                            <SatinButton variant="ghost" onClick={() => printSchedule(!agenda)}><Printer />Print</SatinButton>
                            <SatinButton variant="ghost" onClick={() => open('copy')}><Copy />Copy Day</SatinButton>
                            <SatinButton onClick={() => open('day', null)} disabled={!shareRows.length}><Share2 />Share</SatinButton>
                          </div>
                        </div>
                        {viewMode !== 'flyers' && <div className={styles.heading}><span>Start{zoneShort && ` (${zoneShort})`}</span><span>Tournament</span><span>Buy-In + Fee</span><span>Entries</span><span>Status</span></div>}
                        {rows.length ? (
                        <div className={viewMode === 'flyers' ? styles.flyers : styles.rows}>
                          {rows.map(t => {
                            const count = Number(t.current_entries || 0);
                            const status = t.status || 'scheduled';
                            return <SatinButton key={t.id} variant="card" className={styles.event} pressed={selected?.id === t.id}
                                onClick={() => { setPicked(t.id); if (window.matchMedia('(max-width: 940px)').matches) document.getElementById('calendar-detail')?.scrollIntoView({block:'start'}); }}>
                              {viewMode === 'flyers' && <img alt="" loading="lazy" src={eventCover(t)} />}
                              <span>{agenda && <small>{formatDateKey(businessDateKey(t.scheduled_start,venueTz),{month:'short',day:'numeric'})}</small>}{formatVenueTime(t.scheduled_start, venueTz)}</span>
                              <b>{t.name || 'Tournament'}</b>
                              <span>{entryLabel(t)}</span>
                              <span>{count} / {t.max_entries || '∞'}{t.max_entries > 0 && <progress value={count} max={t.max_entries} />}</span>
                              <span data-status={status}>{formatStatusLabel(status)}{t.settings?.test_batch != null ? <small>Test</small> : t.broadcast_to_smarter === false && <small>Hidden</small>}</span>
                              <ChevronRight />
                            </SatinButton>;
                          })}
                        </div>
                        ) : loading ? null : (
                            <div className={styles.empty}><CalendarDays size={38} />{search || filter !== 'all' ? 'No Matching Events' : 'No Tournaments Scheduled'}
                              {search || filter !== 'all' ? <SatinButton onClick={() => {setSearch('');setFilter('all');}}>Clear Filters</SatinButton> :
                                <SatinButton variant="primary" onClick={() => open('add',null)}><Plus />New Tournament On This Date</SatinButton>}
                            </div>
                        )}
                      </section>
                      {selected ? <aside className={styles.detail} id="calendar-detail">
                        <div className={styles.hero} style={{backgroundImage:'linear-gradient(90deg,rgba(1,9,24,.93),rgba(2,10,20,.48) 49%,transparent 80%),url("' + eventCover(selected) + '")'}}>
                          <small>{selected.settings?.featured ? '★ Featured' : formatStatusLabel(selected.status)}</small>
                          <SatinButton aria-label="Change Cover" onClick={() => open('image')}><ImageIcon /></SatinButton>
                          <strong>{agenda && 'Selected · '}{selected.name || 'Tournament'}</strong>
                          <b>{formatDateKey(activeDay,{month:'short',day:'numeric'})} • {formatVenueTime(selected.scheduled_start,venueTz)} {zoneShort}</b>
                        </div>
                        <div className={styles.stats}>
                          <div>Buy-In + Fee<b>{entryLabel(selected)}</b></div>
                          <div>Starting Stack<b>{stackLabel(selected.starting_chips)}</b></div>
                          <div>Entries<b>{selected.current_entries || 0} / {selected.max_entries || '∞'}</b></div>
                        </div>
                        <div className={styles.facts}>
                          <p><Spade fill="currentColor" />{gameLabel(selected)}<span>{formatStatusLabel(selected.tournament_type || 'Tournament')}</span></p>
                          <p><Clock />Registration Closes<span title={scheduledRegistrationClose(selected) ? 'Scheduled Cutoff Based On The Blind Structure' : undefined}>{registrationLabel(selected,venueTz)}</span></p>
                        </div>
                        <div className={styles.visibility}>
                          <CloudCheck /><div><b>Show On Club Page</b><small>{selected.settings?.test_batch != null ? 'Test Events Stay Private' : !club ? 'No Verified Public Page' : published(selected) ? 'Changes Sync To Upcoming Events' : selected.broadcast_to_smarter ? 'Outside The Public Schedule' : 'Hidden From Upcoming Events'}</small></div>
                          <SatinButton role="switch" aria-checked={!!selected.broadcast_to_smarter && selected.settings?.test_batch == null} aria-label="Show On Club Page" disabled={busy || loading || selected.settings?.test_batch != null || (!club && !selected.broadcast_to_smarter) || ['completed','cancelled'].includes(selected.status)} onClick={() => setVisibility(selected)}><i /></SatinButton>
                        </div>
                        <div className={styles.actions}>
                          <SatinButton onClick={() => open('edit')}><Edit2 />Edit Event</SatinButton>
                          <SatinButton variant="primary" onClick={() => open('share')} disabled={!published(selected)}><Share2 />Share Event</SatinButton>
                          <SatinButton disabled={!['scheduled','registration'].includes(selected.status)} onClick={() => openReschedule(selected)}><CalendarClock />Reschedule</SatinButton>
                          <div>
                            <SatinButton onClick={() => open('image')}><ImageIcon />Change Image</SatinButton>
                            <SatinButton aria-label="Event Options" title="Event Options" onClick={() => open('options')}><MoreHorizontal /></SatinButton>
                          </div>
                        </div>
                        <div className={styles.bottom}>
                          <SatinButton variant="ghost" onClick={() => router.push(`/commander/td/${selected.id}`)}><Play />TD Controls</SatinButton>
                          {!['completed','cancelled'].includes(selected.status) && <SatinButton variant="ghost" onClick={() => handleCancelEvent(selected)}><Trash2 />Remove Event</SatinButton>}
                        </div>
                      </aside> : <aside className={styles.detail}><div className={styles.empty}><Users />Select An Event To View Details</div></aside>}
                    </div>))}
                  </div>
                </div>
            </div>
            {dialog?.kind === 'copy' ? <CopyDayModal venueId={venueId} today={dialog.day} onClose={() => setDialog(null)} onDone={msg => {setDialog(null);refreshed(msg);}} />
            : dialog && <CalendarDialog {...dialog} club={club} venue={staff} zone={venueTz} url={socialEndpoint}
                close={() => setDialog(null)} done={(msg,created) => {setDialog(null);if(created?.id){ broadcastChange('tournaments'); router.push(`/commander/td/${created.id}`); return; } refreshed(msg);}}
                agenda={() => {setDialog(null);setViewMode('agenda');}}
                clone={() => {setDialog(null);openClone(dialog.event);}}
                settings={() => router.push('/commander/tournaments/' + dialog.event.id + '/settings')}
                advanced={() => {setDialog(null);setShowCreateModal(true);}} print={printSchedule} csv={exportScheduleCsv}
                playerRows={(tournamentsByDateKey[activeDay] || []).filter(t => published(t))} />}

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
                onSubmit={(created) => {
                    broadcastChange('tournaments');
                    if (created?.id) {
                        router.push(`/commander/td/${created.id}`);
                        return;
                    }
                    fetchTournaments();
                    setToast({ type: 'success', text: 'Tournament Added To Schedule.' });
                }}
                venueId={venueId}
            />

            {toast && (
                <div className="fixed top-6 left-4 right-4 z-[99999] pointer-events-none flex justify-center">
                    <div className={`max-w-md w-full px-4 py-3 rounded-xl text-sm font-semibold text-white shadow-lg ${toast.type === 'error' ? 'bg-[#EF4444]' : 'bg-[#0C55C0]'}`}>
                        {toast.text}
                    </div>
                </div>
            )}

            <ConfirmDialog />
        </CommanderLayout>
    );
}
