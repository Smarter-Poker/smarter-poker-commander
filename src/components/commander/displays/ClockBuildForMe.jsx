import { useRef, useState } from 'react';
import { Camera, Check, RefreshCw, Sparkles, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { ClockThemePreview } from './TournamentClockBoard';
import { applyClockLayout, normalizeClockLayout } from '../../../lib/commander/clockLayout';
import { CLOCK_ASSIST_PROMPT_MAX } from '../../../lib/commander/clockLayoutAssist';
import { MAX_SLIDE_DATA_URL_BYTES, validateSlideImageUrl } from '../../../lib/commander/tvSlides';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import ui from '../../../../styles/ClockGallery.module.css';

const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const errorText = (json, fallback) => (typeof json?.error === 'string' ? json.error : json?.error?.message) || fallback;

/**
 * Build It For Me (Clock Builder Phase 6): the room types what it wants or
 * uploads a photo of its current clock, and gets a starting layout as a
 * preview. Use This Layout puts it in the editor as one undo step; nothing is
 * saved until the room saves the preset. The photo is sent for that one request
 * only and is not kept.
 */
export default function ClockBuildForMe({ displayOptions, theme, onUse }) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [result, setResult] = useState(null);
  const file = useRef(null);
  const request = useRef(0);

  const ask = async (input, attempt) => {
    const id = ++request.current;
    setBusy(true); setError(''); setStatus('');
    try {
      const res = await commanderFetch('/api/commander/clock-layout-assist', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, attempt }) });
      const json = await readJson(res);
      if (id !== request.current) return;
      if (!res.ok || !json?.success) { setResult(null); setError(errorText(json, 'Build It For Me Is Unavailable Right Now')); return; }
      const data = apiData(json);
      // The server already validated it; the editor runs the same validator before showing it.
      const layout = normalizeClockLayout(data?.layout);
      setResult({ layout, input, attempt, source: data?.source === 'ai' ? 'ai' : 'keywords', count: Array.isArray(data?.recognized) ? data.recognized.length : 0 });
    } catch (err) {
      if (id === request.current) { setResult(null); setError(err?.message || 'Build It For Me Is Unavailable Right Now'); }
    } finally {
      if (id === request.current) setBusy(false);
    }
  };

  const fromWords = () => {
    const text = prompt.trim();
    if (!text) { setError('Describe The Clock You Want'); return; }
    ask({ mode: 'text', prompt: text }, 0);
  };

  const fromPhoto = event => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    if (!PHOTO_TYPES.includes(picked.type)) { setError('Photo Must Be PNG, JPG, WEBP, Or GIF'); return; }
    if (picked.size > MAX_SLIDE_DATA_URL_BYTES) { setError('Photo Must Be 300KB Or Smaller'); return; }
    const reader = new FileReader();
    reader.onerror = () => setError('Could Not Read That Photo');
    reader.onload = () => {
      const check = validateSlideImageUrl(typeof reader.result === 'string' ? reader.result : '');
      if (!check.ok || !check.value) { setError('Photo Must Be PNG, JPG, WEBP, Or GIF Of 300KB Or Smaller'); return; }
      ask({ mode: 'photo', image: check.value }, 0);
    };
    reader.readAsDataURL(picked);
  };

  const use = () => {
    if (!result) return;
    onUse(result.layout);
    setResult(null);
    setStatus('Layout Applied');
  };
  const preview = result ? applyClockLayout(displayOptions, result.layout) : null;

  return <SatinPanel as="section" depth="inset" aria-label="Build It For Me" className={ui.zone} data-tour="cs-build-for-me" data-testid="clock-build-for-me">
    <h3 className={ui.zoneHead}><span className={ui.headIcon}><Sparkles size={16} aria-hidden="true" /> Build It For Me</span></h3>
    <label className={ui.tileField}><span>Describe Your Clock</span>
      <textarea className={ui.assistText} value={prompt} maxLength={CLOCK_ASSIST_PROMPT_MAX} rows={3} disabled={busy}
        placeholder="Big Timer, Blinds Under It, Payouts On The Right, Sponsors At The Bottom" onChange={event => setPrompt(event.target.value)} />
    </label>
    <div className={ui.chipRow}>
      <SatinButton size="sm" variant="primary" disabled={busy || !prompt.trim()} onClick={fromWords}><Sparkles size={16} aria-hidden="true" /> Build From Words</SatinButton>
      <SatinButton size="sm" disabled={busy} onClick={() => file.current?.click()}><Camera size={16} aria-hidden="true" /> Build From Photo</SatinButton>
      <input ref={file} type="file" accept={PHOTO_TYPES.join(',')} hidden aria-label="Photo Of Your Current Clock" onChange={fromPhoto} data-testid="clock-build-photo" />
    </div>
    <div role="status" aria-live="polite" className={ui.gridNote}>{busy ? 'Building Your Layout' : status}</div>
    {error && <p role="alert" className={ui.tileWarning} data-testid="clock-build-error">{error}</p>}
    {result && <div className={ui.assistPreview} role="region" aria-label="Suggested Layout" data-testid="clock-build-preview" data-source={result.source}>
      <strong className={ui.assistSource}>{result.source === 'ai' ? 'Suggested By The AI Service' : 'Built From Your Words'}</strong>
      <ClockThemePreview theme={theme} displayOptions={preview} label="Suggested Clock Preview" />
      <div className={ui.chipRow}>
        <SatinButton size="sm" variant="primary" onClick={use}><Check size={16} aria-hidden="true" /> Use This Layout</SatinButton>
        <SatinButton size="sm" disabled={busy} onClick={() => ask(result.input, result.attempt + 1)}><RefreshCw size={16} aria-hidden="true" /> Try Again</SatinButton>
        <SatinButton size="sm" variant="ghost" onClick={() => setResult(null)}><X size={16} aria-hidden="true" /> Discard</SatinButton>
      </div>
    </div>}
  </SatinPanel>;
}
