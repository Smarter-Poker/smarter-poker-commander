import { useState } from 'react';
import { SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { asArray, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';
import { tournamentStartLabel, venueLocalStart } from '../../../lib/commander/tournamentSchedule';

export default function TournamentScheduleDialog({ event, zone, onDone, onClose }) {
  const [start, setStart] = useState(() => venueLocalStart(event.scheduled_start, zone));
  const [scope, setScope] = useState('one');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/tournaments/${event.id}/schedule`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: preview ? 'apply' : 'preview', scope, zone, local_start: start, venue_id: event.venue_id, expected: preview }),
      });
      const json = await readJson(response);
      const changes = asArray(json?.data);
      if (apiFailed(response, json) || !changes.length || !changes.every(row => row && typeof row.id === 'string' && typeof row.name === 'string' && Number.isFinite(Date.parse(row.before)) && Number.isFinite(Date.parse(row.after)))) throw Error(apiError(json, 'Could Not Load The Schedule'));
      if (preview) onDone(changes.length, changes);
      else setPreview(changes);
    } catch (ex) { setError(ex.message); setPreview(null); }
    finally { setBusy(false); }
  }
  const label = value => `${venueLocalStart(value, zone).slice(0, 10)} · ${tournamentStartLabel(value, zone)}`;
  return (
    <SatinDialog
      id="tournaments-schedule-dialog"
      open
      onDismiss={() => { if (!busy) onClose?.(); }}
      disableEscape={busy}
      labelledBy="schedule-heading"
      className="!items-center !p-4"
      sheetClassName="w-[min(94vw,36rem)] !max-w-[36rem] !max-h-[85vh] !p-5"
    >
      <form onSubmit={submit} className="grid gap-4">
        <h2 id="schedule-heading" className="text-lg font-bold">Edit Schedule</h2>
        <p>{event.name}</p>
        <label className="grid gap-1">New Start ({zone})
          <input type="datetime-local" required disabled={busy} value={start} onChange={e => { setStart(e.target.value); setPreview(null); }}
            className="rounded border border-slate-600 bg-slate-900 p-2" />
        </label>
        <label className="grid gap-1">Apply To
          <select disabled={busy} value={scope} onChange={e => { setScope(e.target.value); setPreview(null); }}
            className="rounded border border-slate-600 bg-slate-900 p-2">
            <option value="one">This Event</option><option value="future">This And Future Events In This Series</option>
          </select>
        </label>
        {preview && <section aria-live="polite"><h3 className="font-bold">{preview.length} {preview.length === 1 ? 'event' : 'events'} Will Move</h3>
          <ul className="grid gap-2">{preview.map(row => <li key={row.id}><strong>{row.name}</strong>
            <div>From {label(row.before)}</div><div>To {label(row.after)}</div></li>)}</ul>
          <p className="mt-2">Registrations Stay With Each Event.</p></section>}
        {error && <p role="alert">{error}</p>}
        <div className="flex gap-3"><button type="button" disabled={busy} onClick={onClose} className="rounded border border-slate-600 px-3 py-2">Cancel</button>
          <button disabled={busy || !start} className="rounded bg-[#0C55C0] px-3 py-2 text-white font-semibold">{busy ? 'Working…' : preview ? 'Apply Changes' : 'Preview Changes'}</button></div>
      </form>
    </SatinDialog>
  );
}
