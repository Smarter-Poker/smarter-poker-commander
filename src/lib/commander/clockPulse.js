// The page owns server alignment, pause/resume and warning sounds. This
// store only distributes a confirmed second, with no additional timer.
export function createClockPulse() {
  const listeners = new Set();
  let seconds = null;
  return {
    read: () => seconds,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(next) {
      if (seconds === next) return;
      seconds = next;
      for (const listener of listeners) listener();
    },
  };
}

// Preserve the page's milestone announcements even after a delayed frame.
export function clockBoundary(previous, seconds) {
  return seconds === 0 || previous == null || seconds > previous ||
    (previous > 300 && seconds <= 300) || (previous > 120 && seconds <= 120);
}
