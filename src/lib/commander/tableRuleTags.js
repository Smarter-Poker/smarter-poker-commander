/**
 * Table Rule Tags & Unconstrained Game Modifiers
 *
 * Solves TableCaptain's #1 operator complaint (rigid list names & truncated tags)
 * by supporting curated poker-room rule badges PLUS safe custom freeform tags
 * persisted to `commander_tables.features` and `commander_games.settings.rule_tags`.
 */

export const CURATED_TABLE_RULE_TAGS = Object.freeze([
  { id: 'bomb_pot', label: 'Bomb Pot', shortLabel: 'Bomb Pot', category: 'action', tone: 'amber' },
  { id: 'double_board', label: 'Double Board', shortLabel: '2-Board', category: 'action', tone: 'amber' },
  { id: 'mississippi_straddle', label: 'Mississippi Straddle', shortLabel: 'MS Straddle', category: 'blinds', tone: 'cyan' },
  { id: 'utg_straddle', label: 'UTG Straddle', shortLabel: 'UTG Straddle', category: 'blinds', tone: 'cyan' },
  { id: 'mandatory_straddle', label: 'Mandatory Straddle', shortLabel: 'Mand. Straddle', category: 'blinds', tone: 'cyan' },
  { id: 'ante_game', label: 'Big Blind Ante', shortLabel: 'BB Ante', category: 'blinds', tone: 'cyan' },
  { id: 'stand_up', label: 'Stand-Up Game', shortLabel: 'Stand-Up', category: 'action', tone: 'purple' },
  { id: 'seven_deuce', label: '7-2 Bounty', shortLabel: '7-2', category: 'action', tone: 'purple' },
  { id: 'kill_pot', label: 'Kill Pot', shortLabel: 'Kill', category: 'action', tone: 'rose' },
  { id: 'cap_game', label: 'Cap Game', shortLabel: 'Cap', category: 'structure', tone: 'slate' },
  { id: 'match_the_stack', label: 'Match The Stack', shortLabel: 'Match Stack', category: 'structure', tone: 'emerald' },
  { id: 'splash_pot', label: 'Splash Pots Active', shortLabel: 'Splash', category: 'promo', tone: 'emerald' },
  { id: 'high_hand_eligible', label: 'High Hand Eligible', shortLabel: 'High Hand', category: 'promo', tone: 'emerald' },
  { id: 'stream_table', label: 'RFID Stream Table', shortLabel: 'Stream', category: 'special', tone: 'rose' },
  { id: 'must_move', label: 'Must-Move Table', shortLabel: 'Must-Move', category: 'routing', tone: 'amber' },
]);

const CURATED_BY_ID = new Map(CURATED_TABLE_RULE_TAGS.map((t) => [t.id, t]));
const CURATED_BY_LABEL = new Map(CURATED_TABLE_RULE_TAGS.map((t) => [t.label.toLowerCase(), t]));

export const MAX_TABLE_RULE_TAGS = 12;
export const MAX_CUSTOM_TAG_LENGTH = 36;

/**
 * Normalize & sanitize a single rule tag (either a curated ID/label or custom operator tag).
 * Strips control characters, HTML angle brackets, and excess whitespace.
 */
export function normalizeRuleTag(raw) {
  if (raw === null || raw === undefined) return null;
  const input = typeof raw === 'object' ? (raw.id || raw.label || '') : String(raw);
  const cleaned = input
    .replace(/[<>{}[\]`~]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  const slug = lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const curated = CURATED_BY_ID.get(slug) || CURATED_BY_LABEL.get(lower);
  if (curated) {
    return {
      id: curated.id,
      label: curated.label,
      shortLabel: curated.shortLabel,
      category: curated.category,
      tone: curated.tone,
      custom: false,
    };
  }

  const label = cleaned.slice(0, MAX_CUSTOM_TAG_LENGTH);
  const customId = `custom_${slug.slice(0, 28) || 'tag'}`;
  return {
    id: customId,
    label,
    shortLabel: label.length > 18 ? `${label.slice(0, 16)}..` : label,
    category: 'custom',
    tone: 'slate',
    custom: true,
  };
}

/**
 * Deduplicate and cap a list of tags into normalized objects.
 */
export function normalizeRuleTagList(rawList) {
  const arr = Array.isArray(rawList) ? rawList : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const tag = normalizeRuleTag(item);
    if (!tag) continue;
    const key = tag.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TABLE_RULE_TAGS) break;
  }
  return out;
}

/**
 * Extract normalized rule tags from a `commander_tables` row and/or `commander_games` row.
 * Supports array or object `features` and `settings.rule_tags`.
 */
export function extractTableRuleTags(table = null, game = null) {
  const candidates = [];

  if (table && table.features) {
    if (Array.isArray(table.features)) {
      candidates.push(...table.features);
    } else if (typeof table.features === 'object') {
      if (Array.isArray(table.features.rule_tags)) {
        candidates.push(...table.features.rule_tags);
      }
      if (Array.isArray(table.features.tags)) {
        candidates.push(...table.features.tags);
      }
    }
  }

  if (game && game.settings && typeof game.settings === 'object') {
    if (Array.isArray(game.settings.rule_tags)) {
      candidates.push(...game.settings.rule_tags);
    }
    if (game.settings.bomb_pot) candidates.push('bomb_pot');
    if (game.settings.double_board) candidates.push('double_board');
    if (game.settings.straddle) candidates.push('utg_straddle');
  }

  if (game && game.is_must_move) {
    candidates.push('must_move');
  }

  return normalizeRuleTagList(candidates);
}

/**
 * Merge updated rule tags into an existing `commander_tables.features` JSON value
 * without clobbering unrelated non-tag feature flags.
 */
export function mergeTagsIntoFeatures(existingFeatures, rawTags) {
  const normalized = normalizeRuleTagList(rawTags);
  const tagLabels = normalized.map((t) => t.label);
  if (existingFeatures && typeof existingFeatures === 'object' && !Array.isArray(existingFeatures)) {
    return {
      ...existingFeatures,
      rule_tags: tagLabels,
    };
  }
  return {
    rule_tags: tagLabels,
  };
}

/**
 * Merge updated rule tags into `commander_games.settings` JSONB safely.
 */
export function mergeTagsIntoGameSettings(existingSettings, rawTags) {
  const normalized = normalizeRuleTagList(rawTags);
  const tagLabels = normalized.map((t) => t.label);
  const base = existingSettings && typeof existingSettings === 'object' && !Array.isArray(existingSettings)
    ? existingSettings
    : {};
  return {
    ...base,
    rule_tags: tagLabels,
  };
}
