/**
 * Per-TV clock layout (2026-12-14): which clock preset, which of its screens
 * and whether the portrait version this TV shows. Stored in the device's own
 * config (`clock_view`, clockTvView.js) and sent to the TV at once with the
 * same config signal the other TV settings use, so the TV changes without a
 * reload. Empty choices follow the room.
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2, MonitorPlay } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { clockScreenList } from '../../../lib/commander/clockScreens';
import { TV_CLOCK_PORTRAIT_MODES, cleanTvClockView } from '../../../lib/commander/clockTvView';

const fieldClass = 'w-full px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#FFFFFF]';

export default function TvClockLayoutEditor({ device, disabled, onSave }) {
  const saved = cleanTvClockView(device?.config?.clock_view) || {};
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState(null);
  const [state, setState] = useState(null);
  const inFlight = useRef(false);
  const name = device?.device_name || device?.device_id || 'TV';

  useEffect(() => { setDraft(JSON.parse(savedKey)); }, [savedKey]);
  useEffect(() => {
    if (!open || presets) return undefined;
    const controller = new AbortController();
    commanderFetch('/api/commander/clock-presets', { signal: controller.signal })
      .then(res => readJson(res).then(json => {
        if (apiFailed(res, json)) { setPresets([]); setState({ status: 'failed', text: 'Could Not Load Clock Presets' }); return; }
        setPresets(Array.isArray(json?.data) ? json.data : asArray(apiData(json).presets));
      }))
      .catch(err => { if (err?.name !== 'AbortError') { setPresets([]); setState({ status: 'failed', text: 'Could Not Load Clock Presets' }); } });
    return () => controller.abort();
  }, [open, presets]);

  const chosen = (presets || []).find(p => p.id === draft.preset_id) || null;
  const screens = chosen ? clockScreenList(chosen.display_options) : [];
  const set = patch => setDraft(prev => {
    const next = { ...prev, ...patch };
    for (const key of Object.keys(next)) if (!next[key]) delete next[key];
    return next;
  });
  const dirty = JSON.stringify(cleanTvClockView(draft) || {}) !== savedKey;
  const summary = [saved.preset_id ? 'Own Preset' : 'Follows The Event', saved.screen_id ? 'Own Screen' : null,
    saved.portrait === 'always' ? 'Portrait' : saved.portrait === 'never' ? 'Landscape' : null].filter(Boolean);

  const submit = async event => {
    event.preventDefault();
    if (inFlight.current || disabled || !dirty) return;
    inFlight.current = true;
    setState({ status: 'saving' });
    const result = await onSave(device.device_id, { clock_view: cleanTvClockView(draft) });
    inFlight.current = false;
    setState(result?.ok ? { status: 'saved', text: 'Clock Layout Saved' } : { status: 'failed', text: result?.message || 'Could Not Save Clock Layout' });
  };

  return (
    <details className="pt-2 border-t border-[#445E77]/40" onToggle={event => setOpen(event.currentTarget.open)} data-testid={`tv-clock-layout-${device?.device_id}`}>
      <summary className="cursor-pointer text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
        <MonitorPlay className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
        <span>Clock Layout</span>
        {summary.map(part => <span key={part} className="text-[#F2F7FF]/80">{part}</span>)}
      </summary>
      <form onSubmit={submit} className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2" aria-label={`Clock Layout For ${name}`}>
        <label className="text-[11px] font-semibold text-[#BDD0E2] grid gap-1">Clock Preset
          <select className={fieldClass} aria-label={`Clock Preset For ${name}`} value={draft.preset_id || ''} disabled={!presets}
            onChange={event => set({ preset_id: event.target.value, screen_id: '' })}>
            <option value="">Follow The Event</option>
            {(presets || []).map(p => <option key={p.id} value={p.id}>{p.name || 'Clock Preset'}</option>)}
          </select>
        </label>
        <label className="text-[11px] font-semibold text-[#BDD0E2] grid gap-1">Screen
          <select className={fieldClass} aria-label={`Clock Screen For ${name}`} value={draft.screen_id || ''}
            disabled={!presets || (draft.preset_id && !chosen)} onChange={event => set({ screen_id: event.target.value })}>
            <option value="">Main Clock (Default)</option>
            {(chosen ? screens : [{ id: 'main', name: 'Main Clock' }]).map(screen => <option key={screen.id} value={screen.id}>{screen.name}</option>)}
            {draft.screen_id && !chosen && draft.screen_id !== 'main' && <option value={draft.screen_id}>{draft.screen_id}</option>}
          </select>
        </label>
        <label className="text-[11px] font-semibold text-[#BDD0E2] grid gap-1">Orientation
          <select className={fieldClass} aria-label={`Clock Orientation For ${name}`} value={draft.portrait || 'auto'}
            onChange={event => set({ portrait: event.target.value === 'auto' ? '' : event.target.value })}>
            {TV_CLOCK_PORTRAIT_MODES.map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
          </select>
        </label>
        <div className="sm:col-span-3 flex items-center gap-2">
          <SatinButton type="submit" size="sm" variant="primary" disabled={disabled || !dirty || state?.status === 'saving'}>
            {state?.status === 'saving' && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save Clock Layout
          </SatinButton>
          {state?.text && <span role={state.status === 'failed' ? 'alert' : 'status'} className="text-[11px] font-semibold text-[#F2F7FF]">{state.text}</span>}
        </div>
      </form>
    </details>
  );
}
