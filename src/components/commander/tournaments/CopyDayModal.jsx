/**
 * Copy A Day (Table Captain "Copy Days").
 *
 * Copies every tournament on one business day to another day, optionally
 * repeating daily or weekly. Loaded only when opened, from the tournaments
 * list. The server (POST /api/commander/tournaments/copy-day) skips any copy
 * that already exists, so pressing Copy twice never duplicates a schedule.
 */
import React, { useMemo, useState } from 'react';
import { CalendarDays, Loader2, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { addDaysToKey, isDateKey, formatDateKey } from '../../../lib/commander/businessDate';

export const COPY_DAY_REPEATS = Object.freeze([
  { value: 'once', label: 'Once', step: 0 },
  { value: 'daily', label: 'Every Day', step: 1 },
  { value: 'weekly', label: 'Every Week', step: 7 },
]);

/** The target days for a copy: `first`, then `count - 1` more at the repeat step. */
export function copyDayTargets(first, repeat, count) {
  if (!isDateKey(first)) return [];
  const rule = COPY_DAY_REPEATS.find((r) => r.value === repeat) || COPY_DAY_REPEATS[0];
  const n = rule.step === 0 ? 1 : Math.min(14, Math.max(1, Math.round(Number(count) || 1)));
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(addDaysToKey(first, i * rule.step));
  return out;
}

const box = { width: '100%', padding: '10px 12px', borderRadius: 10, background: '#0A1829', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: 14, colorScheme: 'dark', marginBottom: 14 };
const label = { display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 };

export default function CopyDayModal({ today, onClose, onDone }) {
  const [source, setSource] = useState(today || '');
  const [first, setFirst] = useState(today ? addDaysToKey(today, 7) : '');
  const [repeat, setRepeat] = useState('once');
  const [count, setCount] = useState(4);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const targets = useMemo(() => copyDayTargets(first, repeat, count), [first, repeat, count]);
  const sameDay = targets.includes(source);
  const canCopy = isDateKey(source) && targets.length > 0 && !sameDay && !busy;

  const submit = async () => {
    if (!canCopy) return;
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/copy-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_date: source, target_dates: targets }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const e = json && json.error;
        setError((e && (e.message || e)) || 'Copy Failed. Please Try Again.');
        return;
      }
      const d = apiData(json) || {};
      onDone(d.message || 'Day Copied.');
    } catch (err) {
      setError('Copy Failed. Please Try Again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-label="Copy A Day"
        style={{ width: '100%', maxWidth: 420, padding: 20, borderRadius: 16, background: '#132A42', border: '1px solid #2A4560' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CalendarDays size={18} style={{ color: '#F2F7FF' }} />
            <h2 style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>Copy A Day</h2>
          </div>
          <button
            onClick={() => !busy && onClose()}
            aria-label="Close Copy A Day"
            style={{ width: 34, height: 34, borderRadius: 9, background: '#2A4560', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={16} style={{ color: '#BDD0E2' }} />
          </button>
        </div>
        <p style={{ fontSize: 12, color: '#9FB3C8', margin: '0 0 16px' }}>
          Copies Every Tournament On One Day, At The Same Times. Copies That Already Exist Are Skipped.
        </p>

        <label style={label} htmlFor="copy-day-source">Copy From</label>
        <input id="copy-day-source" type="date" value={source} onChange={(e) => setSource(e.target.value)} style={box} />

        <label style={label} htmlFor="copy-day-first">Copy To</label>
        <input id="copy-day-first" type="date" value={first} onChange={(e) => setFirst(e.target.value)} style={box} />

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label style={label} htmlFor="copy-day-repeat">Repeat</label>
            <select id="copy-day-repeat" value={repeat} onChange={(e) => setRepeat(e.target.value)} style={box}>
              {COPY_DAY_REPEATS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </div>
          <div>
            <label style={label} htmlFor="copy-day-count">Times</label>
            <select
              id="copy-day-count"
              value={count}
              disabled={repeat === 'once'}
              onChange={(e) => setCount(Number(e.target.value) || 1)}
              style={{ ...box, opacity: repeat === 'once' ? 0.5 : 1 }}
            >
              {Array.from({ length: 14 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        </div>

        {targets.length > 0 && (
          <p style={{ fontSize: 12, color: '#BDD0E2', margin: '0 0 14px' }}>
            {targets.length === 1
              ? `Creates The Schedule On ${formatDateKey(targets[0])}.`
              : `Creates The Schedule On ${targets.length} Days, ${formatDateKey(targets[0])} To ${formatDateKey(targets[targets.length - 1])}.`}
          </p>
        )}
        {sameDay && <p role="alert" style={{ fontSize: 12, color: '#F87171', margin: '0 0 14px' }}>A Day Cannot Be Copied Onto Itself.</p>}
        {error && <p role="alert" style={{ fontSize: 12, color: '#F87171', margin: '0 0 14px' }}>{error}</p>}

        <div style={{ display: 'flex', gap: 10 }}>
          <button
            onClick={onClose}
            disabled={busy}
            style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#2A4560', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!canCopy}
            style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#1054AE', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: canCopy ? 'pointer' : 'default', opacity: canCopy ? 1 : 0.6, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            {busy ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <CalendarDays size={15} />}
            {busy ? 'Copying...' : 'Copy'}
          </button>
        </div>
      </div>
    </div>
  );
}
