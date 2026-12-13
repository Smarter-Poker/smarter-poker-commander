/**
 * Silent Floor-To-Table Directive Modal (Wave 3)
 *
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js
 * so Table Tablets initial hydration stays lean.
 *
 * Supports:
 *  - Quick floor presets (Hold Seat - Player At Cage, Last 3 Hands Before Table Break,
 *    Color Up Green Chips, Rake Drop Change)
 *  - Custom directive message (1-200 chars) + Normal / Urgent priority toggle
 *  - Target selector: Single Table OR All Active Tables
 *  - Live per-table acknowledgment status list (Acknowledged vs Pending) + room-wide Dismiss
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquare,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';

export const DIRECTIVE_QUICK_PRESETS = Object.freeze([
  { key: 'hold_seat_cage', label: 'Hold Seat - Player At Cage', priority: 'normal' },
  { key: 'last_three_hands', label: 'Last 3 Hands Before Table Break', priority: 'urgent' },
  { key: 'color_up_green', label: 'Color Up Green Chips', priority: 'normal' },
  { key: 'rake_drop_change', label: 'Rake Drop Change', priority: 'normal' },
]);

/**
 * Pure helper: resolve the ordered list of target table numbers for a directive.
 */
export function resolveDirectiveTargetTables(directive, tables = []) {
  if (!directive || typeof directive !== 'object') return [];
  if (directive.target_tables === 'all') {
    const activeNums = asArray(tables)
      .filter((t) => t && t.status === 'in_use')
      .map((t) => Number(t.table_number || t.number))
      .filter((n) => Number.isInteger(n) && n > 0);
    const allNums = activeNums.length > 0
      ? activeNums
      : asArray(tables)
        .map((t) => Number(t.table_number || t.number))
        .filter((n) => Number.isInteger(n) && n > 0);
    const ackedNums = Object.keys(directive.acks || {})
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n > 0);
    return [...new Set([...allNums, ...ackedNums])].sort((a, b) => a - b);
  }
  if (Array.isArray(directive.target_tables)) {
    return [...new Set(directive.target_tables.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  }
  return [];
}

export default function TableDirectiveModal({
  open,
  initialTargetTable = null,
  tables = [],
  activeDirectives = [],
  sending = false,
  dismissingId = null,
  onSendDirective,
  onDismissDirective,
  onClose,
}) {
  const sortedTables = useMemo(
    () => asArray(tables)
      .map((t) => ({
        number: Number(t.table_number || t.number),
        status: t.status || 'available',
        name: t.table_name || '',
      }))
      .filter((t) => Number.isInteger(t.number) && t.number > 0)
      .sort((a, b) => a.number - b.number),
    [tables]
  );

  const activeTableCount = useMemo(
    () => sortedTables.filter((t) => t.status === 'in_use').length,
    [sortedTables]
  );

  const isSingleInit = Number.isInteger(Number(initialTargetTable)) && Number(initialTargetTable) > 0;
  const [targetMode, setTargetMode] = useState(isSingleInit ? 'single' : 'all');
  const [selectedTable, setSelectedTable] = useState(
    isSingleInit ? Number(initialTargetTable) : (sortedTables[0]?.number || 1)
  );
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState('normal');
  const [presetKey, setPresetKey] = useState(null);
  const [validationError, setValidationError] = useState('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const sortedTablesRef = useRef(sortedTables);
  sortedTablesRef.current = sortedTables;

  useEffect(() => {
    if (!open) return undefined;
    const single = Number.isInteger(Number(initialTargetTable)) && Number(initialTargetTable) > 0;
    setTargetMode(single ? 'single' : 'all');
    if (single) {
      setSelectedTable(Number(initialTargetTable));
    } else if (sortedTablesRef.current.length > 0) {
      setSelectedTable((prev) => (sortedTablesRef.current.some((t) => t.number === prev) ? prev : sortedTablesRef.current[0].number));
    }
    setMessage('');
    setPriority('normal');
    setPresetKey(null);
    setValidationError('');

    const onKey = (e) => {
      if (e.key === 'Escape' && !sendingRef.current) onCloseRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialTargetTable]);

  if (!open) return null;

  const handlePickPreset = (preset) => {
    setMessage(preset.label);
    setPriority(preset.priority || 'normal');
    setPresetKey(preset.key);
    setValidationError('');
  };

  const handleSubmit = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const cleaned = message.trim();
    if (!cleaned) {
      setValidationError('Enter A Directive Message Or Choose A Preset');
      return;
    }
    if (cleaned.length > 200) {
      setValidationError('Directive Message Must Be 200 Characters Or Fewer');
      return;
    }
    const targetTables = targetMode === 'all' ? 'all' : [Number(selectedTable)];
    if (targetMode === 'single' && (!Number.isInteger(Number(selectedTable)) || Number(selectedTable) < 1)) {
      setValidationError('Select A Valid Table Number');
      return;
    }
    setValidationError('');
    const ok = await onSendDirective?.({
      target_tables: targetTables,
      message: cleaned,
      priority,
      preset_key: presetKey || undefined,
    });
    if (ok) {
      setMessage('');
      setPresetKey(null);
    }
  };

  const directivesList = asArray(activeDirectives);

  return (
    <SatinDialog
      id="table-directive-modal"
      open
      onDismiss={() => { if (!sending) onClose?.(); }}
      label="Send Table Directive"
      style={{ maxWidth: 560, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 20, fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}
    >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageSquare size={18} color="#F2F7FF" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#F2F7FF' }}>
              Send Floor-To-Table Directive
            </h3>
          </div>
          <SatinButton
            variant="ghost"
            size="md"
            onClick={onClose}
            disabled={sending}
            aria-label="Close Directive Modal"
            style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
          >
            <X size={18} aria-hidden="true" />
          </SatinButton>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Target Selector */}
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
              Target Tables
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <SatinChip
                selected={targetMode === 'single'}
                onClick={() => setTargetMode('single')}
                style={{ minHeight: 44, flex: 1 }}
              >
                Single Table
              </SatinChip>
              <SatinChip
                selected={targetMode === 'all'}
                onClick={() => setTargetMode('all')}
                style={{ minHeight: 44, flex: 1 }}
              >
                All Active Tables ({activeTableCount || sortedTables.length})
              </SatinChip>
            </div>

            {targetMode === 'single' && (
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginTop: 10 }}>
                Select Table
                <select
                  value={selectedTable}
                  onChange={(e) => setSelectedTable(Number(e.target.value))}
                  style={{
                    display: 'block',
                    width: '100%',
                    marginTop: 6,
                    minHeight: 44,
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid #445E77',
                    background: '#061321',
                    color: '#F2F7FF',
                    fontSize: 14,
                    fontWeight: 700,
                  }}
                >
                  {(sortedTables.length ? sortedTables : [{ number: selectedTable, name: '' }]).map((t) => (
                    <option key={t.number} value={t.number}>
                      Table {t.number}{t.name && t.name !== `Table ${t.number}` ? ` - ${t.name}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {/* Quick Presets */}
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
              Quick Presets
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
              {DIRECTIVE_QUICK_PRESETS.map((preset) => (
                <SatinChip
                  key={preset.key}
                  selected={presetKey === preset.key && message === preset.label}
                  tone={preset.priority === 'urgent' ? 'danger' : 'default'}
                  onClick={() => handlePickPreset(preset)}
                  style={{ minHeight: 44, textAlign: 'left', justifyContent: 'flex-start', padding: '8px 12px' }}
                >
                  {preset.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {/* Custom Message */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="directive-message-input" style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}>
                Directive Message
              </label>
              <span style={{ fontSize: 11, fontWeight: 600, color: '#9FB3C8' }}>
                {message.length}/200
              </span>
            </div>
            <textarea
              id="directive-message-input"
              rows={2}
              maxLength={200}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (presetKey) setPresetKey(null);
                setValidationError('');
              }}
              placeholder="Type Silent Directive For Dealer And Table Tablet..."
              style={{
                width: '100%',
                minHeight: 68,
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid #445E77',
                background: '#061321',
                color: '#F2F7FF',
                fontSize: 14,
                fontWeight: 600,
                resize: 'vertical',
              }}
            />
          </div>

          {/* Priority Toggle */}
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
              Priority
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <SatinChip
                selected={priority === 'normal'}
                onClick={() => setPriority('normal')}
                style={{ minHeight: 44, flex: 1 }}
              >
                Normal
              </SatinChip>
              <SatinChip
                selected={priority === 'urgent'}
                tone="danger"
                onClick={() => setPriority('urgent')}
                style={{ minHeight: 44, flex: 1 }}
              >
                <AlertTriangle size={14} aria-hidden="true" /> Urgent
              </SatinChip>
            </div>
          </div>

          {validationError && (
            <div role="alert" style={{ fontSize: 12, fontWeight: 700, color: '#FCA5A5' }}>
              {validationError}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10 }}>
            <SatinButton
              variant="secondary"
              size="md"
              disabled={sending}
              onClick={onClose}
              style={{ flex: 1, minHeight: 44 }}
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant={priority === 'urgent' ? 'danger' : 'primary'}
              size="md"
              disabled={sending || !message.trim()}
              style={{ flex: 2, minHeight: 44 }}
            >
              {sending ? <Loader2 size={15} aria-hidden="true" style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={15} aria-hidden="true" />}
              {sending ? 'Sending Directive...' : 'Send Directive'}
            </SatinButton>
          </div>
        </form>

        {/* Live Per-Table Acknowledgment Status List */}
        <div style={{ marginTop: 18, borderTop: '1px solid #2A4560', paddingTop: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 10 }}>
            Active Directives ({directivesList.length})
          </div>
          {directivesList.length === 0 ? (
            <div style={{ fontSize: 12, color: '#9FB3C8', padding: '10px 12px', borderRadius: 10, background: '#061321', border: '1px solid #2A4560' }}>
              No Active Floor Directives Right Now.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {directivesList.map((dir) => {
                const targets = resolveDirectiveTargetTables(dir, tables);
                const acks = dir.acks && typeof dir.acks === 'object' ? dir.acks : {};
                const ackCount = targets.filter((t) => Boolean(acks[String(t)])).length;
                const isUrgent = dir.priority === 'urgent';
                return (
                  <SatinPanel
                    key={dir.id}
                    depth="inset"
                    style={{
                      padding: 12,
                      border: `1px solid ${isUrgent ? 'rgba(239,68,68,0.55)' : '#2A4560'}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontSize: 10,
                              fontWeight: 800,
                              textTransform: 'uppercase',
                              background: isUrgent ? 'rgba(239,68,68,0.2)' : 'rgba(16,84,174,0.15)',
                              border: `1px solid ${isUrgent ? 'rgba(248,113,113,0.6)' : 'rgba(16,84,174,0.45)'}`,
                              color: isUrgent ? '#FCA5A5' : '#F2F7FF',
                            }}
                          >
                            {isUrgent ? 'Urgent' : 'Normal'}
                          </span>
                          <span style={{ fontSize: 11, color: '#9FB3C8', fontWeight: 600 }}>
                            {dir.target_tables === 'all' ? 'All Active Tables' : `Tables ${targets.join(', ')}`} · {ackCount}/{targets.length} Acknowledged
                          </span>
                        </div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
                          {dir.message}
                        </div>
                        <div style={{ fontSize: 11, color: '#9FB3C8', marginTop: 2 }}>
                          Sent By {dir.sent_by_name || 'Floor Staff'}
                        </div>
                      </div>
                      {onDismissDirective && (
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          disabled={dismissingId === dir.id}
                          onClick={() => onDismissDirective(dir.id)}
                          aria-label={`Dismiss Directive ${dir.message}`}
                          style={{ minHeight: 44, flexShrink: 0 }}
                        >
                          <Trash2 size={14} aria-hidden="true" /> {dismissingId === dir.id ? 'Clearing...' : 'Dismiss'}
                        </SatinButton>
                      )}
                    </div>

                    {targets.length > 0 && (
                      <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {targets.map((tNum) => {
                          const isAcked = Boolean(acks[String(tNum)]);
                          return (
                            <span
                              key={tNum}
                              data-testid={`directive-ack-${dir.id}-${tNum}`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '3px 8px',
                                borderRadius: 999,
                                fontSize: 11,
                                fontWeight: 700,
                                background: isAcked ? 'rgba(16,84,174,0.16)' : 'rgba(16,84,174,0.12)',
                                border: `1px solid ${isAcked ? 'rgba(16,84,174,0.5)' : 'rgba(16,84,174,0.4)'}`,
                                color: isAcked ? '#F2F7FF' : '#1054AE',
                              }}
                            >
                              {isAcked ? <CheckCircle2 size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}
                              Table {tNum} · {isAcked ? 'Acknowledged' : 'Pending'}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </SatinPanel>
                );
              })}
            </div>
          )}
        </div>
    </SatinDialog>
  );
}
