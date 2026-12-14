import VenueBrandMark from '../../src/components/commander/displays/VenueBrandMark';
import useVenueDisplayBrand from '../../src/hooks/useVenueDisplayBrand';
import { clockDefaultChange, clockPresetOptions } from '../../src/lib/commander/clockPresetOptions';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';
import { ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';
import ClockElementsBuilder, { ClockLookFields } from '../../src/components/commander/displays/ClockElementsBuilder';
import { CLOCK_SAMPLE_MOMENTS, applyClockLayoutFlag, cleanClockTournamentTypes, clockLook, clockReadabilityWarnings, clockSampleFacts, normalizeClockPreset, recordClockLayoutHistory, restoreClockLayoutVersion } from '../../src/lib/commander/clockLayout';
import { applyClockScreenView, clockScreenForMoment, clockScreenList, clockScreenView, hasClockScreens } from '../../src/lib/commander/clockScreens';
import { CLOCK_STARTERS, STARTER_THEMES } from '../../src/lib/commander/clockStarterTemplates';
import { ClockScreensStrip, ClockTypeFields } from '../../src/components/commander/displays/ClockScreensStrip';
import { clockSlideImages } from '../../src/lib/commander/useClockTileFeeds';
import ClockDisplayThemes from '../../src/components/commander/displays/ClockDisplayThemes';
// Moment animations and portrait screens (2026-12-14).
import ClockMomentsFields from '../../src/components/commander/displays/ClockMomentsFields';
import ClockMomentLayer from '../../src/components/commander/displays/ClockMomentLayer';
import { clockMomentSettings } from '../../src/lib/commander/clockMoments';
import { applyClockPortraitView, clockPortraitView, resetClockPortrait, storedClockPortrait } from '../../src/lib/commander/clockTvView';
import orient from '../../styles/ClockOrientation.module.css';
// Rehearsal Mode and Scheduled Layouts (2026-12-13).
import dynamic from 'next/dynamic';
import ClockSchedulePanel, { ClockScheduleActive } from '../../src/components/commander/displays/ClockSchedulePanel';
import { isClockPresetLocked, mayEditClockPreset } from '../../src/lib/commander/clockPresetSharing';
import ui from '../../styles/ClockGallery.module.css';
import Link from 'next/link';
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
    ArrowLeft, ChevronRight, Loader2, Plus, Trash2, Volume2, VolumeX,
    MonitorPlay, ExternalLink, Palette, Image as ImageIcon, Layers, LayoutGrid, SlidersHorizontal, Lock, Sparkles, RotateCcw,
} from 'lucide-react';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import SdSwatchPicker from '../../src/components/commander/shared/SdSwatchPicker';
import { asArray, apiData, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import { playSoundPack } from '../../src/lib/commander/soundEngine';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import {
    ANNOUNCER_VOICES,
    DEFAULT_ANNOUNCER_VOICE,
    normalizeAnnouncerVoice,
    preloadAnnouncerVoice,
    previewAnnouncerVoice,
} from '../../src/lib/commander/announcementVoices';

const ClockRehearsal = dynamic(() => import('../../src/components/commander/displays/ClockRehearsal'), { ssr: false });

const DEFAULT_THEME = DEFAULT_CLOCK_THEME;

const DEFAULT_DISPLAY_OPTIONS = {
    ...DEFAULT_CLOCK_DISPLAY_OPTIONS,
    chip_denominations: [
        { value: 25, color: '#F2F7FF', label: '25' },
        { value: 100, color: '#000000', label: '100' },
        { value: 500, color: '#F2F7FF', label: '500' },
        { value: 1000, color: '#FFFFFF', label: '1,000' },
        { value: 5000, color: '#EF4444', label: '5,000' },
        { value: 25000, color: '#F2F7FF', label: '25,000' },
    ],
    sound_pack: 'classic',
    show_prize_pool: true,
    show_payouts: true,
    show_icm: false,
    show_chip_chop: false,
    show_chip_colors: false,
    show_next_round: true,
    show_schedule_preview: false,
    show_seating: false,
    screen_cycle_enabled: false,
    screen_cycle_interval: 15,
    sound_level_change: true,
    sound_break: true,
    sound_final_table: true,
    voice_announcements: false,
    announcer_voice: DEFAULT_ANNOUNCER_VOICE,
    burn_in_prevention: false,
    logo_url: '',
    background_image_url: ''
};

const SOUND_PACKS = [
    { value: 'classic', label: 'Classic', desc: 'Single Clean Tones' },
    { value: 'chime', label: 'Chime', desc: 'Ascending Arpeggio' },
    { value: 'bell', label: 'Bell', desc: 'Long Resonant Ring' },
    { value: 'arcade', label: 'Arcade', desc: 'Sweep Effects' },
    { value: 'voice', label: 'Voice (Chime)', desc: 'Chime Fallback' },
];

const TABS = [
    ['Colors', Palette], ['Elements', LayoutGrid], ['Brand', ImageIcon], ['Chips', Layers],
    ['Audio', Volume2], ['Moments', Sparkles],
];

const CLOCKS_URL = '/commander/displays?filter=clock';

// Old bookmarks use the same page, venue and permission checks as the dashboard.
export default function ClockSetup() {
    const router = useRouter();
    useEffect(() => {
        if (router.isReady) router.replace(CLOCKS_URL).catch(err => console.warn('Tournament Clocks', err));
    }, [router]);
    return (
        <CommanderLayout title="Tournament Clocks" backHref="/commander/dashboard?card=tournaments">
            <PageBar title="Tournament Clocks" summary="Named Themes For Tournament Clock Displays.">
                <Link href={CLOCKS_URL}>Open Tournament Clocks</Link>
            </PageBar>
        </CommanderLayout>
    );
}

// Sample data stays local. The TV board, header and stylesheet are shared unchanged.
// The room's own Spanish words (Phase 6) previewed the way a bilingual TV shows them.
const PREVIEW_LANGUAGES = [
    { id: 'en', label: 'English', bilingual: null },
    { id: 'es', label: 'Spanish', bilingual: { mode: 'es', locale: 'es' } },
    { id: 'dual', label: 'Both', bilingual: { mode: 'dual', locale: 'en' } },
];
function SampleClock({ scene, theme, displayOptions, venueName, venueLogo, venueFallbackLogo, facts, screen, language = 'en' }) {
    return <ClockThemePreview theme={theme} displayOptions={displayOptions} venueName={venueName}
        venueLogo={venueLogo} venueFallbackLogo={venueFallbackLogo} scene={scene} facts={facts} screen={screen}
        bilingual={PREVIEW_LANGUAGES.find(item => item.id === language)?.bilingual || null} />;
}

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function playTestSound(pack) {
    return playSoundPack(pack || 'classic', 'level_end', { force: true });
}

export function ClockPresetStudio({ staff, canEdit }) {
    const { requestConfirm, ConfirmDialog } = useConfirmAction();
    const [saved, setSaved] = useState(true);
    // null follows the room default. An empty ID explicitly selects the original.
    const [choice, setChoice] = useState(null);
    const [starter, setStarter] = useState('Royal Blue');
    const [openColor, setOpenColor] = useState(null);
    const sampleRef = useRef(null);
    const [previewing, setPreviewing] = useState(true);
    const [sampleScene, setSampleScene] = useState('level');
    const [previewLanguage, setPreviewLanguage] = useState('en');
    // The screen of the preset the preview shows and the Elements and Brand tabs edit (Phase 4).
    const [editScreen, setEditScreen] = useState('main');
    const [tab, setTab] = useState('Colors');
    const requestNumber = useRef(0);
    const studio = useRef(null);
    const previewBrand = useVenueDisplayBrand(staff?.venue_id);
    const [presets, setPresets] = useState([]);
    const [timeZone, setTimeZone] = useState('America/Chicago');
    const [rehearsing, setRehearsing] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [saving, setSaving] = useState(false);
    const [settingDefaultId, setSettingDefaultId] = useState(null);
    const [editing, setEditing] = useState(null);
    const [formName, setFormName] = useState('');
    const [formTheme, setFormTheme] = useState({ ...DEFAULT_THEME });
    const [formDisplay, setFormDisplay] = useState({ ...DEFAULT_DISPLAY_OPTIONS });
    // Undo and redo while editing: every display option change is one step; typing in a field is merged into one.
    const undoStack = useRef({ past: [], future: [], typedAt: 0 });
    const [, setUndoTick] = useState(0);
    const changeDisplay = (next, meta = {}) => {
        const stack = undoStack.current, now = Date.now();
        if (!(meta.typing && now - stack.typedAt < 1200 && stack.past.length)) stack.past = [...stack.past, formDisplay].slice(-50);
        stack.typedAt = meta.typing ? now : 0;
        stack.future = [];
        setFormDisplay(next);
        setUndoTick(tick => tick + 1);
    };
    const undoDisplay = () => {
        const stack = undoStack.current;
        if (!stack.past.length) return;
        stack.future = [formDisplay, ...stack.future];
        setFormDisplay(stack.past[stack.past.length - 1]);
        stack.past = stack.past.slice(0, -1);
        stack.typedAt = 0;
        setUndoTick(tick => tick + 1);
    };
    const redoDisplay = () => {
        const stack = undoStack.current;
        if (!stack.future.length) return;
        stack.past = [...stack.past, formDisplay];
        setFormDisplay(stack.future[0]);
        stack.future = stack.future.slice(1);
        stack.typedAt = 0;
        setUndoTick(tick => tick + 1);
    };
    const onEditorKey = event => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        // A text field keeps its own typing undo.
        const target = event.target;
        if (target?.isContentEditable || target?.tagName === 'TEXTAREA' || (target?.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(target.type))) return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) redoDisplay(); else undoDisplay();
    };
    // Readability on the room's TV: the preview's own text sizes, judged by the TV distance rule.
    const [readability, setReadability] = useState({});
    // The edited screen, kept to one the preset still has (a deleted or undone screen falls back to the Main Clock).
    const screenId = clockScreenList(formDisplay).some(item => item.id === editScreen) ? editScreen : 'main';
    // Landscape edits the screen itself; Portrait edits its portrait version (generated until the room changes it).
    const [editPortrait, setEditPortrait] = useState(false);
    const [previewMoment, setPreviewMoment] = useState(null);
    const screenView = editPortrait ? clockPortraitView(formDisplay, screenId) : clockScreenView(formDisplay, screenId);
    const changeScreen = (next, meta) => changeDisplay(editPortrait
        ? applyClockPortraitView(formDisplay, screenId, next)
        : applyClockScreenView(formDisplay, screenId, next), meta);
    // A sample moment shows the screen that would be on the TV at that moment.
    const pickMoment = (moment, options) => {
        setSampleScene(moment);
        if (editing) setEditScreen(clockScreenForMoment(options, clockSampleFacts(moment)).id);
    };
    const [saveCheck, setSaveCheck] = useState(false);
    const [formDefault, setFormDefault] = useState(false);
    const [previewTournamentId, setPreviewTournamentId] = useState('');
    const [previewEvents, setPreviewEvents] = useState([]);
    const [previewScene, setPreviewScene] = useState('level');
    const [previewEventError, setPreviewEventError] = useState('');
    const [toast, setToast] = useState(null);
    // The room's display image library, read once the editor is open: the Custom Image tile picks from it.
    const [slides, setSlides] = useState(null);
    const editorOpen = Boolean(editing);
    useEffect(() => {
        if (!editorOpen || !staff?.venue_id) return;
        const controller = new AbortController();
        commanderFetch(`/api/commander/displays/slides?venue_id=${encodeURIComponent(staff.venue_id)}`, { signal: controller.signal })
            .then(res => readJson(res).then(json => { if (!apiFailed(res, json)) setSlides(asArray(apiData(json).slides)); }))
            .catch(err => { if (err?.name !== 'AbortError') console.warn('Clock Image Library', err?.message || err); });
        return () => controller.abort();
    }, [editorOpen, staff?.venue_id]);
    const sampleFacts = slides ? { slideImages: clockSlideImages(slides) } : undefined;

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(t);
    }, [toast]);

    const fetchPresets = useCallback(async (signal = undefined) => {
        const request = ++requestNumber.current;
        try {
            const res = await commanderFetch('/api/commander/clock-presets', signal ? { signal } : {});
            const json = await readJson(res);
            if (signal?.aborted || request !== requestNumber.current) return;
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Clock Presets'));
                return;
            }
            setLoadError(null);
            const rawPresets = Array.isArray(json?.data) ? json.data : asArray(apiData(json).presets);
            setPresets(rawPresets.map(normalizeClockPreset));
            if (typeof json?.time_zone === 'string' && json.time_zone) setTimeZone(json.time_zone);
        } catch (err) {
            if (err?.name === 'AbortError' || request !== requestNumber.current) return;
            console.warn(err);
            setLoadError('Could Not Load Clock Presets');
        } finally {
            if (request === requestNumber.current && !signal?.aborted) setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!staff?.venue_id) return;
        const controller = new AbortController();
        fetchPresets(controller.signal);
        async function loadPreviewEvents() {
            const listEvents = async filter => {
                const res = await commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(staff.venue_id)}&${filter}`, { signal: controller.signal });
                const json = await readJson(res);
                if (apiFailed(res, json)) throw new Error('Could Not Load Events For Preview.');
                return asArray(apiData(json).tournaments);
            };
            try {
                let events = await listEvents('status=current_future&limit=500');
                if (!events.length) events = await listEvents('status=completed&sort=desc&limit=25');
                if (!controller.signal.aborted) {
                    setPreviewEventError('');
                    setPreviewEvents(events);
                    setPreviewTournamentId(current => events.some(event => event.id === current) ? current : events[0]?.id || '');
                }
            } catch (err) {
                if (!controller.signal.aborted) setPreviewEventError('Events For Preview Are Unavailable.');
            }
        }
        loadPreviewEvents();
        return () => controller.abort();
    }, [staff?.venue_id, fetchPresets]);

    const [venueDefaultVoice, setVenueDefaultVoice] = useState(DEFAULT_ANNOUNCER_VOICE);
    useEffect(() => {
        if (!staff?.venue_id) return undefined;
        let cancelled = false;
        commanderFetch(`/api/commander/settings?venue_id=${encodeURIComponent(staff.venue_id)}`)
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
                if (cancelled) return;
                const v = json?.data?.default_announcer_voice;
                if (typeof v === 'string' && v.trim()) {
                    const norm = normalizeAnnouncerVoice(v);
                    setVenueDefaultVoice(norm);
                    preloadAnnouncerVoice(norm).catch(() => {});
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [staff?.venue_id]);

    useCommanderSync(staff?.venue_id || '', () => { fetchPresets(); }, { entities: ['tournaments'] });

    const choices = clockPresetOptions(presets);
    const selected = saved
        ? choices.find(p => p.id === choice) || choices.find(p => p.is_default)
        : CLOCK_STARTERS.find(p => p.name === starter) || STARTER_THEMES[2];
    const original = saved && selected === choices[0];
    const busy = saving || Boolean(settingDefaultId) || loading || Boolean(loadError);

    const loadDraft = preset => {
        const draft = {
            id: preset?.id,
            name: preset?.name || '',
            theme: { ...DEFAULT_THEME, ...preset?.theme },
            display_options: {
                ...DEFAULT_DISPLAY_OPTIONS,
                announcer_voice: venueDefaultVoice,
                ...preset?.display_options,
                chip_denominations: Array.isArray(preset?.display_options?.chip_denominations)
                    ? preset.display_options.chip_denominations.map(c => ({ ...c }))
                    : DEFAULT_DISPLAY_OPTIONS.chip_denominations.map(c => ({ ...c })),
            },
            is_default: preset?.is_default ?? false,
        };
        setEditing(draft);
        setFormName(draft.name);
        setFormTheme(draft.theme);
        setFormDisplay(draft.display_options);
        setFormDefault(draft.is_default);
        undoStack.current = { past: [], future: [], typedAt: 0 };
        setUndoTick(tick => tick + 1);
        setSaveCheck(false);
        setEditScreen(clockScreenForMoment(draft.display_options, clockSampleFacts(sampleScene)).id);
    };

    const startEditing = preset => {
        setTab('Colors');
        setOpenColor(null);
        setToast(null);
        loadDraft(preset);
        studio.current?.scrollIntoView?.({ block: 'start' });
    };

    // A locked preset opens read-only unless an owner or manager is editing.
    const editingLocked = Boolean(editing?.id) && isClockPresetLocked(presets.find(p => p.id === editing.id));
    const canEditDraft = canEdit && !(editingLocked && !mayEditClockPreset(staff, presets.find(p => p.id === editing.id)));
    const dirty = editing && (formName !== editing.name || formTheme !== editing.theme ||
        formDisplay !== editing.display_options || formDefault !== editing.is_default);
    const leaveEditor = () => {
        if (dirty) {
            requestConfirm('Discard Unsaved Changes?', () => setEditing(null), { confirmLabel: 'Discard Changes', variant: 'danger' });
        } else {
            setEditing(null);
        }
    };

    useLayoutEffect(() => {
        const host = editing ? sampleRef.current : null;
        const measure = () => {
            const preview = host?.querySelector('[aria-label="Clock Theme Preview"]');
            const width = preview?.getBoundingClientRect().width || 0;
            // The words a player reads: values and list rows, not heading bands or the label above a number.
            const isLabel = (el, tile) => Boolean(el.closest('h2, h3, h4, small')) || (el.parentElement === tile && el.tagName === 'SPAN');
            const measures = width ? [...preview.querySelectorAll('[data-clock-tile]')].map(tile => {
                const sizes = [...tile.querySelectorAll('*')].filter(el => !isLabel(el, tile) && el.getClientRects().length > 0
                    && [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()))
                    .map(el => parseFloat(getComputedStyle(el).fontSize)).filter(size => size > 0);
                return { id: tile.getAttribute('data-clock-tile'), textPx: sizes.length ? Math.max(...sizes) : 0 };
            }) : [];
            const next = clockReadabilityWarnings(measures, width, clockLook(screenView.layout));
            setReadability(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
        };
        measure();
        if (!host || typeof ResizeObserver !== 'function') return undefined;
        const resize = new ResizeObserver(measure);
        resize.observe(host);
        return () => resize.disconnect();
    }, [editing, formDisplay, sampleScene, slides, screenId, previewLanguage]);

    const handleSave = async (anyway = false) => {
        if (!canEditDraft || busy || !editing) return;
        if (!formName.trim()) {
            setToast({ type: 'error', text: 'Preset Name Is Required.' });
            return;
        }
        // Small text on the TV is flagged next to each tile; the room may still save.
        if (anyway !== true && Object.keys(readability).length > 0) {
            setSaveCheck(true);
            setTab('Elements');
            return;
        }
        setSaveCheck(false);
        setSaving(true);
        try {
            // Color-only edits must not reset a venue's saved audio, display or default settings.
            const isNew = !editing.id;
            const body = {};
            if (isNew || formName !== editing.name) body.name = formName.trim();
            if (isNew || formTheme !== editing.theme) body.theme = formTheme;
            // The last ten saved layouts travel with the preset so an earlier one can be restored.
            if (isNew || formDisplay !== editing.display_options) body.display_options = { ...formDisplay, layout_history: recordClockLayoutHistory(editing.display_options, formDisplay) };
            if (isNew || formDefault !== editing.is_default) body.is_default = formDefault;
            const url = isNew ? '/api/commander/clock-presets' : `/api/commander/clock-presets?id=${encodeURIComponent(editing.id)}`;
            const method = isNew ? 'POST' : 'PUT';
            if (!isNew) body.id = editing.id;

            const res = await commanderFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Save Clock Preset.') });
                return;
            }
            const updated = normalizeClockPreset(apiData(json));
            if (!updated?.id) throw new Error('Missing Saved Preset');
            preloadAnnouncerVoice(formDisplay.announcer_voice).catch(() => {});
            setSaved(true);
            setChoice(updated.id);
            setPreviewing(true);
            loadDraft(updated);
            setToast({ type: 'success', text: isNew ? 'Preset Created.' : 'Preset Saved.' });
            fetchPresets();
            broadcastChange('tournaments');
        } catch (err) {
            console.warn(err);
            setToast({ type: 'error', text: 'Failed To Save Clock Preset. Please Try Again.' });
        } finally {
            setSaving(false);
        }
    };

    const handleSetDefault = async (preset) => {
        if (!canEdit || busy) return;
        const change = clockDefaultChange(preset, presets);
        if (!change) return;
        setSettingDefaultId(change.id);
        try {
            const res = await commanderFetch(`/api/commander/clock-presets?id=${encodeURIComponent(change.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(change)
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Set Default Preset.') });
                return;
            }
            setToast({ type: 'success', text: `"${preset.name}" Set As Default Preset.` });
            await fetchPresets();
            broadcastChange('tournaments');
        } catch (err) {
            console.warn(err);
            setToast({ type: 'error', text: 'Failed To Set Default Preset.' });
        } finally {
            setSettingDefaultId(null);
        }
    };

    const handleDelete = (preset) => {
        if (!canEdit || busy || !preset?.id) return;
        requestConfirm(
            `Delete Clock Preset "${preset.name || 'This Preset'}"? Tournaments Using It Will Fall Back To The Default Theme.`,
            async () => {
                setSaving(true);
                try {
                    const res = await commanderFetch(`/api/commander/clock-presets?id=${encodeURIComponent(preset.id)}`, {
                        method: 'DELETE'
                    });
                    const json = await readJson(res);
                    if (apiFailed(res, json)) {
                        setToast({ type: 'error', text: extractError(json, 'Failed To Delete Clock Preset.') });
                        return;
                    }
                    setToast({ type: 'success', text: 'Clock Preset Deleted.' });
                    setChoice(null);
                    fetchPresets();
                    broadcastChange('tournaments');
                } catch (err) {
                    console.warn(err);
                    setToast({ type: 'error', text: 'Delete Failed. Please Check Your Connection And Try Again.' });
                } finally {
                    setSaving(false);
                }
            },
            { confirmLabel: 'Delete Preset', variant: 'danger' }
        );
    };

    const openLiveClockPreview = (presetId) => {
        if (!previewTournamentId || !staff?.venue_id) return;
        const params = new URLSearchParams({ preview: '1', muted: '1', scene: previewScene, venue_id: String(staff.venue_id) });
        const event = previewEvents.find(item => item.id === previewTournamentId);
        const selectedPreset = presetId || event?.settings?.clock_preset_id;
        if (selectedPreset) params.set('preset', selectedPreset);
        window.open(`/commander/tournaments/${encodeURIComponent(previewTournamentId)}/clock-display?${params}`, '_blank', 'noopener');
    };

    useEffect(() => {
        if (previewing && !saved) sampleRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [previewing, saved]);

    // The gallery previews the screen a moment would show; the editor previews the screen being edited.
    const galleryOptions = selected?.display_options || DEFAULT_DISPLAY_OPTIONS;
    const galleryScreen = selected ? clockScreenForMoment(galleryOptions, clockSampleFacts(sampleScene)).id : 'main';
    const sample = (editing || selected) && (
        <div className={ui.preview} data-tour="cs-preview" ref={sampleRef}>
            <div className={`${ui.board} ${orient.stage} ${editing && editPortrait ? orient.portrait : ''}`} data-clock-orientation={editing && editPortrait ? 'portrait' : 'landscape'}>
                {previewMoment && <ClockMomentLayer moment={previewMoment} intensity={clockMomentSettings(editing ? formDisplay : galleryOptions).intensity}
                    onDone={() => setPreviewMoment(null)} />}
                <SampleClock scene={sampleScene} theme={editing ? formTheme : selected.theme}
                    displayOptions={editing ? screenView : clockScreenView(galleryOptions, galleryScreen)}
                    screen={editing ? (hasClockScreens(formDisplay) ? screenId : undefined) : (hasClockScreens(galleryOptions) ? galleryScreen : undefined)}
                    venueName={previewBrand.name || staff?.venue_name || 'Club Commander'} venueLogo={previewBrand.logo_url}
                    venueFallbackLogo={previewBrand.custom_logo_url} facts={sampleFacts} language={previewLanguage} />
            </div>
            <div role="group" aria-label="Sample Scene" className={`${ui.segment} ${ui.moments}`}>
                {CLOCK_SAMPLE_MOMENTS.map(moment => (
                    <SatinButton key={moment.id} pressed={sampleScene === moment.id} onClick={() => pickMoment(moment.id, formDisplay)}>{moment.label}</SatinButton>
                ))}
            </div>
            {editing && <div role="group" aria-label="Preview Language" className={`${ui.segment} ${ui.layoutMode}`} style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                {PREVIEW_LANGUAGES.map(item => (
                    <SatinButton key={item.id} pressed={previewLanguage === item.id} onClick={() => setPreviewLanguage(item.id)}>{item.label}</SatinButton>
                ))}
            </div>}
        </div>
    );
    // Other presets in this room already used for a tournament type, by name.
    const typeOwners = {};
    for (const preset of presets) {
        if (!preset?.id || preset.id === editing?.id) continue;
        for (const type of cleanClockTournamentTypes(preset.display_options?.tournament_types) || []) typeOwners[type] = typeOwners[type] || preset.name;
    }

    return (
        <section id="clock-templates" ref={studio} aria-label="Clock Presets" className={ui.studio}>
            {loadError && <LoadError message={loadError} onRetry={() => fetchPresets()} />}
            {toast && <p className="font-semibold" role={toast.type === 'error' ? 'alert' : 'status'}>{toast.text}</p>}
            {editing ? (
                <section aria-label="Preset Editor" className={ui.frame} data-dark-surface="" onKeyDown={onEditorKey}>
                    <div className={ui.nameRow}>
                        <label htmlFor="clock-preset-name">Preset Name{editingLocked && <span className={ui.badge} data-testid="clock-editor-locked"><Lock size={13} /> Locked</span>}</label>
                        <SatinButton size="sm" onClick={leaveEditor} disabled={saving}><ArrowLeft size={16} /> Gallery</SatinButton>
                    </div>
                    <ClockScheduleActive presets={presets} timeZone={timeZone} presetId={editing.id} />
                    <input id="clock-preset-name" className={ui.name} type="text" value={formName}
                        maxLength={80} disabled={saving || !canEditDraft} onChange={e => setFormName(e.target.value)}
                        placeholder="Friday Night" />
                    {sample}
                    <fieldset className={ui.settings} disabled={saving || !canEditDraft}>
                        <ClockScreensStrip displayOptions={formDisplay} selected={screenId} onSelect={setEditScreen} onChange={changeDisplay} />
                        <div className={orient.bar} role="group" aria-label="Screen Orientation">
                            <SatinChip selected={!editPortrait} onClick={() => setEditPortrait(false)}>Landscape</SatinChip>
                            <SatinChip selected={editPortrait} onClick={() => setEditPortrait(true)}>Portrait</SatinChip>
                            {editPortrait && storedClockPortrait(formDisplay, screenId) && (
                                <SatinButton size="sm" onClick={() => changeDisplay(resetClockPortrait(formDisplay, screenId))}><RotateCcw size={14} /> Reset Portrait</SatinButton>
                            )}
                        </div>
                        <div className={ui.tabs} role="group" aria-label="Preset Settings">
                            {TABS.map(([name, Icon]) => (
                                <SatinButton key={name} pressed={tab === name} onClick={() => setTab(name)}>
                                    <Icon size={21} /> {name}
                                </SatinButton>
                            ))}
                        </div>
                        <div className={ui.detail}>
                            {tab === 'Colors' && (
                                <div className={ui.colors} data-tour="cs-colors">
                                    {[
                                        { key: 'background', label: 'Background' },
                                        { key: 'text', label: 'Clock Text' },
                                        { key: 'accent', label: 'Accent And Level Info' },
                                        { key: 'blinds', label: 'Blinds Text' },
                                    ].map(({ key, label }) => (
                                        <div key={key}>
                                            <SatinButton className={ui.colorRow} aria-expanded={openColor === key}
                                                onClick={() => setOpenColor(openColor === key ? null : key)}>
                                                <span className={ui.swatch} style={{ backgroundColor: formTheme[key] }} />
                                                {label}
                                                <ChevronRight size={22} strokeWidth={3} />
                                            </SatinButton>
                                            {openColor === key && <div className={ui.picker}>
                                                <SdSwatchPicker label={label} value={formTheme[key]}
                                                    onChange={hex => setFormTheme({ ...formTheme, [key]: hex })} />
                                            </div>}
                                        </div>
                                    ))}
                                </div>
                            )}
                            {tab === 'Elements' && (
                                <ClockElementsBuilder displayOptions={screenView} onChange={changeScreen} warnings={readability} theme={formTheme}
                                    onRestore={entry => changeDisplay(restoreClockLayoutVersion(formDisplay, entry))}
                                    undo={{ canUndo: undoStack.current.past.length > 0, canRedo: undoStack.current.future.length > 0, onUndo: undoDisplay, onRedo: redoDisplay }}
                                    venueId={staff?.venue_id} slides={slides} onSlides={setSlides} />
                            )}
                            {tab === 'Audio' && (
                                <div className="min-w-0">
                                    <p style={sectionTitle}>Sound Alerts</p>
                                    <div style={{ marginBottom: 12 }}>
                                        <label htmlFor="clock-sound-pack" style={labelStyle}>Sound Pack</label>
                                        <div style={{ display: 'flex', gap: 8 }}>
                                            <select
                                                id="clock-sound-pack" value={formDisplay.sound_pack || 'classic'}
                                                onChange={e => changeDisplay({ ...formDisplay, sound_pack: e.target.value })}
                                                style={{ ...inputStyle, cursor: 'pointer', flex: 1 }}
                                            >
                                                {SOUND_PACKS.map(sp => (
                                                    <option key={sp.value} value={sp.value}>{sp.label} - {sp.desc}</option>
                                                ))}
                                            </select>
                                            <SatinButton
                                                type="button"
                                                onClick={() => {
                                                    const ok = playTestSound(formDisplay.sound_pack || 'classic');
                                                    if (!ok) setToast({ type: 'error', text: 'Audio Playback Unavailable In This Browser.' });
                                                }}
                                                className="whitespace-nowrap"
                                            >
                                                <Volume2 size={15} /> Test Sound
                                            </SatinButton>
                                        </div>
                                    </div>
                                    <div style={{ marginBottom: 12 }}>
                                        <label htmlFor="clock-setup-announcer-voice" style={labelStyle}>Voice</label>
                                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                            <select
                                                id="clock-setup-announcer-voice"
                                                value={normalizeAnnouncerVoice(formDisplay.announcer_voice)}
                                                onChange={e => {
                                                    const nextVoice = normalizeAnnouncerVoice(e.target.value);
                                                    changeDisplay({ ...formDisplay, announcer_voice: nextVoice });
                                                    preloadAnnouncerVoice(nextVoice).catch(() => {});
                                                }}
                                                style={{ ...inputStyle, cursor: 'pointer', flex: 1 }}
                                            >
                                                {ANNOUNCER_VOICES.map(v => (
                                                    <option key={v.id} value={v.id}>{v.label} - {v.tagline}</option>
                                                ))}
                                            </select>
                                            <SatinButton
                                                variant="secondary"
                                                type="button"
                                                onClick={() => {
                                                    const ok = previewAnnouncerVoice(formDisplay.announcer_voice);
                                                    if (!ok) setToast({ type: 'error', text: 'Audio Playback Unavailable In This Browser.' });
                                                }}
                                                style={{ whiteSpace: 'nowrap' }}
                                            >
                                                <Volume2 size={15} /> Preview
                                            </SatinButton>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        {[
                                            { key: 'sound_level_change', label: 'Level Change Alert' },
                                            { key: 'sound_break', label: 'Break Start Alert' },
                                            { key: 'sound_final_table', label: 'Final Table Alert' },
                                            { key: 'voice_announcements', label: 'Voice PA Announcements' },
                                        ].map(({ key, label }) => (
                                            <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                                                <input type="checkbox" checked={Boolean(formDisplay[key])} onChange={e => changeDisplay({ ...formDisplay, [key]: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                                {formDisplay[key] ? <Volume2 size={14} color="#F2F7FF" /> : <VolumeX size={14} color="#9FB3C8" />}
                                                {label}
                                            </label>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {tab === 'Moments' && (
                                <ClockMomentsFields displayOptions={formDisplay} onChange={changeDisplay} onPlay={setPreviewMoment} />
                            )}
                            {tab === 'Chips' && (
                                <div className="min-w-0" data-tour="cs-chips">
                                    <p style={sectionTitle}>Chip Denominations</p>
                                    <p style={{ fontSize: 12, color: '#9FB3C8', marginBottom: 10 }}>Configure Chip Values And Colors Shown On The Clock Display. Obsolete Chips Auto-Dim Based On Current Blinds.</p>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        {(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations).map((chip, idx) => (
                                            <div key={idx} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                                                <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, background: chip.color || '#445E77', boxShadow: 'inset 0 0 0 1px rgba(242, 247, 255, 0.28)' }} />
                                                <input
                                                    aria-label={`Chip Value ${idx + 1}`} type="number" value={chip.value}
                                                    onChange={e => {
                                                        const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                        const val = parseInt(e.target.value, 10) || 0;
                                                        updated[idx] = { ...updated[idx], value: val, label: val.toLocaleString() };
                                                        changeDisplay({ ...formDisplay, chip_denominations: updated }, { typing: true });
                                                    }}
                                                    style={{ ...inputStyle, width: 100, padding: '6px 8px', fontSize: 13 }}
                                                    placeholder="Value"
                                                />
                                                <span style={{ fontSize: 12, color: '#A9BDD1', flex: 1 }}>{chip.label}</span>
                                                <SatinButton
                                                    onClick={() => {
                                                        const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                        updated.splice(idx, 1);
                                                        changeDisplay({ ...formDisplay, chip_denominations: updated });
                                                    }}
                                                    size="sm" variant="danger"
                                                    title="Remove"
                                                    aria-label="Remove Chip"
                                                >
                                                    <Trash2 size={14} />
                                                </SatinButton>
                                                <div style={{ flexBasis: '100%' }}>
                                                    <SdSwatchPicker
                                                        label={`Chip ${chip.label || chip.value}`}
                                                        value={chip.color}
                                                        onChange={hex => {
                                                            const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                            updated[idx] = { ...updated[idx], color: hex };
                                                            changeDisplay({ ...formDisplay, chip_denominations: updated });
                                                        }}
                                                        size={22}
                                                    />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                    <SatinButton
                                        onClick={() => {
                                            const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                            const maxVal = updated.length > 0 ? Math.max(...updated.map(c => c.value)) : 0;
                                            const newVal = maxVal > 0 ? maxVal * 5 : 100;
                                            updated.push({ value: newVal, color: '#7F97B0', label: newVal.toLocaleString() });
                                            updated.sort((a, b) => a.value - b.value);
                                            changeDisplay({ ...formDisplay, chip_denominations: updated });
                                        }}
                                        style={{ marginTop: 8, fontSize: 12, padding: '6px 12px' }}
                                    >
                                        <Plus size={14} /> Add Chip
                                    </SatinButton>
                                </div>
                            )}
                            {tab === 'Brand' && (
                                <div className="min-w-0">
                                    <ClockLookFields displayOptions={screenView} onChange={changeScreen} venueId={staff?.venue_id} slides={slides} onSlides={setSlides} />
                                    <p style={sectionTitle}>Custom Branding</p>
                                    <p style={labelStyle}>Venue Logo</p>
                                    <div style={{display:'flex',alignItems:'center',gap:12}}>
                                        <VenueBrandMark logo={previewBrand.logo_url} fallbackLogo={previewBrand.custom_logo_url} name={previewBrand.name || staff?.venue_name || 'Club Commander'} className="h-10 w-10 object-contain" />
                                        <span>{previewBrand.name || staff?.venue_name || 'Club Commander'}</span>
                                    </div>
                                    <p style={{fontSize:12,color:'#BDD0E2',marginTop:8}}>Your Venue Logo Is Shared Across Waiting Lists And Tournament Clocks.</p>
                                    <label style={{ ...labelStyle, marginTop: 12 }} htmlFor="clock-background">Background Image URL</label>
                                    <input id="clock-background" type="text" value={formDisplay.background_image_url || ''} onChange={e => changeDisplay({ ...formDisplay, background_image_url: e.target.value }, { typing: true })} placeholder="https://your-venue.com/background.jpg" style={inputStyle} />
                                </div>
                            )}
                        </div>
                    </fieldset>
                    {editing.id && <p className="text-sm mt-3">Saving Updates Every Clock Using This Preset.</p>}
                    {saveCheck && Object.keys(readability).length > 0 && <SatinPanel role="alert" depth="inset" className={ui.readabilityAlert} aria-label="Readability Warning">
                        <strong>{Object.keys(readability).length === 1 ? '1 Tile Is Hard To Read On The TV' : `${Object.keys(readability).length} Tiles Are Hard To Read On The TV`}</strong>
                        <div>
                            <SatinButton onClick={() => setSaveCheck(false)}>Keep Editing</SatinButton>
                            <SatinButton variant="primary" onClick={() => handleSave(true)} disabled={!canEditDraft || busy}>Save Anyway</SatinButton>
                        </div>
                    </SatinPanel>}
                    <div className={ui.actions} data-tour="cs-save">
                        <SatinButton onClick={() => loadDraft(editing)} disabled={!dirty || saving}>Reset</SatinButton>
                        <SatinButton variant="primary" onClick={() => handleSave()}
                            disabled={!canEditDraft || busy || !formName.trim() || (editing.id && !dirty)}>
                            {saving && <Loader2 size={16} className="animate-spin" />} Save Preset
                        </SatinButton>
                    </div>
                    <p className={ui.note}>Sample Data Only.</p>
                    <fieldset className="min-w-0" disabled={saving || !canEdit}>
                        <label className="flex items-center gap-2 text-sm py-2">
                            <input type="checkbox" checked={formDefault} onChange={e => setFormDefault(e.target.checked)} />
                            Set As Default Preset
                        </label>
                        <fieldset className="min-w-0" disabled={saving || !canEditDraft}>
                            <ClockTypeFields displayOptions={formDisplay} onChange={changeDisplay} others={typeOwners} />
                        </fieldset>
                        <details className={ui.more}>
                            <summary><SlidersHorizontal size={16} /> Display Options</summary>
                            <div className="space-y-4">
                                <div className="min-w-0" data-tour="cs-options">
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                                        {[
                                            { key: 'show_prize_pool', label: 'Prize Pool' },
                                            { key: 'show_payouts', label: 'Payout Bar' },
                                            { key: 'show_icm', label: 'ICM Values' },
                                            { key: 'show_chip_chop', label: 'Chip Chop' },
                                            { key: 'show_chip_colors', label: 'Chip Colors' },
                                            { key: 'show_next_round', label: 'Next Round' },
                                            { key: 'show_schedule_preview', label: 'Blind Schedule (Next 5)' },
                                            { key: 'show_seating', label: 'Seating Chart' },
                                        ].map(({ key, label }) => (
                                            <label key={key} style={{
                                                display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8,
                                                background: formDisplay[key] ? 'rgba(16, 84, 174,0.12)' : 'rgba(255,255,255,0.03)',
                                                border: `1px solid ${formDisplay[key] ? 'rgba(16, 84, 174,0.35)' : 'rgba(255,255,255,0.08)'}`,
                                                cursor: 'pointer', transition: 'all 0.2s'
                                            }}>
                                                <input type="checkbox" checked={Boolean(formDisplay[key])} onChange={e => changeDisplay(applyClockLayoutFlag(formDisplay, key, e.target.checked))} style={{ accentColor: '#1054AE' }} />
                                                <span style={{ fontSize: 12, fontWeight: 500 }}>{label}</span>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                {/* Screen Cycling */}
                                <div className="min-w-0">
                                    <p style={sectionTitle}>Screen Cycling</p>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer' }}>
                                        <input type="checkbox" checked={Boolean(formDisplay.screen_cycle_enabled)} onChange={e => changeDisplay({ ...formDisplay, screen_cycle_enabled: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                        <span style={{ fontSize: 13, fontWeight: 500 }}>Auto-Rotate Between Display Screens</span>
                                    </label>
                                    {formDisplay.screen_cycle_enabled && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <label style={{ fontSize: 12, color: '#9FB3C8' }}>Cycle Every</label>
                                            <input
                                                aria-label="Cycle Every" type="number" min="5" max="120" value={formDisplay.screen_cycle_interval}
                                                onChange={e => changeDisplay({ ...formDisplay, screen_cycle_interval: parseInt(e.target.value, 10) || 15 }, { typing: true })}
                                                style={{ ...inputStyle, width: 80 }}
                                            />
                                            <label style={{ fontSize: 12, color: '#9FB3C8' }}>Seconds</label>
                                        </div>
                                    )}
                                    <p style={{ ...sectionTitle, marginTop: 16 }}>Display Protection</p>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                                        <input type="checkbox" checked={Boolean(formDisplay.burn_in_prevention)} onChange={e => changeDisplay({ ...formDisplay, burn_in_prevention: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                        <MonitorPlay size={14} color={formDisplay.burn_in_prevention ? '#1054AE' : '#9FB3C8'} />
                                        Burn-In Prevention (Subtle Pixel Shift For OLED/Plasma TVs)
                                    </label>
                                </div>
                            </div>
                        </details>
                        <details className={ui.more}>
                            <summary><Palette size={16} /> Quick Themes</summary>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {STARTER_THEMES.map(st => (
                                    <SatinChip
                                        key={st.name}
                                        selected={formTheme.background === st.theme.background && formTheme.accent === st.theme.accent}
                                        onClick={() => setFormTheme({ ...formTheme, ...st.theme })}
                                        style={{ padding: '6px 12px', fontSize: 12 }}
                                    >
                                        <span
                                            aria-hidden="true"
                                            data-dark-surface=""
                                            style={{
                                                width: 12,
                                                height: 12,
                                                borderRadius: '50%',
                                                background: st.theme.background,
                                                border: `2px solid ${st.theme.accent}`,
                                                flexShrink: 0,
                                            }}
                                        />
                                        {st.name}
                                    </SatinChip>
                                ))}
                            </div>
                        </details>
                    </fieldset>
                </section>
            ) : (
                <section aria-label="Preset Gallery" className={ui.frame} data-dark-surface="">
                    <ClockDisplayThemes starters={CLOCK_STARTERS} presets={presets} saved={saved}
                        original={choices[0]} pending={loading || Boolean(loadError)}
                        selected={selected} canEdit={canEdit} busy={busy} previewing={previewing}
                        onGroup={next => { setSaved(next); setPreviewing(next); }}
                        onSelect={item => {
                            if (saved) { setChoice(item.id); setPreviewing(true); }
                            else setStarter(item.name);
                        }}
                        onNew={() => startEditing()} onCustomize={() => startEditing(original
                            ? { name: `${selected.name} (Copy)`, theme: selected.theme, is_default: false }
                            : selected)}
                        onDuplicate={() => startEditing({ ...selected, id: undefined, name: `${selected.name.slice(0, 73)} (Copy)`, is_default: false })}
                        onPreview={() => setPreviewing(current => !current)}
                        onRehearse={() => setRehearsing(selected)}
                        onDefault={() => handleSetDefault(selected)} onDelete={() => handleDelete(selected)}
                        staff={staff} onToast={setToast}
                        onChanged={() => { fetchPresets(); broadcastChange('tournaments'); }}
                        onImported={created => { if (created?.id) setChoice(created.id); fetchPresets(); broadcastChange('tournaments'); }}>
                        {previewing && selected && sample}
                    </ClockDisplayThemes>
                    {previewing && selected && <p className={ui.note}>Sample Data Only.</p>}
                </section>
            )}
            {!editing && !loading && !loadError && <ClockSchedulePanel presets={presets} timeZone={timeZone} canEdit={canEdit} busy={busy}
                onToast={setToast} onChanged={() => { fetchPresets(); broadcastChange('tournaments'); }} />}
            {rehearsing && <ClockRehearsal preset={rehearsing} onClose={() => setRehearsing(null)} slideImages={sampleFacts?.slideImages}
                venueName={previewBrand.name || staff?.venue_name || 'Club Commander'} venueLogo={previewBrand.logo_url}
                venueFallbackLogo={previewBrand.custom_logo_url} />}
            <SatinPanel as="section" aria-label="Clock Preview" className="p-4">
                <h2 className="font-semibold mb-2">Preview Tournament Clock</h2>
                <p className="text-xs text-[#BDD0E2] mb-3">
                    {saved && selected?.id ? `Saved Preset · ${selected.name}` : 'Event Preset'} · Muted · Unsaved Changes Excluded
                </p>
                {previewEvents.length ? (
                    <div className="flex flex-wrap items-end gap-3 text-sm">
                        <label className="min-w-0 grow basis-60">Event
                            <select style={inputStyle} value={previewTournamentId} onChange={e => setPreviewTournamentId(e.target.value)}>
                                {previewEvents.map(event => <option key={event.id} value={event.id}>{event.name} ({event.status})</option>)}
                            </select>
                        </label>
                        <label className="min-w-0">Preview
                            <select style={inputStyle} value={previewScene} onChange={e => setPreviewScene(e.target.value)}>
                                <option value="level">Blind Level</option><option value="break">Scheduled Break</option>
                            </select>
                        </label>
                        <SatinButton onClick={() => openLiveClockPreview(saved ? selected?.id : undefined)}><ExternalLink size={16} /> Preview Clock</SatinButton>
                    </div>
                ) : <p role="status">{previewEventError || 'A Scheduled Or Completed Event Is Needed To Preview Its Structure.'}</p>}
            </SatinPanel>
            <ConfirmDialog />
        </section>
    );
}

const labelStyle = { fontSize: 12, fontWeight: 600, color: '#A9BDD1', marginBottom: 4, display: 'block' };
const sectionTitle = { fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10, marginTop: 0 };
const inputStyle = {
    width: '100%', padding: '10px 12px', borderRadius: 8, border: '2px solid #1E3A5F',
    background: '#0D192E', color: '#fff', fontSize: 14, fontFamily: 'var(--font-inter), sans-serif',
    display: 'block', minWidth: 0, boxSizing: 'border-box'
};
