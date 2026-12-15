import { useState, useMemo, useEffect, useRef } from 'react';
import {
  X, Plus, Trash2, Check, Sliders, Trophy, Layers, DollarSign, Shield, Calculator, Sparkles, AlertTriangle, Upload, Loader2, BookmarkPlus,
} from 'lucide-react';
import { SatinButton } from './shared/Satin';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../lib/commander/apiShape';
import {
  FREEROLL_QUALIFICATION_TYPES,
  FREEROLL_QUALIFICATION_PERIODS,
  FREEROLL_STATUSES,
  FUNDING_SOURCES,
  PRIZE_TYPES,
  GAME_VARIANTS,
  TOURNAMENT_FORMATS,
  POINTS_FORMULAS,
  STACK_MODES,
  PAYOUT_PRESETS,
  CHOP_POLICIES,
  NO_SHOW_POLICIES,
  DOUBLE_QUALIFIER_POLICIES,
  MULTI_FLIGHT_MODES,
  calculateTournamentPoints,
  calculateCashHoursPoints,
  computePayoutBreakdown,
  normalizeFreerollSettings,
} from '../../lib/commander/freerollTemplates';
import { computeTaxThresholdFlags } from '../../lib/commander/freerollOperations';

const EDITOR_SECTIONS = [
  { id: 'overview', label: 'Overview', icon: Sliders },
  { id: 'qualification', label: 'Qualification & Points', icon: Calculator },
  { id: 'stacks', label: 'Stacks & Bonuses', icon: Layers },
  { id: 'prizes', label: 'Prizes & Payouts', icon: DollarSign },
  { id: 'structure', label: 'Structure & Blinds', icon: Trophy },
  { id: 'rules', label: 'Check-In & Rules', icon: Shield },
  { id: 'enterprise', label: 'Enterprise & Promo', icon: Sparkles },
];

const RECURRING_CADENCES = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Bi-Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
];

const REPEAT_NO_SHOW_PENALTIES = [
  { value: 'standby_confirm', label: 'Require Standby Re-Confirmation' },
  { value: 'alternate_only', label: 'Seat As Alternate Only Next Event' },
  { value: 'skip_next_event', label: 'Skip Eligibility For Next Series Event' },
];

export default function FreerollEditorModal({
  mode = 'create',
  editingId = null,
  referenceFreerollId = null,
  form,
  setForm,
  venueTz,
  submitting,
  onSave,
  onClose,
  onSaveClubPreset = null,
  clubPresets = [],
  onApplyClubPreset = null,
}) {
  const [section, setSection] = useState('overview');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetFeedback, setPresetFeedback] = useState('');
  const settings = useMemo(() => normalizeFreerollSettings(form.settings), [form.settings]);
  const [sisterVenuesInput, setSisterVenuesInput] = useState(() =>
    Array.isArray(settings.sister_venues?.venue_ids) ? settings.sister_venues.venue_ids.join(', ') : ''
  );
  const [excludedTablesInput, setExcludedTablesInput] = useState(() =>
    Array.isArray(settings.table_eligibility?.excluded_table_numbers)
      ? settings.table_eligibility.excluded_table_numbers.join(', ')
      : ''
  );
  const [sameOperatorVenues, setSameOperatorVenues] = useState([]);
  const [sameVenueFlights, setSameVenueFlights] = useState([]);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoUploadStatus, setLogoUploadStatus] = useState('');
  const [logoUploadError, setLogoUploadError] = useState('');
  const logoInputRef = useRef(null);

  const opsLookupId = editingId || referenceFreerollId || null;

  useEffect(() => {
    if (!opsLookupId) {
      setSameOperatorVenues([]);
      setSameVenueFlights([]);
      return undefined;
    }
    const controller = new AbortController();
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/freerolls/${opsLookupId}/operations`, {
          signal: controller.signal,
        });
        const json = await readJson(res);
        if (controller.signal.aborted || apiFailed(res, json)) return;
        const d = apiData(json);
        const clubs = asArray(
          d.sister_venues_options || d.same_operator_venues || d.sister_venues || d.sister_clubs
        );
        setSameOperatorVenues(clubs);
        setSameVenueFlights(asArray(d.same_venue_flights));
      } catch {
        /* Graceful fallback to manual sister venue IDs input */
      }
    })();
    return () => controller.abort();
  }, [opsLookupId]);

  useEffect(() => {
    const nextSister = Array.isArray(settings.sister_venues?.venue_ids)
      ? settings.sister_venues.venue_ids.join(', ')
      : '';
    setSisterVenuesInput((prev) => {
      const parsedPrev = prev
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .join(', ');
      return parsedPrev === nextSister ? prev : nextSister;
    });
  }, [settings.sister_venues?.venue_ids]);

  useEffect(() => {
    const nextTables = Array.isArray(settings.table_eligibility?.excluded_table_numbers)
      ? settings.table_eligibility.excluded_table_numbers.join(', ')
      : '';
    setExcludedTablesInput((prev) => {
      const parsedPrev = prev
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .join(', ');
      return parsedPrev === nextTables ? prev : nextTables;
    });
  }, [settings.table_eligibility?.excluded_table_numbers]);

  const updateSettings = (patch) => {
    setForm((prev) => {
      const cur = normalizeFreerollSettings(prev.settings);
      const next = { ...cur };
      for (const [k, v] of Object.entries(patch)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && cur[k] && typeof cur[k] === 'object' && !Array.isArray(cur[k])) {
          next[k] = { ...cur[k], ...v };
        } else {
          next[k] = v;
        }
      }
      return { ...prev, settings: next };
    });
  };

  const toggleGameType = (code) => {
    setForm((prev) => {
      const list = Array.isArray(prev.qualification_game_types) ? [...prev.qualification_game_types] : ['nlhe'];
      if (code === 'all') return { ...prev, qualification_game_types: ['all'] };
      const filtered = list.filter((g) => g !== 'all');
      if (filtered.includes(code)) {
        const next = filtered.filter((g) => g !== code);
        return { ...prev, qualification_game_types: next.length ? next : ['nlhe'] };
      }
      return { ...prev, qualification_game_types: [...filtered, code] };
    });
  };

  const addTier = () => {
    const tiers = Array.isArray(settings.stack_config.tiers) ? [...settings.stack_config.tiers] : [];
    const nextMin = tiers.length ? Number(tiers[tiers.length - 1].min_value || 0) + 15 : 20;
    const nextChips = tiers.length ? Number(tiers[tiers.length - 1].chips || 10000) + 5000 : 15000;
    tiers.push({ label: `Tier ${tiers.length + 1}`, min_value: nextMin, chips: nextChips });
    updateSettings({ stack_config: { tiers } });
  };

  const updateTier = (idx, field, val) => {
    const tiers = [...(settings.stack_config.tiers || [])];
    tiers[idx] = { ...tiers[idx], [field]: field === 'label' ? val : Number(val) || 0 };
    updateSettings({ stack_config: { tiers } });
  };

  const removeTier = (idx) => {
    const tiers = (settings.stack_config.tiers || []).filter((_, i) => i !== idx);
    updateSettings({ stack_config: { tiers } });
  };

  const samplePointsPreview = useMemo(() => {
    const pc = settings.points_config;
    const firstPlace = calculateTournamentPoints({
      formula: pc.formula === 'fixed_finish' ? 'fixed_finish' : 'field_scaled_sqrt',
      fieldSize: 40,
      finishPlace: 1,
      knockouts: 3,
      buyInMultiplier: 1,
      onTime: true,
      itm: true,
      config: pc,
    });
    const fifthPlace = calculateTournamentPoints({
      formula: pc.formula === 'fixed_finish' ? 'fixed_finish' : 'field_scaled_sqrt',
      fieldSize: 40,
      finishPlace: 5,
      knockouts: 1,
      buyInMultiplier: 1,
      onTime: true,
      itm: true,
      config: pc,
    });
    const cashTenHrs = calculateCashHoursPoints({
      hours: 10,
      offPeakHours: 4,
      stakeTier: 'mid',
      offPeakMultiplier: settings.off_peak_multiplier || 1,
      config: pc,
    });
    return { firstPlace, fifthPlace, cashTenHrs };
  }, [settings.points_config, settings.off_peak_multiplier]);

  const payoutPreview = useMemo(
    () => computePayoutBreakdown(Number(form.prize_pool) || 0, settings.payout_config),
    [form.prize_pool, settings.payout_config]
  );

  const taxFlags = useMemo(
    () => computeTaxThresholdFlags(Number(form.prize_pool) || 0, settings.payout_config, settings.tax_reporting),
    [form.prize_pool, settings.payout_config, settings.tax_reporting]
  );

  const customSplits = useMemo(() => {
    const arr = settings.payout_config?.custom_splits;
    return Array.isArray(arr) && arr.length > 0 ? arr : [35, 25, 15, 10, 8, 7];
  }, [settings.payout_config?.custom_splits]);

  const customSplitSum = useMemo(
    () => Math.round(customSplits.reduce((acc, v) => acc + (Number(v) || 0), 0) * 10) / 10,
    [customSplits]
  );

  const updateCustomSplit = (idx, rawVal) => {
    const next = [...customSplits];
    const parsed = rawVal === '' ? 0 : Math.max(0, Math.min(100, Number(rawVal) || 0));
    next[idx] = parsed;
    updateSettings({ payout_config: { custom_splits: next } });
  };

  const addCustomSplit = () => {
    const remainder = Math.max(0, Math.round((100 - customSplitSum) * 10) / 10);
    updateSettings({ payout_config: { custom_splits: [...customSplits, remainder] } });
  };

  const removeCustomSplit = (idx) => {
    if (customSplits.length <= 1) return;
    updateSettings({ payout_config: { custom_splits: customSplits.filter((_, i) => i !== idx) } });
  };

  const toggleSisterVenueId = (venueId) => {
    const idNum = Number(venueId);
    if (!Number.isFinite(idNum) || idNum <= 0) return;
    const current = Array.isArray(settings.sister_venues?.venue_ids) ? settings.sister_venues.venue_ids : [];
    const next = current.includes(idNum)
      ? current.filter((v) => v !== idNum)
      : [...current, idNum];
    setSisterVenuesInput(next.join(', '));
    updateSettings({ sister_venues: { venue_ids: next } });
  };

  const handleSponsorLogoUpload = (event) => {
    const file = event?.target?.files?.[0];
    if (!file) return;
    setLogoUploadError('');
    setLogoUploadStatus('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setLogoUploadError('Please Select A PNG, JPG, Or WebP Logo Image.');
      return;
    }
    if (file.size > Math.floor(1.5 * 1024 * 1024)) {
      setLogoUploadError('Sponsor Logo Must Be 1.5MB Or Smaller.');
      return;
    }
    setLogoUploading(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl) {
          setLogoUploadError('Could Not Read Selected Image File.');
          return;
        }
        const res = await commanderFetch('/api/commander/freerolls/upload-logo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            data_url: dataUrl,
            filename: file.name,
          }),
        });
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          const msg =
            (typeof json?.error === 'string' && json.error) ||
            json?.error?.message ||
            'Sponsor Logo Upload Failed';
          setLogoUploadError(msg);
          return;
        }
        const d = apiData(json);
        const uploadedUrl = d.logo_url || d.url || d.public_url || json?.logo_url || json?.url || '';
        if (!uploadedUrl) {
          setLogoUploadError('Upload Completed Without Returning A Logo URL.');
          return;
        }
        updateSettings({ sponsor: { logo_url: uploadedUrl } });
        setLogoUploadStatus('Sponsor Logo Uploaded');
      } catch {
        setLogoUploadError('Network Error Uploading Sponsor Logo.');
      } finally {
        setLogoUploading(false);
        if (logoInputRef.current) logoInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      setLogoUploading(false);
      setLogoUploadError('Could Not Read Selected Image File.');
    };
    reader.readAsDataURL(file);
  };

  const handleSaveAsClubPreset = async () => {
    if (savingPreset) return;
    const presetName = (form.name || '').trim() || 'Custom Club Free Roll Preset';
    setSavingPreset(true);
    setPresetFeedback('');
    try {
      if (typeof onSaveClubPreset === 'function') {
        const ok = await onSaveClubPreset({ ...form, name: presetName });
        if (ok !== false) {
          setPresetFeedback(`Saved "${presetName}" As Club Preset`);
        }
        return;
      }
      const cleanSettings = normalizeFreerollSettings({ ...(form.settings || {}), linked_tournament_id: null });
      const res = await commanderFetch('/api/commander/freerolls/club-templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: presetName,
          template_name: presetName,
          badge: 'CLUB PRESET',
          tagline: form.description || 'Saved Club Free Roll Preset',
          description: form.description || '',
          qualification_type: form.qualification_type || 'cash_hours',
          qualification_period: form.qualification_period || 'weekly',
          qualification_threshold: Number(form.qualification_threshold) || 0,
          prize_pool: Number(form.prize_pool) || 0,
          max_qualifiers: form.max_qualifiers ? parseInt(form.max_qualifiers, 10) : null,
          settings: cleanSettings,
          defaults: {
            name: presetName,
            description: form.description || '',
            qualification_type: form.qualification_type || 'cash_hours',
            qualification_threshold: Number(form.qualification_threshold) || 0,
            qualification_period: form.qualification_period || 'weekly',
            qualification_game_types: Array.isArray(form.qualification_game_types)
              ? form.qualification_game_types
              : ['nlhe'],
            qualification_min_stakes: form.qualification_min_stakes || '',
            qualification_rules_text: form.qualification_rules_text || '',
            prize_pool: Number(form.prize_pool) || 0,
            prize_description: form.prize_description || '',
            max_qualifiers: form.max_qualifiers ? parseInt(form.max_qualifiers, 10) : null,
            is_public: Boolean(form.is_public),
            status: 'qualifying',
            settings: cleanSettings,
          },
        }),
      });
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        setPresetFeedback(`Saved "${presetName}" As Club Preset`);
      } else {
        setPresetFeedback(
          (typeof json?.error === 'string' && json.error) ||
            json?.error?.message ||
            'Could Not Save Club Preset'
        );
      }
    } catch {
      setPresetFeedback('Network Error Saving Club Preset');
    } finally {
      setSavingPreset(false);
    }
  };

  const selectedQualMeta =
    FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === form.qualification_type) || FREEROLL_QUALIFICATION_TYPES[0];
  const usesPoints = ['tournament_points', 'hybrid'].includes(form.qualification_type);
  const usesHours = ['cash_hours', 'hybrid'].includes(form.qualification_type);

  return (
    <div className="cmd-panel p-4 sm:p-5 space-y-4 border border-[#1054AE]/50" data-testid="freeroll-editor-panel">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">
            {mode === 'edit' ? 'Edit Free Roll Configuration' : 'Configure New Free Roll'}
          </h2>
          <p className="text-xs text-[#9FB3C8] mt-0.5">
            Every Qualification Rule, Points Formula, Chip Stack Tier, Payout Curve, And Floor Policy Is Fully Editable.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Editor"
          className="p-2 rounded-lg text-[#9FB3C8] hover:text-white hover:bg-[#132240]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Saved Club Presets Quick Picker */}
      {Array.isArray(clubPresets) && clubPresets.length > 0 && typeof onApplyClubPreset === 'function' && (
        <div
          data-testid="editor-club-presets-picker"
          className="p-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center gap-2"
        >
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8]">
            Load Club Preset:
          </span>
          {clubPresets.slice(0, 6).map((tpl) => (
            <SatinButton
              key={tpl.id || tpl.name}
              variant="secondary"
              size="sm"
              onClick={() => onApplyClubPreset(tpl)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold"
            >
              {tpl.name || tpl.template_name || 'Club Preset'}
            </SatinButton>
          ))}
        </div>
      )}

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-[#1E3A5F] pb-3" role="tablist" aria-label="Freeroll Configuration Sections">
        {EDITOR_SECTIONS.map((s) => {
          const Icon = s.icon;
          const active = section === s.id;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#2D53D3] text-white border border-[#5B84F3]'
                  : 'bg-[#0D192E] text-[#A9BDD1] border border-[#1E3A5F] hover:bg-[#132240] hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {s.label}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: OVERVIEW & SCHEDULE */}
      {section === 'overview' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Free Roll Name *</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Free Roll Name *"
                className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Event Status</label>
              <select
                aria-label="Event Status"
                value={form.status || 'qualifying'}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              >
                {FREEROLL_STATUSES.map((st) => (
                  <option key={st.value} value={st.value}>
                    {st.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Description</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Player-Facing Summary Shown On Lobby TVs, Calendars, And Check-In Screens..."
              rows={2}
              className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="freeroll-event-date" className="block text-xs font-semibold text-[#A9BDD1] mb-1">
                Event Date ({venueTz})
              </label>
              <input
                id="freeroll-event-date"
                type="datetime-local"
                aria-label={`Event Date (${venueTz})`}
                value={form.scheduled_date}
                onChange={(e) => setForm({ ...form, scheduled_date: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Guaranteed Prize Pool ($)</label>
              <input
                type="number"
                min="0"
                step="50"
                value={form.prize_pool}
                onChange={(e) => setForm({ ...form, prize_pool: e.target.value })}
                placeholder="e.g. 2500"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Max Qualifiers / Seat Cap</label>
              <input
                type="number"
                min="0"
                value={form.max_qualifiers}
                onChange={(e) => setForm({ ...form, max_qualifiers: e.target.value })}
                placeholder="e.g. 90 (Blank = Unlimited)"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Qualifying Window Start (Optional)</label>
              <input
                type="datetime-local"
                value={form.qualification_start || ''}
                onChange={(e) => setForm({ ...form, qualification_start: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Qualifying Window End (Optional)</label>
              <input
                type="datetime-local"
                value={form.qualification_end || ''}
                onChange={(e) => setForm({ ...form, qualification_end: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: QUALIFICATION & POINTS SYSTEM */}
      {section === 'qualification' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Qualification Method</label>
              <select
                aria-label="Qualification Method"
                value={form.qualification_type}
                onChange={(e) => setForm({ ...form, qualification_type: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              >
                {FREEROLL_QUALIFICATION_TYPES.map((q) => (
                  <option key={q.value} value={q.value}>
                    {q.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-[#9FB3C8] mt-1">{selectedQualMeta.description}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Qualifying Period</label>
              <select
                aria-label="Qualifying Period"
                value={form.qualification_period}
                onChange={(e) => setForm({ ...form, qualification_period: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
              >
                {FREEROLL_QUALIFICATION_PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {form.qualification_type !== 'open' && (
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">
                  {form.qualification_type === 'cash_hours'
                    ? 'Min Cash Hours'
                    : form.qualification_type === 'tournament_points'
                      ? 'Min Points Threshold'
                      : form.qualification_type === 'hybrid'
                        ? 'Min Cash Hours Target'
                        : form.qualification_type === 'high_hand'
                          ? 'Min Qualifying Hits'
                          : form.qualification_type === 'new_player'
                            ? 'Min Sessions Check-In'
                            : 'Qualification Threshold'}
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={form.qualification_threshold}
                  onChange={(e) => setForm({ ...form, qualification_threshold: e.target.value })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                />
              </div>
            )}

            {form.qualification_type === 'hybrid' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Min Points Target</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_threshold}
                    onChange={(e) => updateSettings({ points_threshold: Number(e.target.value) || 0 })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Hybrid Rule Logic</label>
                  <select
                    value={settings.hybrid_logic}
                    onChange={(e) => updateSettings({ hybrid_logic: e.target.value })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                  >
                    <option value="or">Hours OR Points (Either Qualifies)</option>
                    <option value="and">Hours AND Points (Both Required)</option>
                  </select>
                </div>
              </>
            )}

            {form.qualification_type === 'new_player' && (
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">New Member Window (Days)</label>
                <input
                  type="number"
                  min="1"
                  max="365"
                  value={settings.new_player_window_days}
                  onChange={(e) => updateSettings({ new_player_window_days: Number(e.target.value) || 30 })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Min Stakes / Eligible Tables</label>
              <input
                value={form.qualification_min_stakes}
                onChange={(e) => setForm({ ...form, qualification_min_stakes: e.target.value })}
                placeholder="e.g. $1/$2+ Or All Raked Cash"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>

            {usesHours && (
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Off-Peak Hour Multiplier (e.g. 1.5x)</label>
                <input
                  type="number"
                  min="1"
                  max="5"
                  step="0.25"
                  value={settings.off_peak_multiplier}
                  onChange={(e) => updateSettings({ off_peak_multiplier: Number(e.target.value) || 1 })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                />
              </div>
            )}
          </div>

          {usesHours && Number(settings.off_peak_multiplier) > 1 && (
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Off-Peak / Happy Hour Schedule</label>
              <input
                value={settings.off_peak_schedule || ''}
                onChange={(e) => updateSettings({ off_peak_schedule: e.target.value })}
                placeholder="e.g. Mon–Thu 10:00 AM – 4:00 PM & Late Night 1AM–6AM"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">Eligible Cash & Tournament Games</label>
            <div className="flex flex-wrap gap-1.5">
              {GAME_VARIANTS.map((gv) => {
                const selected = (form.qualification_game_types || ['nlhe']).includes(gv.value);
                return (
                  <button
                    key={gv.value}
                    type="button"
                    onClick={() => toggleGameType(gv.value)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                      selected
                        ? 'bg-[#2D53D3] text-white border-[#5B84F3]'
                        : 'bg-[#0D192E] text-[#A9BDD1] border-[#1E3A5F] hover:bg-[#132240]'
                    }`}
                  >
                    {gv.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* CASH-HOUR MATH & ANTI-STALLING CONTROLS */}
          <div
            data-testid="anti-stalling-controls"
            className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3"
          >
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                Cash-Hour Math & Anti-Stalling Controls
              </h3>
              <p className="text-[11px] text-[#9FB3C8]">
                Enforce Fair Active-Play Credit With Meal-Break Grace Limits, Excess Pause Deductions, And Table Tablet Cross-Checks.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">
                  Meal Break Grace (Minutes)
                </label>
                <input
                  type="number"
                  min="0"
                  max="180"
                  aria-label="Meal Break Grace Minutes"
                  value={settings.anti_stalling?.meal_break_grace_minutes ?? 30}
                  onChange={(e) =>
                    updateSettings({
                      anti_stalling: {
                        meal_break_grace_minutes: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer pt-2">
                <input
                  type="checkbox"
                  checked={Boolean(settings.anti_stalling?.deduct_excess_pause)}
                  onChange={(e) =>
                    updateSettings({ anti_stalling: { deduct_excess_pause: e.target.checked } })
                  }
                />
                Deduct Excess Pause Time
              </label>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer pt-2">
                <input
                  type="checkbox"
                  checked={Boolean(settings.anti_stalling?.ghost_clock_tablet_crosscheck)}
                  onChange={(e) =>
                    updateSettings({
                      anti_stalling: { ghost_clock_tablet_crosscheck: e.target.checked },
                    })
                  }
                />
                Ghost-Clock Tablet Cross-Check
              </label>
            </div>
          </div>

          {/* FULL POINTS SYSTEM DESIGNER */}
          {usesPoints && (
            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">Points System & Leaderboard Formula</h3>
                  <p className="text-xs text-[#9FB3C8]">
                    Configure How Players Earn Qualification Points From Daily Tournaments, Knockouts, And Live Cash Hours.
                  </p>
                </div>
                <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                  Live Calculator Active
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Scoring Formula</label>
                  <select
                    value={settings.points_config.formula}
                    onChange={(e) => updateSettings({ points_config: { formula: e.target.value } })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                  >
                    {POINTS_FORMULAS.map((pf) => (
                      <option key={pf.value} value={pf.value}>
                        {pf.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Top-N Leaderboard Cutoff (0 = All)</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.top_n_cutoff}
                    onChange={(e) => updateSettings({ top_n_cutoff: Number(e.target.value) || 0 })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm focus:border-[#2D53D3] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Attendance Pts</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_config.attendance_points}
                    onChange={(e) => updateSettings({ points_config: { attendance_points: Number(e.target.value) || 0 } })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">On-Time Bonus</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_config.on_time_bonus_points}
                    onChange={(e) => updateSettings({ points_config: { on_time_bonus_points: Number(e.target.value) || 0 } })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Final Table Bonus</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_config.final_table_bonus_points}
                    onChange={(e) => updateSettings({ points_config: { final_table_bonus_points: Number(e.target.value) || 0 } })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Pts Per Knockout</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_config.knockout_points}
                    onChange={(e) => updateSettings({ points_config: { knockout_points: Number(e.target.value) || 0 } })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Cash Pts / Hour</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.points_config.points_per_cash_hour}
                    onChange={(e) => updateSettings({ points_config: { points_per_cash_hour: Number(e.target.value) || 0 } })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">$1/$2 Stake Mult</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.25"
                    value={settings.points_config.stake_multipliers?.low ?? 1}
                    onChange={(e) =>
                      updateSettings({
                        points_config: {
                          stake_multipliers: { ...settings.points_config.stake_multipliers, low: Number(e.target.value) || 1 },
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">$2/$5 Stake Mult</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.25"
                    value={settings.points_config.stake_multipliers?.mid ?? 1.5}
                    onChange={(e) =>
                      updateSettings({
                        points_config: {
                          stake_multipliers: { ...settings.points_config.stake_multipliers, mid: Number(e.target.value) || 1.5 },
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">$5/$10+ Stake Mult</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.25"
                    value={settings.points_config.stake_multipliers?.high ?? 2}
                    onChange={(e) =>
                      updateSettings({
                        points_config: {
                          stake_multipliers: { ...settings.points_config.stake_multipliers, high: Number(e.target.value) || 2 },
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Entry Mode</label>
                  <select
                    value={settings.points_redemption_mode}
                    onChange={(e) => updateSettings({ points_redemption_mode: e.target.value })}
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                  >
                    <option value="automatic">Automatic Seat When Threshold Met (Keep Points)</option>
                    <option value="redeem_points">Redeem Points To Unlock Seat</option>
                  </select>
                </div>
                {settings.points_redemption_mode === 'redeem_points' && (
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Points Redeemed Per Seat</label>
                    <input
                      type="number"
                      min="0"
                      value={settings.points_redemption_cost}
                      onChange={(e) => updateSettings({ points_redemption_cost: Number(e.target.value) || 0 })}
                      className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-sm"
                    />
                  </div>
                )}
              </div>

              {/* Live Formula Preview */}
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#1E3A5F] text-center">
                <div className="bg-[#0D192E] rounded-lg p-2">
                  <p className="text-[11px] text-[#9FB3C8]">1st of 40 (3 KOs)</p>
                  <p className="text-sm font-bold text-[#F2F7FF]">{samplePointsPreview.firstPlace} Pts</p>
                </div>
                <div className="bg-[#0D192E] rounded-lg p-2">
                  <p className="text-[11px] text-[#9FB3C8]">5th of 40 (1 KO)</p>
                  <p className="text-sm font-bold text-[#F2F7FF]">{samplePointsPreview.fifthPlace} Pts</p>
                </div>
                <div className="bg-[#0D192E] rounded-lg p-2">
                  <p className="text-[11px] text-[#9FB3C8]">10 hrs @ $2/$5</p>
                  <p className="text-sm font-bold text-[#F2F7FF]">{samplePointsPreview.cashTenHrs} Pts</p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: STARTING STACKS & BONUS CHIPS */}
      {section === 'stacks' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Starting Stack Mode</label>
              <select
                value={settings.stack_config.mode}
                onChange={(e) => updateSettings({ stack_config: { mode: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {STACK_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Base Starting Stack (Chips)</label>
              <input
                type="number"
                min="1000"
                step="1000"
                value={settings.stack_config.base_chips}
                onChange={(e) => updateSettings({ stack_config: { base_chips: Number(e.target.value) || 10000 } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
          </div>

          {settings.stack_config.mode === 'per_unit' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
              <div>
                <label className="block text-xs text-[#9FB3C8] mb-1">Bonus Chips Per Extra Unit</label>
                <input
                  type="number"
                  min="0"
                  step="50"
                  value={settings.stack_config.unit_bonus_chips}
                  onChange={(e) => updateSettings({ stack_config: { unit_bonus_chips: Number(e.target.value) || 0 } })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#9FB3C8] mb-1">Unit Step (e.g. Every 1 Hr Or 10 Pts)</label>
                <input
                  type="number"
                  min="1"
                  value={settings.stack_config.unit_step}
                  onChange={(e) => updateSettings({ stack_config: { unit_step: Number(e.target.value) || 1 } })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#9FB3C8] mb-1">Max Starting Stack Cap</label>
                <input
                  type="number"
                  min="0"
                  step="1000"
                  value={settings.stack_config.max_chips_cap}
                  onChange={(e) => updateSettings({ stack_config: { max_chips_cap: Number(e.target.value) || 50000 } })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                />
              </div>
            </div>
          )}

          {settings.stack_config.mode === 'tiered' && (
            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white uppercase tracking-wide">Editable Stack Tiers</span>
                <button
                  type="button"
                  onClick={addTier}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40 hover:bg-[#1054AE]/40 flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Tier
                </button>
              </div>
              {(settings.stack_config.tiers || []).map((tier, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    value={tier.label || ''}
                    onChange={(e) => updateTier(idx, 'label', e.target.value)}
                    placeholder="Tier Label"
                    className="col-span-5 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                  <input
                    type="number"
                    value={tier.max_rank ? tier.max_rank : tier.min_value ?? 0}
                    onChange={(e) => updateTier(idx, tier.max_rank ? 'max_rank' : 'min_value', e.target.value)}
                    placeholder={tier.max_rank ? 'Max Rank' : 'Min Hrs/Pts'}
                    className="col-span-3 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                  <input
                    type="number"
                    step="500"
                    value={tier.chips ?? 10000}
                    onChange={(e) => updateTier(idx, 'chips', e.target.value)}
                    placeholder="Chips"
                    className="col-span-3 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => removeTier(idx)}
                    aria-label="Remove Tier"
                    className="col-span-1 p-1.5 text-[#9FB3C8] hover:text-[#EF4444]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {!(settings.stack_config.tiers || []).length && (
                <p className="text-xs text-[#9FB3C8]">No Tiers Defined Yet. Click Add Tier To Configure Graduated Starting Stacks.</p>
              )}
            </div>
          )}

          {/* Bonus Chips Modifiers */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.bonus_chips.early_bird_enabled)}
                  onChange={(e) => updateSettings({ bonus_chips: { early_bird_enabled: e.target.checked } })}
                />
                Early Bird Check-In Bonus
              </label>
              {settings.bonus_chips.early_bird_enabled && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    step="500"
                    value={settings.bonus_chips.early_bird_chips}
                    onChange={(e) => updateSettings({ bonus_chips: { early_bird_chips: Number(e.target.value) || 0 } })}
                    placeholder="Chips"
                    className="px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                  <input
                    type="number"
                    value={settings.bonus_chips.early_bird_minutes_before}
                    onChange={(e) => updateSettings({ bonus_chips: { early_bird_minutes_before: Number(e.target.value) || 15 } })}
                    placeholder="Mins Prior"
                    className="px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.bonus_chips.dealer_addon_enabled)}
                  onChange={(e) => updateSettings({ bonus_chips: { dealer_addon_enabled: e.target.checked } })}
                />
                Dealer Appreciation Add-On
              </label>
              {settings.bonus_chips.dealer_addon_enabled && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    value={settings.bonus_chips.dealer_addon_fee}
                    onChange={(e) => updateSettings({ bonus_chips: { dealer_addon_fee: Number(e.target.value) || 0 } })}
                    placeholder="Fee ($)"
                    className="px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                  <input
                    type="number"
                    step="500"
                    value={settings.bonus_chips.dealer_addon_chips}
                    onChange={(e) => updateSettings({ bonus_chips: { dealer_addon_chips: Number(e.target.value) || 0 } })}
                    placeholder="Chips"
                    className="px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.bonus_chips.vip_bonus_enabled)}
                  onChange={(e) => updateSettings({ bonus_chips: { vip_bonus_enabled: e.target.checked } })}
                />
                VIP / Annual Member Bonus
              </label>
              {settings.bonus_chips.vip_bonus_enabled && (
                <input
                  type="number"
                  step="500"
                  value={settings.bonus_chips.vip_bonus_chips}
                  onChange={(e) => updateSettings({ bonus_chips: { vip_bonus_chips: Number(e.target.value) || 0 } })}
                  placeholder="Bonus Chips"
                  className="w-full px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              )}
            </div>
          </div>

          {/* Phase 5: Bring-A-Friend Referral & Ironman Streak Bonus Chips */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div
              data-testid="referral-bonus-config"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] space-y-2.5"
            >
              <label className="flex items-center gap-2 text-xs font-bold text-[#FFFFFF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.referral_bonus?.enabled)}
                  onChange={(e) =>
                    updateSettings({ referral_bonus: { enabled: e.target.checked } })
                  }
                />
                Bring-A-Friend Referral Bonus Chips
              </label>
              <p className="text-[11px] text-[#BDD0E2]">
                Award Extra Starting Chips When A Referred Friend Logs Qualifying Cash Hours.
              </p>
              {settings.referral_bonus?.enabled && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Min Referee Hrs</label>
                    <input
                      type="number"
                      min="1"
                      step="0.5"
                      aria-label="Min Referee Hours"
                      value={settings.referral_bonus?.min_referee_hours ?? 4}
                      onChange={(e) =>
                        updateSettings({
                          referral_bonus: { min_referee_hours: Math.max(0, Number(e.target.value) || 0) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Chips / Referral</label>
                    <input
                      type="number"
                      min="0"
                      step="500"
                      aria-label="Bonus Chips Per Referral"
                      value={settings.referral_bonus?.bonus_chips_per_referral ?? 2500}
                      onChange={(e) =>
                        updateSettings({
                          referral_bonus: { bonus_chips_per_referral: Math.max(0, Number(e.target.value) || 0) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Max Bonus Cap</label>
                    <input
                      type="number"
                      min="0"
                      step="500"
                      aria-label="Max Referral Bonus Chips"
                      value={settings.referral_bonus?.max_bonus_chips ?? 10000}
                      onChange={(e) =>
                        updateSettings({
                          referral_bonus: { max_bonus_chips: Math.max(0, Number(e.target.value) || 0) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <div
              data-testid="ironman-streak-config"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] space-y-2.5"
            >
              <label className="flex items-center gap-2 text-xs font-bold text-[#FFFFFF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.ironman_streak?.enabled)}
                  onChange={(e) =>
                    updateSettings({ ironman_streak: { enabled: e.target.checked } })
                  }
                />
                Ironman Consecutive-Week Streak Bonus
              </label>
              <p className="text-[11px] text-[#BDD0E2]">
                Reward Consecutive-Week Qualifiers With Stackable Ironman Loyalty Bonus Chips.
              </p>
              {settings.ironman_streak?.enabled && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Min Weeks</label>
                    <input
                      type="number"
                      min="2"
                      max="52"
                      aria-label="Min Consecutive Weeks"
                      value={settings.ironman_streak?.min_consecutive_weeks ?? 3}
                      onChange={(e) =>
                        updateSettings({
                          ironman_streak: { min_consecutive_weeks: Math.max(2, Number(e.target.value) || 3) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Chips / Streak</label>
                    <input
                      type="number"
                      min="0"
                      step="500"
                      aria-label="Bonus Chips Per Streak"
                      value={settings.ironman_streak?.bonus_chips_per_streak ?? 1500}
                      onChange={(e) =>
                        updateSettings({
                          ironman_streak: { bonus_chips_per_streak: Math.max(0, Number(e.target.value) || 0) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Max Bonus Cap</label>
                    <input
                      type="number"
                      min="0"
                      step="500"
                      aria-label="Max Streak Bonus Chips"
                      value={settings.ironman_streak?.max_bonus_chips ?? 6000}
                      onChange={(e) =>
                        updateSettings({
                          ironman_streak: { max_bonus_chips: Math.max(0, Number(e.target.value) || 0) },
                        })
                      }
                      className="w-full px-2 py-1 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 4: PRIZE POOL & PAYOUTS */}
      {section === 'prizes' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Funding Source</label>
              <select
                value={settings.funding_source}
                onChange={(e) => updateSettings({ funding_source: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {FUNDING_SOURCES.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Prize Type</label>
              <select
                value={settings.prize_type}
                onChange={(e) => updateSettings({ prize_type: e.target.value })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {PRIZE_TYPES.map((pt) => (
                  <option key={pt.value} value={pt.value}>
                    {pt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Chop Policy</label>
              <select
                value={settings.payout_config.chop_policy}
                onChange={(e) => updateSettings({ payout_config: { chop_policy: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {CHOP_POLICIES.map((cp) => (
                  <option key={cp.value} value={cp.value}>
                    {cp.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Payout Curve Preset</label>
              <select
                value={settings.payout_config.preset}
                onChange={(e) => updateSettings({ payout_config: { preset: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {PAYOUT_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Prize Description</label>
              <input
                value={form.prize_description}
                onChange={(e) => setForm({ ...form, prize_description: e.target.value })}
                placeholder="e.g. $5,000 GTD Cash + 2 Main Event Seats"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
              />
            </div>
          </div>

          {settings.payout_config.preset === 'custom' && (
            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3" data-testid="custom-payout-editor">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-white uppercase tracking-wide">Custom Payout Percentage Table</h3>
                  <p className="text-[11px] text-[#9FB3C8]">
                    Edit Exact Percentages Per Finishing Place. Live Dollar Preview Updates Automatically.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${
                      Math.abs(customSplitSum - 100) > 0.01
                        ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                        : 'bg-[#1054AE]/20 border-[#1054AE]/40 text-[#F2F7FF]'
                    }`}
                  >
                    Total: {customSplitSum}%
                  </span>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={addCustomSplit}
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Place
                  </SatinButton>
                </div>
              </div>

              {Math.abs(customSplitSum - 100) > 0.01 && (
                <p className="text-xs text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg px-3 py-1.5">
                  Percentages Currently Total {customSplitSum}% (Target 100%). Dollar Preview Normalizes Until Balanced.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                {customSplits.map((pct, idx) => {
                  const previewRow = payoutPreview[idx];
                  return (
                    <div
                      key={idx}
                      className="flex items-center gap-2 p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]"
                    >
                      <span className="text-xs font-bold text-[#A9BDD1] w-7">#{idx + 1}</span>
                      <div className="relative flex-1">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.5"
                          aria-label={`Place ${idx + 1} Percentage`}
                          value={pct}
                          onChange={(e) => updateCustomSplit(idx, e.target.value)}
                          className="w-full pr-6 pl-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs focus:border-[#2D53D3] focus:outline-none"
                        />
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-[#9FB3C8]">%</span>
                      </div>
                      {Number(form.prize_pool) > 0 && previewRow && (
                        <span className="text-xs font-bold text-[#F2F7FF] min-w-[54px] text-right">
                          ${previewRow.amount.toLocaleString()}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={customSplits.length <= 1}
                        onClick={() => removeCustomSplit(idx)}
                        aria-label={`Remove Place ${idx + 1}`}
                        className="p-1 text-[#9FB3C8] hover:text-[#EF4444] disabled:opacity-30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {(taxFlags.has1099 || taxFlags.hasW2g) && Number(form.prize_pool) > 0 && (
            <div
              role="note"
              data-testid="tax-compliance-banner"
              className={`p-3 rounded-xl border flex items-start gap-2.5 text-xs ${
                taxFlags.hasW2g
                  ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#F2F7FF]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              <AlertTriangle
                className={`w-4 h-4 flex-shrink-0 mt-0.5 ${taxFlags.hasW2g ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}
              />
              <div className="space-y-0.5">
                <p className="font-bold text-white">
                  {taxFlags.hasW2g
                    ? 'IRS W-2G & 1099-MISC Compliance Advisory'
                    : 'IRS 1099-MISC Promotional Reporting Advisory'}
                </p>
                <p className="text-[#BDD0E2]">
                  {taxFlags.hasW2g
                    ? `${taxFlags.placesW2gCount} Projected Payout(s) Exceed The $5,000 W-2G Threshold And ${taxFlags.places1099Count} Exceed The $600 1099-MISC Threshold (Top Prize: $${taxFlags.maxSinglePayout.toLocaleString()}). Verify Government Photo ID And Collect W-9 / W-2G Forms Before Disbursing.`
                    : `${taxFlags.places1099Count} Projected Payout(s) Cross The $600 1099-MISC Promotional Threshold (Top Prize: $${taxFlags.maxSinglePayout.toLocaleString()}). Collect W-9 Documentation Before Disbursing Cash Or Vouchers.`}
                </p>
              </div>
            </div>
          )}

          {payoutPreview.length > 0 && Number(form.prize_pool) > 0 && (
            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
              <p className="text-xs font-bold text-[#A9BDD1] uppercase mb-2">
                Projected Payout Breakdown (${Number(form.prize_pool).toLocaleString()} GTD)
              </p>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {payoutPreview.map((row) => (
                  <div key={row.place} className="bg-[#0D192E] rounded-lg p-2 text-center border border-[#1E3A5F]/60">
                    <p className="text-[11px] text-[#9FB3C8]">#{row.place} ({row.percent}%)</p>
                    <p className="text-sm font-bold text-white">${row.amount.toLocaleString()}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Progressive Prize Pool & Promo Drop Fund */}
          <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3" data-testid="progressive-pool-config">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                  Progressive Prize Pool & Promo Drop Fund
                </h3>
                <p className="text-[11px] text-[#9FB3C8]">
                  Automatically Accrue Bonus Prize Pool Dollars From Logged Cash Hours Above The Base Guarantee.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.progressive_pool?.enabled)}
                  onChange={(e) => updateSettings({ progressive_pool: { enabled: e.target.checked } })}
                />
                Enable Progressive Pool
              </label>
            </div>
            {settings.progressive_pool?.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Accrual Rate ($ Per Cash Hour)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={settings.progressive_pool.rate_per_hour}
                    onChange={(e) =>
                      updateSettings({ progressive_pool: { rate_per_hour: Number(e.target.value) || 0 } })
                    }
                    placeholder="e.g. 2.00"
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs placeholder-[#8FA6BE]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Progressive Cap ($ / 0 = Unlimited)</label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    value={settings.progressive_pool.cap}
                    onChange={(e) =>
                      updateSettings({ progressive_pool: { cap: Number(e.target.value) || 0 } })
                    }
                    placeholder="e.g. 5000"
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs placeholder-[#8FA6BE]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Promo Fund Pool Key</label>
                  <input
                    type="text"
                    value={settings.progressive_pool.promo_fund_pool_key || ''}
                    onChange={(e) =>
                      updateSettings({ progressive_pool: { promo_fund_pool_key: e.target.value } })
                    }
                    placeholder="e.g. weekly_freeroll_drop"
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs placeholder-[#8FA6BE]"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 5: STRUCTURE & BLINDS */}
      {section === 'structure' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Game Variant</label>
              <select
                value={settings.tournament_config.game_variant}
                onChange={(e) => updateSettings({ tournament_config: { game_variant: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {GAME_VARIANTS.filter((g) => g.value !== 'all').map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Format</label>
              <select
                value={settings.tournament_config.format}
                onChange={(e) => updateSettings({ tournament_config: { format: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {TOURNAMENT_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Blind Level (Mins)</label>
              <input
                type="number"
                min="5"
                max="60"
                value={settings.tournament_config.blind_level_minutes}
                onChange={(e) => updateSettings({ tournament_config: { blind_level_minutes: Number(e.target.value) || 15 } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Starting Blinds</label>
              <input
                value={settings.tournament_config.starting_blinds}
                onChange={(e) => updateSettings({ tournament_config: { starting_blinds: e.target.value } })}
                placeholder="100/200"
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.tournament_config.big_blind_ante)}
                onChange={(e) => updateSettings({ tournament_config: { big_blind_ante: e.target.checked } })}
              />
              Big Blind Ante (BBA)
            </label>
            <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.tournament_config.rebuy_allowed)}
                onChange={(e) => updateSettings({ tournament_config: { rebuy_allowed: e.target.checked } })}
              />
              Optional Rebuys Permitted
            </label>
            <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.tournament_config.addon_allowed)}
                onChange={(e) => updateSettings({ tournament_config: { addon_allowed: e.target.checked } })}
              />
              Break Add-On Permitted
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">KO Bounty Amount ($)</label>
              <input
                type="number"
                min="0"
                value={settings.tournament_config.bounty_amount}
                onChange={(e) => updateSettings({ tournament_config: { bounty_amount: Number(e.target.value) || 0 } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
            {settings.tournament_config.rebuy_allowed && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Rebuy Cost ($)</label>
                  <input
                    type="number"
                    min="0"
                    value={settings.tournament_config.rebuy_cost}
                    onChange={(e) => updateSettings({ tournament_config: { rebuy_cost: Number(e.target.value) || 0 } })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Rebuy Chips</label>
                  <input
                    type="number"
                    step="500"
                    value={settings.tournament_config.rebuy_chips}
                    onChange={(e) => updateSettings({ tournament_config: { rebuy_chips: Number(e.target.value) || 0 } })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* SECTION 6: CHECK-IN, ALTERNATES & HOUSE RULES */}
      {section === 'rules' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Check-In Opens (Min Prior)</label>
              <input
                type="number"
                min="0"
                value={settings.registration_rules.checkin_opens_minutes}
                onChange={(e) => updateSettings({ registration_rules: { checkin_opens_minutes: Number(e.target.value) || 60 } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Check-In Closes (Min Prior)</label>
              <input
                type="number"
                min="0"
                value={settings.registration_rules.checkin_closes_minutes}
                onChange={(e) => updateSettings({ registration_rules: { checkin_closes_minutes: Number(e.target.value) || 0 } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Late Reg Levels (0 = None)</label>
              <input
                type="number"
                min="0"
                value={settings.registration_rules.late_reg_levels}
                onChange={(e) => {
                  const lvl = Number(e.target.value) || 0;
                  updateSettings({ registration_rules: { late_reg_levels: lvl, late_reg_allowed: lvl > 0 } });
                }}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Alternate Cutoff Level</label>
              <input
                type="number"
                min="0"
                value={settings.registration_rules.alternate_cutoff_level}
                onChange={(e) => {
                  const lvl = Number(e.target.value) || 0;
                  updateSettings({ registration_rules: { alternate_cutoff_level: lvl, alternates_allowed: lvl > 0 } });
                }}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">No-Show / Unclaimed Stack Policy</label>
              <select
                value={settings.registration_rules.no_show_policy}
                onChange={(e) => updateSettings({ registration_rules: { no_show_policy: e.target.value } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                {NO_SHOW_POLICIES.map((np) => (
                  <option key={np.value} value={np.value}>
                    {np.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Minimum Legal Age</label>
              <select
                value={settings.registration_rules.min_age}
                onChange={(e) => updateSettings({ registration_rules: { min_age: Number(e.target.value) } })}
                className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
              >
                <option value={21}>21+ (Standard Casino)</option>
                <option value={18}>18+ (Cardroom / Club)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {[
              ['require_players_card', 'Players Card Required'],
              ['require_photo_id', 'Gov Photo ID Required'],
              ['non_transferable', 'Seats Non-Transferable'],
              ['must_be_present', 'Must Be Present To Win'],
              ['anti_stalling_rule', 'Active Play / Anti-Stalling Rule'],
            ].map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.registration_rules[key])}
                  onChange={(e) => updateSettings({ registration_rules: { [key]: e.target.checked } })}
                />
                {label}
              </label>
            ))}
          </div>

          {/* Repeat No-Show Policy & Manager PIN Override Gate */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5" data-testid="repeat-no-show-config">
              <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.no_show_policy?.enabled)}
                  onChange={(e) => updateSettings({ no_show_policy: { enabled: e.target.checked } })}
                />
                Repeat No-Show Policy
              </label>
              {settings.no_show_policy?.enabled && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Max Consecutive No-Shows</label>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={settings.no_show_policy.max_consecutive_no_shows}
                      onChange={(e) =>
                        updateSettings({
                          no_show_policy: { max_consecutive_no_shows: Math.max(1, Number(e.target.value) || 2) },
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Repeat Penalty</label>
                    <select
                      aria-label="Repeat No-Show Penalty"
                      value={settings.no_show_policy.penalty || 'standby_confirm'}
                      onChange={(e) => updateSettings({ no_show_policy: { penalty: e.target.value } })}
                      className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    >
                      {REPEAT_NO_SHOW_PENALTIES.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5" data-testid="manager-pin-gate-config">
              <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.security_controls?.require_manager_pin_for_overrides)}
                  onChange={(e) =>
                    updateSettings({ security_controls: { require_manager_pin_for_overrides: e.target.checked } })
                  }
                />
                Manager PIN Override Gate
              </label>
              <p className="text-[11px] text-[#9FB3C8]">
                Require Manager PIN Verification Before Manual Roster Additions Or Large Bonus Chip Overrides.
              </p>
              {settings.security_controls?.require_manager_pin_for_overrides && (
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">PIN Chip Override Threshold</label>
                  <input
                    type="number"
                    min="0"
                    step="500"
                    value={settings.security_controls.pin_chip_threshold}
                    onChange={(e) =>
                      updateSettings({
                        security_controls: { pin_chip_threshold: Math.max(0, Number(e.target.value) || 0) },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Podium Hardware & Auto-Seating Controls */}
          <div
            data-testid="podium-hardware-controls"
            className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5"
          >
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                Podium Hardware & Express Auto-Seating Controls
              </h3>
              <p className="text-[11px] text-[#9FB3C8]">
                Assign Balanced Table Seats Automatically On Card Scan And Queue Silent Star CloudPRNT Thermal Vouchers.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.podium?.auto_seat_on_checkin)}
                  onChange={(e) =>
                    updateSettings({ podium: { auto_seat_on_checkin: e.target.checked } })
                  }
                />
                Auto-Seat Qualifier On Check-In
              </label>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.podium?.silent_cloudprnt)}
                  onChange={(e) =>
                    updateSettings({ podium: { silent_cloudprnt: e.target.checked } })
                  }
                />
                Silent Star CloudPRNT Slip
              </label>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">
                  Podium Max Seats Per Table
                </label>
                <input
                  type="number"
                  min="6"
                  max="10"
                  aria-label="Podium Max Seats Per Table"
                  value={settings.podium?.max_seats_per_table ?? 9}
                  onChange={(e) =>
                    updateSettings({
                      podium: {
                        max_seats_per_table: Math.max(6, Math.min(10, Number(e.target.value) || 9)),
                      },
                    })
                  }
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              </div>
            </div>
          </div>

          {/* Phase 5: Alternate Call-Up Countdown Controls */}
          <div
            data-testid="alternate-callup-config"
            className="p-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-[#FFFFFF] uppercase tracking-wide">
                  Alternate Call-Up Countdown
                </h3>
                <p className="text-[11px] text-[#BDD0E2]">
                  Page Next Alternate With Live Claim Timer And Automatic SMS Or Push Seat Alerts.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.alternate_callup?.enabled)}
                  onChange={(e) =>
                    updateSettings({ alternate_callup: { enabled: e.target.checked } })
                  }
                />
                Enable Call-Up Countdown
              </label>
            </div>
            {settings.alternate_callup?.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block text-[11px] text-[#BDD0E2] mb-1">
                    Claim Countdown (Minutes)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="30"
                    aria-label="Alternate Claim Countdown Minutes"
                    value={settings.alternate_callup?.claim_countdown_minutes ?? 5}
                    onChange={(e) =>
                      updateSettings({
                        alternate_callup: {
                          claim_countdown_minutes: Math.max(1, Math.min(30, Number(e.target.value) || 5)),
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer pt-3">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.alternate_callup?.auto_page_sms_push)}
                    onChange={(e) =>
                      updateSettings({
                        alternate_callup: { auto_page_sms_push: e.target.checked },
                      })
                    }
                  />
                  Auto-Page Alternate Via SMS &amp; Push
                </label>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Official House & Qualification Rules</label>
            <textarea
              value={form.qualification_rules_text}
              onChange={(e) => setForm({ ...form, qualification_rules_text: e.target.value })}
              rows={4}
              placeholder="Published Rules Displayed To Players And Staff At Check-In..."
              className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
            />
          </div>
        </div>
      )}

      {/* SECTION 7: ENTERPRISE & PROMO */}
      {section === 'enterprise' && (
        <div className="space-y-4">
          {/* Sponsor Branding */}
          <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">Sponsor Branding & Contribution</h3>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.sponsor.enabled)}
                  onChange={(e) => updateSettings({ sponsor: { enabled: e.target.checked } })}
                />
                Enable Sponsor Branding
              </label>
            </div>
            {settings.sponsor.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Sponsor Name</label>
                  <input
                    value={settings.sponsor.name || ''}
                    onChange={(e) => updateSettings({ sponsor: { name: e.target.value } })}
                    placeholder="Sponsor Brand Or Partner Name"
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Sponsor Contribution ($)</label>
                  <input
                    type="number"
                    min="0"
                    step="50"
                    value={settings.sponsor.contribution_amount}
                    onChange={(e) => updateSettings({ sponsor: { contribution_amount: Number(e.target.value) || 0 } })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Sponsor Logo URL</label>
                  <div className="flex items-center gap-2">
                    <input
                      value={settings.sponsor.logo_url || ''}
                      onChange={(e) => updateSettings({ sponsor: { logo_url: e.target.value } })}
                      placeholder="https://example.com/sponsor-logo.png"
                      className="flex-1 min-w-0 px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                    />
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="Upload Sponsor Logo Image"
                      onChange={handleSponsorLogoUpload}
                      className="hidden"
                    />
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={logoUploading}
                      onClick={() => logoInputRef.current?.click()}
                      className="px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1 flex-shrink-0"
                    >
                      {logoUploading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      {logoUploading ? 'Uploading...' : 'Upload Logo'}
                    </SatinButton>
                  </div>
                  {logoUploadError && (
                    <p className="text-[11px] text-[#EF4444] mt-1">{logoUploadError}</p>
                  )}
                  {logoUploadStatus && (
                    <p className="text-[11px] text-[#F2F7FF] mt-1">{logoUploadStatus}</p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Sponsor Tagline</label>
                  <input
                    value={settings.sponsor.tagline || ''}
                    onChange={(e) => updateSettings({ sponsor: { tagline: e.target.value } })}
                    placeholder="Presented By Partner Name"
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Double-Qualifier & Deferral Policy */}
          <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
            <h3 className="text-xs font-bold text-white uppercase tracking-wide">Double-Qualifier & Deferral Policy</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Extra Qualification Handling</label>
                <select
                  aria-label="Double-Qualifier Policy"
                  value={settings.double_qualifier_policy}
                  onChange={(e) => updateSettings({ double_qualifier_policy: e.target.value })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                >
                  {DOUBLE_QUALIFIER_POLICIES.map((pol) => (
                    <option key={pol.value} value={pol.value}>
                      {pol.label}
                    </option>
                  ))}
                </select>
              </div>
              {settings.double_qualifier_policy === 'club_voucher' ? (
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Voucher Value ($)</label>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    value={settings.double_qualifier_voucher_value}
                    onChange={(e) => updateSettings({ double_qualifier_voucher_value: Number(e.target.value) || 0 })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Bonus Chips Per Extra Seat</label>
                  <input
                    type="number"
                    min="0"
                    step="500"
                    value={settings.double_qualifier_bonus_chips}
                    onChange={(e) => updateSettings({ double_qualifier_bonus_chips: Number(e.target.value) || 0 })}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Consolation Drawing & Excess Hour Rollover */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.consolation_drawing.enabled)}
                  onChange={(e) => updateSettings({ consolation_drawing: { enabled: e.target.checked } })}
                />
                Consolation Second-Chance Drawing
              </label>
              {settings.consolation_drawing.enabled && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Hrs / Ticket</label>
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={settings.consolation_drawing.hours_per_ticket}
                      onChange={(e) =>
                        updateSettings({ consolation_drawing: { hours_per_ticket: Number(e.target.value) || 2 } })
                      }
                      className="w-full px-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Max Tickets</label>
                    <input
                      type="number"
                      min="1"
                      value={settings.consolation_drawing.max_tickets}
                      onChange={(e) =>
                        updateSettings({ consolation_drawing: { max_tickets: Number(e.target.value) || 10 } })
                      }
                      className="w-full px-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Seats Awarded</label>
                    <input
                      type="number"
                      min="1"
                      value={settings.consolation_drawing.seats_awarded}
                      onChange={(e) =>
                        updateSettings({ consolation_drawing: { seats_awarded: Number(e.target.value) || 1 } })
                      }
                      className="w-full px-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.hour_rollover.enabled)}
                  onChange={(e) => updateSettings({ hour_rollover: { enabled: e.target.checked } })}
                />
                Excess Hour Rollover To Next Event
              </label>
              {settings.hour_rollover.enabled && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Rollover Percent (%)</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={settings.hour_rollover.percent}
                      onChange={(e) => updateSettings({ hour_rollover: { percent: Number(e.target.value) || 0 } })}
                      className="w-full px-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Max Hours Cap</label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={settings.hour_rollover.max_hours_cap}
                      onChange={(e) =>
                        updateSettings({ hour_rollover: { max_hours_cap: Number(e.target.value) || 0 } })
                      }
                      className="w-full px-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Multi-Flight & Sister-Club Pooling */}
          <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
            <h3 className="text-xs font-bold text-white uppercase tracking-wide">Multi-Flight & Sister-Club Pooling</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Flight Structure</label>
                <select
                  aria-label="Multi-Flight Mode"
                  value={settings.multi_flight.mode}
                  onChange={(e) => updateSettings({ multi_flight: { mode: e.target.value } })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                >
                  {MULTI_FLIGHT_MODES.map((mf) => (
                    <option key={mf.value} value={mf.value}>
                      {mf.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Flights Count</label>
                <input
                  type="number"
                  min="1"
                  max="12"
                  value={settings.multi_flight.flights_count}
                  onChange={(e) => updateSettings({ multi_flight: { flights_count: Number(e.target.value) || 1 } })}
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#A9BDD1] mb-1">Multi-Bag Bonus ($)</label>
                <input
                  type="number"
                  min="0"
                  step="50"
                  value={settings.multi_flight.multi_bag_bonus_amount}
                  onChange={(e) =>
                    updateSettings({ multi_flight: { multi_bag_bonus_amount: Number(e.target.value) || 0 } })
                  }
                  className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-[#1E3A5F] space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.sister_venues.enabled)}
                  onChange={(e) => updateSettings({ sister_venues: { enabled: e.target.checked } })}
                />
                Pool Qualifying Hours & Points Across Sister Venues
              </label>
              {settings.sister_venues.enabled && (
                <div className="space-y-2.5">
                  {sameOperatorVenues.length > 0 && (
                    <div className="space-y-1.5" data-testid="sister-clubs-picker">
                      <p className="text-[11px] font-semibold text-[#A9BDD1]">
                        Verified Same-Operator Sister Clubs ({sameOperatorVenues.length})
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {sameOperatorVenues.map((club) => {
                          const cid = Number(club.id);
                          const checked = Array.isArray(settings.sister_venues?.venue_ids)
                            && settings.sister_venues.venue_ids.includes(cid);
                          return (
                            <label
                              key={club.id}
                              className={`p-2 rounded-lg border flex items-center gap-2 text-xs cursor-pointer ${
                                checked
                                  ? 'bg-[#1054AE]/20 border-[#2D53D3] text-white'
                                  : 'bg-[#132240] border-[#1E3A5F] text-[#BDD0E2]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSisterVenueId(cid)}
                              />
                              <span className="truncate font-semibold">{club.name || `Venue #${club.id}`}</span>
                              {club.city ? (
                                <span className="text-[10px] text-[#9FB3C8] ml-auto truncate">
                                  {club.city}{club.state ? `, ${club.state}` : ''}
                                </span>
                              ) : null}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">
                      {sameOperatorVenues.length > 0
                        ? 'Selected / Fallback Sister Venue IDs (Comma-Separated)'
                        : 'Sister Venue IDs (Comma-Separated)'}
                    </label>
                    <input
                      value={sisterVenuesInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setSisterVenuesInput(raw);
                        const ids = raw
                          .split(',')
                          .map((s) => parseInt(s.trim(), 10))
                          .filter((n) => Number.isFinite(n) && n > 0);
                        updateSettings({ sister_venues: { venue_ids: ids } });
                      }}
                      placeholder="e.g. 101, 102, 108"
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                    />
                  </div>
                </div>
              )}
              {sameVenueFlights.length > 0 && settings.multi_flight.mode !== 'single_day' && (
                <p className="text-[11px] text-[#9FB3C8]">
                  {sameVenueFlights.length} Other Venue {sameVenueFlights.length === 1 ? 'Flight' : 'Flights'} Ready To Merge From Operations Deck.
                </p>
              )}
            </div>
          </div>

          {/* Boss / Staff Bounty & Table Eligibility */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.boss_bounty.enabled)}
                  onChange={(e) => updateSettings({ boss_bounty: { enabled: e.target.checked } })}
                />
                Boss / Staff Bounty & Mystery Envelopes
              </label>
              {settings.boss_bounty.enabled && (
                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] text-[#9FB3C8] mb-1">Bounty Target Names</label>
                    <input
                      value={settings.boss_bounty.target_names || ''}
                      onChange={(e) => updateSettings({ boss_bounty: { target_names: e.target.value } })}
                      placeholder="Room Owner, Floor Manager, Pro Guest"
                      className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs placeholder-[#8FA6BE]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2 items-center">
                    <div>
                      <label className="block text-[11px] text-[#9FB3C8] mb-1">Bounty Amount ($)</label>
                      <input
                        type="number"
                        min="0"
                        step="25"
                        value={settings.boss_bounty.bounty_amount}
                        onChange={(e) =>
                          updateSettings({ boss_bounty: { bounty_amount: Number(e.target.value) || 0 } })
                        }
                        className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer pt-4">
                      <input
                        type="checkbox"
                        checked={Boolean(settings.boss_bounty.mystery_envelopes)}
                        onChange={(e) => updateSettings({ boss_bounty: { mystery_envelopes: e.target.checked } })}
                      />
                      Mystery Envelopes
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">Table Eligibility Controls</h3>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.table_eligibility.exclude_private_games)}
                  onChange={(e) => updateSettings({ table_eligibility: { exclude_private_games: e.target.checked } })}
                />
                Exclude Private / Unraked Games
              </label>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.table_eligibility.require_promo_drop)}
                  onChange={(e) => updateSettings({ table_eligibility: { require_promo_drop: e.target.checked } })}
                />
                Require Active Promo Drop On Table
              </label>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Excluded Table Numbers (Comma-Separated)</label>
                <input
                  value={excludedTablesInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setExcludedTablesInput(raw);
                    const nums = raw
                      .split(',')
                      .map((s) => parseInt(s.trim(), 10))
                      .filter((n) => Number.isFinite(n) && n > 0);
                    updateSettings({ table_eligibility: { excluded_table_numbers: nums } });
                  }}
                  placeholder="e.g. 12, 14, 15"
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs placeholder-[#8FA6BE]"
                />
              </div>
            </div>
          </div>

          {/* Distribution, Recurring & RSVP */}
          <div
            data-testid="recurring-series-controls"
            className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3"
          >
            <h3 className="text-xs font-bold text-white uppercase tracking-wide">Distribution, Recurring & RSVP</h3>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.is_public)}
                  onChange={(e) => setForm({ ...form, is_public: e.target.checked })}
                />
                Auto-Publish To Public Freerolls & TVs
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="recurring-auto-rollover-checkbox"
                  checked={Boolean(settings.recurring.auto_rollover)}
                  onChange={(e) => updateSettings({ recurring: { auto_rollover: e.target.checked } })}
                />
                Recurring Auto-Rollover Series
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.recurring?.carry_progressive_pool)}
                  onChange={(e) =>
                    updateSettings({ recurring: { carry_progressive_pool: e.target.checked } })
                  }
                />
                Carry Progressive Pool On Rollover
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.rsvp.enabled)}
                  onChange={(e) => updateSettings({ rsvp: { enabled: e.target.checked } })}
                />
                Enable 24-Hr Player RSVP
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Recurring Cadence</label>
                <select
                  aria-label="Recurring Cadence"
                  value={settings.recurring.cadence || 'weekly'}
                  onChange={(e) => updateSettings({ recurring: { cadence: e.target.value } })}
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                >
                  {RECURRING_CADENCES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">RSVP Hours Before</label>
                <input
                  type="number"
                  min="1"
                  max="168"
                  value={settings.rsvp.send_hours_before}
                  onChange={(e) => updateSettings({ rsvp: { send_hours_before: Number(e.target.value) || 24 } })}
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Seats Per Table</label>
                <input
                  type="number"
                  min="6"
                  max="10"
                  value={settings.rsvp.seats_per_table}
                  onChange={(e) => updateSettings({ rsvp: { seats_per_table: Number(e.target.value) || 9 } })}
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Bubble Nudge Hours</label>
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={settings.rsvp.bubble_nudge_hours}
                  onChange={(e) => updateSettings({ rsvp: { bubble_nudge_hours: Number(e.target.value) || 3 } })}
                  className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                />
              </div>
            </div>
          </div>

          {/* Multi-Channel Messaging & Room TV Wallboard Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div
              data-testid="messaging-controls"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5"
            >
              <div>
                <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                  Multi-Channel Messaging Controls
                </h3>
                <p className="text-[11px] text-[#9FB3C8]">
                  Configure SMS, Email, And Dual 1-Tap Confirm Or Decline RSVP Links For Outreach Blasts.
                </p>
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.messaging?.sms_enabled)}
                    onChange={(e) => updateSettings({ messaging: { sms_enabled: e.target.checked } })}
                  />
                  SMS Alerts Enabled
                </label>
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.messaging?.email_enabled)}
                    onChange={(e) => updateSettings({ messaging: { email_enabled: e.target.checked } })}
                  />
                  Email Alerts Enabled
                </label>
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.messaging?.dual_rsvp_links)}
                    onChange={(e) => updateSettings({ messaging: { dual_rsvp_links: e.target.checked } })}
                  />
                  Dual 1-Tap Confirm & Decline RSVP Links
                </label>
              </div>
            </div>

            <div
              data-testid="tv-wallboard-controls"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5"
            >
              <div>
                <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                  Room TV Wallboard Controls
                </h3>
                <p className="text-[11px] text-[#9FB3C8]">
                  Configure 40-Foot Auto-Pagination Cadence, Rows Per Screen, And OLED Pixel-Shift Burn-In Guard.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.tv_display?.auto_paginate)}
                    onChange={(e) => updateSettings({ tv_display: { auto_paginate: e.target.checked } })}
                  />
                  40-Foot Auto-Paginate
                </label>
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.tv_display?.pixel_shift_burn_in_guard)}
                    onChange={(e) =>
                      updateSettings({ tv_display: { pixel_shift_burn_in_guard: e.target.checked } })
                    }
                  />
                  OLED Burn-In Guard
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Seconds Per Page</label>
                  <input
                    type="number"
                    min="5"
                    max="120"
                    aria-label="TV Seconds Per Page"
                    value={settings.tv_display?.page_seconds ?? 15}
                    onChange={(e) =>
                      updateSettings({
                        tv_display: {
                          page_seconds: Math.max(5, Math.min(120, Number(e.target.value) || 15)),
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9FB3C8] mb-1">Rows Per Page</label>
                  <input
                    type="number"
                    min="4"
                    max="25"
                    aria-label="TV Rows Per Page"
                    value={settings.tv_display?.rows_per_page ?? 12}
                    onChange={(e) =>
                      updateSettings({
                        tv_display: {
                          rows_per_page: Math.max(4, Math.min(25, Number(e.target.value) || 12)),
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                  />
                </div>
              </div>
              <div className="pt-2 border-t border-[#445E77]/60 space-y-2">
                <div className="flex flex-wrap gap-3">
                  <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.tv_display?.bilingual_enabled)}
                      onChange={(e) =>
                        updateSettings({ tv_display: { bilingual_enabled: e.target.checked } })
                      }
                    />
                    TV Bilingual EN / ES Toggle
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.tv_display?.cutoff_alerts_enabled)}
                      onChange={(e) =>
                        updateSettings({ tv_display: { cutoff_alerts_enabled: e.target.checked } })
                      }
                    />
                    Cutoff Countdown Alerts
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.tv_display?.cutoff_chime_enabled)}
                      onChange={(e) =>
                        updateSettings({ tv_display: { cutoff_chime_enabled: e.target.checked } })
                      }
                    />
                    Cutoff Audio Chime
                  </label>
                </div>
                <div>
                  <label className="block text-[11px] text-[#BDD0E2] mb-1">Default TV Language</label>
                  <select
                    aria-label="Default TV Language"
                    value={settings.tv_display?.default_language || 'en'}
                    onChange={(e) =>
                      updateSettings({ tv_display: { default_language: e.target.value } })
                    }
                    className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                  >
                    <option value="en">English (EN)</option>
                    <option value="es">Espanol (ES)</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* Phase 5: Feeder / Step-Up Ladder & Embed Widget Theme */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div
              data-testid="feeder-ladder-config"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] space-y-2.5"
            >
              <label className="flex items-center gap-2 text-xs font-bold text-[#FFFFFF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.feeder_ladder?.enabled)}
                  onChange={(e) =>
                    updateSettings({ feeder_ladder: { enabled: e.target.checked } })
                  }
                />
                Feeder / Step-Up Ladder
              </label>
              <p className="text-[11px] text-[#BDD0E2]">
                Auto-Advance Top Finishers Into A Championship Free Roll With Optional Step-Up Chips.
              </p>
              {settings.feeder_ladder?.enabled && (
                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] text-[#BDD0E2] mb-1">Target Free Roll ID</label>
                    <input
                      type="text"
                      aria-label="Feeder Target Free Roll ID"
                      value={settings.feeder_ladder?.target_freeroll_id || ''}
                      onChange={(e) =>
                        updateSettings({
                          feeder_ladder: { target_freeroll_id: e.target.value.trim() || null },
                        })
                      }
                      placeholder="Championship Free Roll UUID"
                      className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs placeholder-[#BDD0E2]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-[#BDD0E2] mb-1">Top N Advance</label>
                      <input
                        type="number"
                        min="1"
                        max="100"
                        aria-label="Top N Advance"
                        value={settings.feeder_ladder?.top_n_advance ?? 9}
                        onChange={(e) =>
                          updateSettings({
                            feeder_ladder: { top_n_advance: Math.max(1, Number(e.target.value) || 9) },
                          })
                        }
                        className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#BDD0E2] mb-1">Advance Bonus Chips</label>
                      <input
                        type="number"
                        min="0"
                        step="500"
                        aria-label="Advance Bonus Chips"
                        value={settings.feeder_ladder?.advance_bonus_chips ?? 0}
                        onChange={(e) =>
                          updateSettings({
                            feeder_ladder: { advance_bonus_chips: Math.max(0, Number(e.target.value) || 0) },
                          })
                        }
                        className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div
              data-testid="embed-theme-config"
              className="p-3.5 rounded-xl bg-[#0D192E] border border-[#445E77] space-y-2.5"
            >
              <div>
                <h3 className="text-xs font-bold text-[#FFFFFF] uppercase tracking-wide">
                  Embed Widget Theme &amp; Sponsor Analytics
                </h3>
                <p className="text-[11px] text-[#BDD0E2]">
                  Set Default Theme For Public Standings Embeds And Enable Sponsor Impression Tracking.
                </p>
              </div>
              <div>
                <label className="block text-[11px] text-[#BDD0E2] mb-1">Default Embed Theme</label>
                <select
                  aria-label="Default Embed Theme"
                  value={settings.embed_theme?.default_theme || 'cobalt'}
                  onChange={(e) =>
                    updateSettings({ embed_theme: { default_theme: e.target.value } })
                  }
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded text-[#FFFFFF] text-xs"
                >
                  <option value="cobalt">Cobalt Navy (Default)</option>
                  <option value="dark">Dark Slate</option>
                  <option value="light">Light Mode</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings.embed_theme?.allow_sponsor_tracking)}
                  onChange={(e) =>
                    updateSettings({
                      embed_theme: { allow_sponsor_tracking: e.target.checked },
                    })
                  }
                />
                Allow Sponsor Impression &amp; Click Tracking
              </label>
            </div>
          </div>

          {/* Scheduled Automation Toggles */}
          <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5" data-testid="scheduled-automation-config">
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">Scheduled Automation</h3>
              <p className="text-[11px] text-[#9FB3C8]">
                Automate Nightly Club Sync, 24-Hr RSVP Outreach, 48-Hr Bubble Nudges, And Qualification Cutoff Snapshots.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                ['auto_sync_nightly', 'Nightly Auto-Sync Club Hours & Points'],
                ['auto_rsvp_24h', 'Auto-Send 24-Hr RSVP Blast'],
                ['auto_bubble_48h', 'Auto-Send 48-Hr Bubble Nudges'],
                ['auto_freeze_at_cutoff', 'Auto-Freeze Roster At Cutoff'],
              ].map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.automation?.[key])}
                    onChange={(e) => updateSettings({ automation: { [key]: e.target.checked } })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Save / Cancel Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#1E3A5F]">
        <div className="space-y-0.5">
          <span className="text-xs text-[#9FB3C8] block">
            {form.template_id ? `Based On Template: ${form.template_id}` : 'Custom Configuration'}
          </span>
          {presetFeedback && (
            <span data-testid="club-preset-status" className="text-[11px] font-semibold text-[#F2F7FF] block">
              {presetFeedback}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            disabled={savingPreset || submitting}
            onClick={handleSaveAsClubPreset}
            data-testid="save-club-preset-btn"
            className="px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-1.5"
          >
            {savingPreset ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <BookmarkPlus className="w-3.5 h-3.5" />
            )}
            {savingPreset ? 'Saving Preset...' : 'Save As Club Preset'}
          </SatinButton>
          <SatinButton variant="secondary" onClick={onClose} className="px-4 py-2 text-xs font-semibold rounded-lg">
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            onClick={onSave}
            disabled={submitting}
            className="px-5 py-2 text-xs font-bold rounded-lg flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            {submitting ? 'Saving...' : mode === 'edit' ? 'Save Changes' : 'Create Free Roll'}
          </SatinButton>
        </div>
      </div>
    </div>
  );
}
