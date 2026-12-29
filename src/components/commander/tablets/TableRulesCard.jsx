/**
 * Table Rules Card (Phase 6 - P6-06)
 *
 * Displays active poker table rules (Straddle Policy, Bomb-Pot Cadence,
 * Min/Max Buy-In, Rake Or Time Cap, Rathole Timer) in the #SMARTERDESIGN
 * cobalt-satin palette for Dealer Tablets and Player Displays.
 */
import React from 'react';
import { Shield, Layers, DollarSign, Clock, Sparkles } from 'lucide-react';

function formatUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `$${n.toLocaleString()}`;
}

export function resolveTableRulesDisplay({ table = null, game = null, venueSettings = null, rules = null } = {}) {
  const src = rules && typeof rules === 'object' ? rules : {};
  const features = table?.features && typeof table.features === 'object' ? table.features : {};
  const gameSettings = game?.settings && typeof game.settings === 'object' ? game.settings : {};
  const bombConfig = venueSettings?.bomb_pot_config && typeof venueSettings.bomb_pot_config === 'object'
    ? venueSettings.bomb_pot_config
    : {};

  const straddlePolicy =
    src.straddlePolicy
    || features.straddle_policy
    || gameSettings.straddle_policy
    || (features.straddle_allowed === false ? 'No Straddles' : 'UTG Straddle Allowed');

  const bombPotCadence =
    src.bombPotCadence
    || features.bomb_pot_cadence
    || gameSettings.bomb_pot_cadence
    || (bombConfig.enabled
      ? (bombConfig.cadence_label || (bombConfig.interval_minutes ? `Every ${bombConfig.interval_minutes} Min` : 'Dealer Choice On Orbit'))
      : 'Dealer Push Only');

  const minBuyIn = formatUsd(src.minBuyIn ?? game?.min_buyin ?? features.min_buyin ?? gameSettings.min_buyin);
  const maxBuyIn = formatUsd(src.maxBuyIn ?? game?.max_buyin ?? features.max_buyin ?? gameSettings.max_buyin);
  const buyInText =
    src.buyInRange
    || (minBuyIn && maxBuyIn ? `${minBuyIn} - ${maxBuyIn}` : minBuyIn ? `${minBuyIn} Min` : maxBuyIn ? `Up To ${maxBuyIn}` : 'House Standard');

  const timeRate = formatUsd(venueSettings?.time_billing_rate);
  const rakeOrTimeCap =
    src.rakeOrTimeCap
    || features.rake_cap
    || gameSettings.rake_cap
    || (timeRate ? `${timeRate} / Hr Seat Time` : 'House Rake Cap');

  const ratholeMinutes = Number(
    src.ratholeMinutes
    ?? features.rathole_lock_minutes
    ?? venueSettings?.rathole_lock_minutes
    ?? (Number.isFinite(Number(venueSettings?.rathole_hours)) ? Number(venueSettings.rathole_hours) * 60 : NaN)
  );
  const ratholeTimer =
    src.ratholeTimer
    || (Number.isFinite(ratholeMinutes) && ratholeMinutes > 0
      ? (ratholeMinutes >= 60 && ratholeMinutes % 60 === 0
        ? `${ratholeMinutes / 60} Hr Lock`
        : `${ratholeMinutes} Min Lock`)
      : '60 Min Lock');

  return {
    straddlePolicy: String(straddlePolicy),
    bombPotCadence: String(bombPotCadence),
    buyInText: String(buyInText),
    rakeOrTimeCap: String(rakeOrTimeCap),
    ratholeTimer: String(ratholeTimer),
  };
}

export default function TableRulesCard({
  table = null,
  game = null,
  venueSettings = null,
  rules = null,
  compact = false,
  className = '',
}) {
  const resolved = resolveTableRulesDisplay({ table, game, venueSettings, rules });

  const items = [
    { key: 'straddle', label: 'Straddle Policy', value: resolved.straddlePolicy, Icon: Layers },
    { key: 'bomb_pot', label: 'Bomb-Pot Cadence', value: resolved.bombPotCadence, Icon: Sparkles },
    { key: 'buyin', label: 'Min / Max Buy-In', value: resolved.buyInText, Icon: DollarSign },
    { key: 'rake', label: 'Rake / Time Cap', value: resolved.rakeOrTimeCap, Icon: Shield },
    { key: 'rathole', label: 'Rathole Timer', value: resolved.ratholeTimer, Icon: Clock },
  ];

  return (
    <section
      aria-label="Table Rules Card"
      data-testid="table-rules-card"
      className={`rounded-xl bg-[#0A1829] border border-[#445E77] ${compact ? 'px-3 py-2' : 'p-3.5'} ${className}`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
            Active Table Rules
          </h3>
        </div>
        {table?.stakes && (
          <span className="text-[11px] font-bold text-[#BDD0E2] px-2 py-0.5 rounded-md bg-[#132A42] border border-[#445E77]/70">
            {String(table.game_type || 'NLH').toUpperCase()} {table.stakes}
          </span>
        )}
      </div>
      <div className={`grid ${compact ? 'grid-cols-2 sm:grid-cols-5 gap-1.5' : 'grid-cols-2 sm:grid-cols-5 gap-2'}`}>
        {items.map(({ key, label, value, Icon }) => (
          <div
            key={key}
            data-rule-key={key}
            className="rounded-lg bg-[#040D18] border border-[#1B3753] px-2.5 py-1.5 min-w-0"
          >
            <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#9FB3C8]">
              <Icon className="w-3 h-3 shrink-0 text-[#BDD0E2]" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </div>
            <p className="text-xs font-bold text-[#F2F7FF] truncate mt-0.5">{value}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
