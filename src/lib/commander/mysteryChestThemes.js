// The live feed carries only a stable ID. Never use arbitrary settings as
// asset paths, CSS values or class names.
export const MYSTERY_CHEST_THEMES = [
  { id: 'cobalt', name: 'Cobalt Royale' },
  { id: 'emerald', name: 'Emerald High Roller' },
  { id: 'platinum', name: 'Platinum Pulse' },
  { id: 'ruby', name: 'Ruby Imperial' },
  { id: 'arctic', name: 'Arctic Diamond' },
  { id: 'noir', name: 'Midnight Noir' },
].map(theme => ({ ...theme, preview: '/images/mystery-bounty/' + theme.id + '-preview-v1.webp' }));

export function normalizeChestTheme(value) {
  return MYSTERY_CHEST_THEMES.find(theme => theme.id === value)?.id || 'cobalt';
}

// World Hub proxies Commander pages but has its own public image directory.
export function chestThemeUrl(path) {
  const hub = typeof window !== 'undefined' && ['www.smarter.poker', 'smarter.poker'].includes(window.location.hostname);
  return (hub ? 'https://commander.smarter.poker' : '') + path;
}
