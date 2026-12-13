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
  const rawMode = String(config?.config?.dim_mode || config?.dim_mode || 'branded').trim().toLowerCase();
  const dimMode = rawMode === 'oled_black' || rawMode === 'blackout' ? rawMode : 'branded';
  return (
    <div
      data-tv-dimmed=""
      data-tv-dim-mode={dimMode}
      aria-hidden="true"
      className={`cmd-tv-dim${dimMode !== 'branded' ? ` cmd-tv-dim--${dimMode}` : ''}`}
    >
      <div className="cmd-tv-dim__drift">
        <span className="cmd-tv-dim__club">{label}</span>
        <span className="cmd-tv-dim__sub">Room Closed · Display Standby</span>
      </div>
    </div>
  );
}
