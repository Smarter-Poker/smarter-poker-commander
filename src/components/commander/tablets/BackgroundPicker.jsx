import { apiData, isPlainObject } from '../../../lib/commander/apiShape';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TABLET_BACKGROUNDS, tabletBackground, tabletRoomStyle } from '../../../lib/commander/tabletBackground';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { broadcastChange, useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { SatinButton } from '../shared/Satin';

export function useTabletBackground(venueId) {
  const [saved, setSaved] = useState(null);
  const version = useRef(0);
  const current = saved?.venueId === venueId ? saved.key : null;
  const url = '/api/commander/settings?venue_id=' + encodeURIComponent(venueId);
  const [loadFailed, setLoadFailed] = useState(false);
  const scope = useRef(venueId);
  const refresh = useCallback(async () => {
    if (!venueId || scope.current !== venueId) return;
    const request = ++version.current;
    try {
      const json = await commanderFetchJSON(url);
      if (request !== version.current) return;
      const data = apiData(json);
      const desk = data.desk_customization;
      if (json?.success !== true || String(data.venue_id) !== String(venueId)
          || (desk != null && !isPlainObject(desk))
          || (desk?.tablet_ops != null && !isPlainObject(desk.tablet_ops))) {
        setLoadFailed(true);
        return;
      }
      const key = tabletBackground(desk?.tablet_ops?.table_background);
      setLoadFailed(false);
      setSaved({ venueId, key });
      return key;
    } catch {
      if (request === version.current) setLoadFailed(true);
    }
  }, [url, venueId]);
  useCommanderSync(venueId, refresh, { entities: ['settings'], poll: { fastMs: 60000 } });
  useEffect(() => {
    scope.current = venueId;
    setLoadFailed(false);
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      scope.current = null;
      version.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [refresh, venueId]);

  async function save(key) {
    if (!current || scope.current !== venueId || loadFailed) throw new Error('Background Save Was Not Confirmed');
    try {
      const json = await commanderFetchJSON(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desk_customization: { tablet_ops: { table_background: key } } }),
      });
      const data = apiData(json);
      if (json?.success !== true || String(data.venue_id) !== String(venueId)
          || data.desk_customization?.tablet_ops?.table_background !== key) {
        throw new Error('Background Save Was Not Confirmed');
      }
    } catch (error) {
      // A dropped reply may follow a committed write. Read before offering another save.
      if (await refresh() !== key) throw error;
    }
    if (scope.current !== venueId) return;
    version.current++;
    setSaved({ venueId, key });
    setLoadFailed(false);
    broadcastChange('settings');
  }
  return { current, save, loadFailed, refresh };
}

export default function BackgroundPicker({ current, save, close, loadFailed, refresh }) {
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
    {loadFailed ? (
      <div role="alert">
        <p>Could Not Load Club Background</p>
        <SatinButton size="lg" variant="secondary" disabled={busy} onClick={refresh}>Retry</SatinButton>
      </div>
    ) : !current && <p role="status">Waiting For Club Settings</p>}
    {failed && <p role="alert">Could Not Save Background</p>}
    <footer>
      <SatinButton size="lg" variant="secondary" disabled={busy} onClick={close}>Cancel</SatinButton>
      <SatinButton size="lg" variant="primary" disabled={busy || loadFailed || !current || selected === current} onClick={apply}>Save Background</SatinButton>
    </footer>
  </section>;
}
