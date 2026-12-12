/**
 * Shared Poker High-Hand Score Normalization & Comparison Helpers
 *
 * Single source of truth for converting legacy 1..10 scores, category names
 * ("Four of a Kind", "Royal Flush"), and 7-digit exact evaluator scores
 * (category * 1_000_000 + tiebreakers, e.g. 7_141_300 for Aces Full of Kings)
 * onto one comparable integer scale.
 *
 * Prevents 7-digit Full House scores (7_141_300) from beating legacy Quads (8)
 * or Royal Flush (10) on TV displays, table tablets, and high-hand boards.
 */

export const RANK_NAME_TO_SCORE = {
  'royal flush': 10,
  'straight flush': 9,
  'four of a kind': 8,
  'quads': 8,
  'full house': 7,
  'flush': 6,
  'straight': 5,
  'three of a kind': 4,
  'trips': 4,
  'set': 4,
  'two pair': 3,
  'one pair': 2,
  'pair': 2,
  'high card': 1,
};

/**
 * Normalize hand_rank (numeric score, numeric string, or category name like
 * "Four of a Kind") into a clean integer score for storage and sorting.
 * Exact evaluator scores (> 10, e.g. 7_141_300 for Aces Full of Kings) are
 * preserved verbatim; legacy 1..10 scores and category names map to 1..10.
 */
export function normalizeHandRank(rawRank) {
  if (rawRank === null || rawRank === undefined || rawRank === '') return null;
  const num = Number(rawRank);
  if (Number.isFinite(num) && num > 0) {
    return Math.round(num);
  }
  const key = String(rawRank).trim().toLowerCase();
  if (RANK_NAME_TO_SCORE[key]) {
    return RANK_NAME_TO_SCORE[key];
  }
  for (const [label, score] of Object.entries(RANK_NAME_TO_SCORE)) {
    if (key.startsWith(label)) return score;
  }
  return null;
}

/**
 * Convert stored hand_rank (legacy 1..10 OR 7-digit evaluator score) onto a
 * single comparable integer scale where higher is strictly stronger.
 */
export function comparableHandScore(rawRank) {
  const n = normalizeHandRank(rawRank);
  if (!n) return 0;
  return n <= 10 ? n * 1000000 : n;
}

const PROOF_PHOTO_TAG_RE = /\[PROOF_PHOTO:([^\]]+)\]/i;

/**
 * Extract an embedded felt proof photo URL/data-URI from high-hand notes.
 */
export function extractProofPhotoTag(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(PROOF_PHOTO_TAG_RE);
  return match && match[1] ? match[1].trim() : null;
}

/**
 * Attach or replace a felt proof photo tag inside high-hand notes.
 */
export function attachProofPhotoTag(text, photoUrl) {
  const base = String(text || '').replace(/\s*\[PROOF_PHOTO:[^\]]*\]/gi, '').trim();
  if (!photoUrl) return base;
  return base ? `${base} [PROOF_PHOTO:${photoUrl}]` : `[PROOF_PHOTO:${photoUrl}]`;
}

/**
 * Strip legacy internal `[PAID ...]` and `[PROOF_PHOTO:...]` notes tags
 * before displaying hand descriptions on public TVs or table tablets.
 */
export function stripPaidTag(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\s*\[PROOF_PHOTO:[^\]]*\]/gi, '')
    .replace(/\s*\[PAID[^\]]*\]/gi, '')
    .trim();
}
