import React, { useEffect, useState } from 'react';
import { computePrePushPacingState } from '../../../lib/commander/dealerBreakRouter';

/**
 * Silent 3-Minute Pre-Push Pacing Banner (Phase 5 - P5-13)
 *
 * Visual-only indicator for dealer tablets and floor rotation monitors.
 * Never plays audio chimes so live table action is never disrupted.
 */
export default function PrePushPacingBanner({
  downStartedAt,
  downDurationMin = 30,
  warnLeadMin = 3,
  tableNumber = null,
  dealerName = '',
  nextTableNumber = null,
  nowMs = null,
}) {
  const [tickNow, setTickNow] = useState(() => (nowMs != null ? Number(nowMs) : Date.now()));

  useEffect(() => {
    if (nowMs != null) {
      setTickNow(Number(nowMs));
      return undefined;
    }
    const id = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [nowMs]);

  const pacing = computePrePushPacingState(downStartedAt, downDurationMin, warnLeadMin, tickNow);
  if (!pacing.valid || !pacing.shouldWarn) return null;

  const isOverdue = pacing.isOverdue;
  const bgStyle = isOverdue
    ? { background: '#132A42', borderColor: '#EF4444', color: '#F2F7FF' }
    : { background: '#132A42', borderColor: '#1054AE', color: '#F2F7FF' };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pre-push-pacing-banner"
      data-pacing-status={pacing.status}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '10px 14px',
        borderRadius: '8px',
        border: `1px solid ${bgStyle.borderColor}`,
        background: bgStyle.background,
        color: bgStyle.color,
        fontSize: '14px',
        fontWeight: 600,
      }}
    >
      <div>
        <span style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          {isOverdue ? 'Push Overdue (Silent)' : 'Pre-Push Warning (Silent)'}
        </span>
        {tableNumber != null ? ` - Table ${tableNumber}` : ''}
        {dealerName ? ` (${dealerName})` : ''}
        {nextTableNumber != null ? ` -> Next: Table ${nextTableNumber}` : ''}
      </div>
      <div style={{ fontVariantNumeric: 'tabular-nums', fontSize: '16px', fontWeight: 700 }}>
        {pacing.formattedRemaining}
      </div>
    </div>
  );
}
