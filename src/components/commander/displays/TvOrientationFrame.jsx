/**
 * TvOrientationFrame
 *
 * Wraps Wall TV displays to support both Landscape (16:9) and Portrait (9:16)
 * vertical TV mounting modes. Sets data-tv-orientation="portrait|landscape"
 * and applies .cmd-tv-portrait rules so Waitlist, Promotions, Combined,
 * Leaderboard, and Dealers switch cleanly to vertical stacked multi-row
 * layouts with 18px+ typography and zero horizontal overflow at 1080x1920.
 */
import { normalizeTvOrientation } from '../../../lib/commander/displayPrefs';

export default function TvOrientationFrame({ orientation = 'landscape', className = '', children }) {
  const mode = normalizeTvOrientation(orientation);
  const isPortrait = mode === 'portrait';
  return (
    <div
      data-tv-orientation={mode}
      className={`${isPortrait ? 'cmd-tv-portrait' : 'cmd-tv-landscape'} ${className}`.trim()}
    >
      {children}
    </div>
  );
}
