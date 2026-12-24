import { useEffect, useRef, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { apiData, readJson } from '../../lib/commander/apiShape';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { MYSTERY_CHEST_THEMES, chestThemeUrl, normalizeChestTheme } from '../../lib/commander/mysteryChestThemes';
import { SatinButton } from './shared/Satin';
import s from './MysteryChestThemePicker.module.css';

// The same picker is available before play and in the live director clock.
// Only a confirmed, one-key settings patch can move the check mark.
export default function MysteryChestThemePicker({ tournamentId, value, disabled, onSaved }) {
  const current = normalizeChestTheme(value);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState('');
  const request = useRef(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [tournamentId]);

  async function choose(id) {
    if (!tournamentId || id === current || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(id);
    setSaved('');
    setError(false);
    try {
      const response = await commanderFetch('/api/commander/tournaments/' + encodeURIComponent(tournamentId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ settings_patch: { mystery_chest_theme: id } }),
      });
      const json = await readJson(response);
      if (request.current !== controller) return;
      const data = apiData(json);
      if (!response.ok || !json?.success || data.id !== tournamentId || data.settings?.mystery_chest_theme !== id) {
        setError(true);
        return;
      }
      onSaved(id);
      setSaved(id);
    } catch {
      if (request.current === controller) setError(true);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setSaving('');
      }
    }
  }

  return (
    <div className={s.picker} data-testid="mystery-chest-theme-picker">
      <div className={s.header}>
        <h3>Mystery Bounty · <span>Overlay Theme</span></h3>
        <span role="status" aria-live="polite">
          {saving ? 'Saving…' : error ? 'Could Not Save' : saved === current ? 'Saved' : ''}
        </span>
      </div>
      <p className={s.scope}>Tournament Clock · <span>Table Tablets</span></p>
      <div role="group" aria-label="Overlay Theme" className={s.grid}>
        {MYSTERY_CHEST_THEMES.map(({ id, name, preview }) => (
          <SatinButton
            key={id}
            variant="card"
            pressed={current === id}
            disabled={!tournamentId || !!disabled || !!saving}
            className={s.card}
            onClick={() => choose(id)}
          >
            <img className={s.preview} src={chestThemeUrl(preview)} alt="" loading="lazy" width="320" height="200" />
            {(saving === id || current === id) && (
              <span className={s.mark} aria-hidden="true">
                {saving === id ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} strokeWidth={3} />}
              </span>
            )}
            <span className={s.name}>{name}</span>
          </SatinButton>
        ))}
      </div>
    </div>
  );
}
