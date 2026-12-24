import { useState } from 'react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { modeLabel } from './TvDeviceControls';
import { DISPLAY_MODE_OPTIONS } from '../../../lib/commander/displayHubOptions';
import { canSwapTv, fleetStatus } from '../../../lib/commander/tvFleetStatus';
import { MAX_PROOF_THUMBNAIL_CHARS } from '../../../lib/commander/tvLiveProof';
import { TV_AMBIENT_MODES } from '../../../lib/commander/tvAmbientTheme';

const field = 'block w-full min-w-0 max-w-full text-sm p-2 min-h-[44px] rounded-lg bg-[#0A1829] text-white';
// The existing floor layout is the single source for table coordinates.
// List unmapped devices without inventing a room position.
export function TvFloorPlan({ devices, tables, focus }) {
  if (!devices.length || !tables.length) return null;
  const placed = tables.filter(t => t.position_x != null && t.position_y != null
    && Number.isFinite(Number(t.position_x)) && Number.isFinite(Number(t.position_y)));
  const minX = Math.min(...placed.map(t => Number(t.position_x)));
  const minY = Math.min(...placed.map(t => Number(t.position_y)));
  const width = Math.max(...placed.map(t => Number(t.position_x))) - minX + 160;
  const height = Math.max(...placed.map(t => Number(t.position_y))) - minY + 110;
  return (
    <details className="mb-3 text-sm">
      <summary className="cursor-pointer py-2 px-3 font-semibold">TV Floor Map</summary>
      <p className="py-2">Choose The Nearest Table In Screen Options. Numbers Beside Each Table Match The TVs Below.</p>
      {placed.length > 0 && <svg role="img" aria-label="TV Locations By Table" className="w-full max-h-80"
        viewBox={`0 0 ${width} ${height}`}>
        {placed.map(table => {
          const indexes = devices.flatMap((d, i) => d.config?.floor_table_id === table.id ? [i + 1] : []);
          return <g key={table.id} transform={`translate(${Number(table.position_x) - minX + 80} ${Number(table.position_y) - minY + 54})`}>
            <rect x="-70" y="-44" width="140" height="88" rx="30" stroke="#BDD0E2" fill={indexes.length ? '#1054AE' : '#0A1829'} />
            <text textAnchor="middle" y="-2" fill="white" fontSize="19">Table {table.table_number || table.number}</text>
            {!!indexes.length && <text textAnchor="middle" y="23" fontSize="16" fill="white">TV {indexes.slice(0, 4).join(', ')}{indexes.length > 4 && '…'}</text>}
          </g>;
        })}
      </svg>}
      <div className="flex flex-wrap gap-2 py-2">
        {devices.map((d, i) => {
          const table = tables.find(t => t.id === d.config?.floor_table_id);
          return <SatinButton className="px-3" key={d.device_id} onClick={() => focus(d.device_id)}>
            {i + 1} · {d.device_name || d.device_id} · {table ? `Table ${table.table_number || table.number}` : 'No Table'}
          </SatinButton>;
        })}
      </div>
    </details>
  );
}

// An offline TV needs one of two things: its stick to open Commander TV (it then
// reconnects by itself), or, when the stick shows a code, that code typed here.
function ReconnectTv({ dev, name, disabled, reconnect }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const submit = async (e) => {
    e.preventDefault();
    if (clean.length !== 6 || busy) return;
    setBusy(true);
    try {
      if (await reconnect(dev, clean)) setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-[#445E77] p-3" data-testid={`reconnect-${dev.device_id}`}>
      <p className="font-semibold text-[#FFAAAA]">This TV Is Not Connected</p>
      <p className="text-[#BDD0E2]">Open Commander TV On Its Fire Stick. It Reconnects By Itself. If The TV Shows A Code, Enter It Here.</p>
      <div className="flex gap-2">
        <input aria-label={`Code Shown On ${name}`} value={clean} onChange={e => setCode(e.target.value)} disabled={disabled || busy}
          inputMode="text" autoComplete="off" autoCapitalize="characters" maxLength={6} placeholder="Code On TV"
          className={`${field} flex-1 font-mono tracking-widest uppercase`} />
        <SatinButton type="submit" variant="primary" size="md" className="px-4 text-sm shrink-0" disabled={disabled || busy || clean.length !== 6}>
          {busy ? 'Reconnecting...' : 'Reconnect'}
        </SatinButton>
      </div>
    </form>
  );
}

export default function TvFleetCards({ devices, tournaments, active, timeZone, unavailable, busy,
  manager, editable, formatSeen, focus, identify, diagnose, capture, update, swap, tables, reload, reconnect }) {
  return (
    <ul aria-label="Paired TVs" className="grid gap-3 mb-3 min-[740px]:grid-cols-2 2xl:grid-cols-3 items-start">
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
            {state === 'Offline' && editable && typeof reconnect === 'function'
              && <ReconnectTv dev={dev} name={name} disabled={busy || unavailable} reconnect={reconnect} />}
            <div className="grid grid-cols-2 gap-2 xl:flex xl:flex-wrap">
              {state === 'Online' && editable && <>
                {typeof reload === 'function' && <SatinButton size="md" className="px-3 text-sm" disabled={disabled} onClick={() => reload(dev)}>Reload Screen</SatinButton>}
                <SatinButton size="md" className="px-3 text-sm" disabled={disabled} onClick={() => identify(dev)}>Identify</SatinButton>
                <SatinButton size="md" className="px-3 text-sm" disabled={disabled} onClick={() => capture(dev)}>Capture Screen</SatinButton>
              </>}
              <SatinButton size="md" className="px-3 text-sm" onClick={() => diagnose(dev.device_id)}>Diagnostics</SatinButton>
              <SatinButton size="md" className="px-3 text-sm" onClick={() => focus(dev.device_id)}>Settings</SatinButton>
            </div>
            {editable && <details className="space-y-2">
              <summary className="cursor-pointer px-3 py-2 font-semibold">Screen Options</summary>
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
              {manager && <SatinButton className="px-3" disabled={disabled} onClick={() => update(dev.device_id, { assignment_locked: !locked })}>{locked ? 'Unlock Screen' : 'Lock Screen'}</SatinButton>}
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
