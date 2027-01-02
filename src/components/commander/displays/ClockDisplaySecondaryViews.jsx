/**
 * ClockDisplaySecondaryViews - the lazy-loaded Hand Timer overlay of
 * `pages/commander/tournaments/[id]/clock-display.js` (P4-08). The rotation
 * pages it also held are gone: the tournament clock shows only the clock.
 */
import React from 'react';

const OVERLAY_STYLES = {
  handTimerOverlay: {
    position: 'absolute',
    inset: 0,
    zIndex: 100,
    background: 'rgba(0,0,0,0.85)',
    backdropFilter: 'blur(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  handTimerBox: {
    textAlign: 'center',
    padding: 40,
    border: '4px solid rgba(239,68,68,0.5)',
    borderRadius: 24,
    background: 'rgba(239,68,68,0.1)',
  },
};

export default function ClockDisplaySecondaryViews({ handTimerSeconds, onDismissHandTimer }) {
  return (
    <div
      style={OVERLAY_STYLES.handTimerOverlay}
      onClick={(e) => {
        e.stopPropagation();
        onDismissHandTimer();
      }}
    >
      <div style={OVERLAY_STYLES.handTimerBox}>
        <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: 2, opacity: 0.75, marginBottom: 4 }}>
          PLAYER ON THE CLOCK
        </div>
        <div
          style={{
            fontSize: 96,
            fontWeight: 800,
            fontFamily: "'CommanderTvTabular', 'Inter', -apple-system, 'Segoe UI', sans-serif",
            fontVariantNumeric: 'tabular-nums',
            fontFeatureSettings: "'zero' 0, 'tnum' 1",
            color: handTimerSeconds <= 10 ? '#EF4444' : '#FFFFFF',
          }}
        >
          {handTimerSeconds}
        </div>
        <div style={{ fontSize: 14, opacity: 0.6, marginTop: 4 }}>Click To Dismiss</div>
      </div>
    </div>
  );
}
