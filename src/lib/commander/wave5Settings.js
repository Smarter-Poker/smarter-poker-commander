/**
 * The settings the Tournament Director panels save through
 * wave5_settings_patch (2026-12-23). The panel that writes a key, this list and
 * the report that reads it must use the same name: the cage handoff was sent
 * as one key and allowed as another, so every save answered 400.
 */
export const WAVE5_SETTING_KEYS = Object.freeze([
  'wave5_alternate_holds',
  'wave5_zones',
  'wave5_overflow_cutoff',
  'wave5_cage_shift',
  'wave5_chip_inventory',
  'wave5_overlay_forecast',
  'wave5_owner_pnl',
]);

const NUMBERS = {
  wave5_cage_shift: ['opening_cash', 'physical_counted_cash', 'bounty_lammers_issued', 'bounty_lammers_redeemed', 'promo_vouchers_value', 'variance_threshold'],
  wave5_owner_pnl: ['added_money', 'dealer_down_cost', 'floor_cage_labor_cost', 'estimated_cash_crossover_rake', 'total_table_hours'],
};
const TEXTS = { wave5_cage_shift: ['outgoing_cashier', 'incoming_cashier'] };

/** @returns {{ value: any } | { error: string }} */
export function cleanWave5Setting(key, raw) {
  if (key === 'wave5_overflow_cutoff') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 2 || n > 999) return { error: 'Overflow Table Number Must Be Between 2 And 999' };
    return { value: n };
  }
  if (!NUMBERS[key]) return { value: raw };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${key} Must Be An Object` };
  const value = {};
  for (const [field, v] of Object.entries(raw)) {
    if (NUMBERS[key].includes(field)) {
      if (v === null || v === '') continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) return { error: `${field} Must Be Zero Or More` };
      value[field] = Math.round(n * 100) / 100;
    } else if (TEXTS[key]?.includes(field)) {
      value[field] = String(v ?? '').trim().slice(0, 80);
    } else {
      return { error: `Field "${field}" Is Not Part Of ${key}` };
    }
  }
  return { value };
}
