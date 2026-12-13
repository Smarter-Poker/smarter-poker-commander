// Scheduled dimming / closed-hours blackout screen for room TVs (2026-12-11,
// upgraded 2026-12-12 for 24/7 never-sleep OLED/LCD panel protection):
// While the paired device's config says `dimmed: true`, a true near-black veil
// covers the board with a gently drifting low-luma club/status watermark so
// wall TVs stay awake and reachable without static panel burn-in.
// Sits above the board and freshness note and below TvTakeoverOverlay (z 90),
// so emergency alerts and takeovers always paint above it.
export default function TvDimOverlay({ config, venueName = '' }) {
  if (config?.dimmed !== true) return null;
  const label = venueName || config?.device_name || 'Club Commander';
  return (
    <div data-tv-dimmed="" aria-hidden="true" className="cmd-tv-dim">
      <div className="cmd-tv-dim__drift">
        <span className="cmd-tv-dim__label">{label}</span>
        <span className="cmd-tv-dim__sub">Room Closed · Display Standby</span>
      </div>
    </div>
  );
}
