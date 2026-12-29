import React, { useEffect, useState } from 'react';
import { apiData, asArray, asObject } from '../../lib/commander/apiShape';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { loadEmergencySnapshot, saveEmergencySnapshot } from '../../lib/commander/emergencyPaperCache';

function formatDollars(cents) {
  const n = Number(cents || 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Offline Emergency Paper Floor Sheet (Phase 5 - P5-20)
 *
 * Renders a 1-click print-formatted room disaster-recovery sheet from either a
 * fresh `/api/compliance/room-snapshot` response or the locally cached
 * IndexedDB / `localStorage` snapshot when WAN connectivity is down.
 */
export default function EmergencyPaperSheet({
  venueId = null,
  initialBundle = null,
  onPrint = null,
}) {
  const [bundle, setBundle] = useState(() => (initialBundle ? asObject(initialBundle) : null));
  const [statusMsg, setStatusMsg] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialBundle) {
      setBundle(asObject(initialBundle));
      return;
    }
    if (!venueId) return;
    let active = true;
    loadEmergencySnapshot(venueId).then((cached) => {
      if (active && cached?.snapshot) {
        setBundle(asObject(cached.snapshot));
        setStatusMsg(`Loaded Offline Cached Snapshot From ${cached.cached_at}`);
      }
    });
    return () => { active = false; };
  }, [venueId, initialBundle]);

  async function refreshSnapshot() {
    setLoading(true);
    setStatusMsg('');
    try {
      const response = await commanderFetch('/api/commander/compliance/room-snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ venue_id: venueId }),
      });
      const json = await response.json();
      if (!response.ok || json?.success === false) {
        throw new Error('Snapshot Request Failed');
      }
      const nextBundle = apiData(json);
      setBundle(nextBundle);
      if (venueId) {
        await saveEmergencySnapshot(venueId, nextBundle);
      }
      setStatusMsg('Live DR Snapshot Captured And Cached Locally For Offline Print.');
    } catch {
      setStatusMsg('Live Snapshot Unavailable; Showing Cached Offline Floor Sheet If Present.');
    } finally {
      setLoading(false);
    }
  }

  function handlePrint() {
    if (typeof onPrint === 'function') {
      onPrint();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }

  const snapshot = asObject(bundle?.snapshot);
  const integrity = asObject(bundle?.integrity);
  const counts = asObject(snapshot.counts);
  const liabilities = asObject(snapshot.liabilities);
  const openSessions = asArray(snapshot.open_sessions);
  const activeWaitlist = asArray(snapshot.active_waitlist);
  const activeTournaments = asArray(snapshot.active_tournaments);

  return (
    <section
      data-testid="emergency-paper-sheet"
      style={{
        background: '#ffffff',
        color: '#111827',
        border: '1px solid #d1d5db',
        borderRadius: '10px',
        padding: '20px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800 }}>Emergency Paper Floor Sheet (DR Snapshot)</h2>
          <div style={{ fontSize: '12px', color: '#4b5563' }}>
            Generated: {snapshot.generated_at || 'Not Captured Yet'}
            {integrity.manifest_sha256 ? ` | SHA-256: ${String(integrity.manifest_sha256).slice(0, 16)}...` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            data-testid="capture-dr-snapshot"
            disabled={loading}
            onClick={refreshSnapshot}
            style={{ padding: '8px 12px', borderRadius: '6px', background: '#1d4ed8', color: '#ffffff', border: 'none', cursor: 'pointer', fontWeight: 600 }}
          >
            {loading ? 'Capturing...' : 'Capture DR Snapshot'}
          </button>
          <button
            type="button"
            data-testid="print-emergency-sheet"
            onClick={handlePrint}
            style={{ padding: '8px 12px', borderRadius: '6px', background: '#111827', color: '#ffffff', border: 'none', cursor: 'pointer', fontWeight: 600 }}
          >
            Print Paper Floor Sheet
          </button>
        </div>
      </div>

      {statusMsg && <p style={{ fontSize: '12px', color: '#1e40af', marginTop: 0 }}>{statusMsg}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '8px', marginBottom: '16px' }}>
        <div style={{ border: '1px solid #d1d5db', padding: '8px', borderRadius: '6px' }}>
          <div style={{ fontSize: '11px', color: '#6b7280' }}>Active Members</div>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{Number(counts.active_members || 0)}</div>
        </div>
        <div style={{ border: '1px solid #d1d5db', padding: '8px', borderRadius: '6px' }}>
          <div style={{ fontSize: '11px', color: '#6b7280' }}>Open Sessions</div>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{openSessions.length}</div>
        </div>
        <div style={{ border: '1px solid #d1d5db', padding: '8px', borderRadius: '6px' }}>
          <div style={{ fontSize: '11px', color: '#6b7280' }}>Active Waitlist</div>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{activeWaitlist.length}</div>
        </div>
        <div style={{ border: '1px solid #d1d5db', padding: '8px', borderRadius: '6px' }}>
          <div style={{ fontSize: '11px', color: '#6b7280' }}>Escrow + Box Liability</div>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{formatDollars(liabilities.combined_total_cents)}</div>
        </div>
      </div>

      <h3 style={{ fontSize: '14px', marginBottom: '6px' }}>Open Table Sessions ({openSessions.length})</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', marginBottom: '14px' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid #9ca3af', textAlign: 'left' }}>
            <th style={{ padding: '4px' }}>Table / Seat</th>
            <th style={{ padding: '4px' }}>Player</th>
            <th style={{ padding: '4px' }}>Status</th>
          </tr>
        </thead>
        <tbody>
          {openSessions.map((s) => (
            <tr key={s.id || `${s.table_number}-${s.seat_number}`} style={{ borderBottom: '1px solid #e5e7eb' }}>
              <td style={{ padding: '4px' }}>T{s.table_number} S{s.seat_number}</td>
              <td style={{ padding: '4px' }}>{s.player_name || 'Guest'}</td>
              <td style={{ padding: '4px' }}>{s.status}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 style={{ fontSize: '14px', marginBottom: '6px' }}>Active Waitlist ({activeWaitlist.length})</h3>
      <ul style={{ margin: '0 0 14px 16px', padding: 0, fontSize: '12px' }}>
        {activeWaitlist.map((w) => (
          <li key={w.id}>{w.player_name} - {w.stakes} {String(w.game_type || '').toUpperCase()} ({w.status})</li>
        ))}
      </ul>

      <h3 style={{ fontSize: '14px', marginBottom: '6px' }}>Active Tournaments ({activeTournaments.length})</h3>
      <ul style={{ margin: 0, padding: '0 0 0 16px', fontSize: '12px' }}>
        {activeTournaments.map((t) => (
          <li key={t.id}>{t.name} - Level {t.current_level || 1} ({t.status})</li>
        ))}
      </ul>
    </section>
  );
}
