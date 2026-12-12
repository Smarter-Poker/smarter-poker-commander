/**
 * TV device controls for the Displays hub, 2026-12-11 (lane 2).
 *
 *  - SendToTvControl: one screen row's "Send To TV" picker. Choosing a paired
 *    TV assigns the screen to it in one step (PATCH /displays/:id/config).
 *  - TvScheduleEditor: a TV's time-of-day schedule and closed-hours dimming,
 *    stored in the device's existing config JSON (src/lib/commander/tvSchedule.js).
 *
 * Both guard against double submits and show sending, success and failure.
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2, CheckCircle2, XCircle, Send, CalendarClock, Plus, Trash2 } from 'lucide-react';
import { DISPLAY_MODE_OPTIONS, ROTATION_SCREEN_OPTIONS } from '../../../lib/commander/displayHubOptions';
import { MAX_SCHEDULE_SLOTS, evaluateTvSchedule } from '../../../lib/commander/tvSchedule';

export function modeLabel(mode) {
  return DISPLAY_MODE_OPTIONS.find((m) => m.value === mode)?.label
    || String(mode || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * `screen` is a display mode the TVs know; null means the row is a link-only
 * screen a paired TV cannot be sent to (the TV follows display modes, and
 * this screen has none).
 */
export function SendToTvControl({ controlId, title, screen, tvs, state, busy, onSend }) {
  const htmlId = `send-to-tv-${String(controlId || title).replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const linkOnly = !screen;
  const none = !linkOnly && tvs.length === 0;
  const sending = state?.status === 'sending';
  const reason = linkOnly
    ? 'This Screen Is Not A TV Mode. Use Copy Link On The TV Instead.'
    : none ? 'Pair A TV Under Connected TVs & Devices First' : `Assign ${title} To A Paired TV`;
  return (
    <div className="flex flex-col gap-1 md:shrink-0 min-w-[9.5rem]">
      
      <div className="relative flex items-center">
        {sending
          ? <Loader2 className="w-4 h-4 absolute left-2.5 text-[#F2F7FF] animate-spin pointer-events-none" aria-hidden="true" />
          : <Send className="w-4 h-4 absolute left-2.5 text-[#F2F7FF] pointer-events-none" aria-hidden="true" />}
        <select
          id={htmlId}
          aria-label={`Send ${title} To TV`}
          title={reason}
          value=""
          disabled={linkOnly || none || busy}
          onChange={(e) => { const id = e.target.value; if (id) onSend(id); }}
          className="h-9 w-full pl-8 pr-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] disabled:opacity-60"
        >
          <option value="">{sending ? 'Sending...' : linkOnly ? 'Send To TV: Link Only' : none ? 'Send To TV: No TV Paired' : 'Send To TV'}</option>
          {!linkOnly && tvs.map((tv) => (
            <option key={tv.device_id} value={tv.device_id}>
              {(tv.device_name || tv.device_id) + (tv.is_online ? '' : ' (Offline)')}
            </option>
          ))}
        </select>
      </div>
      {state?.status === 'sent' && (
        <span role="status" className="text-[11px] font-semibold text-[#F2F7FF] flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />Sent To {state.deviceName}</span>
      )}
      {state?.status === 'failed' && (
        <span role="alert" className="text-[11px] font-semibold text-[#EF4444] flex items-center gap-1"><XCircle className="w-3.5 h-3.5" />Not Sent: {state.message}</span>
      )}
    </div>
  );
}

const EMPTY_SLOT = { label: '', start: '08:00', end: '17:00', display_mode: 'waitlist', rotation_screens: ['waitlist'] };

function draftFrom(device) {
  const s = device?.config?.tv_schedule;
  return {
    enabled: s ? s.enabled !== false : true,
    slots: Array.isArray(s?.slots) ? s.slots.map((x) => ({ ...EMPTY_SLOT, ...x, rotation_screens: Array.isArray(x.rotation_screens) && x.rotation_screens.length ? x.rotation_screens : ['waitlist'] })) : [],
    dim_when_closed: Boolean(s?.dim_when_closed),
    closed: s?.closed ? { ...s.closed } : { start: '04:00', end: '10:00' },
    hasClosed: Boolean(s?.closed),
  };
}

/** What the schedule shows right now, as one line. */
export function scheduleNowLabel(device, timeZone) {
  if (!device?.config?.tv_schedule || !timeZone) return '';
  const e = evaluateTvSchedule(device, new Date(), timeZone);
  const parts = [];
  if (e.schedule_slot && !e.schedule_held) parts.push(`Schedule Now: ${e.schedule_slot} (${modeLabel(e.display_mode)})`);
  else if (e.schedule_held) parts.push(`Held On Its Current Screen Until ${e.schedule_slot || 'This Time Range'} Ends`);
  else parts.push('No Time Range Now: Showing Its Current Screen');
  if (e.dimmed) parts.push('Dimmed: Room Closed');
  return parts.join(' · ');
}

export function TvScheduleEditor({ device, timeZone, disabled, onSave }) {
  const [draft, setDraft] = useState(() => draftFrom(device));
  const [state, setState] = useState(null);
  const saved = JSON.stringify(device?.config?.tv_schedule || null);
  const inFlight = useRef(false);
  const deviceRef = useRef(device);
  deviceRef.current = device;
  useEffect(() => { setDraft(draftFrom(deviceRef.current)); }, [saved]);
  const name = device.device_name || device.device_id;
  const saving = state?.status === 'saving';

  const setSlot = (i, patch) => setDraft((d) => ({ ...d, slots: d.slots.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const toggleScreen = (i, v) => setDraft((d) => ({
    ...d,
    slots: d.slots.map((s, j) => {
      if (j !== i) return s;
      const on = s.rotation_screens.includes(v);
      const next = on ? s.rotation_screens.filter((x) => x !== v) : [...s.rotation_screens, v];
      return { ...s, rotation_screens: next.length ? next : s.rotation_screens };
    }),
  }));

  const submit = async (payload) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ status: 'saving' });
    const result = await onSave(device.device_id, { tv_schedule: payload });
    inFlight.current = false;
    setState(result.ok ? { status: 'saved', text: payload ? 'Schedule Saved' : 'Schedule Cleared' } : { status: 'failed', text: result.message });
  };

  const save = (e) => {
    e.preventDefault();
    const usesClosed = draft.hasClosed || draft.dim_when_closed;
    submit({
      enabled: draft.enabled,
      slots: draft.slots.map((s) => ({ label: s.label, start: s.start, end: s.end, display_mode: s.display_mode, rotation_screens: s.display_mode === 'rotation' ? s.rotation_screens : [] })),
      dim_when_closed: draft.dim_when_closed,
      closed: usesClosed ? draft.closed : null,
    });
  };

  const inputCls = 'px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-white';
  const nowLine = scheduleNowLabel(device, timeZone);

  return (
    <details className="pt-2 border-t border-[#445E77]/40">
      <summary className="cursor-pointer text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
        <CalendarClock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
        Time-Of-Day Schedule{device?.config?.tv_schedule ? (device.config.tv_schedule.enabled === false ? ' (Off)' : ' (On)') : ''}
      </summary>
      <form onSubmit={save} className="mt-2 space-y-2.5" aria-label={`Time-Of-Day Schedule For ${name}`}>
        {nowLine && <p className="text-xs text-[#F2F7FF]" role="status">{nowLine}</p>}
        <p className="text-[11px] text-[#9FB3C8]">Times Are The Room&apos;s Local Time{timeZone ? ` (${timeZone.replace(/_/g, ' ')})` : ''}. Outside Every Time Range The TV Shows Its Current Screen. The First Matching Range Wins.</p>
        <label className="flex items-center gap-2 text-xs text-[#F2F7FF]">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} />
          Schedule On
        </label>
        {draft.slots.map((s, i) => (
          <fieldset key={i} className="rounded-lg border border-[#2A4560] p-2 space-y-2">
            <legend className="sr-only">Time Range {i + 1}</legend>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-[11px] text-[#BDD0E2] flex flex-col">Name
                <input aria-label={`Time Range ${i + 1} Name`} className={`${inputCls} w-28`} maxLength={40} value={s.label} placeholder={`Range ${i + 1}`} onChange={(e) => setSlot(i, { label: e.target.value })} />
              </label>
              <label className="text-[11px] text-[#BDD0E2] flex flex-col">From
                <input type="time" aria-label={`Time Range ${i + 1} From`} className={inputCls} value={s.start} required onChange={(e) => setSlot(i, { start: e.target.value })} />
              </label>
              <label className="text-[11px] text-[#BDD0E2] flex flex-col">To
                <input type="time" aria-label={`Time Range ${i + 1} To`} className={inputCls} value={s.end} required onChange={(e) => setSlot(i, { end: e.target.value })} />
              </label>
              <label className="text-[11px] text-[#BDD0E2] flex flex-col">Show
                <select aria-label={`Time Range ${i + 1} Screen`} className={inputCls} value={s.display_mode} onChange={(e) => setSlot(i, { display_mode: e.target.value })}>
                  {DISPLAY_MODE_OPTIONS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </label>
              <button type="button" aria-label={`Remove Time Range ${i + 1}`} onClick={() => setDraft((d) => ({ ...d, slots: d.slots.filter((_, j) => j !== i) }))}
                className="p-1.5 rounded-lg bg-[#EF4444]/15 text-[#EF4444]"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
            {s.display_mode === 'rotation' && (
              <div className="flex flex-wrap gap-1.5">
                {ROTATION_SCREEN_OPTIONS.map((opt) => {
                  const on = s.rotation_screens.includes(opt.value);
                  return (
                    <button key={opt.value} type="button" aria-pressed={on} onClick={() => toggleScreen(i, opt.value)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${on ? 'bg-[#0C55C0]/30 border-[#2D53D3] text-[#F2F7FF]' : 'bg-[#040D18] border-[#445E77]/60 text-[#7F97B0]'}`}>
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </fieldset>
        ))}
        {draft.slots.length < MAX_SCHEDULE_SLOTS && (
          <button type="button" onClick={() => setDraft((d) => ({ ...d, slots: [...d.slots, { ...EMPTY_SLOT }] }))}
            className="px-2.5 py-1.5 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Add Time Range
          </button>
        )}
        <div className="rounded-lg border border-[#2A4560] p-2 space-y-2">
          <label className="flex items-center gap-2 text-xs text-[#F2F7FF]">
            <input type="checkbox" checked={draft.dim_when_closed} onChange={(e) => setDraft((d) => ({ ...d, dim_when_closed: e.target.checked, hasClosed: d.hasClosed || e.target.checked }))} />
            Dim When Room Is Closed
          </label>
          <p className="text-[11px] text-[#9FB3C8]">The Room&apos;s Listed Hours Are Free Text, So Mark The Closed Hours Here.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[11px] text-[#BDD0E2] flex flex-col">Closed From
              <input type="time" className={inputCls} value={draft.closed.start} onChange={(e) => setDraft((d) => ({ ...d, hasClosed: true, closed: { ...d.closed, start: e.target.value } }))} />
            </label>
            <label className="text-[11px] text-[#BDD0E2] flex flex-col">Until
              <input type="time" className={inputCls} value={draft.closed.end} onChange={(e) => setDraft((d) => ({ ...d, hasClosed: true, closed: { ...d.closed, end: e.target.value } }))} />
            </label>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {state?.status === 'saved' && <span role="status" className="text-xs font-semibold text-[#F2F7FF]">{state.text}</span>}
          {state?.status === 'failed' && <span role="alert" className="text-xs font-semibold text-[#EF4444]">{state.text}</span>}
          {device?.config?.tv_schedule && (
            <button type="button" disabled={disabled || saving} onClick={() => submit(null)}
              className="px-3 py-1.5 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-semibold disabled:opacity-50">Clear Schedule</button>
          )}
          <button type="submit" disabled={disabled || saving}
            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50">
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{saving ? 'Saving...' : 'Save Schedule'}
          </button>
        </div>
      </form>
    </details>
  );
}
