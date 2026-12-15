/**
 * Full-Featured Poker League Builder & Editor
 * Supports creating from scratch, customizing any of the 3 templates,
 * editing an existing league, or cloning a league for a new season.
 */
import { useState, useMemo } from 'react';
import {
  Plus, Check, Loader2, Trash2, ArrowUp, ArrowDown,
  Calculator, Trophy, Sliders, DollarSign, Award, Shield, X,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  FORMULA_TYPES,
  LEAGUE_TYPES,
  GAME_VARIANTS,
  CADENCE_OPTIONS,
  FUNDING_SOURCES,
  QUALIFY_MODES,
  STACK_MODES,
  TIEBREAKER_OPTIONS,
  EVENT_FILTER_OPTIONS,
  POINTS_TABLE_PRESETS,
  ENROLLMENT_MODES,
  DEAL_CHOP_RULES,
  REENTRY_RULES,
  FIELD_SIZE_BASES,
  GUEST_RULES,
  calculateEventPoints,
  computeChampionshipStack,
} from '../../../lib/commander/leagueConfig';
import { ordinal, payoutLadderError, payoutPctTotal } from '../../../lib/commander/seasonUi';

const EDITOR_SECTIONS = [
  { id: 'basics', label: 'Basics & Schedule', icon: Trophy },
  { id: 'scoring', label: 'Point System', icon: Calculator },
  { id: 'rules', label: 'Drops & Tiebreakers', icon: Shield },
  { id: 'payouts', label: 'Prize Pool & Payouts', icon: DollarSign },
  { id: 'championship', label: 'Championship Final', icon: Award },
  { id: 'operations', label: 'Season Operations', icon: Sliders },
];

const INPUT_CLS = 'w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-sm text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none';
const LABEL_CLS = 'text-xs text-[#9FB3C8] font-semibold block mb-1';

export default function LeagueBuilderForm({
  form,
  setForm,
  isEdit,
  templateBadge,
  submitting,
  onSave,
  onCancel,
}) {
  const [section, setSection] = useState('basics');
  const [simField, setSimField] = useState(24);
  const [simBuyin, setSimBuyin] = useState(100);
  const [simKnockouts, setSimKnockouts] = useState(2);

  const cfg = form.config;

  const updateCfg = (patch) => {
    setForm(prev => ({
      ...prev,
      config: { ...prev.config, ...patch },
    }));
  };

  const updatePlacePoints = (place, value) => {
    const num = value === '' ? 0 : Math.max(0, Math.round(Number(value) || 0));
    updateCfg({
      points_by_place: {
        ...cfg.points_by_place,
        [place]: num,
      },
    });
  };

  const applyPlacePreset = (presetKey) => {
    const preset = POINTS_TABLE_PRESETS[presetKey];
    if (!preset) return;
    updateCfg({ points_by_place: { ...preset.points } });
  };

  const moveTiebreaker = (idx, dir) => {
    const next = [...cfg.tiebreakers];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    updateCfg({ tiebreakers: next });
  };

  const toggleTiebreaker = (val) => {
    const exists = cfg.tiebreakers.includes(val);
    if (exists) {
      if (cfg.tiebreakers.length <= 1) return;
      updateCfg({ tiebreakers: cfg.tiebreakers.filter(t => t !== val) });
    } else {
      updateCfg({ tiebreakers: [...cfg.tiebreakers, val] });
    }
  };

  const updatePayoutRow = (idx, patch) => {
    const next = cfg.payout_structure.map((row, i) => (i === idx ? { ...row, ...patch } : row));
    updateCfg({ payout_structure: next });
  };

  const addPayoutRow = () => {
    const nextPlace = cfg.payout_structure.length + 1;
    updateCfg({
      payout_structure: [
        ...cfg.payout_structure,
        { place: nextPlace, pct: 0, label: `${ordinal(nextPlace)} Place` },
      ],
    });
  };

  const removePayoutRow = (idx) => {
    if (cfg.payout_structure.length <= 1) return;
    const next = cfg.payout_structure
      .filter((_, i) => i !== idx)
      .map((row, i) => ({ ...row, place: i + 1 }));
    updateCfg({ payout_structure: next });
  };

  const payoutPctSum = useMemo(() => payoutPctTotal(cfg.payout_structure), [cfg.payout_structure]);
  // A ladder over 100% pays out more than the pool: saving is blocked.
  const payoutError = useMemo(() => payoutLadderError(cfg.payout_structure), [cfg.payout_structure]);

  const previewRows = useMemo(() => {
    const field = Math.max(2, Number(simField) || 24);
    const buyin = Math.max(0, Number(simBuyin) || 0);
    const kos = Math.max(0, Number(simKnockouts) || 0);
    const samplePlaces = [1, 2, 3, 5, 9, Math.min(field, 15)].filter((p, idx, arr) => p <= field && arr.indexOf(p) === idx);
    const itmCutoff = Math.max(1, Math.ceil(field * 0.15));
    return samplePlaces.map(place => {
      const cashed = place <= itmCutoff;
      const pts = calculateEventPoints(
        { finish_position: place, knockouts: place === 1 ? kos : (place <= 3 ? Math.max(0, kos - 1) : 0), cashed },
        cfg,
        { fieldSize: field, buyin }
      );
      return { place, cashed, pts };
    });
  }, [cfg, simField, simBuyin, simKnockouts]);

  const sampleChampStack = useMemo(
    () => computeChampionshipStack(500, cfg),
    [cfg]
  );

  // Pure client-side 12-week "What-If" Season Simulator (no server modules)
  const whatIfProfiles = useMemo(() => {
    const field = 40;
    const buyin = Math.max(0, Number(simBuyin) || 100);
    const applySeasonCap = (eventScores) => {
      const sorted = [...eventScores].sort((a, b) => b - a);
      const bestN = Math.max(0, Number(cfg.best_n_events) || 0);
      const dropN = Math.max(0, Number(cfg.drop_lowest_n) || 0);
      let kept = sorted;
      if (bestN > 0 && sorted.length > bestN) {
        kept = sorted.slice(0, bestN);
      } else if (dropN > 0 && sorted.length > dropN) {
        kept = sorted.slice(0, sorted.length - dropN);
      }
      return Math.round(kept.reduce((sum, p) => sum + p, 0));
    };

    const scoreEvents = (events) =>
      events.map((ev) =>
        calculateEventPoints(ev, cfg, { fieldSize: field, buyin })
      );

    const profiles = [
      {
        id: 'player_a',
        name: 'Player A',
        archetype: '1 Win + 2 Cashes (40-Player Field)',
        scores: scoreEvents([
          { finish_position: 1, knockouts: 0, cashed: true },
          { finish_position: 4, knockouts: 0, cashed: true },
          { finish_position: 6, knockouts: 0, cashed: true },
        ]),
      },
      {
        id: 'player_b',
        name: 'Player B',
        archetype: '8 Attendances, 0 Wins',
        scores: scoreEvents(
          Array.from({ length: 8 }, () => ({ finish_position: 18, knockouts: 0, cashed: false }))
        ),
      },
      {
        id: 'player_c',
        name: 'Player C',
        archetype: '3 Final Tables + 6 Knockouts',
        scores: scoreEvents([
          { finish_position: 3, knockouts: 2, cashed: true },
          { finish_position: 5, knockouts: 2, cashed: true },
          { finish_position: 8, knockouts: 2, cashed: false },
        ]),
      },
    ].map((p) => ({
      ...p,
      total: applySeasonCap(p.scores),
    }));

    const ranked = [...profiles].sort((a, b) => b.total - a.total);
    const maxTotal = Math.max(1, ...ranked.map((p) => p.total));
    return ranked.map((p, idx) => ({
      ...p,
      rank: idx + 1,
      pct: Math.round((p.total / maxTotal) * 100),
    }));
  }, [cfg, simBuyin]);

  const showPlaceTable = cfg.formula_type === 'placement_table'
    || cfg.formula_type === 'itm_percentage'
    || (cfg.formula_type === 'bounty_ko' && cfg.bounty_include_placement);

  const prizePoolNum = Number(form.prize_pool) || 0;

  return (
    <div className="cmd-panel p-4 sm:p-5 border border-[#1054AE]/40 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-[#F2F7FF]" />
              {isEdit ? 'Edit Poker League' : 'Configure Poker League'}
            </h2>
            {templateBadge && !isEdit && (
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#1054AE]/20 border border-[#1054AE]/40 text-[#F2F7FF]">
                Template: {templateBadge}
              </span>
            )}
          </div>
          <p className="text-xs text-[#9FB3C8] mt-0.5">
            Every Setting Below Is Editable Now And Anytime After Creation.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close League Form"
          className="p-1.5 rounded-lg text-[#9FB3C8] hover:text-white hover:bg-[#132240]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Section Navigation Pills */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {EDITOR_SECTIONS.map(sec => {
          const Icon = sec.icon;
          const active = section === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => setSection(sec.id)}
              className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors border ${active
                ? 'bg-[#1054AE] border-[#1054AE] text-white'
                : 'bg-[#0D192E] border-[#1E3A5F] text-[#9FB3C8] hover:text-white hover:bg-[#132240]'
                }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {sec.label}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: BASICS & SCHEDULE */}
      {section === 'basics' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className={LABEL_CLS}>League Name *</label>
              <input
                value={form.name}
                onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))}
                placeholder="League Name *"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Season Label</label>
              <input
                value={form.season}
                onChange={e => setForm(prev => ({ ...prev, season: e.target.value }))}
                placeholder="E.g. Q4 2026"
                className={INPUT_CLS}
              />
            </div>
          </div>

          <div>
            <label className={LABEL_CLS}>Description &amp; Official Rules Summary</label>
            <textarea
              value={form.description}
              onChange={e => setForm(prev => ({ ...prev, description: e.target.value }))}
              placeholder="Description (Optional)"
              rows={2}
              className={`${INPUT_CLS} resize-vertical font-[inherit]`}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className={LABEL_CLS}>League Format</label>
              <select
                value={cfg.league_type}
                onChange={e => updateCfg({ league_type: e.target.value })}
                className={INPUT_CLS}
              >
                {LEAGUE_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Game Variant</label>
              <select
                value={cfg.game_variant}
                onChange={e => updateCfg({ game_variant: e.target.value })}
                className={INPUT_CLS}
              >
                {GAME_VARIANTS.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Cadence</label>
              <select
                value={cfg.cadence}
                onChange={e => updateCfg({ cadence: e.target.value })}
                className={INPUT_CLS}
              >
                {CADENCE_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Planned Events</label>
              <input
                type="number"
                min="1"
                max="365"
                value={cfg.planned_events}
                onChange={e => updateCfg({ planned_events: Math.max(1, Number(e.target.value) || 1) })}
                className={INPUT_CLS}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className={LABEL_CLS}>Season Start</label>
              <input
                type="date"
                value={form.season_start}
                onChange={e => setForm(prev => ({ ...prev, season_start: e.target.value }))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Season End</label>
              <input
                type="date"
                value={form.season_end}
                onChange={e => setForm(prev => ({ ...prev, season_end: e.target.value }))}
                className={INPUT_CLS}
              />
            </div>
            {isEdit ? (
              <div>
                <label className={LABEL_CLS}>Status</label>
                <select
                  value={form.status}
                  onChange={e => setForm(prev => ({ ...prev, status: e.target.value }))}
                  className={INPUT_CLS}
                >
                  <option value="upcoming">Upcoming</option>
                  <option value="active">Active</option>
                  <option value="completed">Completed</option>
                  <option value="closed">Closed</option>
                </select>
              </div>
            ) : (
              <div>
                <label className={LABEL_CLS}>Schedule Note</label>
                <input
                  value={cfg.schedule_note}
                  onChange={e => updateCfg({ schedule_note: e.target.value })}
                  placeholder="E.g. Thursdays 7:00 PM"
                  className={INPUT_CLS}
                />
              </div>
            )}
          </div>

          {/* Which room tournaments automatically count toward this league */}
          <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">Qualifying Room Events</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className={LABEL_CLS}>Auto-Score Rule</label>
                <select
                  value={cfg.event_filter}
                  onChange={e => updateCfg({ event_filter: e.target.value })}
                  className={INPUT_CLS}
                >
                  {EVENT_FILTER_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>Min Players For Points</label>
                <input
                  type="number"
                  min="0"
                  value={cfg.min_players_for_points}
                  onChange={e => updateCfg({ min_players_for_points: Math.max(0, Number(e.target.value) || 0) })}
                  placeholder="0 (Any Field)"
                  className={INPUT_CLS}
                />
              </div>
            </div>
            {cfg.event_filter === 'min_buyin' && (
              <div className="max-w-xs">
                <label className={LABEL_CLS}>Minimum Tournament Buy-In ($)</label>
                <input
                  type="number"
                  min="0"
                  value={cfg.min_buyin_amount}
                  onChange={e => updateCfg({ min_buyin_amount: Math.max(0, Number(e.target.value) || 0) })}
                  placeholder="E.g. 50"
                  className={INPUT_CLS}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 2: POINT SYSTEM & LIVE CALCULATOR */}
      {section === 'scoring' && (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className={LABEL_CLS}>Scoring Formula</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {FORMULA_TYPES.map(f => {
                const selected = cfg.formula_type === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => updateCfg({
                      formula_type: f.value,
                      mode: f.value === 'bounty_ko' ? 'bounty' : 'points',
                      ...(f.value === 'bounty_ko' && cfg.per_knockout === 0 ? { per_knockout: 25 } : {}),
                    })}
                    className={`p-3 rounded-lg border text-left transition-colors ${selected
                      ? 'bg-[#1054AE]/20 border-[#1054AE] text-white'
                      : 'bg-[#0A1628] border-[#1E3A5F] text-[#A9BDD1] hover:bg-[#132240]'
                      }`}
                  >
                    <p className="text-xs font-bold text-white">{f.label}</p>
                    <p className="text-[11px] text-[#9FB3C8] mt-0.5 leading-snug">{f.description}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Core Modifiers & Bonuses */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
            <div>
              <label className={LABEL_CLS}>Attendance Pts</label>
              <input
                type="number"
                min="0"
                value={cfg.participation}
                onChange={e => updateCfg({ participation: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Pts Per KO</label>
              <input
                type="number"
                min="0"
                value={cfg.per_knockout}
                onChange={e => updateCfg({ per_knockout: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Leader Bounty Pts</label>
              <input
                type="number"
                min="0"
                value={cfg.leader_bounty_bonus ?? 0}
                onChange={e => updateCfg({ leader_bounty_bonus: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Final Table Bonus</label>
              <input
                type="number"
                min="0"
                value={cfg.final_table_bonus}
                onChange={e => updateCfg({ final_table_bonus: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>ITM Cash Bonus</label>
              <input
                type="number"
                min="0"
                value={cfg.itm_bonus}
                onChange={e => updateCfg({ itm_bonus: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Early-Bird Bonus</label>
              <input
                type="number"
                min="0"
                value={cfg.early_bird_bonus}
                onChange={e => updateCfg({ early_bird_bonus: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
          </div>

          {/* Formula-Specific Parameters */}
          <div className="flex flex-wrap items-center gap-4 p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F]">
            {cfg.formula_type === 'field_linear' && (
              <div className="w-40">
                <label className={LABEL_CLS}>Linear Multiplier</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="50"
                  value={cfg.linear_multiplier}
                  onChange={e => updateCfg({ linear_multiplier: Math.max(0.5, Number(e.target.value) || 1) })}
                  className={INPUT_CLS}
                />
              </div>
            )}
            {cfg.formula_type === 'logarithmic_gpi' && (
              <div className="w-40">
                <label className={LABEL_CLS}>GPI Curve Scale</label>
                <input
                  type="number"
                  min="5"
                  max="500"
                  value={cfg.gpi_scale}
                  onChange={e => updateCfg({ gpi_scale: Math.max(5, Number(e.target.value) || 40) })}
                  className={INPUT_CLS}
                />
              </div>
            )}
            {cfg.formula_type === 'bounty_ko' && (
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.bounty_include_placement)}
                  onChange={e => updateCfg({ bounty_include_placement: e.target.checked })}
                  className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E]"
                />
                Also Award Placement Table Points
              </label>
            )}
            {cfg.formula_type !== 'field_linear' && cfg.formula_type !== 'logarithmic_gpi' && (
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.field_size_multiplier)}
                  onChange={e => updateCfg({ field_size_multiplier: e.target.checked })}
                  className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E]"
                />
                Scale Placement By Field Size
              </label>
            )}
            <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(cfg.buyin_multiplier)}
                onChange={e => updateCfg({ buyin_multiplier: e.target.checked })}
                className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E]"
              />
              Weight Points By Buy-In Tier
            </label>
          </div>

          {/* Editable Top-10 Placement Points Table */}
          {showPlaceTable && (
            <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">
                  Placement Points Table (1st - 10th)
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {Object.values(POINTS_TABLE_PRESETS).map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPlacePreset(preset.id)}
                      className="px-2 py-1 rounded text-[11px] font-semibold bg-[#0D192E] border border-[#2A4560] text-[#BDD0E2] hover:text-white hover:border-[#1054AE]"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(place => (
                  <div key={place}>
                    <label className="text-[11px] text-[#9FB3C8] font-semibold block text-center mb-1">
                      #{place}
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={cfg.points_by_place?.[place] ?? 0}
                      onChange={e => updatePlacePoints(place, e.target.value)}
                      className="w-full px-1.5 py-1.5 text-center bg-[#0D192E] border border-[#1E3A5F] rounded text-xs font-semibold text-white focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live Interactive Points Preview Calculator */}
          <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1054AE]/35 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Calculator className="w-3.5 h-3.5" />
                Live Points Preview Simulator
              </p>
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <label className="flex items-center gap-1 text-[#9FB3C8]">
                  Players
                  <input
                    type="number"
                    min="2"
                    max="500"
                    value={simField}
                    onChange={e => setSimField(Math.max(2, Number(e.target.value) || 2))}
                    className="w-16 px-2 py-1 bg-[#0A1628] border border-[#1E3A5F] rounded text-white text-xs text-center"
                  />
                </label>
                <label className="flex items-center gap-1 text-[#9FB3C8]">
                  Buy-In $
                  <input
                    type="number"
                    min="0"
                    max="25000"
                    value={simBuyin}
                    onChange={e => setSimBuyin(Math.max(0, Number(e.target.value) || 0))}
                    className="w-20 px-2 py-1 bg-[#0A1628] border border-[#1E3A5F] rounded text-white text-xs text-center"
                  />
                </label>
                <label className="flex items-center gap-1 text-[#9FB3C8]">
                  1st KOs
                  <input
                    type="number"
                    min="0"
                    max="50"
                    value={simKnockouts}
                    onChange={e => setSimKnockouts(Math.max(0, Number(e.target.value) || 0))}
                    className="w-14 px-2 py-1 bg-[#0A1628] border border-[#1E3A5F] rounded text-white text-xs text-center"
                  />
                </label>
              </div>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {previewRows.map(row => (
                <div key={row.place} className="p-2 rounded bg-[#0A1628] border border-[#1E3A5F] text-center">
                  <p className="text-[11px] text-[#9FB3C8] font-semibold">
                    #{row.place}{row.cashed ? ' (ITM)' : ''}
                  </p>
                  <p className="text-sm font-bold text-white mt-0.5">{row.pts} Pts</p>
                </div>
              ))}
            </div>
          </div>

          {/* 12-Week Season "What-If" Scoring Simulator */}
          <div
            data-testid="scoring-what-if-simulator"
            className="p-3 rounded-lg bg-[#0A1829] border border-[#1054AE]/40 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" />
                Scoring &ldquo;What-If&rdquo; Simulator (12-Week Season · 40-Player Field)
              </p>
              <span className="text-[11px] text-[#9FB3C8]">
                Verify Point Curve Balance Before Saving
              </span>
            </div>
            <div className="space-y-2">
              {whatIfProfiles.map((p) => (
                <div key={p.id} className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1B3753] space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-[#1054AE] text-white font-bold text-[10px]">
                        #{p.rank}
                      </span>
                      <span className="font-bold text-[#F2F7FF]">{p.name}</span>
                      <span className="text-[#9FB3C8] truncate">{p.archetype}</span>
                    </div>
                    <span className="font-mono font-bold text-[#F2F7FF] whitespace-nowrap">
                      {p.total.toLocaleString()} Pts
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#1B3753] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#1054AE] transition-all duration-300"
                      style={{ width: `${Math.max(4, p.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: SEASON DROPS, MINIMUMS & TIEBREAKERS */}
      {section === 'rules' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={LABEL_CLS}>Best-N Events Cap (GPI Style)</label>
              <input
                type="number"
                min="0"
                max="200"
                value={cfg.best_n_events}
                onChange={e => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateCfg({ best_n_events: val, ...(val > 0 ? { drop_lowest_n: 0 } : {}) });
                }}
                className={INPUT_CLS}
              />
              <p className="text-[11px] text-[#8FA6BE] mt-1">
                0 = Count All. E.g. 10 = Only Top 10 Scores Count.
              </p>
            </div>
            <div>
              <label className={LABEL_CLS}>Drop Lowest Weeks</label>
              <input
                type="number"
                min="0"
                max="100"
                value={cfg.drop_lowest_n}
                onChange={e => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateCfg({ drop_lowest_n: val, ...(val > 0 ? { best_n_events: 0 } : {}) });
                }}
                className={INPUT_CLS}
              />
              <p className="text-[11px] text-[#8FA6BE] mt-1">
                Automatically Drops Worst N Scores Once Exceeded.
              </p>
            </div>
            <div>
              <label className={LABEL_CLS}>Min Events To Qualify</label>
              <input
                type="number"
                min="0"
                max="200"
                value={cfg.min_events_to_qualify}
                onChange={e => updateCfg({ min_events_to_qualify: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
              <p className="text-[11px] text-[#8FA6BE] mt-1">
                Minimum Attendance For Championship / Prizes.
              </p>
            </div>
          </div>

          {/* Tiebreaker Priority Builder */}
          <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] space-y-2.5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">
                Tiebreaker Priority Order
              </p>
              <p className="text-[11px] text-[#9FB3C8]">
                Applied Automatically When Two Players Have Equal Season Points.
              </p>
            </div>

            <div className="space-y-1.5">
              {cfg.tiebreakers.map((tb, idx) => {
                const opt = TIEBREAKER_OPTIONS.find(o => o.value === tb);
                return (
                  <div key={tb} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded bg-[#1054AE]/25 text-[#F2F7FF] text-xs font-bold flex items-center justify-center">
                        {idx + 1}
                      </span>
                      <span className="text-xs font-semibold text-white">{opt?.label || tb}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveTiebreaker(idx, -1)}
                        disabled={idx === 0}
                        aria-label={`Move ${opt?.label || tb} Up`}
                        className="p-1 rounded text-[#9FB3C8] hover:text-white disabled:opacity-30"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveTiebreaker(idx, 1)}
                        disabled={idx === cfg.tiebreakers.length - 1}
                        aria-label={`Move ${opt?.label || tb} Down`}
                        className="p-1 rounded text-[#9FB3C8] hover:text-white disabled:opacity-30"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleTiebreaker(tb)}
                        disabled={cfg.tiebreakers.length <= 1}
                        aria-label={`Remove ${opt?.label || tb}`}
                        className="p-1 rounded text-[#9FB3C8] hover:text-[#EF4444] disabled:opacity-30"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {TIEBREAKER_OPTIONS.some(o => !cfg.tiebreakers.includes(o.value)) && (
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                <span className="text-[11px] text-[#9FB3C8]">Add Tiebreaker:</span>
                {TIEBREAKER_OPTIONS.filter(o => !cfg.tiebreakers.includes(o.value)).map(o => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => toggleTiebreaker(o.value)}
                    className="px-2 py-1 rounded text-[11px] font-semibold bg-[#0D192E] border border-[#2A4560] text-[#BDD0E2] hover:text-white hover:border-[#1054AE]"
                  >
                    + {o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 4: PRIZE POOL, FUNDING & PAYOUT LADDER */}
      {section === 'payouts' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={LABEL_CLS}>Projected / Guaranteed Prize Pool ($)</label>
              <input
                type="number"
                min="0"
                value={form.prize_pool}
                onChange={e => setForm(prev => ({ ...prev, prize_pool: e.target.value }))}
                placeholder="Prize Pool $"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Funding Source</label>
              <select
                value={cfg.funding_source}
                onChange={e => updateCfg({ funding_source: e.target.value })}
                className={INPUT_CLS}
              >
                {FUNDING_SOURCES.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {cfg.funding_source === 'withholding' && (
              <>
                <div>
                  <label className={LABEL_CLS}>Buy-In Withholding (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    value={cfg.withholding_pct}
                    onChange={e => updateCfg({ withholding_pct: Math.min(50, Math.max(0, Number(e.target.value) || 0)) })}
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLS}>Or Flat Withholding ($/Entry)</label>
                  <input
                    type="number"
                    min="0"
                    max="500"
                    value={cfg.withholding_flat}
                    onChange={e => updateCfg({ withholding_flat: Math.max(0, Number(e.target.value) || 0) })}
                    className={INPUT_CLS}
                  />
                </div>
              </>
            )}
            <div>
              <label className={LABEL_CLS}>Optional Season Dues ($)</label>
              <input
                type="number"
                min="0"
                value={cfg.season_dues}
                onChange={e => updateCfg({ season_dues: Math.max(0, Number(e.target.value) || 0) })}
                className={INPUT_CLS}
              />
            </div>
          </div>

          {/* Payout Structure */}
          <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">
                  Season Leaderboard Payouts
                </p>
                <p className="text-[11px] text-[#9FB3C8]">
                  Total Allocation: <strong className={payoutPctSum === 100 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}>{payoutPctSum}%</strong>
                </p>
                {payoutError && <p className="text-[11px] font-semibold text-[#EF4444]" role="alert">{payoutError}</p>}
              </div>
              <button
                type="button"
                onClick={addPayoutRow}
                className="px-2.5 py-1 rounded text-xs font-semibold bg-[#0D192E] border border-[#2A4560] text-[#F2F7FF] hover:border-[#1054AE] flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Place
              </button>
            </div>

            <div className="space-y-2">
              {cfg.payout_structure.map((tier, idx) => {
                const estDollar = prizePoolNum > 0 ? Math.round((prizePoolNum * (Number(tier.pct) || 0)) / 100) : 0;
                return (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <span className="col-span-2 sm:col-span-1 text-xs font-bold text-[#9FB3C8] text-center">
                      #{tier.place}
                    </span>
                    <input
                      value={tier.label}
                      onChange={e => updatePayoutRow(idx, { label: e.target.value })}
                      placeholder="Prize Label / Award"
                      className="col-span-5 sm:col-span-6 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-xs text-white focus:border-[#1054AE] focus:outline-none"
                    />
                    <div className="col-span-3 sm:col-span-2 relative">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={tier.pct}
                        onChange={e => updatePayoutRow(idx, { pct: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })}
                        className="w-full pr-5 pl-2 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-xs text-white text-right focus:border-[#1054AE] focus:outline-none"
                      />
                      <span className="absolute right-2 top-1.5 text-xs text-[#9FB3C8]">%</span>
                    </div>
                    <span className="hidden sm:block sm:col-span-2 text-xs font-semibold text-[#F2F7FF] text-right">
                      {estDollar > 0 ? `$${estDollar.toLocaleString()}` : '--'}
                    </span>
                    <button
                      type="button"
                      onClick={() => removePayoutRow(idx)}
                      disabled={cfg.payout_structure.length <= 1}
                      aria-label={`Remove Payout Place ${tier.place}`}
                      className="col-span-2 sm:col-span-1 p-1.5 rounded text-[#9FB3C8] hover:text-[#EF4444] disabled:opacity-30 flex justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 5: CHAMPIONSHIP FINAL / TOC */}
      {section === 'championship' && (
        <div className="space-y-4">
          <label className="flex items-center gap-2.5 p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(cfg.championship_enabled)}
              onChange={e => updateCfg({ championship_enabled: e.target.checked })}
              className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E]"
            />
            <div>
              <p className="text-sm font-semibold text-white">Enable End-Of-Season Championship Final / TOC</p>
              <p className="text-xs text-[#9FB3C8]">
                Automatically Marks Qualified Players And Calculates Starting Chip Stacks On The Leaderboard.
              </p>
            </div>
          </label>

          {cfg.championship_enabled && (
            <div className="space-y-3">
              <div>
                <label className={LABEL_CLS}>Championship Event Name</label>
                <input
                  value={cfg.championship_name}
                  onChange={e => updateCfg({ championship_name: e.target.value })}
                  placeholder="E.g. Quarterly Championship Freeroll"
                  className={INPUT_CLS}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={LABEL_CLS}>Qualification Rule</label>
                  <select
                    value={cfg.championship_qualify_mode}
                    onChange={e => updateCfg({ championship_qualify_mode: e.target.value })}
                    className={INPUT_CLS}
                  >
                    {QUALIFY_MODES.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
                  </select>
                </div>

                {cfg.championship_qualify_mode === 'top_pct' ? (
                  <div>
                    <label className={LABEL_CLS}>Top % Qualify</label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={cfg.championship_qualify_pct}
                      onChange={e => updateCfg({ championship_qualify_pct: Math.min(100, Math.max(1, Number(e.target.value) || 20)) })}
                      className={INPUT_CLS}
                    />
                  </div>
                ) : cfg.championship_qualify_mode === 'min_points' ? (
                  <div>
                    <label className={LABEL_CLS}>Minimum Points Required</label>
                    <input
                      type="number"
                      min="0"
                      value={cfg.championship_min_points}
                      onChange={e => updateCfg({ championship_min_points: Math.max(0, Number(e.target.value) || 0) })}
                      className={INPUT_CLS}
                    />
                  </div>
                ) : (
                  <div>
                    <label className={LABEL_CLS}>Top N Qualifiers</label>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      value={cfg.championship_qualify_count}
                      onChange={e => updateCfg({ championship_qualify_count: Math.max(1, Number(e.target.value) || 18) })}
                      className={INPUT_CLS}
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={LABEL_CLS}>Starting Stack Conversion</label>
                  <select
                    value={cfg.championship_stack_mode}
                    onChange={e => updateCfg({ championship_stack_mode: e.target.value })}
                    className={INPUT_CLS}
                  >
                    {STACK_MODES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
                {cfg.championship_stack_mode !== 'points_to_chips' && (
                  <div>
                    <label className={LABEL_CLS}>Base Starting Stack</label>
                    <input
                      type="number"
                      min="0"
                      step="1000"
                      value={cfg.championship_base_stack}
                      onChange={e => updateCfg({ championship_base_stack: Math.max(0, Number(e.target.value) || 0) })}
                      className={INPUT_CLS}
                    />
                  </div>
                )}
                {cfg.championship_stack_mode !== 'equal_stacks' && (
                  <div>
                    <label className={LABEL_CLS}>Chips Per Season Point</label>
                    <input
                      type="number"
                      min="0"
                      step="10"
                      value={cfg.championship_chips_per_point}
                      onChange={e => updateCfg({ championship_chips_per_point: Math.max(0, Number(e.target.value) || 0) })}
                      className={INPUT_CLS}
                    />
                  </div>
                )}
              </div>

              {sampleChampStack !== null && (
                <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1054AE]/30 text-xs text-[#BDD0E2]">
                  Stack Preview: A Qualifier With <strong className="text-white">500 Season Points</strong> Starts The{' '}
                  <strong className="text-white">{cfg.championship_name || 'Championship'}</strong> With{' '}
                  <strong className="text-white">{sampleChampStack.toLocaleString()} Chips</strong>.
                </div>
              )}

              <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] space-y-2.5">
                <label className="flex items-center gap-2 text-xs text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(cfg.semi_final_enabled)}
                    onChange={e => updateCfg({ semi_final_enabled: e.target.checked })}
                    className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E]"
                  />
                  Enable Playoff Semi-Final Stage (Multi-Stage Qualification)
                </label>
                {cfg.semi_final_enabled && (
                  <div className="max-w-xs">
                    <label className={LABEL_CLS}>Top N Advance To Semi-Final Flights</label>
                    <input
                      type="number"
                      min="2"
                      max="1000"
                      value={cfg.semi_final_qualify_count ?? 36}
                      onChange={e => updateCfg({ semi_final_qualify_count: Math.min(1000, Math.max(2, Number(e.target.value) || 36)) })}
                      className={INPUT_CLS}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 6: SEASON OPERATIONS (2026-12-13) */}
      {section === 'operations' && (
        <div className="space-y-4">
          {isEdit && cfg.rules_locked && (
            <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1054AE]/40">
              <label className={LABEL_CLS}>Scoring Rules Are Locked. Manager PIN To Save Rule Changes</label>
              <input type="password" inputMode="numeric" autoComplete="off" value={form.manager_pin || ''} onChange={e => setForm(prev => ({ ...prev, manager_pin: e.target.value }))} className={`${INPUT_CLS} max-w-[180px]`} />
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={LABEL_CLS}>Who Earns Points</label>
              <select value={cfg.enrollment_mode || 'auto'} onChange={e => updateCfg({ enrollment_mode: e.target.value })} className={INPUT_CLS}>
                {ENROLLMENT_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Non-Member Guest Finishes</label>
              <select value={cfg.guest_rule || 'hold_slot'} onChange={e => updateCfg({ guest_rule: e.target.value })} className={INPUT_CLS} disabled={(cfg.enrollment_mode || 'auto') === 'auto'}>
                {GUEST_RULES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Deal / Chop Points</label>
              <select value={cfg.deal_chop_rule || 'official_order'} onChange={e => updateCfg({ deal_chop_rule: e.target.value })} className={INPUT_CLS}>
                {DEAL_CHOP_RULES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Re-Entries</label>
              <select value={cfg.reentry_rule || 'best_finish_only'} onChange={e => updateCfg({ reentry_rule: e.target.value })} className={INPUT_CLS}>
                {REENTRY_RULES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Field Size Counts</label>
              <select value={cfg.field_size_basis || 'unique_players'} onChange={e => updateCfg({ field_size_basis: e.target.value })} className={INPUT_CLS}>
                {FIELD_SIZE_BASES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={LABEL_CLS}>Max Re-Entries (0 = Any)</label>
                <input type="number" min="0" value={cfg.max_reentries ?? 0} onChange={e => updateCfg({ max_reentries: Math.max(0, Number(e.target.value) || 0) })} className={INPUT_CLS} />
              </div>
              <div>
                <label className={LABEL_CLS}>Freezeout Bonus Pts</label>
                <input type="number" min="0" value={cfg.freezeout_bonus ?? 0} onChange={e => updateCfg({ freezeout_bonus: Math.max(0, Number(e.target.value) || 0) })} className={INPUT_CLS} />
              </div>
            </div>
            <div>
              <label className={LABEL_CLS}>Buy-In Division Ceiling (Events Under, 0 = None)</label>
              <input type="number" min="0" value={cfg.max_buyin_amount ?? 0} onChange={e => updateCfg({ max_buyin_amount: Math.max(0, Number(e.target.value) || 0) })} className={INPUT_CLS} />
              <p className="text-[11px] text-[#8FA6BE] mt-1">Pair With Min Buy-In To Split One Room Into A High Roller League And A Daily Grind League.</p>
            </div>
            <div>
              <label className={LABEL_CLS}>Division Name</label>
              <input value={cfg.division_name || ''} onChange={e => updateCfg({ division_name: e.target.value })} placeholder="Daily Grind" className={INPUT_CLS} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={Boolean(cfg.teams_enabled)} onChange={e => updateCfg({ teams_enabled: e.target.checked })} />
              Team Mode (Squads Roll Up To A Team Leaderboard)
            </label>
            <div>
              <label className={LABEL_CLS}>Max Players Per Team</label>
              <input type="number" min="2" max="10" value={cfg.team_max_size ?? 5} onChange={e => updateCfg({ team_max_size: Math.min(10, Math.max(2, Number(e.target.value) || 5)) })} className={INPUT_CLS} disabled={!cfg.teams_enabled} />
            </div>
            <div>
              <label className={LABEL_CLS}>Team Scores Counted (0 = All)</label>
              <input type="number" min="0" max="10" value={cfg.team_counting_scores ?? 0} onChange={e => updateCfg({ team_counting_scores: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })} className={INPUT_CLS} disabled={!cfg.teams_enabled} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={Boolean(cfg.dues_required_for_championship)} onChange={e => updateCfg({ dues_required_for_championship: e.target.checked })} />
              Paid Dues Required To Qualify For The Final
            </label>
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={cfg.awards_enabled !== false} onChange={e => updateCfg({ awards_enabled: e.target.checked })} />
              Secondary Awards And Monthly Mini-Race
            </label>
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={cfg.public_standings !== false} onChange={e => updateCfg({ public_standings: e.target.checked })} />
              Public Standings (Player Page And Website Embed)
            </label>
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={Boolean(cfg.best_flight_per_day)} onChange={e => updateCfg({ best_flight_per_day: e.target.checked })} />
              Best Flight Per Business Day (Double-Header Rule)
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={LABEL_CLS}>Cash-Game Points Per Hour Played (Hybrid League)</label>
              <input type="number" min="0" value={cfg.cash_points_per_hour ?? 0} onChange={e => updateCfg({ cash_points_per_hour: Math.max(0, Number(e.target.value) || 0) })} className={INPUT_CLS} />
            </div>
            <div>
              <label className={LABEL_CLS}>Max Cash Hours Per Day (0 = Unlimited)</label>
              <input type="number" min="0" max="24" step="0.5" value={cfg.max_cash_hours_per_day ?? 0} onChange={e => updateCfg({ max_cash_hours_per_day: Math.min(24, Math.max(0, Number(e.target.value) || 0)) })} className={INPUT_CLS} />
            </div>
            <div>
              <label className={LABEL_CLS}>Points Per Verified High Hand</label>
              <input type="number" min="0" value={cfg.high_hand_points ?? 0} onChange={e => updateCfg({ high_hand_points: Math.max(0, Number(e.target.value) || 0) })} className={INPUT_CLS} />
            </div>
          </div>
          <p className="text-[11px] text-[#8FA6BE]">Cash-Game And High-Hand Points Come From Checked-In Session Time And Verified High Hands In This Season, Counted Separately From Free Rolls.</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input type="checkbox" checked={Boolean(cfg.dues_included_with_membership)} onChange={e => updateCfg({ dues_included_with_membership: e.target.checked })} />
              Season Dues Included With An Active Room Membership
            </label>
            <div>
              <label className={LABEL_CLS}>Printed Rules Language</label>
              <select value={cfg.rules_language || 'en'} onChange={e => updateCfg({ rules_language: e.target.value })} className={INPUT_CLS}>
                <option value="en">English</option>
                <option value="es">Spanish</option>
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>Player Review Window Before Payouts (Hours)</label>
              <input type="number" min="0" max="336" value={cfg.dispute_window_hours ?? 48} onChange={e => updateCfg({ dispute_window_hours: Math.min(336, Math.max(0, Number(e.target.value) || 0)) })} className={INPUT_CLS} />
            </div>
          </div>

          <div>
            <label className={LABEL_CLS}>Regional Parent Circuit League ID (Optional Feeder Rollup)</label>
            <input
              value={cfg.parent_league_id || ''}
              onChange={e => updateCfg({ parent_league_id: e.target.value.trim() || null })}
              placeholder="Parent Circuit League UUID (Leave Blank For Standalone)"
              className={INPUT_CLS}
            />
          </div>

          {/* Divisions & Wildcards */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1B3753] space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">Divisions &amp; Wildcards</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer py-2">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.divisions_enabled)}
                  onChange={e => updateCfg({ divisions_enabled: e.target.checked })}
                  className="w-4 h-4 rounded border-[#445E77] bg-[#0D192E]"
                />
                Enable Championship &amp; Silver Divisions
              </label>
              <div>
                <label className={LABEL_CLS}>Silver Division Qualifiers</label>
                <input
                  type="number"
                  min="0"
                  max="500"
                  value={cfg.silver_qualify_count ?? 20}
                  onChange={e => updateCfg({ silver_qualify_count: Math.max(0, Number(e.target.value) || 0) })}
                  disabled={!cfg.divisions_enabled}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Wildcard Finale Seats</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={cfg.wildcard_seats ?? 0}
                  onChange={e => updateCfg({ wildcard_seats: Math.max(0, Number(e.target.value) || 0) })}
                  className={INPUT_CLS}
                />
              </div>
            </div>
          </div>

          {/* Open-Field Guest Policy */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1B3753] space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">Open-Field Guest Policy</p>
            <div className="max-w-md">
              <label className={LABEL_CLS}>Guest Entrant Scoring Policy</label>
              <select
                value={cfg.guest_policy || 'allow_all'}
                onChange={e => updateCfg({ guest_policy: e.target.value })}
                className={INPUT_CLS}
              >
                <option value="allow_all">Allow All Entrants (Guests Earn Points)</option>
                <option value="count_field_skip_points">Count Guests In Field Size, Skip Points</option>
                <option value="members_only">Members Only (Exclude Guests)</option>
              </select>
            </div>
          </div>

          {/* Automated Season Ops */}
          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1B3753] space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">Automated Season Ops</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <div>
                <label className={LABEL_CLS}>Auto Reminders (Hours Before, 0 = Off)</label>
                <input
                  type="number"
                  min="0"
                  max="72"
                  value={cfg.automation?.auto_reminders_hours ?? 0}
                  onChange={e => updateCfg({
                    automation: {
                      ...(cfg.automation || {}),
                      auto_reminders_hours: Math.min(72, Math.max(0, Number(e.target.value) || 0)),
                    },
                  })}
                  className={INPUT_CLS}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.automation?.auto_social_recap)}
                  onChange={e => updateCfg({
                    automation: {
                      ...(cfg.automation || {}),
                      auto_social_recap: e.target.checked,
                    },
                  })}
                  className="w-4 h-4 rounded border-[#445E77] bg-[#0D192E]"
                />
                Auto-Post Weekly Social Recap
              </label>
              <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.automation?.auto_cutline_alerts)}
                  onChange={e => updateCfg({
                    automation: {
                      ...(cfg.automation || {}),
                      auto_cutline_alerts: e.target.checked,
                    },
                  })}
                  className="w-4 h-4 rounded border-[#445E77] bg-[#0D192E]"
                />
                Auto-Send Cut-Line Alerts
              </label>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2">
            <p className="text-xs font-semibold text-[#BDD0E2]">League Sponsor (Standings, TV, Poster, Recap Card And Website Widget)</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input value={cfg.sponsor?.name || ''} onChange={e => updateCfg({ sponsor: { ...(cfg.sponsor || {}), name: e.target.value } })} placeholder="Sponsor Name" className={INPUT_CLS} aria-label="Sponsor Name" />
              <input value={cfg.sponsor?.tagline || ''} onChange={e => updateCfg({ sponsor: { ...(cfg.sponsor || {}), tagline: e.target.value } })} placeholder="Tagline (Optional)" className={INPUT_CLS} aria-label="Sponsor Tagline" />
              <input value={cfg.sponsor?.url || ''} onChange={e => updateCfg({ sponsor: { ...(cfg.sponsor || {}), url: e.target.value } })} placeholder="https://Sponsor Website" className={INPUT_CLS} aria-label="Sponsor Website" />
              <input value={cfg.sponsor?.logo_url || ''} onChange={e => updateCfg({ sponsor: { ...(cfg.sponsor || {}), logo_url: e.target.value } })} placeholder="https://Logo Image Link" className={INPUT_CLS} aria-label="Sponsor Logo Link" />
            </div>
          </div>
        </div>
      )}

      {payoutError && (
        <p className="text-xs font-semibold text-[#EF4444]" role="alert" data-testid="payout-ladder-error">{payoutError}</p>
      )}

      {/* Save / Cancel Footer */}
      <div className="flex gap-3 pt-2 border-t border-[#1E3A5F]">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2.5 border border-[#445E77] rounded-lg text-[#A9BDD1] text-sm font-medium hover:bg-[#132240] transition-colors"
        >
          Cancel
        </button>
        <SatinButton
          variant="primary"
          onClick={onSave}
          disabled={submitting || Boolean(payoutError)}
          className="flex-[2] py-2.5 rounded-lg text-sm font-semibold text-white flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : isEdit ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          {isEdit ? 'Save Changes' : 'Create League'}
        </SatinButton>
      </div>
    </div>
  );
}
