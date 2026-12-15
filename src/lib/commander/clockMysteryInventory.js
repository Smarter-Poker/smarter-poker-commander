/**
 * Only public prize denominations and counts may travel from the floor feed
 * to a paired display. Never copy tiers or settings wholesale: a draw may
 * include identifiers, winner details or undisclosed chest choices.
 */
export function clockMysteryInventory(settings) {
  const config = settings?.mystery_bounty;
  const source = Array.isArray(config?.tiers) && config.tiers.length ? config.tiers : settings?.mystery_bounty_envelopes;
  const mode = config?.activation_mode || settings?.mystery_bounty_activation_mode
    || settings?.mystery_bounty_activation_gate || settings?.mystery_bounty_activation;
  return {
    unlocked: settings?.mystery_bounty_unlocked === true || config?.unlocked === true,
    activationMode: mode === 'always' ? 'immediate' : ['level', 'day2', 'immediate', 'itm'].includes(mode) ? mode : 'itm',
    activationLevel: Number(config?.activation_level ?? settings?.mystery_bounty_activation_level ?? config?.active_from_level) || 1,
    tiers: (Array.isArray(source) ? source : []).map(tier => ({
      amount: Number(tier?.amount ?? tier?.value),
      count: Number(tier?.total_count ?? tier?.count ?? tier?.total),
      drawn: Number(tier?.drawn_count ?? tier?.drawn ?? tier?.claimed ?? 0),
    })).filter(tier => Number.isFinite(tier.amount) && tier.amount > 0 && Number.isSafeInteger(tier.count)
      && tier.count > 0 && Number.isSafeInteger(tier.drawn) && tier.drawn >= 0),
  };
}

/** Both clock feeds show every available amount, highest first, once. */
export function mysteryClockExtras(vault) {
  const amounts = new Map();
  for (const tier of Array.isArray(vault?.tiers) ? vault.tiers : []) {
    const amount = Number(tier?.amount), remaining = Number(tier?.remaining);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(remaining) || remaining <= 0) continue;
    amounts.set(amount, (amounts.get(amount) || 0) + remaining);
  }
  const tiers = [...amounts].sort(([a], [b]) => b - a).map(([amount, remaining]) => ({ amount, remaining }));
  return tiers.length ? { tiers } : null;
}
