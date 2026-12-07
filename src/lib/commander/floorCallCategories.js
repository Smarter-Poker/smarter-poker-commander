/**
 * Floor call categories (Settings > Floor Call Categories) and the reason code a
 * call is stored with. Pure, no imports: used by the floor-calls route and the
 * Floor Calls screen (wave-2 QA D-8).
 *
 * The six default categories map onto the built-in reason codes so their icons,
 * colours and runner routing keep working. A category the room added itself is
 * stored as its own label. Before this, the categories were saved and ignored:
 * every call chose from a fixed list, and a label sent by a client was stored
 * as "other".
 */
export const BUILT_IN_FLOOR_CALL_REASONS = Object.freeze([
  'dispute', 'chip_fill', 'buyin', 'player_issue',
  'security', 'maintenance', 'dealer_relief', 'floor_assistance',
  'food_beverage', 'table_change', 'floor_request', 'other',
]);

export const DEFAULT_FLOOR_CALL_CATEGORIES = Object.freeze(['Floor', 'Brush', 'Chip Runner', 'Security', 'Food & Drink', 'Cage']);

const LABEL_TO_CODE = {
  floor: 'floor_assistance',
  'floor assist': 'floor_assistance',
  brush: 'floor_request',
  'chip runner': 'chip_fill',
  'chip fill': 'chip_fill',
  security: 'security',
  'food & drink': 'food_beverage',
  'food and drink': 'food_beverage',
  cage: 'buyin',
  dispute: 'dispute',
  'dealer relief': 'dealer_relief',
  maintenance: 'maintenance',
  'table change': 'table_change',
  'player issue': 'player_issue',
  other: 'other',
};

export function cleanFloorCallCategories(list) {
  const seen = new Set();
  const out = (Array.isArray(list) ? list : [])
    .map((t) => String(t || '').trim().slice(0, 40))
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  return out.length ? out : [...DEFAULT_FLOOR_CALL_CATEGORIES];
}

/** The stored reason for a category label. */
export function floorCallCodeForLabel(label) {
  const key = String(label || '').trim().toLowerCase();
  return LABEL_TO_CODE[key] || String(label || '').trim().slice(0, 40);
}

/**
 * The reason to store for a requested reason, or null when it is neither a
 * built-in code nor one of the room's categories.
 */
export function resolveFloorCallReason(requested, roomCategories) {
  const raw = String(requested || '').trim();
  if (!raw) return null;
  if (BUILT_IN_FLOOR_CALL_REASONS.includes(raw)) return raw;
  const cats = cleanFloorCallCategories(roomCategories);
  const match = cats.find((c) => c.toLowerCase() === raw.toLowerCase());
  return match ? floorCallCodeForLabel(match) : null;
}
