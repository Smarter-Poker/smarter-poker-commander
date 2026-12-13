import useVenueDisplayBrand from '../../../hooks/useVenueDisplayBrand';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson, apiFailed } from '../../../lib/commander/apiShape';
import { normalizeClockPreset } from '../../../lib/commander/sdPalette';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { SatinButton, SatinPanel } from '../shared/Satin';
import SdSwatchPicker from '../shared/SdSwatchPicker';
import { ClockThemePreview, DEFAULT_CLOCK_THEME } from './TournamentClockBoard';

// Edits the same saved presets used by Clock Setup and the TV clock.
export default function ClockDisplayThemes({ venueId, canEdit }) {
  const previewBrand = useVenueDisplayBrand(venueId);
  const [presets, setPresets] = useState([]), [selected, setSelected] = useState('');
  const [theme, setTheme] = useState(DEFAULT_CLOCK_THEME), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const load = useCallback(async signal => {
    if (!venueId) return;
    try {
      const res = await commanderFetch('/api/commander/clock-presets', { signal });
      const json = await readJson(res);
      if (apiFailed(res, json)) throw new Error('Clock Themes Could Not Be Loaded.');
      if (signal?.aborted) return;
      const rows = asArray(json?.data).map(normalizeClockPreset);
      setPresets(rows); setError('');
      const first = rows.find(p => p.is_default) || rows[0];
      setSelected(first?.id || ''); setTheme({ ...DEFAULT_CLOCK_THEME, ...first?.theme });
    } catch (err) { if (!signal?.aborted) setError(err.message || 'Clock Themes Could Not Be Loaded.'); }
  }, [venueId]);
  useEffect(() => { const c = new AbortController(); load(c.signal); return () => c.abort(); }, [load]);
  const preset = presets.find(p => p.id === selected);
  const save = async () => {
    if (!preset || busy || !canEdit) return;
    setBusy(true); setError(''); setSaved(false);
    try {
      const res = await commanderFetch(`/api/commander/clock-presets?id=${encodeURIComponent(preset.id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) throw new Error(typeof json?.error?.message === 'string' ? json.error.message : 'Clock Theme Could Not Be Saved.');
      const updated = normalizeClockPreset(apiData(json));
      if (!updated?.id) throw new Error('Saved Theme Could Not Be Verified.');
      setPresets(rows => rows.map(p => p.id === updated.id ? updated : p));
      setTheme({ ...DEFAULT_CLOCK_THEME, ...updated.theme }); setSaved(true);
      broadcastChange('tournaments');
    } catch (err) { setError(err.message || 'Clock Theme Could Not Be Saved.'); }
    finally { setBusy(false); }
  };
  return <SatinPanel className="p-4 mb-4" as="section" aria-label="Clock Colors">
    <div className="flex flex-wrap items-center justify-between gap-3 mb-3"><h2 className="font-semibold">Clock Colors</h2><Link href="/commander/clock-setup">Clock Setup And Presets</Link></div>
    {error && <p role="alert" className="mb-3">{error} <SatinButton size="sm" onClick={() => load()}>Retry</SatinButton></p>}
    {presets.length > 0 ? <>
      <label className="block mb-3">Saved Theme <select aria-label="Saved Clock Theme" value={selected} disabled={busy} className="ml-2 rounded p-2 bg-[#0A1829] text-white" onChange={e => {
        const row = presets.find(p => p.id === e.target.value); setSelected(e.target.value); setTheme({ ...DEFAULT_CLOCK_THEME, ...row?.theme }); setSaved(false);
      }}>{presets.map(p => <option key={p.id} value={p.id}>{p.name}{p.is_default ? ' (Default)' : ''}</option>)}</select></label>
      <div className="grid gap-4 lg:grid-cols-2"><ClockThemePreview theme={theme} displayOptions={preset?.display_options} venueName={previewBrand.name || 'Club Commander'} venueLogo={previewBrand.logo_url} venueFallbackLogo={previewBrand.custom_logo_url} />
        <div className="space-y-3"><fieldset disabled={!canEdit || busy} className="space-y-3">
          {[['background','Background'],['text','Clock Text'],['accent','Accent And Level Info'],['blinds','Blinds Text']].map(([key,label]) => <SdSwatchPicker key={key} label={label} value={theme[key]} onChange={hex => { setTheme(t => ({ ...t, [key]: hex })); setSaved(false); }} />)}
        </fieldset>
        {canEdit && <SatinButton variant="primary" onClick={save} disabled={busy}>{busy ? 'Saving...' : 'Save Clock Colors'}</SatinButton>}
        {saved && <p role="status">Clock Colors Saved.</p>}
        <p className="text-sm text-[#BDD0E2]">Changes Apply To Every Clock Using This Preset. Use Clock Setup To Create A Different Theme.</p></div>
      </div>
    </> : !error && <p className="text-sm">Create A Saved Color Theme In <Link href="/commander/clock-setup">Clock Setup</Link>.</p>}
  </SatinPanel>;
}
