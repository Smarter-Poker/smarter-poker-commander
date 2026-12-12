// Scheduled dimming for room TVs (2026-12-11, contract from PR #388): while the
// paired device's config says `dimmed: true`, a dark veil covers the board.
// It sits above the board and the freshness note and below TvTakeoverOverlay
// (z 90), so a takeover still shows. The heartbeat and wake lock keep running;
// the next config poll that says false removes it. Preview never polls, so a
// preview never dims.
export default function TvDimOverlay({ config }) {
  if (config?.dimmed !== true) return null;
  return <div data-tv-dimmed="" aria-hidden="true" className="cmd-tv-dim" />;
}
