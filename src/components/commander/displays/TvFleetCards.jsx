import { SatinPanel, SatinButton } from '../shared/Satin';
import { modeLabel } from './TvDeviceControls';
import { DISPLAY_MODE_OPTIONS } from '../../../lib/commander/displayHubOptions';
import { canSwapTv, fleetStatus } from '../../../lib/commander/tvFleetStatus';
import { MAX_PROOF_THUMBNAIL_CHARS } from '../../../lib/commander/tvLiveProof';
import { TV_AMBIENT_MODES } from '../../../lib/commander/tvAmbientTheme';

const field = 'block w-full min-w-0 max-w-full text-sm p-2 min-h-[44px] rounded-lg bg-[#0A1829] text-white';
export default function TvFleetCards({ devices, tournaments, active, timeZone, unavailable, busy,
  manager, editable, formatSeen, focus, identify, diagnose, capture, update, swap, tables }) {
  return (
    <ul aria-label="Paired TVs" className="grid gap-3 mb-3 lg:grid-cols-2 2xl:grid-cols-3 items-start">
      {devices.map(dev => {
        const name = dev.device_name || dev.device_id;
        const cfg = dev.config || {};
        const { expected, reported, current, state, warning } = fleetStatus(dev, unavailable, timeZone);
        const event = tournaments.find(t => t.id === dev.clock_tournament_id);
        const assigned = dev.assigned_event?.name || event?.name;
        const liveEvent = dev.reported_event?.name || tournaments.find(t => t.id === dev.reported_tournament_id)?.name;
        const proof = cfg.last_proof;
        const photo = proof?.thumbnail_data_url;
        const locked = dev.assignment_locked;
        const disabled = busy || unavailable || !editable;
        const peers = devices.filter(other => other.id !== dev.id && canSwapTv(other));
        const location = tables.find(t => t.id === cfg.floor_table_id);
        return (
          <SatinPanel as="li" key={dev.device_id} className="min-w-0 p-3 space-y-2 text-sm break-words" data-testid={`fleet-${dev.device_id}`}>
            <SatinButton variant="card" onClick={() => focus(dev.device_id)} className="flex w-full justify-between gap-2 p-2 text-left">
              <span className="min-w-0">
                <strong className="block text-base">{name}</strong>
                <span className="text-xs text-[#BDD0E2]">
                  {[cfg.telemetry?.is_fire_tv && 'Fire TV', cfg.wall_zone, location && `Table ${location.table_number || location.number}`, cfg.location_note].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="text-right text-xs shrink-0">
                <strong className={state === 'Online' ? 'text-[#BDD0E2]' : 'text-[#FFAAAA]'}>{state}</strong>
                <span className="block">{formatSeen(dev.last_heartbeat) || 'Never Seen'}</span>
              </span>
            </SatinButton>
            <p>Assigned · {modeLabel(dev.display_mode)}{dev.display_mode === 'clock' && assigned && ` · ${assigned}`}{locked && ' · Locked'}</p>
            {expected.schedule_slot && <p>{expected.schedule_held ? 'Schedule On Hold' : modeLabel(expected.display_mode)} · {expected.schedule_slot}</p>}
            <p className="text-[#BDD0E2]">{current ? 'Reported' : 'Last Report'} · {reported ? modeLabel(reported) : 'No Screen Reported'}{['clock','live_clock'].includes(reported) && liveEvent && ` · ${liveEvent}`}{formatSeen(dev.reported_at) && ` · ${formatSeen(dev.reported_at)}`}</p>
            {warning && <p className="text-[#FFAAAA]">{warning}</p>}
            {dev.display_mode === 'clock' && ['completed','cancelled'].includes(dev.assigned_event?.status || event?.status) && <p className="text-[#FFAAAA]">Event Ended. Choose Another Event Or Auto-Follow.</p>}
            {proof && <figure className="text-xs text-[#BDD0E2]">
              {typeof photo === 'string' && photo.length <= MAX_PROOF_THUMBNAIL_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)
                && <img loading="lazy" alt={`Saved Capture From ${name}`} className="w-full max-h-40 object-contain" src={photo} />}
              <figcaption>Saved Capture · {proof.title || proof.screen} · {formatSeen(proof.captured_at) || 'Time Unknown'}</figcaption>
            </figure>}
            {editable && <select aria-label={`Change Screen For ${name}`} value="" className={field} disabled={disabled || locked}
              onChange={e => {
                const value = e.target.value;
                if (!value) return;
                const pin = value.startsWith('clock:');
                update(dev.device_id, { display_mode: pin ? 'clock' : value, clock_tournament_id: pin ? value.slice(6) : null });
              }}>
              <option value="" disabled>{locked ? 'Screen Locked' : 'Change Screen'}</option>
              {DISPLAY_MODE_OPTIONS.filter(m => m.value !== 'clock').map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              {active.map(t => <option key={t.id} value={`clock:${t.id}`}>Clock · {t.name}</option>)}
            </select>}
            <div className="flex flex-wrap gap-2">
              {dev.is_online && editable && <>
                <SatinButton size="sm" disabled={disabled} onClick={() => identify(dev)}>Identify</SatinButton>
                <SatinButton size="sm" disabled={disabled} onClick={() => capture(dev)}>Capture Screen</SatinButton>
              </>}
              <SatinButton size="sm" onClick={() => diagnose(dev.device_id)}>{dev.is_online || unavailable ? 'Diagnostics' : 'Reconnect Help'}</SatinButton>
              <SatinButton size="sm" onClick={() => focus(dev.device_id)}>Settings</SatinButton>
            </div>
            {editable && <details className="space-y-2">
              <summary className="cursor-pointer py-2 font-semibold">Screen Options</summary>
              <label className="block">Brightness
                <select className={field} value={cfg.ambient_mode || 'auto'} disabled={disabled}
                  onChange={e => update(dev.device_id, { ambient_mode: e.target.value })}>
                  {TV_AMBIENT_MODES.map(v => <option key={v} value={v}>{modeLabel(v)}</option>)}
                </select>
              </label>
              {tables.length > 0 && <label className="block">Nearest Table
                <select className={field} value={location?.id || ''} disabled={disabled}
                  onChange={e => update(dev.device_id, { floor_table_id: e.target.value || null })}>
                  <option value="">No Table</option>
                  {tables.map(t => <option key={t.id} value={t.id}>Table {t.table_number || t.number}</option>)}
                </select>
              </label>}
              {manager && <SatinButton disabled={disabled} onClick={() => update(dev.device_id, { assignment_locked: !locked })}>{locked ? 'Unlock Screen' : 'Lock Screen'}</SatinButton>}
              {manager && devices.length > 1 && (canSwapTv(dev) && peers.length ? (
                <select aria-label={`Swap Screens With ${name}`} value="" className={field} disabled={disabled}
                  onChange={e => swap(dev, peers.find(p => p.id === e.target.value))}>
                  <option value="" disabled>Swap Screens With…</option>
                  {peers.map(p => <option key={p.id} value={p.id}>{p.device_name || p.device_id}</option>)}
                </select>
              ) : <p>Swaps Require Two Unlocked TVs Without Active Schedules Or Stream Overlays.</p>)}
            </details>}
          </SatinPanel>
        );
      })}
    </ul>
  );
}
