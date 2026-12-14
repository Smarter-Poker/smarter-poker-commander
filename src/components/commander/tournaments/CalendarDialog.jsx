import { useEffect, useRef, useState } from 'react';
import { X, CloudCheck, Share2, Download, Copy, List, Settings } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { TOURNAMENT_TEMPLATES } from './tournamentTemplates';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { parseVenueLocalStart } from '../../../lib/commander/tournamentSchedule';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { COVER_KEYS, clubSchedule, entryLabel, eventCover, published, shareCaption, shareLinks } from '../../../lib/commander/calendarEvents';
import styles from '../../../../styles/TournamentCalendar.module.css';

const titles = { options: 'Event Options', zone: 'Calendar Time Zone', player: 'Player View', tools: 'Calendar Tools', image: 'Change Image',
  day: 'Share Day', share: 'Share Event', add: 'Add Event', edit: 'Edit Event' };
const base = '/api/commander/tournaments';
const presets = TOURNAMENT_TEMPLATES.filter(p => ['daily-deepstack','nightly-turbo'].includes(p.id));

async function write(url, body, method = 'POST') {
  const json = await commanderFetchJSON(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!json?.success || !json.data) throw Error(json?.error?.message || 'Could Not Confirm The Update');
  return json.data;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error('Could Not Load The Image'));
    img.src = src;
  });
}

// Prepare the attachment before the button is pressed so the native share
// sheet still has a user gesture. JPEG works with more apps than WebP.
async function attachment(src) {
  const img = await loadImage(src);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .94));
  if (!blob) throw Error('Could Not Prepare Image');
  return new File([blob], 'tournament.jpg', { type: 'image/jpeg' });
}

export default function CalendarDialog({kind,event,day,events,club,venue,zone,url,close,done,advanced,print,csv,playerRows,agenda,clone,settings}) {
  const [pending,setPending] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [cover,setCover] = useState(event?.settings?.calendar_cover || null);
  const [upload,setUpload] = useState('');
  const [file,setFile] = useState(null);
  const [preset,setPreset] = useState(presets[0]);
  const [name,setName] = useState(event?.name || '');
  const [description,setDescription] = useState(event?.description || '');
  const locked = useRef(false);
  const request = useRef({});
  const adding = kind === 'add';
  const sharing = ['share','day'].includes(kind);
  const link = clubSchedule(club, published(event) ? event.id : null);
  const caption = shareCaption(events, club?.name || venue?.venue_name || 'Tournament Schedule', zone);
  const src = eventCover(event);
  const sample = upload || eventCover({ ...event, settings: {calendar_cover:cover} });
  useEffect(() => {
    if (kind !== 'share') return;
    let active = true;
    attachment(src).then(f => { if (active) setFile(f); }).catch(() => {
      if (active) setNotice('Use The Image Link To Save The Cover');
    });
    return () => { active = false; };
  },[kind, src]);

  async function run(fn) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try { await fn(); }
    catch(e) { if (e?.name !== 'AbortError') setError(e?.message || 'Please Try Again'); }
    finally { locked.current = false; setPending(false); }
  }

  async function save(form) {
    const data = new FormData(form);
    const payload = { name: name.trim(), description: description.trim() };
    if (!payload.name) throw Error('Enter A Tournament Name');
    if (adding) {
      const start = parseVenueLocalStart(data.get('start'),zone);
      if (!start || start.getTime() < Date.now()) throw Error('Choose A Future Time At The Venue');
      Object.assign(payload, {
        venue_id:venue.venue_id, tournament_type:preset.tournament_type, variant:preset.game_variant,
        scheduled_start:start.toISOString(), buyin_amount:Number(data.get('amount')), buyin_fee:Number(data.get('fee')),
        starting_chips:Number(data.get('stack')), late_registration_levels:Number(data.get('late')),
        blind_structure:preset.blind_structure, broadcast_to_smarter:data.has('visible'),
        settings:cover ? {calendar_cover:cover} : {}
      });
      const fingerprint = JSON.stringify(payload);
      if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, id:crypto.randomUUID() };
      payload.setup_request_id = request.current.id;
    }
    const result = await write(adding ? base : base + '/' + event.id, payload, adding ? 'POST' : 'PUT');
    if (!result.tournament?.id) throw Error('Could Not Confirm Tournament');
    done(adding ? 'Event Added' : 'Event Updated',adding ? result.tournament : null);
  }

  async function selectImage(input) {
    if (!input) return;
    if (!['image/jpeg','image/png','image/webp'].includes(input.type) || input.size > 20000000) throw Error('Choose A JPG, PNG Or WebP Up To 20 MB');
    const preview = URL.createObjectURL(input);
    try {
      const img = await loadImage(preview);
      const scale = Math.min(1,1500/img.naturalWidth,900/img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      setUpload(canvas.toDataURL('image/jpeg',.93));
      setCover(null);
    } finally { URL.revokeObjectURL(preview); }
  }

  async function post() {
    const data = await write(url,{action:'share',id:event?.id || null,day,pageId:club.id,caption});
    if (!data.postId) throw Error('Club Post Was Not Confirmed');
    done('Posted To ' + club.name);
  }
  async function copy(text) {
    if (!navigator.clipboard?.writeText) throw Error('Select And Copy The Text Above');
    await navigator.clipboard.writeText(text);
    setNotice('Copied');
  }
  const art = <div className={styles.art}>{COVER_KEYS.map(key =>
    <SatinButton variant="card" key={key} disabled={pending} pressed={key === cover} aria-label={key} onClick={() => {setCover(key);setUpload('');}}>
      <img alt="" src={eventCover({settings:{calendar_cover:key}})} />
    </SatinButton>)}</div>;
  return <SatinDialog id="calendar-dialog" labelledBy="calendar-title" disableEscape={pending}
      onDismiss={() => { if (!pending) close(); }} sheetClassName={styles.dialog}>
    <div className={styles.dialogHead}><h2 id="calendar-title">{titles[kind]}</h2>
      <SatinButton aria-label="Close" disabled={pending} onClick={close}><X /></SatinButton></div>
    {kind === 'zone' && <>
      <strong>{zone}</strong>
      <p>Venue Time Applies To All Dates And Shared Schedules. Manage Hours &amp; Business Day In Settings.</p>
      {event && <p>{event.name} Starts At {new Date(event.scheduled_start).toLocaleString('en-US', {
        month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'
      })} On This Device.</p>}
    </>}
    {kind === 'options' && <>
      <strong>{event.name}</strong>
      <SatinButton onClick={clone}><Copy />Clone</SatinButton>
      <SatinButton onClick={settings}><Settings />Settings</SatinButton>
    </>}
    {kind === 'tools' && <>
      <SatinButton onClick={agenda}><List />Agenda</SatinButton>
      <SatinButton onClick={() => {close();csv();}}>Export Month To CSV</SatinButton>
      <SatinButton onClick={() => {close();print(false);}}>Print Month</SatinButton>
      <SatinButton onClick={advanced}>Advanced Tournament Setup</SatinButton>
    </>}
    {kind === 'player' && <>
      <strong>{formatDateKey(day,{weekday:'long',month:'long',day:'numeric'})}</strong>
      {playerRows.map(t => <div key={t.id} className={styles.preview}><img alt="" src={eventCover(t)} /><div>
        <b>{t.name}</b><br />{new Date(t.scheduled_start).toLocaleTimeString('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit',timeZoneName:'short'})} · {entryLabel(t)}
      </div></div>)}
      {!playerRows.length && <p>No Public Events On This Date</p>}
      {link ? <a href={link} target="_blank" rel="noopener noreferrer">Open Club Schedule On Smarter.Poker</a> : <p>Preview Only. No Verified Club Page.</p>}
    </>}
    {kind === 'image' && <>
      <img className={styles.cover} alt="Cover Preview" src={sample} />
      {art}
      <label>Upload A Cover<input type="file" accept="image/png,image/jpeg,image/webp" disabled={pending}
        onChange={e => { const input = e.target.files?.[0]; e.target.value = ''; run(() => selectImage(input)); }} /></label>
      <SatinButton disabled={pending} onClick={() => {setUpload('');setCover(null);}}>Restore Default Image</SatinButton>
      <SatinButton variant="primary" disabled={pending} onClick={() => run(async () => {
        if (!upload && cover && !COVER_KEYS.includes(cover)) return close();
        const data = await write(url,{action:'cover',id:event.id,version:event.updated_at,cover,upload});
        if (data.id !== event.id) throw Error('Could Not Confirm Cover');
        done('Image Updated');
      })}>Save Image</SatinButton>
    </>}
    {(adding || kind === 'edit') && <form onSubmit={e => { e.preventDefault();const form = e.currentTarget;run(() => save(form)); }}>
      <label>Event Name<input required maxLength={140} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Description<textarea maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} /></label>
      {adding && <>
        <label>Start Date And Time ({zone})<input name="start" required type="datetime-local" defaultValue={day + 'T19:00'} /></label>
        <label>Blind Structure<select value={preset.id} onChange={e => setPreset(presets.find(p => p.id === e.target.value))}>
          {presets.map(p => <option key={p.id} value={p.id}>{p.name} · {p.game_label}</option>)}</select></label>
        <div className={styles.fields} key={preset.id}>
          <label>Buy-In ($)<input name="amount" type="number" required min="0" step="0.01" defaultValue={preset.buyin_amount} /></label>
          <label>Fee ($)<input name="fee" type="number" required min="0" step="0.01" defaultValue={preset.buyin_fee} /></label>
          <label>Starting Chips<input name="stack" type="number" required min="1" defaultValue={preset.starting_chips} /></label>
          <label>Late Reg Levels<input name="late" type="number" required min="0" max={preset.blind_structure.filter(l => !l.is_break).length} defaultValue={preset.late_registration_levels} /></label>
        </div>
        {art}
        <label><input type="checkbox" name="visible" disabled={!club} defaultChecked={!!club} /> Show On Club Page{!club && ' (Page Link Required)'}</label>
      </>}
      <SatinButton type="submit" variant="primary" disabled={pending}>{adding ? 'Create Event' : 'Save Changes'}</SatinButton>
      {adding && <SatinButton disabled={pending} onClick={advanced}>Use Advanced Setup Instead</SatinButton>}
    </form>}
    {sharing && <>
      {event && <img className={styles.cover} src={src} alt="Tournament Cover" />}
      <textarea aria-label="Share Preview" readOnly rows={Math.min(9,events.length+3)} value={caption + (link ? '\n' + link : '')} />
      {link ? <>
        <SatinButton variant="primary" disabled={pending} onClick={() => run(post)}><CloudCheck />Post To {club.name}</SatinButton>
        <p>Sharing Again Updates The Club Post. The Club Schedule Always Shows Current Event Details.</p>
        <div className={styles.fields}>{shareLinks(link,caption).map(([label,href]) =>
          <a href={href} target="_blank" rel="noopener noreferrer" key={label}>{label}</a>)}</div>
      </> : <p>Link A Public Club Page To Share A Schedule Link.</p>}
      <div className={styles.fields}>
        {link && <SatinButton onClick={() => run(() => copy(link))}><Copy />Copy Link</SatinButton>}
        <SatinButton onClick={() => run(() => copy(caption + (link ? '\n' + link : '')))}><Copy />Copy Caption</SatinButton>
        {event && (file ? <SatinButton onClick={() => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(file); a.download = file.name; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href),30000);
        }}><Download />Save Image</SatinButton> : <a href={src} target="_blank" rel="noopener noreferrer">Open Image</a>)}
        {typeof navigator !== 'undefined' && navigator.share && <SatinButton onClick={() => run(() => navigator.share({
          text:caption, ...(link && {url:link}), ...(file && navigator.canShare?.({files:[file]}) && {files:[file]})
        }))}><Share2 />More Apps</SatinButton>}
      </div>
      {event && <p>For Instagram And Other Apps, Share From Your Device Or Save The Image And Copy The Caption.</p>}
    </>}
    {pending && <div role="status">Working…</div>}
    {notice && <div role="status">{notice}</div>}
    {error && <div role="alert">{error}</div>}
  </SatinDialog>;
}
