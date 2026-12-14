import { useEffect, useRef, useState } from 'react';
import { BarChart3, Copy, Download, Lock, Unlock, Upload } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  CLOCK_PRESET_IMPORT_MAX_BYTES, buildClockPresetExport, clockPresetExportFileName, formatClockLastUsed,
  isClockPresetLocked, mayManageClockPresetLocks,
} from '../../../lib/commander/clockPresetSharing';
import styles from '../../../../styles/ClockGallery.module.css';

const SHARE_URL = '/api/commander/clock-preset-share';

function errorText(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

async function send(url, method, body) {
  const res = await commanderFetch(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await readJson(res);
  return { ok: !apiFailed(res, json), json };
}

/** Lock, Unlock, Export and Copy To Another Room for the selected saved preset. */
export function ClockPresetShareTools({ staff, preset, busy, onChanged, onToast }) {
  const [rooms, setRooms] = useState([]);
  const [target, setTarget] = useState('');
  const [working, setWorking] = useState(false);
  const locked = isClockPresetLocked(preset);
  const manager = mayManageClockPresetLocks(staff);

  useEffect(() => {
    let cancelled = false;
    commanderFetch(SHARE_URL)
      .then(readJson)
      .then(json => {
        if (cancelled) return;
        const list = asArray(apiData(json).rooms);
        setRooms(list);
        setTarget(current => (list.some(room => String(room.venue_id) === current) ? current : String(list[0]?.venue_id || '')));
      })
      .catch(err => console.warn('[clock presets] Rooms unavailable:', err?.message || err));
    return () => { cancelled = true; };
  }, [staff?.venue_id]);

  const run = async (task) => {
    if (working || busy) return;
    setWorking(true);
    try { await task(); } catch (err) {
      console.warn(err);
      onToast({ type: 'error', text: 'That Did Not Go Through. Please Try Again.' });
    } finally { setWorking(false); }
  };

  const toggleLock = () => run(async () => {
    const { ok, json } = await send(`/api/commander/clock-presets?id=${encodeURIComponent(preset.id)}`, 'PUT', { id: preset.id, locked: !locked });
    if (!ok) return onToast({ type: 'error', text: errorText(json, 'Could Not Change The Lock.') });
    onToast({ type: 'success', text: locked ? 'Preset Unlocked.' : 'Preset Locked.' });
    onChanged();
  });

  const exportPreset = () => {
    const file = JSON.stringify(buildClockPresetExport(preset), null, 2);
    const url = URL.createObjectURL(new Blob([file], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = clockPresetExportFileName(preset.name);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast({ type: 'success', text: 'Preset Exported.' });
  };

  const copyToRoom = () => run(async () => {
    const room = rooms.find(item => String(item.venue_id) === target);
    if (!room) return;
    const { ok, json } = await send(SHARE_URL, 'POST', { action: 'copy', preset_id: preset.id, target_venue_id: room.venue_id });
    if (!ok) return onToast({ type: 'error', text: errorText(json, 'Could Not Copy The Preset.') });
    onToast({ type: 'success', text: `Copied To ${room.name}.` });
  });

  return <>
    <div className={styles.manage}>
      {manager && <SatinButton disabled={busy || working} onClick={toggleLock} data-testid="clock-preset-lock">
        {locked ? <><Unlock size={15} /> Unlock Preset</> : <><Lock size={15} /> Lock Preset</>}
      </SatinButton>}
      <SatinButton disabled={busy || working} onClick={exportPreset} data-testid="clock-preset-export">
        <Download size={15} /> Export
      </SatinButton>
    </div>
    {rooms.length > 0 && <div className={styles.share}>
      <select aria-label="Room" value={target} onChange={e => setTarget(e.target.value)} disabled={busy || working}>
        {rooms.map(room => <option key={room.venue_id} value={String(room.venue_id)}>{room.name}</option>)}
      </select>
      <SatinButton disabled={busy || working || !target} onClick={copyToRoom} data-testid="clock-preset-copy">
        <Copy size={15} /> Copy To Another Room
      </SatinButton>
    </div>}
  </>;
}

/** Import a preset file into this room. */
export function ClockPresetImportButton({ busy, onImported, onToast }) {
  const input = useRef(null);
  const [working, setWorking] = useState(false);
  const choose = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > CLOCK_PRESET_IMPORT_MAX_BYTES) {
      onToast({ type: 'error', text: 'This File Is Too Large For A Clock Preset.' });
      return;
    }
    setWorking(true);
    try {
      const text = await file.text();
      const { ok, json } = await send(SHARE_URL, 'POST', { action: 'import', file: text });
      if (!ok) {
        onToast({ type: 'error', text: errorText(json, 'Could Not Import The Preset.') });
        return;
      }
      onToast({ type: 'success', text: 'Preset Imported.' });
      onImported(apiData(json));
    } catch (err) {
      console.warn(err);
      onToast({ type: 'error', text: 'Could Not Import The Preset.' });
    } finally {
      setWorking(false);
    }
  };
  return <>
    <input ref={input} type="file" accept="application/json,.json" hidden onChange={choose} data-testid="clock-preset-import-file" />
    <SatinButton disabled={busy || working} onClick={() => input.current?.click()} data-testid="clock-preset-import">
      <Upload size={17} /> Import
    </SatinButton>
  </>;
}

/** Owner only: which tiles this room's clocks use most. */
export function ClockTileUsagePanel() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ loading: false, error: '', data: null });
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setState(current => ({ ...current, loading: true, error: '' }));
    commanderFetch('/api/commander/clock-preset-usage')
      .then(async res => {
        const json = await readJson(res);
        if (cancelled) return;
        if (apiFailed(res, json)) setState({ loading: false, error: errorText(json, 'Tile Usage Is Unavailable.'), data: null });
        else setState({ loading: false, error: '', data: apiData(json) });
      })
      .catch(() => { if (!cancelled) setState({ loading: false, error: 'Tile Usage Is Unavailable.', data: null }); });
    return () => { cancelled = true; };
  }, [open]);
  const tiles = state.data?.tiles || [];
  const presets = state.data?.preset_usage || [];
  return <>
    <div className={styles.manage}>
      <SatinButton pressed={open} onClick={() => setOpen(value => !value)} data-testid="clock-tile-usage">
        <BarChart3 size={15} /> Tile Usage
      </SatinButton>
    </div>
    {open && <SatinPanel as="section" depth="inset" aria-label="Tile Usage" className={styles.usage}>
      {state.loading && <p role="status">Loading</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.data && <>
        <h3>Tiles</h3>
        {tiles.length ? <table>
          <thead><tr><th>Tile</th><th>Presets</th><th>Screen Loads</th></tr></thead>
          <tbody>{tiles.map(row => <tr key={row.id}><td>{row.label}</td><td>{row.presets}</td><td>{row.loads}</td></tr>)}</tbody>
        </table> : <p>No Presets Yet</p>}
        {presets.length > 0 && <>
          <h3>Presets</h3>
          <table>
            <thead><tr><th>Preset</th><th>Screen Loads</th><th>Last Used</th></tr></thead>
            <tbody>{presets.map(row => <tr key={row.id}><td>{row.name}</td><td>{row.loads}</td><td>{formatClockLastUsed(row.last_used_at)}</td></tr>)}</tbody>
          </table>
        </>}
      </>}
    </SatinPanel>}
  </>;
}
