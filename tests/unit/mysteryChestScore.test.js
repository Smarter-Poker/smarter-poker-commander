import { describe, expect, it } from 'vitest';
import { playChestCue } from '../../src/lib/commander/mysteryChestScore';

function audioGraph() {
  const param = () => ({
    events: [],
    setValueAtTime(value, at) { this.events.push([value, at]); },
    linearRampToValueAtTime(value, at) { this.events.push([value, at]); },
    exponentialRampToValueAtTime(value, at) {
      if (!(value > 0)) throw new Error('Invalid Ramp');
      this.events.push([value, at]);
    },
    cancelScheduledValues(at) { this.events = this.events.filter(e => e[1] < at); },
    setTargetAtTime(value, at) { this.events.push([value, at]); },
  });
  const sources = [];
  const nodes = [];
  function node() {
    const n = {
      gain: param(), frequency: param(), Q: {}, pan: {},
      connected: [],
      connect(out) { this.connected.push(out); },
      disconnect() { this.connected = []; },
      setPeriodicWave(wave) { this.wave = wave; },
      start(t) { this.startAt = t; sources.push(this); },
      stop(t) { this.stopAt = t; },
    };
    nodes.push(n);
    return n;
  }
  const ctx = {
    currentTime: 1, sampleRate: 44100, state: 'running', destination: {},
    createGain: node, createOscillator: node, createBufferSource: node,
    createStereoPanner: node, createBiquadFilter: node, createConvolver: node,
    createPeriodicWave: (_, wave) => wave,
    createBuffer: (channels, length) => {
      const samples = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: index => samples[index] };
    },
  };
  return { ctx, sources, nodes };
}

describe('Mystery chest sound', () => {
  it.each([
    ['arrive', 1.55, [0.32, 0.50, 0.68]],
    ['pick', 0.18, [0, 0.056]],
    ['reveal', 4.1, [0.84, 1.05, 1.98, 2.46, 3.05]],
    ['enable', 0.34, [0, 0.074]],
  ])('locks %s to the audio timeline and stops every voice', (cue, duration, hits) => {
    const { ctx, sources, nodes } = audioGraph();
    const output = {};
    const stop = playChestCue(ctx, output, cue, 3);
    const marker = sources.find(s => s.onended);
    expect(marker.stopAt).toBeCloseTo(3 + duration);
    const voices = sources.filter(s => s !== marker);
    for (const hit of hits) expect(voices.some(s => Math.abs(s.startAt - 3 - hit) < 0.0001)).toBe(true);
    for (const s of voices) {
      expect(s.startAt).toBeGreaterThanOrEqual(3);
      expect(s.stopAt).toBeGreaterThan(s.startAt);
      expect(s.stopAt).toBeLessThanOrEqual(marker.stopAt + 0.0001);
    }
    expect(nodes.some(n => n.connected.includes(ctx.destination))).toBe(false);
    const master = nodes.find(n => n.connected.includes(output));
    expect(master.gain.events.at(-1)).toEqual([0, marker.stopAt]);
    marker.onended();
    expect(master.connected).toEqual([]);
    expect(stop).not.toThrow();
  });

  it('can fade out a queued draw independently without stereo panning support', () => {
    const { ctx, sources } = audioGraph();
    delete ctx.createStereoPanner;
    const cancel = playChestCue(ctx, {}, 'reveal');
    const count = sources.length;
    playChestCue(ctx, {}, 'arrive');
    ctx.currentTime = 1.04;
    cancel();
    cancel();
    expect(sources.slice(0, count).every(s => s.stopAt <= 1.061)).toBe(true);
    expect(sources.slice(count).every(s => s.stopAt > 1.061)).toBe(true);
  });

  it('leaves an unsupported cue or closed context silent', () => {
    const { ctx, nodes } = audioGraph();
    playChestCue(ctx, {}, 'unknown')();
    ctx.state = 'closed';
    playChestCue(ctx, {}, 'pick')();
    expect(nodes).toHaveLength(0);
  });
});
