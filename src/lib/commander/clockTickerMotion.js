// One compositor animation owns travel. Polling the same geometry never
// replaces it; resized/live content preserves distance already travelled.
export function createClockTickerMotion(track, axis, speed) {
  const travelMs = pixels => pixels / speed * 1000;
  const cycleMs = pixels => travelMs(pixels);
  let animation = null, distance = 0, paused = false;
  return {
    update(nextDistance, enabled) {
      const next = enabled && nextDistance > 0 ? nextDistance : 0;
      if (next === distance) return;
      const elapsed = distance && animation ? (Number(animation.currentTime) || 0) % cycleMs(distance) : 0;
      // Keep the compositor timeline through font loading, row changes and
      // resizes. Replacing it puts even an unchanged ticker back into pending.
      if (next && animation?.effect?.setKeyframes && animation.effect.updateTiming) {
        const transform = axis === 'x' ? `translate3d(-${next}px,0,0)` : `translate3d(0,-${next}px,0)`;
        animation.effect.setKeyframes([{ transform: 'translate3d(0,0,0)' }, { transform }]);
        animation.effect.updateTiming({ duration: cycleMs(next) });
        if (Number(animation.currentTime) >= cycleMs(distance)) animation.currentTime = elapsed % cycleMs(next);
        distance = next;
        return;
      }
      animation?.cancel();
      animation = null;
      distance = next;
      if (!next || typeof track.animate !== 'function') return;
      const end = axis === 'x' ? `translate3d(-${next}px,0,0)` : `translate3d(0,-${next}px,0)`;
      const start = 'translate3d(0,0,0)';
      const duration = cycleMs(next);
      const frames = [{ transform: start }, { transform: end }];
      animation = track.animate(frames, {
        duration, iterations: Infinity, easing: 'linear',
      });
      animation.currentTime = elapsed % duration;
      if (paused) animation.pause();
    },
    setPaused(value) {
      if (paused === value) return;
      paused = value;
      if (paused) animation?.pause();
      else animation?.play();
    },
    destroy() { animation?.cancel(); animation = null; distance = 0; },
  };
}
