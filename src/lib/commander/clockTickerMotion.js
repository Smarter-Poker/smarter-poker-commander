// One compositor animation owns travel. Polling the same geometry never
// replaces it; resized/live content preserves distance already travelled.
export function createClockTickerMotion(track, axis, speed) {
  let animation = null, distance = 0;
  return {
    update(nextDistance, enabled) {
      const next = enabled && nextDistance > 0 ? nextDistance : 0;
      if (next === distance) return;
      const offset = distance && animation
        ? ((Number(animation.currentTime) || 0) * speed / 1000) % distance : 0;
      animation?.cancel();
      animation = null;
      distance = next;
      if (!next || typeof track.animate !== 'function') return;
      const end = axis === 'x' ? `translate3d(-${next}px,0,0)` : `translate3d(0,-${next}px,0)`;
      animation = track.animate([{ transform: 'translate3d(0,0,0)' }, { transform: end }], {
        duration: next / speed * 1000, iterations: Infinity, easing: 'linear',
      });
      animation.currentTime = (offset % next) / speed * 1000;
    },
    destroy() { animation?.cancel(); animation = null; distance = 0; },
  };
}
