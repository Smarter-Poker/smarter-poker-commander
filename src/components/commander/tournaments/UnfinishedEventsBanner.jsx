/**
 * "These events never got finished" prompt for the Tournaments screen.
 * Lazy-loaded; renders nothing when every live event is actually live.
 */
import { AlertTriangle } from 'lucide-react';
import { findUnfinishedTournaments } from '../../../lib/commander/unfinishedTournaments';

export default function UnfinishedEventsBanner({ tournaments, onOpen, nowMs }) {
  if (!nowMs) return null;
  const stale = findUnfinishedTournaments(tournaments, nowMs);
  if (stale.length === 0) return null;
  return (
    <div
      role="alert"
      style={{
        border: '1px solid #1054AE77', background: '#1054AE14', borderRadius: 12,
        padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#F2F7FF', fontWeight: 800, fontSize: 14 }}>
        <AlertTriangle size={16} aria-hidden="true" />
        {stale.length === 1 ? '1 Event Was Never Finished' : `${stale.length} Events Were Never Finished`}
      </div>
      <div style={{ color: '#BDD0E2', fontSize: 12 }}>
        Still Marked Live With No Clock Activity. Record The Result Or Cancel It So It Stops Showing As A Live Event.
      </div>
      {stale.slice(0, 5).map((t) => (
        <div key={t.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ color: '#fff', fontSize: 13, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t.name} <span style={{ color: '#9FB3C8', fontWeight: 400 }}>· Idle {t.idleHours >= 48 ? `${Math.floor(t.idleHours / 24)} Days` : `${t.idleHours} Hours`}</span>
          </span>
          <button
            type="button"
            onClick={() => onOpen(t.id)}
            style={{
              flex: '0 0 auto', minHeight: 44, padding: '0 14px', borderRadius: 8, border: '1px solid #1054AE',
              background: 'transparent', color: '#F2F7FF', fontWeight: 700, fontSize: 13, cursor: 'pointer',
            }}
          >
            Review
          </button>
        </div>
      ))}
    </div>
  );
}
