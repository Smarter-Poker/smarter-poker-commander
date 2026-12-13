/**
 * Constants and helpers shared by the Promotions page and its tab components
 * (moved out of pages/commander/promotions.js on 2026-12-11, lane 3; the page
 * re-exports isPromoActive and formatHandRankLabel). Pure.
 */
import { reasonFor } from '../../../../lib/commander/promotionRoles';

export const HAND_RANKS = [
  { value: 10, label: 'Royal Flush' },
  { value: 9, label: 'Straight Flush' },
  { value: 8, label: 'Four Of A Kind' },
  { value: 7, label: 'Full House' },
  { value: 6, label: 'Flush' },
  { value: 5, label: 'Straight' },
  { value: 4, label: 'Three Of A Kind' },
  { value: 3, label: 'Two Pair' },
  { value: 2, label: 'One Pair' },
  { value: 1, label: 'High Card' },
];

export const TYPE_FILTER_OPTIONS = [
  { value: 'all', label: 'All Types' },
  { value: 'high_hand', label: 'High Hand' },
  { value: 'bad_beat', label: 'Bad Beat' },
  { value: 'splash_pot', label: 'Splash Pot' },
  { value: 'happy_hour', label: 'Happy Hour' },
  { value: 'tournament_bonus', label: 'Tournament Bonus' },
  { value: 'drawing', label: 'Drawing' },
  { value: 'loyalty', label: 'Loyalty' },
];

/**
 * PR-P0-4: Single source of truth for whether a promotion is active,
 * honoring `status` first and falling back to `is_active` only when status is unset.
 */
export function isPromoActive(promo) {
  if (!promo) return false;
  if (promo.status !== undefined && promo.status !== null && promo.status !== '') {
    return promo.status === 'active';
  }
  return Boolean(promo.is_active);
}

/**
 * PR-P0-5: Format stored hand_rank (numeric string "8", number 8, or exact
 * 7-digit evaluator score like 7141300) into its display rank label.
 */
export function formatHandRankLabel(rank) {
  if (rank === null || rank === undefined || rank === '') return 'Unknown';
  const num = Number(rank);
  if (Number.isFinite(num) && num > 0) {
    const cat = num > 10 ? Math.floor(num / 1000000) : num;
    const found = HAND_RANKS.find(r => r.value === cat);
    if (found) return found.label;
  }
  const text = String(rank).trim();
  const byName = HAND_RANKS.find(r => r.label.toLowerCase() === text.toLowerCase());
  return byName ? byName.label : (text || 'Unknown');
}

export function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

// The role rules live in src/lib/commander/promotionRoles.js.
export const PAYOUT_ROLE_REASON = reasonFor('award.pay');

/**
 * Strips live runtime state (drawing entries/draws and high-hand rollover/period
 * timestamps) when duplicating a promotion so the draft copy starts clean.
 */
export function sanitizeDuplicatedPromoSettings(rawSettings) {
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return {};
  }
  const next = { ...rawSettings };
  delete next.current_rollover;
  delete next.last_period_closed_at;
  delete next.period_started_at;
  delete next.last_rollover_at;
  if (next.drawing && typeof next.drawing === 'object' && !Array.isArray(next.drawing)) {
    const cleanDrawing = { ...next.drawing };
    delete cleanDrawing.entries;
    delete cleanDrawing.draws;
    next.drawing = cleanDrawing;
  }
  return next;
}
