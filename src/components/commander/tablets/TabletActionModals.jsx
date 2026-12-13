/**
 * Lazy-loaded Interactive Modals for /commander/tablet/[tableNumber]
 *
 * Extracted from pages/commander/tablet/[tableNumber].js via next/dynamic({ ssr: false })
 * so First Load JS stays lean on dedicated table tablets:
 *  - Seat Away / TMW / Meal Lock Timer & ESC/POS Slip Modal
 *  - Player Service Request Modal
 *  - PIN-Gated Dealer Mode Switch / Tablet Pairing Modal
 */
import {
  Lock,
  UtensilsCrossed,
  Coffee,
  Coins,
  X,
  CheckCircle2,
  Loader2,
  Delete,
  Printer,
  Timer,
  Bell,
  AlertTriangle,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';

const STAFF_PIN_ENTRY_MIN = 4;

function handleBackdropKey(e, onClose) {
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
    e.preventDefault();
    onClose();
  }
}

export default function TabletActionModals({
  tableNum,
  maxSeats,
  data,
  preview,
  now,
  formatTime,
  seatTimerPresets,
  seatTimers,
  activeSeatModal,
  setActiveSeatModal,
  startSeatTimer,
  clearSeatTimer,
  callFloorToPickUp,
  pickupCallSeat,
  printingSlip,
  handlePrintSeatSlip,
  verifyTournamentPlayer,
  verifyingEntryId = '',
  serviceOpen,
  setServiceOpen,
  serviceType,
  setServiceType,
  serviceSeat,
  setServiceSeat,
  serviceNotes,
  setServiceNotes,
  serviceBusy,
  submitServiceRequest,
  pinOpen,
  setPinOpen,
  pinPurpose,
  pinValue,
  setPinValue,
  pinError,
  setPinError,
  pinBusy,
  verifyPinAndSwitch,
}) {
  return (
    <>
      {/* ── Seat Away / TMW / Meal Lock Timer & ESC/POS Slip Modal ─────── */}
      {activeSeatModal && (() => {
        const modalTimer = seatTimers[String(activeSeatModal.number)] || null;
        const modalRem = modalTimer && now !== null
          ? Math.max(0, Math.ceil((modalTimer.expiresAt - now) / 1000))
          : null;
        const modalExpired = Boolean(modalTimer && modalRem !== null && modalRem <= 0);
        const modalPlayer = activeSeatModal.player || activeSeatModal;
        const isTournPendingVerify = Boolean(
          modalPlayer?.is_tournament_player
          && (modalPlayer.pending_verification || modalPlayer.verified === false)
        );
        const modalEntryId = modalPlayer?.entry_id || modalPlayer?.id || '';
        const isVerifying = Boolean(modalEntryId && verifyingEntryId === modalEntryId);
        return (
          <div style={{ position: 'fixed', inset: 0, zIndex: 42, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
            <div
              role="button"
              tabIndex={0}
              aria-label="Close Seat Timer Modal"
              onClick={() => setActiveSeatModal(null)}
              onKeyDown={(e) => handleBackdropKey(e, () => setActiveSeatModal(null))}
              style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.82)' }}
            />
            <div className="cmd-device-sheet cmd-device-form-sheet" style={{ position: 'relative', border: '1px solid #445E77', borderRadius: 18, padding: 22, width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                    Seat {activeSeatModal.number} · {activeSeatModal.player?.player_name || 'Player'}
                  </h3>
                  {modalTimer && modalRem !== null && (
                    <p style={{ margin: '4px 0 0', fontSize: 13, fontWeight: 800, fontFamily: 'monospace', color: modalExpired ? '#EF4444' : '#F2F7FF' }}>
                      {modalTimer.label} · {modalExpired ? '0:00 EXPIRED' : formatTime(modalRem)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="cmd-device-close"
                  onClick={() => setActiveSeatModal(null)}
                  aria-label="Close"
                  style={{ minWidth: 44, minHeight: 44, borderRadius: 8, padding: 6, color: '#BDD0E2', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  <X size={18} />
                </button>
              </div>

              {isTournPendingVerify && typeof verifyTournamentPlayer === 'function' && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    background: 'rgba(239,68,68,0.14)',
                    border: '1px solid #EF4444',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#FCA5A5', textTransform: 'uppercase' }}>
                    <AlertTriangle size={15} color="#EF4444" aria-hidden="true" />
                    Pending Verification - Confirm Player Seated
                  </div>
                  <SatinButton
                    variant="primary"
                    size="md"
                    disabled={preview || isVerifying}
                    onClick={() => verifyTournamentPlayer(modalPlayer)}
                    style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontWeight: 800 }}
                  >
                    {isVerifying ? <Loader2 size={17} className="animate-spin" /> : <CheckCircle2 size={17} />}
                    {isVerifying ? 'Verifying...' : 'Verify Player Active'}
                  </SatinButton>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
                {seatTimerPresets.map((preset) => (
                  <button
                    key={preset.kind}
                    className="cmd-device-key"
                    aria-pressed={modalTimer?.kind === preset.kind}
                    type="button"
                    disabled={preview}
                    onClick={() => startSeatTimer(activeSeatModal.number, preset, activeSeatModal.player?.player_name)}
                    style={{
                      minHeight: 44, padding: '12px 8px', borderRadius: 12, cursor: 'pointer',
                      border: `2px solid ${modalTimer?.kind === preset.kind ? '#1054AE' : '#445E77'}`,
                      color: '#F2F7FF', fontSize: 12, fontWeight: 700,
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                    }}
                  >
                    <Timer size={18} color="#1054AE" />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>

              {modalTimer && (
                <div style={{ display: 'flex', gap: 8 }}>
                  {modalExpired && (
                    <button
                      type="button"
                      disabled={preview || pickupCallSeat === activeSeatModal.number}
                      onClick={() => callFloorToPickUp(activeSeatModal.number, modalTimer)}
                      className="cmd-device-key"
                      data-tone="danger"
                      style={{
                        flex: 1, minHeight: 44, padding: '12px', borderRadius: 10, border: 'none', cursor: 'pointer',
                        color: '#fff', fontSize: 13, fontWeight: 800,
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                      }}
                    >
                      <Bell size={16} /> Call Floor To Pick Up
                    </button>
                  )}
                  <button
                    type="button"
                    className="cmd-device-key"
                    disabled={preview}
                    onClick={() => clearSeatTimer(activeSeatModal.number)}
                    style={{
                      flex: 1, minHeight: 44, padding: '12px', borderRadius: 10, border: '1px solid #445E77',
                      color: '#BDD0E2', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    Clear Timer
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={printingSlip}
                onClick={() => handlePrintSeatSlip(activeSeatModal)}
                className="cmd-device-key"
                data-tone="primary"
                style={{
                  minHeight: 44, padding: '12px', borderRadius: 12, border: '1px solid #1054AE', cursor: 'pointer',
                  color: '#F2F7FF', fontSize: 14, fontWeight: 700,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                }}
              >
                <Printer size={18} color="#1054AE" /> ESC/POS Print Seat Slip
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── Player Service Request Modal ──────────────────── */}
      {serviceOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div
            role="button"
            tabIndex={0}
            aria-label="Close Service Request Modal"
            onClick={() => setServiceOpen(false)}
            onKeyDown={(e) => handleBackdropKey(e, () => setServiceOpen(false))}
            style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.82)' }}
          />
          <div className="cmd-device-sheet cmd-device-form-sheet" style={{ position: 'relative', border: '1px solid #445E77', borderRadius: 18, padding: 24, width: '100%', maxWidth: 400, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>Table {tableNum} Service</h3>
              <button
                type="button"
                className="cmd-device-close"
                onClick={() => setServiceOpen(false)}
                aria-label="Close"
                style={{ minWidth: 44, minHeight: 44, borderRadius: 8, padding: 6, color: '#BDD0E2', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={18} />
              </button>
            </div>
            {preview && <p role="status">Preview Mode. Open The Table Link On Its Tablet To Send Requests.</p>}
            {data?.access === 'device' && (
              <div aria-live="polite">
                {data.pairing_label && <p>Paired Tablet {data.pairing_label}</p>}
                {data.floor_call && <p>Last Floor Call · {(data.floor_call.status || '').replaceAll('_', ' ')}</p>}
                {data.recent_service_requests === null
                  ? 'Service Status Unavailable'
                  : data.recent_service_requests?.map((r) => (
                    <div key={r.id}>{r.request_type} · {(r.status || '').replaceAll('_', ' ')} · {new Date(r.created_at).toLocaleTimeString()}</div>
                  ))}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
              {[
                { key: 'food', label: 'Food', Icon: UtensilsCrossed },
                { key: 'drink', label: 'Drink', Icon: Coffee },
                { key: 'chips', label: 'Chip Runner', Icon: Coins },
                ...(data?.access === 'device' ? [{ key: 'floor', label: 'Call Floor', Icon: Bell }] : []),
              ].map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setServiceType(key)}
                  className="cmd-device-key"
                  aria-pressed={serviceType === key}
                  style={{
                    minHeight: 44, padding: '12px 8px', borderRadius: 12, cursor: 'pointer',
                    border: `2px solid ${serviceType === key ? '#1054AE' : '#445E77'}`,
                    color: '#F2F7FF', fontSize: 13, fontWeight: 700,
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                  }}
                >
                  <Icon size={20} color="#1054AE" /> {label}
                </button>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
              {Array.from({ length: maxSeats }, (_, i) => String(i + 1)).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setServiceSeat(serviceSeat === s ? '' : s)}
                  className="cmd-device-key"
                  aria-pressed={serviceSeat === s}
                  style={{
                    minWidth: 44, minHeight: 44, padding: '8px 0', borderRadius: 8, cursor: 'pointer',
                    border: `1px solid ${serviceSeat === s ? '#1054AE' : '#445E77'}`,
                    color: '#F2F7FF', fontSize: 12, fontWeight: 700,
                  }}
                >
                  S{s}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={serviceNotes}
              onChange={(e) => setServiceNotes(e.target.value)}
              placeholder="Optional Order Or Chip Details..."
              style={{ padding: '12px 14px', borderRadius: 10, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14 }}
            />
            <button
              type="button"
              onClick={submitServiceRequest}
              className="cmd-device-key"
              data-tone="primary"
              disabled={serviceBusy || preview}
              style={{
                minHeight: 44, padding: '14px', borderRadius: 12, border: 'none', cursor: 'pointer',
                color: '#fff', fontSize: 15, fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              }}
            >
              {serviceBusy ? <Loader2 size={18} /> : <CheckCircle2 size={18} />} Send Request
            </button>
          </div>
        </div>
      )}

      {/* ── PIN-Gated Dealer Mode Switch / Pair / Audit Modal (zIndex 70: above revoked & Wave 3 overlays) ── */}
      {pinOpen && (
        <div
          data-testid="tablet-pin-modal"
          style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            role="button"
            tabIndex={0}
            aria-label="Close PIN Modal"
            onClick={() => setPinOpen(false)}
            onKeyDown={(e) => handleBackdropKey(e, () => setPinOpen(false))}
            style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.86)' }}
          />
          <div className="cmd-device-sheet cmd-device-form-sheet" style={{ position: 'relative', border: '1px solid #445E77', borderRadius: 18, padding: 24, width: '100%', maxWidth: 320, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ textAlign: 'center' }}>
              <Lock size={28} color="#1054AE" style={{ margin: '0 auto 8px' }} />
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                {pinPurpose === 'pair'
                  ? 'Pair This Tablet'
                  : pinPurpose === 'audit'
                    ? 'Verify Staff PIN For Table Audit'
                    : 'Switch To Dealer Mode'}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: '#BDD0E2' }}>Enter Staff 4-Digit PIN</p>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              {Array.from({ length: Math.max(STAFF_PIN_ENTRY_MIN, Math.min(STAFF_PIN_ENTRY_MAX, pinValue.length)) }, (_, i) => i).map((i) => (
                <div
                  key={i}
                  style={{
                    width: 40, height: 48, borderRadius: 10,
                    background: pinValue.length > i ? '#0C55C0' : '#040D18',
                    border: `2px solid ${pinValue.length > i ? '#1054AE' : '#445E77'}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >
                  {pinValue.length > i && <div style={{ width: 12, height: 12, borderRadius: '50%', background: '#fff' }} />}
                </div>
              ))}
            </div>
            {pinError && <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: '#EF4444', textAlign: 'center' }}>{pinError}</p>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button
                  key={d}
                  type="button"
                  className="cmd-device-key"
                  onClick={() => { if (pinValue.length < STAFF_PIN_ENTRY_MAX) { setPinValue((v) => v + d); setPinError(''); } }}
                  style={{
                    minWidth: 44, minHeight: 44, padding: '12px 0', borderRadius: 10, border: '1px solid #445E77',
                    color: '#F2F7FF', fontSize: 20, fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  {d}
                </button>
              ))}
              <button
                type="button"
                className="cmd-device-key"
                onClick={() => { setPinValue(''); setPinError(''); }}
                style={{
                  minWidth: 44, minHeight: 44, padding: '12px 0', borderRadius: 10, border: '1px solid #445E77',
                  color: '#EF4444', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                }}
              >
                Clear
              </button>
              <button
                type="button"
                className="cmd-device-key"
                onClick={() => { if (pinValue.length < STAFF_PIN_ENTRY_MAX) { setPinValue((v) => v + '0'); setPinError(''); } }}
                style={{
                  minWidth: 44, minHeight: 44, padding: '12px 0', borderRadius: 10, border: '1px solid #445E77',
                  color: '#F2F7FF', fontSize: 20, fontWeight: 700, cursor: 'pointer',
                }}
              >
                0
              </button>
              <button
                type="button"
                className="cmd-device-key"
                aria-label="Backspace"
                onClick={() => { setPinValue((v) => v.slice(0, -1)); setPinError(''); }}
                style={{
                  minWidth: 44, minHeight: 44, padding: '12px 0', borderRadius: 10, border: '1px solid #445E77',
                  color: '#F2F7FF', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                }}
              >
                <Delete size={18} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="cmd-device-key"
                onClick={() => setPinOpen(false)}
                style={{ flex: 1, minHeight: 44, padding: '12px', borderRadius: 10, color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cmd-device-key"
                data-tone="primary"
                onClick={verifyPinAndSwitch}
                disabled={pinBusy || pinValue.length < STAFF_PIN_ENTRY_MIN || pinValue.length > STAFF_PIN_ENTRY_MAX}
                style={{
                  flex: 1, minHeight: 44, padding: '12px', borderRadius: 10, border: 'none', color: '#fff',
                  fontSize: 14, fontWeight: 700, cursor: 'pointer', opacity: pinBusy || pinValue.length < STAFF_PIN_ENTRY_MIN || pinValue.length > STAFF_PIN_ENTRY_MAX ? 0.5 : 1,
                }}
              >
                {pinBusy ? 'Checking...' : 'Unlock'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
