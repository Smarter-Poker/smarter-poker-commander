/**
 * Lazy-loaded Wave 3 Status Overlays for /commander/tablet/[tableNumber]
 *
 * Extracted via next/dynamic({ ssr: false }) so First Load JS stays well under
 * the /commander/tablet/[tableNumber] budget while preserving immediate tablet
 * rendering for:
 *  - mode="banner": Live Floor Directives Banner with one-tap "Got It" ack
 *  - mode="modals": Flashing Ping Identify Modal + Revoked/Reassigned Recovery Screen
 */
import { AlertTriangle, Bell, CheckCircle2, MessageSquare, Radio, ShieldOff } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export default function TabletWave3Overlays({
  mode,
  tableNum,
  preview,
  visibleDirectives = [],
  ackingDirectiveId = null,
  onAcknowledgeDirective,
  pingActive = false,
  onDismissPing,
  revokedState,
  onRePairTablet,
  onOpenPairPin,
}) {
  if (mode === 'banner') {
    if (!visibleDirectives.length) return null;
    return (
      <div
        role="region"
        aria-label="Floor Directives"
        data-testid="tablet-directive-banner"
        style={{
          padding: '10px 16px',
          background: 'rgba(10,24,41,0.98)',
          borderBottom: '2px solid #1054AE',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {visibleDirectives.map((dir) => {
          const isUrgent = dir.priority === 'urgent';
          const sentTime = dir.created_at
            ? new Date(dir.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            : '';
          return (
            <div
              key={dir.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                padding: '10px 14px',
                borderRadius: 12,
                background: isUrgent ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.14)',
                border: `2px solid ${isUrgent ? '#EF4444' : '#1054AE'}`,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4, color: isUrgent ? '#FCA5A5' : '#F2F7FF' }}>
                  <MessageSquare size={15} color="currentColor" aria-hidden="true" />
                  <span style={{ fontSize: 11, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 1, color: isUrgent ? '#FCA5A5' : '#F2F7FF' }}>
                    {isUrgent ? 'Urgent Floor Directive' : 'Floor Directive'}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 600, color: '#BDD0E2' }}>
                    {dir.sent_by_name || 'Floor Staff'}{sentTime ? ` · ${sentTime}` : ''}
                  </span>
                </div>
                <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', lineHeight: 1.3 }}>
                  {dir.message}
                </div>
              </div>
              <SatinButton
                variant={isUrgent ? 'danger' : 'primary'}
                size="md"
                disabled={preview || ackingDirectiveId === dir.id}
                onClick={() => onAcknowledgeDirective?.(dir)}
                style={{ minHeight: 44, minWidth: 112, flexShrink: 0 }}
              >
                <CheckCircle2 size={16} aria-hidden="true" />
                {ackingDirectiveId === dir.id ? 'Sending...' : 'Got It'}
              </SatinButton>
            </div>
          );
        })}
      </div>
    );
  }

  if (mode === 'modals') {
    if (preview) return null;
    return (
      <>
        {pingActive && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={`Identify This Tablet - Table ${tableNum}`}
            data-testid="tablet-ping-modal"
            data-dark-surface="true"
            style={{
              position: 'fixed', inset: 0, zIndex: 48,
              background: 'rgba(4,13,24,0.9)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: 24,
            }}
          >
            <div
              style={{
                width: '100%', maxWidth: 520,
                borderRadius: 22, padding: 32,
                background: '#0A1829',
                border: '4px solid #1054AE',
                color: '#F2F7FF',
                textAlign: 'center',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16,
                animation: 'ping-flash 0.9s ease-in-out infinite',
              }}
            >
              <Radio size={56} color="currentColor" aria-hidden="true" />
              <h2 style={{ margin: 0, fontSize: 30, fontWeight: 900, color: '#F2F7FF' }}>
                Identify This Tablet - Table {tableNum}
              </h2>
              <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#BDD0E2' }}>
                Floor Staff Pinged This Device From Table Tablets.
              </p>
              <SatinButton
                variant="primary"
                size="lg"
                onClick={onDismissPing}
                style={{ minHeight: 52, minWidth: 220, marginTop: 8 }}
              >
                Dismiss Ping
              </SatinButton>
            </div>
          </div>
        )}

        {revokedState?.revoked && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="This Tablet Was Revoked Or Reassigned"
            data-testid="tablet-revoked-screen"
            data-dark-surface="true"
            style={{
              position: 'fixed', inset: 0, zIndex: 50,
              background: 'rgba(4,13,24,0.97)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: 24,
            }}
          >
            <div
              style={{
                width: '100%', maxWidth: 480,
                borderRadius: 20, padding: 32,
                background: '#0A1829',
                border: '2px solid #EF4444',
                textAlign: 'center',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14,
              }}
            >
              <ShieldOff size={52} color="#FCA5A5" aria-hidden="true" />
              <h2 style={{ margin: 0, fontSize: 24, fontWeight: 900, color: '#F2F7FF' }}>
                This Tablet Was Revoked Or Reassigned
              </h2>
              <p style={{ margin: 0, fontSize: 14, color: '#BDD0E2', lineHeight: 1.5 }}>
                {revokedState.reason || 'This Tablet Credential Is No Longer Valid For This Table.'}
              </p>
              {revokedState.reassignedToTable && (
                <div style={{
                  padding: '6px 14px', borderRadius: 999,
                  background: 'rgba(16,84,174,0.16)', border: '1px solid #1054AE',
                  color: '#F2F7FF', fontSize: 13, fontWeight: 800,
                }}>
                  Reassigned To Table {revokedState.reassignedToTable}
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, width: '100%', marginTop: 10, flexWrap: 'wrap' }}>
                <SatinButton
                  variant="primary"
                  size="lg"
                  onClick={onRePairTablet}
                  style={{ flex: 1, minHeight: 48 }}
                >
                  Re-Pair Tablet
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="lg"
                  onClick={onOpenPairPin}
                  style={{ flex: 1, minHeight: 48 }}
                >
                  Enter Staff PIN
                </SatinButton>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function TabletExpiredTimersAlert({
  expiredSeatTimers = [],
  toolsBarH = 0,
  isTournamentTable = false,
  preview = false,
  pickupCallSeat = null,
  onCallFloorToPickUp,
  onClearSeatTimer,
}) {
  if (!expiredSeatTimers.length) return null;
  return (
    <div
      role="alert"
      style={{
        position: 'absolute',
        top: toolsBarH + (isTournamentTable ? 116 : 56),
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 28,
        width: '92%',
        maxWidth: 680,
        background: 'rgba(239,68,68,0.22)',
        border: '2px solid #EF4444',
        borderRadius: 14,
        padding: '10px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        backdropFilter: 'blur(8px)',
        boxShadow: '0 8px 28px rgba(239,68,68,0.35)',
      }}
    >
      {expiredSeatTimers.map(({ seatNum, info }) => (
        <div key={seatNum} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
            <AlertTriangle size={16} color="#EF4444" />
            <span>Seat {seatNum} ({info.playerName}) · {info.label} Expired 0:00</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SatinButton
              variant="danger"
              type="button"
              disabled={preview || pickupCallSeat === seatNum}
              onClick={() => onCallFloorToPickUp?.(seatNum, info)}
              style={{ padding: '7px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', color: '#fff', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5 }}
            >
              <Bell size={13} /> Call Floor To Pick Up
            </SatinButton>
            <SatinButton
              variant="secondary"
              type="button"
              disabled={preview}
              onClick={() => onClearSeatTimer?.(seatNum)}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #445E77', color: '#BDD0E2', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
            >
              Clear
            </SatinButton>
          </div>
        </div>
      ))}
    </div>
  );
}

export { default as TabletBatchVerifyModal } from './TabletBatchVerifyModal';
export { default as TabletAuditDrawer } from './TabletAuditDrawer';
export { default as DealerChipCountModal } from './DealerChipCountModal';
export { default as TabletStatusStrip } from './TabletStatusStrip';
export * as tabletOfflineQueue from '../../../lib/commander/tabletOfflineQueue';
export * as tabletTelemetry from '../../../lib/commander/tabletTelemetry';

export function buildTabletSeatReceiptConfig({
  seatObj = null,
  tableNum,
  gameType,
  stakes,
  occupiedCount,
  maxSeats,
  dealerName,
  seatArr = [],
  seatTimers = {},
  activeRulesList = [],
  venueName,
  venueLogoUrl,
}) {
  const targetPlayer = seatObj?.player || null;
  const lines = [
    { label: 'Table', value: `Table ${tableNum}` },
    { label: 'Game', value: `${gameType}${stakes ? ` ${stakes}` : ''}` },
  ];
  if (seatObj) {
    lines.push({ label: 'Seat', value: `Seat ${seatObj.number}` });
    lines.push({ label: 'Player', value: targetPlayer?.player_name || 'Open Seat' });
    const timerEntry = seatTimers[String(seatObj.number)];
    if (timerEntry) lines.push({ label: 'Timer', value: timerEntry.label });
  } else {
    lines.push({ label: 'Occupied', value: `${occupiedCount} / ${maxSeats}` });
    lines.push({ label: 'Dealer', value: dealerName || 'Unassigned' });
    seatArr.filter((s) => s.player).forEach((s) => {
      lines.push({ label: `Seat ${s.number}`, value: s.player.player_name });
    });
  }
  if (activeRulesList.length > 0) {
    lines.push({ label: 'House Rules', value: activeRulesList.join(', ') });
  }
  lines.push({ label: 'Printed', value: new Date().toLocaleString() });

  return {
    venueName: venueName || 'Club Commander',
    venueLogoUrl,
    title: seatObj ? 'TABLE SEAT SLIP' : 'TABLE ROSTER SLIP',
    lines,
    footer: ['Club Commander Table Display'],
  };
}
