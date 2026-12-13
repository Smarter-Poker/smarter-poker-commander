/**
 * Player avatar resolution for Commander table views.
 *
 * Shows the player's real face/profile photo when available and falls back to a
 * deterministic Smarter.Poker illustrated avatar (never a bare letter circle).
 */
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export const ILLUSTRATED_PLAYER_AVATARS = [
  '/images/avatars/shark.webp',
  '/images/avatars/cowboy.webp',
  '/images/avatars/business.webp',
  '/images/avatars/detective.webp',
  '/images/avatars/rockstar.webp',
  '/images/avatars/knight.webp',
  '/images/avatars/lion.webp',
  '/images/avatars/fox.webp',
  '/images/avatars/wizard.webp',
  '/images/avatars/viking.webp',
  '/images/avatars/samurai.webp',
  '/images/avatars/musician.webp',
];

function hashSeed(input) {
  const str = String(input || 'player').trim().toLowerCase();
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

export function fallbackPlayerAvatar(seed) {
  const idx = hashSeed(seed) % ILLUSTRATED_PLAYER_AVATARS.length;
  return `${ASSET_PREFIX}${ILLUSTRATED_PLAYER_AVATARS[idx]}`;
}

export function resolvePlayerAvatar(avatarUrl, seed) {
  const raw = typeof avatarUrl === 'string' ? avatarUrl.trim() : '';
  if (raw && (raw.startsWith('https://') || raw.startsWith('http://') || raw.startsWith('/') || raw.startsWith('data:image/'))) {
    return raw;
  }
  return fallbackPlayerAvatar(seed);
}
