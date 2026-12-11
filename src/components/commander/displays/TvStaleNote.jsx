import { Clock } from 'lucide-react';

// The small note a room TV shows over its last good board while refreshes are
// failing (useTvFreshness in src/lib/commander/tvScreen.js). Nothing when fresh.
export default function TvStaleNote({ label }) {
  if (!label) return null;
  return (
    <div role="status" aria-label="Board Freshness" className="cmd-tv-stale-note">
      <Clock aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
