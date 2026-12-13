/**
 * Lazy-Loaded Add Table Modal for /commander/tables
 * Supports:
 *  - Standard Table creation (single or bulk) with optional Rule Tags
 *  - Private Table creation & active Private Table bookings management
 */
import { useState, useEffect, useCallback } from 'react';
import { X, Plus, Tag, Lock, ShieldCheck, Loader2, CheckCircle2, Ban, CalendarClock } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { CURATED_TABLE_RULE_TAGS, normalizeRuleTagList } from '../../../lib/commander/tableRuleTags';
import { tableDisplayName } from '../../../lib/commander/tableLabel';

const STATUS_BADGE = {
  reserved: { bg: 'rgba(16, 84, 174, 0.14)', border: '#1054AE', text: '#F2F7FF', label: 'Escrow Held' },
  completed: { bg: 'rgba(16, 84, 174, 0.14)', border: '#1054AE', text: '#F2F7FF', label: 'Deposit Released' },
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

export default function AddTableModal({
  defaultStartNumber,
  venueId = null,
  tables = [],
  selectedTable = null,
  requestConfirm = null,
  onClose,
  onSubmit,
  onBookingChange = null,
  onToast = null,
}) {
  const [mode, setMode] = useState('standard'); // 'standard' | 'private'
  const [privateView, setPrivateView] = useState('create'); // 'create' | 'active'

  // Standard Table fields
  const [tableNumber, setTableNumber] = useState(defaultStartNumber || 1);
  const [tableName, setTableName] = useState('');
  const [maxSeats, setMaxSeats] = useState(9);
  const [bulkCount, setBulkCount] = useState(1);
  const [selectedTags, setSelectedTags] = useState([]);
  const [customTagInput, setCustomTagInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Private Table fields
  const [privateTableNumber, setPrivateTableNumber] = useState(
    selectedTable?.table_number ? String(selectedTable.table_number) : String(defaultStartNumber || tables[0]?.table_number || 1)
  );
  const [hostName, setHostName] = useState('');
  const [depositAmount, setDepositAmount] = useState('500');
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('$5/$10');
  const [startTime, setStartTime] = useState('');
  const [notes, setNotes] = useState('');
  const [bookings, setBookings] = useState([]);
  const [summary, setSummary] = useState({ active_count: 0, total_escrow_held: 0 });
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const nextHour = new Date(Date.now() + 60 * 60 * 1000);
    nextHour.setMinutes(0, 0, 0);
    setStartTime(toLocalDateTimeInputValue(nextHour));
  }, []);

  const loadPrivateBookings = useCallback(async (signal) => {
    if (!venueId) return;
    setLoadingBookings(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/tables/private-booking?venue_id=${venueId}`, opts);
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        const d = apiData(json);
        setBookings(asArray(d.bookings));
        setSummary(asObject(d.summary));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') setErrorMsg('Failed To Load Private Tables');
    } finally {
      setLoadingBookings(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (mode !== 'private' || !venueId) return undefined;
    const ctrl = new AbortController();
    loadPrivateBookings(ctrl.signal);
    return () => ctrl.abort();
  }, [mode, venueId, loadPrivateBookings]);

  const toggleRuleTag = (label) => {
    setSelectedTags((prev) =>
      prev.some((l) => l.toLowerCase() === label.toLowerCase())
        ? prev.filter((l) => l.toLowerCase() !== label.toLowerCase())
        : [...prev, label]
    );
  };

  const addCustomTag = () => {
    const cleaned = customTagInput.trim();
    if (!cleaned) return;
    const normalized = normalizeRuleTagList([...selectedTags, cleaned]);
    setSelectedTags(normalized.map((t) => t.label));
    setCustomTagInput('');
  };

  const buildFeaturesPayload = (extra = {}) => {
    const normalized = normalizeRuleTagList(selectedTags);
    const labels = normalized.map((t) => t.label);
    const features = { ...extra };
    if (labels.length > 0) {
      features.rule_tags = labels;
      features.tags = normalized;
    }
    return features;
  };

  async function handleStandardSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg('');
    const startNum = parseInt(tableNumber, 10) || 1;
    const features = buildFeaturesPayload();
    if (bulkCount > 1) {
      const batch = Array.from({ length: bulkCount }, (_, i) => ({
        table_number: startNum + i,
        table_name: null,
        max_seats: maxSeats,
        ...(Object.keys(features).length > 0 ? { features } : {}),
      }));
      await onSubmit(batch);
    } else {
      await onSubmit({
        table_number: startNum,
        table_name: tableName.trim() || null,
        max_seats: maxSeats,
        ...(Object.keys(features).length > 0 ? { features } : {}),
      });
    }
    setSubmitting(false);
  }

  async function handlePrivateSubmit(e) {
    e.preventDefault();
    if (submitting || !venueId) return;
    setErrorMsg('');

    const parsedTable = parseInt(privateTableNumber, 10);
    const parsedDeposit = parseFloat(depositAmount);
    if (!Number.isInteger(parsedTable) || parsedTable < 1) {
      setErrorMsg('Enter A Valid Table Number');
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
      const exists = tables.some((t) => Number(t.table_number) === parsedTable);
      const features = buildFeaturesPayload({ private_table: true });
      if (!exists) {
        const createRes = await commanderFetch('/api/commander/tables', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            table_number: parsedTable,
            table_name: tableName.trim() || `Private Table ${parsedTable}`,
            max_seats: Number(maxSeats) || 9,
            game_type: gameType,
            stakes,
            features,
          }),
        });
        const createJson = await readJson(createRes);
        if (apiFailed(createRes, createJson)) {
          setErrorMsg(apiError(createRes, createJson, 'Create Private Table'));
          return;
        }
      } else if (selectedTags.length > 0) {
        const existingTbl = tables.find((t) => Number(t.table_number) === parsedTable);
        if (existingTbl?.id) {
          await commanderFetch('/api/commander/tables/tags', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: venueId,
              table_id: existingTbl.id,
              tags: selectedTags,
            }),
          }).catch(() => {});
        }
      }

      const isoStart = new Date(startTime).toISOString();
      const res = await commanderFetch('/api/commander/tables/private-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          venue_id: venueId,
          tableNumber: parsedTable,
          hostName: hostName.trim(),
          seatCount: Number(maxSeats) || 9,
          depositAmount: parsedDeposit,
          startTime: isoStart,
          game_type: gameType,
          stakes,
          notes: notes.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Private Table'));
        return;
      }
      const d = apiData(json);
      setBookings(asArray(d.bookings));
      setSummary(asObject(d.summary));
      onToast?.({ type: 'success', text: `Private Table ${parsedTable} Reserved ($${parsedDeposit.toLocaleString()} Escrow)` });
      onBookingChange?.();
      onClose?.();
    } catch {
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  const executeBookingAction = async (booking, actionType) => {
    if (!booking?.id || busyBookingId || !venueId) return;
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
        setErrorMsg(apiError(res, json, 'Private Table'));
        return;
      }
      const d = apiData(json);
      setBookings(asArray(d.bookings));
      setSummary(asObject(d.summary));
      onToast?.({
        type: 'success',
        text: actionType === 'release_deposit'
          ? `Deposit Released For Table ${booking.table_number}`
          : `Private Table ${booking.table_number} Cancelled`,
      });
      onBookingChange?.();
    } catch {
      setErrorMsg('Network Error. Please Try Again.');
    } finally {
      setBusyBookingId(null);
    }
  };

  const triggerBookingAction = (booking, actionType) => {
    const label = actionType === 'release_deposit' ? 'Release Deposit' : 'Cancel & Refund';
    const promptText = actionType === 'release_deposit'
      ? `Release $${Number(booking.deposit_amount || 0).toLocaleString()} Deposit For Table ${booking.table_number} (${booking.host_name})?`
      : `Cancel Private Table ${booking.table_number} And Refund $${Number(booking.deposit_amount || 0).toLocaleString()} Escrow?`;

    if (typeof requestConfirm === 'function') {
      requestConfirm(promptText, () => executeBookingAction(booking, actionType), {
        confirmLabel: label,
        variant: actionType === 'cancel' ? 'danger' : 'primary',
      });
    } else {
      executeBookingAction(booking, actionType);
    }
  };

  const renderRuleTagsSection = () => (
    <div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
        <Tag size={13} aria-hidden="true" /> Rule Tags (Optional)
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
        {CURATED_TABLE_RULE_TAGS.map((tag) => {
          const active = selectedTags.some((l) => l.toLowerCase() === tag.label.toLowerCase());
          return (
            <button
              key={tag.id}
              type="button"
              onClick={() => toggleRuleTag(tag.label)}
              style={{
                padding: '6px 10px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                border: `1px solid ${active ? '#1054AE' : '#445E77'}`,
                background: active ? '#1054AE' : '#040D18',
                color: active ? '#FFFFFF' : '#BDD0E2',
              }}
            >
              {active ? '✓ ' : '+ '}
              {tag.label}
            </button>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: '6px' }}>
        <input
          type="text"
          value={customTagInput}
          onChange={(e) => setCustomTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCustomTag();
            }
          }}
          maxLength={36}
          placeholder="Custom Rule Tag (e.g. Bomb Pot Every Orbit)"
          style={{
            flex: 1, height: '40px', padding: '0 10px',
            background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px',
            color: '#F2F7FF', fontSize: '13px', outline: 'none',
          }}
        />
        <button
          type="button"
          onClick={addCustomTag}
          style={{
            height: '40px', padding: '0 12px', borderRadius: '8px',
            background: '#132A42', border: '1px solid #445E77', color: '#F2F7FF',
            fontSize: '12px', fontWeight: 700, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: 4,
          }}
        >
          <Plus size={14} /> Add
        </button>
      </div>
      {selectedTags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
          {selectedTags.map((lbl) => (
            <span
              key={lbl}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '3px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: 600,
                background: 'rgba(16, 84, 174, 0.2)', border: '1px solid rgba(16, 84, 174, 0.5)', color: '#F2F7FF',
              }}
            >
              {lbl}
              <button
                type="button"
                onClick={() => toggleRuleTag(lbl)}
                aria-label={`Remove ${lbl}`}
                style={{ background: 'none', border: 'none', color: '#BDD0E2', cursor: 'pointer', padding: 0, fontSize: 14, lineHeight: 1 }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(4,13,24,0.78)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 100, padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add Table"
        style={{
          background: '#0A1829', border: '1px solid #2A4560', borderRadius: '14px',
          width: '100%', maxWidth: '520px', maxHeight: '90vh', overflowY: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{
          padding: '16px', borderBottom: '1px solid #2A4560',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          position: 'sticky', top: 0, background: '#0A1829', zIndex: 5,
        }}>
          <h2 style={{ color: '#fff', fontWeight: 700, fontSize: '16px', margin: 0 }}>
            {mode === 'private' ? 'Add Private Table' : 'Add Table'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close Add Table Modal" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
            <X size={20} color="#BDD0E2" />
          </button>
        </div>

        {/* Standard Table vs Private Table Mode Toggle */}
        <div style={{ display: 'flex', gap: '8px', padding: '14px 16px 0' }}>
          <button
            type="button"
            onClick={() => { setMode('standard'); setErrorMsg(''); }}
            style={{
              flex: 1, minHeight: 40, borderRadius: '8px', fontSize: '13px', fontWeight: 700,
              cursor: 'pointer', border: `1px solid ${mode === 'standard' ? '#1054AE' : '#2A4560'}`,
              background: mode === 'standard' ? '#1054AE' : '#132A42',
              color: mode === 'standard' ? '#FFFFFF' : '#BDD0E2',
            }}
          >
            Standard Table
          </button>
          <button
            type="button"
            onClick={() => { setMode('private'); setErrorMsg(''); }}
            style={{
              flex: 1, minHeight: 40, borderRadius: '8px', fontSize: '13px', fontWeight: 700,
              cursor: 'pointer', border: `1px solid ${mode === 'private' ? '#1054AE' : '#2A4560'}`,
              background: mode === 'private' ? '#1054AE' : '#132A42',
              color: mode === 'private' ? '#FFFFFF' : '#BDD0E2',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            }}
          >
            <Lock size={14} aria-hidden="true" /> Private Table
          </button>
        </div>

        {errorMsg && (
          <div role="alert" style={{
            margin: '12px 16px 0', padding: '10px 12px', borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.14)', border: '1px solid #EF4444',
            color: '#F2F7FF', fontSize: '13px', fontWeight: 600,
          }}>
            {errorMsg}
          </div>
        )}

        {mode === 'standard' ? (
          <form onSubmit={handleStandardSubmit} style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
                Add Multiple Tables
              </label>
              <div style={{ display: 'flex', gap: '6px' }}>
                {[1, 5, 10, 20].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setBulkCount(n)}
                    style={{
                      flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600,
                      borderRadius: '6px', border: 'none', cursor: 'pointer',
                      background: bulkCount === n ? '#1054AE' : '#132A42',
                      color: bulkCount === n ? '#fff' : '#BDD0E2',
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
                {bulkCount > 1
                  ? `Starting Table Number (${bulkCount} Tables: ${tableNumber} - ${tableNumber + bulkCount - 1})`
                  : 'Table Number'}
              </label>
              <input
                type="number"
                value={tableNumber}
                onChange={(e) => setTableNumber(parseInt(e.target.value, 10) || 1)}
                min="1"
                required
                style={{
                  width: '100%', height: '44px', padding: '0 12px',
                  background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px',
                  color: '#F2F7FF', fontSize: '14px', outline: 'none',
                }}
              />
            </div>
            {bulkCount <= 1 && (
              <div>
                <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
                  Table Name (Optional)
                </label>
                <input
                  type="text"
                  value={tableName}
                  onChange={(e) => setTableName(e.target.value)}
                  placeholder="Feature Table, VIP Table"
                  style={{
                    width: '100%', height: '44px', padding: '0 12px',
                    background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px',
                    color: '#F2F7FF', fontSize: '14px', outline: 'none',
                  }}
                />
              </div>
            )}
            <div>
              <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
                Max Seats Per Table
              </label>
              <div style={{ display: 'flex', gap: '6px' }}>
                {[6, 8, 9, 10].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxSeats(n)}
                    style={{
                      flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600,
                      borderRadius: '6px', border: 'none', cursor: 'pointer',
                      background: maxSeats === n ? '#1054AE' : '#132A42',
                      color: maxSeats === n ? '#fff' : '#BDD0E2',
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            {renderRuleTagsSection()}

            <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                onClick={onClose}
                style={{
                  flex: 1, minHeight: 44, padding: '12px', background: '#132A42', color: '#BDD0E2',
                  fontWeight: 600, borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer', fontSize: '14px',
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                style={{
                  flex: 2, minHeight: 44, padding: '12px', background: '#1054AE', color: '#fff',
                  fontWeight: 700, borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '14px',
                  opacity: submitting ? 0.5 : 1,
                }}
              >
                {submitting ? 'Adding...' : bulkCount > 1 ? `Add ${bulkCount} Tables` : 'Add Table'}
              </button>
            </div>
          </form>
        ) : (
          <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                onClick={() => setPrivateView('create')}
                style={{
                  flex: 1, minHeight: 36, borderRadius: '8px', fontSize: '12px', fontWeight: 700,
                  cursor: 'pointer', border: `1px solid ${privateView === 'create' ? '#1054AE' : '#2A4560'}`,
                  background: privateView === 'create' ? '#0D192E' : 'transparent',
                  color: privateView === 'create' ? '#FFFFFF' : '#9FB3C8',
                }}
              >
                New Private Table
              </button>
              <button
                type="button"
                onClick={() => setPrivateView('active')}
                style={{
                  flex: 1, minHeight: 36, borderRadius: '8px', fontSize: '12px', fontWeight: 700,
                  cursor: 'pointer', border: `1px solid ${privateView === 'active' ? '#1054AE' : '#2A4560'}`,
                  background: privateView === 'active' ? '#0D192E' : 'transparent',
                  color: privateView === 'active' ? '#FFFFFF' : '#9FB3C8',
                }}
              >
                Active Private Tables ({bookings.length})
              </button>
            </div>

            {privateView === 'create' ? (
              <form onSubmit={handlePrivateSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Table Number
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      required
                      value={privateTableNumber}
                      onChange={(e) => setPrivateTableNumber(e.target.value)}
                      list="commander-existing-tables"
                      style={{
                        width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '14px',
                      }}
                    />
                    {tables.length > 0 && (
                      <datalist id="commander-existing-tables">
                        {tables.map((t) => (
                          <option key={t.id || t.table_number} value={t.table_number}>
                            {tableDisplayName(t.table_number, t.table_name)}
                          </option>
                        ))}
                      </datalist>
                    )}
                  </div>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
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
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '14px',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Escrow Deposit ($)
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
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '14px', fontWeight: 700,
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Max Seats
                    </label>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      {[6, 8, 9, 10].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setMaxSeats(n)}
                          style={{
                            flex: 1, height: '42px', borderRadius: '6px', fontSize: '13px', fontWeight: 700,
                            border: 'none', cursor: 'pointer',
                            background: Number(maxSeats) === n ? '#1054AE' : '#132A42',
                            color: Number(maxSeats) === n ? '#FFFFFF' : '#BDD0E2',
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
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Game Type
                    </label>
                    <select
                      value={gameType}
                      onChange={(e) => setGameType(e.target.value)}
                      style={{
                        width: '100%', height: '42px', padding: '0 10px', borderRadius: '8px',
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '14px',
                      }}
                    >
                      <option value="NLH">NLH</option>
                      <option value="PLO">PLO</option>
                      <option value="PLO5">PLO5</option>
                      <option value="MIXED">Mixed</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Stakes
                    </label>
                    <input
                      type="text"
                      value={stakes}
                      onChange={(e) => setStakes(e.target.value)}
                      placeholder="$5/$10"
                      style={{
                        width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '14px',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Start Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      style={{
                        width: '100%', height: '42px', padding: '0 10px', borderRadius: '8px',
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '13px',
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                      Notes (Optional)
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Dedicated Dealer, Chip Set"
                      style={{
                        width: '100%', height: '42px', padding: '0 12px', borderRadius: '8px',
                        background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: '13px',
                      }}
                    />
                  </div>
                </div>

                {renderRuleTagsSection()}

                <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={onClose}
                    style={{
                      flex: 1, minHeight: 44, background: '#132A42', color: '#BDD0E2',
                      fontWeight: 600, borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer', fontSize: '14px',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    style={{
                      flex: 2, minHeight: 44, background: '#1054AE', color: '#FFFFFF',
                      fontWeight: 700, borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '14px',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                      opacity: submitting ? 0.5 : 1,
                    }}
                  >
                    {submitting ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
                    {submitting ? 'Creating Private Table...' : 'Create Private Table'}
                  </button>
                </div>
              </form>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ fontSize: '12px', color: '#9FB3C8' }}>
                  {Number(summary.active_count || 0)} Active · ${Number(summary.total_escrow_held || 0).toLocaleString()} Held In Escrow
                </div>
                {loadingBookings ? (
                  <div style={{ display: 'flex', justifyContent: 'center', padding: '24px 0' }}>
                    <Loader2 size={22} className="animate-spin" color="#F2F7FF" />
                  </div>
                ) : bookings.length === 0 ? (
                  <div style={{
                    padding: '24px 16px', textAlign: 'center', borderRadius: '10px',
                    background: '#0D192E', border: '1px solid #2A4560', color: '#9FB3C8', fontSize: '13px',
                  }}>
                    No Private Tables Reserved Yet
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
                          background: '#0D192E', border: '1px solid #2A4560',
                          display: 'flex', flexDirection: 'column', gap: '8px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                          <div>
                            <div style={{ color: '#F2F7FF', fontWeight: 700, fontSize: '14px' }}>
                              Table {b.table_number} · {b.host_name}
                            </div>
                            <div style={{ color: '#9FB3C8', fontSize: '12px', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <CalendarClock size={12} color="#F2F7FF" />
                              <span>{formatBookingTimestamp(b.start_time)}</span>
                              <span>· {b.game_type || 'NLH'} {b.stakes || ''}</span>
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
                          <span style={{ color: '#F2F7FF', fontSize: '13px', fontWeight: 700 }}>
                            Escrow: ${Number(b.deposit_amount || 0).toLocaleString()}
                          </span>
                          {b.status === 'reserved' && (
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => triggerBookingAction(b, 'release_deposit')}
                                style={{
                                  padding: '6px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                                  background: 'rgba(16, 84, 174, 0.16)', border: '1px solid #1054AE',
                                  color: '#F2F7FF', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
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
        )}
      </div>
    </div>
  );
}
