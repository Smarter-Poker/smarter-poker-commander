// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { closeAudioContext, isAudioMuted, setAudioMuted } from '../../src/lib/commander/soundEngine';
import { playChestCue } from '../../src/lib/commander/mysteryChestScore';
import useMysteryChestAudio from '../../src/components/commander/useMysteryChestAudio';

vi.mock('../../src/lib/commander/mysteryChestScore', () => ({ playChestCue: vi.fn() }));

const open = { id: 'round-1', tableNumber: 4, selected: null, prizes: null };
const win = { ...open, selected: 0, prizes: [1000, 500, 250] };
const table = { role: 'table', tableNumber: 4, draw: open };
const cues = () => playChestCue.mock.calls.map(args => args[2]);
const flush = () => act(async () => { await Promise.resolve(); });
const mount = (props = table) => renderHook(useMysteryChestAudio, { wrapper: StrictMode, initialProps: props });
let initial, contexts;
class Context extends EventTarget {
  constructor() {
    super();
    this.state = initial;
    this.destination = {};
    contexts.push(this);
  }
  change(state) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
  createGain() { return { gain: {}, connect: vi.fn(), disconnect: vi.fn() }; }
  resume = vi.fn(async () => {});
  close = vi.fn(async () => { this.state = 'closed'; });
}

beforeEach(() => {
  initial = 'running';
  contexts = [];
  vi.stubGlobal('AudioContext', Context);
  playChestCue.mockReset().mockImplementation(() => vi.fn());
  localStorage.clear();
  setAudioMuted(false);
});
afterEach(() => {
  cleanup();
  closeAudioContext();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Mystery bounty audio routing and timing', () => {
  it('primes the shared context from the prior user gesture and waits for a confirmed result', async () => {
    const { result, rerender, unmount } = mount({ ...table, draw: null });
    expect(contexts).toHaveLength(0);
    fireEvent.touchEnd(document.body);
    expect(contexts).toHaveLength(1);
    expect(cues()).toEqual([]);
    rerender(table);
    await flush();
    expect(result.current.enabled).toBe(true);
    expect(cues()).toEqual(['arrive']);
    act(() => result.current.pick());
    expect(cues()).toEqual(['arrive', 'pick']);
    rerender({ ...table, draw: { ...win, prizes: null } });
    await flush();
    expect(cues()).toEqual(['arrive', 'pick']);
    rerender({ ...table, draw: win });
    await flush();
    rerender({ ...table, draw: { ...win } });
    await flush();
    expect(cues()).toEqual(['arrive', 'pick', 'reveal']);
    expect(contexts).toHaveLength(1);
    const cancel = playChestCue.mock.results[2].value;
    unmount();
    expect(cancel).toHaveBeenCalledOnce();
    expect(contexts[0].close).not.toHaveBeenCalled();
  });

  it('stays silent on player displays, non-winning tablets and muted TVs', async () => {
    for (const props of [{ role: 'display' }, { role: 'display', tvVolume: 0 }, { role: 'table', tableNumber: 1 }]) {
      const { result, unmount } = mount({ ...props, draw: win });
      await flush();
      expect(result.current.visible).toBe(false);
      act(() => { result.current.toggle(); result.current.pick(); });
      unmount();
    }
    expect(contexts).toHaveLength(0);
    expect(cues()).toEqual([]);
  });

  it('applies primary TV volume and cancels immediately when quiet hours begin', async () => {
    const tv = { role: 'display', tvVolume: 0.35, draw: win };
    const { rerender } = mount(tv);
    await flush();
    expect(cues()).toEqual(['reveal']);
    expect(playChestCue.mock.calls[0][1].gain.value).toBe(0.35);
    rerender({ ...tv, tvVolume: 0.15 });
    expect(playChestCue.mock.calls[0][1].gain.value).toBe(0.15);
    rerender({ ...tv, tvVolume: 0 });
    expect(playChestCue.mock.results[0].value).toHaveBeenCalledOnce();
    rerender(tv);
    await flush();
    expect(cues()).toEqual(['reveal']);
  });

  it('does not enqueue sounds on an autoplay-blocked browser or after an iOS interruption', async () => {
    initial = 'suspended';
    const { result, rerender } = mount(table);
    await flush();
    expect(result.current.visible).toBe(true);
    expect(result.current.enabled).toBe(false);
    const ctx = contexts[0];
    act(() => ctx.change('running'));
    await flush();
    expect(cues()).toEqual([]);
    act(() => result.current.pick());
    expect(cues()).toEqual(['pick']);
    act(() => ctx.change('interrupted'));
    expect(playChestCue.mock.results[0].value).toHaveBeenCalledOnce();
    ctx.resume.mockClear();
    rerender({ ...table, draw: win });
    await flush();
    expect(ctx.resume).toHaveBeenCalledOnce();
    act(() => ctx.change('running'));
    await flush();
    expect(cues()).toEqual(['pick']);
  });

  it('can unlock an iPad with a tap during the draw and never replays its arrival', async () => {
    initial = 'suspended';
    vi.stubGlobal('webkitAudioContext', Context);
    vi.stubGlobal('AudioContext', undefined);
    const { result, rerender } = mount();
    await flush();
    const ctx = contexts[0];
    ctx.resume.mockImplementation(async () => ctx.change('running'));
    act(() => result.current.toggle());
    await flush();
    expect(result.current.enabled).toBe(true);
    expect(cues()).toEqual(['enable']);
    rerender({ ...table, draw: win });
    await flush();
    expect(cues()).toEqual(['enable', 'reveal']);
    act(() => result.current.toggle());
    expect(playChestCue.mock.results[1].value).toHaveBeenCalledOnce();
    expect(result.current.enabled).toBe(false);
  });

  it('honors global and local mute separately and never replays a skipped cue after unmuting', async () => {
    const director = { role: 'director', draw: open };
    const { result, rerender, unmount } = mount(director);
    await flush();
    act(() => setAudioMuted(true));
    expect(result.current.visible).toBe(false);
    expect(playChestCue.mock.results[0].value).toHaveBeenCalledOnce();
    act(() => setAudioMuted(false));
    act(() => result.current.toggle());
    expect(isAudioMuted()).toBe(false);
    rerender({ ...director, draw: win });
    await flush();
    unmount();
    const next = mount({ ...director, draw: win });
    await flush();
    expect(next.result.current.enabled).toBe(false);
    act(() => next.result.current.toggle());
    await flush();
    expect(cues()).toEqual(['arrive', 'enable']);
  });

  it('drops paused, minimized, disconnected and hidden phases without losing the next ticket', async () => {
    const { rerender } = mount(table);
    await flush();
    rerender({ ...table, draw: { ...open, paused: true } });
    expect(playChestCue.mock.results[0].value).toHaveBeenCalledOnce();
    for (const patch of [{ minimized: true }, { offline: true }, {}]) {
      rerender({ ...table, ...patch });
      await flush();
    }
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    rerender({ ...table, draw: win });
    await flush();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    rerender({ ...table, draw: win });
    await flush();
    expect(cues()).toEqual(['arrive']);
    rerender({ ...table, draw: { ...open, id: 'round-2' } });
    await flush();
    expect(cues()).toEqual(['arrive', 'arrive']);
  });

  it('keeps the pick path usable if the audio backend fails', async () => {
    playChestCue.mockImplementation(() => { throw Error('Audio Unavailable'); });
    const { result } = mount();
    await flush();
    expect(result.current.enabled).toBe(false);
    expect(() => act(() => result.current.pick())).not.toThrow();
  });
});
