// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import TabletFeedbackControls from '../../src/components/commander/tablets/TabletFeedbackControls';
import { closeAudioContext, isAudioMuted, setAudioMuted } from '../../src/lib/commander/soundEngine';
import {
  TABLET_HAPTICS_KEY,
  setTabletHapticsEnabled,
  tabletFeedback,
  tabletHaptic,
  tabletHapticsEnabled,
} from '../../src/lib/commander/tabletFeedback';

let startTone;
let vibrate;
const originalVibrate = Object.getOwnPropertyDescriptor(navigator, 'vibrate');

beforeEach(() => {
  localStorage.clear();
  closeAudioContext();
  setAudioMuted(false);
  setTabletHapticsEnabled(true);
  startTone = vi.fn();
  vibrate = vi.fn(() => true);
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    currentTime = 0;
    destination = {};
    createOscillator() {
      return {
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(), start: startTone, stop: vi.fn(),
      };
    }
    createGain() {
      return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
  });
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalVibrate) Object.defineProperty(navigator, 'vibrate', originalVibrate);
  else delete navigator.vibrate;
  closeAudioContext();
  setAudioMuted(false);
  setTabletHapticsEnabled(true);
  localStorage.clear();
});

function blockStorage(mode) {
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage Unavailable'); });
  const read = mode === 'reads and writes'
    ? vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage Unavailable'); })
    : null;
  return () => { write.mockRestore(); read?.mockRestore(); };
}

describe('tablet feedback preferences when browser storage is unavailable', () => {
  it.each(['reads and writes', 'writes only'])('keeps the displayed mute authoritative when storage blocks %s', (mode) => {
    blockStorage(mode);
    render(React.createElement(TabletFeedbackControls));
    fireEvent.click(screen.getByRole('button', { name: 'Mute Sound' }));
    expect(screen.getByRole('button', { name: 'Turn Sound On' }).title).toBe('Sound Off');
    tabletFeedback('tap');
    expect(startTone).not.toHaveBeenCalled();
    expect(isAudioMuted()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Turn Sound On' }));
    expect(isAudioMuted()).toBe(false);
    expect(startTone).toHaveBeenCalledTimes(1);
  });

  it.each(['reads and writes', 'writes only'])('keeps the displayed haptic preference authoritative when storage blocks %s', (mode) => {
    blockStorage(mode);
    render(React.createElement(TabletFeedbackControls));
    fireEvent.click(screen.getByRole('button', { name: 'Turn Haptics Off' }));
    expect(screen.getByRole('button', { name: 'Turn Haptics On' }).title).toBe('Haptics Off');
    tabletHaptic();
    expect(vibrate).not.toHaveBeenCalled();
    expect(tabletHapticsEnabled()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Turn Haptics On' }));
    expect(tabletHapticsEnabled()).toBe(true);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('synchronizes mounted controls despite failed writes and persists the next choice after recovery', () => {
    const restore = blockStorage('writes only');
    render(React.createElement(React.Fragment, null,
      React.createElement(TabletFeedbackControls), React.createElement(TabletFeedbackControls)));
    fireEvent.click(screen.getAllByRole('button', { name: 'Mute Sound' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Turn Haptics Off' })[0]);
    expect(screen.getAllByRole('button', { name: 'Turn Sound On' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Turn Haptics On' })).toHaveLength(2);
    restore();
    act(() => { setAudioMuted(false); setTabletHapticsEnabled(true); });
    expect(localStorage.getItem('commander_audio_muted')).toBe('0');
    expect(localStorage.getItem(TABLET_HAPTICS_KEY)).toBe('on');
    expect(screen.getAllByRole('button', { name: 'Mute Sound' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Turn Haptics Off' })).toHaveLength(2);
  });

  it('keeps the last readable preference during a later read failure', () => {
    setAudioMuted(true);
    setTabletHapticsEnabled(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage Unavailable'); });
    expect(isAudioMuted()).toBe(true);
    expect(tabletHapticsEnabled()).toBe(false);
    tabletFeedback('expired');
    expect(startTone).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
  });
});
