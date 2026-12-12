/**
 * Tournament Settings - Venue Saved Templates CRUD, Built-In Starters & Configurable Event Launcher
 * Full CRUD wired to /api/commander/tournaments/templates + custom Date/Time & Multi-Flight launch
 * UI: Dark industrial sci-fi gaming theme, no emojis, Inter font
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
    Trophy, Zap, Crown, Target, RefreshCw, Rocket, Crosshair, ChevronRight,
    Settings, Clock, Loader2, Eye, Copy, Timer, Plus, Edit2, Trash2, Bookmark, X, Play, Layers
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { broadcastChange } from '../../src/lib/commander/useCommanderSync';
import TemplateComparison, { TemplateFacts } from '../../src/components/commander/tournaments/TemplateComparison';
import TournamentSetupReview from '../../src/components/commander/tournaments/TournamentSetupReview';
import { isBountyFormat } from '../../src/lib/commander/tournamentFormat';
import BlindStructureEditor from '../../src/components/commander/tournaments/BlindStructureEditor';
import { TOURNAMENT_TEMPLATES, TOURNAMENT_TYPES, formatChips } from '../../src/components/commander/tournaments/tournamentTemplates';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { normalizeStructure, validateBlindStructure } from '../../src/lib/commander/structureValidation';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { addDaysToKey, businessDateKey, zonedTimeToDate, zonedParts } from '../../src/lib/commander/businessDate';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const ICON_MAP = {
    Trophy, Zap, Crown, Target, RefreshCw, Rocket, Crosshair
};

const DEFAULT_CUSTOM_BLINDS = [
    { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
    { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
    { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
    { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
    { is_break: true, duration: 10, label: 'Break' },
    { level: 5, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
    { level: 6, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 20 },
];

const TEMPLATE_STEPS = [
    {
        title: 'Clock And Shot Clock',
        body: 'Pick The Clock Display Preset New Tournaments Use, And Turn The Dealer Shot Clock On Or Off.',
    },
    {
        title: 'Saved Venue Templates',
        body: 'Create, Edit, Or Delete Custom Venue Templates With Full Blind Structures, Bounty Config, And Freeroll Support.',
        target: '[data-tour="tt-venue-templates"]',
    },
    {
        title: 'Starter Templates',
        body: 'Launch Any Built-In Structure With A Custom Date And Time, Or Save It To Your Venue Library.',
        target: '[data-tour="tt-templates"]',
    },
];

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

export default function TournamentSettingsPage() {
    useEffect(() => { busEmit.sessionStart('commander-tournament-settings'); }, []);
    const router = useRouter();
    const timeZone = useVenueTimeZone();
    const { requestConfirm, ConfirmDialog } = useConfirmAction();

    const [staff, setStaff] = useState(null);
    const [venue, setVenue] = useState(null);
    const [venueTemplates, setVenueTemplates] = useState([]);
    const [templatesLoading, setTemplatesLoading] = useState(true);
    const [templatesError, setTemplatesError] = useState(null);
    const [viewingStructure, setViewingStructure] = useState(null);
    const [creating, setCreating] = useState(false);
    const [createSuccess, setCreateSuccess] = useState(null);
    const [clockPresets, setClockPresets] = useState([]);
    const [selectedPreset, setSelectedPreset] = useState('');
    const [screens, setScreens] = useState([]);
    const [screensError, setScreensError] = useState('');
    const [presetError, setPresetError] = useState('');
    const [review, setReview] = useState(false);
    const [editTarget, setEditTarget] = useState('');
    const [launchError, setLaunchError] = useState('');
    const [createdEvent, setCreatedEvent] = useState(null);
    const submittedPayload = useRef(null);
    const submitting = useRef(false);

    useEffect(() => {
        if (review || !editTarget) return;
        const field = document.getElementById(editTarget);
        if (field?.tagName === 'DETAILS') field.open = true;
        field?.focus();
        setEditTarget('');
    }, [review, editTarget]);
    const [shotClockEnabled, setShotClockEnabled] = useState(false);
    const [shotClockSeconds, setShotClockSeconds] = useState(30);
    const [parentEvents, setParentEvents] = useState([]);

    // Configurable Launch Modal (P1-04)
    const [launchTemplate, setLaunchTemplate] = useState(null);
    const [launchForm, setLaunchForm] = useState({
        name: '',
        scheduled_start: '',
        buyin_amount: '0',
        buyin_fee: '0',
        bounty_amount: '',
        is_multi_day: false,
        total_days: '2',
        day_number: '1',
        flight_label: '',
        parent_tournament_id: '',
        bag_and_tag_level: '',
    });

    // Venue Template Editor Modal (CRUD)
    const [editorOpen, setEditorOpen] = useState(false);
    const [editingTemplateId, setEditingTemplateId] = useState(null);
    const [savingTemplate, setSavingTemplate] = useState(false);
    const [tplForm, setTplForm] = useState({
        name: '',
        tournament_type: 'freezeout',
        buyin_amount: '100',
        buyin_fee: '20',
        bounty_amount: '',
        starting_chips: '15000',
        late_registration_levels: '6',
        max_entries: '',
        allows_rebuys: false,
        rebuy_amount: '',
        rebuy_chips: '',
        rebuy_end_level: '6',
        allows_addon: false,
        addon_amount: '',
        addon_chips: '',
        blind_structure: DEFAULT_CUSTOM_BLINDS.map(l => ({ ...l })),
    });

    // Room defaults from Settings (Default Starting Chips, Late Registration
    // Levels) pre-fill a new template (wave-2 QA D-8).
    const [roomDefaults, setRoomDefaults] = useState({ starting_chips: 15000, late_registration_levels: 6 });
    useEffect(() => {
        const ctrl = new AbortController();
        (async () => {
            try {
                const res = await commanderFetch('/api/commander/settings', { signal: ctrl.signal });
                const json = await readJson(res);
                if (apiFailed(res, json)) return;
                const d = apiData(json);
                const chips = Number(d.default_starting_chips);
                const levels = Number(d.late_reg_levels);
                const next = {
                    starting_chips: Number.isFinite(chips) && chips > 0 ? chips : 15000,
                    late_registration_levels: d.late_reg_levels !== null && d.late_reg_levels !== undefined && Number.isFinite(levels) ? levels : 6,
                };
                setRoomDefaults(next);
                setTplForm((prev) => (prev.name ? prev : {
                    ...prev,
                    starting_chips: String(next.starting_chips),
                    late_registration_levels: String(next.late_registration_levels),
                }));
            } catch (e) {
                if (e?.name !== 'AbortError') console.warn('[tournament-settings] room defaults:', e?.message || e);
            }
        })();
        return () => ctrl.abort();
    }, []);

    const [toast, setToast] = useState(null);
    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(t);
    }, [toast]);

    const fetchClockPresets = useCallback(async (signal = undefined) => {
        try {
            const res = await commanderFetch('/api/commander/clock-presets', signal ? { signal } : {});
            const json = await readJson(res);
            if (!apiFailed(res, json)) {
                const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).presets);
                setClockPresets(list);
                setPresetError('');
                const def = list.find(p => p.is_default);
                if (def) setSelectedPreset(def.id);
            } else setPresetError('Clock Presets Could Not Be Loaded.');
        } catch (err) {
            if (err?.name !== 'AbortError') setPresetError('Clock Presets Could Not Be Loaded.');
        }
    }, []);

    const fetchScreens = useCallback(async (signal) => {
        try {
            const res = await commanderFetch('/api/commander/displays/status', { signal });
            const json = await readJson(res);
            if (apiFailed(res, json) || !Array.isArray(json?.data)) throw new Error('Display List Unavailable');
            setScreens(asArray(json?.data).filter(d => ['tv', 'monitor', 'projector'].includes(d.device_type)));
            setScreensError('');
        } catch (err) {
            if (err?.name !== 'AbortError') setScreensError('Paired Displays Could Not Be Loaded.');
        }
    }, []);

    const fetchVenueTemplates = useCallback(async (vid, signal = undefined) => {
        if (!vid) return;
        setTemplatesLoading(true);
        try {
            const res = await commanderFetch(
                `/api/commander/tournaments/templates?venue_id=${encodeURIComponent(vid)}`,
                signal ? { signal } : {}
            );
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setTemplatesError(extractError(json, 'Could Not Load Saved Templates'));
                return;
            }
            setTemplatesError(null);
            setVenueTemplates(asArray(apiData(json).templates));
        } catch (err) {
            if (err?.name === 'AbortError') return;
            console.warn(err);
            setTemplatesError('Could Not Load Saved Templates');
        } finally {
            setTemplatesLoading(false);
        }
    }, []);

    const fetchParentEvents = useCallback(async (vid, signal = undefined) => {
        if (!vid) return;
        try {
            const res = await commanderFetch(
                `/api/commander/tournaments?venue_id=${encodeURIComponent(vid)}&status=current_future&limit=100`,
                signal ? { signal } : {}
            );
            const json = await readJson(res);
            if (!apiFailed(res, json)) {
                setParentEvents(asArray(apiData(json).tournaments));
            }
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn(err);
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const storedStaff = getStaffSession();
        if (!storedStaff) {
            router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
            return () => controller.abort();
        }
        try {
            const staffData = JSON.parse(storedStaff);
            if (!staffData.venue_id) {
                router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
                return () => controller.abort();
            }
            setStaff(staffData);
            setVenue({ id: staffData.venue_id, name: staffData.venue_name });
            fetchClockPresets(controller.signal);
            fetchScreens(controller.signal);
            fetchVenueTemplates(staffData.venue_id, controller.signal);
            fetchParentEvents(staffData.venue_id, controller.signal);
        } catch {
            router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        }
        return () => controller.abort();
    }, [router, fetchClockPresets, fetchScreens, fetchVenueTemplates, fetchParentEvents]);

    /* ── Open Configurable Launch Modal ── */
    const openLaunchModal = (template) => {
        const check = validateBlindStructure(template.blind_structure);
        const hard = check.errors.filter(e => e.severity === 'error');
        if (hard.length > 0) {
            setToast({
                type: 'error',
                text: `Blind Structure Cannot Be Used: ${hard[0].message}`
            });
            return;
        }
        submittedPayload.current = null;
        setCreatedEvent(null);
        setReview(false);
        setLaunchError('');
        setLaunchTemplate(template);
        setLaunchForm({
            setup_request_id: window.crypto.randomUUID(),
            broadcast_to_smarter: true,
            blind_structure: normalizeStructure(template.blind_structure),
            late_registration_levels: template.late_registration_levels ?? 6,
            clock_preset_id: template.settings?.clock_preset_id ?? selectedPreset,
            device_id: '',
            name: (template.name || 'Tournament').replace(/\s+Template$/i, ''),
            scheduled_start: addDaysToKey(businessDateKey(new Date(), timeZone), 1) + 'T19:00',
            buyin_amount: String(template.buyin_amount ?? 0),
            buyin_fee: String(template.buyin_fee ?? 0),
            bounty_amount: template.bounty_amount != null ? String(template.bounty_amount) : '',
            is_multi_day: false,
            total_days: '2',
            day_number: '1',
            flight_label: '',
            parent_tournament_id: '',
            bag_and_tag_level: '',
        });
    };

    /* ── Submit Launch Event (P0-09 fixed: parse JSON before status check, handle $0 freeroll) ── */
    async function confirmLaunchTournament() {
        if (submitting.current) return;
        if (!launchTemplate || !venue?.id) return;
        if (!launchForm.name.trim() || !launchForm.scheduled_start) {
            setLaunchError('Event Name And Start Time Are Required.');
            return;
        }
        const [startDay, wallTime] = launchForm.scheduled_start.split('T');
        const [hour, minute] = (wallTime || '').split(':').map(Number);
        const startDate = zonedTimeToDate(startDay, timeZone, hour, minute);
        const wall = startDate && zonedParts(startDate, timeZone);
        if (!wall || wall.hour !== hour || wall.minute !== minute) {
            setLaunchError('Enter A Valid Start Date And Time.');
            return;
        }
        const buyinNum = Number(launchForm.buyin_amount);
        const feeNum = Number(launchForm.buyin_fee);
        if (!Number.isFinite(buyinNum) || buyinNum < 0 || !Number.isFinite(feeNum) || feeNum < 0) {
            setLaunchError('Buy-In And House Fee Must Be Zero Or Greater.');
            return;
        }

        const structureError = validateBlindStructure(launchForm.blind_structure).errors.find(e => e.severity === 'error');
        const cutoff = Number(launchForm.late_registration_levels);
        if (structureError || launchForm.late_registration_levels === '' || !Number.isInteger(cutoff) || cutoff < 0 || cutoff > launchForm.blind_structure.filter(l => !l.is_break).length) {
            setLaunchError(structureError?.message || 'Choose A Registration Cutoff Within The Playing Levels.');
            return;
        }
        if (launchForm.clock_preset_id && !clockPresets.some(preset => String(preset.id) === String(launchForm.clock_preset_id))) {
            setLaunchError('The Saved Clock Preset Is Unavailable. Choose A Clock Preset Or The Default Theme.');
            return;
        }
        setLaunchError('');
        if (!review) {
            setReview(true);
            return;
        }

        submitting.current = true;
        setCreating(true);
        setCreateSuccess(null);
        try {
            const payload = submittedPayload.current || {
                setup_request_id: launchForm.setup_request_id,
                venue_id: venue.id,
                name: launchForm.name.trim(),
                tournament_type: launchTemplate.tournament_type || 'freezeout',
                buyin_amount: buyinNum,
                buyin_fee: feeNum,
                starting_chips: launchTemplate.starting_chips || 15000,
                scheduled_start: startDate.toISOString(),
                blind_structure: launchForm.blind_structure,
                break_schedule: launchTemplate.break_schedule || [],
                leaderboard_id: launchTemplate.leaderboard_id ?? null,
                payout_structure: launchTemplate.payout_structure || [],
                late_registration_levels: cutoff,
                allows_rebuys: Boolean(launchTemplate.allows_rebuys),
                rebuy_amount: launchTemplate.rebuy_amount ?? null,
                rebuy_chips: launchTemplate.rebuy_chips ?? null,
                max_rebuys: launchTemplate.max_rebuys ?? null,
                rebuy_end_level: launchTemplate.rebuy_end_level ?? null,
                allows_addon: Boolean(launchTemplate.allows_addon),
                addon_amount: launchTemplate.addon_amount ?? null,
                addon_chips: launchTemplate.addon_chips ?? null,
                addon_at_break: launchTemplate.addon_at_break ?? null,
                max_entries: launchTemplate.max_entries ?? null,
                bounty_amount: !isBountyFormat(launchTemplate.tournament_type) ? null : (launchForm.bounty_amount !== '' ? Number(launchForm.bounty_amount) : (launchTemplate.bounty_amount ?? null)),
                is_multi_day: launchForm.is_multi_day,
                total_days: launchForm.is_multi_day ? Math.max(2, Number(launchForm.total_days) || 2) : 1,
                day_number: launchForm.is_multi_day ? Math.max(1, Number(launchForm.day_number) || 1) : 1,
                flight_label: launchForm.is_multi_day && launchForm.flight_label.trim() ? launchForm.flight_label.trim() : null,
                parent_tournament_id: launchForm.is_multi_day && launchForm.parent_tournament_id ? launchForm.parent_tournament_id : null,
                bag_and_tag_level: launchForm.is_multi_day && launchForm.bag_and_tag_level ? Number(launchForm.bag_and_tag_level) : null,
                status: 'scheduled',
                broadcast_to_smarter: launchForm.broadcast_to_smarter,
                settings: {
                    ...((launchTemplate.settings && typeof launchTemplate.settings === 'object') ? launchTemplate.settings : {}),
                    clock_preset_id: launchForm.clock_preset_id || null,
                    ...(shotClockEnabled ? { shot_clock_enabled: true, shot_clock_seconds: shotClockSeconds } : {})
                }
            };

            let created = createdEvent;
            if (!created) {
                submittedPayload.current = payload;
                const res = await commanderFetch('/api/commander/tournaments', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await readJson(res);
                if (apiFailed(res, data)) {
                    if (res.status >= 400 && res.status < 500 && res.status !== 409) submittedPayload.current = null;
                    setLaunchError(extractError(data, 'Schedule Could Not Be Confirmed. Retry This Setup To Check The Same Event.'));
                    return;
                }
                created = apiData(data).tournament;
                if (!created?.id || String(created.id) !== launchForm.setup_request_id) {
                    setLaunchError('Schedule Could Not Be Confirmed. Retry This Setup To Check The Same Event.');
                    return;
                }
                setCreatedEvent(created);
                broadcastChange('tournaments');
                if (payload.broadcast_to_smarter) {
                    try {
                        await commanderFetch('/api/commander/sync-tournament-to-club', {
                            method: 'POST', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ venue_id: venue.id, tournament: created })
                        });
                    } catch (err) { console.warn('[App] Club page sync skipped:', err?.message || err); }
                }
            }

            if (launchForm.device_id) {
                const res = await commanderFetch('/api/commander/displays/' + encodeURIComponent(launchForm.device_id) + '/config', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ display_mode: 'clock', clock_tournament_id: created.id })
                });
                const json = await readJson(res);
                const display = apiData(json).display;
                if (apiFailed(res, json) || display?.display_mode !== 'clock' || String(display?.clock_tournament_id) !== String(created.id)) {
                    setLaunchError('Event Scheduled. Screen Assignment Could Not Be Confirmed. Retry The Screen Assignment Or Open Tournament Clocks.');
                    return;
                }
            }

            setCreateSuccess({ id: created.id, name: launchForm.name.trim() });
            setLaunchTemplate(null);
            setToast({ type: 'success', text: `"${launchForm.name.trim()}" Created.` });

        } catch (err) {
            console.warn('Failed to create tournament:', err);
            setLaunchError('Setup Could Not Be Confirmed. Retry To Finish The Same Event.');
        } finally {
            submitting.current = false;
            setCreating(false);
        }
    }

    /* ── Venue Template CRUD Handlers ── */
    const openCreateTemplate = (seed = null) => {
        setEditingTemplateId(null);
        setTplForm({
            name: seed ? `${seed.name} Custom` : '',
            tournament_type: seed?.tournament_type || 'freezeout',
            buyin_amount: String(seed?.buyin_amount ?? 100),
            buyin_fee: String(seed?.buyin_fee ?? 20),
            bounty_amount: seed?.bounty_amount != null ? String(seed.bounty_amount) : '',
            starting_chips: String(seed?.starting_chips ?? roomDefaults.starting_chips),
            late_registration_levels: String(seed?.late_registration_levels ?? roomDefaults.late_registration_levels),
            max_entries: seed?.max_entries != null ? String(seed.max_entries) : '',
            allows_rebuys: Boolean(seed?.allows_rebuys),
            rebuy_amount: seed?.rebuy_amount != null ? String(seed.rebuy_amount) : '',
            rebuy_chips: seed?.rebuy_chips != null ? String(seed.rebuy_chips) : '',
            rebuy_end_level: String(seed?.rebuy_end_level ?? 6),
            allows_addon: Boolean(seed?.allows_addon),
            addon_amount: seed?.addon_amount != null ? String(seed.addon_amount) : '',
            addon_chips: seed?.addon_chips != null ? String(seed.addon_chips) : '',
            blind_structure: Array.isArray(seed?.blind_structure) && seed.blind_structure.length > 0
                ? seed.blind_structure.map(l => ({ ...l }))
                : DEFAULT_CUSTOM_BLINDS.map(l => ({ ...l })),
        });
        setEditorOpen(true);
    };

    const openEditTemplate = (tpl) => {
        setEditingTemplateId(tpl.id);
        setTplForm({
            name: tpl.name || '',
            tournament_type: tpl.tournament_type || 'freezeout',
            buyin_amount: String(tpl.buyin_amount ?? 0),
            buyin_fee: String(tpl.buyin_fee ?? 0),
            bounty_amount: tpl.bounty_amount != null ? String(tpl.bounty_amount) : '',
            starting_chips: String(tpl.starting_chips ?? 15000),
            late_registration_levels: String(tpl.late_registration_levels ?? 6),
            max_entries: tpl.max_entries != null ? String(tpl.max_entries) : '',
            allows_rebuys: Boolean(tpl.allows_rebuys),
            rebuy_amount: tpl.rebuy_amount != null ? String(tpl.rebuy_amount) : '',
            rebuy_chips: tpl.rebuy_chips != null ? String(tpl.rebuy_chips) : '',
            rebuy_end_level: String(tpl.rebuy_end_level ?? 6),
            allows_addon: Boolean(tpl.allows_addon),
            addon_amount: tpl.addon_amount != null ? String(tpl.addon_amount) : '',
            addon_chips: tpl.addon_chips != null ? String(tpl.addon_chips) : '',
            blind_structure: Array.isArray(tpl.blind_structure) && tpl.blind_structure.length > 0
                ? tpl.blind_structure.map(l => ({ ...l }))
                : DEFAULT_CUSTOM_BLINDS.map(l => ({ ...l })),
        });
        setEditorOpen(true);
    };

    const handleSaveTemplate = async () => {
        if (!venue?.id) return;
        if (!tplForm.name.trim()) {
            setToast({ type: 'error', text: 'Template Name Is Required.' });
            return;
        }
        const check = validateBlindStructure(tplForm.blind_structure);
        const hard = check.errors.filter(e => e.severity === 'error');
        if (hard.length > 0) {
            setToast({ type: 'error', text: `Blind Structure Error: ${hard[0].message}` });
            return;
        }

        const buyinNum = Number(tplForm.buyin_amount);
        const feeNum = Number(tplForm.buyin_fee);
        const chipsNum = Number(tplForm.starting_chips);
        if (!Number.isFinite(buyinNum) || buyinNum < 0 || !Number.isFinite(feeNum) || feeNum < 0) {
            setToast({ type: 'error', text: 'Buy-In And House Fee Must Be Zero Or Greater.' });
            return;
        }
        if (!Number.isFinite(chipsNum) || chipsNum <= 0) {
            setToast({ type: 'error', text: 'Starting Chips Must Be Greater Than Zero.' });
            return;
        }

        setSavingTemplate(true);
        try {
            const payload = {
                venue_id: venue.id,
                name: tplForm.name.trim(),
                tournament_type: tplForm.tournament_type,
                buyin_amount: buyinNum,
                buyin_fee: feeNum,
                bounty_amount: tplForm.bounty_amount !== '' ? Number(tplForm.bounty_amount) : null,
                starting_chips: chipsNum,
                late_registration_levels: tplForm.late_registration_levels === '' ? roomDefaults.late_registration_levels : Number(tplForm.late_registration_levels),
                max_entries: tplForm.max_entries ? parseInt(tplForm.max_entries, 10) : null,
                allows_rebuys: tplForm.allows_rebuys,
                rebuy_amount: tplForm.allows_rebuys && tplForm.rebuy_amount !== '' ? Number(tplForm.rebuy_amount) : null,
                rebuy_chips: tplForm.allows_rebuys && tplForm.rebuy_chips !== '' ? Number(tplForm.rebuy_chips) : null,
                rebuy_end_level: tplForm.allows_rebuys ? (Number(tplForm.rebuy_end_level) || 6) : null,
                allows_addon: tplForm.allows_addon,
                addon_amount: tplForm.allows_addon && tplForm.addon_amount !== '' ? Number(tplForm.addon_amount) : null,
                addon_chips: tplForm.allows_addon && tplForm.addon_chips !== '' ? Number(tplForm.addon_chips) : null,
                blind_structure: tplForm.blind_structure,
            };

            const isEdit = Boolean(editingTemplateId);
            const url = isEdit
                ? `/api/commander/tournaments/templates/${editingTemplateId}`
                : '/api/commander/tournaments/templates';

            const res = await commanderFetch(url, {
                method: isEdit ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Save Template.') });
                return;
            }
            setToast({ type: 'success', text: isEdit ? 'Venue Template Updated.' : 'Venue Template Saved.' });
            setEditorOpen(false);
            setEditingTemplateId(null);
            fetchVenueTemplates(venue.id);
        } catch (err) {
            console.warn('Save template error:', err);
            setToast({ type: 'error', text: 'Failed To Save Template.' });
        } finally {
            setSavingTemplate(false);
        }
    };

    const handleDeleteTemplate = (tpl) => {
        requestConfirm(
            `Delete Venue Template "${tpl.name}"? Existing Tournaments Will Not Be Affected.`,
            async () => {
                try {
                    const res = await commanderFetch(`/api/commander/tournaments/templates/${tpl.id}`, {
                        method: 'DELETE'
                    });
                    const json = await readJson(res);
                    if (apiFailed(res, json)) {
                        setToast({ type: 'error', text: extractError(json, 'Failed To Delete Template.') });
                        return;
                    }
                    setToast({ type: 'success', text: 'Venue Template Deleted.' });
                    fetchVenueTemplates(venue.id);
                } catch (err) {
                    console.warn('Delete template error:', err);
                    setToast({ type: 'error', text: 'Failed To Delete Template.' });
                }
            },
            { confirmLabel: 'Delete Template', variant: 'danger' }
        );
    };

    if (!staff) {
        return (
            <CommanderLayout title="Tournament Templates | Commander" backHref="/commander/dashboard?card=tournaments">
                <SEOHead title="Commander - Tournament Settings" description="Club Commander Poker Room Management Tool." noindex={true} />
                <div className="cmd-page flex items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
                </div>
            </CommanderLayout>
        );
    }

    return (
        <CommanderLayout title={`Tournament Templates | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=tournaments">
            <SEOHead
                title="Commander - Tournament Settings"
                description="Club Commander Poker Room Management Tool."
                noindex={true}
            />
            <div className="cmd-page">
                <div className="max-w-4xl mx-auto px-4 py-4 space-y-6">

                    {/* Success Banner with Direct TD Launch */}
                    {createSuccess && (
                        <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg flex items-center justify-between gap-3 flex-wrap animate-fadeIn">
                            <div className="flex items-center gap-3">
                                <Trophy className="w-5 h-5 text-[#F2F7FF]" />
                                <span className="text-sm text-[#F2F7FF] font-medium">
                                    &ldquo;{createSuccess.name}&rdquo; Created And Added To Schedule.
                                </span>
                            </div>
                            {createSuccess.id && (
                                <SatinButton variant="primary"
                                    onClick={() => router.push(`/commander/td/${createSuccess.id}`)}
                                    className="px-3 py-1.5 rounded-lg text-[#040D18] text-xs font-bold flex items-center gap-1.5"
                                >
                                    <Play className="w-3.5 h-3.5" /> Open TD Console
                                </SatinButton>
                            )}
                        </div>
                    )}

                    <PageBar
                        title="Tournament Templates"
                        summary="Manage Saved Venue Templates Or Launch From Pre-Built Structures With Custom Date, Time, And Multi-Flight Linking."
                        steps={TEMPLATE_STEPS}
                    >
                        <SatinButton variant="primary"
                            onClick={() => openCreateTemplate()}
                            className="h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center gap-2 flex-shrink-0"
                        >
                            <Plus className="w-4 h-4" /> New Venue Template
                        </SatinButton>
                    </PageBar>

                    <TemplateComparison templates={[...venueTemplates, ...TOURNAMENT_TEMPLATES]} onLaunch={openLaunchModal} />

                    {/* Saved Venue Templates Section (P1-04 Full CRUD) */}
                    <div className="space-y-3" data-tour="tt-venue-templates">
                        <div className="flex items-center justify-between">
                            <h2 className="text-lg font-semibold text-white">Saved Venue Templates ({venueTemplates.length})</h2>

                        </div>

                        {templatesError ? (
                            <LoadError message={templatesError} onRetry={() => fetchVenueTemplates(venue.id)} />
                        ) : templatesLoading ? (
                            <div className="cmd-panel p-6 text-center">
                                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF] mx-auto" />
                            </div>
                        ) : venueTemplates.length === 0 ? (
                            <div className="cmd-panel p-6 text-center">
                                <Bookmark className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" />
                                <p className="text-sm text-[#BDD0E2] mb-1">No Saved Venue Templates Yet</p>
                                <p className="text-xs text-[#9FB3C8]">Choose New Venue Template Or Save Any Starter Template Below.</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {venueTemplates.map(tpl => {
                                    const expandKey = `venue-${tpl.id}`;
                                    const isExpanded = viewingStructure === expandKey;
                                    const levelCount = Array.isArray(tpl.blind_structure) ? tpl.blind_structure.filter(l => !l.is_break).length : 0;

                                    return (
                                        <div key={tpl.id} className="cmd-panel overflow-hidden border-[#1054AE]/30">
                                            <div className="p-4">
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <h3 className="text-base font-semibold text-white truncate">{tpl.name}</h3>
                                                        <p className="text-xs text-[#F2F7FF] capitalize mt-0.5">
                                                            {tpl.tournament_type || 'Freezeout'} · {levelCount} Levels
                                                        </p>
                                                    </div>
                                                    <div className="flex items-center gap-1 flex-shrink-0">
                                                        <SatinButton variant="secondary"
                                                            onClick={() => openEditTemplate(tpl)}
                                                            title="Edit Template"
                                                            aria-label="Edit Template"
                                                            className="p-2 rounded-lg hover:bg-[#132240] text-[#F2F7FF]"
                                                        >
                                                            <Edit2 className="w-3.5 h-3.5" />
                                                        </SatinButton>
                                                        <SatinButton variant="danger"
                                                            onClick={() => handleDeleteTemplate(tpl)}
                                                            title="Delete Template"
                                                            aria-label="Delete Template"
                                                            className="p-2 rounded-lg hover:bg-[#EF4444]/15 text-[#EF4444]"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </SatinButton>
                                                    </div>
                                                </div>

                                                <TemplateFacts template={tpl} />

                                                {(tpl.bounty_amount > 0 || tpl.allows_rebuys || tpl.allows_addon) && (
                                                    <div className="mt-2 flex gap-2 flex-wrap">
                                                        {tpl.bounty_amount > 0 && (
                                                            <span className="px-2 py-0.5 bg-[#EF4444]/10 rounded text-xs text-[#EF4444]">
                                                                ${tpl.bounty_amount} Bounty
                                                            </span>
                                                        )}
                                                        {tpl.allows_rebuys && (
                                                            <span className="px-2 py-0.5 bg-[#1054AE]/10 rounded text-xs text-[#F2F7FF]">
                                                                Rebuys L1-{tpl.rebuy_end_level || 6}
                                                            </span>
                                                        )}
                                                        {tpl.allows_addon && (
                                                            <span className="px-2 py-0.5 bg-[#1054AE]/10 rounded text-xs text-[#F2F7FF]">
                                                                Add-On: {formatChips(tpl.addon_chips || 0)}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}

                                                <div className="flex gap-2 mt-3">
                                                    <button
                                                        onClick={() => openLaunchModal(tpl)}
                                                        disabled={creating}
                                                        className="flex-1 h-10 cmd-btn cmd-btn-primary flex items-center justify-center gap-2 text-sm font-medium rounded-lg"
                                                    >
                                                        <Play className="w-3.5 h-3.5" /> Launch Event
                                                    </button>
                                                    <SatinButton variant="secondary"
                                                        onClick={() => setViewingStructure(isExpanded ? null : expandKey)}
                                                        className="h-10 px-3 hover:bg-[#132240] rounded-lg transition-colors flex items-center gap-1.5 text-sm text-[#A9BDD1]"
                                                    >
                                                        <Eye className="w-3.5 h-3.5" /> {isExpanded ? 'Hide' : 'Levels'}
                                                    </SatinButton>
                                                </div>
                                            </div>
                                            {isExpanded && (
                                                <div className="border-t border-[#1E3A5F] p-4 bg-[#0A1628]">
                                                    <BlindStructureEditor
                                                        structure={tpl.blind_structure || []}
                                                        onChange={() => {}}
                                                        readOnly={true}
                                                        startingChips={Number(tpl.starting_chips) || 0}
                                                        lateRegLevels={Number(tpl.late_registration_levels) || 0}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Built-In Starter Templates Grid */}
                    <div className="space-y-3">
                        <h2 className="text-lg font-semibold text-white">Starter Structures</h2>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-tour="tt-templates">
                            {TOURNAMENT_TEMPLATES.map((template) => {
                                const IconComponent = ICON_MAP[template.icon] || Trophy;
                                const isExpanded = viewingStructure === template.id;

                                return (
                                    <div key={template.id} className="cmd-panel overflow-hidden">
                                        <div className="p-4">
                                            <div className="flex items-start gap-3">
                                                <div
                                                    className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0"
                                                    style={{ backgroundColor: `${template.color}20` }}
                                                >
                                                    <IconComponent className="w-5 h-5" style={{ color: template.color }} />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <h3 className="text-base font-semibold text-white">{template.name}</h3>
                                                    <p className="text-xs text-[#9FB3C8] mt-0.5 line-clamp-2">{template.description}</p>
                                                </div>
                                            </div>

                                            <TemplateFacts template={template} />

                                            {(template.bounty_amount > 0 || template.allows_rebuys) && (
                                                <div className="mt-2 flex gap-2 flex-wrap">
                                                    {template.bounty_amount > 0 && (
                                                        <span className="px-2 py-0.5 bg-[#EF4444]/10 rounded text-xs text-[#EF4444]">
                                                            ${template.bounty_amount} Bounty
                                                        </span>
                                                    )}
                                                    {template.allows_rebuys && (
                                                        <span className="px-2 py-0.5 bg-[#1054AE]/10 rounded text-xs text-[#F2F7FF]">
                                                            Rebuys L1-{template.rebuy_end_level}
                                                        </span>
                                                    )}
                                                    {template.allows_addon && (
                                                        <span className="px-2 py-0.5 bg-[#1054AE]/10 rounded text-xs text-[#F2F7FF]">
                                                            Add-On: {formatChips(template.addon_chips)} Chips
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            <div className="flex gap-2 mt-3">
                                                <button
                                                    onClick={() => openLaunchModal(template)}
                                                    disabled={creating}
                                                    className="flex-1 h-10 cmd-btn cmd-btn-primary flex items-center justify-center gap-2 text-sm font-medium rounded-lg"
                                                >
                                                    <Copy className="w-3.5 h-3.5" /> Launch Event
                                                </button>
                                                <SatinButton variant="secondary"
                                                    onClick={() => openCreateTemplate(template)}
                                                    title="Customize And Save As Venue Template"
                                                    className="h-10 px-3 hover:bg-[#1B3753] rounded-lg transition-colors flex items-center gap-1.5 text-sm text-[#F2F7FF]"
                                                >
                                                    <Bookmark className="w-3.5 h-3.5" /> Save
                                                </SatinButton>
                                                <SatinButton variant="secondary"
                                                    onClick={() => setViewingStructure(isExpanded ? null : template.id)}
                                                    className="h-10 px-3 hover:bg-[#132240] rounded-lg transition-colors flex items-center gap-1.5 text-sm text-[#A9BDD1]"
                                                >
                                                    <Eye className="w-3.5 h-3.5" /> {isExpanded ? 'Hide' : 'Levels'}
                                                </SatinButton>
                                            </div>
                                        </div>

                                        {isExpanded && (
                                            <div className="border-t border-[#1E3A5F] p-4 bg-[#0A1628]">
                                                <BlindStructureEditor
                                                    structure={template.blind_structure}
                                                    onChange={() => {}}
                                                    readOnly={true}
                                                    startingChips={Number(template.starting_chips) || 0}
                                                    lateRegLevels={Number(template.late_registration_levels) || 0}
                                                />
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Quick Actions */}
                    <div className="space-y-3" data-tour="tt-quick">
                        <h2 className="text-lg font-semibold text-white">Quick Actions</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <button
                                onClick={() => router.push('/commander/tournaments')}
                                className="cmd-panel p-4 flex items-center gap-3 hover:bg-[#132240] transition-colors text-left"
                            >
                                <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                                    <Trophy className="w-5 h-5 text-[#F2F7FF]" />
                                </div>
                                <div>
                                    <p className="text-sm font-medium text-white">Tournament Manager</p>
                                    <p className="text-xs text-[#9FB3C8]">View, Edit, And Manage All Tournaments</p>
                                </div>
                                <ChevronRight className="w-4 h-4 text-[#9FB3C8] ml-auto" />
                            </button>

                            <button
                                onClick={() => router.push('/commander/tournament-controls')}
                                className="cmd-panel p-4 flex items-center gap-3 hover:bg-[#132240] transition-colors text-left"
                            >
                                <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                                    <Clock className="w-5 h-5 text-[#F2F7FF]" />
                                </div>
                                <div>
                                    <p className="text-sm font-medium text-white">Tournament Clock</p>
                                    <p className="text-xs text-[#9FB3C8]">Select A Tournament To Run Its Clock Display</p>
                                </div>
                                <ChevronRight className="w-4 h-4 text-[#9FB3C8] ml-auto" />
                            </button>
                        </div>
                    </div>

                    <details className="cmd-panel p-4 space-y-3">
                        <summary className="cursor-pointer font-semibold">Clock Options</summary>
                    {/* Clock Display Preset Selector */}
                    {clockPresets.length > 0 && (
                        <div className="cmd-panel p-4">
                            <div className="flex items-center justify-between gap-3 flex-wrap">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                                        <Settings className="w-5 h-5 text-[#F2F7FF]" />
                                    </div>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white">Clock Display Preset</h3>
                                        <p className="text-xs text-[#9FB3C8]">Applied To The TV Clock When Tournament Runs</p>
                                    </div>
                                </div>
                                <select
                                    value={selectedPreset}
                                    onChange={e => setSelectedPreset(e.target.value)}
                                    className="bg-[#0D192E] border-2 border-[#1E3A5F] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#1054AE] min-w-[200px]"
                                >
                                    <option value="">No Preset (Default Theme)</option>
                                    {clockPresets.map(p => (
                                        <option key={p.id} value={p.id}>{p.name}{p.is_default ? ' (Default)' : ''}</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    )}

                    {/* Shot Clock Setting */}
                    <div className="cmd-panel p-4">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 bg-[#EF4444]/10 rounded-lg flex items-center justify-center">
                                    <Timer className="w-5 h-5 text-[#EF4444]" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-semibold text-white">Shot Clock</h3>
                                    <p className="text-xs text-[#9FB3C8]">Per-Hand Decision Timer Visible On Dealer Tablets</p>
                                </div>
                            </div>
                            <SatinButton variant={shotClockEnabled ? 'danger' : 'secondary'}
                                onClick={() => setShotClockEnabled(!shotClockEnabled)}
                                aria-label="Toggle Shot Clock"
                                className={`relative w-12 h-6 rounded-full transition-colors ${shotClockEnabled ? '' : ''}`}
                            >
                                <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${shotClockEnabled ? 'translate-x-[26px]' : 'translate-x-0.5'}`} />
                            </SatinButton>
                        </div>
                        {shotClockEnabled && (
                            <div className="mt-3 pt-3 border-t border-[#1E3A5F]">
                                <p className="text-xs text-[#9FB3C8] mb-2">Decision Time</p>
                                <div className="grid grid-cols-4 gap-2">
                                    {[20, 30, 45, 60].map(s => (
                                        <SatinButton variant={shotClockSeconds === s ? 'danger' : 'secondary'}
                                            key={s}
                                            onClick={() => setShotClockSeconds(s)}
                                            className={`py-2.5 rounded-lg text-sm font-semibold transition-colors ${shotClockSeconds === s
                                                ? 'text-white'
                                                : 'text-[#A9BDD1] hover:bg-[#132240]'
                                                }`}
                                        >
                                            {s}s
                                        </SatinButton>
                                    ))}
                                </div>
                                <p className="text-xs text-[#9FB3C8] mt-2 flex items-center gap-1">
                                    <Timer className="w-3.5 h-3.5" /> Dealer Taps To Start Or Reset. Voice Announces &ldquo;5 Seconds&rdquo; At 5s Remaining.
                                </p>
                            </div>
                        )}
                    </div>

                    </details>
                    {/* Tournament Type Reference */}
                    <div className="space-y-3">
                        <h2 className="text-lg font-semibold text-white">Tournament Types Reference</h2>
                        <div className="cmd-panel p-4">
                            <div className="space-y-3">
                                {TOURNAMENT_TYPES.map((type) => (
                                    <div key={type.value} className="flex items-start gap-3 py-2 border-b border-[#1E3A5F]/50 last:border-0">
                                        <span className="text-sm font-medium text-[#F2F7FF] capitalize min-w-[100px]">{type.label}</span>
                                        <span className="text-sm text-[#A9BDD1]">{type.description}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                </div>
            </div>

            {/* ── Configurable Launch Event Modal (P1-04) ── */}
            {launchTemplate && (
                <div
                    className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
                    onClick={() => !creating && setLaunchTemplate(null)}
                >
                    <div role="dialog" aria-modal="true" aria-labelledby="setup-title" className="cmd-panel w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between">
                            <h2 id="setup-title" className="text-base font-bold text-white">{review ? 'Review Tournament Setup' : 'Set Up Tournament'}</h2>
                            <SatinButton variant="secondary"
                                onClick={() => !creating && setLaunchTemplate(null)}
                                aria-label="Close Launch Modal"
                                className="p-2 rounded-lg text-[#BDD0E2]"
                            >
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>

                        {review ? <TournamentSetupReview template={launchTemplate} form={launchForm} timeZone={timeZone}
                            presetName={clockPresets.find(p => String(p.id) === String(launchForm.clock_preset_id))?.name}
                            displayName={screens.find(d => d.device_id === launchForm.device_id)?.device_name || launchForm.device_id}
                            locked={Boolean(submittedPayload.current) || creating}
                            onEdit={id => { setEditTarget(id); setReview(false); setLaunchError(''); }} />
                        : <div className="space-y-3">
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1" htmlFor="event-name">Event Name</label>
                                <input
                                    type="text"
                                    id="event-name"
                                    value={launchForm.name}
                                    onChange={e => setLaunchForm(f => ({ ...f, name: e.target.value }))}
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1" htmlFor="event-start">Start Date And Time ({timeZone})</label>
                                <input
                                    type="datetime-local"
                                    id="event-start"
                                    value={launchForm.scheduled_start}
                                    onChange={e => setLaunchForm(f => ({ ...f, scheduled_start: e.target.value }))}
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Buy-In ($)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        id="event-buyin"
                                    value={launchForm.buyin_amount}
                                        onChange={e => setLaunchForm(f => ({ ...f, buyin_amount: e.target.value }))}
                                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">House Fee ($)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={launchForm.buyin_fee}
                                        onChange={e => setLaunchForm(f => ({ ...f, buyin_fee: e.target.value }))}
                                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                    />
                                </div>
                                {isBountyFormat(launchTemplate.tournament_type) && <div>
                                    <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Bounty ($)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={launchForm.bounty_amount}
                                        onChange={e => setLaunchForm(f => ({ ...f, bounty_amount: e.target.value }))}
                                        placeholder="0"
                                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                    />
                                </div>}
                            </div>

                            <label className="flex items-center gap-2 text-sm">
                                <input id="event-publish" type="checkbox" checked={launchForm.broadcast_to_smarter}
                                    onChange={e => setLaunchForm(f => ({ ...f, broadcast_to_smarter: e.target.checked }))} />
                                Announce On Smarter.Poker
                            </label>
                            <details id="event-structure" tabIndex={-1} className="cmd-panel p-3">
                                <summary className="cursor-pointer font-semibold">Edit Blind Structure</summary>
                                <BlindStructureEditor structure={launchForm.blind_structure}
                                    onChange={rows => setLaunchForm(f => ({ ...f, blind_structure: rows }))}
                                    startingChips={launchTemplate.starting_chips} lateRegLevels={Number(launchForm.late_registration_levels)} />
                            </details>
                            <label className="block text-sm">Close Registration After Level (0 Closes At Start)
                                <input id="event-cutoff" className="block w-full p-2 bg-[#132A42] rounded" type="number" min="0"
                                    value={launchForm.late_registration_levels}
                                    onChange={e => setLaunchForm(f => ({ ...f, late_registration_levels: e.target.value }))} />
                            </label>
                            <label className="block text-sm">Clock Preset
                                <select id="event-preset" className="block w-full p-2 bg-[#132A42] rounded" value={launchForm.clock_preset_id}
                                    onChange={e => setLaunchForm(f => ({ ...f, clock_preset_id: e.target.value }))}>
                                    <option value="">Default Theme</option>
                                    {clockPresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                            </label>
                            {presetError && <LoadError message={presetError} onRetry={() => fetchClockPresets()} />}
                            <label className="block text-sm">Assigned Screen
                                <select id="event-screen" className="block w-full p-2 bg-[#132A42] rounded" value={launchForm.device_id}
                                    onChange={e => setLaunchForm(f => ({ ...f, device_id: e.target.value }))}>
                                    <option value="">Assign Later</option>
                                    {screens.map(d => <option key={d.device_id} value={d.device_id}>{d.device_name || d.device_id} ({d.is_online ? 'online' : 'offline'})</option>)}
                                </select>
                            </label>
                            {launchForm.device_id && <p className="text-xs text-[#BDD0E2]">Scheduling Switches This Screen To The Event Clock.</p>}
                            {screensError && <LoadError message={screensError} onRetry={() => fetchScreens()} />}
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2">
                                <label className="flex items-center gap-2 text-sm text-white font-medium cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={launchForm.is_multi_day}
                                        onChange={e => setLaunchForm(f => ({ ...f, is_multi_day: e.target.checked }))}
                                        className="w-4 h-4 accent-[#1054AE]"
                                    />
                                    <Layers className="w-4 h-4 text-[#F2F7FF]" /> Multi-Day / Multi-Flight Series
                                </label>
                                {launchForm.is_multi_day && (
                                    <div className="space-y-2 pt-2">
                                        <div className="grid grid-cols-3 gap-2">
                                            <div>
                                                <label className="block text-xs text-[#9FB3C8] mb-1">Flight Label</label>
                                                <input
                                                    type="text"
                                                    value={launchForm.flight_label}
                                                    onChange={e => setLaunchForm(f => ({ ...f, flight_label: e.target.value }))}
                                                    placeholder="Day 1A"
                                                    className="w-full px-2.5 py-2 bg-[#040D18] border border-[#2A4560] rounded-lg text-white text-sm"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs text-[#9FB3C8] mb-1">Day Number</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={launchForm.day_number}
                                                    onChange={e => setLaunchForm(f => ({ ...f, day_number: e.target.value }))}
                                                    className="w-full px-2.5 py-2 bg-[#040D18] border border-[#2A4560] rounded-lg text-white text-sm"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs text-[#9FB3C8] mb-1">Bag Level</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={launchForm.bag_and_tag_level}
                                                    onChange={e => setLaunchForm(f => ({ ...f, bag_and_tag_level: e.target.value }))}
                                                    placeholder="14"
                                                    className="w-full px-2.5 py-2 bg-[#040D18] border border-[#2A4560] rounded-lg text-white text-sm"
                                                />
                                            </div>
                                        </div>
                                        <div>
                                            <label className="block text-xs text-[#9FB3C8] mb-1">Link To Parent Day 2 Event</label>
                                            <select
                                                value={launchForm.parent_tournament_id}
                                                onChange={e => setLaunchForm(f => ({ ...f, parent_tournament_id: e.target.value }))}
                                                className="w-full px-2.5 py-2 bg-[#040D18] border border-[#2A4560] rounded-lg text-white text-sm"
                                            >
                                                <option value="">Standalone Multi-Day Event</option>
                                                {parentEvents.map(ev => (
                                                    <option key={ev.id} value={ev.id}>{ev.name}</option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>}

                        {launchError && <p role="alert">{launchError}</p>}
                        {createdEvent && <a className="underline" href="/commander/displays?filter=clock">Open Tournament Clocks</a>}
                        <div className="flex gap-2 pt-2">
                            <SatinButton variant="secondary"
                                onClick={() => setLaunchTemplate(null)}
                                disabled={creating}
                                className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold"
                            >
                                Cancel
                            </SatinButton>
                            <SatinButton variant="primary"
                                onClick={confirmLaunchTournament}
                                disabled={creating}
                                className="flex-1 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                                {creating ? 'Saving…' : createdEvent ? 'Retry Screen Assignment' : review ? 'Schedule Tournament' : 'Review Tournament'}
                            </SatinButton>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Venue Template Create / Edit Modal (P1-04 CRUD) ── */}
            {editorOpen && (
                <div
                    className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
                    onClick={() => !savingTemplate && setEditorOpen(false)}
                >
                    <div className="cmd-panel w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between">
                            <h2 className="text-base font-bold text-white">
                                {editingTemplateId ? 'Edit Venue Template' : 'New Venue Template'}
                            </h2>
                            <SatinButton variant="secondary"
                                onClick={() => !savingTemplate && setEditorOpen(false)}
                                aria-label="Close Template Editor"
                                className="p-2 rounded-lg text-[#BDD0E2]"
                            >
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Template Name *</label>
                                <input
                                    type="text"
                                    value={tplForm.name}
                                    onChange={e => setTplForm(f => ({ ...f, name: e.target.value }))}
                                    placeholder="Weekly $120 Bounty"
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Format</label>
                                <select
                                    value={tplForm.tournament_type}
                                    onChange={e => setTplForm(f => ({ ...f, tournament_type: e.target.value }))}
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                >
                                    {TOURNAMENT_TYPES.map(t => (
                                        <option key={t.value} value={t.value}>{t.label}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Buy-In ($)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={tplForm.buyin_amount}
                                    onChange={e => setTplForm(f => ({ ...f, buyin_amount: e.target.value }))}
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">House Fee ($)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={tplForm.buyin_fee}
                                    onChange={e => setTplForm(f => ({ ...f, buyin_fee: e.target.value }))}
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Bounty ($)</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={tplForm.bounty_amount}
                                    onChange={e => setTplForm(f => ({ ...f, bounty_amount: e.target.value }))}
                                    placeholder="0"
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Starting Chips</label>
                                <input
                                    type="number"
                                    min="100"
                                    value={tplForm.starting_chips}
                                    onChange={e => setTplForm(f => ({ ...f, starting_chips: e.target.value }))}
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Late Reg Levels</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={tplForm.late_registration_levels}
                                    onChange={e => setTplForm(f => ({ ...f, late_registration_levels: e.target.value }))}
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Max Entries</label>
                                <input
                                    type="number"
                                    min="2"
                                    value={tplForm.max_entries}
                                    onChange={e => setTplForm(f => ({ ...f, max_entries: e.target.value }))}
                                    placeholder="Unlimited"
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-2">
                                <label className="flex items-center gap-2 text-sm text-white font-medium cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={tplForm.allows_rebuys}
                                        onChange={e => setTplForm(f => ({ ...f, allows_rebuys: e.target.checked }))}
                                        className="w-4 h-4 accent-[#1054AE]"
                                    />
                                    Allow Rebuys / Re-Entries
                                </label>
                                {tplForm.allows_rebuys && (
                                    <div className="grid grid-cols-3 gap-2">
                                        <input type="number" min="0" placeholder="Cost $" value={tplForm.rebuy_amount} onChange={e => setTplForm(f => ({ ...f, rebuy_amount: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                        <input type="number" min="0" placeholder="Chips" value={tplForm.rebuy_chips} onChange={e => setTplForm(f => ({ ...f, rebuy_chips: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                        <input type="number" min="1" placeholder="End Lvl" value={tplForm.rebuy_end_level} onChange={e => setTplForm(f => ({ ...f, rebuy_end_level: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                    </div>
                                )}
                            </div>

                            <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-2">
                                <label className="flex items-center gap-2 text-sm text-white font-medium cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={tplForm.allows_addon}
                                        onChange={e => setTplForm(f => ({ ...f, allows_addon: e.target.checked }))}
                                        className="w-4 h-4 accent-[#1054AE]"
                                    />
                                    Allow Add-On
                                </label>
                                {tplForm.allows_addon && (
                                    <div className="grid grid-cols-2 gap-2">
                                        <input type="number" min="0" placeholder="Cost $" value={tplForm.addon_amount} onChange={e => setTplForm(f => ({ ...f, addon_amount: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                        <input type="number" min="0" placeholder="Chips" value={tplForm.addon_chips} onChange={e => setTplForm(f => ({ ...f, addon_chips: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                    </div>
                                )}
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-2">Blind Structure</label>
                            <div className="bg-[#0A1628] border border-[#1E3A5F] rounded-lg p-3">
                                <BlindStructureEditor
                                    structure={tplForm.blind_structure}
                                    onChange={(next) => setTplForm(f => ({ ...f, blind_structure: next }))}
                                    startingChips={Number(tplForm.starting_chips) || 0}
                                    lateRegLevels={Number(tplForm.late_registration_levels) || 0}
                                />
                            </div>
                        </div>

                        <div className="flex gap-2 pt-2">
                            <SatinButton variant="secondary"
                                onClick={() => setEditorOpen(false)}
                                disabled={savingTemplate}
                                className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold"
                            >
                                Cancel
                            </SatinButton>
                            <SatinButton variant="primary"
                                onClick={handleSaveTemplate}
                                disabled={savingTemplate}
                                className="flex-1 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {savingTemplate ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bookmark className="w-4 h-4" />}
                                {savingTemplate ? 'Saving...' : editingTemplateId ? 'Update Template' : 'Save Venue Template'}
                            </SatinButton>
                        </div>
                    </div>
                </div>
            )}

            <InlineStyle css={`
                @keyframes fadeIn {
                    from { opacity: 0; transform: translateY(-8px); }
                    to { opacity: 1; transform: translateY(0); }
                }
                .animate-fadeIn { animation: fadeIn 0.3s ease-out; }
            `} />

            {toast && (
                <div style={{
                    position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
                    padding: '12px 20px', borderRadius: 12,
                    background: toast.type === 'success' ? '#1054AE' : '#EF4444',
                    color: '#fff', fontSize: 13, fontWeight: 600,
                    boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                    display: 'flex', alignItems: 'center', gap: 8,
                    maxWidth: 360,
                }}>
                    <span>{toast.text}</span>
                    <button
                        onClick={() => setToast(null)}
                        aria-label="Dismiss Notification"
                        style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8 }}
                    >
                        ×
                    </button>
                </div>
            )}

            <ConfirmDialog />
        </CommanderLayout>
    );
}
