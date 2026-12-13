import { Check } from 'lucide-react';
import {
  DEFAULT_REWARD_RULES,
  REWARD_TEMPLATES,
  REWARD_TIER_CUSTOMIZATION_FIELDS,
  REWARD_TIERS,
  buildRewardRulesPayload,
} from '../../../lib/commander/venueRewards';
import { SatinButton } from '../shared/Satin';

export { buildRewardRulesPayload };

const fieldStyle = 'w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white';

// Each tier is a solid-middle satin plate with slight top/bottom edge shading only.
// No gold paint and no washed-out middle gradient: steel, silver and Add Player cobalt.
export const TIER_PLATE = {
  Standard: { background: 'var(--sd-control)', color: '#BDD0E2' },
  Gold: { background: 'linear-gradient(180deg, #4b6886 0%, #243e5a 7%, #142b44 13%, #132941 50%, #10243a 85%, #274463 95%, #162e49 100%)', color: '#F2F7FF' },
  Platinum: { background: 'linear-gradient(180deg, #748da6 0%, #435b73 7%, #2a4159 13%, #283f56 50%, #23384d 85%, #46607a 95%, #2c445c 100%)', color: '#F2F7FF' },
  VIP: { background: 'var(--sd-cobalt)', color: '#FFFFFF' },
};

export function TierPlate({ tier, label, detail, perk }) {
  const plate = TIER_PLATE[tier] || TIER_PLATE.Standard;
  const isDarkPlate = tier !== 'Standard';
  const displayName = (typeof label === 'string' && label.trim()) ? label.trim() : tier;
  return (
    <li
      className="min-w-0 rounded-md border border-[#445E77] px-3 py-2 text-center"
      data-dark-surface={isDarkPlate ? '' : undefined}
      style={{
        background: plate.background,
        boxShadow: 'var(--sd-key-depth)',
        color: isDarkPlate ? plate.color : 'var(--sd-text, #BDD0E2)',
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
  const details = {
    Standard: 'Starting Tier',
    Gold: pointsLabel(merged.gold_points),
    Platinum: pointsLabel(merged.platinum_points),
    VIP: pointsLabel(merged.vip_points),
  };
  const labels = {
    Standard: merged.standard_label || 'Standard',
    Gold: merged.gold_label || 'Gold',
    Platinum: merged.platinum_label || 'Platinum',
    VIP: merged.vip_label || 'VIP',
  };
  const perks = {
    Standard: merged.standard_perk || '',
    Gold: merged.gold_perk || '',
    Platinum: merged.platinum_perk || '',
    VIP: merged.vip_perk || '',
  };
  return (
    <ol aria-label="Rewards Tier Ladder" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {REWARD_TIERS.map((tier) => (
        <TierPlate
          key={tier}
          tier={tier}
          label={labels[tier]}
          detail={details[tier]}
          perk={perks[tier]}
        />
      ))}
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

  return (
    <div className="space-y-4">
      {showTierLadder && <TierLadder rules={active} />}

      {/* 5 Pre-Made Templates */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Pre-Made Rewards Templates
          </span>
          <span className="text-xs text-[#9FB3C8]">
            Choose Any Template Below And Customize Every Setting Freely
          </span>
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

      {/* Program Name + Core Rate Controls */}
      <div className="space-y-3">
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

        {/* Full Per-Tier Customization (Names, Thresholds, And Perks) */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Customize Rewards Tiers">
          {REWARD_TIER_CUSTOMIZATION_FIELDS.map(({ tier, labelKey, perkKey, pointsKey, defaultLabel }, idx) => (
            <div
              key={tier}
              className="space-y-2 rounded-lg border border-[#35506B] bg-[#071420] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  Tier {idx + 1} ({defaultLabel})
                </span>
                {!pointsKey && (
                  <span className="text-xs font-semibold text-[#9FB3C8]">Starting Tier</span>
                )}
              </div>
              <div className={pointsKey ? 'grid grid-cols-2 gap-2' : ''}>
                <label className="block text-xs text-[#BDD0E2]">
                  {defaultLabel} Tier Name
                  <input
                    type="text"
                    className={fieldStyle}
                    required
                    maxLength={40}
                    disabled={disabled}
                    value={active[labelKey] ?? defaultLabel}
                    onChange={(e) => updateField(labelKey, e.target.value)}
                  />
                </label>
                {pointsKey && (
                  <label className="block text-xs text-[#BDD0E2]">
                    {defaultLabel} Points
                    <input
                      type="number"
                      className={fieldStyle}
                      required
                      min={1}
                      max={1000000000}
                      step={1}
                      disabled={disabled}
                      value={active[pointsKey] ?? DEFAULT_REWARD_RULES[pointsKey]}
                      onChange={(e) => updateField(pointsKey, e.target.value)}
                    />
                  </label>
                )}
              </div>
              <label className="block text-xs text-[#BDD0E2]">
                {defaultLabel} Tier Perks (Optional)
                <input
                  type="text"
                  className={fieldStyle}
                  maxLength={120}
                  disabled={disabled}
                  placeholder="Describe Perks Or Benefits For This Tier"
                  value={active[perkKey] ?? ''}
                  onChange={(e) => updateField(perkKey, e.target.value)}
                />
              </label>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
