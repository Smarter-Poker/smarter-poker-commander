// The table advertises the actual entry price. Bounties are already included
// in buyin_amount; adding them again would overstate the price.
/**
 * @param {Record<string, any> | null | undefined} tournament
 * @param {string} [fallbackName]
 * @returns {string}
 */
export function tabletTournamentTitle(tournament, fallbackName = '') {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const name = String(t.name || fallbackName || 'Tournament').trim();
  const known = t.entry_cost != null || t.buyin_amount != null;
  const cost = t.entry_cost != null
    ? Number(t.entry_cost)
    : Number(t.buyin_amount) + Number(t.buyin_fee || 0);
  if (!known || !Number.isFinite(cost) || cost < 0) return name;
  let price;
  try {
    price = new Intl.NumberFormat('en-US', {
      style: 'currency', currency: t.currency || t.settings?.currency || 'USD',
      minimumFractionDigits: Number.isInteger(cost) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(cost);
  } catch {
    // An invalid currency cannot turn a live table into a render error.
    return name;
  }
  // Preserve an event name which already includes exactly this entry price.
  return name.startsWith(price + ' ') ? name : `${price} ${name}`;
}
