import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, History, ImagePlus, LayoutGrid, Minus, Plus, Redo2, RotateCcw, Rows3, Undo2, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  CLOCK_BACKDROP_DIMS, CLOCK_BACKDROP_DIM_DEFAULT, CLOCK_CHECK_DISTANCES, CLOCK_CHECK_SCREENS, CLOCK_GRID_COLS, CLOCK_GRID_ROWS, CLOCK_LABEL_MAX,
  CLOCK_LOGO_POSITIONS, CLOCK_SHOW_WHEN, CLOCK_TEXT_MAX, CLOCK_TEXT_TOKENS, CLOCK_TILES, CLOCK_TILE_CATEGORIES, CLOCK_TILE_FINISHES, CLOCK_TILE_SIZES,
  CLOCK_ZONES, applyClockLayout, clockGridIds, clockLook, clockTile, clockTileOptions, cleanClockLayoutHistory, clockLayoutWithoutGrid,
  convertClockLayoutToGrid, effectiveClockLayout, factoryClockLayout, isClockGridLayout, moveClockGridItem, placeClockGridTile, resizeClockGridItem,
  restoreClockLayoutVersion, sanitizeClockText, setClockLook, setClockTileOptions,
} from '../../../lib/commander/clockLayout';
import { CLOCK_GRID_SYSTEM_LABELS } from '../../../lib/commander/clockGrid';
import { MAX_SLIDE_DATA_URL_BYTES, validateSlideImageUrl } from '../../../lib/commander/tvSlides';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import ui from '../../../../styles/ClockGallery.module.css';
// Phase 6: Build It For Me, accessibility, and shape cues beside every state shown by colour.
import ClockBuildForMe from './ClockBuildForMe';
import ClockAccessibilityFields from './ClockAccessibilityFields';
import { ClockStateIcon } from './TournamentClockBoard';
import { CLOCK_STATE_CUES, showWhenCue } from '../../../lib/commander/clockAccessibility';

const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif';

// The room's own line. Typing is kept locally so spaces survive; the layout stores the cleaned text.
// Each field sits in its tile's named settings group, so "Label" is announced with the tile it belongs to.
// `tokenName` names the live value picker; the Spanish text has its own so the two are told apart.
function CustomTextField({ value, onCommit, label = 'Text', max = CLOCK_TEXT_MAX, placeholder = 'Welcome To The Room', tokens = true, tokenName = 'Insert Live Value' }) {
  const [draft, setDraft] = useState(value || '');
  const stored = useRef(value || '');
  useEffect(() => {
    if ((value || '') !== stored.current) { stored.current = value || ''; setDraft(value || ''); }
  }, [value]);
  const change = next => {
    const text = next.slice(0, max);
    setDraft(text);
    stored.current = sanitizeClockText(text).slice(0, max).trim();
    onCommit(stored.current);
  };
  return <>
    <label className={ui.tileField}><span>{label}</span>
      <input type="text" value={draft} maxLength={max} placeholder={placeholder} onChange={event => change(event.target.value)} />
    </label>
    {tokens && <label className={ui.tileField}><span>{tokenName}</span>
      <select aria-label={tokenName} value="" onChange={event => { if (event.target.value) change(`${draft}${draft && !draft.endsWith(' ') ? ' ' : ''}{${event.target.value}}`); }}>
        <option value="">Choose A Value</option>
        {CLOCK_TEXT_TOKENS.map(token => <option key={token.id} value={token.id}>{token.label}</option>)}
      </select>
    </label>}
  </>;
}

// Picks one of the room's display images, or adds one through the same slide library the TV slides use.
function CustomImageField({ value, slides, venueId, onPick, onSlides, label = 'Image', empty = 'No Image', uploadLabel = 'Upload Clock Image' }) {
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
          body: JSON.stringify({ venue_id: venueId, revision: apiData(currentJson).revision, slides: next }) });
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
    <label className={ui.tileField}><span>{label}</span>
      <select aria-label={label} value={images.some(slide => slide.id === value) ? value : ''} onChange={event => onPick(event.target.value)}>
        <option value="">{empty}</option>
        {images.map(slide => <option key={slide.id} value={slide.id}>{slide.title || 'Image'}</option>)}
      </select>
    </label>
    <input ref={file} type="file" accept={IMAGE_TYPES} hidden aria-label={uploadLabel} onChange={upload} />
    <SatinButton size="sm" disabled={busy || !venueId} onClick={() => file.current?.click()}><ImagePlus size={16} aria-hidden="true" /> {busy ? 'Uploading' : 'Upload Image'}</SatinButton>
    {error && <span role="alert" className={ui.tileError}>{error}</span>}
  </>;
}

// Why a grid change was refused, in the room's words.
const REFUSED = { edge: 'That Is The Edge Of The Board', taken: 'That Space Is Taken', minimum: '{label} Is At Its Smallest Size', missing: 'Choose A Frame First' };
const itemLabel = id => CLOCK_GRID_SYSTEM_LABELS[id] || clockTile(id)?.label || id;
const STEPS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// Snap grid placement: pick a frame, then move or resize it by whole cells with the arrow keys
// (Shift resizes) or the buttons. A refused change says why and leaves the board as it was.
function GridEditor({ layout, onLayout, warnings }) {
  const [selected, setSelected] = useState('timer');
  const [note, setNote] = useState('');
  const cells = layout.grid.cells;
  const ids = clockGridIds(layout).filter(id => cells[id]);
  const current = ids.includes(selected) ? selected : 'timer';
  const label = itemLabel(current);
  const change = (id, kind, a, b) => {
    const result = kind === 'move' ? moveClockGridItem(layout, id, a, b) : resizeClockGridItem(layout, id, a, b);
    if (result.ok) { setNote(''); onLayout(result.layout); } else setNote(REFUSED[result.reason].replace('{label}', itemLabel(id)));
  };
  const onKey = (id, event) => {
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    setSelected(id);
    change(id, event.shiftKey ? 'size' : 'move', step[0], step[1]);
  };
  const key = (name, text, icon, kind, a, b) => <SatinButton size="sm" aria-label={`${name} ${label}${text}`} onClick={() => change(current, kind, a, b)}>{icon}</SatinButton>;
  return <SatinPanel as="section" depth="inset" aria-label="Snap Grid" className={ui.zone} data-tour="cs-grid">
    <h3 className={ui.zoneHead}>Snap Grid<span>{`${CLOCK_GRID_COLS} By ${CLOCK_GRID_ROWS}`}</span></h3>
    <div className={ui.gridCanvas} role="group" aria-label="Grid Placement"
      style={{ gridTemplateColumns: `repeat(${CLOCK_GRID_COLS}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${CLOCK_GRID_ROWS}, minmax(0, 1fr))` }}>
      {ids.map(id => {
        const [x, y, w, h] = cells[id];
        return <SatinButton key={id} variant="card" size="sm" pressed={id === current} className={ui.gridItem}
          data-grid-item={id} data-grid-cell={`${x},${y},${w},${h}`} data-readability-flag={warnings[id] ? 'small' : undefined}
          aria-label={`${itemLabel(id)}, Column ${x + 1}, Row ${y + 1}, ${w} By ${h}${warnings[id] ? ', Hard To Read' : ''}`}
          style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }}
          onClick={() => setSelected(id)} onKeyDown={event => onKey(id, event)}>
          {warnings[id] && <ClockStateIcon cue="hard_to_read" className={ui.cue} />}{itemLabel(id)}</SatinButton>;
      })}
    </div>
    <div className={ui.gridControls} role="group" aria-label={`Place ${label}`}>
      <strong>{label}</strong>
      {key('Move', ' Left', <ArrowLeft size={16} />, 'move', -1, 0)}
      {key('Move', ' Right', <ArrowRight size={16} />, 'move', 1, 0)}
      {key('Move', ' Up', <ArrowUp size={16} />, 'move', 0, -1)}
      {key('Move', ' Down', <ArrowDown size={16} />, 'move', 0, 1)}
      {key('Narrower', '', <><Minus size={14} /> W</>, 'size', -1, 0)}
      {key('Wider', '', <><Plus size={14} /> W</>, 'size', 1, 0)}
      {key('Shorter', '', <><Minus size={14} /> H</>, 'size', 0, -1)}
      {key('Taller', '', <><Plus size={14} /> H</>, 'size', 0, 1)}
    </div>
    <p role="status" className={ui.gridNote}>{note}</p>
  </SatinPanel>;
}

// A placed tile's own label, size and frame.
function TileStyleFields({ tile, options, onOptions }) {
  const label = tile.label;
  return <>
    <CustomTextField label="Label" max={CLOCK_LABEL_MAX} placeholder={label} tokens={false} value={options.label} onCommit={text => onOptions({ label: text }, true)} />
    <CustomTextField label="Spanish Label" max={CLOCK_LABEL_MAX} placeholder={options.label || label} tokens={false}
      value={options.labelEs} onCommit={text => onOptions({ labelEs: text }, true)} />
    <label className={ui.tileField}><span>Size</span>
      <select aria-label={`${label} Size`} value={options.size || 'standard'} onChange={event => onOptions({ size: event.target.value === 'standard' ? '' : event.target.value })}>
        {CLOCK_TILE_SIZES.map(size => <option key={size.id} value={size.id}>{size.label}</option>)}
      </select>
    </label>
    <label className={ui.tileField}><span>Frame</span>
      <select aria-label={`${label} Frame`} value={options.finish || 'steel'} onChange={event => onOptions({ finish: event.target.value === 'steel' ? '' : event.target.value })}>
        {CLOCK_TILE_FINISHES.map(finish => <option key={finish.id} value={finish.id}>{finish.label}</option>)}
      </select>
    </label>
    <label className={ui.tileCheck}>
      <input type="checkbox" aria-label={`Hide ${label} Label`} checked={options.hideLabel === true} onChange={event => onOptions({ hideLabel: event.target.checked || '' })} />
      <span>Hide Label</span>
    </label>
  </>;
}

const savedWhen = at => (at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Before Version History');

/**
 * Background and room logo for the clock (the Brand tab). The background comes
 * from the room's display image library, or one uploaded through it, with a dim
 * so the frames and words stay readable.
 */
export function ClockLookFields({ displayOptions, onChange, venueId = null, slides = null, onSlides = () => {} }) {
  const layout = effectiveClockLayout(displayOptions);
  const look = clockLook(layout);
  const set = patch => onChange(applyClockLayout(displayOptions, setClockLook(layout, patch)));
  return <section aria-label="Clock Look" className={ui.elements} data-tour="cs-look">
    <SatinPanel as="section" depth="inset" aria-label="Clock Background" className={ui.zone}>
      <h3 className={ui.zoneHead}>Background</h3>
      <div className={ui.tileSettings}>
        <CustomImageField value={look.background} slides={slides} venueId={venueId} onSlides={onSlides} label="Background Image" empty="No Background"
          uploadLabel="Upload Background Image" onPick={background => set({ background, dim: background ? look.dim || CLOCK_BACKDROP_DIM_DEFAULT : '' })} />
        <label className={ui.tileField}><span>Dim</span>
          <select aria-label="Background Dim" disabled={!look.background} value={look.dim || CLOCK_BACKDROP_DIM_DEFAULT} onChange={event => set({ dim: Number(event.target.value) })}>
            {CLOCK_BACKDROP_DIMS.map(dim => <option key={dim.id} value={dim.id}>{dim.label}</option>)}
          </select>
        </label>
      </div>
    </SatinPanel>
    <SatinPanel as="section" depth="inset" aria-label="Clock Room Logo" className={ui.zone}>
      <h3 className={ui.zoneHead}>Room Logo</h3>
      <div role="group" aria-label="Room Logo Position" className={ui.chipRow}>
        {CLOCK_LOGO_POSITIONS.map(item => <SatinChip key={item.id} selected={(look.logo || 'left') === item.id}
          onClick={() => set({ logo: item.id === 'left' ? '' : item.id })}>{item.label}</SatinChip>)}
      </div>
    </SatinPanel>
  </section>;
}

// Builds what the tournament clock shows. Every change is written back through
// applyClockLayout, so the preview, the saved preset and the TV read one layout.
// `onChange(next, { typing })`: typing changes are merged into one undo step.
export default function ClockElementsBuilder({ displayOptions, onChange, venueId = null, slides = null, onSlides = () => {},
  warnings = {}, undo = null, onRestore = null, theme = null }) {
  const [adding, setAdding] = useState(null);
  const [note, setNote] = useState('');
  const layout = effectiveClockLayout(displayOptions);
  const grid = isClockGridLayout(layout);
  const look = clockLook(layout);
  const history = cleanClockLayoutHistory(displayOptions?.layout_history);
  const placed = new Set(CLOCK_ZONES.flatMap(zone => layout.zones[zone.id]));
  const save = (next, meta) => onChange(applyClockLayout(displayOptions, next), meta);
  const commit = (zoneId, ids) => save({ ...layout, zones: { ...layout.zones, [zoneId]: ids } });
  const setOptions = (id, patch, typing = false) => save(setClockTileOptions(layout, id, patch), { typing });
  const add = (zoneId, id) => {
    if (!grid) return commit(zoneId, [...layout.zones[zoneId], id]);
    const next = placeClockGridTile(layout, zoneId, id);
    if (!next) return setNote('No Free Space On The Grid');
    setNote('');
    return save(next);
  };
  const move = (zoneId, index, step) => {
    const ids = [...layout.zones[zoneId]];
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    commit(zoneId, ids);
  };
  const flagged = Object.keys(warnings).filter(id => placed.has(id));
  const hardToRead = `Hard To Read From ${look.distance || CLOCK_CHECK_DISTANCES[0]} Ft On A ${look.screen || CLOCK_CHECK_SCREENS[0]} In TV`;
  return <section aria-label="Clock Elements" className={ui.elements} data-tour="cs-elements">
    <div className={ui.builderBar} role="group" aria-label="Edit History">
      <SatinButton size="sm" aria-label="Undo" disabled={!undo?.canUndo} onClick={() => undo?.onUndo()}><Undo2 size={16} /> Undo</SatinButton>
      <SatinButton size="sm" aria-label="Redo" disabled={!undo?.canRedo} onClick={() => undo?.onRedo()}><Redo2 size={16} /> Redo</SatinButton>
    </div>
    <div role="group" aria-label="Layout Mode" className={`${ui.segment} ${ui.layoutMode}`} data-tour="cs-layout-mode">
      <SatinButton pressed={!grid} onClick={() => grid && save(clockLayoutWithoutGrid(layout))}><Rows3 size={16} /> Four Zones</SatinButton>
      <SatinButton pressed={grid} onClick={() => !grid && save(convertClockLayoutToGrid(layout))}><LayoutGrid size={16} /> Snap Grid</SatinButton>
    </div>
    <ClockBuildForMe displayOptions={displayOptions} theme={theme || {}} onUse={next => { setAdding(null); setNote(''); save(next); }} />
    {grid && <GridEditor layout={layout} onLayout={save} warnings={warnings} />}
    {note && <p role="status" className={ui.gridNote}>{note}</p>}
    <SatinPanel as="section" depth="inset" aria-label="Readability Check" className={ui.zone} data-tour="cs-readability">
      <h3 className={ui.zoneHead}>Readability Check<span data-readability-count={flagged.length} className={ui.headIcon}>
        {flagged.length ? <><ClockStateIcon cue="hard_to_read" className={ui.cue} />{`${flagged.length} Hard To Read`}</> : 'All Readable'}</span></h3>
      <div className={ui.tileSettings}>
        <label className={ui.tileField}><span>TV Size</span>
          <select aria-label="Check TV Size" value={look.screen || CLOCK_CHECK_SCREENS[0]} onChange={event => save(setClockLook(layout, { screen: Number(event.target.value) === CLOCK_CHECK_SCREENS[0] ? '' : Number(event.target.value) }))}>
            {[...CLOCK_CHECK_SCREENS].sort((a, b) => a - b).map(size => <option key={size} value={size}>{`${size} In TV`}</option>)}
          </select>
        </label>
        <label className={ui.tileField}><span>Viewing Distance</span>
          <select aria-label="Check Viewing Distance" value={look.distance || CLOCK_CHECK_DISTANCES[0]} onChange={event => save(setClockLook(layout, { distance: Number(event.target.value) === CLOCK_CHECK_DISTANCES[0] ? '' : Number(event.target.value) }))}>
            {CLOCK_CHECK_DISTANCES.map(feet => <option key={feet} value={feet}>{`${feet} Ft`}</option>)}
          </select>
        </label>
      </div>
    </SatinPanel>
    <ClockAccessibilityFields layout={layout} look={look} onLayout={save} />
    {CLOCK_ZONES.map(zone => {
      const ids = layout.zones[zone.id];
      const available = CLOCK_TILES.filter(tile => tile.zones.includes(zone.id) && !placed.has(tile.id));
      const full = ids.length >= zone.max;
      const open = adding === zone.id && !full && available.length > 0;
      return <SatinPanel as="section" depth="inset" key={zone.id} aria-label={zone.label} className={ui.zone}>
        <h3 className={ui.zoneHead}>{zone.label}<span>{ids.length} Of {zone.max}</span></h3>
        {ids.length > 0 && <ul className={ui.tiles}>
          {ids.map((id, index) => {
            const tile = clockTile(id), label = tile.label, options = clockTileOptions(layout, id), warning = warnings[id];
            return <SatinPanel as="li" depth="row" key={id} className={ui.tile} data-tour={index === 0 && zone.id === 'left' ? 'cs-tile-style' : undefined}>
              <span>{label}{options.when && showWhenCue(options.when) && <em className={ui.ruleCue} data-rule-cue={options.when}>
                <ClockStateIcon cue={showWhenCue(options.when)} className={ui.cue} />{CLOCK_STATE_CUES[showWhenCue(options.when)].label}</em>}</span>
              {!grid && <SatinButton size="sm" aria-label={`Move ${label} Up`} disabled={index === 0} onClick={() => move(zone.id, index, -1)}><ArrowUp size={16} /></SatinButton>}
              {!grid && <SatinButton size="sm" aria-label={`Move ${label} Down`} disabled={index === ids.length - 1} onClick={() => move(zone.id, index, 1)}><ArrowDown size={16} /></SatinButton>}
              <SatinButton size="sm" variant="danger" aria-label={`Remove ${label}`} onClick={() => commit(zone.id, ids.filter(item => item !== id))}><X size={16} /></SatinButton>
              {warning && <p className={ui.tileWarning} role="alert" data-readability-warning={id} data-tv-px={warning.tvPx} data-need-px={warning.needPx}>
                <ClockStateIcon cue="hard_to_read" className={ui.cue} />{hardToRead}</p>}
              <div className={ui.tileSettings} role="group" aria-label={`${label} Settings`}>
                <label className={ui.tileField}><span>Show When</span>
                  <select aria-label={`Show ${label} When`} value={options.when || 'always'} onChange={event => setOptions(id, { when: event.target.value })}>
                    {CLOCK_SHOW_WHEN.map(rule => <option key={rule.id} value={rule.id}>{rule.label}</option>)}
                  </select>
                </label>
                {tile.options.includes('text') && <CustomTextField value={options.text} onCommit={text => setOptions(id, { text }, true)} />}
                {tile.options.includes('text') && <CustomTextField label="Spanish Text" tokenName="Add Live Value To Spanish Text" placeholder={options.text || 'Spanish Version'}
                  value={options.textEs} onCommit={textEs => setOptions(id, { textEs }, true)} />}
                {tile.options.includes('image') && <CustomImageField value={options.image} slides={slides} venueId={venueId}
                  onPick={image => setOptions(id, { image })} onSlides={onSlides} />}
                {zone.id !== 'center' && <TileStyleFields tile={tile} options={options} onOptions={(patch, typing) => setOptions(id, patch, typing)} />}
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
              {choices.some(tile => tile.id === 'mystery_bounties') && <p className={ui.gridNote}>Add Mystery Bounties For A Separate Scrolling List</p>}
              <div>{choices.map(tile => <SatinChip key={tile.id} onClick={() => add(zone.id, tile.id)}>{tile.label}</SatinChip>)}</div>
            </div>;
          })}
        </div>}
      </SatinPanel>;
    })}
    {history.length > 0 && <SatinPanel as="section" depth="inset" aria-label="Saved Versions" className={ui.zone} data-tour="cs-versions">
      <h3 className={ui.zoneHead}>Saved Versions<span>{`${history.length} Of 10`}</span></h3>
      <ul className={ui.tiles}>
        {history.map((entry, index) => <SatinPanel as="li" depth="row" key={`${entry.at}-${index}`} className={ui.tile}>
          <span><History size={14} aria-hidden="true" /> {[savedWhen(entry.at), index === 0 ? 'Latest' : '', entry.layout ? '' : 'Default Board',
            entry.screens ? `${entry.screens.list.length} Screens` : ''].filter(Boolean).join(' · ')}</span>
          <SatinButton size="sm" aria-label={`Restore Version ${index + 1}`} onClick={() => (onRestore ? onRestore(entry) : onChange(restoreClockLayoutVersion(displayOptions, entry)))}>Restore</SatinButton>
        </SatinPanel>)}
      </ul>
    </SatinPanel>}
    <SatinButton disabled={!grid && !layout.look && !layout.options && CLOCK_ZONES.every(zone => layout.zones[zone.id].join() === factoryClockLayout().zones[zone.id].join())}
      onClick={() => { setAdding(null); setNote(''); onChange(applyClockLayout(displayOptions, factoryClockLayout())); }}>
      <RotateCcw size={16} /> Reset To Default Layout
    </SatinButton>
  </section>;
}
