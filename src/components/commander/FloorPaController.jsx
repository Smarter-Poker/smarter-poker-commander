import React, { useState } from 'react';
import {
  DEFAULT_QUIET_HOURS,
  announceFloorPa,
  buildTournamentClockAnnouncement,
  buildWaitlistSeatAnnouncement,
  isWithinQuietHours,
} from '../../lib/commander/floorPaAnnouncer';

/**
 * Floor PA / Text-to-Speech Announcer Controller (Phase 5 - P5-18)
 *
 * Provides EN/ES toggle, opt-in mute control, quiet-hours indicator
 * (default 23:00-09:00 venue local time), and quick waitlist/tournament PA triggers.
 */
export default function FloorPaController({
  defaultLang = 'en',
  defaultMuted = true,
  quietHours = DEFAULT_QUIET_HOURS,
  timeZone = null,
  now = null,
  speechSynthesisRef = undefined,
}) {
  const [lang, setLang] = useState(defaultLang === 'es' ? 'es' : 'en');
  const [muted, setMuted] = useState(Boolean(defaultMuted));
  const [playerName, setPlayerName] = useState('');
  const [tableNumber, setTableNumber] = useState('1');
  const [lastResult, setLastResult] = useState(null);

  const currentNow = now ? new Date(now) : new Date();
  const quietNow = isWithinQuietHours(currentNow, { ...quietHours, timeZone });

  function triggerWaitlistCall() {
    const text = buildWaitlistSeatAnnouncement({
      playerName: playerName || 'Player',
      tableNumber: tableNumber || '1',
      lang,
    });
    const res = announceFloorPa({
      text,
      lang,
      muted,
      quietHours,
      now: currentNow,
      timeZone,
      speechSynthesisRef,
    });
    setLastResult(res);
  }

  function triggerLevelUpCall() {
    const text = buildTournamentClockAnnouncement({
      eventType: 'level_up',
      level: 2,
      smallBlind: 200,
      bigBlind: 400,
      ante: 400,
      lang,
    });
    const res = announceFloorPa({
      text,
      lang,
      muted,
      quietHours,
      now: currentNow,
      timeZone,
      speechSynthesisRef,
    });
    setLastResult(res);
  }

  return (
    <section
      data-testid="floor-pa-controller"
      style={{
        background: '#0A1829',
        border: '1px solid #445E77',
        borderRadius: '10px',
        padding: '16px',
        color: '#F2F7FF',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>Floor PA Announcer (TTS)</h3>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            data-testid="pa-lang-toggle"
            onClick={() => setLang((prev) => (prev === 'en' ? 'es' : 'en'))}
            style={{ padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77', cursor: 'pointer' }}
          >
            Language: {lang.toUpperCase()}
          </button>
          <button
            type="button"
            data-testid="pa-mute-toggle"
            onClick={() => setMuted((prev) => !prev)}
            style={{
              padding: '6px 10px',
              borderRadius: '6px',
              background: muted ? '#0F2236' : '#1054AE',
              color: '#F2F7FF',
              border: muted ? '1px solid #EF4444' : 'none',
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            {muted ? 'PA Muted (Opt-In)' : 'PA Active'}
          </button>
        </div>
      </div>

      <div style={{ fontSize: '12px', color: quietNow ? '#EF4444' : '#9FB3C8', marginBottom: '12px' }}>
        Quiet Hours: {quietHours.start} - {quietHours.end} {quietNow ? '(Quiet Hours Active - Suppressed)' : '(Open Window)'}
      </div>

      <div style={{ display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
        <input
          type="text"
          aria-label="Player Name"
          placeholder="Player Name"
          value={playerName}
          onChange={(e) => setPlayerName(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77' }}
        />
        <input
          type="text"
          aria-label="Table Number"
          placeholder="Table #"
          value={tableNumber}
          onChange={(e) => setTableNumber(e.target.value)}
          style={{ width: '80px', padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77' }}
        />
        <button
          type="button"
          data-testid="pa-announce-seat"
          onClick={triggerWaitlistCall}
          style={{ padding: '6px 12px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontWeight: 600 }}
        >
          Call Seat
        </button>
        <button
          type="button"
          data-testid="pa-announce-level"
          onClick={triggerLevelUpCall}
          style={{ padding: '6px 12px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontWeight: 600 }}
        >
          Announce Level Up
        </button>
      </div>

      {lastResult && (
        <div data-testid="pa-last-result" style={{ fontSize: '12px', color: '#BDD0E2', background: '#132A42', padding: '8px', borderRadius: '6px' }}>
          <strong>{lastResult.spoken ? 'Spoken' : `Suppressed (${lastResult.reason})`}:</strong> {lastResult.text}
        </div>
      )}
    </section>
  );
}
