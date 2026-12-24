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

/**
 * One illustrated avatar per name for a list shown together: each player keeps
 * their usual avatar unless someone above already has it, then takes the next
 * free one. Repeats only when the list is longer than the art. Pure.
 */
export function distinctPlayerAvatars(names) {
  const total = ILLUSTRATED_PLAYER_AVATARS.length;
  let used = new Set();
  return (Array.isArray(names) ? names : []).map((name) => {
    if (used.size >= total) used = new Set();
    let idx = hashSeed(name) % total;
    while (used.has(idx)) idx = (idx + 1) % total;
    used.add(idx);
    return `${ASSET_PREFIX}${ILLUSTRATED_PLAYER_AVATARS[idx]}`;
  });
}
