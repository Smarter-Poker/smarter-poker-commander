/**
 * ClockDisplaySecondaryViews - Lazy-loaded Hand Timer overlay and non-frame-0
 * secondary rotation views (Payouts, Chip Leaders, Live Seating, Blind Schedule)
 * extracted from `pages/commander/tournaments/[id]/clock-display.js` (P4-08).
 */
import React from 'react';
import { asArray } from '../../../lib/commander/apiShape';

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

export function ClockHandTimerOverlay({ handTimerSeconds, onDismiss }) {
  return (
    <div
      style={OVERLAY_STYLES.handTimerOverlay}
      onClick={(e) => {
        e.stopPropagation();
        onDismiss();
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

export default function ClockDisplaySecondaryViews({
  mode,
  handTimerSeconds = 0,
  onDismissHandTimer,
  prizePool = 0,
  payouts = [],
  resolvePayoutAmount,
  resolvePayoutPct,
  formatMoney,
  formatOrdinal,
  formatChipCount,
  formatAnteLabel,
  themeText = '#FFFFFF',
  chipLeaders = [],
  avgStack = 0,
  playersIn = 0,
  tablesList = [],
  blindStructure = [],
  currentLevelIdx = 0,
}) {
  if (mode === 'hand-timer') {
    return (
      <ClockHandTimerOverlay
        handTimerSeconds={handTimerSeconds}
        onDismiss={onDismissHandTimer}
      />
    );
  }

  if (mode === 'payouts') {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 28, overflowY: 'auto' }}>
        <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 3, color: '#F2F7FF', marginBottom: 20, textTransform: 'uppercase' }}>
          Prize Pool: {formatMoney(prizePool)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto', gap: '12px 28px', fontSize: 28, fontWeight: 700 }}>
          {payouts.slice(0, 12).map((p, i) => {
            const amount = resolvePayoutAmount(p, prizePool);
            const pct = resolvePayoutPct(p);
            const place = formatOrdinal(p.place || i + 1);
            const placeColor = i === 0 ? '#FFFFFF' : i === 1 ? '#F2F7FF' : i === 2 ? '#DCE8F5' : themeText;
            return (
              <React.Fragment key={i}>
                <span style={{ opacity: 0.7, textAlign: 'right' }}>{place}</span>
                <span style={{ opacity: 0.4 }}>-</span>
                <span style={{ color: placeColor }}>{formatMoney(amount)}</span>
                <span style={{ fontSize: 18, opacity: 0.6, alignSelf: 'center' }}>{pct > 0 ? `${pct}%` : ''}</span>
              </React.Fragment>
            );
          })}
        </div>
        {payouts.length === 0 && <div style={{ opacity: 0.5, fontSize: 22, marginTop: 20 }}>Payouts TBD</div>}
      </div>
    );
  }

  if (mode === 'leaders') {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '20px 36px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#F2F7FF', textTransform: 'uppercase' }}>
            Top Chip Leaders
          </div>
          <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
            Avg Stack: {formatChipCount(avgStack)} · {playersIn} Remaining
          </div>
        </div>
        {chipLeaders.length > 0 ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 32px', flex: 1, overflowY: 'auto' }}>
            {chipLeaders.slice(0, 16).map((player, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  padding: '10px 18px',
                  borderRadius: 10,
                  background: i < 3 ? 'rgba(16, 84, 174, 0.12)' : 'rgba(255,255,255,0.05)',
                  border: i < 3 ? '1px solid rgba(16, 84, 174, 0.4)' : '1px solid rgba(255,255,255,0.1)',
                }}
              >
                <span style={{ fontSize: 24, fontWeight: 800, color: i < 3 ? '#F2F7FF' : '#BDD0E2', minWidth: 40 }}>
                  #{i + 1}
                </span>
                <span style={{ flex: 1, fontSize: 24, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {player.name || 'Player'}
                </span>
                <span style={{ fontSize: 26, fontWeight: 800, color: '#F2F7FF', fontVariantNumeric: 'tabular-nums' }}>
                  {formatChipCount(player.chips)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, opacity: 0.55 }}>
            Chip Counts Will Appear Once Stacks Are Recorded
          </div>
        )}
      </div>
    );
  }

  if (mode === 'seating') {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '18px 28px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 2, color: '#F2F7FF', textTransform: 'uppercase' }}>
            Live Table Seating
          </div>
          <div style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
            {tablesList.length} Active Tables · {playersIn} Players Remaining
          </div>
        </div>
        {tablesList.length > 0 ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: tablesList.length <= 4 ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)',
              gap: 14,
              flex: 1,
              overflowY: 'auto',
            }}
          >
            {tablesList.slice(0, 9).map((tbl) => (
              <div
                key={tbl.table_number}
                style={{
                  background: 'rgba(10, 24, 41, 0.85)',
                  border: '1px solid rgba(16, 84, 174, 0.25)',
                  borderRadius: 12,
                  padding: '12px 16px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: 6 }}>
                  <span style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>Table {tbl.table_number}</span>
                  <span style={{ fontSize: 15, color: '#BDD0E2' }}>{asArray(tbl.players).length} Players</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {[...asArray(tbl.players)]
                    .sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0))
                    .map((p, idx) => (
                      <div key={p.entry_id || p.id || idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16 }}>
                        <span style={{ opacity: 0.65, width: 32 }}>S{p.seat_number || '-'}</span>
                        <span style={{ flex: 1, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.player_name || p.name || 'Player'}
                        </span>
                        {p.current_chips > 0 && (
                          <span style={{ color: '#F2F7FF', fontWeight: 700, marginLeft: 8 }}>
                            {formatChipCount(p.current_chips)}
                          </span>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, opacity: 0.55 }}>
            No Active Tables Seated Yet
          </div>
        )}
      </div>
    );
  }

  if (mode === 'schedule') {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 3, color: '#F2F7FF', marginBottom: 18, textTransform: 'uppercase' }}>
          Blind Schedule
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto auto auto', gap: '10px 28px', fontSize: 22, fontWeight: 600 }}>
          <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Level</span>
          <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Small</span>
          <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Big</span>
          <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Ante</span>
          <span style={{ fontWeight: 700, opacity: 0.6, fontSize: 15 }}>Time</span>
          {blindStructure.slice(Math.max(0, currentLevelIdx - 1), currentLevelIdx + 7).map((level, i) => {
            const rowIdx = Math.max(0, currentLevelIdx - 1) + i;
            const levelNum = blindStructure.slice(0, rowIdx + 1).filter((l) => !l.is_break).length;
            const isCurrent = rowIdx === currentLevelIdx;
            const rowColor = isCurrent ? '#F2F7FF' : themeText;
            const rowStyle = isCurrent
              ? { color: rowColor, fontWeight: 800, borderBottom: '2px solid #1054AE', paddingBottom: 2 }
              : { color: rowColor, fontWeight: 600 };
            return (
              <React.Fragment key={i}>
                <span style={rowStyle}>{level.is_break ? (level.label || 'Break') : levelNum}</span>
                <span style={rowStyle}>{level.is_break ? '-' : (level.small_blind || 0).toLocaleString()}</span>
                <span style={rowStyle}>{level.is_break ? '-' : (level.big_blind || 0).toLocaleString()}</span>
                <span style={rowStyle}>{level.is_break ? '-' : (level.ante > 0 ? formatAnteLabel(level) : '-')}</span>
                <span style={rowStyle}>{(level.duration ?? level.duration_minutes) || '-'}m</span>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    );
  }

  return null;
}
