/**
 * TableChangeBoardPanel - Lazy-Loaded Table-Change Seat-Preference Board
 * Wired via next/dynamic(..., { ssr: false }) into /commander/waitlist/desk.
 *
 * Tracks seated players waiting for a specific table or seat type
 * (Any Seat, End Seats, Middle Seats, Or Specific Seat Number) in FIFO order.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  ArrowRightLeft, Plus, Check, X, Clock, Loader2, RefreshCw, Armchair, ArrowRight,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';

const MAX_REQUEST_SEAT = 12;

function availableSeats(tableOptions, selectedTable) {
  const table = tableOptions.find(option => String(option.number) === selectedTable);
  const count = table?.capacity ?? (tableOptions.length
    ? Math.max(...tableOptions.map(option => option.capacity))
    : MAX_REQUEST_SEAT);
  return Array.from({ length: count }, (_, i) => i + 1);
}

export function formatSeatPreferenceLabel(pref) {
  if (pref === null || pref === undefined || pref === '' || pref === 'any') return 'Any Seat';
  const raw = String(pref).trim().toLowerCase();
  if (raw === 'end_seats' || raw === 'end') return 'End Seats';
  if (raw === 'middle' || raw === 'middle_seats') return 'Middle Seats';
  const num = Number(raw.replace(/^seat[\s#_-]*/i, ''));
  if (Number.isInteger(num) && num >= 1 && num <= 12) return `Seat ${num}`;
  return 'Any Seat';
}

function formatWaitDuration(createdAt, nowMs) {
  if (!createdAt || !nowMs) return 'Just Added';
  const ts = Date.parse(createdAt);
  if (!Number.isFinite(ts)) return 'Just Added';
  const mins = Math.max(0, Math.floor((nowMs - ts) / 60000));
  if (mins < 1) return 'Just Added';
  if (mins < 60) return `${mins}m Wait`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m Wait`;
}

export default function TableChangeBoardPanel({
  venueId,
  tables = [],
  nowMs = null,
  onToast,
  onRefresh,
  onCountChange,
}) {
  const readVersion = useRef(0);
  const pendingAdds = useRef(new Map());
  const adding = useRef(false);
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const [playerName, setPlayerName] = useState('');
  const [fromTable, setFromTable] = useState('');
  const [requestedFromSeat, setFromSeat] = useState('');
  const [targetTable, setTargetTable] = useState('any');
  const [requestedPreference, setSeatPreference] = useState('any');

  const updateRequests = useCallback((rows) => {
    readVersion.current++;
    setLoading(false);
    const active = asArray(rows);
    setRequests(active);
    onCountChange?.(active.length);
    setLoadError(null);
  }, [onCountChange]);

  const fetchRequests = useCallback(async (signal) => {
    if (!venueId) return;
    const version = ++readVersion.current;
    setLoading(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/waitlist/table-changes?venue_id=${encodeURIComponent(venueId)}`,
        opts
      );
      const json = await readJson(res);
      if (signal?.aborted || version !== readVersion.current) return;
      if (!apiFailed(res, json)) {
        const d = apiData(json);
        updateRequests(d.requests);
      } else {
        if ([401, 403].includes(res.status)) setRequests([]);
        setLoadError(apiError(res, json, 'Seat Preferences'));
        onCountChange?.(null);
      }
    } catch (err) {
      if (version === readVersion.current && err?.name !== 'AbortError') {
        setLoadError('Could Not Refresh Seat Preferences.');
        onCountChange?.(null);
      }
    } finally {
      if (version === readVersion.current) setLoading(false);
    }
  }, [venueId, onCountChange, updateRequests]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchRequests(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchRequests]);

  useCommanderSync(venueId, () => fetchRequests(), { entities: ['waitlist', 'tables', 'settings'] });

  const tableOptions = asArray(tables)
    .filter((t) => t && t.table_number != null && t.status !== 'maintenance')
    .map((t) => ({
      number: Number(t.table_number),
      capacity: Math.min(MAX_REQUEST_SEAT, Number(t.max_seats) >= 2 ? Number(t.max_seats) : 9),
      label: `Table ${t.table_number}${t.stakes ? ` (${t.stakes})` : ''}`,
    }))
    .sort((a, b) => a.number - b.number);

  const originSeats = availableSeats(tableOptions, fromTable);
  const targetSeats = availableSeats(tableOptions, targetTable);
  const fromSeat = originSeats.includes(Number(requestedFromSeat)) ? requestedFromSeat : '';
  const hasMiddleSeat = targetSeats.length > 2;
  const validPreference = requestedPreference === 'end_seats' ||
    (requestedPreference === 'middle' && hasMiddleSeat) || targetSeats.includes(Number(requestedPreference));
  const seatPreference = validPreference ? requestedPreference : 'any';

  const handleAdd = async (e) => {
    e.preventDefault();
    const cleanName = playerName.replace(/\s+/g, ' ').trim();
    if (!cleanName) {
      if (onToast) onToast({ type: 'error', text: 'Player Name Is Required' });
      return;
    }
    if (adding.current) return;
    adding.current = true;
    setSubmitting(true);
    try {
      const payload = {
        venue_id: venueId,
        action: 'add',
        player_name: cleanName,
        from_table: fromTable ? Number(fromTable) : null,
        from_seat: fromSeat ? Number(fromSeat) : null,
        target_table: targetTable === 'any' ? 'any' : Number(targetTable),
        seat_preference: seatPreference,
      };
      const signature = JSON.stringify(payload);
      const operationId = pendingAdds.current.get(signature) || crypto.randomUUID();
      pendingAdds.current.set(signature, operationId);
      const res = await commanderFetch('/api/commander/waitlist/table-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, request_id: operationId }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (onToast) onToast({ type: 'error', text: apiError(res, json, 'Table Change Request') });
        return;
      }
      const d = apiData(json);
      if (d.request?.id !== operationId || !Array.isArray(d.requests)) {
        if (onToast) onToast({ type: 'error', text: 'Table Change Request Was Not Confirmed. Please Try Again.' });
        return;
      }
      pendingAdds.current.delete(signature);
      updateRequests(d.requests);
      setPlayerName('');
      setFromTable('');
      setFromSeat('');
      setTargetTable('any');
      setSeatPreference('any');
      setShowAddForm(false);
      setExpanded(true);
      broadcastChange('waitlist');
      broadcastChange('settings');
      if (onToast) onToast({ type: 'success', text: json.replayed ? 'Table Change Request Already Recorded' : `Added ${cleanName} To Table Change Board` });
      if (onRefresh) onRefresh();
    } catch {
      if (onToast) onToast({ type: 'error', text: 'Network Error Saving Table Change Request' });
    } finally {
      adding.current = false;
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (entry, action) => {
    if (!entry?.id || busyId) return;
    setBusyId(entry.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/table-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action,
          id: entry.id,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (onToast) onToast({ type: 'error', text: apiError(res, json, 'Table Change Update') });
        if (res.status === 409) await fetchRequests();
        return;
      }
      const d = apiData(json);
      updateRequests(d.requests);
      broadcastChange('waitlist');
      broadcastChange('tables');
      broadcastChange('settings');
      if (onToast) {
        onToast({
          type: 'success',
          text: action === 'complete'
            ? `Completed Table Change For ${entry.player_name}`
            : `Cancelled Table Change For ${entry.player_name}`,
        });
      }
      if (onRefresh) onRefresh();
    } catch {
      if (onToast) onToast({ type: 'error', text: 'Network Error Updating Table Change' });
    } finally {
      setBusyId(null);
    }
  };

  const showBody = expanded || showAddForm || requests.length > 0;

  return (
    <section
      aria-label="Table-Change Seat-Preference Board"
      style={{
        background: 'var(--sd-surface-base, #040D18)',
        borderBottom: '1px solid var(--sd-border, #2A4560)',
        padding: '8px 16px',
      }}
    >
      {loadError && <p role="status">{loadError}</p>}
      {/* Compact Header Strip */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: '8px',
            background: 'none', border: 'none', padding: 0, cursor: 'pointer',
            color: '#F2F7FF',
          }}
        >
          <ArrowRightLeft size={15} color="currentColor" aria-hidden="true" />
          <span style={{ fontSize: '13px', fontWeight: 800, letterSpacing: '0.3px', textTransform: 'uppercase', color: '#F2F7FF' }}>
            Seat Preferences
          </span>
          <span style={{
            padding: '2px 8px', borderRadius: '999px', fontSize: '12px', fontWeight: 800,
            background: requests.length > 0 ? 'rgba(16, 84, 174, 0.2)' : '#132A42',
            border: `1px solid ${requests.length > 0 ? '#1054AE' : '#2A4560'}`,
            color: requests.length > 0 ? '#F2F7FF' : '#9FB3C8',
          }}>
            {requests.length} Waiting
          </span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            onClick={() => fetchRequests()}
            disabled={loading}
            aria-label="Refresh Table Change Board"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: '32px', height: '32px', borderRadius: '6px',
              background: '#132A42', border: '1px solid #2A4560', color: '#BDD0E2',
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setExpanded(true);
            }}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '5px',
              padding: '6px 12px', borderRadius: '6px',
              background: showAddForm ? '#132A42' : '#0C55C0',
              border: `1px solid ${showAddForm ? '#445E77' : '#1054AE'}`,
              color: '#F2F7FF', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
            }}
          >
            {showAddForm ? <X size={13} /> : <Plus size={13} />}
            {showAddForm ? 'Close Form' : 'Add Seat Preference'}
          </button>
        </div>
      </div>

      {/* Inline Add Form */}
      {showAddForm && (
        <form
          onSubmit={handleAdd}
          style={{
            marginTop: '10px', padding: '10px 12px', borderRadius: '10px',
            background: '#0A1829', border: '1px solid #2A4560',
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '8px', alignItems: 'end',
          }}
        >
          <div>
            <label style={labelStyle}>Player Name</label>
            <input
              type="text"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="Player Name"
              aria-label="Table Change Player Name"
              required
              style={inputStyle}
            />
          </div>

          <div>
            <label style={labelStyle}>From Table</label>
            {tableOptions.length > 0 ? (
              <select
                value={fromTable}
                onChange={(e) => setFromTable(e.target.value)}
                aria-label="Origin Table"
                style={inputStyle}
              >
                <option value="">Any Origin</option>
                {tableOptions.map((t) => (
                  <option key={t.number} value={t.number}>{t.label}</option>
                ))}
              </select>
            ) : (
              <input
                type="number"
                min={1}
                max={500}
                value={fromTable}
                onChange={(e) => setFromTable(e.target.value)}
                placeholder="Table #"
                aria-label="Origin Table"
                style={inputStyle}
              />
            )}
          </div>

          <div>
            <label style={labelStyle}>From Seat</label>
            <select
              value={fromSeat}
              onChange={(e) => setFromSeat(e.target.value)}
              aria-label="Origin Seat"
              style={inputStyle}
            >
              <option value="">Any Seat</option>
              {originSeats.map((s) => (
                <option key={s} value={s}>Seat {s}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={labelStyle}>Target Table</label>
            <select
              value={targetTable}
              onChange={(e) => setTargetTable(e.target.value)}
              aria-label="Target Table"
              style={inputStyle}
            >
              <option value="any">Any Table</option>
              {tableOptions.map((t) => (
                <option key={t.number} value={t.number}>{t.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={labelStyle}>Seat Preference</label>
            <select
              value={seatPreference}
              onChange={(e) => setSeatPreference(e.target.value)}
              aria-label="Seat Preference"
              style={inputStyle}
            >
              <option value="any">Any Seat</option>
              <option value="end_seats">End Seats</option>
              {hasMiddleSeat && <option value="middle">Middle Seats</option>}
              {targetSeats.map(s => <option key={s} value={s}>Seat {s}</option>)}
            </select>
          </div>

          <button
            type="submit"
            disabled={submitting}
            style={{
              height: '36px', padding: '0 14px', borderRadius: '6px',
              background: '#1054AE', border: '1px solid #1054AE', color: '#FFFFFF',
              fontSize: '12px', fontWeight: 800, cursor: submitting ? 'not-allowed' : 'pointer',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
              opacity: submitting ? 0.65 : 1,
            }}
          >
            {submitting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Add To Board
          </button>
        </form>
      )}

      {/* Active FIFO Queue Strip */}
      {showBody && requests.length > 0 && (
        <div
          style={{
            marginTop: '8px',
            display: 'flex',
            gap: '8px',
            overflowX: 'auto',
            paddingBottom: '4px',
          }}
        >
          {requests.map((req, idx) => {
            const isBusy = busyId === req.id;
            const originText = req.from_table
              ? `T${req.from_table}${req.from_seat ? ` S${req.from_seat}` : ''}`
              : 'Seated';
            const targetText = req.target_table === 'any' || !req.target_table
              ? 'Any Table'
              : `Table ${req.target_table}`;
            return (
              <div
                key={req.id}
                style={{
                  minWidth: '250px', maxWidth: '300px', flexShrink: 0,
                  background: '#0A1829',
                  border: `1px solid ${idx === 0 ? '#1054AE' : '#2A4560'}`,
                  borderRadius: '10px', padding: '8px 10px',
                  display: 'flex', flexDirection: 'column', gap: '6px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                    <span style={{
                      width: '20px', height: '20px', borderRadius: '5px', flexShrink: 0,
                      background: idx === 0 ? '#1054AE' : '#132A42',
                      color: idx === 0 ? '#FFFFFF' : '#BDD0E2',
                      fontSize: '11px', fontWeight: 800,
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      {idx + 1}
                    </span>
                    <span style={{
                      fontSize: '13px', fontWeight: 800, color: '#F2F7FF',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}>
                      {req.player_name}
                    </span>
                  </div>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', color: '#9FB3C8', flexShrink: 0 }}>
                    <Clock size={11} />
                    {formatWaitDuration(req.created_at, nowMs)}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px' }}>
                  <span style={{ color: '#BDD0E2', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    {originText} <ArrowRight size={11} color="currentColor" aria-hidden="true" /> {targetText}
                  </span>
                  <span style={{
                    padding: '2px 7px', borderRadius: '999px',
                    background: 'rgba(16, 84, 174, 0.16)', border: '1px solid #1054AE60',
                    color: '#F2F7FF', fontWeight: 700,
                    display: 'inline-flex', alignItems: 'center', gap: '3px',
                  }}>
                    <Armchair size={11} />
                    {formatSeatPreferenceLabel(req.seat_preference)}
                  </span>
                </div>

                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleStatusChange(req, 'complete')}
                    style={{
                      flex: 1, height: '30px', borderRadius: '6px',
                      background: '#0C55C0', border: 'none', color: '#FFFFFF',
                      fontSize: '11px', fontWeight: 700, cursor: isBusy ? 'not-allowed' : 'pointer',
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                      opacity: isBusy ? 0.6 : 1,
                    }}
                  >
                    {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                    Complete
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleStatusChange(req, 'cancel')}
                    aria-label="Cancel Table Change Request"
                    style={{
                      height: '30px', padding: '0 10px', borderRadius: '6px',
                      background: 'rgba(239, 68, 68, 0.15)', border: '1px solid #EF444460',
                      color: '#EF4444', fontSize: '11px', fontWeight: 700,
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '3px',
                      opacity: isBusy ? 0.6 : 1,
                    }}
                  >
                    <X size={12} /> Cancel
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

const labelStyle = {
  display: 'block',
  fontSize: '11px',
  fontWeight: 700,
  color: '#9FB3C8',
  marginBottom: '4px',
  textTransform: 'uppercase',
  letterSpacing: '0.3px',
};

const inputStyle = {
  width: '100%',
  height: '36px',
  padding: '0 10px',
  borderRadius: '6px',
  background: '#0F2236',
  border: '1px solid #2A4560',
  color: '#F2F7FF',
  fontSize: '12px',
  outline: 'none',
  boxSizing: 'border-box',
};
