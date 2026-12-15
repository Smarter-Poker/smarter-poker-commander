// Original D-major cue sheet. Schedule against the audio clock so animation
// frames and polling never stretch the rhythm. No files, network or timers.
const durations = { arrive: 1.55, pick: 0.18, reveal: 4.1, enable: 0.34 };
const instruments = new WeakMap();

function palette(ctx) {
  if (instruments.has(ctx)) return instruments.get(ctx);
  // Reuse one short noise sample and one stereo room impulse per context.
  let seed = 991;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
  const air = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const samples = air.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = noise();
  const room = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * 0.3), ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = room.getChannelData(channel);
    let filtered = 0;
    for (let i = Math.round(ctx.sampleRate * 0.019); i < data.length; i++) {
      filtered = 0.72 * filtered + 0.28 * noise();
      const decay = 1 - i / data.length;
      data[i] = filtered * decay * decay * decay;
    }
  }
  const wave = partials => ctx.createPeriodicWave(new Float32Array(partials.length), new Float32Array(partials));
  const set = {
    air, room,
    horn: wave([0, 1, 0.58, 0.44, 0.24, 0.14, 0.09, 0.055, 0.028]),
    velvet: wave([0, 1, 0.29, 0.15, 0.049, 0.026]),
  };
  instruments.set(ctx, set);
  return set;
}

// The caller owns audio permissions, the destination (including mute) and
// the context. The returned function fades out only this cue on dismissal.
export function playChestCue(ctx, destination, cue, when = ctx.currentTime) {
  if (!Object.hasOwn(durations, cue) || ctx.state === 'closed') return () => {};
  const { air, room, horn, velvet } = palette(ctx);
  const start = Math.max(when, ctx.currentTime);
  const end = start + durations[cue];
  const voices = [];
  const mix = ctx.createGain();
  const master = ctx.createGain();
  mix.connect(master);
  master.connect(destination);
  const level = 0.74;
  master.gain.setValueAtTime(level, start);
  master.gain.setValueAtTime(level, end - 0.055);
  master.gain.linearRampToValueAtTime(0, end);

  if (cue === 'arrive' || cue === 'reveal') {
    const hall = ctx.createConvolver();
    hall.buffer = room;
    const wet = ctx.createGain();
    wet.gain.value = 0.33;
    mix.connect(hall);
    hall.connect(wet);
    wet.connect(master);
  }

  function voice(source, node, time, duration, attack, volume, pan = 0) {
    const gain = ctx.createGain();
    const t = start + time;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + attack);
    gain.gain.exponentialRampToValueAtTime(volume * 0.003, t + duration - 0.003);
    gain.gain.linearRampToValueAtTime(0, t + duration);
    node.connect(gain);
    if (pan && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(mix);
    } else gain.connect(mix);
    voices.push(source);
    source.start(t);
    source.stop(t + duration);
  }

  function note(time, hz, duration, volume, shape, attack = 0.006, from = hz, pan = 0) {
    const osc = ctx.createOscillator();
    if (shape) osc.setPeriodicWave(shape);
    osc.frequency.setValueAtTime(from, start + time);
    if (from !== hz) osc.frequency.exponentialRampToValueAtTime(hz, start + time + Math.min(duration * 0.64, 0.12));
    voice(osc, osc, time, duration, attack, volume, pan);
  }

  function sweep(time, from, to, volume, duration, attack) {
    const source = ctx.createBufferSource();
    source.buffer = air;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.3;
    filter.frequency.setValueAtTime(from, start + time);
    filter.frequency.exponentialRampToValueAtTime(to, start + time + duration);
    source.connect(filter);
    voice(source, filter, time, duration, attack, volume);
  }

  // Inharmonic upper modes decay faster than the body of a struck coin.
  function glint(t, hz, volume, length, pan = 0) {
    note(t, hz, length, volume, null, 0.003, hz * 1.004, pan);
    note(t, hz * 2.63, length * 0.43, volume * 0.28, null, 0.002, hz * 2.63, pan);
  }
  function latch(t, strength) {
    sweep(t, 3450, 950, 0.52 * strength, 0.067, 0.002);
    note(t, 175, 0.12, 0.28 * strength, horn, 0.003, 405);
    glint(t + 0.006, 1614, 0.075 * strength, 0.11);
  }
  if (cue === 'enable') {
    glint(0, 880, 0.085, 0.23);
    glint(0.074, 1174.66, 0.08, 0.26);
  } else if (cue === 'pick') {
    latch(0, 0.86);
    latch(0.056, 0.55);
  } else if (cue === 'arrive') {
    sweep(0, 195, 3450, 0.24, 0.57, 0.28);
    [146.83, 220, 329.63, 440.6].forEach((hz, i) =>
      note(0, hz, 1.45, 0.14 / (1 + i * 0.36), velvet, 0.28, hz * 0.975));
    [587.33, 880, 1318.51].forEach((hz, i) => {
      const t = 0.32 + i * 0.18;
      note(t, 94, 0.29, 0.26, velvet, 0.006, 178);
      latch(t, 0.42);
      glint(t + 0.012, hz, 0.095, 0.72, (i - 1) * 0.35);
    });
  } else {
    // Tension under the key turn, followed by the lid's release at 840 ms.
    sweep(0, 110, 3600, 0.52, 0.88, 0.78);
    note(0, 110, 0.87, 0.24, velvet, 0.52, 79);
    [220, 329.63, 440, 554.37, 659.26, 880].forEach((hz, i) =>
      glint(0.16 + 0.106 * i, hz, 0.075, 0.33, i * 0.12 - 0.3));
    latch(0.68, 0.63);
    latch(0.805, 0.88);
    sweep(0.84, 4600, 190, 0.6, 0.66, 0.012);
    note(0.84, 73.42, 1.24, 0.43, velvet, 0.012, 158);
    note(0.842, 146.83, 0.69, 0.24, horn, 0.015, 218);
    // Voiced brass chords with a softer, slightly detuned upper section.
    const brass = (t, pitches, duration) => pitches.forEach((hz, i) => {
      note(t + i * 0.007, hz, duration, 0.14, horn, 0.035, hz * 0.972);
      note(t + i * 0.007, hz * 1.003, duration, 0.078, velvet, 0.063, hz * 0.99);
    });
    brass(1.05, [146.83, 220, 369.99, 587.33], 1.29);
    brass(1.45, [220, 329.63, 440, 659.26], 0.63);
    brass(1.69, [146.83, 293.66, 440, 739.99], 1.82);
    // Spaced collisions ricochet across the centre, still clear in mono.
    [0, 0.072, 0.128, 0.215, 0.282, 0.436, 0.51, 0.683, 0.875, 1.12].forEach((dt, i) => {
      const t = 0.92 + dt;
      const pan = i % 2 ? 0.43 : -0.43;
      glint(t, [1760, 2349.32, 1479.98, 1318.51][i % 4], 0.056 - i * 0.002, 0.32, pan);
      sweep(t, 5300, 2800, 0.16, 0.035, 0.002);
    });
    [1.98, 2.46].forEach((t, i) => {
      const pan = i ? 0.3 : -0.3;
      sweep(t - 0.12, 370, 2750, 0.23, 0.23, 0.12);
      glint(t, i ? 739.99 : 587.33, 0.093, 0.65, pan);
      glint(t + 0.078, i ? 1174.66 : 880, 0.081, 0.74, pan);
    });
    brass(3.05, [146.83, 220, 369.99, 587.33], 0.99);
    [1174.66, 1479.98, 1760, 2349.32].forEach((hz, i) => glint(3.05 + 0.082 * i, hz, 0.061, 0.71));
  }

  // A silent marker releases the room tail even for a suspended
  // then resumed context. Scheduled sources otherwise stop on their own.
  const marker = ctx.createBufferSource();
  marker.buffer = ctx.createBuffer(1, 1024, ctx.sampleRate);
  marker.connect(master);
  let finished = false;
  marker.onended = () => {
    finished = true;
    marker.onended = null;
    mix.disconnect();
    master.disconnect();
    voices.length = 0;
  };
  marker.loop = true;
  marker.start(start);
  marker.stop(end);
  return () => {
    if (finished) return;
    finished = true;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(0, now, 0.003);
    for (const voice of voices) voice.stop(now + 0.018);
    marker.stop(now + 0.02);
  };
}
