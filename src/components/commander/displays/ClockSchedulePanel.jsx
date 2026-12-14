import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Plus, Trash2 } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiFailed, readJson } from '../../../lib/commander/apiShape';
import {
  CLOCK_SCHEDULE_DAYS, CLOCK_SCHEDULE_MAX_WINDOWS, clockPresetSchedule, clockScheduleMinutes,
  describeClockPresetChoice, describeClockScheduleWindow, resolveClockPresetChoice,
} from '../../../lib/commander/clockPresetSchedule';
import ui from '../../../../styles/ClockGallery.module.css';

const errorText = (json, fallback) => (typeof json?.error === 'string' ? json.error : json?.error?.message) || fallback;

/** Re-reads the active rule every 30 seconds so the line follows the schedule boundaries. */
function useNow() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** One line: which preset the room's clocks use right now, and why. */
export function ClockScheduleActive({ presets, timeZone, presetId }) {
  const now = useNow();
  const choice = resolveClockPresetChoice({ presets, nowMs: now, timeZone });
  const own = presetId ? clockPresetSchedule(presets.find(p => p.id === presetId)) : null;
  return <p className={ui.scheduleActive} data-testid="clock-schedule-active">
    <CalendarClock size={16} aria-hidden="true" />
    <span>Active Now: <strong>{describeClockPresetChoice(choice)}</strong></span>
    {own && <span data-testid="clock-schedule-own">Runs {own.windows.map(describeClockScheduleWindow).join(', ')}</span>}
  </p>;
}

/**
 * Scheduled Layouts (2026-12-13): which preset the room's clocks use by day
 * and time window, in the venue's time zone. A tournament's own preset still
 * wins; outside every window the room default applies. Every supervisor may
 * schedule, locked presets included (the API enforces the same rule).
 */
export default function ClockSchedulePanel({ presets = [], timeZone = 'America/Chicago', canEdit, busy, onChanged, onToast }) {
  const saved = presets.filter(p => p?.id);
  const [presetId, setPresetId] = useState('');
  const [days, setDays] = useState([5]);
  const [start, setStart] = useState('19:00');
  const [end, setEnd] = useState('02:00');
  const [saving, setSaving] = useState(false);
  const rows = useMemo(() => saved.flatMap(p => (clockPresetSchedule(p)?.windows || []).map((w, i) => ({ preset: p, window: w, index: i }))), [saved]);
  const target = saved.find(p => p.id === presetId) || saved[0] || null;
  const valid = target && days.length > 0 && clockScheduleMinutes(start) !== null && clockScheduleMinutes(end) !== null;

  const write = async (preset, windows, success) => {
    setSaving(true);
    try {
      const res = await commanderFetch(`/api/commander/clock-presets?id=${encodeURIComponent(preset.id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: preset.id, schedule: windows }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) { onToast?.({ type: 'error', text: errorText(json, 'Could Not Save The Schedule.') }); return; }
      onToast?.({ type: 'success', text: success });
      onChanged?.();
    } catch (err) {
      console.warn('Clock Schedule', err?.message || err);
      onToast?.({ type: 'error', text: 'Could Not Save The Schedule.' });
    } finally {
      setSaving(false);
    }
  };

  const add = () => {
    if (!valid) return;
    const current = clockPresetSchedule(target)?.windows || [];
    if (current.length >= CLOCK_SCHEDULE_MAX_WINDOWS) { onToast?.({ type: 'error', text: 'This Preset Has The Most Windows Allowed.' }); return; }
    write(target, [...current, { days: [...days].sort((a, b) => a - b), start, end }], 'Schedule Saved.');
  };
  const remove = row => {
    const current = clockPresetSchedule(row.preset)?.windows || [];
    write(row.preset, current.filter((_, i) => i !== row.index), 'Schedule Window Removed.');
  };
  const disabled = !canEdit || busy || saving;

  return <SatinPanel as="section" aria-label="Clock Schedule" className={`p-4 ${ui.schedule}`} data-testid="clock-schedule">
    <h2 className="font-semibold">Clock Schedule</h2>
    <ClockScheduleActive presets={saved} timeZone={timeZone} />
    {rows.length > 0 && <ul className={ui.scheduleList} aria-label="Scheduled Windows">
      {rows.map(row => <li key={`${row.preset.id}-${row.index}`} data-testid="clock-schedule-window">
        <strong>{row.preset.name}</strong>
        <span>{describeClockScheduleWindow(row.window)}</span>
        {canEdit && <SatinButton size="sm" variant="danger" disabled={disabled} aria-label={`Remove ${row.preset.name} ${describeClockScheduleWindow(row.window)}`}
          onClick={() => remove(row)}><Trash2 size={14} /></SatinButton>}
      </li>)}
    </ul>}
    {canEdit && saved.length > 0 && <fieldset className={ui.scheduleForm} disabled={disabled}>
      <label>Preset
        <select value={target?.id || ''} onChange={e => setPresetId(e.target.value)} className={ui.scheduleField}>
          {saved.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div role="group" aria-label="Days" className={ui.scheduleDays}>
        {CLOCK_SCHEDULE_DAYS.map(d => <SatinChip key={d.id} selected={days.includes(d.id)} aria-label={d.label}
          onClick={() => setDays(list => (list.includes(d.id) ? list.filter(x => x !== d.id) : [...list, d.id]))}>{d.short}</SatinChip>)}
      </div>
      <label>Start<input type="time" value={start} onChange={e => setStart(e.target.value)} className={ui.scheduleField} /></label>
      <label>End<input type="time" value={end} onChange={e => setEnd(e.target.value)} className={ui.scheduleField} /></label>
      <SatinButton variant="primary" disabled={disabled || !valid} onClick={add}><Plus size={16} /> Add Window</SatinButton>
    </fieldset>}
  </SatinPanel>;
}
