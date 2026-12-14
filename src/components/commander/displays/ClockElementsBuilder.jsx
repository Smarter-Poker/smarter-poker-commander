import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ImagePlus, Plus, RotateCcw, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  CLOCK_SHOW_WHEN, CLOCK_TEXT_MAX, CLOCK_TEXT_TOKENS, CLOCK_TILES, CLOCK_TILE_CATEGORIES, CLOCK_ZONES, applyClockLayout, clockTile,
  clockTileOptions, effectiveClockLayout, factoryClockLayout, sanitizeClockText, setClockTileOptions,
} from '../../../lib/commander/clockLayout';
import { MAX_SLIDE_DATA_URL_BYTES, validateSlideImageUrl } from '../../../lib/commander/tvSlides';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import ui from '../../../../styles/ClockGallery.module.css';

const sameLayout = (a, b) => CLOCK_ZONES.every(zone => a.zones[zone.id].join() === b.zones[zone.id].join())
  && JSON.stringify(a.options || {}) === JSON.stringify(b.options || {});
const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif';

// The room's own line. Typing is kept locally so spaces survive; the layout stores the cleaned text.
function CustomTextField({ value, onCommit }) {
  const [draft, setDraft] = useState(value || '');
  const stored = useRef(value || '');
  useEffect(() => {
    if ((value || '') !== stored.current) { stored.current = value || ''; setDraft(value || ''); }
  }, [value]);
  const change = next => {
    const text = next.slice(0, CLOCK_TEXT_MAX);
    setDraft(text);
    stored.current = sanitizeClockText(text);
    onCommit(stored.current);
  };
  return <>
    <label className={ui.tileField}><span>Text</span>
      <input type="text" value={draft} maxLength={CLOCK_TEXT_MAX} placeholder="Welcome To The Room" onChange={event => change(event.target.value)} />
    </label>
    <label className={ui.tileField}><span>Insert Live Value</span>
      <select aria-label="Insert Live Value" value="" onChange={event => { if (event.target.value) change(`${draft}${draft && !draft.endsWith(' ') ? ' ' : ''}{${event.target.value}}`); }}>
        <option value="">Choose A Value</option>
        {CLOCK_TEXT_TOKENS.map(token => <option key={token.id} value={token.id}>{token.label}</option>)}
      </select>
    </label>
  </>;
}

// Picks one of the room's display images, or adds one through the same slide library the TV slides use.
function CustomImageField({ value, slides, venueId, onPick, onSlides }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef(null);
  const images = asArray(slides).filter(slide => slide?.id && slide.image_url);
  const upload = event => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    if (!IMAGE_TYPES.split(',').includes(picked.type)) return setError('Image Must Be PNG, JPG, WEBP, Or GIF');
    if (picked.size > MAX_SLIDE_DATA_URL_BYTES) return setError('Image Must Be 300KB Or Smaller');
    const reader = new FileReader();
    reader.onerror = () => setError('Could Not Read That Image');
    reader.onload = async () => {
      const check = validateSlideImageUrl(typeof reader.result === 'string' ? reader.result : '');
      if (!check.ok || !check.value) return setError(check.error || 'Could Not Read That Image');
      setBusy(true); setError('');
      try {
        // Read the library again first so a slide another screen just saved is kept.
        const current = await commanderFetch(`/api/commander/displays/slides?venue_id=${encodeURIComponent(venueId)}`);
        const currentJson = await current.json().catch(() => null);
        if (!current.ok || !currentJson?.success) throw new Error('Could Not Load The Image Library');
        const id = `clock-image-${Date.now().toString(36)}`;
        const title = (picked.name || 'Clock Image').replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Clock Image';
        // Saved switched off so it is a clock image only and never joins the TV slide rotation.
        const next = [...asArray(apiData(currentJson).slides), { id, title, category: 'flyer', image_url: check.value, active: false }];
        const saved = await commanderFetch('/api/commander/displays/slides', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: venueId, slides: next }) });
        const json = await saved.json().catch(() => null);
        if (!saved.ok || !json?.success) throw new Error(typeof json?.error === 'string' ? json.error : json?.error?.message || 'Could Not Save The Image');
        onSlides(asArray(apiData(json).slides));
        onPick(id);
      } catch (err) {
        setError(err?.message || 'Could Not Save The Image');
      } finally { setBusy(false); }
    };
    reader.readAsDataURL(picked);
  };
  return <>
    <label className={ui.tileField}><span>Image</span>
      <select aria-label="Image" value={images.some(slide => slide.id === value) ? value : ''} onChange={event => onPick(event.target.value)}>
        <option value="">No Image</option>
        {images.map(slide => <option key={slide.id} value={slide.id}>{slide.title || 'Image'}</option>)}
      </select>
    </label>
    <input ref={file} type="file" accept={IMAGE_TYPES} hidden aria-label="Upload Clock Image" onChange={upload} />
    <SatinButton size="sm" disabled={busy || !venueId} onClick={() => file.current?.click()}><ImagePlus size={16} /> {busy ? 'Uploading' : 'Upload Image'}</SatinButton>
    {error && <span role="alert" className={ui.tileError}>{error}</span>}
  </>;
}

// Builds what the tournament clock shows. Every change is written back through
// applyClockLayout, so the preview, the saved preset and the TV read one layout.
export default function ClockElementsBuilder({ displayOptions, onChange, venueId = null, slides = null, onSlides = () => {} }) {
  const [adding, setAdding] = useState(null);
  const layout = effectiveClockLayout(displayOptions);
  const placed = new Set(CLOCK_ZONES.flatMap(zone => layout.zones[zone.id]));
  const commit = (zoneId, ids) => onChange(applyClockLayout(displayOptions, { ...layout, zones: { ...layout.zones, [zoneId]: ids } }));
  const setOptions = (id, patch) => onChange(applyClockLayout(displayOptions, setClockTileOptions(layout, id, patch)));
  const move = (zoneId, index, step) => {
    const ids = [...layout.zones[zoneId]];
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    commit(zoneId, ids);
  };
  return <section aria-label="Clock Elements" className={ui.elements} data-tour="cs-elements">
    {CLOCK_ZONES.map(zone => {
      const ids = layout.zones[zone.id];
      const available = CLOCK_TILES.filter(tile => tile.zones.includes(zone.id) && !placed.has(tile.id));
      const full = ids.length >= zone.max;
      const open = adding === zone.id && !full && available.length > 0;
      return <SatinPanel as="section" depth="inset" key={zone.id} aria-label={zone.label} className={ui.zone}>
        <h3 className={ui.zoneHead}>{zone.label}<span>{ids.length} Of {zone.max}</span></h3>
        {ids.length > 0 && <ul className={ui.tiles}>
          {ids.map((id, index) => {
            const tile = clockTile(id), label = tile.label, options = clockTileOptions(layout, id);
            return <SatinPanel as="li" depth="row" key={id} className={ui.tile}>
              <span>{label}</span>
              <SatinButton size="sm" aria-label={`Move ${label} Up`} disabled={index === 0} onClick={() => move(zone.id, index, -1)}><ArrowUp size={16} /></SatinButton>
              <SatinButton size="sm" aria-label={`Move ${label} Down`} disabled={index === ids.length - 1} onClick={() => move(zone.id, index, 1)}><ArrowDown size={16} /></SatinButton>
              <SatinButton size="sm" variant="danger" aria-label={`Remove ${label}`} onClick={() => commit(zone.id, ids.filter(item => item !== id))}><X size={16} /></SatinButton>
              <div className={ui.tileSettings} role="group" aria-label={`${label} Settings`}>
                <label className={ui.tileField}><span>Show When</span>
                  <select aria-label={`Show ${label} When`} value={options.when || 'always'} onChange={event => setOptions(id, { when: event.target.value })}>
                    {CLOCK_SHOW_WHEN.map(rule => <option key={rule.id} value={rule.id}>{rule.label}</option>)}
                  </select>
                </label>
                {tile.options.includes('text') && <CustomTextField value={options.text} onCommit={text => setOptions(id, { text })} />}
                {tile.options.includes('image') && <CustomImageField value={options.image} slides={slides} venueId={venueId}
                  onPick={image => setOptions(id, { image })} onSlides={onSlides} />}
              </div>
            </SatinPanel>;
          })}
        </ul>}
        <SatinButton size="sm" aria-expanded={open} disabled={full || available.length === 0}
          aria-label={`Add Element To ${zone.label}`} onClick={() => setAdding(open ? null : zone.id)}>
          <Plus size={16} /> Add Element
        </SatinButton>
        {open && <div className={ui.elementPicker} role="group" aria-label={`Elements For ${zone.label}`}>
          {CLOCK_TILE_CATEGORIES.map(category => {
            const choices = available.filter(tile => tile.category === category);
            return choices.length > 0 && <div key={category} role="group" aria-label={category}>
              <h4>{category}</h4>
              <div>{choices.map(tile => <SatinChip key={tile.id} onClick={() => commit(zone.id, [...ids, tile.id])}>{tile.label}</SatinChip>)}</div>
            </div>;
          })}
        </div>}
      </SatinPanel>;
    })}
    <SatinButton disabled={sameLayout(layout, factoryClockLayout())}
      onClick={() => { setAdding(null); onChange(applyClockLayout(displayOptions, factoryClockLayout())); }}>
      <RotateCcw size={16} /> Reset To Default Layout
    </SatinButton>
  </section>;
}
