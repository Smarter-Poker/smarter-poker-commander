import { apiData, isPlainObject } from '../../../lib/commander/apiShape';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TABLET_BACKGROUNDS, tabletBackground, tabletRoomStyle } from '../../../lib/commander/tabletBackground';
import { DEFAULT_TABLET_THEME, isTabletTheme, tabletTheme } from '../../../lib/commander/tabletTheme';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { broadcastChange, useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { SatinButton } from '../shared/Satin';
import TabletThemeChoices from './TabletThemeChoices';

export function useTabletBackground(venueId) {
  const [saved, setSaved] = useState(null);
  const version = useRef(0);
  const current = saved?.venueId === venueId ? saved.key : null;
  const theme = saved?.venueId === venueId ? saved.theme : DEFAULT_TABLET_THEME;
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
      const design = tabletTheme(desk?.tablet_ops?.table_theme);
      setLoadFailed(false);
      setSaved({ venueId, key, theme: design });
      return { key, theme: design, stored: desk?.tablet_ops || {} };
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

  async function savePreference(field, value) {
    const isDesign = field === 'table_theme';
    const stateKey = isDesign ? 'theme' : 'key';
    const failure = isDesign ? 'Table Design Save Was Not Confirmed' : 'Background Save Was Not Confirmed';
    if (!current || scope.current !== venueId || loadFailed
        || (isDesign ? !isTabletTheme(value) : tabletBackground(value) !== value)) {
      throw new Error(failure);
    }
    try {
      const json = await commanderFetchJSON(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desk_customization: { tablet_ops: { [field]: value } } }),
      });
      const data = apiData(json);
      if (json?.success !== true || String(data.venue_id) !== String(venueId)
          || data.desk_customization?.tablet_ops?.[field] !== value) {
        throw new Error(failure);
      }
    } catch (error) {
      // A dropped reply may follow a committed write. Read before offering another save.
      const confirmed = await refresh();
      if (confirmed?.stored?.[field] !== value) throw error;
    }
    if (scope.current !== venueId) return;
    version.current++;
    setSaved((prev) => prev?.venueId === venueId ? { ...prev, [stateKey]: value } : prev);
    setLoadFailed(false);
    broadcastChange('settings');
  }
  const save = (key) => savePreference('table_background', key);
  const saveTheme = (key) => savePreference('table_theme', key);
  return { current, theme, save, saveTheme, loadFailed, refresh };
}

export default function BackgroundPicker({ current, theme, save, saveTheme, close, loadFailed, refresh }) {
  const [choice, setChoice] = useState(null);
  const [themeChoice, setThemeChoice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [themeFeedback, setThemeFeedback] = useState(null);
  const selected = choice || current;
  const selectedTheme = themeChoice || theme || DEFAULT_TABLET_THEME;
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
  async function applyTheme() {
    setBusy(true);
    setThemeFeedback(null);
    try {
      await saveTheme(selectedTheme);
      setThemeChoice(null);
      setThemeFeedback({ error: false, text: 'Table Design Saved' });
    } catch {
      setThemeFeedback({ error: true, text: 'Could Not Save Table Design' });
    } finally {
      setBusy(false);
    }
  }
  return <section className="tt-backgrounds" aria-label="Table Designs And Backgrounds">
    <h2>Table Tablet Design</h2>
    <p>Choose One Of Five Designs For All Cash And Tournament Tablets In This Venue.</p>
    <div className="my-4">
      <TabletThemeChoices
        value={selectedTheme}
        disabled={busy || loadFailed || !current}
        onChange={(key) => { setThemeChoice(key); setThemeFeedback(null); }}
      />
    </div>
    {themeFeedback && <p role={themeFeedback.error ? 'alert' : 'status'}>{themeFeedback.text}</p>}
    <div className="flex justify-end mb-6">
      <SatinButton size="lg" variant="primary" disabled={busy || loadFailed || !current || selectedTheme === theme}
        onClick={applyTheme}>Save Theme</SatinButton>
    </div>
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
