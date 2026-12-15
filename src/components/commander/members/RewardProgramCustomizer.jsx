import { Award, Check, RotateCcw, Sparkles } from 'lucide-react';
import {
  DEFAULT_REWARD_RULES,
  DEFAULT_TIER_COLORS,
  REWARD_TEMPLATES,
  REWARD_RESET_CADENCES,
  buildRewardRulesFromTemplate,
  buildRewardRulesPayload,
  computeHoursRequired,
  getActiveRewardTierFields,
  getRewardTemplate,
} from '../../../lib/commander/venueRewards';
import { normalizeSdColor } from '../../../lib/commander/sdPalette';
import PlayerPersonaSimulator from './PlayerPersonaSimulator';
import { SatinButton } from '../shared/Satin';
import SdSwatchPicker from '../shared/SdSwatchPicker';

export { buildRewardRulesPayload };

const fieldStyle = 'w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white';

const CADENCE_OPTIONS = [
  { value: 'lifetime', label: 'Lifetime (Never Resets)' },
  { value: 'annual', label: 'Annual (Resets Jan 1)' },
  { value: 'quarterly', label: 'Quarterly (Every 3 Months)' },
  { value: 'monthly', label: 'Monthly (Resets 1st Of Month)' },
];

// Each tier is a solid-middle satin plate with slight top/bottom edge shading only.
export const TIER_PLATE = {
  Standard: { background: 'var(--sd-control)', color: '#BDD0E2' },
  Gold: { background: 'linear-gradient(180deg, #4b6886 0%, #243e5a 7%, #142b44 13%, #132941 50%, #10243a 85%, #274463 95%, #162e49 100%)', color: '#F2F7FF' },
  Platinum: { background: 'linear-gradient(180deg, #748da6 0%, #435b73 7%, #2a4159 13%, #283f56 50%, #23384d 85%, #46607a 95%, #2c445c 100%)', color: '#F2F7FF' },
  VIP: { background: 'var(--sd-cobalt)', color: '#FFFFFF' },
  Tier5: { background: 'linear-gradient(180deg, #1b4d8e 0%, #0d3a73 12%, #0a2d5a 50%, #082348 88%, #104282 100%)', color: '#FFFFFF' },
};

export function TierPlate({ tier, label, detail, subdetail, perk, accentColor }) {
  const plate = TIER_PLATE[tier] || TIER_PLATE.Standard;
  const isDarkPlate = tier !== 'Standard';
  const displayName = (typeof label === 'string' && label.trim()) ? label.trim() : tier;
  const safeAccent = accentColor ? normalizeSdColor(accentColor, '#1054AE') : null;
  return (
    <li
      className="min-w-0 rounded-md border border-[#445E77] px-3 py-2 text-center"
      data-dark-surface={isDarkPlate ? '' : undefined}
      style={{
        background: plate.background,
        boxShadow: 'var(--sd-key-depth)',
        color: isDarkPlate ? plate.color : 'var(--sd-text, #BDD0E2)',
        ...(safeAccent ? { borderTopWidth: 3, borderTopColor: safeAccent } : {}),
      }}
    >
      <span
        className="block truncate text-lg font-bold uppercase tracking-wider"
        style={{
          fontFamily: 'var(--sd-type)',
          textShadow: isDarkPlate ? '0 1px 0 #01050D' : 'var(--sd-text-shadow, 0 1px 0 #01050D)',
        }}
      >
        {displayName}
      </span>
      {detail && <span className="block text-xs font-semibold">{detail}</span>}
      {subdetail && <span className="block text-[11px] opacity-85">{subdetail}</span>}
      {perk && <span className="mt-1 block line-clamp-2 text-[11px] opacity-90">{perk}</span>}
    </li>
  );
}

function pointsLabel(value) {
  const points = Number(value);
  return Number.isFinite(points) && points > 0 ? `${points.toLocaleString()} Points` : null;
}

export function TierLadder({ rules }) {
  const merged = { ...DEFAULT_REWARD_RULES, ...(rules || {}) };
  const activeFields = getActiveRewardTierFields(merged.tier_count);
  const gridClass = activeFields.length >= 5
    ? 'grid-cols-2 sm:grid-cols-5'
    : activeFields.length === 3
      ? 'grid-cols-1 sm:grid-cols-3'
      : 'grid-cols-2 sm:grid-cols-4';
  return (
    <ol aria-label="Rewards Tier Ladder" className={`grid ${gridClass} gap-2`}>
      {activeFields.map((f) => {
        const hrs = f.pointsKey
          ? computeHoursRequired(merged[f.pointsKey], merged.points_per_hour, merged.promo_multiplier)
          : null;
        return (
          <TierPlate
            key={f.tier}
            tier={f.tier}
            label={merged[f.labelKey] || f.defaultLabel}
            detail={f.pointsKey ? pointsLabel(merged[f.pointsKey]) : 'Starting Tier'}
            subdetail={hrs !== null ? `~${hrs} Hrs Play` : null}
            perk={merged[f.perkKey] || ''}
            accentColor={merged[f.colorKey] || DEFAULT_TIER_COLORS[f.colorKey]}
          />
        );
      })}
    </ol>
  );
}

export default function RewardProgramCustomizer({
  rules,
  onChange,
  disabled = false,
  showEnableToggle = true,
  showTierLadder = true,
}) {
  const active = { ...DEFAULT_REWARD_RULES, ...(rules || {}) };
  const activeTierFields = getActiveRewardTierFields(active.tier_count);
  const activeTemplate = getRewardTemplate(active.template_key || 'classic_club');

  function updateField(key, value) {
    if (disabled) return;
    onChange({ ...active, [key]: value });
  }

  function applyTemplate(template) {
    if (disabled) return;
    onChange({
      ...active,
      ...template.rules,
      enabled: showEnableToggle ? active.enabled : true,
    });
  }

  function resetToTemplateDefaults() {
    if (disabled) return;
    const fresh = buildRewardRulesFromTemplate(activeTemplate.key);
    onChange({
      ...active,
      ...fresh,
      enabled: showEnableToggle ? active.enabled : true,
    });
  }

  function setTierCount(count) {
    if (disabled) return;
    const next = { ...active, tier_count: count };
    if (count >= 4) {
      const platPts = Number(next.platinum_points) || 250;
      const curVip = Number(next.vip_points) || 0;
      if (curVip <= platPts) {
        next.vip_points = Math.min(1000000000, Math.max(500, platPts * 2));
      }
    }
    if (count === 5) {
      const vipPts = Number(next.vip_points) || 500;
      const curT5 = Number(next.tier5_points) || 0;
      if (curT5 <= vipPts) {
        next.tier5_points = Math.min(1000000000, vipPts * 2);
      }
    }
    onChange(next);
  }

  // Preview a mid-progression member card (Tier 2 in 3-tier mode, Tier 3 in 4-5 tier mode)
  // so owners always see a realistic active tier + progress bar toward the next tier.
  const previewIdx = activeTierFields.length <= 3 ? 1 : 2;
  const previewTierField = activeTierFields[Math.min(previewIdx, activeTierFields.length - 1)] || activeTierFields[1];
  const previewNextField = activeTierFields[Math.min(previewIdx + 1, activeTierFields.length - 1)];
  const hasPreviewNext = previewNextField && previewNextField.tier !== previewTierField.tier;
  const previewPoints = previewTierField?.pointsKey ? Number(active[previewTierField.pointsKey] || 100) : 100;
  const previewNextPoints = hasPreviewNext && previewNextField?.pointsKey
    ? Number(active[previewNextField.pointsKey] || previewPoints + 100)
    : previewPoints;
  const previewRemaining = Math.max(0, previewNextPoints - previewPoints);
  const previewHoursLeft = computeHoursRequired(previewRemaining, active.points_per_hour, active.promo_multiplier);
  const previewProgressPct = hasPreviewNext && previewNextPoints > 0
    ? Math.max(15, Math.min(92, Math.round((previewPoints / previewNextPoints) * 100)))
    : 100;
  const previewAccent = normalizeSdColor(
    active[previewTierField?.colorKey] || DEFAULT_TIER_COLORS[previewTierField?.colorKey],
    '#1054AE'
  );

  return (
    <div className="space-y-4">
      {showTierLadder && <TierLadder rules={active} />}

      {/* 5 Pre-Made Templates + Reset To Defaults */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Pre-Made Rewards Templates
            </span>
            <span className="ml-2 text-xs text-[#9FB3C8]">
              Choose Any Template And Customize Every Setting Freely
            </span>
          </div>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={resetToTemplateDefaults}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset To Template Defaults
          </SatinButton>
        </div>
        <div
          className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
          role="group"
          aria-label="Earned Rewards Templates"
        >
          {REWARD_TEMPLATES.map((tpl) => {
            const selected = active.template_key === tpl.key;
            return (
              <SatinButton
                key={tpl.key}
                type="button"
                variant="card"
                pressed={selected}
                disabled={disabled}
                data-reward-template={tpl.key}
                onClick={() => applyTemplate(tpl)}
                className="flex flex-col items-start gap-1 rounded-lg p-3 text-left"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-sm font-bold text-[#F2F7FF]">{tpl.title}</span>
                  {selected && <Check className="h-4 w-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />}
                </div>
                <span className="text-xs text-[#BDD0E2]">{tpl.subtitle}</span>
                <span className="mt-1 text-[11px] font-semibold text-[#9FB3C8]">
                  {tpl.rules.points_per_hour} Pts/Hr · {tpl.rules.gold_label} {tpl.rules.gold_points} · {tpl.rules.platinum_label} {tpl.rules.platinum_points} · {tpl.rules.vip_label} {tpl.rules.vip_points}
                </span>
              </SatinButton>
            );
          })}
        </div>
      </div>

      {/* Program Name, Core Rates, Cadence, Tournament Points & Promo Multiplier */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {showEnableToggle && (
              <label className="flex items-center gap-2 text-sm text-[#F2F7FF]">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={Boolean(active.enabled)}
                  onChange={(e) => updateField('enabled', e.target.checked)}
                />
                Enable Earned Rewards
              </label>
            )}
            <label className="flex items-center gap-2 text-sm text-[#BDD0E2]">
              <input
                type="checkbox"
                disabled={disabled}
                checked={Boolean(active.publish_on_public_page)}
                onChange={(e) => updateField('publish_on_public_page', e.target.checked)}
              />
              Publish On Public Venue Page
            </label>
          </div>

          <div className="inline-flex items-center gap-1.5" role="group" aria-label="Number Of Rewards Tiers">
            <span className="text-xs font-semibold text-[#9FB3C8]">Tiers:</span>
            {[3, 4, 5].map((count) => (
              <SatinButton
                key={count}
                type="button"
                size="sm"
                variant={Number(active.tier_count || 4) === count ? 'primary' : 'secondary'}
                disabled={disabled}
                data-tier-count={count}
                onClick={() => setTierCount(count)}
                className="px-2.5 py-1 text-xs font-bold"
              >
                {count} Tiers
              </SatinButton>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-sm text-[#BDD0E2]">
            Program Name
            <input
              type="text"
              className={fieldStyle}
              required
              maxLength={80}
              disabled={disabled}
              value={active.program_name ?? DEFAULT_REWARD_RULES.program_name}
              onChange={(e) => updateField('program_name', e.target.value)}
            />
          </label>
          <label className="text-sm text-[#BDD0E2]">
            Points Per Hour
            <input
              type="number"
              className={fieldStyle}
              required
              min={1}
              max={10000}
              step={1}
              disabled={disabled}
              value={active.points_per_hour ?? DEFAULT_REWARD_RULES.points_per_hour}
              onChange={(e) => updateField('points_per_hour', e.target.value)}
            />
          </label>
          <label className="text-sm text-[#BDD0E2]">
            Longest Sitting Counted (Hours)
            <input
              type="number"
              className={fieldStyle}
              required
              min={1}
              max={72}
              step={1}
              disabled={disabled}
              value={active.max_session_hours ?? DEFAULT_REWARD_RULES.max_session_hours}
              onChange={(e) => updateField('max_session_hours', e.target.value)}
            />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <label className="text-sm text-[#BDD0E2]">
            Reset Cadence
            <select
              className={fieldStyle}
              disabled={disabled}
              value={REWARD_RESET_CADENCES.includes(active.reset_cadence) ? active.reset_cadence : 'lifetime'}
              onChange={(e) => updateField('reset_cadence', e.target.value)}
            >
              {CADENCE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="text-sm text-[#BDD0E2]">
            Tournament Entry Points
            <input
              type="number"
              className={fieldStyle}
              min={0}
              max={100000}
              step={1}
              disabled={disabled}
              value={active.points_per_tournament ?? 0}
              onChange={(e) => updateField('points_per_tournament', e.target.value)}
            />
          </label>
          <label className="text-sm text-[#BDD0E2]">
            Promo Multiplier (X)
            <input
              type="number"
              className={fieldStyle}
              min={1}
              max={10}
              step={0.01}
              disabled={disabled}
              value={active.promo_multiplier ?? 1}
              onChange={(e) => updateField('promo_multiplier', e.target.value)}
            />
          </label>
          <label className="text-sm text-[#BDD0E2]">
            Promo Label (Optional)
            <input
              type="text"
              className={fieldStyle}
              maxLength={60}
              disabled={disabled}
              placeholder="Double Points Weekend"
              value={active.promo_multiplier_label ?? ''}
              onChange={(e) => updateField('promo_multiplier_label', e.target.value)}
            />
          </label>
        </div>

        {/* Full Per-Tier Customization (Names, Thresholds, Live Hours, Colors, Structured Perks) */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Customize Rewards Tiers">
          {activeTierFields.map((field, idx) => {
            const hrsRequired = field.pointsKey
              ? computeHoursRequired(active[field.pointsKey], active.points_per_hour, active.promo_multiplier)
              : null;
            return (
              <div
                key={field.tier}
                className="space-y-2.5 rounded-lg border border-[#35506B] bg-[#071420] p-3"
                style={{
                  borderLeftWidth: 4,
                  borderLeftColor: normalizeSdColor(
                    active[field.colorKey] || DEFAULT_TIER_COLORS[field.colorKey],
                    '#1054AE'
                  ),
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                    Tier {idx + 1} ({field.defaultLabel})
                  </span>
                  {field.pointsKey ? (
                    <span className="text-xs font-semibold text-[#BDD0E2]">
                      {hrsRequired !== null ? `~${hrsRequired} Hrs Required` : 'Enter Valid Rate'}
                    </span>
                  ) : (
                    <span className="text-xs font-semibold text-[#9FB3C8]">Starting Tier</span>
                  )}
                </div>

                <div className={field.pointsKey ? 'grid grid-cols-2 gap-2' : ''}>
                  <label className="block text-xs text-[#BDD0E2]">
                    {field.defaultLabel} Tier Name
                    <input
                      type="text"
                      className={fieldStyle}
                      required
                      maxLength={40}
                      disabled={disabled}
                      value={active[field.labelKey] ?? field.defaultLabel}
                      onChange={(e) => updateField(field.labelKey, e.target.value)}
                    />
                  </label>
                  {field.pointsKey && (
                    <label className="block text-xs text-[#BDD0E2]">
                      {field.defaultLabel} Points
                      <input
                        type="number"
                        className={fieldStyle}
                        required
                        min={1}
                        max={1000000000}
                        step={1}
                        disabled={disabled}
                        value={active[field.pointsKey] ?? DEFAULT_REWARD_RULES[field.pointsKey]}
                        onChange={(e) => updateField(field.pointsKey, e.target.value)}
                      />
                    </label>
                  )}
                </div>

                <label className="block text-xs text-[#BDD0E2]">
                  {field.defaultLabel} Tier Perks (Optional)
                  <input
                    type="text"
                    className={fieldStyle}
                    maxLength={120}
                    disabled={disabled}
                    placeholder="Describe Perks Or Benefits For This Tier"
                    value={active[field.perkKey] ?? ''}
                    onChange={(e) => updateField(field.perkKey, e.target.value)}
                  />
                </label>

                {field.compMultKey && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <label className="block text-xs text-[#BDD0E2]">
                      Comp Multiplier (X)
                      <input
                        type="number"
                        className={fieldStyle}
                        min={1}
                        max={10}
                        step={0.01}
                        disabled={disabled}
                        value={active[field.compMultKey] ?? 1}
                        onChange={(e) => updateField(field.compMultKey, e.target.value)}
                      />
                    </label>
                    <label className="block text-xs text-[#BDD0E2]">
                      Seat Fee Discount (%)
                      <input
                        type="number"
                        className={fieldStyle}
                        min={0}
                        max={100}
                        step={1}
                        disabled={disabled}
                        value={active[field.seatDiscKey] ?? 0}
                        onChange={(e) => updateField(field.seatDiscKey, e.target.value)}
                      />
                    </label>
                  </div>
                )}

                {field.priorityKey && (
                  <label className="flex items-center gap-2 text-xs text-[#F2F7FF]">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={Boolean(active[field.priorityKey])}
                      onChange={(e) => updateField(field.priorityKey, e.target.checked)}
                    />
                    Priority Waitlist Access
                  </label>
                )}

                <div className="pt-1">
                  <span className="block text-xs text-[#9FB3C8] mb-1">Tier Accent Color</span>
                  <SdSwatchPicker
                    label={`${field.defaultLabel} Tier`}
                    size={22}
                    value={active[field.colorKey] || DEFAULT_TIER_COLORS[field.colorKey]}
                    onChange={(hex) => updateField(field.colorKey, hex)}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Live Member Card Preview */}
        <div
          data-testid="rewards-member-card-preview"
          className="rounded-xl border border-[#445E77] bg-[#040D18] p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
              <Award className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" />
              Live Member Card Preview
            </span>
            {Number(active.promo_multiplier || 1) > 1 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] px-2.5 py-0.5 text-[11px] font-bold text-[#F2F7FF]">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {active.promo_multiplier}x {active.promo_multiplier_label || 'Bonus Points'}
              </span>
            )}
          </div>
          <div
            className="rounded-lg border border-[#35506B] bg-[#0A1829] p-3.5 space-y-2"
            style={{ borderLeftWidth: 4, borderLeftColor: previewAccent }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[#9FB3C8]">
                  {active.program_name || 'Earned Venue Rewards'}
                </p>
                <p className="text-base font-bold text-white">
                  Jordan Taylor · {active[previewTierField?.labelKey] || previewTierField?.defaultLabel}
                </p>
              </div>
              <span className="rounded-full bg-[#132A42] border border-[#445E77] px-2.5 py-0.5 text-xs font-bold text-[#F2F7FF]">
                {previewPoints.toLocaleString()} Points
              </span>
            </div>
            {hasPreviewNext && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-[#BDD0E2]">
                  <span>Next Tier: {active[previewNextField.labelKey] || previewNextField.defaultLabel}</span>
                  <span>
                    {previewRemaining.toLocaleString()} Pts{previewHoursLeft !== null ? ` (~${previewHoursLeft} Hrs)` : ''}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#040D18] overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${previewProgressPct}%`, backgroundColor: previewAccent }} />
                </div>
              </div>
            )}
            {active[previewTierField?.perkKey] && (
              <p className="text-xs text-[#DCE8F5]">
                Unlocked Perk: {active[previewTierField.perkKey]}
              </p>
            )}
          </div>
        </div>
      </div>

      <PlayerPersonaSimulator rules={active} />
    </div>
  );
}
