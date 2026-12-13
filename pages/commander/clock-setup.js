import VenueBrandMark from '../../src/components/commander/displays/VenueBrandMark';
import useVenueDisplayBrand from '../../src/hooks/useVenueDisplayBrand';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';
import { ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';
/**
 * Tournament Clock Setup - Named Preset Manager
 * Full CRUD for clock display presets saved to Supabase with live preview,
 * Set Default action, Sound Pack auditioning, and Preview Live Clock link.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
    Palette, Save, Loader2, Check, Plus, Trash2, Copy, Volume2, VolumeX,
    MonitorPlay, Star, ExternalLink
} from 'lucide-react';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import SdSwatchPicker from '../../src/components/commander/shared/SdSwatchPicker';
import { normalizeClockPreset } from '../../src/lib/commander/sdPalette';
import { asArray, apiData, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import { playSoundPack } from '../../src/lib/commander/soundEngine';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import {
    ANNOUNCER_VOICES,
    DEFAULT_ANNOUNCER_VOICE,
    normalizeAnnouncerVoice,
    preloadAnnouncerVoice,
    previewAnnouncerVoice,
} from '../../src/lib/commander/announcementVoices';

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

const STARTER_THEMES = [
    { name: 'Midnight Blue', theme: { background: '#0D192E', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
    { name: 'Classic Navy', theme: { background: '#122B46', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
    { name: 'Royal Blue', theme: { background: '#07377E', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
    { name: 'Crimson Red', theme: { background: '#2A0A0A', text: '#FFFFFF', accent: '#EF4444', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
    { name: 'Ice Elite', theme: { background: '#0A1829', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
    { name: 'Stealth Black', theme: { background: '#000000', text: '#FFFFFF', accent: '#BDD0E2', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' } },
];

const LIST_STEPS = [
    {
        title: 'New Preset',
        body: 'Start A Blank Clock Theme You Can Name, Color And Save.',
        target: '[data-tour="cs-new"]',
    },
    {
        title: 'Your Presets',
        body: 'Each Saved Theme Shows Its Colors. Set A Default, Duplicate, Preview Live, Or Edit.',
        target: '[data-tour="cs-list"]',
    },
    {
        title: 'Quick Add From Template',
        body: 'Add A Ready Made Theme In One Tap, Then Adjust It.',
        target: '[data-tour="cs-templates"]',
    },
];

const EDITOR_STEPS = [
    {
        title: 'Live Preview',
        body: 'See The Clock Exactly As The TV Will Show It While You Change Settings.',
        target: '[data-tour="cs-preview"]',
    },
    {
        title: 'Theme Colors',
        body: 'Pick The Background, Text And Accent Colors, Or Use A Quick Theme.',
        target: '[data-tour="cs-colors"]',
    },
    {
        title: 'Display Options',
        body: 'Choose What The Clock Shows, Then Set Screen Cycling, Sounds And Chip Denominations Below.',
        target: '[data-tour="cs-options"]',
    },
    {
        title: 'Save',
        body: 'Give The Preset A Name And Tap Save. Cancel Leaves Without Changes.',
        target: '[data-tour="cs-save"]',
    },
];

function extractError(json, fallback) {
    if (!json) return fallback;
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
    return fallback;
}

function playTestSound(pack) {
    return playSoundPack(pack || 'classic', 'level_end', { force: true });
}

export default function ClockSetup() {
    const { requestConfirm, ConfirmDialog } = useConfirmAction();

    useEffect(() => { busEmit.sessionStart('commander-clock-setup'); }, []);
    const router = useRouter();
    const [staff, setStaff] = useState(null);
    const previewBrand = useVenueDisplayBrand(staff?.venue_id);
    const [presets, setPresets] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [saving, setSaving] = useState(false);
    const [settingDefaultId, setSettingDefaultId] = useState(null);
    const [editing, setEditing] = useState(null); // preset object or 'new'
    const [formName, setFormName] = useState('');
    const [formTheme, setFormTheme] = useState({ ...DEFAULT_THEME });
    const [formDisplay, setFormDisplay] = useState({ ...DEFAULT_DISPLAY_OPTIONS });
    const [formDefault, setFormDefault] = useState(false);
    const [previewTournamentId, setPreviewTournamentId] = useState('');
    const [previewEvents, setPreviewEvents] = useState([]);
    const [previewScene, setPreviewScene] = useState('level');
    const [previewEventError, setPreviewEventError] = useState('');
    const [toast, setToast] = useState(null);

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 4000);
        return () => clearTimeout(t);
    }, [toast]);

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

    const fetchPresets = useCallback(async (signal = undefined) => {
        setLoading(true);
        try {
            const res = await commanderFetch('/api/commander/clock-presets', signal ? { signal } : {});
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setLoadError(extractError(json, 'Could Not Load Clock Presets'));
                return;
            }
            setLoadError(null);
            const rawPresets = Array.isArray(json?.data) ? json.data : asArray(apiData(json).presets);
            setPresets(rawPresets.map(normalizeClockPreset));
        } catch (err) {
            if (err?.name === 'AbortError') return;
            console.warn(err);
            setLoadError('Could Not Load Clock Presets');
        } finally {
            if (!signal?.aborted) setLoading(false);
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

    const startNew = (starterTheme = null) => {
        setEditing('new');
        setFormName(starterTheme?.name || '');
        setFormTheme(starterTheme?.theme ? { ...starterTheme.theme } : { ...DEFAULT_THEME });
        setFormDisplay({
            ...DEFAULT_DISPLAY_OPTIONS,
            announcer_voice: venueDefaultVoice,
            chip_denominations: DEFAULT_DISPLAY_OPTIONS.chip_denominations.map(c => ({ ...c }))
        });
        setFormDefault(presets.length === 0);
    };

    const startEdit = (preset) => {
        setEditing(preset);
        setFormName(preset.name || '');
        setFormTheme({ ...DEFAULT_THEME, ...(preset.theme || {}) });
        setFormDisplay({
            ...DEFAULT_DISPLAY_OPTIONS,
            announcer_voice: venueDefaultVoice,
            ...(preset.display_options || {}),
            chip_denominations: Array.isArray(preset.display_options?.chip_denominations)
                ? preset.display_options.chip_denominations.map(c => ({ ...c }))
                : DEFAULT_DISPLAY_OPTIONS.chip_denominations.map(c => ({ ...c }))
        });
        setFormDefault(Boolean(preset.is_default));
    };

    const duplicatePreset = (preset) => {
        setEditing('new');
        setFormName(`${preset.name || 'Preset'} (Copy)`);
        setFormTheme({ ...DEFAULT_THEME, ...(preset.theme || {}) });
        setFormDisplay({
            ...DEFAULT_DISPLAY_OPTIONS,
            ...(preset.display_options || {}),
            chip_denominations: Array.isArray(preset.display_options?.chip_denominations)
                ? preset.display_options.chip_denominations.map(c => ({ ...c }))
                : DEFAULT_DISPLAY_OPTIONS.chip_denominations.map(c => ({ ...c }))
        });
        setFormDefault(false);
    };

    const handleSave = async () => {
        if (!formName.trim()) {
            setToast({ type: 'error', text: 'Preset Name Is Required.' });
            return;
        }
        setSaving(true);
        try {
            const body = {
                name: formName.trim(),
                theme: formTheme,
                display_options: formDisplay,
                is_default: formDefault
            };

            const isNew = editing === 'new';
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
            setToast({ type: 'success', text: isNew ? `Preset "${formName.trim()}" Created.` : `Preset "${formName.trim()}" Saved.` });
            setEditing(null);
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
        if (preset.is_default || settingDefaultId) return;
        setSettingDefaultId(preset.id);
        try {
            const res = await commanderFetch(`/api/commander/clock-presets?id=${encodeURIComponent(preset.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: preset.id, is_default: true })
            });
            const json = await readJson(res);
            if (apiFailed(res, json)) {
                setToast({ type: 'error', text: extractError(json, 'Failed To Set Default Preset.') });
                return;
            }
            setToast({ type: 'success', text: `"${preset.name}" Set As Default Preset.` });
            fetchPresets();
            broadcastChange('tournaments');
        } catch (err) {
            console.warn(err);
            setToast({ type: 'error', text: 'Failed To Set Default Preset.' });
        } finally {
            setSettingDefaultId(null);
        }
    };

    const handleDelete = (preset) => {
        requestConfirm(
            `Delete Clock Preset "${preset.name || 'This Preset'}"? Tournaments Using It Will Fall Back To The Default Theme.`,
            async () => {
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
                    if (editing && editing !== 'new' && editing.id === preset.id) setEditing(null);
                    fetchPresets();
                    broadcastChange('tournaments');
                } catch (err) {
                    console.warn(err);
                    setToast({ type: 'error', text: 'Delete Failed. Please Check Your Connection And Try Again.' });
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

    if (!staff) {
        return (
            <CommanderLayout title="Clock Setup | Commander" backHref="/commander/dashboard?card=tournaments">
                <SEOHead title="Commander - Clock Setup" description="Tournament clock display presets" noindex={true} />
                <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
                </div>
            </CommanderLayout>
        );
    }

    // Single shared CommanderLayout wrapper so Toast & ConfirmDialog ALWAYS render in both views (P0-11)
    return (
        <CommanderLayout title="Clock Setup | Commander" backHref="/commander/dashboard?card=tournaments">
            <SEOHead
                title={editing ? 'Commander - Clock Preset Editor' : 'Commander - Clock Setup'}
                description="Tournament clock display presets"
                noindex={true}
            />
            <div style={{ minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'var(--font-inter), sans-serif' }}>
                {editing ? (
                    <div style={{ maxWidth: 800, margin: '0 auto', padding: '20px 16px' }}>
                        <PageBar
                            title={editing === 'new' ? 'New Clock Preset' : 'Edit Preset'}
                            summary="Configure The Display Theme, Sound Pack, And Options For This Clock Preset."
                            steps={EDITOR_STEPS}
                            style={{ marginBottom: 20 }}
                        >
                            <div style={{ display: 'flex', gap: 8 }} data-tour="cs-save">
                                <button onClick={() => setEditing(null)} disabled={saving} style={btnSecondary}>Cancel</button>
                                <button
                                    onClick={handleSave}
                                    disabled={saving || !formName.trim()}
                                    style={{ ...btnPrimary, opacity: saving || !formName.trim() ? 0.5 : 1 }}
                                >
                                    {saving ? <Loader2 size={16} className="animate-spin" /> : <><Save size={16} /> Save</>}
                                </button>
                            </div>
                        </PageBar>

                        {/* Name */}
                        <div style={panelStyle}>
                            <label style={labelStyle}>Preset Name *</label>
                            <input
                                type="text"
                                value={formName}
                                onChange={e => setFormName(e.target.value)}
                                placeholder="Friday Night $100 Tournament"
                                style={inputStyle}
                            />
                            <label style={{ ...labelStyle, marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                                <input type="checkbox" checked={formDefault} onChange={e => setFormDefault(e.target.checked)} style={{ accentColor: '#1054AE' }} />
                                Set As Default Preset
                            </label>
                        </div>

                        {/* Live Preview (reflects every display toggle live) */}
                        <div style={{ ...panelStyle, overflow: 'hidden' }} data-tour="cs-preview">
                            <p style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>Sample Theme</p>
                            <ClockThemePreview theme={formTheme} displayOptions={formDisplay} venueName={previewBrand.name || staff?.venue_name} venueLogo={previewBrand.logo_url} venueFallbackLogo={previewBrand.custom_logo_url} />
                            <p style={{ fontSize: 12, color: '#BDD0E2', marginTop: 8 }}>Sample Data. Chip Leaders Scroll Through The Top 10 Stacks; Payouts Scroll When They Exceed The Panel.</p>
                        </div>

                        {/* Theme Colors */}
                        <div style={panelStyle} data-tour="cs-colors">
                            <p style={sectionTitle}>Theme Colors</p>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 14 }}>
                                {[
                                    { key: 'background', label: 'Background' },
                                    { key: 'text', label: 'Clock Text' },
                                    { key: 'accent', label: 'Accent And Level Info' },
                                    { key: 'blinds', label: 'Blinds Text' },
                                ].map(({ key, label }) => (
                                    <div key={key}>
                                        <p style={{ fontSize: 13, fontWeight: 600, margin: '0 0 2px', color: '#fff' }}>{label}</p>
                                        <SdSwatchPicker
                                            label={label}
                                            value={formTheme[key]}
                                            onChange={hex => setFormTheme({ ...formTheme, [key]: hex })}
                                        />
                                    </div>
                                ))}
                            </div>

                            <p style={{ ...sectionTitle, marginTop: 16 }}>Quick Themes</p>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {STARTER_THEMES.map(st => (
                                    <SatinChip
                                        key={st.name}
                                        selected={formTheme.background === st.theme.background && formTheme.accent === st.theme.accent}
                                        onClick={() => setFormTheme({ ...st.theme })}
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
                        </div>

                        {/* Display Options */}
                        <div style={panelStyle} data-tour="cs-options">
                            <p style={sectionTitle}>Display Options</p>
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
                                        <input type="checkbox" checked={Boolean(formDisplay[key])} onChange={e => setFormDisplay({ ...formDisplay, [key]: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                        <span style={{ fontSize: 12, fontWeight: 500 }}>{label}</span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        {/* Screen Cycling */}
                        <div style={panelStyle}>
                            <p style={sectionTitle}>Screen Cycling</p>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer' }}>
                                <input type="checkbox" checked={Boolean(formDisplay.screen_cycle_enabled)} onChange={e => setFormDisplay({ ...formDisplay, screen_cycle_enabled: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                <span style={{ fontSize: 13, fontWeight: 500 }}>Auto-Rotate Between Display Screens</span>
                            </label>
                            {formDisplay.screen_cycle_enabled && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <label style={{ fontSize: 12, color: '#9FB3C8' }}>Cycle Every</label>
                                    <input
                                        type="number" min="5" max="120" value={formDisplay.screen_cycle_interval}
                                        onChange={e => setFormDisplay({ ...formDisplay, screen_cycle_interval: parseInt(e.target.value, 10) || 15 })}
                                        style={{ ...inputStyle, width: 80 }}
                                    />
                                    <label style={{ fontSize: 12, color: '#9FB3C8' }}>Seconds</label>
                                </div>
                            )}
                        </div>

                        {/* Sound & Display Protection */}
                        <div style={panelStyle}>
                            <p style={sectionTitle}>Sound Alerts</p>
                            <div style={{ marginBottom: 12 }}>
                                <label style={labelStyle}>Sound Pack</label>
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <select
                                        value={formDisplay.sound_pack || 'classic'}
                                        onChange={e => setFormDisplay({ ...formDisplay, sound_pack: e.target.value })}
                                        style={{ ...inputStyle, cursor: 'pointer', flex: 1 }}
                                    >
                                        {SOUND_PACKS.map(sp => (
                                            <option key={sp.value} value={sp.value}>{sp.label} - {sp.desc}</option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const ok = playTestSound(formDisplay.sound_pack || 'classic');
                                            if (!ok) setToast({ type: 'error', text: 'Audio Playback Unavailable In This Browser.' });
                                        }}
                                        style={{ ...btnSecondary, whiteSpace: 'nowrap', color: '#F2F7FF', borderColor: '#2A4560' }}
                                    >
                                        <Volume2 size={15} /> Test Sound
                                    </button>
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
                                            setFormDisplay({ ...formDisplay, announcer_voice: nextVoice });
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
                                        <input type="checkbox" checked={Boolean(formDisplay[key])} onChange={e => setFormDisplay({ ...formDisplay, [key]: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                        {formDisplay[key] ? <Volume2 size={14} color="#F2F7FF" /> : <VolumeX size={14} color="#9FB3C8" />}
                                        {label}
                                    </label>
                                ))}
                            </div>

                            <p style={{ ...sectionTitle, marginTop: 16 }}>Display Protection</p>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                                <input type="checkbox" checked={Boolean(formDisplay.burn_in_prevention)} onChange={e => setFormDisplay({ ...formDisplay, burn_in_prevention: e.target.checked })} style={{ accentColor: '#1054AE' }} />
                                <MonitorPlay size={14} color={formDisplay.burn_in_prevention ? '#1054AE' : '#9FB3C8'} />
                                Burn-In Prevention (Subtle Pixel Shift For OLED/Plasma TVs)
                            </label>
                        </div>

                        {/* Chip Denominations */}
                        <div style={panelStyle} data-tour="cs-chips">
                            <p style={sectionTitle}>Chip Denominations</p>
                            <p style={{ fontSize: 12, color: '#9FB3C8', marginBottom: 10 }}>Configure Chip Values And Colors Shown On The Clock Display. Obsolete Chips Auto-Dim Based On Current Blinds.</p>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                {(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations).map((chip, idx) => (
                                    <div key={idx} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                                        <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, background: chip.color || '#445E77', boxShadow: 'inset 0 0 0 1px rgba(242, 247, 255, 0.28)' }} />
                                        <input
                                            type="number" value={chip.value}
                                            onChange={e => {
                                                const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                const val = parseInt(e.target.value, 10) || 0;
                                                updated[idx] = { ...updated[idx], value: val, label: val.toLocaleString() };
                                                setFormDisplay({ ...formDisplay, chip_denominations: updated });
                                            }}
                                            style={{ ...inputStyle, width: 100, padding: '6px 8px', fontSize: 13 }}
                                            placeholder="Value"
                                        />
                                        <span style={{ fontSize: 12, color: '#A9BDD1', flex: 1 }}>{chip.label}</span>
                                        <button
                                            onClick={() => {
                                                const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                updated.splice(idx, 1);
                                                setFormDisplay({ ...formDisplay, chip_denominations: updated });
                                            }}
                                            style={{ ...iconBtn, color: '#EF4444' }}
                                            title="Remove"
                                            aria-label="Remove Chip"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                        <div style={{ flexBasis: '100%' }}>
                                            <SdSwatchPicker
                                                label={`Chip ${chip.label || chip.value}`}
                                                value={chip.color}
                                                onChange={hex => {
                                                    const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                                    updated[idx] = { ...updated[idx], color: hex };
                                                    setFormDisplay({ ...formDisplay, chip_denominations: updated });
                                                }}
                                                size={22}
                                            />
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <button
                                onClick={() => {
                                    const updated = [...(formDisplay.chip_denominations || DEFAULT_DISPLAY_OPTIONS.chip_denominations)];
                                    const maxVal = updated.length > 0 ? Math.max(...updated.map(c => c.value)) : 0;
                                    const newVal = maxVal > 0 ? maxVal * 5 : 100;
                                    updated.push({ value: newVal, color: '#7F97B0', label: newVal.toLocaleString() });
                                    updated.sort((a, b) => a.value - b.value);
                                    setFormDisplay({ ...formDisplay, chip_denominations: updated });
                                }}
                                style={{ ...btnSecondary, marginTop: 8, fontSize: 12, padding: '6px 12px' }}
                            >
                                <Plus size={14} /> Add Chip
                            </button>
                        </div>

                        {/* Custom Branding */}
                        <div style={panelStyle}>
                            <p style={sectionTitle}>Custom Branding</p>
                            <p style={labelStyle}>Venue Logo</p>
                            <div style={{display:'flex',alignItems:'center',gap:12}}>
                                <VenueBrandMark logo={previewBrand.logo_url} fallbackLogo={previewBrand.custom_logo_url} name={previewBrand.name || staff?.venue_name || 'Club Commander'} className="h-10 w-10 object-contain" />
                                <span>{previewBrand.name || staff?.venue_name || 'Club Commander'}</span>
                            </div>
                            <p style={{fontSize:12,color:'#BDD0E2',marginTop:8}}>Your Venue Logo Is Shared Across Waiting Lists And Tournament Clocks.</p>
                            <label style={{ ...labelStyle, marginTop: 12 }}>Background Image URL</label>
                            <input type="text" value={formDisplay.background_image_url || ''} onChange={e => setFormDisplay({ ...formDisplay, background_image_url: e.target.value })} placeholder="https://your-venue.com/background.jpg" style={inputStyle} />
                        </div>

                        {editing !== 'new' && (
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                                <button
                                    onClick={() => handleDelete(editing)}
                                    style={{ ...btnSecondary, borderColor: 'rgba(239,68,68,0.4)', color: '#EF4444' }}
                                >
                                    <Trash2 size={14} /> Delete Preset
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <div style={{ maxWidth: 740, margin: '0 auto', padding: '20px 16px' }}>
                        <PageBar
                            title="Clock Presets"
                            summary="Named Themes For Tournament Clock Displays."
                            steps={LIST_STEPS}
                            style={{ marginBottom: 20 }}
                        >
                            <button onClick={() => startNew()} style={btnPrimary} data-tour="cs-new">
                                <Plus size={16} /> New Preset
                            </button>
                        </PageBar>

                        {loadError && <LoadError message={loadError} onRetry={() => fetchPresets()} />}

                        <section aria-label="Clock Preview" style={{ ...panelStyle, marginBottom: 16 }}>
                            <h2 style={{ margin: '0 0 10px', fontSize: 16 }}>Preview Tournament Clock</h2>
                            {previewEvents.length ? (
                                <div style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 10 }}>
                                    <label>Event
                                        <select style={{ ...inputStyle, display: 'block' }} value={previewTournamentId} onChange={e => setPreviewTournamentId(e.target.value)}>
                                            {previewEvents.map(event => <option key={event.id} value={event.id}>{event.name} ({event.status})</option>)}
                                        </select>
                                    </label>
                                    <label>Preview
                                        <select style={{ ...inputStyle, display: 'block' }} value={previewScene} onChange={e => setPreviewScene(e.target.value)}>
                                            <option value="level">Blind Level</option><option value="break">Scheduled Break</option>
                                        </select>
                                    </label>
                                    <button style={btnPrimary} onClick={() => openLiveClockPreview()}>Preview Clock</button>
                                </div>
                            ) : <p role="status">{previewEventError || 'A Scheduled Or Completed Event Is Needed To Preview Its Structure.'}</p>}
                        </section>

                        <div data-tour="cs-list">
                            {loading ? (
                                <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
                                    <Loader2 size={24} className="animate-spin" color="#F2F7FF" />
                                </div>
                            ) : !loadError && presets.length === 0 ? (
                                <div style={{ ...panelStyle, textAlign: 'center', padding: 40 }}>
                                    <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/training-goals-seal.webp`} width="80" height="80" className="rounded-full mx-auto mb-3" />
                                    <p style={{ color: '#9FB3C8', marginBottom: 4 }}>No Clock Presets Yet</p>
                                    <p style={{ color: '#7F97B0', fontSize: 12, marginBottom: 16 }}>Choose A Starting Theme Or Create A Custom Preset</p>
                                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                                        {STARTER_THEMES.map(st => (
                                            <SatinChip
                                                key={st.name}
                                                onClick={() => startNew(st)}
                                                style={{ minHeight: 44, padding: '8px 14px', fontSize: 12 }}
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
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                    {presets.map(preset => (
                                        <div key={preset.id} style={{ ...panelStyle, padding: 0, overflow: 'hidden', display: 'flex', alignItems: 'stretch' }}>
                                            <div style={{ width: 6, background: preset.theme?.accent || '#1054AE', flexShrink: 0 }} />
                                            <div style={{ flex: 1, padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                                                <div data-dark-surface="" style={{
                                                    width: 44, height: 44, borderRadius: 10, flexShrink: 0,
                                                    background: preset.theme?.background || '#0D192E',
                                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                    border: `2px solid ${preset.theme?.accent || '#1054AE'}50`
                                                }}>
                                                    <span style={{ fontSize: 16, fontWeight: 800, fontFamily: 'monospace', color: preset.theme?.text || '#fff' }}>12</span>
                                                </div>
                                                <div style={{ flex: 1, minWidth: 160 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                        <p style={{ fontSize: 15, fontWeight: 600, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{preset.name}</p>
                                                        {preset.is_default && (
                                                            <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', background: 'rgba(16, 84, 174,0.12)', padding: '2px 8px', borderRadius: 4, textTransform: 'uppercase' }}>Default</span>
                                                        )}
                                                    </div>
                                                    <p style={{ fontSize: 12, color: '#9FB3C8', margin: '2px 0 0' }}>
                                                        {[
                                                            preset.display_options?.show_icm && 'ICM',
                                                            preset.display_options?.show_payouts && 'Payouts',
                                                            preset.display_options?.show_schedule_preview && 'Schedule',
                                                            preset.display_options?.screen_cycle_enabled && 'Cycling',
                                                        ].filter(Boolean).join(' • ') || 'Standard Display'}
                                                    </p>
                                                </div>
                                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                    {!preset.is_default && (
                                                        <button
                                                            onClick={() => handleSetDefault(preset)}
                                                            disabled={settingDefaultId === preset.id}
                                                            title="Set As Default"
                                                            style={{ ...iconBtn, padding: '6px 10px', gap: 4, fontSize: 12, color: '#F2F7FF' }}
                                                        >
                                                            {settingDefaultId === preset.id ? <Loader2 size={14} className="animate-spin" /> : <Star size={14} />}
                                                            Set Default
                                                        </button>
                                                    )}
                                                    <button
                                                        onClick={() => openLiveClockPreview(preset.id)}
                                                        disabled={!previewTournamentId}
                                                        title="Preview Live TV Clock"
                                                        aria-label="Preview Live Clock"
                                                        style={{ ...iconBtn, color: '#F2F7FF' }}
                                                    >
                                                        <ExternalLink size={14} />
                                                    </button>
                                                    <button onClick={() => duplicatePreset(preset)} title="Duplicate Preset" aria-label="Duplicate Preset" style={iconBtn}>
                                                        <Copy size={14} />
                                                    </button>
                                                    <button onClick={() => startEdit(preset)} title="Edit Preset" aria-label="Edit Preset" style={iconBtn}>
                                                        <Palette size={14} />
                                                    </button>
                                                    <button onClick={() => handleDelete(preset)} title="Delete Preset" aria-label="Delete Preset" style={{ ...iconBtn, color: '#EF4444' }}>
                                                        <Trash2 size={14} />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}

                                    <div style={{ marginTop: 8 }} data-tour="cs-templates">
                                        <p style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>Quick Add From Template</p>
                                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                            {STARTER_THEMES.map(st => (
                                                <SatinChip
                                                    key={st.name}
                                                    onClick={() => startNew(st)}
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
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* TOAST (always mounted in both Editor & List views!) */}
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

// ── Inline Styles ──
const panelStyle = {
    background: '#0A1829', border: '1px solid #2A4560',
    borderRadius: 12, padding: 16, marginBottom: 12
};
const labelStyle = { fontSize: 12, fontWeight: 600, color: '#A9BDD1', marginBottom: 4, display: 'block' };
const sectionTitle = { fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10, marginTop: 0 };
const inputStyle = {
    width: '100%', padding: '10px 12px', borderRadius: 8, border: '2px solid #1E3A5F',
    background: '#0D192E', color: '#fff', fontSize: 14, fontFamily: 'var(--font-inter), sans-serif',
    outline: 'none', boxSizing: 'border-box'
};
const btnPrimary = {
    display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 8,
    border: 'none', background: '#1054AE', color: '#fff', fontSize: 13, fontWeight: 600,
    cursor: 'pointer', fontFamily: 'var(--font-inter), sans-serif'
};
const btnSecondary = {
    display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 8,
    border: '2px solid rgba(255,255,255,0.15)', background: 'transparent', color: '#A9BDD1',
    fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'var(--font-inter), sans-serif'
};
const iconBtn = {
    padding: 8, borderRadius: 6, border: '1px solid rgba(255,255,255,0.12)',
    background: '#0D192E', color: '#A9BDD1', cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center'
};
