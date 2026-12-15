import { normalizeWaitStakes } from './waitEstimateClient';

/**
 * Parse composite game labels cleanly without mangling multi-word game names
 * (e.g. "BIG O $1/$3", "MIXED GAME $4/$8", "CRAZY PINEAPPLE $2/$5", or "NLH::$1/$3").
 */
export function parseGameLabel(rawLabel) {
  const trimmed = String(rawLabel || '').trim();
  if (!trimmed) return { gameType: '', stakes: '' };
  if (trimmed.includes('::')) {
    const [gt, ...rest] = trimmed.split('::');
    return { gameType: gt.trim().toUpperCase(), stakes: rest.join('::').trim() };
  }
  const stakesMatch = trimmed.match(/^(.*?)\s+(\$?\d[\d,]*(?:\s*\/\s*\$?\d[\d,]*)+.*)$/);
  if (stakesMatch) {
    return {
      gameType: stakesMatch[1].trim().toUpperCase(),
      stakes: stakesMatch[2].trim()
    };
  }
  const lastSpace = trimmed.lastIndexOf(' ');
  if (lastSpace > 0 && /[\d/$]/.test(trimmed.slice(lastSpace + 1))) {
    return {
      gameType: trimmed.slice(0, lastSpace).trim().toUpperCase(),
      stakes: trimmed.slice(lastSpace + 1).trim()
    };
  }
  return { gameType: trimmed.toUpperCase(), stakes: '' };
}

// Keep human-readable keys wherever they round-trip. Free-form venue stakes
// (for example "Spread Limit") need the supported explicit separator.
export function gameLabelFromParts(gameType, stakes) {
  const game = String(gameType || '').trim().toUpperCase();
  const stake = String(stakes || '').trim();
  const label = [game, stake].filter(Boolean).join(' ');
  const parsed = parseGameLabel(label);
  return parsed.gameType === game && parsed.stakes === stake ? label : game + '::' + stake;
}

export function waitlistGameKey(gameType, stakes) {
  return JSON.stringify([String(gameType || '').trim().replace(/[\s_]+/g, ' ').toUpperCase(), normalizeWaitStakes(stakes)]);
}

export function choiceKey(label) {
  const { gameType, stakes } = parseGameLabel(label);
  return waitlistGameKey(gameType, stakes);
}

export function gameChoiceTitles(labels, venueGameTypes) {
  const names = new Map();
  for (const gt of venueGameTypes) {
    const code = gt?.short_code || gt?.game_type || gt?.name;
    if (gt?.name && code && gt.is_active !== false) {
      names.set(waitlistGameKey(code, gt.stakes), String(gt.name).trim());
    }
  }
  const titles = new Map();
  const counts = new Map();
  for (const label of labels) {
    const { gameType, stakes } = parseGameLabel(label);
    const name = names.get(waitlistGameKey(gameType, stakes)) || gameType.replace(/_+/g, ' ');
    const named = parseGameLabel(name);
    const offered = normalizeWaitStakes(stakes);
    const namedStakes = normalizeWaitStakes(named.stakes);
    const hasStakes = namedStakes === offered || (/^\d+(?:\/\d+)+$/.test(offered) && namedStakes.startsWith(offered + '/'));
    const title = [name.trim(), hasStakes ? '' : stakes].filter(Boolean).join(' ');
    titles.set(label, title);
    const key = normalizeWaitStakes(title);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const [label, title] of titles) {
    if (counts.get(normalizeWaitStakes(title)) > 1) titles.set(label, title + ' (' + parseGameLabel(label).gameType + ')');
  }
  return titles;
}

export function deskGameAvailability(access, gameType, stakes) {
  if (access.reason === 'closed') return 'Room Closed';
  if (access.reason === 'full') return 'Online List Full';
  if (access.mode !== 'join') return access.mode === 'view' ? 'View Only Online' : 'Join At Desk';
  const kind = access.games?.get(waitlistGameKey(gameType, stakes));
  if (kind === 'running') return 'Running · Join Online';
  if (kind === 'interest') return 'Interest List · Join Online';
  return 'Join At Desk';
}
