/**
 * Lazy-Loaded Escrow Private Table Booking Modal for /commander/tables
 * Loaded via next/dynamic({ ssr: false }) to keep /commander/tables First-Load JS slim.
 */
import { useState, useEffect, useCallback } from 'react';
import { X, ShieldCheck, Lock, Loader2, CheckCircle2, Ban, CalendarClock } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { tableDisplayName } from '../../../lib/commander/tableLabel';

const STATUS_BADGE = {
  reserved: { bg: 'rgba(34, 211, 238, 0.14)', border: '#22D3EE', text: '#22D3EE', label: 'Escrow Held' },
  completed: { bg: 'rgba(16, 185, 129, 0.14)', border: '#10B981', text: '#10B981', label: 'Deposit Released' },
  cancelled: { bg: 'rgba(239, 68, 68, 0.14)', border: '#EF4444', text: '#EF4444', label: 'Refunded & Cancelled' },
};

function toLocalDateTimeInputValue(dateObj) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}T${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
}

function formatBookingTimestamp(isoString) {
  if (!isoString) return 'Not Scheduled';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function PrivateTableBookingModal({
  venueId,
  tables = [],
  selectedTable = null,
  onClose,
  onBookingChange,
  onToast,
  requestConfirm,
}) {
  const [activeView, setActiveView] = useState('book'); // 'book' | 'active'
  const [bookings, setBookings] = useState([]);
  const [summary, setSummary] = useState({ active_count: 0, total_escrow_held: 0, released_count: 0 });
  const [loadingList, setLoadingList] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const [tableNumber, setTableNumber] = useState(
    selectedTable?.table_number ? String(selectedTable.table_number) : String(tables[0]?.table_number || 1)
  );
  const [hostName, setHostName] = useState('');
  const [seatCount, setSeatCount] = useState(selectedTable?.max_seats || 9);
  const [depositAmount, setDepositAmount] = useState('500');
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('$5/$10');
  const [escrowId, setEscrowId] = useState('');
  const [startTime, setStartTime] = useState('');
  const [notes, setNotes] = useState('');

  // Populate default start time after client mount (hydration-safe)
  useEffect(() => {
    const nextHour = new Date(Date.now() + 60 * 60 * 1000);
    nextHour.setMinutes(0, 0, 0);
    setStartTime(toLocalDateTimeInputValue(nextHour));
  }, []);

  const loadBookings = useCallback(async (signal) => {
    if (!venueId) return;
    setLoadingList(true);
    setErrorMsg('');
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/tables/private-booking?venue_id=${venueId}`, opts);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Private Table Bookings'));
        return;
      }
      const d = apiData(json);
      setBookings(asArray(d.bookings));
      setSummary(asObject(d.summary));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorMsg('Failed To Load Private Table Bookings');
      }
    } finally {
      setLoadingList(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadBookings(ctrl.signal);
    return () => ctrl.abort();
  }, [loadBookings]);

  const handleCreateBooking = async (e) => {
    e.preventDefault();
    if (submitting || !venueId) return;
    setErrorMsg('');

    const parsedTable = parseInt(tableNumber, 10);
    const parsedDeposit = parseFloat(depositAmount);
    if (!Number.isInteger(parsedTable) || parsedTable < 1) {
      setErrorMsg('Select A Valid Table Number');
      return;
    }
    if (!hostName.trim() || hostName.trim().length < 2) {
      setErrorMsg('Host Name Must Be At Least 2 Characters');
      return;
    }
    if (!Number.isFinite(parsedDeposit) || parsedDeposit <= 0) {
      setErrorMsg('Escrow Deposit Must Be Greater Than Zero');
      return;
    }
    if (!startTime) {
      setErrorMsg('Start Date And Time Is Required');
      return;
    }

    setSubmitting(true);
    try {
      const isoStart = new Date(startTime).toISOString();
      const res = await commanderFetch('/api/commander/tables/private-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          venue_id: venueId,
          tableNumber: parsedTable,
          hostName: hostName.trim(),
          seatCount: Number(seatCount) || 9,
          depositAmount: parsedDeposit,
          startTime: isoStart,
          game_type: gameType,
          stakes,
          escrow_id: escrowId.trim() || undefined,
          notes: notes.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Private Table Booking'));
        return;
      }
      const d = apiData(json);
      setBookings(asArray(d.bookings));
      setSummary(asObject(d.summary));
      setHostName('');
      setEscrowId('');
      setNotes('');
      setActiveView('active');
      onToast?.({ type: 'success', text: `Table ${parsedTable} Reserved With $${parsedDeposit.toLocaleString()} Escrow` });
      onBookingChange?.();
    } catch {
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  const executeBookingAction = async (booking, actionType) => {
    if (!booking?.id || busyBookingId) return;
    setBusyBookingId(booking.id);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/tables/private-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: actionType,
          venue_id: venueId,
          booking_id: booking.id,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Private Table Booking'));
        return;
      }
      const d = apiData(json);
      setBookings(asArray(d.bookings));
      setSummary(asObject(d.summary));
      onToast?.({
        type: 'success',
        text: actionType === 'release_deposit'
          ? `Escrow Deposit Released For Table ${booking.table_number}`
          : `Private Booking Cancelled For Table ${booking.table_number}`,
      });
      onBookingChange?.();
    } catch {
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setBusyBookingId(null);
    }
  };

  const triggerBookingAction = (booking, actionType) => {
    const label = actionType === 'release_deposit' ? 'Release Escrow Deposit' : 'Cancel Booking & Refund';
    const promptText = actionType === 'release_deposit'
      ? `Release $${Number(booking.deposit_amount || 0).toLocaleString()} Escrow Deposit For Table ${booking.table_number} (${booking.host_name})?`
      : `Cancel Private Booking On Table ${booking.table_number} And Refund $${Number(booking.deposit_amount || 0).toLocaleString()} Escrow?`;

    if (typeof requestConfirm === 'function') {
      requestConfirm(promptText, () => executeBookingAction(booking, actionType), {
        confirmLabel: label,
        variant: actionType === 'cancel' ? 'danger' : 'primary',
      });
    } else {
      executeBookingAction(booking, actionType);
    }
  };

  const activeCount = Number(summary.active_count || 0);
  const totalHeld = Number(summary.total_escrow_held || 0);

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(10, 24, 41, 0.82)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 100, padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Private Table Escrow Booking"
        style={{
          background: '#0A1829', border: '1px solid #445E77', borderRadius: '14px',
          width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          padding: '16px 20px', borderBottom: '1px solid #1E3A5F',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          position: 'sticky', top: 0, background: '#0A1829', zIndex: 5,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Lock size={18} color="#22D3EE" />
            <div>
              <h2 style={{ color: '#F2F7FF', fontWeight: 700, fontSize: '16px', margin: 0 }}>
                Escrow Private Table Booking
              </h2>
              <p style={{ color: '#9FB3C8', fontSize: '12px', margin: '2px 0 0' }}>
                {activeCount} Active Reservations · ${totalHeld.toLocaleString()} Held In Escrow
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Private Table Booking Modal"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}
          >
            <X size={20} color="#A9BDD1" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div style={{ display: 'flex', gap: '8px', padding: '12px 20px 0' }}>
          <button
            type="button"
            onClick={() => setActiveView('book')}
            style={{
              flex: 1, minHeight: 38, borderRadius: '8px', fontSize: '13px', fontWeight: 700,
              cursor: 'pointer', border: `1px solid ${activeView === 'book' ? '#1981EC' : '#1E3A5F'}`,
              background: activeView === 'book' ? '#1981EC' : '#0D192E',
              color: activeView === 'book' ? '#FFFFFF' : '#A9BDD1',
            }}
          >
            New Escrow Reservation
          </button>
          <button
            type="button"
            onClick={() => setActiveView('active')}
            style={{
              flex: 1, minHeight: 38, borderRadius: '8px', fontSize: '13px', fontWeight: 700,
              cursor: 'pointer', border: `1px solid ${activeView === 'active' ? '#1981EC' : '#1E3A5F'}`,
              background: activeView === 'active' ? '#1981EC' : '#0D192E',
              color: activeView === 'active' ? '#FFFFFF' : '#A9BDD1',
            }}
          >
            Bookings Ledger ({bookings.length})
          </button>
        </div>

        <div style={{ padding: '16px 20px 20px' }}>
          {errorMsg && (
            <div
              role="alert"
              style={{
                marginBottom: '14px', padding: '10px 12px', borderRadius: '8px',
                background: 'rgba(239, 68, 68, 0.14)', border: '1px solid #EF4444',
                color: '#F2F7FF', fontSize: '13px', fontWeight: 600,
              }}
            >
              {errorMsg}
            </div>
          )}

          {activeView === 'book' ? (
            <form onSubmit={handleCreateBooking} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Table Number
                  </label>
                  {tables.length > 0 ? (
                    <select
                      value={tableNumber}
                      onChange={(e) => setTableNumber(e.target.value)}
                      style={{
                        width: '100%', height: '42px', padding: '0 10px', borderRadius: '8px',
                        background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '14px',
                      }}
                    >
                      {tables.map((t) => (
                        <option key={t.id || t.table_number} value={t.table_number}>
                          {tableDisplayName(t.table_number, t.table_name)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="number"
                      min="1"
                      max="500"
                      required
                      value={tableNumber}
                      onChange={(e) => setTableNumber(e.target.value)}
                      style={{
                        width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                        background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '14px',
                      }}
                    />
                  )}
                </div>

                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Host Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Private Game Host"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    style={{
                      width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '14px',
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Refundable Escrow Deposit ($)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={depositAmount}
                    onChange={(e) => setDepositAmount(e.target.value)}
                    style={{
                      width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#22D3EE', fontSize: '14px', fontWeight: 700,
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Seat Count
                  </label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {[6, 8, 9, 10].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSeatCount(n)}
                        style={{
                          flex: 1, height: '42px', borderRadius: '8px', fontSize: '13px', fontWeight: 700,
                          border: 'none', cursor: 'pointer',
                          background: Number(seatCount) === n ? '#1981EC' : '#132240',
                          color: Number(seatCount) === n ? '#FFFFFF' : '#A9BDD1',
                        }}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Game Type
                  </label>
                  <select
                    value={gameType}
                    onChange={(e) => setGameType(e.target.value)}
                    style={{
                      width: '100%', height: '42px', padding: '0 10px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '14px',
                    }}
                  >
                    <option value="NLH">NLH</option>
                    <option value="PLO">PLO</option>
                    <option value="PLO5">PLO5</option>
                    <option value="MIXED">Mixed</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Stakes
                  </label>
                  <input
                    type="text"
                    value={stakes}
                    onChange={(e) => setStakes(e.target.value)}
                    placeholder="$5/$10"
                    style={{
                      width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '14px',
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Start Date & Time
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    style={{
                      width: '100%', height: '42px', padding: '0 10px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '13px',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                    Escrow Reference ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={escrowId}
                    onChange={(e) => setEscrowId(e.target.value)}
                    placeholder="Linked Escrow UUID"
                    style={{
                      width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                      background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '13px',
                    }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', color: '#A9BDD1', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                  VIP Room Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Dedicated Dealer, Chip Set, Or Food Service"
                  style={{
                    width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                    background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF', fontSize: '13px',
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  onClick={onClose}
                  style={{
                    flex: 1, minHeight: 44, background: '#132240', color: '#A9BDD1',
                    fontWeight: 600, borderRadius: '8px', border: '1px solid #445E77', cursor: 'pointer', fontSize: '14px',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  style={{
                    flex: 2, minHeight: 44, background: '#1981EC', color: '#FFFFFF',
                    fontWeight: 700, borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '14px',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                    opacity: submitting ? 0.5 : 1,
                  }}
                >
                  {submitting ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
                  {submitting ? 'Reserving Table...' : 'Hold Escrow & Reserve Table'}
                </button>
              </div>
            </form>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {loadingList ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '32px 0' }}>
                  <Loader2 size={24} className="animate-spin" color="#86DAFF" />
                </div>
              ) : bookings.length === 0 ? (
                <div style={{
                  padding: '32px 16px', textAlign: 'center', borderRadius: '10px',
                  background: '#0D192E', border: '1px solid #1E3A5F', color: '#9FB3C8', fontSize: '13px',
                }}>
                  No Private Table Escrow Bookings Yet
                </div>
              ) : (
                bookings.map((b) => {
                  const badge = STATUS_BADGE[b.status] || STATUS_BADGE.reserved;
                  const isBusy = busyBookingId === b.id;
                  return (
                    <div
                      key={b.id}
                      style={{
                        padding: '12px 14px', borderRadius: '10px',
                        background: '#0D192E', border: '1px solid #1E3A5F',
                        display: 'flex', flexDirection: 'column', gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                        <div>
                          <div style={{ color: '#F2F7FF', fontWeight: 700, fontSize: '14px' }}>
                            Table {b.table_number} · {b.host_name}
                          </div>
                          <div style={{ color: '#9FB3C8', fontSize: '12px', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <CalendarClock size={12} color="#86DAFF" />
                            <span>{formatBookingTimestamp(b.start_time)}</span>
                            <span>· {b.game_type || 'NLH'} {b.stakes || ''}</span>
                            <span>· {b.seat_count} Seats</span>
                          </div>
                        </div>
                        <span style={{
                          padding: '3px 8px', borderRadius: '999px', fontSize: '11px', fontWeight: 700,
                          background: badge.bg, border: `1px solid ${badge.border}`, color: badge.text, whiteSpace: 'nowrap',
                        }}>
                          {badge.label}
                        </span>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div style={{ color: '#22D3EE', fontSize: '13px', fontWeight: 700 }}>
                          Escrow Deposit: ${Number(b.deposit_amount || 0).toLocaleString()}
                          {b.escrow_id && (
                            <span style={{ color: '#9FB3C8', fontWeight: 500, marginLeft: '8px', fontSize: '11px' }}>
                              Ref: {String(b.escrow_id).slice(0, 12)}
                            </span>
                          )}
                        </div>

                        {b.status === 'reserved' && (
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => triggerBookingAction(b, 'release_deposit')}
                              style={{
                                padding: '6px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                                background: 'rgba(16, 185, 129, 0.16)', border: '1px solid #10B981',
                                color: '#10B981', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                                opacity: isBusy ? 0.5 : 1,
                              }}
                            >
                              <CheckCircle2 size={13} /> Release Deposit
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => triggerBookingAction(b, 'cancel')}
                              style={{
                                padding: '6px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                                background: 'rgba(239, 68, 68, 0.14)', border: '1px solid #EF4444',
                                color: '#EF4444', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                                opacity: isBusy ? 0.5 : 1,
                              }}
                            >
                              <Ban size={13} /> Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
