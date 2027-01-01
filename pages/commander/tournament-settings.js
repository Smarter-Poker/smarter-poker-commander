/**
 * Tournament Settings - Venue Saved Templates CRUD, Built-In Starters & Configurable Event Launcher
 * Full CRUD wired to /api/commander/tournaments/templates + custom Date/Time & Multi-Flight launch
 * UI: Dark industrial sci-fi gaming theme, no emojis, Inter font
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { clockPresetOptions } from '../../src/lib/commander/clockPresetOptions';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
    Trophy, ChevronRight, Settings, Clock, Loader2, Timer, Plus, Bookmark, X, Play, Layers,
    Package, ArrowLeftRight, RotateCcw, Printer, Calculator, Upload, Globe, BarChart3, ShieldCheck, Ticket, Coins,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { openPrintableStructureSheet, openPrintableSeriesSchedule } from '../../src/lib/commander/printStructureSheet';
import {
    normalizeShotClockConfig,
    buildShotClockSettingsPatch,
    detectCageChipsetOverlaps,
    diffTemplates,
    validateStructurePreflight,
    computeFinancialProForma,
    parseImportedBlindStructure,
    STARTER_ROOM_PACKS,
    JURISDICTION_COMPLIANCE_PRESETS,
    applyJurisdictionCompliancePreset,
    generateCrossVenueSatelliteVoucher,
} from '../../src/lib/commander/tournamentAnalytics';
import TemplateComparison from '../../src/components/commander/tournaments/TemplateComparison';
import TournamentSetupReview from '../../src/components/commander/tournaments/TournamentSetupReview';
import { isBountyFormat } from '../../src/lib/commander/tournamentFormat';
import TemplateGallery from '../../src/components/commander/tournaments/TemplateGallery';
import PlayingLevels from '../../src/components/commander/tournaments/PlayingLevels';
import { library } from '../../src/components/commander/tournaments/templateCatalog';
import gallery from '../../src/components/commander/tournaments/TemplateGallery.module.css';
import BlindStructureEditor from '../../src/components/commander/tournaments/BlindStructureEditor';
import { parseBlindStructureFlyer } from '../../src/lib/commander/blindStructurePasteParser';
import {
    GAME_VARIANTS, TOURNAMENT_TYPES,
} from '../../src/components/commander/tournaments/tournamentTemplates';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { normalizeStructure, validateBlindStructure } from '../../src/lib/commander/structureValidation';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { addDaysToKey, businessDateKey, zonedTimeToDate, zonedParts } from '../../src/lib/commander/businessDate';
import { SatinSwitch } from '../../src/components/commander/shared/SatinForms';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import dynamic from 'next/dynamic';
const TournamentToolsPanel = dynamic(() => import('../../src/components/commander/settings/TournamentToolsPanel'), { ssr: false });
const Wave4FestivalComplianceModals = dynamic(
    () => import('../../src/components/commander/tournaments/Wave4FestivalComplianceModals'),
    { ssr: false }
);
const Wave5GovernanceModals = dynamic(
    () => import('../../src/components/commander/tournaments/Wave5GovernanceModals'),
    { ssr: false }
);
const SeriesOverlaySimulatorPanel = dynamic(
    () => import('../../src/components/commander/tournaments/SeriesOverlaySimulatorPanel'),
    { ssr: false }
);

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

function levelProblem(form, cutoff, count) {
    if (!Number.isInteger(cutoff) || cutoff < 0 || cutoff > count) return 'Set Late Registration Within The Playing Levels.';
    if (form.is_multi_day && Number(form.bag_and_tag_level) > count) return 'Set The Bag Level Within The Playing Levels.';
    if (form.allows_rebuys && Number(form.rebuy_end_level) > count) return 'Set The Rebuy Cutoff Within The Playing Levels.';
    return '';
}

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
    const [tab, setTab] = useState('library');
    const [levelsFirst, setLevelsFirst] = useState(false);
    const levelSection = useRef(null);
    const [pendingCount, setPendingCount] = useState(false);
    const [creating, setCreating] = useState(false);
    const [createSuccess, setCreateSuccess] = useState(null);
    const [clockPresets, setClockPresets] = useState(() => clockPresetOptions());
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
    // Null follows each template. An explicit Off must override an enabled template.
    const [shotClockEnabled, setShotClockEnabled] = useState(null);
    const [shotClockSeconds, setShotClockSeconds] = useState(30);
    const [parentEvents, setParentEvents] = useState([]);

    // Configurable Launch Modal (P1-04)
    const [launchTemplate, setLaunchTemplate] = useState(null);
    const [launchForm, setLaunchForm] = useState({
        name: '',
        variant: 'nlh',
        scheduled_start: '',
        buyin_amount: '0',
        buyin_fee: '0',
        starting_chips: '20000',
        bounty_amount: '',
        guaranteed_pool: '',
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
        game_variant: 'nlh',
        buyin_amount: '100',
        buyin_fee: '20',
        bounty_amount: '',
        guaranteed_pool: '',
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
        is_multi_day: false,
        total_days: '2',
        flight_label: 'Day 1A',
        bag_and_tag_level: '',
        structure_notes: '',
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
    const [importingPackId, setImportingPackId] = useState(null);
    const [rollingBackId, setRollingBackId] = useState(null);
    const [diffOpen, setDiffOpen] = useState(false);
    const [diffLeftKey, setDiffLeftKey] = useState('');
    const [diffRightKey, setDiffRightKey] = useState('');

    // Wave 3 Director Operations Tools state
    const [proFormaOpen, setProFormaOpen] = useState(false);
    const [proFormaInput, setProFormaInput] = useState({
        buyinAmount: 200,
        buyinFee: 40,
        staffFee: 10,
        bountyAmount: 0,
        guarantee: 10000,
        expectedEntries: 60,
        dealerHourlyRate: 28,
        tablesCount: 7,
        estimatedHours: 7,
        tableMax: 9,
    });
    const [importerOpen, setImporterOpen] = useState(false);
    const [importName, setImportName] = useState('');
    const [importBuyin, setImportBuyin] = useState('200');
    const [importFee, setImportFee] = useState('40');
    const [importStartingChips, setImportStartingChips] = useState('25000');
    const [importRawText, setImportRawText] = useState('');
    const [importingStructure, setImportingStructure] = useState(false);
    const [syncingGroup, setSyncingGroup] = useState(false);
    const [analyticsOpen, setAnalyticsOpen] = useState(false);
    const [analyticsLoading, setAnalyticsLoading] = useState(false);
    const [analyticsData, setAnalyticsData] = useState([]);
    const [analyticsError, setAnalyticsError] = useState('');
    const [jurisdictionOpen, setJurisdictionOpen] = useState(false);
    const [activeJurisdictionPreset, setActiveJurisdictionPreset] = useState('');
    const [voucherOpen, setVoucherOpen] = useState(false);
    const [chipVaultOpen, setChipVaultOpen] = useState(false);
    const [masterTourOpen, setMasterTourOpen] = useState(false);

    const proFormaResult = useMemo(
        () => computeFinancialProForma(proFormaInput),
        [proFormaInput]
    );

    const parsedImport = useMemo(() => {
        if (!importRawText.trim()) return null;
        const flyer = parseBlindStructureFlyer(importRawText, { fallbackDuration: 20 });
        if (flyer.levels.length > 0) {
            return {
                ok: true,
                levels: flyer.levels,
                metadata: flyer.metadata,
                playLevelCount: flyer.playLevelCount,
                breakCount: flyer.breakCount,
                warnings: flyer.warnings,
            };
        }
        return parseImportedBlindStructure(importRawText, { defaultDuration: 20 });
    }, [importRawText]);

    const handleLaunchImportMetadata = useCallback((meta) => {
        if (!meta || typeof meta !== 'object') return;
        setLaunchForm((f) => {
            const next = { ...f };
            if (Number.isFinite(meta.buyinAmount) && meta.buyinAmount > 0) {
                next.buyin_amount = String(meta.buyinAmount);
                next.buyin_fee = String(Number.isFinite(meta.buyinFee) && meta.buyinFee >= 0 ? meta.buyinFee : 0);
            } else if (Number.isFinite(meta.buyIn) && meta.buyIn > 0) {
                next.buyin_amount = String(meta.buyIn);
                next.buyin_fee = '0';
            }
            if (Number.isFinite(meta.startingStack) && meta.startingStack >= 100) {
                next.starting_chips = String(meta.startingStack);
            }
            if (Number.isFinite(meta.lateRegLevels) && meta.lateRegLevels >= 1) {
                next.late_registration_levels = meta.lateRegLevels;
            }
            if (Number.isFinite(meta.guarantee) && meta.guarantee > 0) {
                next.guaranteed_pool = String(meta.guarantee);
            }
            return next;
        });
    }, []);

    const handleTemplateImportMetadata = useCallback((meta) => {
        if (!meta || typeof meta !== 'object') return;
        setTplForm((f) => {
            const next = { ...f };
            if (Number.isFinite(meta.buyinAmount) && meta.buyinAmount > 0) {
                next.buyin_amount = String(meta.buyinAmount);
                next.buyin_fee = String(Number.isFinite(meta.buyinFee) && meta.buyinFee >= 0 ? meta.buyinFee : 0);
            } else if (Number.isFinite(meta.buyIn) && meta.buyIn > 0) {
                next.buyin_amount = String(meta.buyIn);
                next.buyin_fee = '0';
            }
            if (Number.isFinite(meta.startingStack) && meta.startingStack >= 100) {
                next.starting_chips = String(meta.startingStack);
            }
            if (Number.isFinite(meta.lateRegLevels) && meta.lateRegLevels >= 1) {
                next.late_registration_levels = String(meta.lateRegLevels);
            }
            if (Number.isFinite(meta.guarantee) && meta.guarantee > 0) {
                next.guaranteed_pool = String(meta.guarantee);
            }
            return next;
        });
    }, []);

    const importPreflight = useMemo(() => {
        if (!parsedImport?.ok) return null;
        return validateStructurePreflight({
            blindStructure: parsedImport.levels,
            startingChips: Number(importStartingChips) || 25000,
            lateRegLevels: 8,
        });
    }, [parsedImport, importStartingChips]);

    const handleImportStructureSave = async () => {
        if (!venue?.id || !parsedImport?.ok || importingStructure) return;
        setImportingStructure(true);
        try {
            const res = await commanderFetch('/api/commander/tournaments/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'import_structure',
                    venue_id: venue.id,
                    name: importName.trim() || 'Imported Blind Structure',
                    buyin_amount: Number(importBuyin) || 0,
                    buyin_fee: Number(importFee) || 0,
                    starting_chips: Number(importStartingChips) || 25000,
                    ...(parsedImport.metadata?.lateRegLevels ? { late_registration_levels: parsedImport.metadata.lateRegLevels } : {}),
                    ...(parsedImport.metadata?.guarantee ? { guaranteed_pool: parsedImport.metadata.guarantee } : {}),
                    raw_structure: importRawText,
                    blind_structure: parsedImport.levels,
                }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Import Blind Structure.') });
            } else {
                setToast({ type: 'success', text: `Imported "${importName.trim() || 'Imported Blind Structure'}" (${parsedImport.levels.length} Rows).` });
                setImporterOpen(false);
                setImportRawText('');
                setImportName('');
                fetchVenueTemplates(venue.id);
            }
        } catch {
            setToast({ type: 'error', text: 'Could Not Import Blind Structure.' });
        } finally {
            setImportingStructure(false);
        }
    };

    const handleSyncTemplatesToGroup = async () => {
        if (!venue?.id || syncingGroup) return;
        setSyncingGroup(true);
        try {
            const res = await commanderFetch('/api/commander/tournaments/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'sync_to_group',
                    venue_id: venue.id,
                    template_ids: venueTemplates.map((t) => t.id).filter(Boolean),
                }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Sync Templates To Venue Group.') });
            } else {
                const d = apiData(json);
                const synced = Number(d.synced_count ?? d.synced ?? venueTemplates.length);
                const venues = Number(d.target_venues ?? d.venues_count ?? 0);
                setToast({
                    type: 'success',
                    text: venues > 0
                        ? `Synced ${synced} Templates Across ${venues} Group Venues.`
                        : (d.message || `Synced ${synced} Templates To Venue Group.`),
                });
            }
        } catch {
            setToast({ type: 'error', text: 'Could Not Sync Templates To Venue Group.' });
        } finally {
            setSyncingGroup(false);
        }
    };

    const handleOpenTemplateAnalytics = async () => {
        setAnalyticsOpen(true);
        if (!venue?.id) return;
        setAnalyticsLoading(true);
        setAnalyticsError('');
        try {
            const res = await commanderFetch(`/api/commander/tournaments/templates?venue_id=${encodeURIComponent(venue.id)}&analytics=1`);
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setAnalyticsError(extractError(json, 'Could Not Load Template Analytics.'));
            } else {
                const d = apiData(json);
                const list = asArray(d.analytics || d.templates || d.rows);
                setAnalyticsData(list);
            }
        } catch {
            setAnalyticsError('Could Not Load Template Analytics.');
        } finally {
            setAnalyticsLoading(false);
        }
    };

    const allComparableTemplates = useMemo(() => {
        const saved = venueTemplates.map((t) => ({ ...t, _compareKey: `saved:${t.id}`, _compareLabel: `[Saved] ${t.name}` }));
        const built = library.map((t) => ({ ...t, _compareKey: `lib:${t.id}`, _compareLabel: `[Library] ${t.name}` }));
        return [...saved, ...built];
    }, [venueTemplates]);

    const diffResult = useMemo(() => {
        if (!diffOpen || allComparableTemplates.length < 2) return null;
        const left = allComparableTemplates.find((t) => t._compareKey === diffLeftKey) || allComparableTemplates[0];
        const right = allComparableTemplates.find((t) => t._compareKey === diffRightKey) || allComparableTemplates[1];
        return left && right ? diffTemplates(left, right) : null;
    }, [diffOpen, allComparableTemplates, diffLeftKey, diffRightKey]);

    const cageOverlapReport = useMemo(
        () => detectCageChipsetOverlaps(parentEvents),
        [parentEvents]
    );

    const handleImportStarterPack = async (pack) => {
        if (!venue?.id || importingPackId) return;
        setImportingPackId(pack.id);
        try {
            const res = await commanderFetch('/api/commander/tournaments/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'import_pack', venue_id: venue.id, pack_id: pack.id }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, `Could Not Import ${pack.name}.`) });
            } else {
                const importedCount = Number(apiData(json).imported || 0);
                setToast({ type: 'success', text: `Imported ${importedCount} Templates From ${pack.name}.` });
                fetchVenueTemplates(venue.id);
            }
        } catch {
            setToast({ type: 'error', text: `Could Not Import ${pack.name}.` });
        } finally {
            setImportingPackId(null);
        }
    };

    const handleRollbackVersion = async (tpl, targetVersion) => {
        if (!venue?.id || !tpl?.id || rollingBackId) return;
        const ok = await requestConfirm({
            title: 'Rollback Template Version',
            message: `Rollback "${tpl.name}" To Version ${targetVersion}? Current Settings Will Be Archived In History.`,
            confirmText: 'Rollback',
        });
        if (!ok) return;
        setRollingBackId(`${tpl.id}:${targetVersion}`);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/templates/${encodeURIComponent(tpl.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ venue_id: venue.id, rollback_version: targetVersion }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Rollback Template Version.') });
            } else {
                setToast({ type: 'success', text: `Rolled Back "${tpl.name}" To Version ${targetVersion}.` });
                fetchVenueTemplates(venue.id);
            }
        } catch {
            setToast({ type: 'error', text: 'Could Not Rollback Template Version.' });
        } finally {
            setRollingBackId(null);
        }
    };

    const handlePrintSeriesBrochure = () => {
        const events = parentEvents.length > 0 ? parentEvents : library.slice(0, 8);
        openPrintableSeriesSchedule(`${venue?.name || 'Club Commander'} Tournament Series`, events, {
            venueName: venue?.name || 'Club Commander',
        });
    };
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
                const choices = clockPresetOptions(list);
                setClockPresets(choices);
                setPresetError('');
                // Scheduled Layouts (2026-12-13): a new event follows the room schedule
                // and default unless a preset is chosen for it.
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
                `/api/commander/tournaments/templates?venue_id=${encodeURIComponent(vid)}&include_stats=1`,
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
        setPendingCount(false);
        setLaunchTemplate(template);
        setLaunchForm({
            setup_request_id: window.crypto.randomUUID(),
            broadcast_to_smarter: true,
            blind_structure: normalizeStructure(template.blind_structure),
            late_registration_levels: template.late_registration_levels ?? 6,
            clock_preset_id: template.settings?.clock_preset_id ?? selectedPreset,
            device_id: '',
            name: (template.name || 'Tournament').replace(/\s+Template$/i, ''),
            variant: template.game_variant || template.variant || 'nlh',
            scheduled_start: addDaysToKey(businessDateKey(new Date(), timeZone), 1) + 'T19:00',
            buyin_amount: String(template.buyin_amount ?? 0),
            buyin_fee: String(template.buyin_fee ?? 0),
            starting_chips: String(template.starting_chips ?? roomDefaults.starting_chips),
            bounty_amount: template.bounty_amount != null ? String(template.bounty_amount) : '',
            guaranteed_pool: template.guaranteed_pool != null ? String(template.guaranteed_pool) : '',
            is_multi_day: Boolean(template.is_multi_day),
            total_days: String(template.total_days || 2),
            day_number: '1',
            flight_label: template.flight_label || (template.is_multi_day ? 'Day 1A' : ''),
            parent_tournament_id: '',
            bag_and_tag_level: template.bag_and_tag_level ? String(template.bag_and_tag_level) : '',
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
        const chipsNum = Number(launchForm.starting_chips || launchTemplate.starting_chips || 15000);
        if (!Number.isFinite(buyinNum) || buyinNum < 0 || !Number.isFinite(feeNum) || feeNum < 0) {
            setLaunchError('Buy-In And House Fee Must Be Zero Or Greater.');
            return;
        }
        if (!Number.isFinite(chipsNum) || chipsNum <= 0) {
            setLaunchError('Starting Chips Must Be Greater Than Zero.');
            return;
        }

        const structure = validateBlindStructure(launchForm.blind_structure);
        const structureError = structure.errors.find(e => e.severity === 'error');
        const cutoff = Number(launchForm.late_registration_levels);
        const problem = levelProblem({ ...launchTemplate, ...launchForm }, cutoff, structure.summary.playing_levels);
        if (structureError || launchForm.late_registration_levels === '' || problem) {
            setLaunchError(structureError?.message || problem || 'Choose A Registration Cutoff Within The Playing Levels.');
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
                variant: launchForm.variant || launchTemplate.game_variant || launchTemplate.variant || 'nlh',
                buyin_amount: buyinNum,
                buyin_fee: feeNum,
                starting_chips: chipsNum,
                ...(launchForm.guaranteed_pool !== '' && Number(launchForm.guaranteed_pool) > 0
                    ? { guaranteed_pool: Number(launchForm.guaranteed_pool) }
                    : (launchTemplate.guaranteed_pool != null ? { guaranteed_pool: launchTemplate.guaranteed_pool } : {})),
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
                settings: (() => {
                    const tplSettings = (launchTemplate.settings && typeof launchTemplate.settings === 'object') ? launchTemplate.settings : {};
                    const baseSc = normalizeShotClockConfig(launchTemplate);
                    const resolvedSc = {
                        enabled: shotClockEnabled ?? baseSc.enabled,
                        seconds: shotClockEnabled ? shotClockSeconds : (baseSc.seconds || 30),
                        time_bank_chips: baseSc.enabled ? baseSc.time_bank_chips : 6,
                        time_bank_seconds: baseSc.time_bank_seconds,
                    };
                    return {
                        ...tplSettings,
                        template_id: launchTemplate.id || null,
                        tour: launchTemplate.tour || tplSettings.tour || null,
                        game_variant: launchForm.variant || launchTemplate.game_variant || launchTemplate.variant || 'nlh',
                        reentry_policy: launchTemplate.reentry_policy || tplSettings.reentry_policy || null,
                        structure_notes: launchTemplate.structure_notes || null,
                        clock_preset_id: launchForm.clock_preset_id || null,
                        table_max: launchTemplate.table_max ?? tplSettings.table_max ?? 9,
                        redraw_levels: Array.isArray(launchTemplate.redraw_levels)
                            ? launchTemplate.redraw_levels
                            : (Array.isArray(tplSettings.redraw_levels) ? tplSettings.redraw_levels : null),
                        payout_preset: launchTemplate.payout_preset ?? tplSettings.payout_preset ?? null,
                        currency: launchTemplate.currency ?? tplSettings.currency ?? 'USD',
                        tda_rules: launchTemplate.tda_rules ?? tplSettings.tda_rules ?? null,
                        fee_breakdown: launchTemplate.fee_breakdown ?? tplSettings.fee_breakdown ?? null,
                        dealer_bonus: launchTemplate.dealer_bonus ?? tplSettings.dealer_bonus ?? null,
                        early_bird_bonus: launchTemplate.early_bird_bonus ?? tplSettings.early_bird_bonus ?? null,
                        ...(activeJurisdictionPreset ? applyJurisdictionCompliancePreset(activeJurisdictionPreset, {}) : {}),
                        ...buildShotClockSettingsPatch(resolvedSc),
                    };
                })()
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
    useEffect(() => {
        if (editorOpen && levelsFirst && levelSection.current) {
            levelSection.current.scrollIntoView({ block: 'start' });
            levelSection.current.querySelector('input')?.focus({ preventScroll: true });
        }
    }, [editorOpen, levelsFirst]);

    const openCreateTemplate = (seed = null, levels = false) => {
        setLevelsFirst(levels);
        setPendingCount(false);
        setEditingTemplateId(null);
        setTplForm({
            gallery_cover: seed?.cover,
            reentry_policy: seed?.reentry_policy,
            name: seed ? `${seed.name} Custom` : '',
            tournament_type: seed?.tournament_type || 'freezeout',
            game_variant: seed?.game_variant || seed?.variant || 'nlh',
            buyin_amount: String(seed?.buyin_amount ?? 100),
            buyin_fee: String(seed?.buyin_fee ?? 20),
            bounty_amount: seed?.bounty_amount != null ? String(seed.bounty_amount) : '',
            guaranteed_pool: seed?.guaranteed_pool != null ? String(seed.guaranteed_pool) : '',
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
            is_multi_day: Boolean(seed?.is_multi_day),
            total_days: String(seed?.total_days || 2),
            flight_label: seed?.flight_label || 'Day 1A',
            bag_and_tag_level: seed?.bag_and_tag_level ? String(seed.bag_and_tag_level) : '',
            structure_notes: seed?.structure_notes || '',
            blind_structure: Array.isArray(seed?.blind_structure) && seed.blind_structure.length > 0
                ? seed.blind_structure.map(l => ({ ...l }))
                : DEFAULT_CUSTOM_BLINDS.map(l => ({ ...l })),
        });
        setEditorOpen(true);
    };

    const openEditTemplate = (tpl, levels = false) => {
        setLevelsFirst(levels);
        setPendingCount(false);
        setEditingTemplateId(tpl.id);
        setTplForm({
            gallery_cover: tpl.settings?.gallery_cover,
            reentry_policy: tpl.settings?.reentry_policy,
            name: tpl.name || '',
            tournament_type: tpl.tournament_type || 'freezeout',
            game_variant: tpl.game_variant || tpl.variant || tpl.settings?.game_variant || 'nlh',
            buyin_amount: String(tpl.buyin_amount ?? 0),
            buyin_fee: String(tpl.buyin_fee ?? 0),
            bounty_amount: tpl.bounty_amount != null ? String(tpl.bounty_amount) : '',
            guaranteed_pool: tpl.guaranteed_pool != null ? String(tpl.guaranteed_pool) : '',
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
            is_multi_day: Boolean(tpl.is_multi_day || tpl.settings?.is_multi_day),
            total_days: String(tpl.total_days || tpl.settings?.total_days || 2),
            flight_label: tpl.flight_label || tpl.settings?.flight_label || 'Day 1A',
            bag_and_tag_level: (tpl.bag_and_tag_level || tpl.settings?.bag_and_tag_level)
                ? String(tpl.bag_and_tag_level || tpl.settings?.bag_and_tag_level)
                : '',
            structure_notes: tpl.structure_notes || tpl.settings?.structure_notes || '',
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

        const cutoff = tplForm.late_registration_levels === '' ? roomDefaults.late_registration_levels : Number(tplForm.late_registration_levels);
        const problem = levelProblem(tplForm, cutoff, check.summary.playing_levels);
        if (problem) {
            setToast({ type: 'error', text: problem });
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
                game_variant: tplForm.game_variant || 'nlh',
                variant: tplForm.game_variant || 'nlh',
                buyin_amount: buyinNum,
                buyin_fee: feeNum,
                bounty_amount: tplForm.bounty_amount !== '' ? Number(tplForm.bounty_amount) : null,
                ...(tplForm.guaranteed_pool !== '' && Number(tplForm.guaranteed_pool) > 0
                    ? { guaranteed_pool: Number(tplForm.guaranteed_pool) }
                    : {}),
                starting_chips: chipsNum,
                late_registration_levels: cutoff,
                max_entries: tplForm.max_entries ? parseInt(tplForm.max_entries, 10) : null,
                allows_rebuys: tplForm.allows_rebuys,
                rebuy_amount: tplForm.allows_rebuys && tplForm.rebuy_amount !== '' ? Number(tplForm.rebuy_amount) : null,
                rebuy_chips: tplForm.allows_rebuys && tplForm.rebuy_chips !== '' ? Number(tplForm.rebuy_chips) : null,
                rebuy_end_level: tplForm.allows_rebuys ? (Number(tplForm.rebuy_end_level) || 6) : null,
                allows_addon: tplForm.allows_addon,
                addon_amount: tplForm.allows_addon && tplForm.addon_amount !== '' ? Number(tplForm.addon_amount) : null,
                addon_chips: tplForm.allows_addon && tplForm.addon_chips !== '' ? Number(tplForm.addon_chips) : null,
                is_multi_day: Boolean(tplForm.is_multi_day),
                total_days: tplForm.is_multi_day ? (Number(tplForm.total_days) || 2) : 1,
                flight_label: tplForm.is_multi_day && tplForm.flight_label?.trim() ? tplForm.flight_label.trim() : null,
                bag_and_tag_level: tplForm.is_multi_day && tplForm.bag_and_tag_level ? Number(tplForm.bag_and_tag_level) : null,
                structure_notes: tplForm.structure_notes?.trim() || null,
                settings: {
                    gallery_cover: tplForm.gallery_cover || null,
                    reentry_policy: tplForm.reentry_policy || null,
                    ...(activeJurisdictionPreset ? applyJurisdictionCompliancePreset(activeJurisdictionPreset, {}) : {}),
                },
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
            setTab('venue');
            setEditingTemplateId(null);
            fetchVenueTemplates(venue.id);
        } catch (err) {
            console.warn('Save template error:', err);
            setToast({ type: 'error', text: 'Failed To Save Template.' });
        } finally {
            setSavingTemplate(false);
        }
    };

    const handlePrintTemplate = template => {
        if (!openPrintableStructureSheet(template, { venueName: venue?.name || 'Club Commander' })) {
            setToast({ type: 'error', text: 'Allow Pop-Ups To Print The Structure Sheet.' });
        }
    };

    const handleToggleFavorite = async (tpl) => {
        if (!tpl?.id || !venue?.id) return;
        try {
            const res = await commanderFetch(`/api/commander/tournaments/templates/${tpl.id}`, {
                method: 'PUT',
                body: JSON.stringify({ is_favorite: !tpl.is_favorite }),
            });
            const json = await readJson(res);
            if (!apiFailed(res, json)) {
                await fetchVenueTemplates(venue.id);
            }
        } catch (err) {
            console.warn(err);
        }
    };

    const handleToggleLock = async (tpl) => {
        if (!tpl?.id || !venue?.id) return;
        try {
            const res = await commanderFetch(`/api/commander/tournaments/templates/${tpl.id}`, {
                method: 'PUT',
                body: JSON.stringify({ is_locked: !tpl.is_locked }),
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Could Not Update Template Lock') });
                return;
            }
            setToast({ type: 'success', text: tpl.is_locked ? 'Template Unlocked.' : 'Template Locked.' });
            await fetchVenueTemplates(venue.id);
        } catch (err) {
            console.warn(err);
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
            <div className={`cmd-page ${gallery.galleryPage}`}>
                <div className={gallery.workspace}>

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
                        summary="Search By Game Or Format. Open Levels To Change The Structure, Or Customize To Save A Venue Copy."
                        steps={TEMPLATE_STEPS}
                        className={gallery.toolbar}
                    >
                        <div className={gallery.tabs} role="group" aria-label="Templates">
                            <SatinButton data-tour="tt-templates" pressed={tab === 'library'} onClick={() => setTab('library')}>
                                Library <span>{library.length}</span>
                            </SatinButton>
                            <SatinButton data-tour="tt-venue-templates" pressed={tab === 'venue'} onClick={() => setTab('venue')}>
                                My Venue <span>{templatesLoading ? '…' : templatesError ? '!' : venueTemplates.length}</span>
                            </SatinButton>
                            <SatinButton pressed={tab === 'compare'} onClick={() => setTab('compare')}>Compare</SatinButton>
                        </div>
                        <SatinButton variant="primary" onClick={() => openCreateTemplate()} className={gallery.create}>
                            <Plus size={20} aria-hidden="true" /> New Template
                        </SatinButton>
                    </PageBar>

                    {tab !== 'library' && templatesError && (
                        <LoadError message={templatesError} onRetry={() => fetchVenueTemplates(venue.id)} />
                    )}
                    {tab === 'compare' && (
                        <TemplateComparison templates={[...venueTemplates, ...library]} onLaunch={openLaunchModal} />
                    )}
                    {tab === 'library' && (
                        <TemplateGallery templates={library} onLaunch={openLaunchModal} onEdit={openCreateTemplate} />
                    )}
                    {tab === 'venue' && !templatesError && (templatesLoading
                        ? <div role="status" className="text-center p-6">Loading Venue Templates…</div>
                        : <TemplateGallery venue templates={venueTemplates} onLaunch={openLaunchModal}
                            onEdit={openEditTemplate} onDelete={handleDeleteTemplate} onPrint={handlePrintTemplate}
                            onFavorite={handleToggleFavorite} onLock={handleToggleLock} />
                    )}

                    {/* Director Operations Tools (Wave 2: Starter Packs, Diff, Brochure, Cage Overlap & Rollback) */}
                    <details className="cmd-panel p-4 space-y-4">
                        <summary className="cursor-pointer font-semibold flex items-center justify-between gap-2">
                            <span>Director Operations Tools</span>
                            <span className="text-xs text-[#A9BDD1]">Pro-Forma · Structure Importer · Group Sync · Analytics · Starter Packs · Brochure</span>
                        </summary>
                        <div className="flex flex-wrap items-center gap-2">
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setProFormaOpen(true)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Calculator className="w-3.5 h-3.5" /> Pro-Forma &amp; Overlay Simulator
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setImporterOpen(true)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Upload className="w-3.5 h-3.5" /> Import CSV / JSON Structure
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                disabled={syncingGroup || venueTemplates.length === 0}
                                onClick={handleSyncTemplatesToGroup}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Globe className="w-3.5 h-3.5" /> {syncingGroup ? 'Syncing Group…' : 'Sync Templates To Group'}
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={handleOpenTemplateAnalytics}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <BarChart3 className="w-3.5 h-3.5" /> Template Performance Analytics
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => {
                                    if (!diffLeftKey && allComparableTemplates[0]) setDiffLeftKey(allComparableTemplates[0]._compareKey);
                                    if (!diffRightKey && allComparableTemplates[1]) setDiffRightKey(allComparableTemplates[1]._compareKey);
                                    setDiffOpen(true);
                                }}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <ArrowLeftRight className="w-3.5 h-3.5" /> Compare Templates
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={handlePrintSeriesBrochure}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Printer className="w-3.5 h-3.5" /> Print Series Brochure
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setJurisdictionOpen(true)}
                                data-testid="open-jurisdiction-presets-btn"
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <ShieldCheck className="w-3.5 h-3.5" /> Jurisdiction Compliance ({JURISDICTION_COMPLIANCE_PRESETS.length})
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setVoucherOpen(true)}
                                data-testid="open-cross-venue-voucher-btn"
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Ticket className="w-3.5 h-3.5" /> Cross-Venue Satellite Voucher
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setChipVaultOpen(true)}
                                data-testid="open-chip-vault-audit-btn"
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <Coins className="w-3.5 h-3.5" /> Chip Vault Audit
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setMasterTourOpen(true)}
                                data-testid="open-master-tour-governance-btn"
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                                <ShieldCheck className="w-3.5 h-3.5" /> Master Tour Governance
                            </SatinButton>
                        </div>

                        <div className="space-y-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
                                <Package className="w-4 h-4" />
                                <span>1-Click Starter Room Packs</span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                {STARTER_ROOM_PACKS.map((pack) => (
                                    <div key={pack.id} className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex flex-col justify-between gap-2">
                                        <div>
                                            <p className="text-sm font-semibold text-white">{pack.name}</p>
                                            <p className="text-xs text-[#9FB3C8] mt-1">{pack.description}</p>
                                        </div>
                                        <SatinButton
                                            variant="secondary"
                                            type="button"
                                            disabled={importingPackId === pack.id}
                                            onClick={() => handleImportStarterPack(pack)}
                                            className="w-full py-1.5 rounded-lg text-xs font-semibold"
                                        >
                                            {importingPackId === pack.id ? 'Importing Pack…' : 'Import 5-Template Pack'}
                                        </SatinButton>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-xs font-semibold text-[#F2F7FF]">Cage Chipset Overlap Check</span>
                                <span className="text-xs text-[#9FB3C8]">
                                    Peak: {cageOverlapReport.peakRacksNeeded} {cageOverlapReport.peakRacksNeeded === 1 ? 'Rack' : 'Racks'} ({parentEvents.length} Upcoming Scheduled)
                                </span>
                            </div>
                            {cageOverlapReport.windows.filter((w) => w.eventCount > 1).length > 0 && (
                                <p className="text-xs text-[#EF4444]">
                                    Overlapping Events Detected: {cageOverlapReport.windows.filter((w) => w.eventCount > 1).map((w) => `${w.eventNames.join(' + ')} (${w.totalRacksNeeded} Racks)`).join(' · ')}
                                </p>
                            )}
                        </div>

                        {venueTemplates.some((t) => Array.isArray(t.settings?.version_history) && t.settings.version_history.length > 0) && (
                            <div className="space-y-2">
                                <p className="text-xs font-semibold text-[#F2F7FF]">Version History &amp; Rollback</p>
                                <div className="space-y-2">
                                    {venueTemplates
                                        .filter((t) => Array.isArray(t.settings?.version_history) && t.settings.version_history.length > 0)
                                        .map((tpl) => (
                                            <div key={tpl.id} className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2">
                                                <span className="text-xs font-semibold text-white">
                                                    {tpl.name} (V{tpl.template_version || 1})
                                                </span>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {tpl.settings.version_history.slice(-3).reverse().map((snap) => (
                                                        <SatinButton
                                                            key={snap.version}
                                                            variant="secondary"
                                                            type="button"
                                                            disabled={rollingBackId === `${tpl.id}:${snap.version}`}
                                                            onClick={() => handleRollbackVersion(tpl, snap.version)}
                                                            className="px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-1"
                                                        >
                                                            <RotateCcw className="w-3 h-3" /> Rollback V{snap.version}
                                                        </SatinButton>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                </div>
                            </div>
                        )}
                    </details>

                    <SatinDialog
                        id="tournament-template-diff"
                        open={diffOpen}
                        onClose={() => setDiffOpen(false)}
                        labelledBy="template-diff-title"
                        className="cmd-panel w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border-[#1E3A5F]"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <ArrowLeftRight className="w-5 h-5 text-[#F2F7FF]" />
                                <h2 id="template-diff-title" className="text-base font-bold text-white">Side-By-Side Template Diff</h2>
                            </div>
                            <SatinButton
                                variant="secondary"
                                type="button"
                                onClick={() => setDiffOpen(false)}
                                aria-label="Close Template Diff"
                                className="p-2 rounded-lg text-[#A9BDD1]"
                            >
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-[#9FB3C8] font-semibold uppercase mb-1" htmlFor="diff-left">Template A</label>
                                <select id="diff-left" value={diffLeftKey} onChange={(e) => setDiffLeftKey(e.target.value)} className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm">
                                    {allComparableTemplates.map((t) => (
                                        <option key={t._compareKey} value={t._compareKey}>{t._compareLabel}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs text-[#9FB3C8] font-semibold uppercase mb-1" htmlFor="diff-right">Template B</label>
                                <select id="diff-right" value={diffRightKey} onChange={(e) => setDiffRightKey(e.target.value)} className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm">
                                    {allComparableTemplates.map((t) => (
                                        <option key={t._compareKey} value={t._compareKey}>{t._compareLabel}</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        {diffResult && (
                            <div className="overflow-x-auto rounded-lg border border-[#1E3A5F]">
                                <table className="w-full text-sm text-left">
                                    <thead>
                                        <tr className="bg-[#0D192E] border-b border-[#1E3A5F]">
                                            <th className="px-3 py-2.5 text-xs font-semibold uppercase text-[#9FB3C8]">Metric</th>
                                            <th className="px-3 py-2.5 text-xs font-semibold text-white">{diffResult.leftName}</th>
                                            <th className="px-3 py-2.5 text-xs font-semibold text-white">{diffResult.rightName}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {diffResult.rows.map((row) => (
                                            <tr key={row.metric} className="border-b border-[#0D192E] last:border-0 bg-[#0A1829]">
                                                <td className="px-3 py-2.5 text-xs font-semibold text-[#9FB3C8]">{row.metric}</td>
                                                <td className="px-3 py-2.5 text-xs text-[#F2F7FF] font-medium">{row.a}</td>
                                                <td className="px-3 py-2.5 text-xs text-[#F2F7FF] font-medium">{row.b}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </SatinDialog>

                    {/* Wave 3 Dialog 1: Financial Pro-Forma & Overlay Simulator */}
                    <SatinDialog
                        id="tournament-pro-forma-simulator"
                        open={proFormaOpen}
                        onDismiss={() => setProFormaOpen(false)}
                        labelledBy="pro-forma-title"
                        sheetClassName="w-full max-w-4xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <Calculator className="w-5 h-5 text-[#F2F7FF]" />
                                <h2 id="pro-forma-title" className="text-base font-bold text-[#F2F7FF]">Financial Pro-Forma &amp; Overlay Simulator</h2>
                            </div>
                            <SatinButton variant="secondary" size="sm" onClick={() => setProFormaOpen(false)} aria-label="Close Pro-Forma Simulator">
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            {[
                                ['buyinAmount', 'Buy-In ($)'],
                                ['buyinFee', 'House Fee ($)'],
                                ['staffFee', 'Staff / Toke ($)'],
                                ['bountyAmount', 'Bounty ($)'],
                                ['guarantee', 'Guarantee ($)'],
                                ['expectedEntries', 'Target Entries'],
                                ['dealerHourlyRate', 'Dealer $/Hr'],
                                ['tablesCount', 'Peak Tables'],
                                ['estimatedHours', 'Est. Hours'],
                                ['tableMax', 'Table Max'],
                            ].map(([field, label]) => (
                                <label key={field} className="block space-y-1">
                                    <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">{label}</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={proFormaInput[field]}
                                        onChange={(e) => setProFormaInput((prev) => ({ ...prev, [field]: Number(e.target.value) || 0 }))}
                                        className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-sm"
                                    />
                                </label>
                            ))}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                                <div className="text-[11px] uppercase text-[#A9BDD1]">Total Buy-In Charge</div>
                                <div className="text-lg font-bold text-[#F2F7FF]">${proFormaResult.totalCostPerEntry.toLocaleString()}</div>
                                <div className="text-[11px] text-[#A9BDD1]">Effective Rake: {proFormaResult.effectiveRakePct}%</div>
                            </div>
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                                <div className="text-[11px] uppercase text-[#A9BDD1]">Guarantee Break-Even</div>
                                <div className="text-lg font-bold text-[#F2F7FF]">{proFormaResult.breakEvenForGuarantee} Entries</div>
                                <div className="text-[11px] text-[#A9BDD1]">Zero-Overlay Threshold</div>
                            </div>
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                                <div className="text-[11px] uppercase text-[#A9BDD1]">Target Overlay</div>
                                <div className="text-lg font-bold" style={{ color: proFormaResult.base.overlayAmount > 0 ? '#EF4444' : '#F2F7FF' }}>
                                    ${proFormaResult.base.overlayAmount.toLocaleString()}
                                </div>
                                <div className="text-[11px] text-[#A9BDD1]">Dealer Labor: ${proFormaResult.base.dealerLaborCost.toLocaleString()}</div>
                            </div>
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                                <div className="text-[11px] uppercase text-[#A9BDD1]">Net House Profit (100%)</div>
                                <div className="text-lg font-bold" style={{ color: proFormaResult.base.projectedNetHouseProfit >= 0 ? '#F2F7FF' : '#EF4444' }}>
                                    {proFormaResult.base.projectedNetHouseProfit < 0 ? '-' : ''}${Math.abs(proFormaResult.base.projectedNetHouseProfit).toLocaleString()}
                                </div>
                                <div className="text-[11px] text-[#A9BDD1]">Staff Pool: ${proFormaResult.base.staffTokePool.toLocaleString()}</div>
                            </div>
                        </div>
                        <div className="overflow-x-auto rounded-lg border border-[#1E3A5F]">
                            <table className="w-full text-xs text-left">
                                <thead>
                                    <tr className="bg-[#0D192E] border-b border-[#1E3A5F] text-[#A9BDD1] uppercase">
                                        <th className="px-3 py-2">Scenario</th>
                                        <th className="px-3 py-2 text-right">Entries</th>
                                        <th className="px-3 py-2 text-right">Prize Pool</th>
                                        <th className="px-3 py-2 text-right">Overlay</th>
                                        <th className="px-3 py-2 text-right">House Fees</th>
                                        <th className="px-3 py-2 text-right">Dealer Labor</th>
                                        <th className="px-3 py-2 text-right">Net House Profit</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {proFormaResult.sensitivity.map((row) => (
                                        <tr key={row.label} className="border-b border-[#0D192E] last:border-0 bg-[#0A1829] text-[#F2F7FF]">
                                            <td className="px-3 py-2 font-semibold">{row.label}</td>
                                            <td className="px-3 py-2 text-right">{row.entries}</td>
                                            <td className="px-3 py-2 text-right">${row.collectedPrizePool.toLocaleString()}</td>
                                            <td className="px-3 py-2 text-right" style={{ color: row.overlayAmount > 0 ? '#EF4444' : '#F2F7FF' }}>
                                                ${row.overlayAmount.toLocaleString()}
                                            </td>
                                            <td className="px-3 py-2 text-right">${row.houseFeeRevenue.toLocaleString()}</td>
                                            <td className="px-3 py-2 text-right">${row.dealerLaborCost.toLocaleString()}</td>
                                            <td className="px-3 py-2 text-right font-bold" style={{ color: row.projectedNetHouseProfit >= 0 ? '#F2F7FF' : '#EF4444' }}>
                                                {row.projectedNetHouseProfit < 0 ? '-' : ''}${Math.abs(row.projectedNetHouseProfit).toLocaleString()}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </SatinDialog>

                    {/* Wave 3 Dialog 2: CSV / Excel / JSON Structure Importer */}
                    <SatinDialog
                        id="tournament-structure-importer"
                        open={importerOpen}
                        onDismiss={() => setImporterOpen(false)}
                        labelledBy="structure-importer-title"
                        sheetClassName="w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <Upload className="w-5 h-5 text-[#F2F7FF]" />
                                <h2 id="structure-importer-title" className="text-base font-bold text-[#F2F7FF]">CSV / Excel / JSON Blind Structure Importer</h2>
                            </div>
                            <SatinButton variant="secondary" size="sm" onClick={() => setImporterOpen(false)} aria-label="Close Structure Importer">
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <label className="sm:col-span-2 block space-y-1">
                                <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Template Name</span>
                                <input
                                    type="text"
                                    value={importName}
                                    onChange={(e) => setImportName(e.target.value)}
                                    placeholder="e.g. Saturday Deepstack 300"
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-sm"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Buy-In + Fee</span>
                                <div className="flex gap-1.5">
                                    <input
                                        type="number"
                                        value={importBuyin}
                                        onChange={(e) => setImportBuyin(e.target.value)}
                                        placeholder="200"
                                        className="w-1/2 px-2 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-sm"
                                    />
                                    <input
                                        type="number"
                                        value={importFee}
                                        onChange={(e) => setImportFee(e.target.value)}
                                        placeholder="40"
                                        className="w-1/2 px-2 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-sm"
                                    />
                                </div>
                            </label>
                            <label className="block space-y-1">
                                <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Starting Chips</span>
                                <input
                                    type="number"
                                    value={importStartingChips}
                                    onChange={(e) => setImportStartingChips(e.target.value)}
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-sm"
                                />
                            </label>
                        </div>
                        <label className="block space-y-1">
                            <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">
                                Paste CSV, Excel Tab-Separated Rows, Shorthand (`100/200 (200) 20m`), Or JSON
                            </span>
                            <textarea
                                rows={7}
                                value={importRawText}
                                onChange={(e) => {
                                    const nextRaw = e.target.value;
                                    setImportRawText(nextRaw);
                                    const meta = parseBlindStructureFlyer(nextRaw, { fallbackDuration: 20 }).metadata;
                                    if (meta) {
                                        if (Number.isFinite(meta.buyinAmount) && meta.buyinAmount > 0) {
                                            setImportBuyin(String(meta.buyinAmount));
                                            setImportFee(String(Number.isFinite(meta.buyinFee) && meta.buyinFee >= 0 ? meta.buyinFee : 0));
                                        } else if (Number.isFinite(meta.buyIn) && meta.buyIn > 0) {
                                            setImportBuyin(String(meta.buyIn));
                                            setImportFee('0');
                                        }
                                        if (Number.isFinite(meta.startingStack) && meta.startingStack >= 100) {
                                            setImportStartingChips(String(meta.startingStack));
                                        }
                                    }
                                }}
                                placeholder={"1,100,200,200,20\n2,200,400,400,20\nBreak 15m\n3,300,600,600,20"}
                                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-[#F2F7FF] text-xs font-mono"
                            />
                        </label>
                        {parsedImport && (
                            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2 text-xs">
                                <div className="flex items-center justify-between">
                                    <span className="font-semibold text-[#F2F7FF]">
                                        Parsed {parsedImport.levels.length} Rows ({parsedImport.levels.filter((l) => !l.is_break).length} Play Levels)
                                    </span>
                                    {importPreflight && (
                                        <span className="font-bold" style={{ color: importPreflight.ok ? '#F2F7FF' : '#EF4444' }}>
                                            Preflight: {importPreflight.ok ? 'PASS' : `${importPreflight.errors.length} Error(s)`}
                                        </span>
                                    )}
                                </div>
                                {parsedImport.warnings.length > 0 && (
                                    <p className="text-[#A9BDD1]">{parsedImport.warnings.slice(0, 3).join(' · ')}</p>
                                )}
                                {importPreflight?.errors?.length > 0 && (
                                    <p className="text-[#EF4444]">{importPreflight.errors.slice(0, 3).map((e) => e.message).join(' · ')}</p>
                                )}
                                {importPreflight?.warnings?.length > 0 && (
                                    <p className="text-[#A9BDD1]">Warnings: {importPreflight.warnings.slice(0, 3).map((w) => w.message).join(' · ')}</p>
                                )}
                            </div>
                        )}
                        <div className="flex justify-end gap-2">
                            <SatinButton variant="secondary" onClick={() => setImporterOpen(false)}>Cancel</SatinButton>
                            <SatinButton
                                variant="primary"
                                disabled={!parsedImport?.ok || Boolean(importPreflight && !importPreflight.ok) || importingStructure}
                                onClick={handleImportStructureSave}
                            >
                                {importingStructure ? 'Importing…' : 'Save Imported Venue Template'}
                            </SatinButton>
                        </div>
                    </SatinDialog>

                    {/* Wave 3 Dialog 3: Template Performance Analytics */}
                    <SatinDialog
                        id="tournament-template-analytics"
                        open={analyticsOpen}
                        onDismiss={() => setAnalyticsOpen(false)}
                        labelledBy="template-analytics-title"
                        sheetClassName="w-full max-w-4xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <BarChart3 className="w-5 h-5 text-[#F2F7FF]" />
                                <h2 id="template-analytics-title" className="text-base font-bold text-[#F2F7FF]">Template Performance Analytics</h2>
                            </div>
                            <SatinButton variant="secondary" size="sm" onClick={() => setAnalyticsOpen(false)} aria-label="Close Template Analytics">
                                <X className="w-4 h-4" />
                            </SatinButton>
                        </div>
                        {analyticsLoading ? (
                            <div className="py-8 flex items-center justify-center gap-2 text-sm text-[#A9BDD1]">
                                <Loader2 className="w-4 h-4 animate-spin" /> Loading Template Metrics…
                            </div>
                        ) : analyticsError ? (
                            <p className="text-sm text-[#EF4444]">{analyticsError}</p>
                        ) : analyticsData.length === 0 ? (
                            <p className="text-sm text-[#A9BDD1]">No Historical Template Runs Found Yet. Run Events From Saved Templates To Track Turnout, Prize Pool, And Overlay Rate.</p>
                        ) : (
                            <div className="overflow-x-auto rounded-lg border border-[#1E3A5F]">
                                <table className="w-full text-xs text-left">
                                    <thead>
                                        <tr className="bg-[#0D192E] border-b border-[#1E3A5F] text-[#A9BDD1] uppercase">
                                            <th className="px-3 py-2">Template</th>
                                            <th className="px-3 py-2 text-right">Runs</th>
                                            <th className="px-3 py-2 text-right">Avg Entries</th>
                                            <th className="px-3 py-2 text-right">Total Prize Pool</th>
                                            <th className="px-3 py-2 text-right">House Fees</th>
                                            <th className="px-3 py-2 text-right">Overlay Events</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {analyticsData.map((row, idx) => (
                                            <tr key={row.template_id || row.id || idx} className="border-b border-[#0D192E] last:border-0 bg-[#0A1829] text-[#F2F7FF]">
                                                <td className="px-3 py-2 font-semibold">{row.name || row.template_name || 'Template'}</td>
                                                <td className="px-3 py-2 text-right">{Number(row.runs_count ?? row.events_run ?? 0)}</td>
                                                <td className="px-3 py-2 text-right">{Number(row.avg_entries ?? 0).toFixed(1)}</td>
                                                <td className="px-3 py-2 text-right">${Number(row.total_prize_pool ?? 0).toLocaleString()}</td>
                                                <td className="px-3 py-2 text-right text-[#F2F7FF]">${Number(row.total_house_fees ?? row.house_fees ?? 0).toLocaleString()}</td>
                                                <td className="px-3 py-2 text-right" style={{ color: Number(row.overlay_count ?? 0) > 0 ? '#EF4444' : '#A9BDD1' }}>
                                                    {Number(row.overlay_count ?? 0)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </SatinDialog>

                    {/* Quick Actions */}
                    <details className="cmd-panel p-4 space-y-3" data-tour="tt-quick">
                        <summary className="cursor-pointer font-semibold">Quick Actions</summary>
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
                    </details>

                    <details className="cmd-panel p-4 space-y-3">
                        <summary className="cursor-pointer font-semibold">Clock Options</summary>
                    {/* Clock Display Preset Selector */}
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
                                    {clockPresets.map(p => (
                                        <option key={p.id} value={p.id}>{p.id ? p.name : 'Follow Room Schedule'}{p.id && p.is_default ? ' (Default)' : ''}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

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
                            <SatinSwitch label="Toggle Shot Clock" checked={shotClockEnabled === true}
                                onChange={setShotClockEnabled} />
                        </div>
                        {shotClockEnabled === null
                            ? <p className="text-xs text-[#BDD0E2]">Using Template Shot Clock Settings</p>
                            : <SatinButton variant="secondary" onClick={() => setShotClockEnabled(null)}>Use Template Shot Clock</SatinButton>}
                        {shotClockEnabled && (
                            <div className="mt-3 pt-3 border-t border-[#1E3A5F]">
                                <p className="text-xs text-[#9FB3C8] mb-2">Decision Time</p>
                                <div className="grid grid-cols-4 gap-2">
                                    {[20, 30, 45, 60].map(s => (
                                        <SatinButton variant={shotClockSeconds === s ? 'danger' : 'secondary'}
                                            key={s}
                                            onClick={() => setShotClockSeconds(s)}
                                            className={`px-1.5 py-2.5 rounded-lg text-sm font-semibold transition-colors ${shotClockSeconds === s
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
                    <details className="cmd-panel p-4 space-y-3">
                        <summary className="cursor-pointer font-semibold">Tournament Types Reference</summary>
                        <div className="cmd-panel p-4">
                            <div className="space-y-3">
                                {TOURNAMENT_TYPES.map((type) => (
                                    <div key={type.value} className="flex items-start gap-3 py-2 border-b border-[#1E3A5F]/50 last:border-0">
                                        <span className="text-sm font-medium text-[#F2F7FF] capitalize min-w-[100px]">{type.label}</span>
                                        <span className="text-sm text-[#A9BDD1]">{type.description.replace(/\s+\p{Dash_Punctuation}\s+/gu, ', ')}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </details>

                    {/* Phase 4: Interactive Series Overlay Risk Simulator (P10 / P50 / P90) */}
                    <SeriesOverlaySimulatorPanel
                        venueId={venue?.id}
                        tournaments={parentEvents}
                        onNotify={setToast}
                    />

                    {/* Per-room on/off switches for the Wave 3 tournament tools */}
                    <TournamentToolsPanel />

                    <Wave4FestivalComplianceModals
                        mode="settings-dialogs"
                        jurisdictionOpen={jurisdictionOpen}
                        onCloseJurisdiction={() => setJurisdictionOpen(false)}
                        selectedPresetId={activeJurisdictionPreset || 'nevada_ngc'}
                        onApplyJurisdictionPreset={async (preset) => {
                            try {
                                const res = await commanderFetch('/api/commander/tournaments/templates', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        action: 'apply_jurisdiction_preset',
                                        preset_id: preset.id,
                                        jurisdiction_id: preset.id,
                                        ...(venue?.id ? { venue_id: venue.id } : {}),
                                    }),
                                });
                                const json = await readJson(res);
                                if (apiFailed(res, json)) {
                                    setToast({
                                        type: 'error',
                                        text: json?.error?.message || json?.error || 'Could Not Apply Jurisdiction Compliance Preset.',
                                    });
                                    return;
                                }
                                setActiveJurisdictionPreset(preset.id);
                                setJurisdictionOpen(false);
                                setToast({
                                    type: 'success',
                                    text: `Applied ${preset.name} (${preset.jurisdiction}) Compliance Preset.`,
                                });
                            } catch {
                                setToast({
                                    type: 'error',
                                    text: 'Could Not Apply Jurisdiction Compliance Preset.',
                                });
                            }
                        }}
                        voucherOpen={voucherOpen}
                        onCloseVoucher={() => setVoucherOpen(false)}
                        venueId={venue?.id}
                        venueName={venue?.name || 'Club Commander'}
                        parentEvents={parentEvents}
                        onToast={setToast}
                    />

                    <Wave5GovernanceModals
                        mode="settings-dialogs"
                        chipVaultOpen={chipVaultOpen}
                        onCloseChipVault={() => setChipVaultOpen(false)}
                        masterTourOpen={masterTourOpen}
                        onCloseMasterTour={() => setMasterTourOpen(false)}
                        venueId={venue?.id}
                        templates={venueTemplates}
                        onToast={setToast}
                    />

                </div>
            </div>

            {/* ── Configurable Launch Event Modal (P1-04) ── */}
            {launchTemplate && (
                <SatinDialog
                    id="tournament-launch-event"
                    onDismiss={() => !creating && setLaunchTemplate(null)}
                    disableEscape={creating}
                    labelledBy="setup-title"
                    className="z-50 bg-black/70"
                    sheetClassName="cmd-panel w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4"
                >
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

                        {!review && <SatinButton onClick={() => handlePrintTemplate(launchTemplate)}>Print Structure Sheet</SatinButton>}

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
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1" htmlFor="event-variant">Game Variant</label>
                                    <select
                                        id="event-variant"
                                        value={launchForm.variant}
                                        onChange={e => setLaunchForm(f => ({ ...f, variant: e.target.value }))}
                                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                    >
                                        {GAME_VARIANTS.map(g => (
                                            <option key={g.value} value={g.value}>{g.label.replace('-or-', '-Or-')}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1" htmlFor="event-chips">Starting Chips</label>
                                    <input
                                        type="number"
                                        min="100"
                                        step="1000"
                                        id="event-chips"
                                        value={launchForm.starting_chips}
                                        onChange={e => setLaunchForm(f => ({ ...f, starting_chips: e.target.value }))}
                                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                    />
                                </div>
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
                                <PlayingLevels gameVariant={launchForm.game_variant || launchTemplate.game_variant} rows={launchForm.blind_structure} onPending={setPendingCount}
                                    onChange={rows => setLaunchForm(f => ({ ...f, blind_structure: rows }))} />
                                <BlindStructureEditor structure={launchForm.blind_structure}
                                    onChange={rows => setLaunchForm(f => ({ ...f, blind_structure: rows }))}
                                    onImportMetadata={handleLaunchImportMetadata}
                                    startingChips={Number(launchForm.starting_chips) || Number(launchTemplate.starting_chips) || 0} lateRegLevels={Number(launchForm.late_registration_levels)}
                                    gameVariant={launchForm.variant || launchForm.game_variant || launchTemplate.game_variant || 'nlh'} />
                            </details>
                            <label className="block text-sm">Close Registration After Level (0 Closes At Start)
                                <input id="event-cutoff" className="block w-full p-2 bg-[#132A42] rounded" type="number" min="0"
                                    value={launchForm.late_registration_levels}
                                    onChange={e => setLaunchForm(f => ({ ...f, late_registration_levels: e.target.value }))} />
                            </label>
                            <label className="block text-sm">Clock Preset
                                <select id="event-preset" className="block w-full p-2 bg-[#132A42] rounded" value={launchForm.clock_preset_id}
                                    onChange={e => setLaunchForm(f => ({ ...f, clock_preset_id: e.target.value }))}>
                                    {clockPresets.map(p => <option key={p.id} value={p.id}>{p.id ? p.name : 'Follow Room Schedule'}</option>)}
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
                                    <div id="event-multiday" className="space-y-2 pt-2">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-[11px] text-[#9FB3C8]">Quick Flight:</span>
                                            {(Array.isArray(launchTemplate?.flights) && launchTemplate.flights.length > 0
                                                ? [...launchTemplate.flights, 'Day 2']
                                                : ['Day 1A', 'Day 1B', 'Day 1C', 'Day 1D', 'Day 2']
                                            ).map(fl => (
                                                <SatinChip
                                                    key={fl}
                                                    selected={launchForm.flight_label === fl}
                                                    onClick={() => setLaunchForm(f => ({
                                                        ...f,
                                                        flight_label: fl,
                                                        day_number: /^Day\s*2/i.test(fl) ? '2' : '1',
                                                    }))}
                                                    className="px-2 py-1 text-[11px] font-semibold"
                                                >
                                                    {fl}
                                                </SatinChip>
                                            ))}
                                        </div>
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
                        {pendingCount && <p role="status">Apply Or Reset The Playing Levels In Edit Blind Structure.</p>}
                        <div className="flex gap-2 pt-2">
                            <SatinButton variant="secondary"
                                onClick={() => setLaunchTemplate(null)}
                                disabled={creating}
                                className="flex-1 px-2 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold"
                            >
                                Cancel
                            </SatinButton>
                            <SatinButton variant="primary"
                                onClick={confirmLaunchTournament}
                                disabled={creating || pendingCount}
                                className="flex-1 px-2 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                                {creating ? 'Saving…' : createdEvent ? 'Retry Screen Assignment' : review ? 'Schedule Tournament' : 'Review Tournament'}
                            </SatinButton>
                        </div>
                </SatinDialog>
            )}

            {/* ── Venue Template Create / Edit Modal (P1-04 CRUD) ── */}
            {editorOpen && (
                <SatinDialog id="tournament-template-editor" labelledBy="template-editor-title"
                    className="fixed" sheetClassName={gallery.editor}
                    disableEscape={savingTemplate} onDismiss={() => !savingTemplate && setEditorOpen(false)}>
                        <div className="flex items-center justify-between">
                            <h2 id="template-editor-title" className="text-base font-bold text-white">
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

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1" htmlFor="template-name">Template Name *</label>
                                <input
                                    type="text"
                                    id="template-name"
                                    value={tplForm.name}
                                    onChange={e => setTplForm(f => ({ ...f, name: e.target.value }))}
                                    placeholder="Weekly Bounty"
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Format</label>
                                <select
                                    value={tplForm.tournament_type}
                                    onChange={e => setTplForm(f => ({ ...f, tournament_type: e.target.value, gallery_cover: null, reentry_policy: null }))}
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                >
                                    {TOURNAMENT_TYPES.map(t => (
                                        <option key={t.value} value={t.value}>{t.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs text-[#BDD0E2] font-semibold uppercase mb-1">Game Variant</label>
                                <select
                                    value={tplForm.game_variant}
                                    onChange={e => setTplForm(f => ({ ...f, game_variant: e.target.value, gallery_cover: null }))}
                                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                                >
                                    {GAME_VARIANTS.map(g => (
                                        <option key={g.value} value={g.value}>{g.label.replace('-or-', '-Or-')}</option>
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

                        <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-2">
                            <label className="flex items-center gap-2 text-sm text-white font-medium cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={tplForm.is_multi_day}
                                    onChange={e => setTplForm(f => ({ ...f, is_multi_day: e.target.checked }))}
                                    className="w-4 h-4 accent-[#1054AE]"
                                />
                                Multi-Day / Multi-Flight Structure
                            </label>
                            {tplForm.is_multi_day && (
                                <div className="grid grid-cols-3 gap-2 pt-1">
                                    <input type="number" min="2" placeholder="Total Days" value={tplForm.total_days} onChange={e => setTplForm(f => ({ ...f, total_days: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                    <input type="text" placeholder="Default Flight (Day 1A)" value={tplForm.flight_label} onChange={e => setTplForm(f => ({ ...f, flight_label: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                    <input type="number" min="1" placeholder="Bag Level" value={tplForm.bag_and_tag_level} onChange={e => setTplForm(f => ({ ...f, bag_and_tag_level: e.target.value }))} className="px-2 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs" />
                                </div>
                            )}
                            <div>
                                <label className="block text-[11px] text-[#9FB3C8] mb-1">Director Structure Notes</label>
                                <input
                                    type="text"
                                    value={tplForm.structure_notes}
                                    onChange={e => setTplForm(f => ({ ...f, structure_notes: e.target.value }))}
                                    placeholder="Color-Up Schedule, Re-Entry Cap, Dinner Break, Bag & Tag Rule..."
                                    className="w-full px-2.5 py-1.5 bg-[#040D18] border border-[#2A4560] rounded text-white text-xs"
                                />
                            </div>
                        </div>

                        <div ref={levelSection} className={gallery.levels}>
                            <h3 className="text-white font-bold mb-2">Blind Structure</h3>
                            <PlayingLevels gameVariant={tplForm.game_variant} rows={tplForm.blind_structure} onPending={setPendingCount}
                                onChange={rows => setTplForm(f => ({ ...f, blind_structure: rows }))} />
                            <div className="bg-[#0A1628] border border-[#1E3A5F] rounded-lg p-3">
                                <BlindStructureEditor
                                    structure={tplForm.blind_structure}
                                    onChange={(next) => setTplForm(f => ({ ...f, blind_structure: next }))}
                                    onImportMetadata={handleTemplateImportMetadata}
                                    startingChips={Number(tplForm.starting_chips) || 0}
                                    lateRegLevels={Number(tplForm.late_registration_levels) || 0}
                                    gameVariant={tplForm.game_variant || 'nlh'}
                                />
                            </div>
                        </div>

                        {pendingCount && <p role="status">Apply Or Reset The Playing Levels Before Saving.</p>}
                        <div className={gallery.save}>
                            <SatinButton variant="secondary"
                                onClick={() => setEditorOpen(false)}
                                disabled={savingTemplate}
                                className="flex-1 px-2 py-2.5 rounded-lg text-[#BDD0E2] text-sm font-semibold"
                            >
                                Cancel
                            </SatinButton>
                            <SatinButton variant="primary"
                                onClick={handleSaveTemplate}
                                disabled={savingTemplate || pendingCount}
                                className="flex-1 px-2 py-2.5 rounded-lg text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {savingTemplate ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bookmark className="w-4 h-4" />}
                                {savingTemplate ? 'Saving...' : editingTemplateId ? 'Update Template' : 'Save Venue Template'}
                            </SatinButton>
                        </div>
                </SatinDialog>
            )}

            <InlineStyle css={`
                @keyframes fadeIn {
                    from { opacity: 0; transform: translateY(-8px); }
                    to { opacity: 1; transform: translateY(0); }
                }
                .animate-fadeIn { animation: fadeIn 0.3s ease-out; }
            `} />

            {toast && (
                <div role="alert" style={{
                    position: 'fixed', top: 'calc(var(--app-header-height, 0px) + 12px)', right: 12, zIndex: 100000,
                    padding: '12px 20px', borderRadius: 12,
                    background: toast.type === 'success' ? '#1054AE' : '#DC2626',
                    color: '#fff', fontSize: 13, fontWeight: 600,
                    boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                    display: 'flex', alignItems: 'center', gap: 8,
                    maxWidth: 'min(360px, calc(100vw - 24px))',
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
