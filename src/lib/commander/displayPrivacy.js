/**
 * Room TV boards and Settings > "Show Player Names On Display" (wave-2 QA D-8).
 * Pure, client-safe. With names hidden a board shows first name and last
 * initial ("Maria G."), which still lets a player find themself on the list.
 */
export function displayPlayerName(name, showNames = true) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  if (showNames !== false) return clean;
  const parts = clean.split(' ');
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** Board refresh in ms from Settings > Auto Refresh Interval (seconds, 5-300). */
export function displayRefreshMs(seconds, fallbackSeconds = 30) {
  const n = Number(seconds);
  const s = Number.isFinite(n) && n >= 5 && n <= 300 ? n : fallbackSeconds;
  return Math.round(s * 1000);
}
