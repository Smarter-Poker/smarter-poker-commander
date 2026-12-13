import { useState, useMemo } from 'react';
import {
  X, Plus, Trash2, Check, Sliders, Trophy, Layers, DollarSign, Shield, Calculator,
} from 'lucide-react';
import { SatinButton } from './shared/Satin';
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
  calculateTournamentPoints,
  calculateCashHoursPoints,
  computePayoutBreakdown,
  normalizeFreerollSettings,
} from '../../lib/commander/freerollTemplates';

const EDITOR_SECTIONS = [
  { id: 'overview', label: 'Overview', icon: Sliders },
  { id: 'qualification', label: 'Qualification & Points', icon: Calculator },
  { id: 'stacks', label: 'Stacks & Bonuses', icon: Layers },
  { id: 'prizes', label: 'Prizes & Payouts', icon: DollarSign },
  { id: 'structure', label: 'Structure & Blinds', icon: Trophy },
  { id: 'rules', label: 'Check-In & Rules', icon: Shield },
];

export default function FreerollEditorModal({
  mode = 'create',
  form,
  setForm,
  venueTz,
  submitting,
  onSave,
  onClose,
}) {
  const [section, setSection] = useState('overview');
  const settings = useMemo(() => normalizeFreerollSettings(form.settings), [form.settings]);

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

      {/* Save / Cancel Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#1E3A5F]">
        <span className="text-xs text-[#9FB3C8]">
          {form.template_id ? `Based On Template: ${form.template_id}` : 'Custom Configuration'}
        </span>
        <div className="flex items-center gap-2">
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
