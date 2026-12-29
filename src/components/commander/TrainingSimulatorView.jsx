import React, { useState } from 'react';
import {
  TRAINING_BANNER_TEXT,
  addWaitlistPlayer,
  advanceTournamentLevel,
  balanceTables,
  createTrainingSimulatorState,
  eliminateTournamentPlayer,
  openCashTable,
  resetTrainingSimulator,
  seatWaitlistPlayer,
  tickTournamentClock,
  toggleTournamentPause,
} from '../../lib/commander/trainingSimulator';

function formatClock(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Full-Floor Training / Shift-Simulator View (Phase 5 - P5-21)
 *
 * 100% in-memory, zero DB writes. Persistent high-visibility amber banner
 * guarantees staff always know they are in Training Mode.
 */
export default function TrainingSimulatorView() {
  const [sim, setSim] = useState(() => createTrainingSimulatorState());
  const [newPlayerName, setNewPlayerName] = useState('');
  const [selectedTable, setSelectedTable] = useState(2);

  const currentLevel = sim.tournament.levels[sim.tournament.current_level_index] || sim.tournament.levels[0];
  const activeTourneyPlayers = sim.tournament.players.filter((p) => p.status === 'active');

  return (
    <div style={{ minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'system-ui, sans-serif' }}>
      <div
        role="status"
        data-testid="training-mode-banner"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 50,
          background: '#EF4444',
          color: '#040D18',
          textAlign: 'center',
          padding: '10px 16px',
          fontWeight: 900,
          letterSpacing: '0.06em',
          fontSize: '15px',
          borderBottom: '2px solid #991B1B',
        }}
      >
        {TRAINING_BANNER_TEXT}
      </div>

      <main style={{ maxWidth: '1100px', margin: '0 auto', padding: '16px', boxSizing: 'border-box', width: '100%' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 800 }}>Full-Floor Training Simulator</h1>
            <p style={{ margin: '4px 0 0', color: '#9FB3C8', fontSize: '13px' }}>
              100% in-memory sandbox for Brush, Floor, and Tournament Director drills. Zero database writes.
            </p>
          </div>
          <button
            type="button"
            data-testid="reset-training-sim"
            onClick={() => setSim(resetTrainingSimulator())}
            style={{
              padding: '10px 16px',
              borderRadius: '8px',
              background: '#EF4444',
              color: '#040D18',
              border: 'none',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            1-Click Reset Simulator
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '16px' }}>
          {/* Brush / Waitlist Panel */}
          <section style={{ minWidth: 0, background: '#0A1829', borderRadius: '10px', padding: '16px', border: '1px solid #445E77' }}>
            <h2 style={{ marginTop: 0, fontSize: '16px' }}>Brush & Waitlist Seating ({sim.waitlist.length})</h2>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
              <input
                type="text"
                aria-label="Add Waitlist Player"
                placeholder="Player Name"
                value={newPlayerName}
                onChange={(e) => setNewPlayerName(e.target.value)}
                style={{ flex: 1, minWidth: 0, padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77' }}
              />
              <button
                type="button"
                data-testid="sim-add-waitlist"
                onClick={() => {
                  if (!newPlayerName.trim()) return;
                  setSim((prev) => addWaitlistPlayer(prev, { playerName: newPlayerName, gameType: 'NLH', stakes: '1/3' }));
                  setNewPlayerName('');
                }}
                style={{ padding: '6px 12px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer' }}
              >
                Add
              </button>
            </div>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {sim.waitlist.map((entry) => (
                <li key={entry.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#132A42', padding: '8px', borderRadius: '6px' }}>
                  <span>{entry.player_name} ({entry.stakes} {entry.game_type})</span>
                  <button
                    type="button"
                    onClick={() => setSim((prev) => seatWaitlistPlayer(prev, { entryId: entry.id, tableNumber: selectedTable }))}
                    style={{ padding: '4px 8px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontSize: '12px' }}
                  >
                    Seat T{selectedTable}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {/* Floor Table Balancing Panel */}
          <section style={{ minWidth: 0, background: '#0A1829', borderRadius: '10px', padding: '16px', border: '1px solid #445E77' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <h2 style={{ margin: 0, fontSize: '16px' }}>Floor Table Balancing</h2>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  data-testid="sim-balance-tables"
                  onClick={() => setSim((prev) => balanceTables(prev))}
                  style={{ padding: '6px 10px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontSize: '12px', fontWeight: 700 }}
                >
                  Auto-Balance
                </button>
                <button
                  type="button"
                  onClick={() => setSim((prev) => openCashTable(prev, { tableNumber: prev.tables.length + 1, gameType: 'NLH', stakes: '1/3' }))}
                  style={{ padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77', cursor: 'pointer', fontSize: '12px' }}
                >
                  + Table
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {sim.tables.map((t) => (
                <div
                  key={t.table_number}
                  onClick={() => setSelectedTable(t.table_number)}
                  style={{
                    background: '#132A42',
                    padding: '10px',
                    borderRadius: '6px',
                    border: selectedTable === t.table_number ? '1px solid #1054AE' : '1px solid #445E77',
                    cursor: 'pointer',
                  }}
                >
                  <strong>Table {t.table_number}</strong> - {t.stakes} {t.game_type} ({t.players.length}/{t.max_seats} Seated)
                </div>
              ))}
            </div>
          </section>

          {/* TD Tournament Clock & Eliminations Panel */}
          <section style={{ minWidth: 0, background: '#0A1829', borderRadius: '10px', padding: '16px', border: '1px solid #445E77' }}>
            <h2 style={{ marginTop: 0, fontSize: '16px' }}>TD Tournament Clock</h2>
            <div style={{ background: '#132A42', padding: '12px', borderRadius: '8px', marginBottom: '10px' }}>
              <div style={{ fontSize: '13px', color: '#9FB3C8' }}>{sim.tournament.name}</div>
              <div style={{ fontSize: '28px', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                {formatClock(sim.tournament.remaining_sec)}
              </div>
              <div style={{ fontSize: '13px' }}>
                Level {currentLevel.level}: {currentLevel.small_blind}/{currentLevel.big_blind} (Ante {currentLevel.ante}) | {activeTourneyPlayers.length} Left
              </div>
            </div>
            <div style={{ display: 'flex', gap: '6px', marginBottom: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setSim((prev) => toggleTournamentPause(prev))}
                style={{ padding: '6px 10px', borderRadius: '6px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77', cursor: 'pointer', fontSize: '12px' }}
              >
                {sim.tournament.paused ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                onClick={() => setSim((prev) => tickTournamentClock(prev, 300))}
                style={{ padding: '6px 10px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontSize: '12px' }}
              >
                Tick +5m
              </button>
              <button
                type="button"
                onClick={() => setSim((prev) => advanceTournamentLevel(prev))}
                style={{ padding: '6px 10px', borderRadius: '6px', background: '#1054AE', color: '#F2F7FF', border: 'none', cursor: 'pointer', fontSize: '12px' }}
              >
                Next Level
              </button>
            </div>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {activeTourneyPlayers.map((p) => (
                <li key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                  <span>{p.name} (T{p.table_number} S{p.seat})</span>
                  <button
                    type="button"
                    onClick={() => setSim((prev) => eliminateTournamentPlayer(prev, { playerId: p.id }))}
                    style={{ padding: '3px 8px', borderRadius: '4px', background: '#EF4444', color: '#040D18', border: 'none', cursor: 'pointer', fontSize: '11px' }}
                  >
                    Eliminate
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section style={{ minWidth: 0, marginTop: '16px', background: '#0A1829', borderRadius: '10px', padding: '14px', border: '1px solid #445E77' }}>
          <h3 style={{ marginTop: 0, fontSize: '14px' }}>Simulator Activity Log (In-Memory Only)</h3>
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#BDD0E2', overflowWrap: 'anywhere' }}>
            {sim.actionLog.slice(0, 10).map((line, idx) => (
              <li key={`${idx}-${line}`}>{line}</li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
