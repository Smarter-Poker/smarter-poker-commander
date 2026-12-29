import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { parsePayoutStructure, displayPlayLevelNumber } from '../../../lib/parseBlindStructure';
import { validateBlindStructure, structureErrors } from '../../../lib/commander/structureValidation';

function payoutSummary(event) {
  if (event.tournament_type === 'satellite') return Number(event.settings?.satellite?.seat_value) > 0 ? 'Satellite Seat Value Set' : 'Set Satellite Seat Value';
  const slots = parsePayoutStructure(event.payout_structure);
  if (!slots.length) return 'Standard Field-Size Payouts';
  const percentages = slots.map(slot => Number(slot?.percentage ?? slot?.pct ?? slot?.percent ?? 0));
  if (percentages.every(n => n > 0) && Math.abs(percentages.reduce((sum, n) => sum + n, 0) - 100) <= 0.5) {
    return slots.length + (slots.length === 1 ? ' Paid Place' : ' Paid Places');
  }
  if (slots.every(slot => Number(slot?.amount) > 0)) return 'Fixed Payout Amounts';
  return 'Review Payout Percentages';
}

export function readinessRows(event, tables, screens) {
  const settings = '/commander/tournaments/' + event.id + '/settings?tab=';
  const structure = validateBlindStructure(event.blind_structure);
  const levels = structure.summary.playing_levels;
  const cutoff = event.late_registration_levels;
  const cutoffNumber = Number(cutoff);
  const validCutoff = cutoff != null && cutoff !== '' && Number.isInteger(cutoffNumber) && cutoffNumber >= 0 && cutoffNumber <= levels;
  let cutoffLabel = 'Review Registration Cutoff';
  if (validCutoff) {
    cutoffLabel = cutoffNumber === 0 ? 'At The Start' : 'After Level ' + cutoffNumber;
    if (event.status === 'running') {
      const playingLevel = displayPlayLevelNumber(event.blind_structure, event.current_level);
      cutoffLabel += playingLevel > cutoffNumber ? ' · Closed' : ' · Open';
    }
  }
  const assigned = screens?.filter(s => ['tv', 'monitor', 'projector'].includes(s.device_type) && s.display_mode === 'clock' && s.clock_tournament_id === event.id);
  const seats = tables?.reduce((total, t) => total + Number(t.max_seats || 0), 0);
  const seating = tables == null ? 'Table Assignments Unavailable' : tables.length === 0 ? 'Assign Tables' : seats + ' Seats Across ' + tables.length + (tables.length === 1 ? ' Assigned Table' : ' Assigned Tables');
  const fields = [
    ['Registration Cutoff', cutoffLabel, settings + 'config'],
    ['Blind Structure', structure.valid && levels ? levels + (levels === 1 ? ' Playing Level' : ' Playing Levels') : structureErrors(structure)[0]?.message || 'Add Playing Levels', settings + 'structure'],
    ['Payouts', payoutSummary(event), settings + (event.tournament_type === 'satellite' ? 'config' : 'payouts')],
    ['Seating', seating, tables?.length ? '/commander/td/' + event.id + '/tables' : '/commander/td/' + event.id],
    ['Clock Screen', assigned == null ? 'Screen Assignments Unavailable' : assigned.length ? assigned.map(s => (s.device_name || s.device_id) + (s.is_online ? ' · Online' : ' · Offline')).join(', ') : 'Assign A Clock Screen', '/commander/displays?filter=clock'],
  ];
  return fields;
}

async function loadArray(url, key, signal) {
  try {
    const response = await commanderFetch(url, { signal });
    const json = await readJson(response);
    const rows = apiData(json)?.[key];
    return !apiFailed(response, json) && Array.isArray(rows) ? rows : null;
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return null;
  }
}

export default function TournamentReadiness({ event, onClose }) {
  const [resources, setResources] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const opts = controller.signal;
    Promise.all([
      loadArray('/api/commander/tournaments/' + event.id + '/tables', 'assigned_tables', opts),
      loadArray('/api/commander/displays?venue_id=' + encodeURIComponent(event.venue_id), 'displays', opts),
    ])
      .then(([tables, screens]) => { if (!opts.aborted) setResources({ tables, screens }); })
      .catch((err) => { if (err?.name === 'AbortError') return; });
    return () => controller.abort();
  }, [event.id, event.venue_id]);
  return (
    <SatinDialog
      id="tournaments-event-readiness"
      open
      onDismiss={onClose}
      labelledBy="readiness-title"
      className="!items-center !p-4"
      sheetClassName="w-[min(94vw,34rem)] !max-w-[34rem] !max-h-[85vh] !p-5"
    >
      <div className="flex items-center justify-between gap-4"><h2 id="readiness-title" className="text-lg font-bold">Event Readiness</h2>
        <button type="button" className="cmd-btn px-3 py-2" onClick={onClose}>Close</button></div>
      <p className="mt-2">{event.name}</p>
      <ul className="mt-4 divide-y divide-slate-700">{readinessRows(event, resources?.tables, resources?.screens).map(([name, value, href]) =>
        <li key={name}><Link href={href} className="block py-3"><span className="block text-sm text-slate-300">{name}</span>
          <span className="text-[#F2F7FF]">{!resources && ['Seating', 'Clock Screen'].includes(name) ? 'Checking…' : value}</span></Link></li>)}</ul>
    </SatinDialog>
  );
}
