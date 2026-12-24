/**
 * TV Displays, the everyday view (2026-12-22): the room's live TVs, a channel
 * picker and Add A TV. Everything else lives behind Settings.
 */
import { useEffect, useRef, useState } from 'react';
import {
  Tv, Plus, Settings, Users, Clock, Spade, Megaphone, Trophy, LayoutGrid, Gift, Volume2, Repeat, Check, Loader2, ArrowLeft, Lock, ListChecks,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { modeLabel } from './TvDeviceControls';
import { fleetStatus } from '../../../lib/commander/tvFleetStatus';

/** The channels a room TV can show, in the order staff reach for them. */
export const TV_CHANNELS = [
  { mode: 'waitlist', label: 'Waiting List', Icon: Users },
  { mode: 'live_clock', label: 'Tournament Clock', Icon: Clock },
  { mode: 'high_hand', label: 'High Hand', Icon: Spade },
  { mode: 'promotions', label: 'Promotions', Icon: Gift },
  { mode: 'leaderboard', label: 'Leaderboard', Icon: Trophy },
  { mode: 'tables', label: 'Live Tables', Icon: LayoutGrid },
  { mode: 'freerolls', label: 'Free Rolls', Icon: Megaphone },
  { mode: 'announcements', label: 'Announcements', Icon: Volume2 },
  { mode: 'rotation', label: 'Rotate All', Icon: Repeat },
];

export function channelName(mode) {
  const key = mode === 'clock' ? 'live_clock' : mode;
  return TV_CHANNELS.find((c) => c.mode === key)?.label || modeLabel(mode);
}

const cleanCode = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

/** Every board Rotate All shows, in this order. */
export const ROTATE_ALL_SCREENS = TV_CHANNELS.filter((c) => c.mode !== 'rotation').map((c) => c.mode);

/** A TV's saved playlist as the picker names it: the clock is one channel, nothing repeats. */
export function rotationPlaylist(screens) {
  const list = Array.isArray(screens) ? screens.map((s) => (s === 'clock' ? 'live_clock' : String(s || ''))) : [];
  return [...new Set(list.filter(Boolean))];
}

const rotatesAll = (list) => ROTATE_ALL_SCREENS.every((mode) => list.includes(mode));

const TILE = 'flex min-h-[92px] w-full flex-col items-center justify-center gap-2 p-2 text-center text-base font-bold';
const TILES = 'grid grid-cols-2 gap-3 min-[560px]:grid-cols-3';

function BackKey({ onClick }) {
  return (
    <SatinButton size="md" className="inline-flex min-h-[48px] items-center gap-2 px-4 text-base font-bold" onClick={onClick}>
      <ArrowLeft size={20} aria-hidden="true" /> Back
    </SatinButton>
  );
}

/** Rotate Some: tap the displays in the order they should show. */
function RotateSome({ playlist, disabled, onStart }) {
  const [picked, setPicked] = useState(() => (rotatesAll(playlist) ? [] : playlist));
  // A screen added in Settings (Dealer Rotation, say) stays listed, so it is never dropped unseen.
  const choices = [
    ...TV_CHANNELS.filter((c) => c.mode !== 'rotation'),
    ...playlist.filter((mode) => !ROTATE_ALL_SCREENS.includes(mode)).map((mode) => ({ mode, label: modeLabel(mode), Icon: Tv })),
  ];
  const toggle = (mode) => setPicked((now) => (now.includes(mode) ? now.filter((m) => m !== mode) : [...now, mode]));
  return (
    <div className="space-y-3">
      <p className="text-lg font-bold text-white">Tap The Displays To Rotate, In Order.</p>
      <div className={TILES} role="group" aria-label="Displays To Rotate">
        {choices.map(({ mode, label, Icon }) => {
          const place = picked.indexOf(mode) + 1;
          return (
            <SatinButton key={mode} variant="card" className={TILE} disabled={disabled} pressed={place > 0} onClick={() => toggle(mode)}>
              <span className="flex items-center gap-3" aria-hidden="true">
                <Icon size={30} />
                <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full border-2 text-base ${place ? 'border-white bg-[#1054AE] text-white' : 'border-[#445E77]'}`}>{place || ''}</span>
              </span>
              <span>{label}</span>
            </SatinButton>
          );
        })}
      </div>
      <SatinButton variant="primary" size="lg" className="min-h-[56px] w-full text-lg font-bold" disabled={disabled || picked.length < 2} onClick={() => onStart(picked)}>
        {picked.length < 2 ? 'Pick At Least 2' : 'Start Rotating'}
      </SatinButton>
    </div>
  );
}

/** Tiles: one tap picks the channel. Two or more running events add a tile each. */
function ChannelPicker({ selected, selectedEvent = null, playlist = [], events = [], disabled, onPick, onBack }) {
  const [some, setSome] = useState(false);
  const pinned = events.length > 1 ? events : [];
  const eventTile = selected === 'clock' && pinned.some((e) => String(e.id) === String(selectedEvent));
  const current = selected === 'clock' && !eventTile ? 'live_clock' : selected;
  const all = rotatesAll(playlist);
  if (some) {
    return (
      <div className="space-y-3">
        <BackKey onClick={() => setSome(false)} />
        <RotateSome playlist={playlist} disabled={disabled} onStart={(screens) => onPick('rotation', null, screens)} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {onBack && <BackKey onClick={onBack} />}
      <div className={TILES} role="group" aria-label="Channels">
        {TV_CHANNELS.map(({ mode, label, Icon }) => (
          <SatinButton key={mode} variant="card" className={TILE} disabled={disabled} pressed={current === mode && (mode !== 'rotation' || all)}
            onClick={() => onPick(mode, null, mode === 'rotation' ? ROTATE_ALL_SCREENS : undefined)}>
            <Icon size={30} aria-hidden="true" />
            <span>{label}</span>
          </SatinButton>
        ))}
        <SatinButton variant="card" className={TILE} disabled={disabled} pressed={current === 'rotation' && !all} onClick={() => setSome(true)}>
          <ListChecks size={30} aria-hidden="true" />
          <span>Rotate Some</span>
        </SatinButton>
        {pinned.map((event) => (
          <SatinButton key={event.id} variant="card" className={TILE} disabled={disabled}
            pressed={eventTile && String(selectedEvent) === String(event.id)} onClick={() => onPick('clock', event.id)}>
            <Clock size={30} aria-hidden="true" />
            <span className="break-words">{event.name}</span>
          </SatinButton>
        ))}
      </div>
    </div>
  );
}

function CodeBox({ value, onChange, label, disabled, autoFocus = false }) {
  const ref = useRef(null);
  useEffect(() => { if (autoFocus) ref.current?.focus({ preventScroll: true }); }, [autoFocus]);
  return (
    <input ref={ref} aria-label={label} value={value} onChange={(e) => onChange(cleanCode(e.target.value))} disabled={disabled}
      autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={8} placeholder="ABC123"
      className="block w-full min-w-0 rounded-xl border border-[#445E77] bg-[#040D18] px-3 py-3 text-center font-mono text-3xl font-bold uppercase tracking-[0.3em] text-white" />
  );
}

function Step({ number, children }) {
  return (
    <div className="flex items-center gap-3 text-lg font-bold text-white">
      <span aria-hidden="true" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#1054AE]">{number}</span>
      <span>{children}</span>
    </div>
  );
}

function AddTv({ initialCode, events, onAdd, onClose }) {
  const [code, setCode] = useState(cleanCode(initialCode));
  const [busy, setBusy] = useState(false);
  const ready = code.length === 6;
  const pick = async (mode, eventId, screens) => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      if (await onAdd({ code, mode, eventId, screens, name: mode === 'rotation' ? 'Rotating TV' : [channelName(mode), 'TV'].join(' ') })) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <SatinPanel as="section" aria-label="Add A TV" data-testid="add-tv" className="mb-4 space-y-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-white">Add A TV</h2>
        <SatinButton size="md" className="min-h-[48px] px-4 text-base font-bold" onClick={onClose}>Cancel</SatinButton>
      </div>
      <Step number={1}>Open Commander TV On The Fire Stick</Step>
      <Step number={2}>Type The Code From The TV</Step>
      <CodeBox value={code} onChange={setCode} label="Code From The TV" disabled={busy} autoFocus />
      <Step number={3}>{busy ? 'Connecting...' : 'Tap What It Should Show'}</Step>
      <ChannelPicker events={events} disabled={!ready || busy} onPick={pick} />
    </SatinPanel>
  );
}

function LiveTv({ dev, events, status, busy, editable, onChannel, onReconnect }) {
  const [choosing, setChoosing] = useState(false);
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const name = dev.device_name || 'TV';
  const offline = status.state === 'Offline';
  const unknown = status.state === 'Status Unknown';
  // Silk in a window shows its toolbar and can draw the clock at a few frames a second. Only OK on
  // that TV's own remote can fill the screen, so say so here instead of just "Live".
  const windowed = !offline && !unknown && dev.config?.telemetry?.is_fire_tv === true && dev.config?.telemetry?.is_fullscreen === false;
  const eventName = dev.display_mode === 'clock'
    ? (dev.assigned_event?.name || events.find((e) => e.id === dev.clock_tournament_id)?.name) : '';
  const playlist = rotationPlaylist(dev.rotation_screens);
  const rotating = dev.display_mode === 'rotation';
  const showing = rotating
    ? (rotatesAll(playlist) ? 'Rotating All' : 'Rotating Some')
    : eventName || channelName(dev.display_mode);
  // The whole frame opens the channels. The button stays as the keyboard and screen-reader way in.
  const canOpen = editable && !offline && !unknown && !dev.assignment_locked && !choosing;
  const frame = useRef(null);
  useEffect(() => { if (choosing) frame.current?.scrollIntoView({ block: 'nearest' }); }, [choosing]);

  const pick = async (mode, eventId, screens) => {
    setWorking(true);
    try {
      await onChannel(dev, mode, eventId, screens);
      setChoosing(false);
    } finally {
      setWorking(false);
    }
  };
  const reconnect = async (e) => {
    e.preventDefault();
    if (code.length !== 6 || working) return;
    setWorking(true);
    try {
      if (await onReconnect(dev, code)) setCode('');
    } finally {
      setWorking(false);
    }
  };

  return (
    <SatinPanel as="li" data-testid={`live-tv-${dev.device_id}`} onClick={canOpen ? () => setChoosing(true) : undefined}
      className={`min-w-0 space-y-4 p-4 ${choosing ? 'min-[740px]:col-span-2' : ''} ${canOpen ? 'cursor-pointer hover:brightness-125' : ''}`}>
      <div ref={frame} className="flex items-center gap-3">
        <span className={`inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border-2 ${offline ? 'border-[#EF4444] text-[#FFAAAA]' : 'border-[#1054AE] text-white'}`}>
          <Tv size={30} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-xl font-bold text-white">{name}</h3>
          <p className={`text-base font-semibold ${offline ? 'text-[#FFAAAA]' : 'text-[#BDD0E2]'}`}>
            {offline ? 'Not Connected' : unknown ? 'Checking...' : 'Live'}
          </p>
        </div>
      </div>

      {offline && editable ? (
        <form onSubmit={reconnect} className="space-y-3">
          <p className="text-base text-white">Press OK On This TV, Then Type Its Code.</p>
          <CodeBox value={code} onChange={setCode} label={`Code From ${name}`} disabled={working} />
          <SatinButton type="submit" variant="primary" size="lg" className="min-h-[56px] w-full text-lg font-bold" disabled={code.length !== 6 || working}>
            {working ? 'Reconnecting...' : 'Reconnect'}
          </SatinButton>
        </form>
      ) : choosing ? (
        <ChannelPicker selected={dev.display_mode} selectedEvent={dev.clock_tournament_id} playlist={playlist} events={events}
          disabled={busy || working} onPick={pick} onBack={() => setChoosing(false)} />
      ) : (
        <>
          <p className="flex items-center gap-2 text-lg font-bold text-white">
            {working ? <Loader2 size={22} className="animate-spin" aria-hidden="true" /> : <Check size={22} aria-hidden="true" />}
            <span className="min-w-0 break-words">{showing}</span>
          </p>
          {rotating && !rotatesAll(playlist) && playlist.length > 0 && (
            <p className="text-base text-[#BDD0E2]">{playlist.map((mode) => <span key={mode} className="after:content-['_·_'] last:after:content-none">{channelName(mode)}</span>)}</p>
          )}
          {windowed && !choosing && <p className="text-base text-[#BDD0E2]">Not Full Screen. Press OK On This TV&apos;s Remote.</p>}
          {editable && (dev.assignment_locked
            ? <p className="flex items-center gap-2 text-base text-[#BDD0E2]"><Lock size={18} aria-hidden="true" /> Channel Locked</p>
            : (
              <SatinButton variant="primary" size="lg" className="min-h-[56px] w-full text-lg font-bold" disabled={unknown}
                aria-label={`Change Channel On ${name}`} onClick={() => setChoosing(true)}>
                Change Channel
              </SatinButton>
            ))}
        </>
      )}
    </SatinPanel>
  );
}

export default function LiveTvHome({
  devices, events, timeZone, loading, unavailable, busy, editable, initialCode = '',
  onChannel, onAdd, onReconnect, onSettings, onAddClosed,
}) {
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (initialCode) setAdding(true); }, [initialCode]);
  const rows = devices.map((dev) => ({ dev, status: fleetStatus(dev, unavailable, timeZone) }));
  // Live TVs first, in the room's own order.
  rows.sort((a, b) => Number(a.status.state === 'Offline') - Number(b.status.state === 'Offline'));

  return (
    <div id="display-devices" data-testid="live-tv-home" className="px-4 pb-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-2xl font-bold text-white">Live TVs</h2>
        <SatinButton size="md" className="inline-flex min-h-[48px] items-center gap-2 px-4 text-base font-bold" onClick={onSettings}>
          <Settings size={20} aria-hidden="true" /> Settings
        </SatinButton>
      </div>

      {adding && editable && (
        <AddTv initialCode={initialCode} events={events} onAdd={onAdd} onClose={() => { setAdding(false); onAddClosed?.(); }} />
      )}

      {loading && !rows.length && <p role="status" className="mb-4 text-lg text-[#BDD0E2]">Loading TVs...</p>}
      {unavailable && <p role="alert" className="mb-4 text-lg text-[#FFAAAA]">Can&apos;t Reach Your TVs Right Now. Trying Again.</p>}

      <ul aria-label="Live TVs" className="grid items-start gap-4 min-[740px]:grid-cols-2">
        {rows.map(({ dev, status }) => (
          <LiveTv key={dev.device_id} dev={dev} events={events} status={status} busy={busy} editable={editable}
            onChannel={onChannel} onReconnect={onReconnect} />
        ))}
        {!adding && editable && !loading && (
          <li className="min-w-0">
            <SatinButton variant="card" className="flex min-h-[150px] w-full flex-col items-center justify-center gap-3 p-4 text-xl font-bold" onClick={() => setAdding(true)}>
              <Plus size={40} aria-hidden="true" />
              <span>Add A TV</span>
            </SatinButton>
          </li>
        )}
      </ul>
    </div>
  );
}
