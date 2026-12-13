// One compositor animation owns travel. Polling the same geometry never
// replaces it; resized/live content preserves distance already travelled.
export function createClockTickerMotion(track, axis, speed) {
  const endHoldMs = axis === 'y' ? 2000 : 0;
  const travelMs = pixels => pixels / speed * 1000;
  const cycleMs = pixels => travelMs(pixels) + 2 * endHoldMs;
  let animation = null, distance = 0;
  return {
    update(nextDistance, enabled) {
      const next = enabled && nextDistance > 0 ? nextDistance : 0;
      if (next === distance) return;
      const elapsed = distance && animation ? (Number(animation.currentTime) || 0) % cycleMs(distance) : 0;
      const previousTravelEnd = travelMs(distance) + endHoldMs;
      animation?.cancel();
      animation = null;
      distance = next;
      if (!next || typeof track.animate !== 'function') return;
      const end = axis === 'x' ? `translate3d(-${next}px,0,0)` : `translate3d(0,-${next}px,0)`;
      const start = 'translate3d(0,0,0)';
      const duration = cycleMs(next);
      const frames = endHoldMs ? [
        { transform: start, offset: 0 },
        { transform: start, offset: endHoldMs / duration },
        { transform: end, offset: 1 - endHoldMs / duration },
        { transform: end, offset: 1 },
      ] : [{ transform: start }, { transform: end }];
      animation = track.animate(frames, {
        duration, iterations: Infinity, easing: 'linear',
      });
      animation.currentTime = endHoldMs
        ? Math.min(elapsed, previousTravelEnd, travelMs(next) + endHoldMs)
        : elapsed % duration;
    },
    destroy() { animation?.cancel(); animation = null; distance = 0; },
  };
}
