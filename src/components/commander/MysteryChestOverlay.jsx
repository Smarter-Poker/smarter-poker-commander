// The tournament owns the queue. No device draws locally, advances a hidden
// timer or retries a pick against a different knockout.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiData } from '../../lib/commander/apiShape';
import { deviceCredentialHeaders } from '../../lib/commander/tabletCredentialClient';
import { SatinButton, SatinDialog } from './shared/Satin';
import MysteryChestStage, { chestArtwork, chestScene } from './MysteryChestStage';
import { normalizeChestTheme } from '../../lib/commander/mysteryChestThemes';
import useMysteryChestAudio from './useMysteryChestAudio';
import s from './MysteryChestOverlay.module.css';

export default function MysteryChestOverlay(props) {
  // The final knockout can free the physical table before its first
  // refresh. Keep that event linked until its queue is empty. A new event,
  // another table or an explicit exit always drops the old binding.
  const scope = JSON.stringify([props.venueId, props.tableNumber, props.role]);
  const [last, setLast] = useState(null);
  useEffect(() => {
    if (props.tournamentId) setLast({ scope, id: props.tournamentId });
    else if (!props.released) setLast(null);
  }, [scope, props.tournamentId, props.released]);
  const retained = !props.tournamentId && last?.scope === scope && props.released;
  const id = props.tournamentId || (retained && last.id);
  if (!id) return null;
  return <LiveRound key={scope + id} {...props} tournamentId={id} retained={retained} onEmpty={() => setLast(null)} />;
}

function LiveRound({ tournamentId, role, tableNumber, venueId, tvVolume, request, retained, onEmpty }) {
  const [state, setState] = useState(null);
  const [sending, setSending] = useState('');
  const [notice, setNotice] = useState('');
  const [offline, setOffline] = useState(false);
  const [hiddenId, setHiddenId] = useState(null);
  const [readyId, setReadyId] = useState(null);
  const [host, setHost] = useState(null);
  const refresh = useRef(null);
  const onEmptyRef = useRef(onEmpty);
  onEmptyRef.current = onEmpty;
  const busy = useRef(false);
  const generation = useRef(0);
  const endpoint = '/api/commander/tournaments/' + encodeURIComponent(tournamentId) + '/mystery-chests';
  const director = role === 'director';
  const tablet = role === 'table';
  const draw = state?.draw;
  const revealed = Number.isInteger(draw?.selected);
  const canPick = director || (tablet && Number(draw?.tableNumber) === Number(tableNumber));

  // A late status poll, pause or claim response must not replace the art
  // under a player's finger. Remember the latest preference for the next ID.
  const preference = state?.preference;
  function receive(round) {
    setState(previous => {
      const next = normalizeChestTheme(round.theme ?? previous?.preference);
      const sameDraw = round.draw?.id && round.draw.id === previous?.draw?.id;
      return { ...round, preference: next, theme: sameDraw ? previous.theme : next };
    });
  }

  const minimized = !!draw && hiddenId === draw.id && !revealed && !draw.paused;
  const audio = useMysteryChestAudio({ draw, minimized, role, tableNumber, tvVolume, offline });

  useEffect(() => {
    if (!preference) return;
    // Preload just this tournament's selection, even between knockouts.
    const art = [chestScene(preference), chestArtwork(preference)].map(url => {
      const image = new Image();
      image.src = url;
      return image;
    });
    return () => { art.length = 0; };
  }, [preference]);

  useEffect(() => {
    let closed = false;
    let poll;
    let read;
    let failures = 0;
    const setTarget = () => setHost(document.fullscreenElement || document.webkitFullscreenElement || document.body);
    setTarget();
    async function sync() {
      if (closed || busy.current) return;
      clearTimeout(poll);
      read?.abort();
      const seq = ++generation.current;
      const controller = new AbortController();
      read = controller;
      const timer = setTimeout(() => controller.abort(), 8000);
      let wait = 2600;
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        const json = await response.json();
        const round = apiData(json);
        if (!response.ok || !json?.success || !Object.hasOwn(round, 'draw')) throw Error('Round Unavailable');
        if (closed || seq !== generation.current) return;
        failures = 0;
        setOffline(false);
        receive(round);
        if (retained && !round.draw) onEmptyRef.current();
        if (round.draw) wait = 950;
      } catch {
        if (closed || seq !== generation.current) return;
        failures += 1;
        setOffline(true);
        wait = Math.min(15000, 1000 * (2 ** Math.min(failures, 4)));
      } finally {
        clearTimeout(timer);
        if (!closed && seq === generation.current) poll = setTimeout(sync, document.hidden ? 15000 : wait);
      }
    }
    const wake = () => { if (!document.hidden) sync(); };
    refresh.current = sync;
    sync();
    document.addEventListener('fullscreenchange', setTarget);
    document.addEventListener('webkitfullscreenchange', setTarget);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', sync);
    return () => {
      closed = true;
      refresh.current = null;
      clearTimeout(poll);
      read?.abort();
      document.removeEventListener('fullscreenchange', setTarget);
      document.removeEventListener('webkitfullscreenchange', setTarget);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', sync);
    };
  }, [endpoint, retained]);

  useEffect(() => { setNotice(''); }, [draw?.id, draw?.selected, draw?.paused]);

  // Leave time for the last tablet to fetch the win and open both alternatives.
  useEffect(() => {
    if (!revealed) return undefined;
    const id = draw.id;
    const timer = setTimeout(() => setReadyId(id), 4000);
    return () => clearTimeout(timer);
  }, [draw?.id, revealed]);

  async function command(action, pick) {
    if (!draw || busy.current || offline || !canPick || (action !== 'pick' && !director)) return;
    busy.current = true;
    if (action === 'pick') audio.pick();
    ++generation.current;
    setSending(action);
    setNotice('');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const binding = tablet ? deviceCredentialHeaders(venueId, tableNumber) : {};
      // A revoked physical device cannot fall back to the staff account
      // that paired it. No automatic retries or offline writes for prizes.
      const send = Object.keys(binding).length ? fetch : request;
      const response = await send(endpoint, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...binding },
        body: JSON.stringify({
          action, draw_id: draw.id, pick, ...(tablet ? { table_number: Number(tableNumber) } : {}),
        }),
      });
      const json = await response.json();
      const round = apiData(json);
      if (!response.ok || !json?.success || !Object.hasOwn(round, 'draw')) {
        setNotice(json?.error?.message || 'Check The Tournament Director’s Tablet.');
        return;
      }
      receive(round);
    } catch {
      setNotice('Checking The Draw With The Tournament Director…');
      setOffline(true);
    } finally {
      clearTimeout(timer);
      busy.current = false;
      setSending('');
      refresh.current?.();
    }
  }

  if (!draw || !host) return null;
  const controls = director || (tablet && !revealed && !draw?.paused) || offline || notice;
  const dismiss = !revealed && !draw.paused && role !== 'display' ? () => setHiddenId(draw.id) : undefined;
  return createPortal(minimized ? (
    <div className={s.return}><SatinButton variant="primary" onClick={() => setHiddenId(null)}>Mystery Bounty · Table {draw.tableNumber}</SatinButton></div>
  ) : (
    <SatinDialog id="mystery-chest-draw" label="Mystery Bounty" className={s.cover} sheetClassName={s.stage}
      disableEscape={!dismiss} onDismiss={dismiss}>
      <MysteryChestStage key={draw.id} theme={state.theme} playerName={draw.playerName} tableNumber={draw.tableNumber}
        selected={draw.selected} prizes={draw.prizes} canPick={canPick && !offline}
        onPick={index => command('pick', index)} picking={sending === 'pick'} paused={draw.paused} currency={state.currency}>
        {controls && <div className={s.tools}>
          {(offline || notice) && <span role="status">{offline ? 'Reconnecting To The Draw…' : notice}</span>}
          {director && state.pending > (revealed ? 0 : 1) && <span>{state.pending - (revealed ? 0 : 1)} Waiting</span>}
          {director && (revealed
            ? <SatinButton variant="primary" disabled={!!sending || offline || readyId !== draw.id} onClick={() => command('next')}>{state.pending ? 'Next Draw' : 'Finish Reveal'}</SatinButton>
            : <SatinButton variant="primary" disabled={!!sending || offline} onClick={() => command(draw.paused ? 'resume' : 'pause')}>{draw.paused ? 'Resume Draw' : 'Pause Draw'}</SatinButton>)}
          {dismiss && <SatinButton disabled={!!sending} onClick={dismiss}>Minimize</SatinButton>}
        </div>}
      </MysteryChestStage>
      {audio.visible && (
        <SatinButton className={s.audio} variant="ghost" onClick={audio.toggle}
          aria-label={audio.enabled ? 'Mute Audio Alerts' : 'Unmute Audio Alerts'}>
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 9h4l5-4v14l-5-4H3z" />
            {audio.enabled
              ? <path d="M15.5 8a5.5 5.5 0 0 1 0 8m3-11a9.5 9.5 0 0 1 0 14" />
              : <path d="m16 10 5 5m0-5-5 5" />}
          </svg>
        </SatinButton>
      )}
    </SatinDialog>
  ), host);
}
