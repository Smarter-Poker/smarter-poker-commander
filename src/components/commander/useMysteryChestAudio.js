import { useCallback, useEffect, useRef, useState } from 'react';
import { getAudioContext, isAudioMuted } from '../../lib/commander/soundEngineCore.js';
import { playChestCue } from '../../lib/commander/mysteryChestScore';

const preference = 'commander_mystery_chest_muted';
function readMuted() {
  try { return window.localStorage.getItem(preference) === '1'; }
  catch { return false; }
}

// Only the clock receives a TV volume. Player displays and unrelated tables
// must never join the soundtrack, even when they share a staff session.
export default function useMysteryChestAudio({ draw, minimized, role, tableNumber, tvVolume, offline }) {
  const [muted, setMuted] = useState(readMuted);
  const [staffMuted, setStaffMuted] = useState(isAudioMuted);
  const [ready, setReady] = useState(false);
  const context = useRef(null);
  const playing = useRef(null);
  const heard = useRef({});
  const id = draw?.id;
  const clock = role === 'display';
  const volume = clock ? (Number.isFinite(tvVolume) ? Math.min(1, tvVolume) : 0) : 1;
  const source = clock ? volume > 0 : !staffMuted && (role === 'director' || role === 'table');
  const eligible = source && (role !== 'table' || (Number(tableNumber) > 0 && Number(tableNumber) === Number(draw?.tableNumber)));
  const supported = typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  const visible = !!id && supported && eligible && !minimized && !offline && !draw.paused;
  const enabled = visible && !muted && ready;
  const phase = draw?.selected == null ? 'arrive'
    : [0, 1, 2].includes(draw.selected) && Array.isArray(draw.prizes) && draw.prizes.length === 3 && Number.isFinite(draw.prizes[draw.selected])
      ? 'reveal' : null;

  const stop = useCallback(() => {
    const active = playing.current;
    playing.current = null;
    if (!active) return;
    try { active.bus.disconnect(); active.cancel(); }
    catch { /* The browser may have closed the context. */ }
  }, []);
  const sync = useCallback(() => {
    const running = context.current?.state === 'running';
    if (!running) stop();
    setReady(running);
  }, [stop]);
  const prepare = useCallback(() => {
    if (document.hidden || (!clock && isAudioMuted())) return null;
    const ctx = getAudioContext();
    if (ctx !== context.current) {
      context.current?.removeEventListener?.('statechange', sync);
      context.current = ctx;
      ctx?.addEventListener?.('statechange', sync);
    }
    sync();
    // Safari may leave resume pending until another gesture. Never schedule
    // notes on a suspended timeline or an old award will play at that tap.
    return ctx?.state === 'running' ? ctx : null;
  }, [clock, sync]);

  const play = useCallback(cue => {
    try {
      const ctx = prepare();
      if (!ctx) return;
      stop();
      const bus = ctx.createGain();
      bus.gain.value = volume;
      playing.current = { bus, cancel: playChestCue(ctx, bus, cue) };
      bus.connect(ctx.destination);
    } catch {
      // Even a partially initialized WebKit backend must not block a pick.
      stop();
      setReady(false);
    }
  }, [prepare, stop, volume]);

  useEffect(() => {
    function update(e) {
      if (e.type === 'storage' && (!e.key || e.key === preference)) setMuted(readMuted());
      setStaffMuted(isAudioMuted());
    }
    const hide = () => { if (document.hidden) stop(); };
    window.addEventListener('storage', update);
    window.addEventListener('commander-audio-mute-change', update);
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener('commander-audio-mute-change', update);
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', hide);
      context.current?.removeEventListener?.('statechange', sync);
      context.current = null;
      stop();
    };
  }, [stop, sync]);

  useEffect(() => {
    // Prime during the dealer's confirmation or a clock interaction. By
    // the time the first feed response arrives user activation may be over.
    if (!supported || !source || id || ready || muted || offline) return;
    const gestures = ['touchend', 'click', 'keydown'];
    for (const event of gestures) window.addEventListener(event, prepare, true);
    return () => {
      for (const event of gestures) window.removeEventListener(event, prepare, true);
    };
  }, [supported, source, id, ready, muted, offline, prepare]);

  useEffect(() => {
    if (!visible || muted) stop();
    else if (playing.current) playing.current.bus.gain.value = volume;
    if (!id || !phase) return;
    // Consume each server phase once, including phases seen while muted.
    // The microtask lets React discard a Strict Mode rehearsal first.
    let stale = false;
    Promise.resolve().then(() => {
      if (stale) return;
      if (heard.current.id !== id) heard.current = { id };
      if (heard.current[phase] || heard.current.reveal) return;
      heard.current[phase] = true;
      if (visible && !muted) play(phase);
    });
    return () => { stale = true; };
  }, [id, phase, visible, muted, volume, play, stop]);

  useEffect(() => stop, [id, stop]);

  const toggle = () => {
    if (!visible) return;
    try { window.localStorage.setItem(preference, enabled ? '1' : '0'); }
    catch { /* Preserve the choice in memory when storage is unavailable. */ }
    setMuted(enabled);
    if (enabled) stop();
    else play('enable');
  };
  const pick = () => {
    if (visible && !muted && !clock && phase === 'arrive') play('pick');
  };
  return { visible, enabled, toggle, pick };
}
