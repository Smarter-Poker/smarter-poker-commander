/**
 * SettingsBillingPanel
 * Dynamically loaded (ssr: false) on the "Time Billing & Comps" tab of
 * /commander/settings so initial First-Load JS stays well under budget.
 *
 * Includes:
 *  - Membership Plans & Public Visibility
 *  - Time Billing & Per-Game Comp / Time Overrides
 *  - Pit Integrity Timers & Rathole Auto-Lock Window (P4-08)
 *  - Happy Hour & Off-Peak Yield Rules Staff Editor (P4-12)
 *  - Bulk Time Packages
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Plus, X as XIcon, Zap, Timer, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

const VenueRewardRules = dynamic(
  () => import('../members/VenueRewards').then((m) => m.VenueRewardRules),
  { ssr: false },
);

const YIELD_DAY_OPTIONS = [
  { day: 0, label: 'Sun' },
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
];

function gameCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeRuleRow(raw, idx) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const days = Array.isArray(src.days_of_week) && src.days_of_week.length > 0
    ? src.days_of_week.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [1, 2, 3, 4];
  return {
    id: String(src.id || `yield_rule_${Date.now()}_${idx + 1}`),
    name: String(src.name || `Happy Hour Rule ${idx + 1}`),
    enabled: src.enabled !== false,
    days_of_week: days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6],
    start_hour: Number.isFinite(Number(src.start_hour)) ? Math.max(0, Math.min(23, Math.trunc(Number(src.start_hour)))) : 10,
    end_hour: Number.isFinite(Number(src.end_hour)) ? Math.max(0, Math.min(24, Math.trunc(Number(src.end_hour)))) : 16,
    max_occupancy_pct: Number.isFinite(Number(src.max_occupancy_pct)) ? Math.max(0, Math.min(100, Number(src.max_occupancy_pct))) : 60,
    seat_fee_discount_pct: Number.isFinite(Number(src.seat_fee_discount_pct)) ? Math.max(0, Math.min(100, Number(src.seat_fee_discount_pct))) : 50,
    early_bird_free_seats: Number.isFinite(Number(src.early_bird_free_seats)) ? Math.max(0, Math.min(10, Math.trunc(Number(src.early_bird_free_seats)))) : 2,
    comp_multiplier: Number.isFinite(Number(src.comp_multiplier)) ? Math.max(1, Math.min(5, Number(src.comp_multiplier))) : 2,
    badge_label: String(src.badge_label || '50% Off Happy Hour + 2x Comps'),
  };
}

export default function SettingsBillingPanel({
  venueId,
  venueName = '',
  settings,
  controlsDisabled,
  canManageSettings,
  settingsLoaded,
  gameChoices,
  handleChange,
  SettingNumber,
}) {
  const [pitLimits, setPitLimits] = useState({
    rathole_lock_minutes: settings?.rathole_lock_minutes ?? 120,
    third_man_walking_meal_minutes: settings?.third_man_walking_meal_minutes ?? 30,
    third_man_walking_limit_minutes: settings?.third_man_walking_limit_minutes ?? 12,
  });
  const [pitSaving, setPitSaving] = useState(false);
  const [pitNotice, setPitNotice] = useState(null);

  const [yieldRules, setYieldRules] = useState([]);
  const [yieldStatus, setYieldStatus] = useState(null);
  const [yieldLoading, setYieldLoading] = useState(false);
  const [yieldSaving, setYieldSaving] = useState(false);
  const [yieldNotice, setYieldNotice] = useState(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash.replace(/^#/, '');
    if (hash === 'time-packages') {
      const target = document.getElementById('time-packages');
      if (target) target.scrollIntoView({ block: 'start' });
    }
  }, []);

  useEffect(() => {
    setPitLimits((prev) => ({
      rathole_lock_minutes:
        settings?.rathole_lock_minutes !== undefined && settings?.rathole_lock_minutes !== null
          ? Number(settings.rathole_lock_minutes)
          : prev.rathole_lock_minutes,
      third_man_walking_meal_minutes:
        settings?.third_man_walking_meal_minutes !== undefined && settings?.third_man_walking_meal_minutes !== null
          ? Number(settings.third_man_walking_meal_minutes)
          : prev.third_man_walking_meal_minutes,
      third_man_walking_limit_minutes:
        settings?.third_man_walking_limit_minutes !== undefined && settings?.third_man_walking_limit_minutes !== null
          ? Number(settings.third_man_walking_limit_minutes)
          : prev.third_man_walking_limit_minutes,
    }));
  }, [
    settings?.rathole_lock_minutes,
    settings?.third_man_walking_meal_minutes,
    settings?.third_man_walking_limit_minutes,
  ]);

  const loadYieldAndPitSettings = useCallback(async () => {
    if (!venueId) return;
    setYieldLoading(true);
    try {
      const [yieldRes, settingsRes] = await Promise.all([
        commanderFetch(`/api/commander/venues/${encodeURIComponent(venueId)}/active-yield`),
        commanderFetch('/api/commander/settings'),
      ]);
      const [yieldJson, settingsJson] = await Promise.all([
        readJson(yieldRes),
        readJson(settingsRes),
      ]);
      const settingsData = settingsRes?.ok && settingsJson?.success ? asObject(apiData(settingsJson)) : {};
      if (settingsData.rathole_lock_minutes !== undefined && settingsData.rathole_lock_minutes !== null) {
        setPitLimits((prev) => ({
          ...prev,
          rathole_lock_minutes: Number(settingsData.rathole_lock_minutes),
          third_man_walking_meal_minutes:
            settingsData.third_man_walking_meal_minutes != null
              ? Number(settingsData.third_man_walking_meal_minutes)
              : prev.third_man_walking_meal_minutes,
          third_man_walking_limit_minutes:
            settingsData.third_man_walking_limit_minutes != null
              ? Number(settingsData.third_man_walking_limit_minutes)
              : prev.third_man_walking_limit_minutes,
        }));
      }
      if (yieldRes?.ok && yieldJson?.success) {
        const yd = asObject(apiData(yieldJson));
        setYieldStatus(yd);
        const rawList = Array.isArray(settingsData.yield_pricing_rules)
          ? settingsData.yield_pricing_rules
          : Array.isArray(yd.yield_pricing_rules)
            ? yd.yield_pricing_rules
            : asArray(yd.active_promotions);
        setYieldRules(rawList.map(normalizeRuleRow));
      } else if (Array.isArray(settingsData.yield_pricing_rules)) {
        setYieldRules(settingsData.yield_pricing_rules.map(normalizeRuleRow));
      }
    } catch {
      // Non-fatal: defaults remain editable
    } finally {
      setYieldLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadYieldAndPitSettings();
  }, [loadYieldAndPitSettings]);

  const updatePitField = (key, rawVal, min, max) => {
    const parsed = Math.max(min, Math.min(max, Math.round(Number(rawVal) || 0)));
    setPitLimits((prev) => ({ ...prev, [key]: parsed }));
    if (typeof handleChange === 'function') {
      handleChange(key, parsed);
    }
  };

  const handleSavePitLimits = async () => {
    if (!canManageSettings || pitSaving) return;
    setPitSaving(true);
    setPitNotice(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rathole_lock_minutes: pitLimits.rathole_lock_minutes,
          third_man_walking_meal_minutes: pitLimits.third_man_walking_meal_minutes,
          third_man_walking_limit_minutes: pitLimits.third_man_walking_limit_minutes,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Save Pit Timer And Rathole Limits');
        setPitNotice({ type: 'error', text: msg });
        return;
      }
      broadcastChange('settings');
      setPitNotice({ type: 'success', text: 'Pit Timer & Rathole Limits Saved' });
    } catch {
      setPitNotice({ type: 'error', text: 'Network Error Saving Pit Timer & Rathole Limits' });
    } finally {
      setPitSaving(false);
    }
  };

  const handleAddYieldRule = () => {
    setYieldRules((prev) => [
      ...prev,
      normalizeRuleRow(
        {
          id: `yield_rule_${Date.now()}`,
          name: `Off-Peak Rule ${prev.length + 1}`,
          enabled: true,
          days_of_week: [1, 2, 3, 4],
          start_hour: 10,
          end_hour: 16,
          max_occupancy_pct: 60,
          seat_fee_discount_pct: 50,
          early_bird_free_seats: 2,
          comp_multiplier: 2,
          badge_label: '50% Off Seat Fee + 2x Comps',
        },
        prev.length,
      ),
    ]);
  };

  const updateYieldRule = (idx, patch) => {
    setYieldRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const toggleYieldRuleDay = (idx, dayNum) => {
    setYieldRules((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const has = r.days_of_week.includes(dayNum);
        const nextDays = has
          ? r.days_of_week.filter((d) => d !== dayNum)
          : [...r.days_of_week, dayNum].sort((a, b) => a - b);
        return { ...r, days_of_week: nextDays.length > 0 ? nextDays : [dayNum] };
      }),
    );
  };

  const handleSaveYieldRules = async () => {
    if (!venueId || !canManageSettings || yieldSaving) return;
    setYieldSaving(true);
    setYieldNotice(null);
    try {
      const res = await commanderFetch(`/api/commander/venues/${encodeURIComponent(venueId)}/active-yield`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ yield_pricing_rules: yieldRules }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Save Happy Hour & Yield Pricing Rules');
        setYieldNotice({ type: 'error', text: msg });
        return;
      }
      const saved = asArray(apiData(json)?.yield_pricing_rules);
      if (saved.length > 0 || yieldRules.length === 0) {
        setYieldRules(saved.map(normalizeRuleRow));
      }
      broadcastChange('settings');
      setYieldNotice({ type: 'success', text: 'Happy Hour & Off-Peak Yield Rules Saved' });
      await loadYieldAndPitSettings();
    } catch {
      setYieldNotice({ type: 'error', text: 'Network Error Saving Yield Pricing Rules' });
    } finally {
      setYieldSaving(false);
    }
  };

  return (
    <>
      {venueId && <VenueRewardRules key={venueId} venueId={venueId} venueName={venueName} />}

      {/* Membership Plans & Public Listing Controls */}
      <section className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <h2 className="font-semibold text-white">Membership Plans &amp; Public Visibility</h2>
        </div>
        <div className="divide-y divide-[#445E77]">
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Paid Access Memberships</p>
              <p className="text-sm text-[#BDD0E2]">Turn Off For Free Home Games Or Charity Rooms Without Paid Passes</p>
            </div>
            <div className="flex gap-1.5">
              {[
                { val: true, label: 'Enabled' },
                { val: false, label: 'Off' },
              ].map((opt) => (
                <SatinChip
                  key={opt.label}
                  selected={(settings.paid_memberships_enabled !== false) === opt.val}
                  onClick={() => {
                    handleChange('paid_memberships_enabled', opt.val);
                    if (opt.val === false && settings.publish_membership_plans === true) {
                      handleChange('publish_membership_plans', false);
                    }
                  }}
                  disabled={controlsDisabled}
                  aria-pressed={(settings.paid_memberships_enabled !== false) === opt.val}
                  className="min-h-[44px] px-4 text-sm font-medium"
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Publish Plans On Public Venue Page</p>
              <p className="text-sm text-[#BDD0E2]">
                {settings.paid_memberships_enabled === false
                  ? 'Enable Paid Access Memberships Above To Publish Plans Publicly'
                  : 'Opt-In Display Of Active Plan Prices And Perks On Poker Near Me'}
              </p>
            </div>
            <div className="flex gap-1.5">
              {[
                { val: true, label: 'Published' },
                { val: false, label: 'Private' },
              ].map((opt) => (
                <SatinChip
                  key={opt.label}
                  selected={(settings.paid_memberships_enabled !== false && settings.publish_membership_plans === true) === opt.val}
                  onClick={() => handleChange('publish_membership_plans', opt.val)}
                  disabled={controlsDisabled || settings.paid_memberships_enabled === false}
                  aria-pressed={(settings.paid_memberships_enabled !== false && settings.publish_membership_plans === true) === opt.val}
                  className="min-h-[44px] px-4 text-sm font-medium"
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Time Billing & Per-Game Overrides */}
      <section className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-3">
            <h2 className="font-semibold text-white">Time Billing &amp; Comps</h2>
          </div>
        </div>
        <div className="divide-y divide-[#445E77]">
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Venue Type</p>
              <p className="text-sm text-[#BDD0E2]">Texas = Prepaid Time, Charity = No Time Billing</p>
            </div>
            <div className="flex gap-1.5">
              {['texas', 'charity'].map((t) => (
                <SatinChip
                  key={t}
                  selected={settings.venue_type === t}
                  onClick={() => handleChange('venue_type', t)}
                  disabled={controlsDisabled}
                  aria-pressed={settings.venue_type === t}
                  className="min-h-[44px] px-4 text-sm font-medium capitalize"
                >
                  {t}
                </SatinChip>
              ))}
            </div>
          </div>
          <SettingNumber
            label="Time Rate ($/Hour)"
            description="Hourly Rate Charged For Table Time"
            value={settings.time_billing_rate}
            onChange={(v) => handleChange('time_billing_rate', v)}
            min={0}
            max={500}
            disabled={controlsDisabled || settings.venue_type !== 'texas'}
          />
          <SettingNumber
            label="Auto-Comp Rate ($/Hour)"
            description="Comps Earned Per Hour Of Play"
            value={settings.auto_comp_rate}
            onChange={(v) => handleChange('auto_comp_rate', v)}
            min={0}
            max={100}
            step={0.25}
            disabled={controlsDisabled}
          />

          {/* Per-Game Rate Overrides */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-white">Per-Game Comp &amp; Time Overrides</p>
                <p className="text-xs text-[#BDD0E2]">Override Flat Room Rates For Specific Games Or Stakes</p>
              </div>
              {canManageSettings && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={!settingsLoaded}
                  onClick={() => {
                    const next = [
                      ...settings.game_rate_overrides,
                      {
                        id: `ovr-${Date.now()}`,
                        game: 'PLO',
                        stakes: '2/5',
                        time_rate: settings.time_billing_rate,
                        comp_rate: settings.auto_comp_rate,
                      },
                    ];
                    handleChange('game_rate_overrides', next);
                  }}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Override
                </SatinButton>
              )}
            </div>
            {settings.game_rate_overrides.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">No Per-Game Overrides Configured. All Games Use Default Rates.</p>
            ) : (
              <div className="space-y-2">
                {settings.game_rate_overrides.map((ovr, idx) => (
                  <div key={ovr.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
                    <div>
                      <label htmlFor={`ovr-game-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Game</label>
                      <select
                        id={`ovr-game-${idx}`}
                        value={gameCode(ovr.game)}
                        disabled={controlsDisabled}
                        aria-label="Override Game"
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], game: e.target.value };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5"
                      >
                        {[...new Set([...gameChoices.map((g) => g.code), gameCode(ovr.game)].filter(Boolean))].map((code) => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`ovr-stakes-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Stakes</label>
                      <input
                        id={`ovr-stakes-${idx}`}
                        type="text"
                        value={ovr.stakes}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], stakes: e.target.value };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5"
                      />
                    </div>
                    <div>
                      <label htmlFor={`ovr-time-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Time $/Hr</label>
                      <input
                        id={`ovr-time-${idx}`}
                        type="number"
                        min={0}
                        max={500}
                        value={ovr.time_rate}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], time_rate: Number(e.target.value) || 0 };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5 text-center"
                      />
                    </div>
                    <div>
                      <label htmlFor={`ovr-comp-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Comp $/Hr</label>
                      <input
                        id={`ovr-comp-${idx}`}
                        type="number"
                        min={0}
                        max={100}
                        step={0.25}
                        value={ovr.comp_rate}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], comp_rate: Number(e.target.value) || 0 };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5 text-center"
                      />
                    </div>
                    <SatinButton
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={controlsDisabled}
                      onClick={() =>
                        handleChange(
                          'game_rate_overrides',
                          settings.game_rate_overrides.filter((item) => item.id !== ovr.id),
                        )
                      }
                      aria-label="Remove Override"
                      className="min-h-[44px] px-3 text-xs font-semibold justify-center"
                    >
                      Remove
                    </SatinButton>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Pit Integrity: Rathole Auto-Lock & Third-Man-Walking Timers (P4-08) */}
      <SatinPanel as="section" depth="raised" data-testid="settings-pit-rathole-section" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77] pb-3">
          <div className="flex items-center gap-2">
            <Timer className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h2 className="font-semibold text-white">Pit Timers &amp; Rathole Auto-Lock</h2>
              <p className="text-xs text-[#BDD0E2]">
                Configure Minimum Re-Entry Stack Lock Window And Third-Man-Walking Absent-Seat Limits
              </p>
            </div>
          </div>
          {canManageSettings && (
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={controlsDisabled || pitSaving}
              onClick={handleSavePitLimits}
              data-testid="save-pit-rathole-limits-btn"
              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
            >
              {pitSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {pitSaving ? 'Saving...' : 'Save Pit & Rathole Limits'}
            </SatinButton>
          )}
        </div>

        {pitNotice && (
          <div
            role={pitNotice.type === 'error' ? 'alert' : 'status'}
            className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center gap-2 ${
              pitNotice.type === 'error'
                ? 'border-[#EF4444] text-[#EF4444] bg-[#040D18]'
                : 'border-[#1054AE] text-[#F2F7FF] bg-[#040D18]'
            }`}
          >
            {pitNotice.type === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{pitNotice.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
            <label htmlFor="setting-rathole-lock-minutes" className="text-xs font-semibold text-white block mb-1">
              Rathole Lock Window (Minutes)
            </label>
            <p className="text-[11px] text-[#9FB3C8] mb-2">Default 120 Minutes (Set 0 To Disable)</p>
            <input
              id="setting-rathole-lock-minutes"
              type="number"
              min={0}
              max={1440}
              value={pitLimits.rathole_lock_minutes}
              disabled={controlsDisabled}
              onChange={(e) => updatePitField('rathole_lock_minutes', e.target.value, 0, 1440)}
              className="cmd-input w-full min-h-[44px] text-sm text-center"
            />
          </div>

          <div className="bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
            <label htmlFor="setting-tmw-meal-minutes" className="text-xs font-semibold text-white block mb-1">
              Standard Break Limit (Minutes)
            </label>
            <p className="text-[11px] text-[#9FB3C8] mb-2">Away Seats #1 And #2 (Default 30 Minutes)</p>
            <input
              id="setting-tmw-meal-minutes"
              type="number"
              min={3}
              max={180}
              value={pitLimits.third_man_walking_meal_minutes}
              disabled={controlsDisabled}
              onChange={(e) => updatePitField('third_man_walking_meal_minutes', e.target.value, 3, 180)}
              className="cmd-input w-full min-h-[44px] text-sm text-center"
            />
          </div>

          <div className="bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
            <label htmlFor="setting-tmw-limit-minutes" className="text-xs font-semibold text-white block mb-1">
              Third-Man-Walking Limit (Minutes)
            </label>
            <p className="text-[11px] text-[#9FB3C8] mb-2">Away Seat #3+ Pick-Up Timer (Default 12 Minutes)</p>
            <input
              id="setting-tmw-limit-minutes"
              type="number"
              min={3}
              max={180}
              value={pitLimits.third_man_walking_limit_minutes}
              disabled={controlsDisabled}
              onChange={(e) => updatePitField('third_man_walking_limit_minutes', e.target.value, 3, 180)}
              className="cmd-input w-full min-h-[44px] text-sm text-center"
            />
          </div>
        </div>
      </SatinPanel>

      {/* Happy Hour & Off-Peak Yield Rules Staff Editor (P4-12) */}
      <SatinPanel as="section" depth="raised" data-testid="settings-yield-rules-section" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77] pb-3">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#F2F7FF]" />
            <div>
              <h2 className="font-semibold text-white">Happy Hour &amp; Off-Peak Yield Rules</h2>
              <p className="text-xs text-[#BDD0E2]">
                Automatic Seat-Fee Discounts, Early-Bird Free Seats, And 2x Comp Multipliers Below Floor Occupancy Thresholds
              </p>
            </div>
          </div>
          {canManageSettings && (
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={controlsDisabled || yieldSaving}
                onClick={handleAddYieldRule}
                data-testid="add-yield-rule-btn"
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Yield Rule
              </SatinButton>
              <SatinButton
                type="button"
                variant="primary"
                size="sm"
                disabled={controlsDisabled || yieldSaving}
                onClick={handleSaveYieldRules}
                data-testid="save-yield-rules-btn"
                className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
              >
                {yieldSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {yieldSaving ? 'Saving...' : 'Save Yield Rules'}
              </SatinButton>
            </div>
          )}
        </div>

        {yieldStatus && (
          <div className="text-xs text-[#BDD0E2] flex flex-wrap items-center gap-2">
            <span>
              Live Cash Floor Occupancy: <strong className="text-white">{asNumber(yieldStatus.occupancy_pct, 0)}%</strong>
            </span>
            {yieldStatus.is_yield_active && yieldStatus.badge_label && (
              <span className="px-2.5 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF] font-bold">
                Active Now: {yieldStatus.badge_label}
              </span>
            )}
          </div>
        )}

        {yieldNotice && (
          <div
            role={yieldNotice.type === 'error' ? 'alert' : 'status'}
            className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center gap-2 ${
              yieldNotice.type === 'error'
                ? 'border-[#EF4444] text-[#EF4444] bg-[#040D18]'
                : 'border-[#1054AE] text-[#F2F7FF] bg-[#040D18]'
            }`}
          >
            {yieldNotice.type === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{yieldNotice.text}</span>
          </div>
        )}

        {yieldLoading ? (
          <div className="py-6 text-center text-xs text-[#9FB3C8] flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading Yield Pricing Rules...</span>
          </div>
        ) : yieldRules.length === 0 ? (
          <div className="p-5 text-center bg-[#040D18] rounded-lg border border-[#445E77]">
            <p className="text-sm text-[#BDD0E2]">No Happy Hour Or Off-Peak Yield Rules Configured</p>
            <p className="text-xs text-[#9FB3C8] mt-1">
              Add A Rule To Discount Hourly Seat Fees Or Multiply Auto-Comps During Off-Peak Hours
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {yieldRules.map((rule, idx) => (
              <SatinPanel key={rule.id || idx} depth="inset" className="p-3.5 rounded-xl space-y-3 border border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={rule.name}
                    disabled={controlsDisabled}
                    aria-label={`Yield Rule ${idx + 1} Name`}
                    placeholder="Rule Name"
                    onChange={(e) => updateYieldRule(idx, { name: e.target.value })}
                    className="cmd-input flex-1 min-w-[180px] min-h-[44px] text-sm font-semibold"
                  />
                  <div className="flex items-center gap-1.5">
                    <SatinChip
                      selected={rule.enabled !== false}
                      disabled={controlsDisabled}
                      onClick={() => updateYieldRule(idx, { enabled: rule.enabled === false })}
                      className="min-h-[44px] px-3 text-xs font-bold"
                    >
                      {rule.enabled !== false ? 'Enabled' : 'Paused'}
                    </SatinChip>
                    <SatinButton
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={controlsDisabled}
                      aria-label={`Remove Yield Rule ${idx + 1}`}
                      onClick={() => setYieldRules((prev) => prev.filter((_, i) => i !== idx))}
                      className="min-h-[44px] px-3 text-xs font-bold"
                    >
                      Remove
                    </SatinButton>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Yield Rule ${idx + 1} Days`}>
                  {YIELD_DAY_OPTIONS.map((d) => (
                    <SatinChip
                      key={d.day}
                      selected={rule.days_of_week.includes(d.day)}
                      disabled={controlsDisabled}
                      onClick={() => toggleYieldRuleDay(idx, d.day)}
                      className="min-h-[44px] px-2.5 text-xs font-semibold"
                    >
                      {d.label}
                    </SatinChip>
                  ))}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  <div>
                    <label htmlFor={`yr-start-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Start Hour (0-23)</label>
                    <input
                      id={`yr-start-${idx}`}
                      type="number"
                      min={0}
                      max={23}
                      value={rule.start_hour}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { start_hour: Math.max(0, Math.min(23, Math.trunc(Number(e.target.value) || 0))) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                  <div>
                    <label htmlFor={`yr-end-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">End Hour (0-24)</label>
                    <input
                      id={`yr-end-${idx}`}
                      type="number"
                      min={0}
                      max={24}
                      value={rule.end_hour}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { end_hour: Math.max(0, Math.min(24, Math.trunc(Number(e.target.value) || 0))) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                  <div>
                    <label htmlFor={`yr-occ-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Max Occupancy %</label>
                    <input
                      id={`yr-occ-${idx}`}
                      type="number"
                      min={0}
                      max={100}
                      value={rule.max_occupancy_pct}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { max_occupancy_pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                  <div>
                    <label htmlFor={`yr-disc-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Seat Discount %</label>
                    <input
                      id={`yr-disc-${idx}`}
                      type="number"
                      min={0}
                      max={100}
                      value={rule.seat_fee_discount_pct}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { seat_fee_discount_pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                  <div>
                    <label htmlFor={`yr-eb-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Early-Bird Seats</label>
                    <input
                      id={`yr-eb-${idx}`}
                      type="number"
                      min={0}
                      max={10}
                      value={rule.early_bird_free_seats}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { early_bird_free_seats: Math.max(0, Math.min(10, Math.trunc(Number(e.target.value) || 0))) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                  <div>
                    <label htmlFor={`yr-mult-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Comp Multiplier</label>
                    <input
                      id={`yr-mult-${idx}`}
                      type="number"
                      min={1}
                      max={5}
                      step={0.25}
                      value={rule.comp_multiplier}
                      disabled={controlsDisabled}
                      onChange={(e) => updateYieldRule(idx, { comp_multiplier: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })}
                      className="cmd-input w-full min-h-[44px] text-xs text-center"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor={`yr-badge-${idx}`} className="text-[11px] text-[#BDD0E2] block mb-1">Lobby &amp; Hub Badge Label</label>
                  <input
                    id={`yr-badge-${idx}`}
                    type="text"
                    value={rule.badge_label}
                    disabled={controlsDisabled}
                    placeholder="50% Off Happy Hour + 2x Comps"
                    onChange={(e) => updateYieldRule(idx, { badge_label: e.target.value })}
                    className="cmd-input w-full min-h-[44px] text-xs"
                  />
                </div>
              </SatinPanel>
            ))}
          </div>
        )}
      </SatinPanel>

      {/* Bulk Time Packages */}
      <section id="time-packages" className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-3">
            <div className="flex-1">
              <h2 className="font-semibold text-white">Bulk Time Packages</h2>
              <p className="text-xs text-[#BDD0E2]">Deals For Players Who Buy Time In Bulk</p>
            </div>
            {canManageSettings && (
              <SatinButton
                variant="primary"
                size="sm"
                disabled={!settingsLoaded}
                onClick={() => {
                  const pkgs = [...(settings.bulk_time_packages || [])];
                  pkgs.push({
                    id: `pkg-${Date.now()}`,
                    name: `Package ${pkgs.length + 1}`,
                    hours: 5,
                    price: 50,
                    active: true,
                  });
                  handleChange('bulk_time_packages', pkgs);
                }}
                className="min-h-[44px] px-3 text-xs font-medium"
              >
                + Add Package
              </SatinButton>
            )}
          </div>
        </div>
        <div className="divide-y divide-[#445E77]">
          {(!settings.bulk_time_packages || settings.bulk_time_packages.length === 0) ? (
            <div className="p-6 text-center">
              <p className="text-sm text-[#BDD0E2]">No Bulk Packages Configured</p>
              <p className="text-xs text-[#9FB3C8] mt-1">Add Packages For Discounted Bulk Time Purchases</p>
            </div>
          ) : (
            settings.bulk_time_packages.map((pkg, idx) => (
              <div key={pkg.id || idx} className="p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={pkg.name}
                    placeholder={`Package ${idx + 1}`}
                    aria-label={`Package ${idx + 1} Name`}
                    onChange={(e) => {
                      const pkgs = [...settings.bulk_time_packages];
                      pkgs[idx] = { ...pkgs[idx], name: e.target.value };
                      handleChange('bulk_time_packages', pkgs);
                    }}
                    disabled={controlsDisabled}
                    className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                  />
                  <SatinButton
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      const pkgs = settings.bulk_time_packages.filter((_, i) => i !== idx);
                      handleChange('bulk_time_packages', pkgs);
                    }}
                    disabled={controlsDisabled}
                    aria-label="Remove Package"
                    className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                  >
                    <XIcon className="w-4 h-4" />
                  </SatinButton>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor={`pkg-hours-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Hours</label>
                    <input
                      id={`pkg-hours-${idx}`}
                      type="number"
                      value={pkg.hours}
                      min={1}
                      max={500}
                      onChange={(e) => {
                        const pkgs = [...settings.bulk_time_packages];
                        const parsed = parseInt(e.target.value, 10);
                        pkgs[idx] = { ...pkgs[idx], hours: Number.isFinite(parsed) ? Math.max(1, Math.min(500, parsed)) : 1 };
                        handleChange('bulk_time_packages', pkgs);
                      }}
                      disabled={controlsDisabled}
                      className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor={`pkg-price-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Price ($)</label>
                    <input
                      id={`pkg-price-${idx}`}
                      type="number"
                      value={pkg.price}
                      min={0}
                      max={50000}
                      step={0.01}
                      onChange={(e) => {
                        const pkgs = [...settings.bulk_time_packages];
                        const parsed = parseFloat(e.target.value);
                        pkgs[idx] = { ...pkgs[idx], price: Number.isFinite(parsed) ? Math.max(0, Math.min(50000, parsed)) : 0 };
                        handleChange('bulk_time_packages', pkgs);
                      }}
                      disabled={controlsDisabled}
                      className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <p className="text-xs text-[#BDD0E2] block mb-1">Per Hour</p>
                    <div className="px-2 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-center font-mono">
                      <span
                        className={
                          pkg.hours > 0 && pkg.price / pkg.hours < settings.time_billing_rate
                            ? 'text-[#F2F7FF]'
                            : 'text-[#BDD0E2]'
                        }
                      >
                        ${pkg.hours > 0 ? (pkg.price / pkg.hours).toFixed(2) : '0.00'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}
