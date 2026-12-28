import { cleanDisplayNotes } from '../../../lib/commander/waitlistDisplayNotes';
import { waitlistGameKey } from '../../../lib/commander/waitlistGameChoices';
/**
 * TableChangeDrawer - Lazy-loaded Table Change / Seat Transfer Queue Panel
 * Prioritizes seated players requesting table changes in FIFO order, matching Table Captain.
 */
import { useState, useEffect, useCallback } from 'react';
import { ArrowRightLeft, X, Armchair, PhoneCall, Trash2, Plus, ArrowUp, ArrowDown, Clock, QrCode, Loader2 } from 'lucide-react';
import { titleCase } from '../../../lib/commander/formatters';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';

function parseTransferOrigin(notes) {
  if (!notes || typeof notes !== 'string') return { origin: null, cleanNote: '' };
  const tcMatch = notes.match(/\[TC:([^\]]+)\]/i);
  const legacyMatch = !tcMatch ? notes.match(/Table\s+Change\s+From\s+Table\s+(\d+)\s+Seat\s+(\d+)/i) : null;
  const origin = tcMatch
    ? tcMatch[1].trim()
    : (legacyMatch ? `T${legacyMatch[1]} S${legacyMatch[2]}` : null);
  const cleanNote = cleanDisplayNotes(notes.replace(/Table\s+Change\s+From\s+Table\s+\d+\s+Seat\s+\d+/gi, ''));
  return { origin, cleanNote };
}

function formatWaitMins(createdAt, nowMs) {
  if (!createdAt || !nowMs) return '';
  const mins = Math.max(0, Math.floor((nowMs - new Date(createdAt).getTime()) / 60000));
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export default function TableChangeDrawer({
  children,
  venueId = null,
  tables = [],
  entries = [],
  transferEntries = null,
  nowMs = null,
  custom = {},
  actionLock = null,
  onToast,
  onRefresh,
  onClose,
  onAddNew,
  onCall,
  onSeat,
  onRemove,
  onReorder
}) {
  const [fetchedTransfers, setFetchedTransfers] = useState([]);
  const [transferBusyId, setTransferBusyId] = useState(null);
  const [destTableById, setDestTableById] = useState({});

  const loadQrTransfers = useCallback(async (signal) => {
    if (!venueId || Array.isArray(transferEntries)) return;
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/waitlist/table-transfer?venue_id=${encodeURIComponent(venueId)}`,
        opts
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        setFetchedTransfers(asArray(apiData(json)?.requests).filter((r) => r && r.from_table_number != null));
      }
    } catch {
      // Non-fatal fallback
    }
  }, [venueId, transferEntries]);

  useEffect(() => {
    if (!venueId || Array.isArray(transferEntries)) return undefined;
    const ctrl = new AbortController();
    loadQrTransfers(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, transferEntries, loadQrTransfers]);

  useCommanderSync(venueId || '', () => loadQrTransfers(), { entities: ['waitlist', 'tables'] });

  const qrTransfers = Array.isArray(transferEntries) ? transferEntries : fetchedTransfers;
  const totalCount = entries.length + qrTransfers.length;

  const tableOptions = asArray(tables)
    .filter((t) => t && t.table_number != null && t.status !== 'maintenance')
    .map((t) => ({
      number: Number(t.table_number),
      label: `Table ${t.table_number}${t.stakes ? ` (${t.stakes})` : ''}`,
    }))
    .sort((a, b) => a.number - b.number);

  const handlePatchQrTransfer = async (tr, nextStatus) => {
    if (!tr?.id || transferBusyId) return;
    setTransferBusyId(tr.id);
    try {
      const picked = destTableById[tr.id] ?? tr.target_table_number ?? '';
      const targetTableNum = picked && Number(picked) > 0 ? Number(picked) : undefined;
      const res = await commanderFetch('/api/commander/waitlist/table-transfer', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: tr.id,
          status: nextStatus,
          ...(targetTableNum ? { target_table_number: targetTableNum } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: apiError(res, json, 'At-Seat Table Transfer') });
        return;
      }
      await loadQrTransfers();
      broadcastChange('waitlist');
      broadcastChange('tables');
      onToast?.({
        type: 'success',
        text: nextStatus === 'called'
          ? `Called ${tr.player_name} For Table Transfer`
          : nextStatus === 'completed'
            ? `Completed Table Transfer For ${tr.player_name}`
            : `Cancelled Table Transfer For ${tr.player_name}`,
      });
      onRefresh?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Updating Table Transfer' });
    } finally {
      setTransferBusyId(null);
    }
  };
  const edges = new Map();
  for (const row of entries) {
    if (row.status !== 'waiting') continue;
    const key = waitlistGameKey(row.game_type, row.stakes);
    if (!edges.has(key)) edges.set(key, { first: row.id });
    edges.get(key).last = row.id;
  }
  const accent = custom.accentColor || '#1054AE';
  const border = custom.borderColor || '#2A4560';
  const text = custom.textColor || '#F2F7FF';

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(4,13,24,0.8)',
        display: 'flex', justifyContent: 'flex-end'
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Table Change Queue"
        style={{
          width: '100%', maxWidth: '460px', height: '100%', background: '#0A1829',
          borderLeft: `2px solid ${border}`, display: 'flex', flexDirection: 'column',
          overflowY: 'auto'
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          padding: '16px 20px', borderBottom: `1px solid ${border}`,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: '#0F2236'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ArrowRightLeft size={18} color="#F2F7FF" />
            <div>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: text }}>
                Table Change Queue ({totalCount})
              </h3>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#9FB3C8' }}>
                Seated Players Prioritized Ahead Of Walk-Ins
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Table Change Queue"
            style={{
              width: '36px', height: '36px', borderRadius: '6px', background: '#132A42',
              border: `1px solid ${border}`, display: 'flex', alignItems: 'center',
              justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2'
            }}
          >
            <X size={16} />
          </button>
        </div>

        {children}

        {/* Add Transfer CTA */}
        <div style={{ padding: '12px 16px', borderBottom: `1px solid ${border}` }}>
          <button
            type="button"
            onClick={onAddNew}
            style={{
              width: '100%', padding: '10px 14px', borderRadius: '8px',
              background: '#0C55C0', border: `1px solid ${accent}`,
              color: '#F2F7FF', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
            }}
          >
            <Plus size={15} /> Add Table Change Request
          </button>
        </div>

        {/* Queue List */}
        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {qrTransfers.map((tr, idx) => {
            const isCalled = tr.status === 'called';
            const isBusy = transferBusyId === tr.id;
            const selectedDest = destTableById[tr.id] ?? (tr.target_table_number ? String(tr.target_table_number) : '');
            return (
              <div
                key={`qr-drawer-${tr.id}`}
                data-testid={`drawer-qr-transfer-${tr.id}`}
                style={{
                  background: '#0F2236',
                  border: `1px solid ${isCalled ? '#1054AE' : border}`,
                  borderRadius: '10px', padding: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <span style={{
                      width: '24px', height: '24px', borderRadius: '6px', flexShrink: 0,
                      background: '#1054AE', color: '#FFFFFF',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: '11px', fontWeight: 800,
                    }}>
                      {idx + 1}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '15px', fontWeight: 700, color: text }}>
                          {titleCase(tr.player_name || 'Player')}
                        </span>
                        <span style={{
                          padding: '1px 6px', borderRadius: '999px', fontSize: '10px', fontWeight: 800,
                          background: 'rgba(16,84,174,0.22)', border: '1px solid #1054AE', color: '#F2F7FF',
                          display: 'inline-flex', alignItems: 'center', gap: '3px',
                        }}>
                          <QrCode size={10} /> {tr.presence_verified ? 'At-Seat QR' : 'Transfer'}
                        </span>
                      </div>
                      <div style={{ fontSize: '12px', color: '#F2F7FF', fontWeight: 600 }}>
                        {`T${tr.from_table_number}${tr.from_seat_number ? ` S${tr.from_seat_number}` : ''} -> ${(tr.target_game_type || 'NLH').toUpperCase()} ${tr.target_stakes || ''}`.trim()}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#9FB3C8', flexShrink: 0 }}>
                    <Clock size={12} />
                    {formatWaitMins(tr.created_at, nowMs) || 'Now'}
                  </div>
                </div>

                {tr.notes && (
                  <div style={{ marginTop: '6px', fontSize: '12px', color: '#BDD0E2', padding: '4px 8px', background: '#0A1829', borderRadius: '4px' }}>
                    {tr.notes}
                  </div>
                )}

                {tableOptions.length > 0 && (
                  <div style={{ marginTop: '8px' }}>
                    <select
                      aria-label={`Destination Table For ${tr.player_name}`}
                      value={selectedDest}
                      onChange={(e) => setDestTableById((prev) => ({ ...prev, [tr.id]: e.target.value }))}
                      style={{
                        width: '100%', minHeight: '36px', padding: '0 10px', borderRadius: '6px',
                        background: '#0A1829', border: `1px solid ${border}`, color: '#F2F7FF', fontSize: '12px',
                      }}
                    >
                      <option value="">Assign Destination Table (Optional)</option>
                      {tableOptions.map((t) => (
                        <option key={t.number} value={String(t.number)}>{t.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '10px' }}>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handlePatchQrTransfer(tr, 'completed')}
                    style={{
                      flex: 1, minWidth: '100px', minHeight: '44px', padding: '8px 10px', borderRadius: '6px',
                      background: '#0C55C0', border: 'none', color: '#FFFFFF',
                      fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                    }}
                  >
                    {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Armchair size={14} />}
                    Transfer Seat
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handlePatchQrTransfer(tr, 'called')}
                    style={{
                      minHeight: '44px', padding: '8px 10px', borderRadius: '6px',
                      background: '#132A42', border: `1px solid ${border}`, color: '#F2F7FF',
                      fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: '4px',
                    }}
                  >
                    <PhoneCall size={13} /> {isCalled ? 'Re-Call' : 'Call'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handlePatchQrTransfer(tr, 'cancelled')}
                    aria-label={`Cancel Transfer Request For ${tr.player_name}`}
                    style={{
                      minWidth: '44px', minHeight: '44px', borderRadius: '6px',
                      background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', color: '#F87171',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}

          {totalCount === 0 ? (
            <div style={{
              textAlign: 'center', padding: '48px 16px', borderRadius: '10px',
              background: '#0F2236', border: `1px solid ${border}`
            }}>
              <ArrowRightLeft size={32} color="#445E77" style={{ margin: '0 auto 10px' }} />
              <p style={{ margin: '0 0 4px', fontSize: '14px', fontWeight: 700, color: '#BDD0E2' }}>
                No Active Table Change Requests
              </p>
              <p style={{ margin: 0, fontSize: '12px', color: '#9FB3C8' }}>
                Seated Players Asking To Switch Tables Appear Here In FIFO Order
              </p>
            </div>
          ) : entries.map((entry, idx) => {
            const { origin, cleanNote } = parseTransferOrigin(entry.notes);
            const isCalled = entry.status === 'called';
            const locked = actionLock === entry.id;
            const edge = edges.get(waitlistGameKey(entry.game_type, entry.stakes));
            const upBlocked = locked || isCalled || edge?.first === entry.id;
            const downBlocked = locked || isCalled || edge?.last === entry.id;
            return (
              <div
                key={entry.id}
                style={{
                  background: '#0F2236',
                  border: `1px solid ${isCalled ? '#1054AE' : border}`,
                  borderRadius: '10px', padding: '12px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <span style={{
                      width: '24px', height: '24px', borderRadius: '6px', flexShrink: 0,
                      background: upBlocked ? '#1054AE' : '#132A42',
                      color: upBlocked ? '#040D18' : '#BDD0E2',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: '12px', fontWeight: 800
                    }}>
                      {idx + 1}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '15px', fontWeight: 700, color: text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {titleCase(entry.player_name || 'Player')}
                      </div>
                      <div style={{ fontSize: '12px', color: '#F2F7FF', fontWeight: 600 }}>
                        {origin ? `${origin} → ` : ''}{(entry.game_type || '').toUpperCase()} {entry.stakes || ''}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#9FB3C8', flexShrink: 0 }}>
                    <Clock size={12} />
                    {formatWaitMins(entry.created_at, nowMs) || 'Now'}
                  </div>
                </div>

                {cleanNote && (
                  <div style={{ marginTop: '6px', fontSize: '12px', color: '#BDD0E2', padding: '4px 8px', background: '#0A1829', borderRadius: '4px' }}>
                    {cleanNote}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '10px' }}>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onSeat(entry)}
                    style={{
                      flex: 1, minWidth: '100px', padding: '8px 10px', borderRadius: '6px',
                      background: '#0C55C0', border: 'none', color: '#FFFFFF',
                      fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px'
                    }}
                  >
                    <Armchair size={14} /> Transfer Seat
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onCall(entry)}
                    style={{
                      padding: '8px 10px', borderRadius: '6px',
                      background: '#132A42', border: `1px solid ${border}`, color: accent,
                      fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: '4px'
                    }}
                  >
                    <PhoneCall size={13} /> {isCalled ? 'Re-Call' : 'Call'}
                  </button>
                  {onReorder && (
                    <>
                      <button
                        type="button"
                        disabled={upBlocked}
                        onClick={() => onReorder(entry, 'up')}
                        aria-label="Move Up"
                        style={{
                          width: '34px', height: '34px', borderRadius: '6px',
                          background: '#132A42', border: `1px solid ${border}`, color: '#BDD0E2',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          cursor: upBlocked ? 'not-allowed' : 'pointer', opacity: upBlocked ? 0.4 : 1
                        }}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={downBlocked}
                        onClick={() => onReorder(entry, 'down')}
                        aria-label="Move Down"
                        style={{
                          width: '34px', height: '34px', borderRadius: '6px',
                          background: '#132A42', border: `1px solid ${border}`, color: '#BDD0E2',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          cursor: downBlocked ? 'not-allowed' : 'pointer', opacity: downBlocked ? 0.4 : 1
                        }}
                      >
                        <ArrowDown size={13} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onRemove(entry)}
                    aria-label="Remove Transfer Request"
                    style={{
                      width: '34px', height: '34px', borderRadius: '6px',
                      background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', color: '#F87171',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer'
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
