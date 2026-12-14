import { apiData } from '../../../lib/commander/apiShape';
import { useEffect, useRef, useState } from 'react';
import { TABLET_BACKGROUNDS, tabletBackground, tabletRoomStyle } from '../../../lib/commander/tabletBackground';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { SatinButton } from '../shared/Satin';

export function useTabletBackground(venueId) {
  const [saved, setSaved] = useState(null);
  const version = useRef(0);
  const current = saved?.venueId === venueId ? saved.key : null;
  const url = '/api/commander/settings?venue_id=' + encodeURIComponent(venueId);
  useEffect(() => {
    if (!venueId) return;
    let active = true;
    async function refresh() {
      const request = ++version.current;
      try {
        const json = await commanderFetchJSON(url);
        if (active && request === version.current && json?.success && String(apiData(json).venue_id) === String(venueId)) {
          setSaved({ venueId, key: tabletBackground(apiData(json).desk_customization?.tablet_ops?.table_background) });
        }
      } catch {
        // Keep the last confirmed choice during a connection drop.
      }
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [url, venueId]);

  async function save(key) {
    const json = await commanderFetchJSON(url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desk_customization: { tablet_ops: { table_background: key } } }),
    });
    if (!json?.success || String(apiData(json).venue_id) !== String(venueId)
        || apiData(json).desk_customization?.tablet_ops?.table_background !== key) {
      throw new Error('Background Save Was Not Confirmed');
    }
    version.current++;
    setSaved({ venueId, key });
    broadcastChange('settings');
  }
  return { current, save };
}

export default function BackgroundPicker({ current, save, close }) {
  const [choice, setChoice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = choice || current;
  async function apply() {
    setBusy(true);
    setFailed(false);
    try {
      await save(selected);
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return <section className="tt-backgrounds" aria-label="Table Backgrounds">
    <h2>Table Backgrounds</h2>
    <p>Choose A Background For All Table Tablets In This Club.</p>
    <div className="tt-swatches">
      {Object.entries(TABLET_BACKGROUNDS).map(([key, name]) => (
        <button type="button" key={key} disabled={busy} aria-pressed={selected === key}
          onClick={() => { setChoice(key); setFailed(false); }}>
          <span style={tabletRoomStyle(key, true)} />
          <strong>{name}</strong>
          {current === key && <small>Current</small>}
        </button>
      ))}
    </div>
    {!current && <p role="status">Waiting For Club Settings</p>}
    {failed && <p role="alert">Could Not Save Background</p>}
    <footer>
      <SatinButton size="lg" variant="secondary" disabled={busy} onClick={close}>Cancel</SatinButton>
      <SatinButton size="lg" variant="primary" disabled={busy || !current || selected === current} onClick={apply}>Save Background</SatinButton>
    </footer>
  </section>;
}
